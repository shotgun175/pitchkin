import type { RouteDef } from '../../src/route';
import { sealChallenge, type Challenge } from '../../src/auth/challenge-cookie';
import type { Config } from '../../src/env';
import { toB64url } from '../../src/ports/b64';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { ROUTES } from '../../src/routes';
import type { Authenticator } from '../helpers/authenticator';
import { WRONG } from '../helpers/join';
import { bill, uuid } from '../helpers/plan';
import { RFC } from '../helpers/push';
import { makeToken } from '../helpers/tokens';
import { tagOf } from '../helpers/world';
import { isGuest, isLive } from './actors';
import { ACTOR_FIELDS, BASE, nameOf, takesInput } from './matrix';
import { addressOf, type Group, type Person, type World } from './world';

/** What a request is made from: who sends it, and which group it is about. */
export type Setting = {
  world: World;
  person: Person;
  group: Group;
  /** A group the person is not in, or not the one it is about, for ids that do not belong. */
  stranger: Group;
  config: Config;
};

/** A cookie an answer sets: the session's or the ceremony's, with a value or to take it away. */
export type SetCookie = 'session' | 'no session' | 'ceremony' | 'no ceremony';

/** One request, and what else is known about its answer. */
export type Sent = {
  path: string;
  method: RouteDef['method'];
  body?: unknown;
  /** The cookie of a ceremony. */
  ceremony?: string;
  /** Whom the request signs in or proves to be, when it is granted. */
  as?: Person;
  /** Texts of a group or a person that its answer may show, because the request holds what opens them. */
  shows?: readonly string[];
  /** The cookies of every answer that is not about the session, and those of a granted one. */
  always?: readonly SetCookie[];
  sets?: readonly SetCookie[];
  /** Set where a granted request writes to the ledger. */
  writes?: true;
  /** When the password of the login changed. */
  passwordAt?: number;
};

type Make = (setting: Setting) => Sent | Promise<Sent>;

/** An id that is new, by number. */
const fresh = (n: number): string => uuid(n, 0xd);
/** The id of the op of a request, always the same, so that two answers can be compared. */
export const OP_ID = fresh(1);
/** The id of a group that a request makes. */
export const NEW_GROUP = fresh(2);
const NEW_THING = fresh(3);
/** The name that a request adds, in a group that is there or a new one. */
export const NEW_SEAT = 'z000000001';
/** A login that no account has. */
const NEW_LOGIN = { sub: 'login-new', email: 'new.person@example.com' };
/** An invite's secret that opens nothing. */
const WRONG_SECRET = 'W'.repeat(43);

/** The fields of an op about a group, without its id, its group, its time and its epoch. */
type MakeOp = (setting: Setting) => { k: string } & Record<string, unknown>;

const comment = (on: string): object => ({ on, text: 'Thanks' });
/** A bill between the host and the free name of a group. */
const shared = (e: string, { host, free }: Group): object => bill(e, [host, free.id]);
const link = (from: string, to: string | null): object => ({ from, to });
const SECRET = 'AnotherSecretOfTheLink';

