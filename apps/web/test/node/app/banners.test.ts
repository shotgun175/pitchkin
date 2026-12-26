import { describe, expect, it } from 'vitest';
import { bannersFor, type Facts } from '../../../src/lib/app/banners';
import type { SyncOutcome } from '../../../src/lib/sync';

const NOW = 1_800_000_000_000;
const MINUTE = 60_000;
const DAY = 86_400_000;
type AppFacts = Facts['app'];

const CALM: AppFacts = {
  phase: 'ready',
  reason: null,
  pending: false,
  online: true,
  last: { status: 'done', discarded: 0, newOps: 0, gone: [] },
  unsent: {
    ...{ waiting: 0, blocked: 0, oldest: null, over24h: false },
    ...{ kept: 0, keptGuest: 0, nobodys: { count: 0, oldest: null } },
  },
  discarded: 0,
  undropped: 0,
  full: false,
  config: null,
  time: NOW,
};
const last = (status: SyncOutcome['status']): AppFacts['last'] => ({
  ...{ status, discarded: 0, newOps: 0, gone: [] },
});
const unsent = (more: Partial<AppFacts['unsent']>): Pick<AppFacts, 'unsent'> => ({
  unsent: { ...CALM.unsent, ...more },
});
/** Items that have waited for some time. */
const waits = (age: number, waiting = 1): Pick<AppFacts, 'unsent'> =>
  unsent({ waiting, oldest: NOW - age, over24h: age >= DAY });
const notice = (id: string, since = NOW): NonNullable<AppFacts['config']>['notices'][number] => ({
  ...{ id, code: 'info', since, text: id },
});
const config = (...notices: ReturnType<typeof notice>[]): Pick<AppFacts, 'config'> => ({
  config: {
    ...{ vapid: { key: '', fp: '' }, push: { fp: '', subscribed: false, ep: null } },
    ...{ min_version: '0.0.0', notices },
  },
});

/** The names of the banners for an app that differs from a calm one. */
const names = (app: Partial<AppFacts>, more: Partial<Omit<Facts, 'app'>> = {}): string[] =>
  bannersFor({
    app: { ...CALM, ...app },
    update: 'none',
    isKept: false,
    isInstalled: true,
    hint: 'none',
    hasSignup: false,
    lacksCodes: false,
    isHome: true,
    settings: { installHiddenAt: null, hiddenNotices: [] },
    ...more,
  }).map((each) => (each.kind === 'notice' ? each.notice.id : each.kind));
const OUT = { phase: 'signed_out' } as const;

