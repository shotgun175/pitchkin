import { HOT_STATEMENTS, type AccountRow, type PasskeyAccountRow } from '@pitchkin/db';
import { newEntityId, type PasskeyOptions, type PasskeyVerify } from '@pitchkin/engine';
import { meOf } from '../auth/alias';
import type { Challenge } from '../auth/challenge-cookie';
import { requireInvite, type GoodInvite } from '../auth/invite';
import type { Session } from '../auth/session';
import {
  event,
  guardSession,
  mintAccountSession,
  queueAlert,
  requireNoOther,
  requireSignedOut,
  sessionReply,
  stmt,
} from '../auth/sign-in';
import { createAccount, insertPasskey } from '../auth/signup';
import { beginCeremony, openCeremony, refusePasskey, useCeremony, useUp } from '../auth/webauthn';
import { labelOf } from '../auth/label';
import { ownerAlertStmt } from '../jobs/thresholds';
import { requireCap } from '../limits';
import { requireLevel } from '../mw/level';
import { fail, reply } from '../mw/problem';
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

/** What a phone lists the passkey of a new account under: the person has not given a name yet. */
const NEW_USER = 'Pitchkin';

/** Begins a passkey ceremony: what the phone passes to its browser, and the cookie that binds it. */
export async function passkeyOptions(ctx: Ctx, input: PasskeyOptions): Promise<Response> {
  const { passkeys, db, clock, rng } = ctx.deps;
  const { purpose } = input;
  if (purpose === 'signup') {
    const { id: i } = await requireInvite(ctx, input.invite);
    requireSignedOut(ctx);
    // The passkey is made for the id that the account will have.
    const a = newEntityId(clock, rng);
    const challenge = await beginCeremony(ctx, { p: purpose, a, i });
    const about = { accountId: a, userName: NEW_USER, exclude: [] };
    return reply(ctx, { options: await passkeys.registration({ challenge, ...about }) });
  }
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

/**
 * Refuses a sign-in whose count went back, and tells the account's history and the owner of it, once: there
 * may be a copy of the passkey.
 */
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
      await useUp(ceremony, now),
    ],
    events: [{ ...refused, device_id: session?.deviceId ?? null, a, k: 1 }],
    last: [ownerAlertStmt('wa_counter_regression', now)],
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
  let taken = false;
  // Only who holds the passkey comes as far as this, so nobody else can use up its day. Once is enough
  // for a write that is planned twice.
  const takeOne = async (accountId: string): Promise<void> => {
    if (!taken) await requireCap(ctx, 'passkey', accountId);
    taken = true;
  };

  return useCeremony(ctx, ceremony, fresh ? 'account' : 'none', read, async (row) => {
    // D1 gives a blob as an array of numbers.
    const credential = { id, publicKey: new Uint8Array(row.public_key), signCount: row.sign_count };
    const answer = { response, challenge: ceremony.c, credential };
    const result = await deps.passkeys.verifyAuthentication(answer);
    if (result === null) return refusePasskey(ctx);
    const { account_id: accountId, display_name: name } = row;
    if (result === 'counter') {
      // This refusal writes too, to the history of the account.
      await takeOne(accountId);
      return refuseCounter(ctx, ceremony, row);
    }
    if (fresh && accountId !== ctx.session?.accountId) return fail('forbidden');
    if (row.status !== 'active') return fail('account_deactivated');
    requireNoOther(ctx, accountId);
    await takeOne(accountId);
    const me = await mintAccountSession(ctx, {
      accountId,
      eventSeq: row.event_seq,
      epoch: row.session_epoch,
      how: 'passkey',
      fresh: true,
      passkeyCreatedAt: row.created_at,
      label: labelOf(ctx),
      locale: fresh ? (ctx.session?.locale ?? locale) : locale,
      first: [await useUp(ceremony, now)],
      last: [stmt(HOT_STATEMENTS.usePasskey, id, result.newCount, now)],
    });
    return me === 'stale' ? me : reply(ctx, sessionReply(accountId, name, me));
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
      const alert = { accountId, deviceId, seq: seq + 1, kind: 'passkey.added' as const, label };
      const committed = await commitWrites(deps.db, now, {
        ...emptyWriteSet(),
        first: [
          stmt(HOT_STATEMENTS.guardEventSeq, accountId, seq),
          await guardSession(session, epoch),
          await useUp(ceremony, now),
          queueAlert(ctx, alert),
        ],
        events: [{ ...added, a: accountId, k: 1 }],
        last: [insertPasskey(made, accountId, name, now)],
      });
      if (committed !== 'ok') return 'stale';
      const me = await meOf(deviceId, accountId);
      return reply(ctx, sessionReply(accountId, account.display_name, me));
    },
  );
}

/** Makes an account from an invite and a new passkey. */
async function signUp(ctx: Ctx, ceremony: Challenge, input: PasskeyVerify): Promise<Response> {
  const { deps, now } = ctx;
  const { response, displayName, locale, label = null } = input;
  if (displayName === undefined) {
    const issues = [{ path: 'displayName', code: 'missing' }];
    return fail('name_invalid', { details: { reason: 'invalid', issues } });
  }
  const passkey = await deps.passkeys.verifyRegistration({ response, challenge: ceremony.c });
  if (passkey === null) return refusePasskey(ctx);
  // The invite is checked by its secret again, since the cookie gives no right to anything.
  const read = async (): Promise<GoodInvite & { event_seq: number }> => ({
    ...(await requireInvite(ctx, input.invite)),
    event_seq: 0,
  });
  return useCeremony(ctx, ceremony, 'none', read, async (invite) => {
    requireSignedOut(ctx);
    const made = await createAccount(ctx, {
      id: ceremony.a ?? '',
      displayName,
      email: null,
      locale,
      invite,
      passkey,
      passkeyLabel: label,
      label: labelOf(ctx),
      first: [await useUp(ceremony, now)],
    });
    return made === 'stale' ? made : reply(ctx, made);
  });
}

/** Finishes a passkey ceremony. Nothing is written before the answer of the passkey is checked. */
export async function verifyPasskey(ctx: Ctx, input: PasskeyVerify): Promise<Response> {
  const ceremony = await openCeremony(ctx, input);
  if (ceremony.p === 'signup') return signUp(ctx, ceremony, input);
  return ceremony.p === 'add'
    ? addPasskey(ctx, ceremony, input)
    : assertPasskey(ctx, ceremony, input);
}
