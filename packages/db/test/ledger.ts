import { env } from 'cloudflare:workers';
import { HOT_STATEMENTS, type HotStatement } from '../src/statements';

/** A value a statement binds; a list or a map is bound as its JSON text. */
type Bound = string | number | null | object;

/** Runs a hot statement and gives back what D1 says: the rows and the meta of the call. */
export function run<T = Record<string, unknown>>(
  name: HotStatement,
  ...values: Bound[]
): Promise<D1Result<T>> {
  return env.LEDGER.prepare(HOT_STATEMENTS[name])
    .bind(...values.map((v) => (typeof v === 'object' && v !== null ? JSON.stringify(v) : v)))
    .all<T>();
}

/** The rows of a hot statement. */
export async function read<T = Record<string, unknown>>(
  name: HotStatement,
  ...values: Bound[]
): Promise<T[]> {
  return (await run<T>(name, ...values)).results;
}

/** Runs any other statement of a test. */
export function sql<T = Record<string, unknown>>(
  statement: string,
  ...values: (string | number | null)[]
): Promise<D1Result<T>> {
  return env.LEDGER.prepare(statement)
    .bind(...values)
    .all<T>();
}

/** A time to stamp rows with. */
export const NOW = 1_792_022_400_000;

/** Adds groups, each with a link secret and a creator named after it. */
export async function addGroups(...ids: string[]): Promise<void> {
  await run(
    'insertGroups',
    ids.map((g) => ({
      g,
      kind: 'group',
      name: `Name of ${g}`,
      link_secret: `secret-${g}`,
      created_by: `creator-${g}`,
      created_at: NOW,
    })),
  );
}

/** An op as insertOps takes it. */
export function op(g: string, seq: number, fields: object = {}): object {
  return {
    g,
    seq,
    op_id: `${g}-op-${seq}`,
    bundle_id: null,
    kind: 'expense.put',
    entity_kind: 'expense',
    entity_id: `${g}-e-${seq}`,
    rev: 1,
    prev_seq: null,
    undoes_seq: null,
    actor_seat_id: 's1',
    actor_kind: 'guest',
    device_id: null,
    state: `{"n":${seq}}`,
    patch: null,
    delta: null,
    client_at: null,
    created_at: NOW,
    schema_v: 1,
    ...fields,
  };
}

/** Adds the ops of a group from one seq to another. */
export async function addOps(g: string, from: number, to: number): Promise<void> {
  await run(
    'insertOps',
    Array.from({ length: to - from + 1 }, (_, i) => op(g, from + i)),
  );
}

/** Adds a seat, active and unclaimed unless said otherwise. */
export async function addSeat(group_id: string, id: string, fields: object = {}): Promise<void> {
  const row = {
    group_id,
    id,
    name: `Name of ${id}`,
    account_id: null,
    household: null,
    status: 'active',
    merged_into: null,
    rev: 1,
    last_seq: 1,
    created_seq: 1,
    created_op_id: 'op-1',
    claimed_at: null,
    created_at: NOW,
    ...fields,
  };
  await run('insertSeats', [row]);
}

/** Adds an account. */
export async function addAccount(id: string): Promise<void> {
  await sql(
    'INSERT INTO accounts (id, display_name, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)',
    id,
    `Name of ${id}`,
    NOW,
  );
}

/** Adds a device with a push subscription, a guest's unless it has an account. */
export async function addDevice(id: string, account: string | null = null): Promise<void> {
  await sql(
    "INSERT INTO devices (id, secret_hash, kind, account_id, created_at, last_seen_at, expires_at, push_endpoint, push_p256dh, push_auth) VALUES (?1, x'01', CASE WHEN ?2 IS NULL THEN 'guest' ELSE 'account' END, ?2, ?3, ?3, ?3, 'https://push.example/x', 'key', 'auth')",
    id,
    account,
    NOW,
  );
}

/** Adds a grant of a device to a seat. */
export async function addGrant(
  device: string,
  group: string,
  seat: string,
  epoch = 1,
  revoked: number | null = null,
): Promise<void> {
  await sql(
    `INSERT INTO guest_grants (device_id, group_id, seat_id, link_epoch, notify, created_at, revoked_at) VALUES (?1, ?2, ?3, ?4, '{}', ?5, ?6)`,
    device,
    group,
    seat,
    epoch,
    NOW,
    revoked,
  );
}