/** One op of each kind that a phone sends, and of some kinds a second one. */
const OPS = {
  'group.set': ({ group }) => ({ k: 'group.set', b: group.rev, p: { name: 'Renamed' } }),
  'group.delete': ({ group }) => ({ k: 'group.delete', b: group.rev }),
  'group.restore': ({ group }) => ({ k: 'group.restore', b: group.rev }),
  'seat.add': () => ({ k: 'seat.add', e: NEW_SEAT, s: { name: 'Newcomer', st: 'active' } }),
  'seat.set': ({ group }) => ({ k: 'seat.set', e: group.free.id, b: 1, p: { name: 'Renamed' } }),
  'expense.put': ({ group }) => ({
    ...{ k: 'expense.put', e: NEW_THING, b: 0 },
    s: shared(NEW_THING, group),
  }),
  'expense.put, a change': ({ group }) => ({
    ...{ k: 'expense.put', e: group.changed.e, b: 2 },
    s: shared(group.changed.e, group),
  }),
  'expense.delete': ({ group }) => ({ k: 'expense.delete', e: group.changed.e, b: 2 }),
  'comment.add': ({ group }) => ({
    ...{ k: 'comment.add', e: NEW_THING },
    s: comment(group.plain.e),
  }),
  'comment.delete': ({ group }) => ({ k: 'comment.delete', e: group.comment.e, b: 1 }),
  undo: ({ group: { changed } }) => ({
    ...{ k: 'undo', ek: 'expense', e: changed.e, b: 2 },
    u: Math.max(1, changed.last),
  }),
  'version.restore': ({ group: { changed } }) => ({
    ...{ k: 'version.restore', ek: 'expense', e: changed.e, b: 2 },
    u: Math.max(1, changed.first),
  }),
  'link.set': ({ group }) => ({ k: 'link.set', link: link(group.link, SECRET) }),
  'link.set, off': ({ group }) => ({ k: 'link.set', link: link(group.link, null) }),
  'link.reset': ({ group }) => ({ k: 'link.reset', link: link(group.link, SECRET) }),
} as const satisfies Record<string, MakeOp>;

/** The op that starts a group. */
const creates = (): ReturnType<MakeOp> => ({
  k: 'group.create',
  s: { name: 'Newgroup', t: 'trip', cur: 'USD', simp: 0 },
  create: { kind: 'group', seat: { id: NEW_SEAT, name: 'Newcomer' }, link: SECRET },
});

/** The name of a group that an account claimed: its id and its revision. */
const claimed = ({ seats }: Group): { e: string; b: number } => ({
  e: seats.guestClaimed ?? seats.accountOther ?? NEW_SEAT,
  b: 2,
});

/** The body of a sync as the phone of a person sends it. */
async function syncBody({ person }: Setting, body: object): Promise<object> {
  return {
    tag: person.device === null ? null : await tagOf(person.device),
    account: person.cookie === undefined ? null : person.account,
    cursors: {},
    account_seq: 0,
    account_rev: null,
    client_version: '1.0.0',
    ops: [],
    diag: null,
    ...body,
  };
}

/** A sync with one op. It asks for the whole log of the group too, so that the answer shows all it can. */
async function opSync(
  setting: Setting,
  op: Record<string, unknown>,
  g: string = setting.group.g,
  body: object = {},
): Promise<Sent> {
  const { group } = setting;
  const whole = { id: OP_ID, g, at: TEST_EPOCH - 5, ep: group.ep, ...op };
  const cursors = g === NEW_GROUP ? {} : { [g]: 0 };
  return {
    ...{ path: '/api/sync', method: 'POST', shows: [g], writes: true },
    body: await syncBody(setting, { cursors, ops: [whole], ...body }),
  };
}

/** The request of a kind of op. */
const sends =
  (make: MakeOp): Make =>
  (setting) =>
    opSync(setting, make(setting));

/** A sync that asks for what is new in a group and changes nothing. */
const pulls: Make = async (setting) => ({
  ...{ path: '/api/sync', method: 'POST', shows: [setting.group.g] },
  body: await syncBody(setting, { cursors: { [setting.group.g]: 0 } }),
});

/** The requests that send an op of each kind, under a name that says where it goes. */
const opsIn = (where: string, kinds: readonly (keyof typeof OPS)[]): Record<string, Make> =>
  Object.fromEntries(kinds.map((kind) => [`${kind}${where}`, sends(OPS[kind])]));

const KINDS = Object.keys(OPS) as (keyof typeof OPS)[];