describe('the banners', () => {
  it('are none when all is well', () => {
    expect(names({})).toEqual([]);
    expect(names({ ...OUT, last: last('waiting') })).toEqual([]);
  });

  it.each<[string, Partial<AppFacts>, Partial<Omit<Facts, 'app'>>, string[]]>([
    ['a session that is over', { ...OUT, reason: 'expired' }, {}, ['expired']],
    ['a form that outlives it', { ...OUT, reason: 'expired' }, { isKept: true }, ['typed']],
    ['a sign-up that waits', OUT, { hasSignup: true }, ['signup']],
    [
      'one after a session that is over',
      { ...OUT, reason: 'expired' },
      { hasSignup: true },
      ['expired', 'signup'],
    ],
    ['codes that nobody may have', {}, { lacksCodes: true }, ['codes']],
    ['those of nobody who is here', OUT, { lacksCodes: true }, []],
    ['a lost answer', { ...OUT, reason: 'unsure' }, {}, ['unsure']],
    [
      'one below a form that is still open',
      { ...OUT, reason: 'unsure' },
      { isKept: true },
      ['typed'],
    ],
    [
      'one while a sign-out waits',
      { ...OUT, reason: 'unsure', pending: true },
      {},
      ['signing_out'],
    ],
    [
      'a sign-out that waits for a network',
      { ...OUT, reason: 'offline', pending: true, online: false },
      {},
      ['signing_out', 'offline'],
    ],
    ['a full phone', { full: true }, {}, ['full']],
    ['what was given up and is still here', { undropped: 1 }, {}, ['undropped']],
    ['what was discarded', { discarded: 2 }, {}, ['discarded']],
    ["what is nobody's", unsent({ nobodys: { count: 1, oldest: NOW } }), {}, ['nobodys']],
    ['what was refused', unsent({ blocked: 1 }), {}, ['refused']],
    ['a server at work', { last: last('maintenance') }, {}, ['maintenance']],
    ['no network', { online: false }, {}, ['offline']],
    ['a new version', {}, { update: 'ready' }, ['update']],
    ['one that is held up', {}, { update: 'held' }, ['update']],
    ['one that cannot be had', {}, { update: 'stuck' }, ['update']],
  ])('tell of %s', (_what, app, more, expected) => {
    expect(names(app, more)).toEqual(expected);
  });

  it("tell of what is nobody's only while somebody is here", () => {
    expect(names({ ...OUT, ...unsent({ nobodys: { count: 1, oldest: NOW } }) })).toEqual([]);
  });

  it('are two at most, in one order', () => {
    // Each of these is there from here on, so the two that show are always the first of the rest.
    const all: [string, Partial<AppFacts>, Partial<Omit<Facts, 'app'>>][] = [
      ['expired', { ...OUT, reason: 'expired' }, {}],
      ['full', { full: true }, {}],
      ['undropped', { undropped: 1 }, {}],
      ['discarded', { discarded: 1 }, {}],
      ['nobodys', unsent({ nobodys: { count: 1, oldest: NOW } }), {}],
      ['refused', unsent({ blocked: 1 }), {}],
      ['maintenance', { last: last('maintenance') }, {}],
      ['unsent', { ...waits(DAY), online: false }, {}],
      ['only_here', waits(MINUTE), { isInstalled: false }],
      ['one', config(notice('one'), notice('two')), {}],
      ['two', config(notice('one'), notice('two')), {}],
      ['update', {}, { update: 'ready' }],
      ['offline', { online: false }, {}],
    ];
    for (let from = 0; from < all.length; from += 1) {
      const rest = all.slice(from);
      const app = rest.reduce<Partial<AppFacts>>(
        (sum, [name, one]) => ({
          ...one,
          ...sum,
          ...('unsent' in one
            ? { unsent: { ...one.unsent, ...changed(sum.unsent) } as AppFacts['unsent'] }
            : {}),
          // Nobody's changes show only while somebody is here.
          ...(name === 'expired' ? OUT : {}),
        }),
        {},
      );
      const more = rest.reduce((sum, [, , one]) => ({ ...sum, ...one }), {});
      const hidden =
        from === 10 ? { settings: { installHiddenAt: null, hiddenNotices: ['one'] } } : {};
      const expected = rest.map(([name]) => name).filter((name) => from > 0 || name !== 'nobodys');
      expect(names(app, { ...more, ...hidden }), `from ${String(rest[0]?.[0])}`).toEqual(
        expected.slice(0, 2),
      );
    }
  });
});

/** What differs from a queue with nothing in it. */
function changed(now: AppFacts['unsent'] | undefined): Partial<AppFacts['unsent']> {
  return Object.fromEntries(
    Object.entries(now ?? {}).filter(
      ([key, value]) =>
        JSON.stringify(value) !== JSON.stringify(CALM.unsent[key as keyof AppFacts['unsent']]),
    ),
  );
}

