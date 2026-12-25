import { ACCOUNT_EVENT_KINDS, type AccountEvent, type OpRecord } from '@pitchkin/engine';
import { HOSTILE_TEXT, TEST_EPOCH } from '@pitchkin/testkit';
import ENGLISH from 'virtual:catalog/en';
import { describe, expect, it } from 'vitest';
import { accountLines, groupLines, mergeFeed, type FeedLine } from '../../../src/lib/activity/feed';
import { format, textFor } from '../../../src/lib/i18n/format';
import { G, seat, uuid } from '../sync/helpers/make';

const [ANA, BO] = [seat(1), seat(2)];
const NAMES = new Map([
  [ANA, 'Ana'],
  [BO, 'Bo'],
]);
const GROUP = 'Book club';

/** A row of a group's history. */
function op(seq: number, kind: OpRecord['kind'], more: Partial<OpRecord> = {}): OpRecord {
  return {
    ...{ group_id: G, seq, op_id: uuid('op', seq), bundle_id: null, kind, entity_kind: 'group' },
    ...{ entity_id: G, rev: 1, prev_seq: null, undoes_seq: null, actor_seat_id: ANA },
    ...{ actor_kind: 'account', device_id: null, state: {}, patch: null, delta: null },
    ...{ client_at: null, created_at: TEST_EPOCH + seq, schema_v: 1, redacted_at: null },
    ...more,
  };
}
const event = (
  kind: AccountEvent['kind'],
  payload: AccountEvent['payload'] = null,
  seq = 1,
): AccountEvent => ({ seq, kind, payload, at: TEST_EPOCH });
/** What a line says, without the signs around a name. */
const say = ({ key, args }: FeedLine): string =>
  format(textFor(key, ENGLISH, ENGLISH), args, 'en').replace(/[\u2068\u2069]/g, '');
const lines = (...ops: OpRecord[]): string[] => groupLines(ops, NAMES, GROUP).map(say);
const account = (...events: AccountEvent[]): string[] => accountLines(events).map(say);

const settings = { name: 'Reading club', t: 'other', cur: 'USD', simp: 0 };
const person = { name: 'Bo', st: 'active' };
const guest = { actor_seat_id: BO, actor_kind: 'guest' } as const;
const name = { entity_kind: 'seat', entity_id: BO } as const;
const note = { entity_kind: 'event' } as const;

