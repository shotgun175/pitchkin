import { env } from 'cloudflare:workers';
import type { PhoneOp } from '@pitchkin/engine';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { sha256 } from '../../src/auth/keys';
import { apply, type Who } from '../helpers/apply';
import { Authenticator, storePasskey } from '../helpers/authenticator';
import { DAY, putAway, run } from '../helpers/join';
import { bill, uuid } from '../helpers/plan';
import { RFC } from '../helpers/push';
import { makeLink, setPasswordTime } from '../helpers/tokens';
import {
  makeAccount,
  makeCode,
  makeDevice,
  makeInvite,
  type DeviceOptions,
  type Invite,
} from '../helpers/world';
import { ACTORS, isGuest, isPlaced, PLACED, type Actor } from './actors';

/** When the password of everybody last changed, as Google and the ledger know it. */
export const PASSWORD_AT = TEST_EPOCH - 30 * DAY;

/** The groups, each with a word that every text of it holds and nothing else does. */
export const GROUPS = {
  /** Where most actors are or were. */
  own: { word: 'Quince', letter: 'q' },
  /** The group of others. */
  other: { word: 'Mulberry', letter: 'm' },
  /** What two people share by a friend link. */
  friend: { word: 'Loquat', letter: 'f' },
  /** With the people of the own group: deleted by a member, */
  deleted: { word: 'Medlar', letter: 'd' },
  /** put away because nobody used it, */
  away: { word: 'Sorrel', letter: 's' },
  /** and being erased. */
  purging: { word: 'Damson', letter: 'e' },
  /** With the people of the other group, and deleted by a member. */
  otherDeleted: { word: 'Rowan', letter: 'r' },
  /** Not there: nobody ever made it. */
  nowhere: { word: 'Nowhere', letter: 'n' },
} as const;

/** The name of a group of the world. */
export type Place = keyof typeof GROUPS;
/** Every group that exists. */
export const PLACES = (Object.keys(GROUPS) as Place[]).filter((place) => place !== 'nowhere');

/** Who has or had a name in the groups of either side. */
const OWN_SIDE = [
  'guest',
  'guestRevoked',
  'guestOldLink',
  'guestClaimed',
  'account',
  'accountFresh',
  'accountRemoved',
  'accountResetFresh',
  'accountCodeFresh',
  'deviceRevoked',
  'deviceExpired',
  'deviceOldEpoch',
  'accountDeactivated',
  'guestRemoved',
  'guestExpired',
  'guestSignedOut',
  'accountGuest',
] as const satisfies readonly Actor[];
const OTHER_SIDE = [
  'guestOther',
  'accountOther',
  'accountRemoved',
] as const satisfies readonly Actor[];
/** Everybody who has or had a name in a group. */
export const PEOPLE: Record<Exclude<Place, 'nowhere'>, readonly Actor[]> = {
  own: OWN_SIDE,
  deleted: OWN_SIDE,
  away: OWN_SIDE,
  purging: OWN_SIDE,
  other: OTHER_SIDE,
  otherDeleted: OTHER_SIDE,
  friend: ['account', 'accountOther'],
};

/** Who may see a group and act in it, with a session that is alive. */
const OWN_MEMBERS = [
  'guest',
  'account',
  'accountFresh',
  'accountResetFresh',
  'accountCodeFresh',
  'accountGuest',
] as const satisfies readonly Actor[];
export const MEMBERS: Record<Place, readonly Actor[]> = {
  own: OWN_MEMBERS,
  deleted: OWN_MEMBERS,
  away: OWN_MEMBERS,
  purging: [],
  other: OTHER_SIDE,
  otherDeleted: OTHER_SIDE,
  friend: ['account', 'accountOther'],
  nowhere: [],
};

/** The two who are in every group and send nothing. */
type Bystander = 'host' | 'claimer';

/** Somebody with a device, an account or both. */
export type Person<A extends Actor | Bystander = Actor> = {
  actor: A;
  device: string | null;
  account: string | null;
  cookie: string | undefined;
  /** The name of the account, its login and its email. */
  name: string;
  subject: string;
  email: string;
  passkey: Authenticator | null;
  code: string;
  /** What the events of the account call its phone, and whom it has in its list of people. */
  phone: string;
  contact: string;
};

