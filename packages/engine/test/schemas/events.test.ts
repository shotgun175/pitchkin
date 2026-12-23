import { describe, expect, it } from 'vitest';
import type { OpKind } from '../../src/schemas/op';
import { SUPPORTED_KINDS, validateOpState } from '../../src/schemas/validate';

const GROUP = '0199f2a0-0000-7000-8000-0000000000aa';
const ALIAS = 'Zk3_aB-9xQ2mN7pL';

/** Validates the state of one event of a group. */
const check = (kind: OpKind, state: Record<string, unknown>): unknown =>
  validateOpState({ kind, entity_kind: 'event', entity_id: GROUP, state });

const STATES: [OpKind, Record<string, unknown>][] = [
  ['device.join', { s: 's000000001', n: 0 }],
  ['device.join', { s: 's000000001', n: 1 }],
  ['device.signout', { s: 's000000001', ds: [ALIAS], by: 'claim' }],
  ['device.signout', { s: 's000000001', ds: [], by: 'member' }],
  ['device.signout', { s: 's000000001', ds: [ALIAS], by: 'self' }],
  ['device.signout', { s: 's000000001', ds: [ALIAS], by: 'owner' }],
  ['link.set', { on: 0 }],
  ['link.set', { on: 1 }],
  ['link.reset', { le: 2, ended: 3 }],
];

describe('the device and link events', () => {
  it('accepts 23 kinds', () => {
    expect(SUPPORTED_KINDS.size).toBe(23);
  });

  it.each(STATES)('accepts a %s state and refuses one more key', (kind, state) => {
    expect(check(kind, state)).toEqual({ ok: true, value: state });
    expect(check(kind, { ...state, secret: 'x' })).toEqual({
      ok: false,
      issues: [{ path: '', code: 'unknown_key' }],
    });
  });

  it.each<[OpKind, Record<string, unknown>, string, string]>([
    ['device.join', { s: GROUP, n: 0 }, 's', 'seat_id'],
    ['device.join', { s: 's000000001', n: 2 }, 'n', 'flag'],
    ['device.signout', { s: 's000000001', ds: ['x'], by: 'self' }, 'ds.0', 'device_id'],
    ['device.signout', { s: 's000000001', ds: [], by: 'nobody' }, 'by', 'enum'],
    ['link.set', { on: true }, 'on', 'flag'],
    ['link.reset', { le: -1, ended: 0 }, 'le', 'amount'],
    ['link.reset', { le: 2 }, 'ended', 'missing'],
  ])('refuses a %s state %j', (kind, state, path, code) => {
    expect(check(kind, state)).toEqual({ ok: false, issues: [{ path, code }] });
  });

  it('refuses an event kind on another entity', () => {
    const state = { on: 1 };
    expect(
      validateOpState({ kind: 'link.set', entity_kind: 'group', entity_id: GROUP, state }),
    ).toEqual({ ok: false, issues: [{ path: 'entity_kind', code: 'entity_kind' }] });
  });
});
