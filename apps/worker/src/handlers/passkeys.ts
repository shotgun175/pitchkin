import { HOT_STATEMENTS, type AccountRow, type PasskeyAccountRow } from '@pitchkin/db';
import type { PasskeyOptions, PasskeyVerify } from '@pitchkin/engine';
import type { Challenge } from '../auth/challenge-cookie';
import type { Session } from '../auth/session';
import {
  event,
  guardSession,
  mintAccountSession,
  queueAlert,
  requireNoOther,
  sessionReply,
  stmt,
} from '../auth/sign-in';
import { beginCeremony, openCeremony, refusePasskey, useCeremony, useUp } from '../auth/webauthn';
import { labelOf } from '../auth/label';
import { requireLevel } from '../mw/level';
import { fail, reply } from '../mw/problem';
import type { NewPasskey } from '../ports/passkeys';
import type { Stmt } from '../ports/db';
import type { Ctx } from '../route';
import { commitWrites } from '../write/commit';
import { emptyWriteSet } from '../write/types';

/** The caller's account. */
type OwnAccount = Pick<
  AccountRow,
  'id' | 'display_name' | 'status' | 'session_epoch' | 'event_seq'
>;

/** Reads the account of the session. */
async function ownAccount(ctx: Ctx): Promise<OwnAccount> {
  const { accountId } = ctx.session as Session;
  const row = await ctx.deps.db.first<OwnAccount>(HOT_STATEMENTS.accountById, accountId);
  return row ?? fail('signed_out');
}

/** Begins a passkey ceremony: what the phone passes to its browser, and the cookie that binds it. */
export async function passkeyOptions(ctx: Ctx, { purpose }: PasskeyOptions): Promise<Response> {
  const { passkeys, db } = ctx.deps;
  if (purpose === 'signup') return fail('invite_invalid');
  if (purpose !== 'add') {
    if (purpose === 'fresh') await requireLevel(ctx, 'account');
    const a = purpose === 'fresh' ? (ctx.session as Session).accountId : null;
    const challenge = await beginCeremony(ctx, { p: purpose, a, i: null });
    return reply(ctx, { options: await passkeys.authentication({ challenge }) });
  }
  await requireLevel(ctx, 'fresh');
  const { id: accountId, display_name: userName } = await ownAccount(ctx);
  const rows = await db.all<{ credential_id: string }>(HOT_STATEMENTS.passkeysOfAccount, accountId);
  const exclude = rows.map((row) => row.credential_id);
  const challenge = await beginCeremony(ctx, { p: purpose, a: accountId, i: null });
  const options = await passkeys.registration({ challenge, accountId, userName, exclude });
  return reply(ctx, { options });
}

/** The statement that stores a new passkey. */
export function insertPasskey(
  p: NewPasskey,
  account: string,
  label: string | null,
  now: number,
): Stmt {
  const row = {
    id: p.credentialId,
    account,
    alg: p.alg,
    count: p.signCount,
    transports: JSON.stringify(p.transports),
    aaguid: p.aaguid,
    backed_up: p.backedUp ? 1 : 0,
    label,
    now,
  };
  return stmt(HOT_STATEMENTS.insertPasskey, JSON.stringify(row), p.publicKey);
}

/** Refuses a sign-in whose count went back, and tells the account's history of it, once. */
async function refuseCounter(
  ctx: Ctx,
  ceremony: Challenge,
  passkey: PasskeyAccountRow,
): Promise<'stale'> {
  const { deps, now, session } = ctx;
  const { account_id: a, event_seq: seq, created_at: pa } = passkey;
  const refused = event('passkey.refused', { pa, l: labelOf(ctx) });
  const committed = await commitWrites(deps.db, now, {
    ...emptyWriteSet(),
    first: [
      stmt(HOT_STATEMENTS.guardEventSeq, a, seq),
      ...(session === null ? [] : [await guardSession(session)]),
      ...(await useUp(ceremony, now)),
    ],
    events: [{ ...refused, a, k: 1 }],
  });
  if (committed !== 'ok') return 'stale';
  ctx.count('wa_counter_regression');
  return refusePasskey(ctx);
}