/** The requests of a sync. */
const SYNCS: Record<string, Make> = {
  [BASE]: pulls,
  'a pull of a friend link': pulls,
  'a pull of a deleted group': pulls,
  'a pull of a group that was put away': pulls,
  'a pull of a group that is being erased': pulls,
  'a pull of a group that never was': pulls,
  ...opsIn('', KINDS),
  ...opsIn(
    ' in a deleted group',
    KINDS.filter((kind) => kind !== 'group.restore'),
  ),
  ...opsIn(' in a group that is being erased', KINDS),
  ...opsIn(' in a group that never was', KINDS),
  ...opsIn(' in a group that was put away', [
    ...['group.set', 'group.delete', 'seat.add', 'expense.put', 'link.set'],
  ] as (keyof typeof OPS)[]),
  ...opsIn(' in a friend link', [
    ...['group.set', 'seat.add', 'expense.put', 'comment.add', 'undo', 'link.reset'],
  ] as (keyof typeof OPS)[]),
  'group.restore of a group that was put away': sends(OPS['group.restore']),
  'group.restore of a group that is there': sends(OPS['group.restore']),

  'group.create': (setting) => opSync(setting, creates(), NEW_GROUP),
  'group.create with the id of a group': sends(creates),
  'group.create with the id of a group that is being erased': sends(creates),
  'group.create with the id of an account': (setting) =>
    opSync(setting, creates(), setting.world.host.account as string),

  'seat.set, the name somebody claimed': sends(({ group }) => ({
    ...{ k: 'seat.set', ...claimed(group), p: { name: 'Renamed' } },
  })),
  'seat.set, the household of a claimed name': sends(({ group }) => ({
    ...{ k: 'seat.set', ...claimed(group), p: { hh: 'Upstairs' } },
  })),

  'an op that says who acts': sends(({ group, world: { host } }) => ({
    ...{ k: 'comment.add', e: NEW_THING, s: comment(group.plain.e) },
    ...{ actor_seat_id: group.host, actor_kind: 'account' },
    ...{ account_id: host.account, device_id: host.device },
  })),
  ...Object.fromEntries(
    ['actor_seat_id', 'actor_kind', 'account_id', 'device_id'].map((field) => [
      `an op that says its ${field}`,
      sends(({ group, world: { host } }) => {
        const said = { actor_seat_id: group.host, actor_kind: 'account' };
        const all = { ...said, account_id: host.account, device_id: host.device };
        const op = { k: 'comment.add', e: NEW_THING, s: comment(group.plain.e) };
        return { ...op, [field]: all[field as keyof typeof all] };
      }),
    ]),
  ),
  'an op of a kind that no phone sends': sends(({ group, person }) => ({
    ...{ k: 'seat.claim', e: group.free.id, b: 1, account: person.account },
  })),
  'ops that another account queued': (setting) =>
    opSync(setting, OPS['comment.add'](setting), setting.group.g, {
      account: setting.world.host.account,
    }),
  'ops that another device queued': async (setting) =>
    opSync(setting, OPS['comment.add'](setting), setting.group.g, {
      tag: await tagOf(setting.world.host.device as string),
    }),

  'comment.add on a bill of another group': sends(({ stranger }) => ({
    ...{ k: 'comment.add', e: NEW_THING, s: comment(stranger.plain.e) },
  })),
  'expense.put with a name of another group': async (setting) => {
    const { group, stranger } = setting;
    const s = bill(NEW_THING, [group.host, stranger.free.id]);
    const sent = await opSync(setting, { k: 'expense.put', e: NEW_THING, b: 0, s });
    // The refusal says which of the names in the bill is not there.
    return { ...sent, shows: [group.g, stranger.free.id] };
  },
  'expense.put over a bill of another group': sends(({ group, stranger }) => ({
    ...{ k: 'expense.put', e: stranger.changed.e, b: 2 },
    s: shared(stranger.changed.e, group),
  })),
  'expense.delete of a bill of another group': sends(({ stranger }) => ({
    ...{ k: 'expense.delete', e: stranger.changed.e, b: 2 },
  })),
  'comment.delete of a comment of another group': sends(({ stranger }) => ({
    ...{ k: 'comment.delete', e: stranger.comment.e, b: 1 },
  })),
  'seat.set of a name of another group': sends(({ stranger }) => ({
    ...{ k: 'seat.set', e: stranger.free.id, b: 1, p: { name: 'Renamed' } },
  })),
  'undo of a bill of another group': sends((setting) =>
    OPS.undo({ ...setting, group: setting.stranger }),
  ),
  'version.restore of a bill of another group': sends((setting) =>
    OPS['version.restore']({ ...setting, group: setting.stranger }),
  ),
};