/** A group with the ids and the texts a request needs of it. */
export type Group = {
  place: Place;
  g: string;
  name: string;
  /** The link's secret, and the one before it. */
  link: string;
  oldLink: string;
  /** The revision of its settings, and the epoch that a change on a copy of it carries. */
  rev: number;
  ep: number;
  /** The id of the op that started it. */
  first: string;
  /** Who started it, a name that is free, and the name of each person. */
  host: string;
  free: { id: string; name: string };
  seats: Partial<Record<Actor, string>>;
  /** A bill that was changed once, one that was not, and a comment, each with its last seq. */
  changed: { e: string; first: number; last: number };
  plain: { e: string; seq: number };
  comment: { e: string; seq: number };
  /** A picture that is there and is used for nothing. */
  file: string;
  /** An invite that is bound to the free name. */
  invite: Invite;
};

/** Everything the matrix runs in. */
export type World = {
  people: Record<Actor, Person>;
  /** Two with accounts who are in every group and send nothing: who made it, and who claimed a name. */
  host: Person<Bystander>;
  claimer: Person<Bystander>;
  /** A secret that a sign-in replaced a moment ago, on the device of accountFresh. */
  replacedCookie: string;
  groups: Record<Place, Group>;
  /** An invite of the host that is bound to nothing. */
  invite: Invite;
  /** A passkey that nobody has yet. */
  newPasskey: Authenticator;
};

/** The id of a thing of a group, made from the group's place in the list and a number. */
function idIn(place: Place, n: number): string {
  return uuid((Object.keys(GROUPS).indexOf(place) + 1) * 0x1000 + n, n === 0 ? 0xa : 0xe);
}

/** The group of a place as its requests name it, whether it is there or not. */
function groupOf(place: Place): Group {
  const { word, letter } = GROUPS[place];
  const seat = (n: number): string => `${letter}${n.toString().padStart(9, '0')}`;
  const [seats, people] = [{} as Group['seats'], place === 'nowhere' ? [] : PEOPLE[place]];
  people.forEach((actor, index) => (seats[actor] = seat(index + 2)));
  return {
    place,
    g: idIn(place, 0),
    name: `${word} group`,
    link: `${word}_new`.padEnd(22, '-'),
    oldLink: `${word}_old`.padEnd(22, '-'),
    rev: 1,
    ep: 1,
    first: idIn(place, 0x101),
    host: seat(0),
    free: { id: seat(1), name: `${word} free` },
    seats,
    changed: { e: idIn(place, 1), first: 0, last: 0 },
    plain: { e: idIn(place, 2), seq: 0 },
    comment: { e: idIn(place, 3), seq: 0 },
    file: idIn(place, 4),
    invite: { id: `${word}-`.padEnd(22, 'i'), secret: `${word}-`.padEnd(43, 's') },
  };
}

/** What makes the devices of the actors differ. */
const DEVICES: Partial<Record<Actor, DeviceOptions>> = {
  account: { authAt: TEST_EPOCH - DAY },
  accountFresh: { authAt: TEST_EPOCH - 60_000 },
  accountOther: { authAt: TEST_EPOCH - DAY },
  accountRemoved: { authAt: TEST_EPOCH - DAY },
  accountResetFresh: { authAt: TEST_EPOCH - 60_000, epoch: 2 },
  accountCodeFresh: { authAt: TEST_EPOCH - 60_000 },
  // The four whose sessions are over would pass every other check.
  deviceRevoked: { authAt: TEST_EPOCH - 60_000, revokedAt: TEST_EPOCH - 5 },
  deviceExpired: { authAt: TEST_EPOCH - 60_000, expiresAt: TEST_EPOCH },
  deviceOldEpoch: { authAt: TEST_EPOCH - 60_000, epoch: 1 },
  accountDeactivated: { authAt: TEST_EPOCH - 60_000 },
  ownerStale: { authAt: TEST_EPOCH - 600_001 },
  ownerFresh: { authAt: TEST_EPOCH - 600_000 },
  guestExpired: { expiresAt: TEST_EPOCH },
  guestSignedOut: { revokedAt: TEST_EPOCH - 5 },
  accountGuest: { authAt: TEST_EPOCH - DAY },
};

/** The epoch of an account whose sessions were ended once. */
const EPOCHS: Partial<Record<Actor | Bystander, number>> = {
  accountResetFresh: 2,
  deviceOldEpoch: 2,
};

