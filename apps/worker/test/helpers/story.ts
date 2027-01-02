import { applyOp, balancesOf, emptyFold, type GroupFold, type OpRecord } from '@pitchkin/engine';
import type { OpResult, PhoneOp, SeatState } from '@pitchkin/engine';
import fc from 'fast-check';
import { expect } from 'vitest';
import type { stored } from './apply';
import { adds, bill, comments, op, puts, renames, restores, seatNo, undoes } from './plan';

/** One thing a person does: who, what, to which of a few things, and how far behind their phone is. */
export type Step = {
  who: number;
  what: (typeof WHATS)[number];
  n: number;
  m: number;
  cur: string;
  tot: number;
  behind: number;
};

const WHATS = [
  'add',
  'put',
  'put',
  'put',
  'put',
  'put',
  'put',
  'delete',
  'delete',
  'comment',
  'comment',
  'uncomment',
  'rename',
  'settings',
  'undo',
  'undo',
  'restore',
  'restore',
  'away or back',
] as const;

/** Any list of requests of a few steps each; a request is of one person. */
export const storyArb: fc.Arbitrary<Step[][]> = fc.array(
  fc
    .tuple(
      fc.nat({ max: 3 }),
      fc.array(
        fc.record({
          what: fc.constantFrom(...WHATS),
          n: fc.nat({ max: 4 }),
          m: fc.nat({ max: 5 }),
          cur: fc.constantFrom('USD', 'JPY', 'KWD'),
          tot: fc.integer({ min: 1, max: 9_999 }),
          behind: fc.constantFrom(0, 0, 0, 0, 1, 2),
        }),
        { minLength: 1, maxLength: 5, size: 'max' },
      ),
    )
    .map(([who, steps]) => steps.map((step) => ({ who, ...step }))),
  { minLength: 2, maxLength: 12, size: 'max' },
);

/** The ids of the things in a story: its group, a few bills and a few comments. */
export type Cast = { g: string; bills: string[]; comments: string[] };

/** The op a step stands for on what the log says now. Most are possible, and some are not. */
export function opOf(cast: Cast, fold: GroupFold, log: readonly OpRecord[], step: Step): PhoneOp {
  const { g } = cast;
  const { what, n, m, cur, tot, behind } = step;
  const base = (rev: number | undefined): number =>
    rev === undefined ? 0 : Math.max(1, rev - behind);
  /** A live thing where there is one, or now and then any id. */
  const pick = (ids: readonly string[]): string => {
    const live = ids.filter((id) => fold.entities.get(id)?.deleted === false);
    return (behind < 2 ? live[n % Math.max(1, live.length)] : undefined) ?? (ids[n] as string);
  };
  const lifecycle = (): PhoneOp =>
    op(fold.group?.deleted ? 'group.restore' : 'group.delete', { g, b: base(fold.group?.rev) });
  // A group that was put away mostly comes back at once, or nothing else would happen.
  if (what === 'away or back' || (fold.group?.deleted && m > 1)) return lifecycle();
  if (what === 'add') return adds(seatNo(m), `Name ${tot}`, { g });
  if (what === 'comment')
    return comments(cast.comments[n] as string, pick(m === 5 ? cast.comments : cast.bills), { g });
  if (what === 'uncomment') {
    const e = pick(cast.comments);
    return op('comment.delete', { g, e, b: base(fold.entities.get(e)?.rev) });
  }
  if (what === 'delete') {
    const e = pick(cast.bills);
    return op('expense.delete', { g, e, b: base(fold.entities.get(e)?.rev) });
  }
  if (what === 'rename')
    return renames(
      seatNo(m),
      base(fold.seats.get(seatNo(m))?.rev),
      [{ name: `Other ${tot}` }, { hh: `House ${n}` }, { hh: null }, { name: 'B', hh: 'x' }, {}][
        n
      ] ?? {},
      { g },
    );
  if (what === 'settings')
    return op('group.set', {
      g,
      b: base(fold.group?.rev),
      p: [
        { name: `Trip ${tot}` },
        { cur },
        { simp: 1 },
        { defSplit: { m: 'shares', w: { [seatNo(m)]: tot } } },
        { defSplit: null, t: 'home' },
      ][n],
    });
  if (what === 'undo' || what === 'restore') {
    // Of one of the last things that changed, or of one that changed long ago.
    const target = log.filter(({ entity_kind }) => entity_kind !== 'event').at(-1 - n * m);
    if (target !== undefined) {
      const { entity_kind: ek, entity_id: id } = target;
      const own = log.filter(({ entity_id }) => entity_id === id);
      const { rev = 0, seq = 0 } = own.at(-1) ?? {};
      const older = own.at(-1 - (tot % own.length))?.seq ?? seq;
      const made =
        what === 'undo' ? undoes(ek, id, base(rev), seq) : restores(ek, id, base(rev), older);
      return { ...made, g };
    }
  }
  const e = cast.bills[n] as string;
  const [one, two] = [seatNo(m), seatNo((m + n) % 6)];
  const s = bill(e, [...new Set([one, two])], { tot, cur, pay: [{ s: two, a: tot }] });
  return puts(e, base(fold.entities.get(e)?.rev), s, { g });
}