describe('changes that wait', () => {
  it('for over a day are told of from the first moment of the second day', () => {
    expect(names(waits(DAY - MINUTE))).toEqual([]);
    expect(names({ ...waits(DAY - MINUTE), online: false })).toEqual(['offline']);
    expect(names({ ...waits(DAY), online: false })).toEqual(['unsent', 'offline']);
    // The phone has a network, or says so, and the server cannot be reached.
    expect(names({ ...waits(DAY), last: last('offline') })).toEqual(['unsent']);
  });

  it.each<[string, Partial<AppFacts>, Partial<Omit<Facts, 'app'>>, string[]]>([
    ['one that cannot be had', { last: last('refresh') }, { update: 'stuck' }, ['update']],
    ['one that is held up', { last: last('refresh') }, { update: 'held' }, ['update']],
    ['a server at work', { last: last('maintenance') }, {}, ['maintenance']],
    ['a round that has not ended yet', { last: null }, {}, []],
  ])(
    'for over a day because of %s say so, and not that a network is missing',
    (_, app, more, why) => {
      const all = { ...waits(25 * 60 * MINUTE), ...app };
      expect(names(all, more)).toEqual(why);
      // "Keep this page open" would contradict an update for which the page has to go.
      const isUpdate = more.update !== undefined;
      expect(names(all, { ...more, isInstalled: false })).toEqual(
        isUpdate ? why : [...why, 'only_here'],
      );
    },
  );

  it('because the server has not taken them are sent later, and no network would help', () => {
    const waiting = { last: last('waiting') };
    expect(names({ ...waits(9 * MINUTE), ...waiting })).toEqual([]);
    expect(names({ ...waits(11 * MINUTE), ...waiting })).toEqual(['later']);
    expect(names({ ...waits(DAY), ...waiting })).toEqual(['later']);
    expect(names({ ...waits(DAY), ...waiting, online: false })).toEqual(['unsent', 'offline']);
  });

  it('in a tab of the browser are in danger, unless they are just being sent', () => {
    const tab = { isInstalled: false };
    expect(names(waits(MINUTE), tab)).toEqual(['only_here']);
    expect(names(waits(1_000), tab)).toEqual([]);
    expect(names({ ...waits(1_000), online: false }, tab)).toEqual(['only_here', 'offline']);
    expect(names(waits(MINUTE))).toEqual([]);
    // What was kept for somebody else is not theirs to send.
    expect(names(unsent({ kept: 2, keptGuest: 2 }), tab)).toEqual([]);
  });
});

describe('the hint about the Home Screen', () => {
  const phone = { isInstalled: false, hint: 'ios' } as const;
  const hiddenFor = (ms: number): Partial<Omit<Facts, 'app'>> => ({
    ...phone,
    settings: { installHiddenAt: NOW - ms, hiddenNotices: [] },
  });

  it('comes in the browser of a phone where somebody is here and nothing waits', () => {
    expect(names({}, phone)).toEqual(['install']);
    expect(names({}, { ...phone, hint: 'android' })).toEqual(['install']);
    expect(names({}, { ...phone, hint: 'none' })).toEqual([]);
    expect(names(OUT, phone)).toEqual([]);
    expect(names(waits(MINUTE), phone)).toEqual(['only_here']);
  });

  it('comes only above the list of groups', () => {
    expect(names({}, { ...phone, isHome: false })).toEqual([]);
  });

  it('comes only when there is nothing else to say', () => {
    expect(names({ online: false }, phone)).toEqual(['offline']);
    expect(names(config(notice('one')), phone)).toEqual(['one']);
    expect(names(unsent({ blocked: 1 }), phone)).toEqual(['refused']);
    expect(names({}, { ...phone, update: 'ready' })).toEqual(['update']);
  });

  it('stays away for 30 days, and until it is known whether it should', () => {
    expect(names({}, hiddenFor(0))).toEqual([]);
    expect(names({}, hiddenFor(30 * DAY - 1))).toEqual([]);
    expect(names({}, hiddenFor(30 * DAY))).toEqual(['install']);
    expect(names({}, { ...phone, settings: null })).toEqual([]);
  });
});

describe('a notice of the owner', () => {
  it('shows for 90 days, unless it was put away', () => {
    expect(names(config(notice('new'), notice('old', NOW - 90 * DAY - 1)))).toEqual(['new']);
    expect(names(config(notice('old', NOW - 90 * DAY)))).toEqual(['old']);
    const hidden = { settings: { installHiddenAt: null, hiddenNotices: ['new'] } };
    expect(names(config(notice('new'), notice('other')), hidden)).toEqual(['other']);
    expect(names(config(notice('new')), { settings: null })).toEqual([]);
  });
});

describe('an app that cannot start', () => {
  it('tells of a new version and of nothing else', () => {
    const app = { phase: 'broken', reason: 'storage', online: false, full: true } as const;
    expect(names(app)).toEqual([]);
    expect(names(app, { update: 'ready' })).toEqual(['update']);
  });
});