/** Signs in with a passkey, or proves it again on a device that is signed in. */
function assertPasskey(ctx: Ctx, ceremony: Challenge, input: PasskeyVerify): Promise<Response> {
  const { deps, now } = ctx;
  const { response, locale } = input;
  const { id } = response;
  // No id of a passkey is longer than 1,023 bytes.
  if (typeof id !== 'string' || !/^[\w-]{1,1364}$/.test(id)) return refusePasskey(ctx);
  const read = async (): Promise<PasskeyAccountRow> =>
    (await deps.db.first<PasskeyAccountRow>(HOT_STATEMENTS.passkeyById, id)) ?? refusePasskey(ctx);
  const fresh = ceremony.p === 'fresh';

  return useCeremony(ctx, ceremony, fresh ? 'account' : 'none', read, async (row) => {
    // D1 gives a blob as an array of numbers.
    const credential = { id, publicKey: new Uint8Array(row.public_key), signCount: row.sign_count };
    const answer = { response, challenge: ceremony.c, credential };
    const result = await deps.passkeys.verifyAuthentication(answer);
    if (result === null) return refusePasskey(ctx);
    if (result === 'counter') return refuseCounter(ctx, ceremony, row);
    const { account_id: accountId, display_name: name } = row;
    if (fresh && accountId !== ctx.session?.accountId) return fail('forbidden');
    if (row.status !== 'active') return fail('account_deactivated');
    requireNoOther(ctx, accountId);
    const outcome = await mintAccountSession(ctx, {
      accountId,
      eventSeq: row.event_seq,
      epoch: row.session_epoch,
      how: 'passkey',
      fresh: true,
      passkeyCreatedAt: row.created_at,
      label: labelOf(ctx),
      locale: fresh ? (ctx.session?.locale ?? locale) : locale,
      first: await useUp(ceremony, now),
      last: [stmt(HOT_STATEMENTS.usePasskey, id, result.newCount, now)],
    });
    return outcome === 'ok' ? reply(ctx, sessionReply(accountId, name)) : outcome;
  });
}

/** Adds a passkey to the account of the session and tells its other devices. */
async function addPasskey(ctx: Ctx, ceremony: Challenge, input: PasskeyVerify): Promise<Response> {
  const { deps, now } = ctx;
  await requireLevel(ctx, 'fresh');
  const { response, label: name = null } = input;
  const made = await deps.passkeys.verifyRegistration({ response, challenge: ceremony.c });
  if (made === null) return refusePasskey(ctx);

  return useCeremony(
    ctx,
    ceremony,
    'fresh',
    () => ownAccount(ctx),
    async (account) => {
      if (account.status !== 'active') return fail('account_deactivated');
      const session = ctx.session as Session;
      const { deviceId } = session;
      const { id: accountId, event_seq: seq, session_epoch: epoch } = account;
      const label = labelOf(ctx);
      const added = { ...event('passkey.added', { l: label }), device_id: deviceId };
      const alert = { accountId, deviceId, seq: seq + 1, kind: added.kind, label };
      const committed = await commitWrites(deps.db, now, {
        ...emptyWriteSet(),
        first: [
          stmt(HOT_STATEMENTS.guardEventSeq, accountId, seq),
          await guardSession(session, epoch),
          ...(await useUp(ceremony, now)),
          queueAlert(ctx, alert),
        ],
        events: [{ ...added, a: accountId, k: 1 }],
        last: [insertPasskey(made, accountId, name, now)],
      });
      if (committed !== 'ok') return 'stale';
      return reply(ctx, sessionReply(accountId, account.display_name));
    },
  );
}

/** Finishes a passkey ceremony. Nothing is written before the answer of the passkey is checked. */
export async function verifyPasskey(ctx: Ctx, input: PasskeyVerify): Promise<Response> {
  const ceremony = await openCeremony(ctx, input);
  if (ceremony.p === 'signup') return fail('invite_invalid');
  return ceremony.p === 'add'
    ? addPasskey(ctx, ceremony, input)
    : assertPasskey(ctx, ceremony, input);
}