/** A recovery code made from a number. */
const codeOf = (n: number): string => `${n.toString().padStart(2, '0')}AB23CD45EF67GH`;

/** Adds an account with a login, a passkey and a recovery code. */
async function addAccount<A extends Actor | Bystander>(
  actor: A,
  n: number,
): Promise<Omit<Person<A>, 'device' | 'cookie'>> {
  const owner = actor === 'ownerStale';
  const name = `Person ${actor}.`;
  const account = await makeAccount({
    name,
    role: owner ? 'owner' : 'member',
    status: actor === 'accountDeactivated' ? 'deactivated' : 'active',
    epoch: EPOCHS[actor] ?? 1,
  });
  const [subject, email] = [`login-${actor}`, `${actor.toLowerCase()}@example.com`];
  const [passkey, code] = [await Authenticator.create(), codeOf(n)];
  await makeLink(account, subject);
  await setPasswordTime(account, PASSWORD_AT);
  await run('UPDATE accounts SET email = ?2 WHERE id = ?1', account, email);
  await run('UPDATE auth_links SET email = ?2 WHERE account_id = ?1', account, email);
  await storePasskey(account, passkey, 7);
  await makeCode(account, code);
  const [phone, contact] = [`Phone ${actor}.`, `Contact ${actor}.`];
  await addContact(account, uuid(n + 1, 0x9), contact);
  return { actor, account, name, subject, email, passkey, code, phone, contact };
}

/** Puts somebody into the list of people of an account, and has the account block them. */
async function addContact(account: string, contact: string, name: string): Promise<void> {
  await run(
    'INSERT INTO contacts (account_id, id, name, created_at, updated_at) VALUES (?1, ?2, ?3, 1, 1)',
    ...[account, contact, name],
  );
  await run(
    'INSERT INTO blocks (account_id, blocked_id, created_at) VALUES (?1, ?2, 1)',
    ...[account, contact],
  );
}

/** Gives every device a push address of its own. */
const subscribeAll = (): Promise<unknown> =>
  run(
    'UPDATE devices SET push_endpoint = ?1 || id, push_p256dh = ?2, push_auth = ?3',
    ...[addressOf(''), RFC.p256dh, RFC.auth],
  );

/** The push address of a device. */
export const addressOf = (device: string): string => `https://web.push.apple.com/${device}`;

/** Adds the person behind an actor. The owner is one person with two devices. */
async function addPerson(actor: Actor, n: number, owner?: Person): Promise<Person> {
  const guest = {
    ...{ actor, account: null, name: '', subject: 'login-account', email: 'account@example.com' },
    ...{ passkey: null, code: codeOf(ACTORS.indexOf('account')), phone: '', contact: '' },
  };
  if (actor === 'anonymous') return { ...guest, device: null, cookie: undefined };
  const known = isGuest(actor) ? guest : (owner ?? (await addAccount(actor, n)));
  const options = { ...DEVICES[actor], ...(known.account ? { account: known.account } : {}) };
  const { id, cookie } = await makeDevice(options);
  return { ...known, actor, device: id, cookie };
}

/** Adds the events of the way an account signed in, as the sign-in left them. */
async function addEvents({ account }: Person, kinds: [string, object][]): Promise<void> {
  const put = env.LEDGER.prepare(
    'INSERT INTO account_events (account_id, seq, kind, payload, created_at) VALUES (?1, ?2, ?3, ?4, ?5)',
  );
  await env.LEDGER.batch([
    ...kinds.map(([kind, payload], i) =>
      put.bind(account, i + 1, kind, JSON.stringify(payload), TEST_EPOCH - 60_000),
    ),
    env.LEDGER.prepare('UPDATE accounts SET event_seq = ?2 WHERE id = ?1').bind(
      account,
      kinds.length,
    ),
  ]);
}

/** An op of the host, whose id says which it is. */
const hostOp = (place: Place, n: number, k: string, fields: object): PhoneOp =>
  ({
    ...{ id: idIn(place, 0x100 + n), g: idIn(place, 0), at: TEST_EPOCH - DAY, ep: 1, k },
    ...fields,
  }) as unknown as PhoneOp;

/** What becomes of a name: the account that claims it, if one does, and whether it is removed. */
type Claim = { seat: string; account: string | null; out: boolean };