describe('a change in a group', () => {
  it.each([
    [op(1, 'group.create', { state: settings }), 'Ana started the group Book club.'],
    [
      op(4, 'group.set', { state: settings, patch: { name: 'Reading club' } }),
      'Ana changed the name of a group to Reading club.',
    ],
    [op(4, 'group.delete', { state: { ...settings, del: 1 } }), 'Ana deleted the group Book club.'],
    [
      op(4, 'group.delete', {
        state: { ...settings, del: 1, why: 'dormant' },
        ...{ actor_kind: 'system', actor_seat_id: null },
      }),
      'Pitchkin put Book club away because nobody used it.',
    ],
    [
      // One whose link was off, so that only its members can bring it back.
      op(4, 'group.delete', {
        state: { ...settings, del: 1, why: 'dormant_nolink' },
        ...{ actor_kind: 'system', actor_seat_id: null },
      }),
      'Pitchkin put Book club away because nobody used it.',
    ],
    [op(5, 'group.restore', { state: settings }), 'Ana brought the group Book club back.'],
    [op(4, 'seat.add', { ...name, state: person }), 'Ana added Bo to Book club.'],
    [
      op(5, 'seat.set', { ...name, state: { ...person, name: 'Bob' }, patch: { name: 'Bob' } }),
      'Ana changed a name in Book club to Bob.',
    ],
    [
      op(5, 'seat.claim', { ...name, state: { ...person, acct: uuid('account', 1) } }),
      'Bo is in Book club with an account now.',
    ],
    [
      op(5, 'device.join', { ...note, ...guest, state: { s: BO, n: 0 } }),
      'Bo, on a guest phone, joined Book club.',
    ],
    [op(5, 'link.set', { ...note, state: { on: 1 } }), 'Ana made a new link for Book club.'],
    [op(5, 'link.set', { ...note, state: { on: 0 } }), 'Ana turned off the link of Book club.'],
    [
      op(5, 'link.reset', { ...note, state: { le: 2, ended: 0 } }),
      'Ana reset the link of Book club. No guest phone was signed out.',
    ],
    [
      op(5, 'link.reset', { ...note, state: { le: 2, ended: 2 } }),
      'Ana reset the link of Book club. 2 guest phones were signed out.',
    ],
  ])('has a line of its own: %#', (row, text) => {
    const [line, ...others] = groupLines([row], NAMES, GROUP);
    expect(others).toEqual([]);
    expect(line).toMatchObject({ at: row.created_at, g: G });
    expect(say(line as FeedLine)).toBe(text);
  });

  it.each([
    ['member', 'Ana signed Bo out of Book club.'],
    ['owner', 'The person who runs Pitchkin signed Bo out of Book club.'],
    ['claim', 'Bo has an account now, so the guest phones with that name left Book club.'],
    ['self', 'Bo left Book club on a guest phone.'],
  ])('says who signed a phone out: %s', (by, text) => {
    const state = { s: BO, ds: [], by };
    expect(lines(op(5, 'device.signout', { ...note, state }))).toEqual([text]);
  });

  it.each([
    op(5, 'expense.put', { entity_kind: 'expense' }),
    op(5, 'comment.add', { entity_kind: 'comment' }),
    op(5, 'group.set', { state: settings, patch: { simp: 1 } }),
    op(5, 'group.set', { state: settings, patch: { name: '' } }),
    op(5, 'seat.set', { ...name, state: person, patch: { hh: 'Home' } }),
    op(5, 'device.signout', { ...note, state: { s: BO, ds: [], by: 'fate' } }),
    op(5, 'link.set', { ...note, state: { on: 'yes' } }),
    op(5, 'link.reset', { ...note, state: { le: 1, ended: '2' } }),
    op(5, 'later' as OpRecord['kind']),
    op(5, 'constructor' as OpRecord['kind']),
  ])('that has no words of its own is told as one: $kind', (row) => {
    expect(lines(row)).toEqual(['Something changed in Book club.']);
  });

  it('says how the person was here who made it, and what it knows of them', () => {
    const row = (more: Partial<OpRecord>): OpRecord => op(4, 'group.delete', more);
    expect(
      lines(
        row(guest),
        row({ actor_seat_id: seat(9) }),
        row({ actor_seat_id: seat(9), actor_kind: 'guest' }),
        row({ actor_seat_id: null, actor_kind: 'system' }),
        row({ actor_kind: 'import' }),
      ),
    ).toEqual([
      'Bo, on a guest phone, deleted the group Book club.',
      'Someone deleted the group Book club.',
      'Someone deleted the group Book club.',
      'Pitchkin deleted the group Book club.',
      'Ana deleted the group Book club.',
    ]);
  });

  it('calls a person by the name they have now, and falls back to the one of then', () => {
    const row = op(4, 'seat.add', { ...name, state: { ...person, name: 'Bobby' } });
    expect(lines(row)).toEqual(['Ana added Bo to Book club.']);
    expect(groupLines([row], new Map([[ANA, 'Ana']]), GROUP).map(say)).toEqual([
      'Ana added Bobby to Book club.',
    ]);
  });

  it('shows nothing of a name that was taken out', () => {
    const gone = { redacted_at: TEST_EPOCH, state: { st: 'removed' } };
    const names = new Map([[ANA, 'Ana']]);
    expect(groupLines([op(4, 'seat.add', { ...name, ...gone })], names, GROUP).map(say)).toEqual([
      'Ana added someone to Book club.',
    ]);
    expect(
      groupLines([op(5, 'seat.set', { ...name, ...gone, patch: {} })], names, GROUP).map(say),
    ).toEqual(['Something changed in Book club.']);
    const empty = new Map([
      [ANA, ''],
      [BO, ' '],
    ]);
    expect(groupLines([op(4, 'seat.add', { ...name, state: {} })], empty, GROUP).map(say)).toEqual([
      'Someone added someone to Book club.',
    ]);
  });

  it('is told once when it came as several rows', () => {
    const own = { entity_kind: 'seat', entity_id: ANA } as const;
    const made = [
      op(1, 'group.create', { state: settings }),
      op(2, 'seat.add', { ...own, state: { name: 'Ana', st: 'active' } }),
      op(3, 'seat.claim', { ...own, rev: 2, prev_seq: 2, state: { name: 'Ana', st: 'active' } }),
    ];
    expect(lines(...made)).toEqual(['Ana started the group Book club.']);
    const joined = [
      op(4, 'seat.add', { ...name, ...guest, state: person }),
      op(5, 'device.join', { ...note, ...guest, state: { s: BO, n: 1 } }),
    ];
    expect(lines(...joined)).toEqual(['Bo, on a guest phone, joined Book club.']);
  });

  it('keeps the line of a person who added themselves with an account, and of a later claim', () => {
    const own = { entity_kind: 'seat', entity_id: ANA, state: { name: 'Ana' } } as const;
    expect(lines(op(6, 'seat.add', own), op(9, 'seat.claim', { ...own, prev_seq: 6 }))).toEqual([
      'Ana joined Book club.',
      'Ana is in Book club with an account now.',
    ]);
  });
});

