import type { EntityKind, OpKind } from '@pitchkin/engine';
import { describe, expect, it } from 'vitest';
import { seatsIn } from '../../src/write/seats-in';
import { NEUTRAL_NAME, stateFit } from '../../src/write/state-fit';
import {
  adds,
  ana,
  ANA,
  bill,
  BO,
  comments,
  creates,
  G,
  op,
  puts,
  refused,
  seatNo,
  startedGroup,
  Tables,
  TRIP,
  uuid,
} from '../helpers/plan';

const [S1, S2] = [seatNo(1), seatNo(2)] as const;
const C = uuid(1);
const E = uuid(2);
const FREE = { name: 'Bo', st: 'active' };
const OWNED = { name: 'Bo', hh: 'The Lees', acct: ANA, st: 'active' };
const percent = (n: number): object => ({ ...TRIP, defSplit: { m: 'percent', w: { [S1]: n } } });
const shares = (w: object): object => ({ ...TRIP, defSplit: { m: 'shares', w } });
const words = { e: S1, ek: 'seat', seqs: [2] };

/** The paths at which a state does not fit an op, with the state before. */
function misfits(kind: OpKind, entity: EntityKind, state: object, before: unknown): string[] {
  const id = entity === 'seat' ? S1 : entity === 'comment' ? C : G;
  const fields = { kind, entity_kind: entity, entity_id: id, state: state as never };
  return stateFit(fields, before).map(({ path }) => path);
}

describe('a state that fits its kind', () => {
  it.each<[OpKind, EntityKind, object, unknown]>([
    ['seat.add', 'seat', FREE, null],
    ['seat.set', 'seat', { ...OWNED, name: 'Bea', hh: 'x' }, OWNED],
    ['seat.claim', 'seat', { ...FREE, acct: ANA }, FREE],
    ['seat.unclaim', 'seat', FREE, OWNED],
    ['seat.remove', 'seat', { ...FREE, st: 'removed' }, FREE],
    ['seat.merge', 'seat', { ...FREE, st: 'merged', into: S2 }, FREE],
    ['seat.forget', 'seat', { name: NEUTRAL_NAME, st: 'active' }, { ...FREE, hh: 'x' }],
    ['seat.forget', 'seat', { name: NEUTRAL_NAME, acct: ANA, st: 'active' }, OWNED],
    ['redact', 'event', { ...words, unset: ['hh'] }, null],
    ['redact', 'event', { ...words, set: { name: NEUTRAL_NAME }, unset: ['acct'] }, null],
    ['redact', 'event', { ...words, ek: 'expense', set: { d: 'x', notes: 'x' } }, null],
    ['redact', 'event', { ...words, ek: 'payment', set: { notes: 'x' } }, null],
    ['redact', 'event', { ...words, ek: 'comment', set: { text: 'x' } }, null],
    ['group.create', 'group', percent(10_000), null],
    ['group.create', 'group', TRIP, null],
    ['group.set', 'group', shares({ [S1]: 0, [S2]: 1 }), TRIP],
    ['group.set', 'group', { ...TRIP, defSplit: { m: 'equal', w: {} } }, TRIP],
    ['comment.add', 'comment', { on: E, text: 'x' }, null],
    ['undo', 'comment', { del: 1 }, { on: E, text: 'x' }],
    ['undo', 'seat', { ...OWNED, name: 'Bea' }, OWNED],
    ['version.restore', 'group', { ...TRIP, name: 'x' }, TRIP],
    ['group.delete', 'group', { ...TRIP, del: 1 }, TRIP],
    ['link.reset', 'event', { le: 2, ended: 0 }, null],
    ['expense.put', 'expense', bill(E, [S1]), null],
  ])('%s of a %s', (kind, entity, state, before) => {
    expect(misfits(kind, entity, state, before)).toEqual([]);
  });
});