/** The ops of one request: one for each entity at most, as a phone sends them. */
export function requestOf(
  cast: Cast,
  fold: GroupFold,
  log: readonly OpRecord[],
  steps: readonly Step[],
): PhoneOp[] {
  const ops = new Map<string, PhoneOp>();
  for (const step of steps) {
    const made = opOf(cast, fold, log, step);
    const e = 'e' in made ? made.e : made.g;
    if (!ops.has(e)) ops.set(e, made);
  }
  return [...ops.values()];
}

/** What is known of each op by its results: written at a seq, or not in the log at all. */
export function checkResults(results: readonly OpResult[], log: readonly OpRecord[]): void {
  for (const result of results) {
    const own = log.filter(({ op_id }) => op_id === result.id);
    if (result.status === 200)
      expect(own.map(({ seq, rev }) => [seq, rev])).toEqual([[result.seq, result.rev]]);
    else expect(own).toEqual([]);
  }
}

/** Folds a log and checks each op on the way: its number, its place in its chain, and its delta. */
export function foldOf(g: string, log: readonly OpRecord[]): GroupFold {
  const fold = emptyFold(g);
  const last = new Map<string, OpRecord>();
  log.forEach((each, index) => {
    expect(each.seq).toBe(index + 1);
    if (each.entity_kind === 'event') {
      expect([each.rev, each.prev_seq, each.delta]).toEqual([0, null, null]);
      applyOp(fold, each);
      return;
    }
    const before = last.get(each.entity_id);
    expect([each.rev, each.prev_seq]).toEqual([(before?.rev ?? 0) + 1, before?.seq ?? null]);
    last.set(each.entity_id, each);
    const delta = applyOp(fold, each);
    expect(each.delta ?? {}).toEqual(delta);
    expect(each.delta === null).toBe(each.entity_kind !== 'expense');
  });
  return fold;
}

/** Checks that every stored row of a group is what its log folds to. */
export function checkRows({ group, seats, entities, ops }: Awaited<ReturnType<typeof stored>>) {
  const g = String(group?.['id']);
  const fold = foldOf(g, ops);
  const balances = balancesOf(fold);
  for (const row of Object.values(balances))
    expect(Object.values(row).reduce((sum, n) => sum + n, 0)).toBe(0);
  const head = fold.group?.state as { name: string };
  expect({
    name: group?.['name'],
    head_seq: group?.['head_seq'],
    rev: group?.['rev'],
    last_seq: group?.['last_seq'],
    deleted: group?.['deleted_at'] !== null,
    purge: group?.['purge_after'] !== null,
    balances: JSON.parse(String(group?.['balances'])) as unknown,
  }).toEqual({
    name: head.name,
    head_seq: ops.length,
    rev: fold.group?.rev,
    last_seq: fold.group?.lastSeq,
    deleted: fold.group?.deleted,
    purge: fold.group?.deleted,
    balances,
  });
  expect(
    seats.map((seat) => [
      seat.id,
      [seat.name, seat.household, seat.account_id, seat.status, seat.merged_into],
      [seat.rev, seat.last_seq],
    ]),
  ).toEqual(
    [...fold.seats]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([id, { state, rev, lastSeq }]) => {
        const { name, hh = null, acct = null, st, into = null } = state as SeatState;
        return [id, [name, hh, acct, st, into], [rev, lastSeq]];
      }),
  );
  expect(
    entities.map((row) => ({
      ...row,
      effect: row.effect === null ? null : (JSON.parse(row.effect) as unknown),
      updated_at: null,
    })),
  ).toEqual(
    [...fold.entities]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([id, { kind, rev, lastSeq, deleted, effect }]) => {
        const own = ops.filter(({ entity_id }) => entity_id === id);
        return {
          group_id: g,
          id,
          kind,
          rev,
          last_seq: lastSeq,
          last_op_id: ops[lastSeq - 1]?.op_id,
          created_seq: own[0]?.seq,
          deleted: deleted ? 1 : 0,
          effect,
          file_ids: null,
          parent_id: kind === 'comment' ? own[0]?.state['on'] : null,
          updated_at: null,
        };
      }),
  );
}