describe('an event of the account', () => {
  it('has a line of its own for each kind, with and without the phone', () => {
    const l = 'Safari on iPhone';
    const plain = account(...ACCOUNT_EVENT_KINDS.map((kind) => event(kind)));
    expect(new Set(plain).size).toBe(ACCOUNT_EVENT_KINDS.length);
    for (const text of plain) expect(text).not.toMatch(/\u2026|undefined|\{/);
    const full = account(...ACCOUNT_EVENT_KINDS.map((kind) => event(kind, { l })));
    expect(new Set(full).size).toBe(ACCOUNT_EVENT_KINDS.length);
    // Where nothing says on which phone, the phone does not matter.
    const without = ACCOUNT_EVENT_KINDS.filter((_, index) => !full[index]?.includes(l));
    expect(without).toEqual([
      ...['invite.made', 'invite.used', 'email.revealed', 'blocked', 'unblocked'],
      ...['group.left', 'group.removed', 'group.purged', 'reactivated'],
    ]);
    expect(account(event('device.signin', { l }))).toEqual([
      'New sign-in to your account on Safari on iPhone.',
    ]);
    expect(accountLines([event('device.signin')])).toMatchObject([{ at: TEST_EPOCH, g: null }]);
  });

  it('reads nothing of the payload but a text', () => {
    for (const l of [7, null, {}, [], '', '  '])
      expect(account(event('device.signin', { l }))).toEqual(['New sign-in to your account.']);
  });

  it('names a group that the phone still knows, and no other', () => {
    const known = new Map([[G, GROUP]]);
    const say1 = (g: unknown): string[] =>
      accountLines([event('group.purged', { g })], known).map(say);
    expect(say1(G)).toEqual(['The group Book club was erased for good.']);
    for (const g of [uuid('group', 7), 7, null])
      expect(say1(g)).toEqual(["A group you're no longer in was erased for good."]);
  });

  it('that is not known is told as one', () => {
    for (const kind of ['later', 'toString'])
      expect(account(event(kind as AccountEvent['kind']))).toEqual([
        'Something changed in your account.',
      ]);
  });
});

describe('the feed', () => {
  const at = (when: number, id: string): FeedLine => ({
    ...{ id, at: when, key: 'feed.other', args: {}, g: null },
  });

  it('has the newest first, whatever list it is in', () => {
    const merged = mergeFeed([at(3, 'a'), at(1, 'b')], [], [at(2, 'c'), at(4, 'd')]);
    expect(merged.map(({ id }) => id)).toEqual(['d', 'a', 'c', 'b']);
    expect(mergeFeed()).toEqual([]);
  });

  it('has the same order for one moment, however the lists come', () => {
    const [one, two, three] = [at(1, 'a'), at(1, 'b'), at(1, 'c')];
    const order = mergeFeed([one, two], [three]).map(({ id }) => id);
    expect(mergeFeed([three, two], [one]).map(({ id }) => id)).toEqual(order);
    expect(mergeFeed([two], [one, three]).map(({ id }) => id)).toEqual(order);
  });

  it('has the later row of a group first when both came at one moment', () => {
    const rows = [9, 10, 100].map((seq) => op(seq, 'link.set', { created_at: TEST_EPOCH }));
    const seqs = mergeFeed(groupLines(rows, NAMES, GROUP)).map(({ id }) =>
      Number(id.split(':')[1]),
    );
    expect(seqs).toEqual([100, 10, 9]);
    const events = [9, 10].map((seq) => event('invite.made', null, seq));
    expect(mergeFeed(accountLines(events)).map(({ id }) => Number(id.split(':')[1]))).toEqual([
      10, 9,
    ]);
  });

  it('gives each line an id of its own', () => {
    const rows = [1, 2, 3].map((seq) => op(seq, 'link.set'));
    const all = mergeFeed(
      groupLines(rows, NAMES, GROUP),
      groupLines(
        rows.map((row) => ({ ...row, group_id: uuid('group', 2) })),
        NAMES,
        GROUP,
      ),
      accountLines([1, 2, 3].map((seq) => event('invite.made', null, seq))),
    );
    expect(new Set(all.map(({ id }) => id)).size).toBe(9);
  });

  it.each(HOSTILE_TEXT)('hands on what a person typed as an argument only: $what', ({ text }) => {
    const names = new Map([
      [ANA, text],
      [BO, text],
    ]);
    const all = [
      ...groupLines(
        [
          op(4, 'seat.add', { ...name, state: person }),
          op(5, 'group.set', { state: {}, patch: { name: text } }),
          op(6, 'seat.set', { ...name, state: {}, patch: { name: text } }),
          op(7, 'later' as OpRecord['kind']),
        ],
        names,
        text,
      ),
      ...accountLines(
        [event('device.signin', { l: text }), event('group.left', { g: G })],
        new Map([[G, text]]),
      ),
    ];
    for (const { key, args } of all) {
      expect(ENGLISH).toHaveProperty([key]);
      // Whatever is no kind of ours says that a person typed it.
      for (const value of Object.values(args))
        if (typeof value === 'string')
          expect(['guest', 'nobody', 'system', 'other', 'yes']).toContain(value);
    }
  });
});