/** Claims names of a group for accounts and removes some names, claimed or not, as an op of each. */
async function claim(group: Group, claims: Claim[]): Promise<void> {
  const { g, place } = group;
  const list = JSON.stringify(claims.map((each, i) => ({ ...each, id: idIn(place, 0x200 + i) })));
  await env.LEDGER.batch([
    env.LEDGER.prepare(
      `INSERT INTO ops (group_id, seq, op_id, kind, entity_kind, entity_id, rev, prev_seq, actor_kind, state, created_at)
      SELECT s.group_id, g.head_seq + c.key + 1, c.value->>'id',
        CASE WHEN c.value->>'out' THEN 'seat.remove' ELSE 'seat.claim' END, 'seat', s.id, 2, s.last_seq, 'account',
        json_patch(o.state, json_object('acct', c.value->>'account', 'st',
          CASE WHEN c.value->>'out' THEN 'removed' ELSE 'active' END)), ?3
      FROM json_each(?2) c JOIN seats s ON s.group_id = ?1 AND s.id = c.value->>'seat'
      JOIN groups g ON g.id = s.group_id JOIN ops o ON o.group_id = s.group_id AND o.seq = s.last_seq`,
    ).bind(g, list, TEST_EPOCH - DAY),
    env.LEDGER.prepare(
      `UPDATE seats SET (account_id, status, rev, last_seq) = (
        SELECT o.state->>'acct', o.state->>'st', 2, o.seq FROM ops o
        WHERE o.group_id = seats.group_id AND o.entity_id = seats.id AND o.rev = 2)
      WHERE group_id = ?1 AND id IN (SELECT value->>'seat' FROM json_each(?2))`,
    ).bind(g, list),
    env.LEDGER.prepare(
      'UPDATE groups SET head_seq = head_seq + json_array_length(?2) WHERE id = ?1',
    ).bind(g, list),
  ]);
}

/** Gives everybody who came by the link their places: one ended, one by the link before the reset. */
async function letIn(group: Group, people: Record<Actor, Person>): Promise<void> {
  const put = env.LEDGER.prepare(
    `INSERT INTO guest_grants (device_id, group_id, seat_id, link_epoch, notify, created_at, revoked_at)
    VALUES (?1, ?2, ?3, ?4, '{}', ?5, ?6)`,
  );
  const grants = PLACED.flatMap((actor) => {
    const [{ device }, seat] = [people[actor], group.seats[actor]];
    if (seat === undefined) return [];
    const epoch = actor === 'guestOldLink' ? 1 : 2;
    const revoked = actor === 'guestRevoked' ? TEST_EPOCH - 5 : null;
    return [put.bind(device, group.g, seat, epoch, TEST_EPOCH - DAY, revoked)];
  });
  // Nobody is a guest in a friend link.
  if (grants.length > 0) await env.LEDGER.batch(grants);
}

