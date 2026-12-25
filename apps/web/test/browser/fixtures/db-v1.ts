import type { AccountEvent, OpRecord, SeatView } from '@pitchkin/engine';
import { TEST_EPOCH } from '@pitchkin/testkit';
import type { LocalEntity, LocalGroup, OutboxItem, SyncMeta } from '../../../src/lib/sync/types';
import {
  addBill,
  entity,
  G,
  local,
  queued,
  seat,
  seatView,
  TAG,
  uuid,
} from '../../node/sync/helpers/make';

// A database as version 1 of the app wrote it. Phones have such databases, so this file never changes:
// a new version of the schema brings a fixture of its own.

/** Dexie counts in tenths. */
const VERSION = 10;

/** The name, the key and the indexes of each table. */
const TABLES: [string, string | string[], (string | string[])[]][] = [
  ['meta', 'key', []],
  ['groups', 'id', []],
  ['seats', ['g', 'id'], ['g']],
  ['entities', ['g', 'id'], [['g', 'kind']]],
  ['ops', ['group_id', 'seq'], [['group_id', 'entity_id', 'seq']]],
  ['outbox', 'id', ['n']],
  ['events', 'seq', []],
  ['settings', 'key', []],
  ['signup', 'key', []],
];

/** The settings as they were then. */
type MetaV1 = Omit<SyncMeta, 'listed'>;

const meta: MetaV1 = {
  identity: { tag: TAG, account: uuid('account', 1) },
  accountSeq: 4,
  accountRev: 2,
  config: null,
  set: null,
  nextAt: TEST_EPOCH,
  backoff: 0,
  refresh: null,
  discarded: 2,
  wiped: true,
  asked: false,
};

const op: OpRecord = {
  group_id: G,
  seq: 1,
  op_id: uuid('op', 40),
  kind: 'seat.add',
  entity_kind: 'seat',
  entity_id: seat(1),
  rev: 1,
  bundle_id: null,
  prev_seq: null,
  undoes_seq: null,
  actor_seat_id: seat(1),
  actor_kind: 'account',
  device_id: null,
  state: { name: 'Ana', st: 'active' },
  patch: null,
  delta: null,
  client_at: TEST_EPOCH,
  created_at: TEST_EPOCH,
  schema_v: 1,
  redacted_at: null,
};

/** What the database holds, by table. */
export const V1: {
  meta: MetaV1;
  group: LocalGroup;
  seat: SeatView;
  entity: LocalEntity;
  op: OpRecord;
  item: OutboxItem;
  event: AccountEvent;
  theme: 'dark';
  signup: Record<string, unknown>;
} = {
  meta,
  group: local(G, { cursor: 6 }),
  seat: seatView(seat(1)),
  entity: entity(uuid('thing', 1)),
  op,
  item: queued(addBill(3), 1),
  event: { seq: 1, kind: 'device.signin', payload: null, at: TEST_EPOCH },
  theme: 'dark',
  signup: {
    invite: { id: 'i'.repeat(22), secret: 's'.repeat(43) },
    name: 'Ana',
    email: 'ana@example.com',
    uid: 'uid',
    step: 'verify',
    made: true,
    sent: false,
    startedAt: TEST_EPOCH,
  },
};

/** The rows as they lie in the tables. */
const ROWS: Record<string, object[]> = {
  meta: [{ key: 'sync', value: V1.meta }],
  groups: [V1.group],
  seats: [{ ...V1.seat, g: G }],
  entities: [V1.entity],
  ops: [V1.op],
  outbox: [V1.item],
  events: [V1.event],
  settings: [{ key: 'theme', value: V1.theme }],
  signup: [{ key: 'state', value: V1.signup }],
};

/** Writes the database with the browser's own calls. */
export function writeV1(name: string): Promise<void> {
  return new Promise((done, fail) => {
    const request = indexedDB.open(name, VERSION);
    request.onerror = () => fail(request.error ?? new Error('not opened'));
    request.onupgradeneeded = () => {
      for (const [table, keyPath, indexes] of TABLES) {
        const store = request.result.createObjectStore(table, { keyPath });
        for (const index of indexes) {
          const title = typeof index === 'string' ? index : `[${index.join('+')}]`;
          store.createIndex(title, index, { unique: title === 'n' });
        }
        for (const row of ROWS[table] ?? []) store.add(row);
      }
    };
    request.onsuccess = () => {
      request.result.close();
      done();
    };
  });
}
