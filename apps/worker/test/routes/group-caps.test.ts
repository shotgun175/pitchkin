import type { SeatRow } from '@pitchkin/db';
import {
  balancesOf,
  CURRENCY_EXPONENTS,
  foldOps,
  MAX_GROUP_CURRENCIES,
  MAX_GROUP_SEATS,
  type Effect,
  type OpResult,
} from '@pitchkin/engine';
import { checkProperty } from '@pitchkin/testkit';
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { balancesWith, capReason, countsAfter, countsOf } from '../../src/write/group-caps';
import {
  adds,
  ana,
  bill,
  G,
  guest,
  op,
  puts,
  refused,
  seatNo,
  startedGroup,
  type Tables,
  uuid,
} from '../helpers/plan';

const E = uuid(1);
const F = uuid(2);
const CURRENCIES = [...CURRENCY_EXPONENTS.keys()].slice(0, 21);

/** A seat row of a group. */
const seatRow = (id: string, status = 'active'): SeatRow => ({
  group_id: G,
  id,
  name: 'Cy',
  account_id: null,
  household: null,
  status,
  merged_into: null,
  rev: 1,
  last_seq: 1,
  created_seq: 1,
  created_op_id: 'op-1',
  claimed_at: null,
  created_at: 0,
});

/** Ana's group with n active names in all; the made-up ones start at seat 100. */
function crowded(n: number): Tables {
  const tables = startedGroup();
  const seats = tables.seats.get(G) ?? [];
  const more = Array.from({ length: n - seats.length }, (_, i) => seatRow(seatNo(100 + i)));
  tables.seats.set(G, [...seats, ...more]);
  return tables;
}

/** The reason of a refusal, or the status. */
const reasonOf = (result: OpResult): unknown =>
  'reason' in result ? result.reason : result.status;

describe('counting names and currencies', () => {
  const seats = [seatRow('a'), seatRow('b', 'removed'), seatRow('c', 'merged')];

  it('counts an active name always, and a removed or merged one while it has a balance', () => {
    expect(countsOf(seats, {})).toEqual({ seats: 1, currencies: 0 });
    expect(countsOf(seats, { USD: { a: 1, b: -1 } })).toEqual({ seats: 2, currencies: 1 });
    expect(countsOf(seats, { USD: { b: 1, c: -1 }, JPY: { b: 5, a: -5 } })).toEqual({
      seats: 3,
      currencies: 2,
    });
  });

  it('refuses only what raises a count and leaves it above its cap', () => {
    const caps = { seats: 4, currencies: 2 };
    const at = (seats_: number, currencies: number) => ({ seats: seats_, currencies });
    expect(capReason(at(3, 1), at(4, 2), caps)).toBeNull();
    expect(capReason(at(4, 2), at(5, 2), caps)).toBe('seat_cap');
    expect(capReason(at(4, 2), at(4, 3), caps)).toBe('currency_cap');
    expect(capReason(at(9, 9), at(9, 9), caps)).toBeNull();
    expect(capReason(at(9, 9), at(8, 8), caps)).toBeNull();
    expect(capReason(at(9, 1), at(8, 3), caps)).toBe('currency_cap');
  });

  it('adds a change to balances without touching them, and finds one that is too large', () => {
    const before: Effect = { USD: { a: 5, b: -5 }, JPY: { a: 1, b: -1 } };
    const copy = structuredClone(before);
    expect(balancesWith(before, { USD: { a: -5, b: 5 }, KWD: { a: 2, c: -2 } })).toEqual({
      JPY: { a: 1, b: -1 },
      KWD: { a: 2, c: -2 },
    });
    expect(balancesWith({ USD: { a: Number.MAX_SAFE_INTEGER } }, { USD: { a: 1 } })).toBeNull();
    expect(balancesWith({ USD: { a: -Number.MAX_SAFE_INTEGER } }, { USD: { a: -1 } })).toBeNull();
    expect(before).toEqual(copy);
  });

  it('reads the names a few times, not once more for each name', () => {
    const real = Object.keys.bind(Object);
    let read = 0;
    const spy = vi.spyOn(Object, 'keys').mockImplementation((value: object) => {
      const keys = real(value);
      read += keys.length;
      return keys;
    });
    const row = (n: number): Effect => ({
      USD: Object.fromEntries(Array.from({ length: 200 }, (_, i) => [seatNo(i), n])),
    });
    const settled = balancesWith(row(5), row(-5));
    spy.mockRestore();
    expect(settled).toEqual({});
    expect(read).toBeLessThan(2_000);
  });

  it('keeps the counts up to date from each change alone', () => {
    const cell = fc.record({
      cur: fc.constantFrom('USD', 'JPY', 'KWD'),
      seat: fc.constantFrom('a', 'b', 'c'),
      n: fc.integer({ min: -2, max: 2 }),
    });
    checkProperty(
      fc.property(fc.array(cell, { maxLength: 12 }), (cells) => {
        let balances: Effect = {};
        let counts = countsOf(seats, balances);
        for (const { cur, seat, n } of cells) {
          const delta = n === 0 ? {} : { [cur]: { [seat]: n } };
          const next = balancesWith(balances, delta) as Effect;
          const active = (id: string): boolean => id === 'a';
          counts = countsAfter(counts, { active, balances }, { active, balances: next }, [seat]);
          balances = next;
          expect(counts).toEqual(countsOf(seats, balances));
        }
      }),
    );
  });

  it('leaves the largest balances a group can have far from the limit of a value', () => {
    const row = Object.fromEntries(
      Array.from({ length: MAX_GROUP_SEATS }, (_, i) => [seatNo(i), -Number.MAX_SAFE_INTEGER]),
    );
    const all = Object.fromEntries(
      CURRENCIES.slice(0, MAX_GROUP_CURRENCIES).map((cur) => [cur, row]),
    );
    expect(new TextEncoder().encode(JSON.stringify(all)).byteLength).toBeLessThan(125_000);
  });
});