/** Makes a group as its host would, with a name for everybody, some bills and a comment. */
async function addGroup(
  place: Exclude<Place, 'nowhere'>,
  people: Record<Actor, Person>,
  host: Who,
  claimer: string,
): Promise<Group> {
  const group = groupOf(place);
  const { word } = GROUPS[place];
  const { g, link, oldLink, seats, free, changed, plain, comment } = group;
  let n = 0;
  const send = async (k: string, fields: object): Promise<number> => {
    n += 1;
    const { results } = await apply(host, [hostOp(place, n, k, fields)], { now: TEST_EPOCH - DAY });
    const [result] = results;
    if (result?.status !== 200) throw new Error(`the world: ${place}, ${k}`);
    return result.seq;
  };
  const text = (what: string): string => `${word} ${what}`;
  await send('group.create', {
    s: { name: group.name, t: 'trip', cur: 'USD', simp: 0 },
    create: { kind: 'group', seat: { id: group.host, name: text('host') }, link: oldLink },
  });
  await send('link.reset', { link: { from: oldLink, to: link } });
  const add = (e: string, name: string) => send('seat.add', { e, s: { name, st: 'active' } });
  await add(free.id, free.name);
  for (const [actor, seat] of Object.entries(seats)) await add(seat, text(`of ${actor}`));
  const entry = (e: string, what: string): object => ({
    e,
    s: bill(e, [group.host, free.id], { d: text(what) }),
  });
  changed.first = await send('expense.put', { ...entry(changed.e, 'dinner'), b: 0 });
  changed.last = await send('expense.put', { ...entry(changed.e, 'supper'), b: 1 });
  plain.seq = await send('expense.put', { ...entry(plain.e, 'boat'), b: 0 });
  comment.seq = await send('comment.add', {
    e: comment.e,
    s: { on: plain.e, text: text('words') },
  });

  const claims = Object.entries(seats).flatMap(([actor, seat]): Claim[] => {
    const { account } = people[actor as Actor];
    if (actor === 'guestRemoved') return [{ seat, account: null, out: true }];
    if (actor === 'guestClaimed') return [{ seat, account: claimer, out: false }];
    const out = actor === 'accountRemoved' && place !== 'other' && place !== 'otherDeleted';
    return account === null || isPlaced(actor as Actor) ? [] : [{ seat, account, out }];
  });
  await claim(group, claims);
  await letIn(group, people);
  if (place === 'friend') await run("UPDATE groups SET kind = 'friend' WHERE id = ?1", g);
  if (place === 'deleted' || place === 'otherDeleted') await send('group.delete', { b: 1 });
  if (place === 'away') await putAway(g);
  if (place === 'purging')
    await run('UPDATE groups SET deleted_at = 4, purging_at = 5 WHERE id = ?1', g);
  await run('UPDATE groups SET last_activity_at = ?2 WHERE id = ?1', g, TEST_EPOCH - DAY);
  await run(
    "INSERT INTO files (owner_id, id, status, created_at) VALUES (?1, ?2, 'ready', 1)",
    g,
    group.file,
  );
  group.invite = await makeInvite(host.account as string, { group: g, seat: free.id });
  const { results } = await run('SELECT rev, epoch FROM groups WHERE id = ?1', g);
  const [row] = results as { rev: number; epoch: number }[];
  return { ...group, rev: row?.rev ?? 0, ep: row?.epoch ?? 0 };
}

/** Adds somebody who is not in the matrix, with a device of their own. */
async function addBystander(actor: Bystander, n: number): Promise<Person<Bystander>> {
  const known = await addAccount(actor, n);
  const { id, cookie } = await makeDevice({ account: known.account as string });
  return { ...known, device: id, cookie };
}

/**
 * Builds the world in an empty ledger: every actor, every group, and what tells one from the other.
 *
 * Everybody's list of people, whom they block, and the one file of each group are bare rows, there so that
 * no answer of today holds those of others. What the app does with them has no request yet, so the part
 * that builds it brings its own things to this world, with the rows that say who may see and change them.
 */
export async function buildWorld(): Promise<World> {
  const people = {} as Record<Actor, Person>;
  for (const [n, actor] of ACTORS.entries())
    people[actor] = await addPerson(
      actor,
      n,
      actor === 'ownerFresh' ? people.ownerStale : undefined,
    );
  const [host, claimer] = [await addBystander('host', 98), await addBystander('claimer', 99)];
  await addEvents(people.accountResetFresh, [
    ['password.changed', { how: 'reset' }],
    ['device.signin', { m: 'password', f: 1, l: people.accountResetFresh.phone }],
  ]);
  await addEvents(people.accountCodeFresh, [
    ['code.used', { l: people.accountCodeFresh.phone }],
    ['device.signin', { m: 'code', f: 1, l: people.accountCodeFresh.phone }],
  ]);

  const groups = { nowhere: groupOf('nowhere') } as World['groups'];
  const maker = { device: host.device, account: host.account, cookie: host.cookie } as Who;
  for (const place of PLACES)
    groups[place] = await addGroup(
      place as Exclude<Place, 'nowhere'>,
      people,
      maker,
      claimer.account as string,
    );

  // Only now, since the reset of a link takes some away.
  await subscribeAll();

  const { device, cookie } = people.accountFresh;
  const replaced = 'R'.repeat(43);
  await env.LEDGER.prepare('UPDATE devices SET old_secret_hash = ?2 WHERE id = ?1')
    .bind(device, await sha256(replaced))
    .run();
  return {
    ...{ people, host, claimer, groups, invite: await makeInvite(host.account as string) },
    newPasskey: await Authenticator.create(),
    replacedCookie: `${(cookie ?? '').split('.')[0]}.${replaced}`,
  };
}
