import { env } from 'cloudflare:workers';
import { newEntityId, newShortId } from '@pitchkin/engine';
import { seededRng, TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { deviceTag } from '../../src/auth/alias';
import { sha256 } from '../../src/auth/keys';
import { newDevice, newSecret } from '../../src/auth/mint';
import { toB64url } from '../../src/ports/b64';

const rng = seededRng(6);
const clock = testClock(TEST_EPOCH);
const DAY = 86_400_000;

/** Runs a statement on the local ledger. */
async function run(sql: string, ...values: (string | number | null | Uint8Array)[]): Promise<void> {
  await env.LEDGER.prepare(sql)
    .bind(...values)
    .run();
}

/** Adds an account and gives its id. */
export async function makeAccount(
  options: {
    role?: 'member' | 'owner';
    status?: string;
    epoch?: number;
    name?: string;
    email?: string;
  } = {},
): Promise<string> {
  const id = newEntityId(clock, rng);
  const { role = 'member', status = 'active', epoch = 1, name = 'Ana', email = null } = options;
  await run(
    'INSERT INTO accounts (id, display_name, role, status, session_epoch, created_at, updated_at, email) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?7)',
    id,
    name,
    role,
    status,
    epoch,
    TEST_EPOCH,
    email,
  );
  return id;
}

/** What a test says about a device; everything else is a live session of a guest, seen just now. */
export type DeviceOptions = {
  account?: string;
  epoch?: number;
  authAt?: number | null;
  lastSeenAt?: number;
  expiresAt?: number;
  revokedAt?: number | null;
  endpoint?: string | null;
  opsDay?: string;
  opsN?: number;
  opsBytes?: number;
  rowsDay?: string;
  rowsN?: number;
};

/** Adds a device, a guest's unless it has an account, and gives its id and its cookie. */
export async function makeDevice(
  options: DeviceOptions = {},
): Promise<{ id: string; cookie: string }> {
  const { id, secret, hash } = await newDevice(rng);
  const { account = null, epoch = 1, authAt = null, lastSeenAt = TEST_EPOCH } = options;
  await run(
    `INSERT INTO devices (id, secret_hash, kind, account_id, session_epoch, auth_at, label, locale, created_at,
      last_seen_at, expires_at, revoked_at, push_endpoint, push_p256dh, push_auth, ops_day, ops_n, rows_day, rows_n,
      ops_bytes)
    VALUES (?1, ?2, CASE WHEN ?3 IS NULL THEN 'guest' ELSE 'account' END, ?3, CASE WHEN ?3 IS NULL THEN NULL ELSE ?4 END,
      ?5, 'Safari on iPhone', 'en', ?6, ?6, ?7, ?8, ?9, CASE WHEN ?9 IS NULL THEN NULL ELSE 'key' END,
      CASE WHEN ?9 IS NULL THEN NULL ELSE 'auth' END, ?10, ?11, ?12, ?13, ?14)`,
    id,
    hash,
    account,
    epoch,
    authAt,
    lastSeenAt,
    options.expiresAt ?? TEST_EPOCH + 90 * DAY,
    options.revokedAt ?? null,
    options.endpoint ?? null,
    options.opsDay ?? null,
    options.opsN ?? 0,
    options.rowsDay ?? null,
    options.rowsN ?? 0,
    options.opsBytes ?? 0,
  );
  return { id, cookie: `${id}.${secret}` };
}

/** Adds a group and gives its id. */
export async function makeGroup(
  options: {
    id?: string;
    name?: string;
    linkEpoch?: number;
    deletedAt?: number | null;
    purgingAt?: number | null;
  } = {},
): Promise<string> {
  const {
    id = newEntityId(clock, rng),
    name = 'Lakeside cabin',
    linkEpoch = 1,
    deletedAt = null,
    purgingAt = null,
  } = options;
  await run(
    `INSERT INTO groups (id, kind, name, link_secret, link_epoch, created_at, last_activity_at, deleted_at, purging_at)
    VALUES (?1, 'group', ?2, 'abcdefghijklmnopqrstuv', ?3, ?4, ?4, ?5, ?6)`,
    id,
    name,
    linkEpoch,
    TEST_EPOCH,
    deletedAt,
    purgingAt,
  );
  return id;
}

/** Adds a name to a group and gives its id. */
export async function makeSeat(
  group: string,
  options: { name?: string; account?: string; status?: string } = {},
): Promise<string> {
  const id = newShortId(rng);
  await run(
    "INSERT INTO seats (group_id, id, name, account_id, status, last_seq, created_seq, created_op_id, created_at) VALUES (?1, ?2, ?3, ?4, ?5, 1, 1, 'op-1', ?6)",
    group,
    id,
    options.name ?? 'Bo',
    options.account ?? null,
    options.status ?? 'active',
    TEST_EPOCH,
  );
  return id;
}

/** Gives a device a name in a group as a guest. */
export async function makeGrant(
  device: string,
  group: string,
  seat: string,
  options: { linkEpoch?: number; revokedAt?: number | null } = {},
): Promise<void> {
  await run(
    'INSERT INTO guest_grants (device_id, group_id, seat_id, link_epoch, created_at, revoked_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)',
    device,
    group,
    seat,
    options.linkEpoch ?? 1,
    TEST_EPOCH,
    options.revokedAt ?? null,
  );
}

/** The tag of a device, which its syncs carry. */
export function tagOf(deviceId: string): Promise<string> {
  return deviceTag(deviceId);
}

/** An invite as its link carries it. */
export type Invite = { id: string; secret: string };

/** Adds an invite, good for 14 days unless a test says otherwise. */
export async function makeInvite(
  createdBy: string,
  options: {
    expiresAt?: number;
    usedAt?: number;
    revokedAt?: number;
    group?: string;
    seat?: string;
  } = {},
): Promise<Invite> {
  const id = (await newDevice(rng)).id;
  const { secret, hash } = await newSecret(rng);
  await run(
    `INSERT INTO invites (id, secret_hash, created_by, group_id, seat_id, created_at, expires_at, used_at, revoked_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
    id,
    hash,
    createdBy,
    options.group ?? null,
    options.seat ?? null,
    TEST_EPOCH,
    options.expiresAt ?? TEST_EPOCH + 14 * DAY,
    options.usedAt ?? null,
    options.revokedAt ?? null,
  );
  return { id, secret };
}

/** Stores the hash of the invite that starts an environment, as the owner's script does. */
export async function makeOwnerInvite(until: number | null = TEST_EPOCH + 1): Promise<Invite> {
  const { secret } = await newSecret(rng);
  const put = 'INSERT INTO meta (key, value) VALUES (?1, ?2)';
  await run(put, 'owner_invite_hash', toB64url(await sha256(secret)));
  if (until !== null) await run(put, 'owner_invite_until', String(until));
  return { id: 'owner', secret };
}

/** Adds a recovery code of an account, by the text whose hash is stored. */
export async function makeCode(account: string, code: string, usedAt?: number): Promise<void> {
  await run(
    'INSERT INTO recovery_codes (code_hash, account_id, created_at, used_at) VALUES (?1, ?2, ?3, ?4)',
    await sha256(code),
    account,
    TEST_EPOCH,
    usedAt ?? null,
  );
}