describe('a state that does not fit its kind', () => {
  it.each<[string, OpKind, EntityKind, object, unknown, string[]]>([
    [
      'added as merged',
      'seat.add',
      'seat',
      { ...FREE, st: 'merged', into: S2 },
      null,
      ['st', 'into'],
    ],
    ['added with an account', 'seat.add', 'seat', { ...FREE, acct: ANA }, null, ['acct']],
    ['that loses its account', 'seat.set', 'seat', FREE, OWNED, ['acct']],
    ['that changes its account', 'seat.set', 'seat', { ...OWNED, acct: BO }, OWNED, ['acct']],
    ['that is removed by an edit', 'seat.set', 'seat', { ...FREE, st: 'removed' }, FREE, ['st']],
    ['edited from nothing', 'seat.set', 'seat', FREE, null, ['st']],
    ['claimed by nobody', 'seat.claim', 'seat', FREE, FREE, ['acct']],
    ['claimed twice', 'seat.claim', 'seat', { ...FREE, acct: BO }, OWNED, ['acct']],
    ['claimed while removed', 'seat.claim', 'seat', { ...OWNED, st: 'removed' }, FREE, ['st']],
    ['let go with an account', 'seat.unclaim', 'seat', OWNED, OWNED, ['acct']],
    ['removed and still active', 'seat.remove', 'seat', FREE, FREE, ['st']],
    [
      'removed into another',
      'seat.remove',
      'seat',
      { ...FREE, st: 'removed', into: S2 },
      FREE,
      ['into'],
    ],
    [
      'merged into itself',
      'seat.merge',
      'seat',
      { ...FREE, st: 'merged', into: S1 },
      FREE,
      ['into'],
    ],
    ['merged into nobody', 'seat.merge', 'seat', { ...FREE, st: 'merged' }, FREE, ['into']],
    ['merged and active', 'seat.merge', 'seat', { ...FREE, into: S2 }, FREE, ['st']],
    ['forgotten under a chosen name', 'seat.forget', 'seat', FREE, FREE, ['name']],
    [
      'forgotten with its household',
      'seat.forget',
      'seat',
      { name: NEUTRAL_NAME, hh: 'x', st: 'active' },
      FREE,
      ['hh'],
    ],
    [
      'forgotten without its account',
      'seat.forget',
      'seat',
      { name: NEUTRAL_NAME, st: 'active' },
      OWNED,
      ['acct'],
    ],
    [
      'forgotten for another account',
      'seat.forget',
      'seat',
      { name: NEUTRAL_NAME, acct: BO, st: 'active' },
      OWNED,
      ['acct'],
    ],
    ['redacted by nothing', 'redact', 'event', { ...words, set: {} }, null, ['set']],
    [
      'redacted by a comment text',
      'redact',
      'event',
      { ...words, set: { text: 'x' } },
      null,
      ['set'],
    ],
    [
      'redacted by an amount',
      'redact',
      'event',
      { ...words, ek: 'expense', set: { tot: 1 } },
      null,
      ['set'],
    ],
    [
      'of a bill without its label',
      'redact',
      'event',
      { ...words, ek: 'expense', unset: ['hh'] },
      null,
      ['unset'],
    ],
    ['split over 1 basis point', 'group.create', 'group', percent(1), null, ['defSplit']],
    ['split over no shares', 'group.set', 'group', shares({}), TRIP, ['defSplit']],
    ['split over shares of nothing', 'group.set', 'group', shares({ [S1]: 0 }), TRIP, ['defSplit']],
    ['on itself', 'comment.add', 'comment', { on: C, text: 'x' }, null, ['on']],
    [
      'on itself by a restore',
      'version.restore',
      'comment',
      { on: C, text: 'x' },
      { on: E, text: 'x' },
      ['on'],
    ],
    ['undone out of its account', 'undo', 'seat', FREE, OWNED, ['acct']],
    [
      'restored out of its removal',
      'version.restore',
      'seat',
      FREE,
      { ...FREE, st: 'removed' },
      ['st'],
    ],
    ['undone into a deletion', 'undo', 'group', { ...TRIP, del: 1 }, TRIP, ['del']],
    ['restored into a deletion', 'version.restore', 'group', { ...TRIP, del: 1 }, TRIP, ['del']],
    [
      'restored with a reason',
      'version.restore',
      'group',
      { ...TRIP, why: 'dormant' },
      TRIP,
      ['why'],
    ],
  ])('%s', (_name, kind, entity, state, before, paths) => {
    expect(misfits(kind, entity, state, before)).toEqual(paths);
  });
});

describe('a phone that sends one', () => {
  it('is refused, whichever check finds it first', () => {
    const tables = startedGroup();
    tables.one(ana, puts(E, 0, bill(E, [S1])));
    const sent = [
      adds(seatNo(3), 'x', { s: { ...FREE, st: 'merged', into: S2 } }),
      adds(seatNo(3), 'x', { s: OWNED }),
      comments(C, C),
    ];
    for (const phoneOp of sent)
      expect(refused(tables, phoneOp)).toMatchObject({ status: 422, reason: 'invalid' });
    for (const s of [percent(1), shares({})])
      expect(refused(new Tables(), creates(G, { s }))).toMatchObject({
        status: 422,
        reason: 'invalid',
      });
  });

  it('is told that only the Worker makes the kinds of seats, and of redactions', () => {
    const kinds = ['seat.claim', 'seat.unclaim', 'seat.remove', 'seat.merge', 'seat.forget'];
    for (const k of [...kinds, 'redact'])
      expect(refused(startedGroup(), op(k, { e: S1, b: 1, s: OWNED }))).toMatchObject({
        reason: 'kind_not_supported',
      });
  });
});

describe('the names in a state', () => {
  const [A, B, D] = [seatNo(5), seatNo(6), seatNo(7)] as const;
  const claims = { lines: [{ claims: { [B]: 1 } }, { claims: { [D]: 1, [B]: 2 } }], claimOpen: 0 };

  it.each<[string, EntityKind, object, string[]]>([
    ['an equal split', 'expense', { split: { m: 'equal', in: { seats: [B] } } }, [A, B]],
    ['exact amounts', 'expense', { split: { m: 'exact', in: { [B]: 1, [A]: 0 } } }, [A, B]],
    [
      'adjustments',
      'expense',
      { split: { m: 'adjust', in: { seats: [B], adj: { [D]: 1 } } } },
      [A, B, D],
    ],
    ['item claims', 'expense', { split: { m: 'items', in: null }, items: claims }, [A, B, D]],
    ['what each owes', 'expense', { split: { m: 'items', in: null }, owed: { [D]: 1 } }, [A, D]],
    ['a payment', 'payment', { from: A, to: B }, [A, B]],
    ['a default split', 'group', { defSplit: { m: 'shares', w: { [B]: 1 } } }, [B]],
    ['no default split', 'group', TRIP, []],
    ['a comment', 'comment', { on: E, text: 'x' }, []],
  ])('are found in %s', (_name, kind, state, seats) => {
    const base = kind === 'expense' ? { pay: [{ s: A, a: 1 }], owed: {} } : {};
    expect(seatsIn(kind, { ...base, ...state })).toEqual(seats);
  });
});