describe('the most names of a group', () => {
  it('is 200 for an account, and nothing of the next one is written', () => {
    const tables = crowded(199);
    expect(tables.one(ana, adds(seatNo(3))).status).toBe(200);
    expect(refused(tables, adds(seatNo(4)))).toMatchObject({
      status: 422,
      code: 'rejected',
      reason: 'seat_cap',
    });
    // A bill between active names raises nothing.
    expect(tables.one(ana, puts(E, 0, bill(E, [seatNo(0), seatNo(3)]))).status).toBe(200);
  });

  it('is 150 for everybody who is there by the link, whatever their phone', () => {
    const tables = crowded(149);
    expect(tables.one(guest(), adds(seatNo(3))).status).toBe(200);
    expect(refused(tables, adds(seatNo(4)), guest())).toMatchObject({ reason: 'seat_cap' });
    // An account that is a guest here has a phone of its own, and no more names for that.
    const visitor = { ...guest(), account: uuid(9, 0xc) };
    expect(refused(tables, adds(seatNo(4)), visitor)).toMatchObject({ reason: 'seat_cap' });
    expect(tables.one(ana, adds(seatNo(5))).status).toBe(200);
  });

  it('counts the names that the request added before', () => {
    const tables = crowded(198);
    const { results } = tables.send(
      ana,
      [3, 4, 5].map((i) => adds(seatNo(i))),
    );
    expect(results.map(reasonOf)).toEqual([200, 200, 'seat_cap']);
  });

  it('does not count names that were added and removed again', () => {
    const tables = crowded(3);
    const gone = Array.from({ length: 300 }, (_, i) => seatRow(seatNo(1_000 + i), 'removed'));
    tables.seats.set(G, [...(tables.seats.get(G) ?? []), ...gone]);
    expect(countsOf(tables.seats.get(G) ?? [], tables.balances()).seats).toBe(3);
    expect(tables.one(guest(), adds(seatNo(3))).status).toBe(200);
  });

  it('stops a delete that gives a removed name a balance again', () => {
    const [S0, S1, S2] = [seatNo(0), seatNo(1), seatNo(2)] as const;
    const tables = startedGroup();
    // Two bills that cancel each other for S2, who is then removed.
    tables.send(ana, [
      puts(E, 0, bill(E, [S1, S2])),
      puts(F, 0, bill(F, [S1, S2], { pay: [{ s: S2, a: 1_000 }] })),
    ]);
    expect(tables.balances()).toEqual({});
    tables.changeSeat(S2, { status: 'removed' });
    const rows = tables.seats.get(G) ?? [];
    const extra = (n: number) => Array.from({ length: n }, (_, i) => seatRow(seatNo(100 + i)));
    tables.seats.set(G, [...rows, ...extra(198)]);
    expect(refused(tables, op('expense.delete', { e: F, b: 1 }))).toMatchObject({
      reason: 'seat_cap',
    });
    tables.seats.set(G, [...rows, ...extra(197)]);
    expect(tables.one(ana, op('expense.delete', { e: F, b: 1 })).status).toBe(200);
    expect(tables.balances()).toEqual({ USD: { [S1]: 500, [S2]: -500 } });
    // Above the cap an op that raises nothing still lands.
    tables.seats.set(G, [...rows, ...extra(230)]);
    expect(tables.one(ana, puts(uuid(3), 0, bill(uuid(3), [S0, S1]))).status).toBe(200);
  });
});

