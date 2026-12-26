import {
  GroupStateSchema,
  KnownOpSchema,
  parseWith,
  SeatStateSchema,
  type PhoneOp,
  type Rng,
} from '@pitchkin/engine';
import { seededRng, TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { describe, expect, it } from 'vitest';
import {
  addSeatOp,
  createGroupOp,
  groupBase,
  groupLifeOp,
  setGroupOp,
} from '../../../src/lib/groups/ops';
import type { GroupView } from '../../../src/lib/sync';
import { G, member } from '../sync/helpers/make';

const clock = testClock(TEST_EPOCH);
const rng = seededRng(1);
const TRIP = { name: 'Lakeside  trip ', type: 'trip', cur: 'EUR', me: 'Ana' } as const;
/** A view whose list has moved on while its rows have not. */
const view = (over: Partial<GroupView> = {}): GroupView => ({
  id: G,
  member: member(G, { rev: 9, epoch: 7 }),
  group: null,
  loading: false,
  rev: 3,
  epoch: 2,
  seats: [],
  entities: [],
  balances: {},
  ...over,
});
/** Holds an op to what the server takes. */
const isTaken = (op: PhoneOp): unknown => parseWith(KnownOpSchema, op);

describe('the op of a new group', () => {
  const made = (): Extract<PhoneOp, { k: 'group.create' }> => {
    const op = createGroupOp(TRIP, clock, rng);
    if (op.k !== 'group.create') throw new Error('not the op of a new group');
    return op;
  };

  it('is one that the server takes', () => {
    const op = made();
    expect(isTaken(op)).toMatchObject({ ok: true });
    expect(parseWith(GroupStateSchema, op.s)).toEqual({ ok: true, value: op.s });
    expect(op.s).toEqual({ name: 'Lakeside trip', t: 'trip', cur: 'EUR', simp: 0 });
    expect(op).toMatchObject({ at: clock.now(), create: { kind: 'group', seat: { name: 'Ana' } } });
    expect(op.id).not.toBe(op.g);
  });

  it('has every bit of its secret from the port', () => {
    const drawn: string[] = [];
    const heard: Rng = {
      fill: (bytes) => {
        rng.fill(bytes);
        drawn.push(String(bytes));
        return bytes;
      },
    };
    const op = createGroupOp(TRIP, clock, heard);
    if (op.k !== 'group.create') throw new Error('not the op of a new group');
    const text = atob(op.create.link.replaceAll('-', '+').replaceAll('_', '/'));
    const bytes = Uint8Array.from(text, (sign) => sign.charCodeAt(0));
    expect(bytes).toHaveLength(16);
    expect(drawn.filter((each) => each === String(bytes))).toHaveLength(1);
  });

  it('has a secret of its own', () => {
    const secrets = Array.from({ length: 200 }, () => made().create.link);
    for (const secret of secrets) expect(secret).toMatch(/^[\w-]{22}$/);
    expect(new Set(secrets).size).toBe(200);
    // All of its bits are drawn, at the end too.
    expect(new Set(secrets.map((secret) => secret.at(-1))).size).toBe(4);
    expect(secrets.join('')).toMatch(/-/);
    expect(secrets.join('')).toMatch(/_/);
  });
});

it('makes the op of a new person', () => {
  const [one, two] = [1, 2].map(() => addSeatOp(G, ' Bo\u{200B} ', clock, rng));
  if (one?.k !== 'seat.add' || two?.k !== 'seat.add') throw new Error('not the op of a person');
  expect(isTaken(one)).toMatchObject({ ok: true });
  expect(one).toMatchObject({ g: G, at: clock.now() });
  expect(parseWith(SeatStateSchema, one.s)).toEqual({ ok: true, value: one.s });
  expect(one.s).toEqual({ name: 'Bo', st: 'active' });
  expect([one.id, one.e]).not.toContain(two.id);
  expect(one.e).not.toBe(two.e);
});

describe('the ops of the settings', () => {
  const each = (over: Partial<GroupView> = {}): PhoneOp[] => {
    const base = groupBase(view(over));
    if (base === null) throw new Error('there is no base');
    return [
      setGroupOp(G, base, { name: ' New  name ' }, clock, rng),
      groupLifeOp('group.delete', G, base, clock, rng),
      groupLifeOp('group.restore', G, base, clock, rng),
    ];
  };

  it('are made on what the phone shows, also when the list has moved on', () => {
    for (const op of each()) {
      expect(isTaken(op)).toMatchObject({ ok: true });
      expect(op).toMatchObject({ g: G, at: clock.now(), b: 3, ep: 2 });
    }
    expect(each().map(({ k }) => k)).toEqual(['group.set', 'group.delete', 'group.restore']);
    expect(each()[0]).toMatchObject({ p: { name: 'New name' } });
  });

  it('name no epoch when the rows are of two', () => {
    for (const op of each({ epoch: null })) {
      expect(isTaken(op)).toMatchObject({ ok: true });
      expect(op).not.toHaveProperty('ep');
    }
  });

  it('are none while no settings are here', () => {
    expect(groupBase(view({ rev: null }))).toBeNull();
  });
});