/** A read of a group. */
const readsGroup =
  (what: string): Make =>
  ({ group }) => ({ path: `/api/groups/${group.g}/${what}`, method: 'GET' });

/** The reads of a group, in every state it can have. */
const readsOf = (what: string): Record<string, Make> =>
  Object.fromEntries(
    [
      BASE,
      'a deleted group',
      'a group that was put away',
      'a group that is being erased',
      'a group that never was',
      'a friend link',
    ].map((name) => [name, readsGroup(what)]),
  );

/** The names of a group that anybody with the link may pick, as a peek shows them. */
const openIn = ({ seats, name, free }: Group, word: string): string[] => {
  const guests = ['guest', 'guestOther', 'guestRevoked', 'guestOldLink'] as const;
  return [
    ...[name, free.id, free.name],
    ...guests.flatMap((actor) => {
      const seat = seats[actor];
      return seat === undefined ? [] : [seat, `${word} of ${actor}`];
    }),
  ];
};

/** A look at what is behind a link. */
const peeks =
  (secret: (group: Group) => string = ({ link: right }) => right): Make =>
  ({ group }) => ({
    ...{ path: '/api/join/peek', method: 'POST' },
    body: { group: group.g, secret: secret(group) },
    shows: openIn(group, group.name.split(' ')[0] ?? ''),
  });

/** A join, which gives a phone without a session one of its own. */
const joins =
  (more: (group: Group) => object, secret = ({ link: right }: Group) => right): Make =>
  ({ group, person }) => ({
    ...{ path: '/api/join', method: 'POST', writes: true },
    body: { group: group.g, secret: secret(group), locale: 'en', ...more(group) },
    // The answer names the group and the seat that the phone holds from now on.
    shows: [group.g, group.free.id, ...Object.values(group.seats)],
    sets: !isLive(person.actor) ? ['session'] : [],
  });
const asFree = ({ free }: Group): object => ({ seat: free.id });

/** A body with the token of a login. */
const token = (changes: object = {}): Promise<string> => makeToken({ ...changes });
const loginOf = ({ subject, email }: Person): Promise<string> => token({ sub: subject, email });

/** The route and what a sign-in in its answer has in common. */
const posts = (path: string): Pick<Sent, 'path' | 'method'> => ({ path, method: 'POST' });
const SIGNS_IN = { sets: ['session'], writes: true } as const;

/** Somebody with an account who is not the one who asks. */
const anotherOf = ({ world: { people }, person }: Setting): Person =>
  person.actor === 'accountOther' ? people.account : people.accountOther;

/** A sign-in with the password of somebody. */
const signsIn =
  (who: (setting: Setting) => Person): Make =>
  async (setting) => {
    const as = who(setting);
    const body = { idToken: await loginOf(as), locale: 'en' };
    return { ...posts('/api/auth/signin'), ...SIGNS_IN, as, body };
  };

/** The password once more, on a device that is signed in. */
const proves =
  (path: string, passwordAt: number | undefined, who: (setting: Setting) => Person): Make =>
  async (setting) => {
    const as = who(setting);
    const at = passwordAt === undefined ? {} : { passwordAt };
    return { ...posts(path), ...SIGNS_IN, ...at, as, body: { idToken: await loginOf(as) } };
  };
const self = ({ person }: Setting): Person => person;