describe('the most currencies of a group', () => {
  it('is 20 with a balance, and one is free again when its last bill is deleted', () => {
    const tables = startedGroup();
    const ids = CURRENCIES.map((_, i) => uuid(10 + i));
    const all = CURRENCIES.map((cur, i) =>
      puts(ids[i] as string, 0, bill(ids[i] as string, [seatNo(0), seatNo(1)], { cur })),
    );
    expect(tables.send(ana, all.slice(0, 20)).results.every(({ status }) => status === 200)).toBe(
      true,
    );
    expect(refused(tables, all[20] as never)).toMatchObject({ reason: 'currency_cap' });
    // In a currency that is there already, one more bill lands.
    const same = puts(E, 0, bill(E, [seatNo(0), seatNo(1)], { cur: CURRENCIES[4] as string }));
    expect(tables.one(ana, same).status).toBe(200);
    tables.one(ana, op('expense.delete', { e: ids[7], b: 1 }));
    expect(tables.one(ana, all[20] as never).status).toBe(200);
  });
});

describe('any list of ops', () => {
  it('leaves a group at its caps or below, and its counts and balances true to the log', () => {
    const caps = { seats: 4, currencies: 2, guestSeatMargin: 1 };
    const step = fc.record({
      what: fc.constantFrom('add', 'put', 'put', 'put', 'delete', 'remove'),
      n: fc.nat({ max: 5 }),
      m: fc.nat({ max: 5 }),
      cur: fc.constantFrom('USD', 'JPY', 'KWD'),
      byGuest: fc.boolean(),
    });
    let capped = 0;
    checkProperty(
      fc.property(fc.array(step, { minLength: 5, maxLength: 40 }), (steps) => {
        const tables = startedGroup(2);
        for (const { what, n, m, cur, byGuest } of steps) {
          const e = uuid(1 + n);
          const old = tables.entities.get(`${G}/${e}`);
          const [a, b] = [seatNo(n), seatNo(m)];
          if (what === 'remove') {
            const free = !Object.values(tables.balances()).some((row) => row[a] !== undefined);
            if (n > 1 && free) tables.changeSeat(a, { status: 'removed' });
            continue;
          }
          const made =
            what === 'add'
              ? adds(a)
              : what === 'delete'
                ? op('expense.delete', { e, b: old?.rev ?? 1 })
                : puts(
                    e,
                    old?.rev ?? 0,
                    bill(e, [...new Set([a, b])], { cur, pay: [{ s: b, a: 1_000 }] }),
                  );
          const reason = reasonOf(tables.one(byGuest ? guest() : ana, made, { caps }));
          if (reason === 'seat_cap' || reason === 'currency_cap') capped += 1;
          const counts = countsOf(tables.seats.get(G) ?? [], tables.balances());
          expect(counts.seats).toBeLessThanOrEqual(4);
          expect(counts.currencies).toBeLessThanOrEqual(2);
        }
        expect(tables.balances()).toEqual(balancesOf(foldOps(G, tables.logOf(G))));
      }),
    );
    expect(capped).toBeGreaterThan(10);
  });
});
