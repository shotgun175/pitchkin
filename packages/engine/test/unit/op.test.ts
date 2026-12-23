import { describe, expect, it } from 'vitest';
import { parseWith } from '../../src/schemas/issues';
import { ENTITY_KINDS, KIND_ENTITY, OP_KINDS, OpRecordSchema } from '../../src/schemas/op';

const GROUP_ID = '0199f2a0-0000-7000-8000-0000000000aa';
const E1 = '0199f2a0-0000-7000-8000-000000000001';

const OP = {
  group_id: GROUP_ID,
  seq: 4,
  op_id: '0199f2a0-0000-7000-9000-000000000004',
  bundle_id: null,
  kind: 'expense.put',
  entity_kind: 'expense',
  entity_id: E1,
  rev: 1,
  prev_seq: null,
  undoes_seq: null,
  actor_seat_id: 's000000001',
  actor_kind: 'account',
  device_id: 'AbCdEfGh_-012345',
  state: { d: 'validateOpState checks the state itself' },
  patch: null,
  delta: { USD: { s000000001: 667, s000000002: -667 } },
  client_at: 1_792_022_400_000,
  created_at: 1_792_022_401_000,
  schema_v: 1,
  redacted_at: null,
};

/** The issues the envelope schema answers, or [] when it passes. */
const issuesOf = (input: unknown): unknown => {
  const result = parseWith(OpRecordSchema, input);
  return result.ok ? [] : result.issues;
};

describe('the op envelope (spec 7.3, 7.5)', () => {
  it('accepts an op row as phones receive it', () => {
    expect(parseWith(OpRecordSchema, OP)).toEqual({ ok: true, value: OP });
  });

  it('names seats by their short ids and every other entity by a UUID', () => {
    expect(
      issuesOf({ ...OP, kind: 'seat.add', entity_kind: 'seat', entity_id: 's000000001' }),
    ).toEqual([]);
    expect(issuesOf({ ...OP, entity_id: 'not-an-id' })).toEqual([
      { path: 'entity_id', code: 'id' },
    ]);
  });

  it('refuses an unknown kind, entity kind or actor, and a malformed device alias', () => {
    expect(issuesOf({ ...OP, kind: 'expense.edit' })).toEqual([{ path: 'kind', code: 'kind' }]);
    expect(issuesOf({ ...OP, entity_kind: 'person' })).toEqual([
      { path: 'entity_kind', code: 'entity_kind' },
    ]);
    expect(issuesOf({ ...OP, actor_kind: 'admin' })).toEqual([
      { path: 'actor_kind', code: 'enum' },
    ]);
    expect(issuesOf({ ...OP, device_id: 'short' })).toEqual([
      { path: 'device_id', code: 'device_id' },
    ]);
  });

  it('refuses a seq of 0, a schema version of 0 and a state that is not an object', () => {
    expect(issuesOf({ ...OP, seq: 0 })).toEqual([{ path: 'seq', code: 'amount' }]);
    expect(issuesOf({ ...OP, schema_v: 0 })).toEqual([
      { path: 'schema_v', code: 'schema_version' },
    ]);
    expect(issuesOf({ ...OP, state: [] })).toEqual([{ path: 'state', code: 'type' }]);
    expect(issuesOf({ ...OP, state: null })).toEqual([{ path: 'state', code: 'type' }]);
  });

  it('refuses a delta keyed by anything but a currency, then a seat', () => {
    expect(issuesOf({ ...OP, delta: { XAU: { s000000001: 1 } } })).toEqual([
      { path: 'delta', code: 'currency' },
    ]);
    expect(issuesOf({ ...OP, delta: { USD: { Sam: 1 } } })).toEqual([
      { path: 'delta.USD', code: 'seat_id' },
    ]);
    expect(
      issuesOf({ ...OP, delta: JSON.parse('{"USD":{"s000000001":1,"__proto__":{"x":1}}}') }),
    ).toEqual([{ path: 'delta.USD', code: 'seat_id' }]);
    expect(issuesOf({ ...OP, delta: JSON.parse('{"constructor":{"s000000001":1}}') })).toEqual([
      { path: 'delta', code: 'currency' },
    ]);
  });

  it('maps every op kind to its entity kind; undo and version.restore take their target kind', () => {
    expect(OP_KINDS).toHaveLength(31);
    expect(ENTITY_KINDS).toHaveLength(8);
    for (const kind of OP_KINDS) expect(kind in KIND_ENTITY, kind).toBe(true);
    expect([KIND_ENTITY['undo'], KIND_ENTITY['version.restore']]).toEqual([null, null]);
    expect(OP_KINDS.filter((kind) => KIND_ENTITY[kind] === 'event')).toEqual([
      'device.join',
      'device.signout',
      'link.set',
      'link.reset',
      'redact',
      'file.purge',
    ]);
  });
});
