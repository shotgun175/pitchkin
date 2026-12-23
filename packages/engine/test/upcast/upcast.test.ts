import { describe, expect, it } from 'vitest';
import { expenseEffect } from '../../src/fold/effects';
import { ExpenseStateSchema } from '../../src/schemas/expense';
import { parseWith } from '../../src/schemas/issues';
import type { OpRecord } from '../../src/schemas/op';
import { parseOpRecord, SUPPORTED_KINDS, validateOpState } from '../../src/schemas/validate';
import { checkExpense } from '../../src/splits/owed';
import { upcast } from '../../src/upcast';
import { ENGINE_VERSIONS, SCHEMA_VERSION } from '../../src/version';
import { ENGINE_STATES, OP_FIXTURES, type FrozenOp } from './fixtures';

/** The envelope columns a frozen op leaves out. */
const ENVELOPE = {
  group_id: '0199f2a0-0000-7000-8000-0000000000aa',
  seq: 1,
  op_id: '0199f2a0-0000-7000-9000-000000000001',
  bundle_id: null,
  rev: 1,
  prev_seq: null,
  undoes_seq: null,
  actor_seat_id: null,
  actor_kind: 'system',
  device_id: null,
  patch: null,
  delta: null,
  client_at: null,
  created_at: 1_792_022_400_000,
  redacted_at: null,
};

/** A frozen op as a full op row. */
function rowOf(frozen: FrozenOp): OpRecord {
  const parsed = parseOpRecord({ ...ENVELOPE, ...frozen });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  return parsed.value;
}

describe('upcasters (spec 7.11, 12.3)', () => {
  it('freezes an op of every kind this engine accepts at the current schema version', () => {
    expect(Object.keys(OP_FIXTURES[SCHEMA_VERSION] ?? {}).sort()).toEqual(
      [...SUPPORTED_KINDS].sort(),
    );
  });

  for (const [version, fixtures] of Object.entries(OP_FIXTURES)) {
    for (const [kind, frozen] of Object.entries(fixtures)) {
      it(`lifts the frozen v${version} ${kind} op to a state the latest schema accepts, the same twice as once`, () => {
        expect([frozen.kind, frozen.schema_v]).toEqual([kind, Number(version)]);
        const once = upcast(rowOf(frozen));
        expect(upcast(once)).toEqual(once);
        expect(validateOpState(once)).toEqual({ ok: true, value: once.state });
      });
    }
  }

  it('refuses an op from a newer engine and a schema version below 1', () => {
    const row = rowOf(OP_FIXTURES[1]?.['group.create'] as FrozenOp);
    expect(() => upcast({ ...row, schema_v: SCHEMA_VERSION + 1 })).toThrow('schema_too_new');
    expect(() => upcast({ ...row, schema_v: 0 })).toThrow('schema_version');
  });
});

describe('engine versions (spec 7.7, 12.3)', () => {
  it('freezes money states for every engine version', () => {
    for (const version of ENGINE_VERSIONS)
      expect(Object.keys(ENGINE_STATES[version] ?? {}).length).toBeGreaterThan(0);
  });

  for (const [version, states] of Object.entries(ENGINE_STATES)) {
    for (const [name, frozen] of Object.entries(states)) {
      it(`keeps the recorded result of ${name} under engine version ${version}`, () => {
        const parsed = parseWith(ExpenseStateSchema, frozen.state);
        if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
        expect(parsed.value.eng).toBe(Number(version));
        expect(checkExpense(parsed.value, frozen.entity_id)).toEqual([]);
        expect(expenseEffect(parsed.value)).toEqual(frozen.effect);
      });
    }
  }
});