/** A new account with a password. */
const signsUp =
  (
    invite: (setting: Setting) => object,
    claims: (setting: Setting) => object = () => NEW_LOGIN,
  ): Make =>
  async (setting) => ({
    ...posts('/api/auth/signup'),
    ...SIGNS_IN,
    body: {
      invite: invite(setting),
      idToken: await token(claims(setting)),
      displayName: 'Newcomer',
      locale: 'en',
    },
  });

/** A sign-in with a recovery code. */
const recovers =
  (code: (setting: Setting) => string, who?: (setting: Setting) => Person): Make =>
  (setting) => ({
    ...posts('/api/auth/recovery'),
    ...SIGNS_IN,
    ...(who === undefined ? {} : { as: who(setting) }),
    body: { code: code(setting), locale: 'en' },
  });

/** A challenge of a ceremony. */
const CHALLENGE = toB64url(new Uint8Array(32).fill(7));

/** The end of a ceremony, whose cookie says what the test wants, whoever sends it. */
async function verifies(
  setting: Setting,
  about: Pick<Challenge, 'p'> & Partial<Challenge>,
  answer: { by: Authenticator; how: 'signIn' | 'register'; count?: number },
  more: Partial<Sent> & { body?: object } = {},
): Promise<Sent> {
  const { person, config } = setting;
  const live = isLive(person.actor);
  const [d, a] = [live ? person.device : null, live ? person.account : null];
  const ceremony = { c: CHALLENGE, d, a, i: null, ...about };
  const cookie = await sealChallenge(config, ceremony, TEST_EPOCH);
  const { by, how, count = 8 } = answer;
  const options = { challenge: CHALLENGE, count };
  const { body, ...rest } = more;
  return {
    ...posts('/api/auth/passkey/verify'),
    ...{ writes: true, always: ['no ceremony'], sets: ['session', 'no ceremony'] },
    ceremony: cookie.split(';')[0] ?? '',
    ...rest,
    body: { purpose: ceremony.p, response: await by[how](options), locale: 'en', ...body },
  };
}

/** The passkey of somebody. Whoever has none answers with the one of an account of the group. */
const passkeyOf = ({ people }: World, person: Person): Authenticator =>
  person.passkey ?? (people.account.passkey as Authenticator);

/** A sign-in with the passkey of an actor. */
const signsInBy =
  (actor: 'account' | 'ownerStale' | 'accountDeactivated', count = 8): Make =>
  (setting) => {
    const as = setting.world.people[actor];
    const by = as.passkey as Authenticator;
    return verifies(setting, { p: 'signin', a: null }, { by, how: 'signIn', count }, { as });
  };

/** The beginning of a ceremony. */
const begins =
  (body: (setting: Setting) => object): Make =>
  (setting) => ({
    ...posts('/api/auth/passkey/options'),
    ...{ sets: ['ceremony'], body: body(setting) },
  });

/** A check of an invite. */
const checks =
  (invite: (setting: Setting) => object): Make =>
  (setting) => ({
    ...posts('/api/invites/check'),
    body: invite(setting),
    shows: [setting.group.name, setting.group.free.name],
  });

const wrong = ({ id }: { id: string }): object => ({ id, secret: WRONG_SECRET });

/** The address of a new subscription. */
const subscribes =
  (endpoint: (setting: Setting) => string): Make =>
  (setting) => ({
    ...{ path: '/api/push/subscription', method: 'PUT', writes: true },
    body: { endpoint: endpoint(setting), keys: { p256dh: RFC.p256dh, auth: RFC.auth } },
  });

/** The requests of every row that says more than its route's plain one, by route and case. */
const MAKERS: Record<string, Record<string, Make>> = {
  'GET /api/health': { [BASE]: () => ({ path: '/api/health', method: 'GET' }) },
  'POST /api/sync': SYNCS,
  'GET /api/groups/:group/bootstrap': readsOf('bootstrap'),
  'GET /api/groups/:group/history': readsOf('history?before=1000'),
  'POST /api/join/peek': {
    [BASE]: peeks(),
    'a wrong secret': peeks(() => WRONG),
    'the link before the reset': peeks(({ oldLink }) => oldLink),
    'a deleted group': peeks(),
    'a group that is being erased': peeks(),
    'a group that never was': peeks(),
    'a group that was put away': peeks(),
    'a friend link': peeks(),
  },
  'POST /api/join': {
    [BASE]: joins(asFree),
    'a wrong secret': joins(asFree, () => WRONG),
    'the link before the reset': joins(asFree, ({ oldLink }) => oldLink),
    'a deleted group': joins((group) => ({ ...asFree(group), restore: true })),
    'a group that is being erased': joins((group) => ({ ...asFree(group), restore: true })),
    'a group that never was': joins(asFree),
    'a group that was put away': joins(asFree),
    'a group that was put away, to bring it back': joins((group) => ({
      ...asFree(group),
      restore: true,
    })),
    'a friend link': joins(asFree),
    'the name that a guest had': (setting) => {
      const { group, person } = setting;
      const had = isGuest(person.actor) ? group.seats[person.actor] : undefined;
      const seat = person.actor === 'guestClaimed' ? undefined : had;
      return joins(({ free }) => ({ seat: seat ?? free.id }))(setting);
    },
    'a name somebody claimed': joins((group) => ({ seat: claimed(group).e })),
    'a name that was removed': joins(({ seats }) => ({ seat: seats.accountRemoved })),
  },
  'POST /api/auth/signin': {
    [BASE]: signsIn(({ world }) => world.people.account),
    'a login without an account': async () => ({
      ...posts('/api/auth/signin'),
      body: { idToken: await token(NEW_LOGIN), locale: 'en' },
    }),
    'the login of a deactivated account': signsIn(({ world }) => world.people.accountDeactivated),
    'a login of the owner': signsIn(({ world }) => world.people.ownerStale),
    'a login that Google did not sign': async ({ world: { people } }) => ({
      ...posts('/api/auth/signin'),
      body: {
        idToken: await makeToken({ sub: people.account.subject }, { by: 'stranger' }),
        locale: 'en',
      },
    }),
  },
  'POST /api/auth/fresh': {
    [BASE]: proves('/api/auth/fresh', undefined, self),
    'the login of somebody else': proves('/api/auth/fresh', undefined, anotherOf),
  },
  'POST /api/auth/password-changed': {
    [BASE]: proves('/api/auth/password-changed', TEST_EPOCH - 1_000, self),
    'the login of somebody else': proves(
      ...(['/api/auth/password-changed', TEST_EPOCH - 1_000, anotherOf] as const),
    ),
  },
  'POST /api/auth/reset': {
    [BASE]: ({ world: { people } }) => ({
      ...posts('/api/auth/reset'),
      body: { email: people.account.email, locale: 'en' },
    }),
  },
  'POST /api/auth/signout': {
    [BASE]: () => ({ ...posts('/api/auth/signout'), writes: true, sets: ['no session'] }),
  },
  'POST /api/auth/pwned-range': {
    [BASE]: () => ({ ...posts('/api/auth/pwned-range'), body: { prefix: 'ABCDE' } }),
  },
  'POST /api/auth/passkey/options': {
    [BASE]: begins(() => ({ purpose: 'signin' })),
    'to sign up': begins(({ world }) => ({ purpose: 'signup', invite: world.invite })),
    'to sign up by a wrong secret': begins(({ world }) => ({
      ...{ purpose: 'signup', invite: wrong(world.invite) },
    })),
    'to prove it again': begins(() => ({ purpose: 'fresh' })),
    'to add one': begins(() => ({ purpose: 'add' })),
  },
  'POST /api/auth/passkey/verify': {
    [BASE]: signsInBy('account'),
    'the passkey of the owner': signsInBy('ownerStale'),
    'the passkey of a deactivated account': signsInBy('accountDeactivated'),
    'a passkey whose count went back': signsInBy('account', 3),
    'to sign up': (setting) => {
      const { invite, newPasskey: by } = setting.world;
      const about = { p: 'signup', a: fresh(4), i: invite.id } as const;
      const body = { invite, displayName: 'Newcomer' };
      return verifies(setting, about, { by, how: 'register' }, { body });
    },
    'to prove it again': (setting) => {
      const by = passkeyOf(setting.world, setting.person);
      return verifies(setting, { p: 'fresh' }, { by, how: 'signIn' }, { as: setting.person });
    },
    'to prove it again with the passkey of somebody else': (setting) => {
      const by = anotherOf(setting).passkey as Authenticator;
      return verifies(setting, { p: 'fresh' }, { by, how: 'signIn' });
    },
    'the ceremony of somebody else': (setting) => {
      const { account: as } = setting.world.people;
      const about = { p: 'fresh', d: as.device, a: as.account } as const;
      return verifies(setting, about, { by: as.passkey as Authenticator, how: 'signIn' }, { as });
    },
    'to add one': (setting) => {
      const answer = { by: setting.world.newPasskey, how: 'register' } as const;
      // The session stays as it is.
      const kept = { as: setting.person, sets: ['no ceremony'] } as const;
      return verifies(setting, { p: 'add' }, answer, kept);
    },
  },
  'POST /api/invites/check': {
    [BASE]: checks(({ world }) => world.invite),
    'an invite for a name': checks(({ group }) => group.invite),
    'a wrong secret': checks(({ group }) => wrong(group.invite)),
  },
  'POST /api/auth/signup': {
    [BASE]: signsUp(({ world }) => world.invite),
    'an invite for a name': signsUp(({ group }) => group.invite),
    'a login that has an account': signsUp(
      ({ world }) => world.invite,
      ({ world: { people } }) => ({ sub: people.account.subject, email: people.account.email }),
    ),
    'a wrong secret': signsUp(({ world }) => wrong(world.invite)),
  },
  'POST /api/auth/recovery': {
    [BASE]: recovers(
      ({ world }) => world.people.account.code,
      ({ world }) => world.people.account,
    ),
    'a code that nobody has': recovers(() => 'ZZZZZZZZZZZZZZZZ'),
    'the code of a deactivated account': recovers(
      ({ world }) => world.people.accountDeactivated.code,
    ),
  },
  'PUT /api/push/subscription': {
    [BASE]: subscribes(() => addressOf('new')),
    'the address of somebody else': subscribes(({ world }) =>
      addressOf(world.host.device as string),
    ),
  },
  'DELETE /api/push/subscription': {
    [BASE]: () => ({ path: '/api/push/subscription', method: 'DELETE', writes: true }),
  },
};

/** What a request could say about who sends it. */
const actorFields = ({ world: { host }, group }: Setting): Record<string, string> => ({
  ...{ account_id: host.account as string, device_id: host.device as string },
  ...{ actor_seat_id: group.host, actor_kind: 'account', role: 'owner' },
});

/** The plain request of a route with fields that say who sends it: in its body, or else in its query. */
const saysWho =
  (make: Make): Make =>
  async (setting) => {
    const plain = await make(setting);
    const said = actorFields(setting);
    // Such a body is refused before the handler of a ceremony takes its cookie away.
    if (plain.body !== undefined) return { ...plain, always: [], body: { ...plain.body, ...said } };
    const query = new URLSearchParams(said).toString();
    return { ...plain, path: `${plain.path}${plain.path.includes('?') ? '&' : '?'}${query}` };
  };

/** The request of every row, by the key of the row. */
export const REQUESTS: Readonly<Record<string, Make>> = Object.fromEntries(
  Object.entries(MAKERS).flatMap(([route, makers]) => {
    const all = Object.entries(makers);
    const plain = makers[BASE];
    const def = ROUTES.find((each) => nameOf(each) === route);
    if (plain !== undefined && def !== undefined && takesInput(def))
      all.push([ACTOR_FIELDS, saysWho(plain)]);
    return all.map(([name, make]) => [`${route}, ${name}`, make]);
  }),
);
