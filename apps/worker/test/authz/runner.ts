import type { SyncReply } from '@pitchkin/engine';
import { beforeAll, describe, expect, it } from 'vitest';
import { deviceAlias } from '../../src/auth/alias';
import { dumpAll, type Dump } from '../helpers/db';
import { ACTORS, DEAD, isLive, isPlaced, type Actor } from './actors';
import { keepLedger, takeChanges, type Change } from './ledger';
import { keyOf, MATRIX, type MatrixRow } from './matrix';
import {
  NEW_GROUP,
  NEW_SEAT,
  pulls,
  REQUESTS,
  type Sent,
  type SetCookie,
  type Setting,
} from './requests';
import { cookiesOf, outcomeOf, prepare, reasonOf, resultsOf, send, type Answer } from './sending';
import { leaksIn } from './sentinels';
import { missingChanges, wrongChanges, type Checked, type Half } from './whose';
import { buildWorld, GROUPS, MEMBERS, PLACES, type Group, type Place, type World } from './world';

let world: World;
let kept: Dump;
/** What each actor got for what never was, by the kind of request. */
const nothings = new Map<string, string>();

/** The cookies that an answer must set, and no others. */
function cookiesFor({ expected, actor, sent }: Checked): SetCookie[] {
  if (expected === '401 signed_out' || expected === '401 device_revoked')
    return DEAD[actor] === 'clears' ? ['no session'] : [];
  return expected === 'ok' ? [...(sent.sets ?? [])].sort() : [...(sent.always ?? [])];
}

/** Checks the headers: the cookies, whose session a new one is, and what makes the browser forget. */
function checkHeaders(checked: Checked, answer: Answer): void {
  const { expected, actor, row } = checked;
  const { names, session } = cookiesOf(answer);
  expect(names).toEqual(cookiesFor(checked));
  if (session !== null) {
    const id = String(session).split('.')[0];
    const { device, cookie } = world.people[actor];
    expect(session).not.toBe(cookie);
    // Whoever has a session stays on the same device; everybody else gets a new one.
    if (isLive(actor)) expect(id).toBe(device);
    else expect(kept.devices.map((each) => each['id'])).not.toContain(id);
  }
  const wiped =
    expected === '401 device_revoked' || (expected === 'ok' && row.route.endsWith('/signout'));
  expect(answer.headers.get('clear-site-data')).toBe(wiped ? '"cookies", "storage"' : null);
  expect(answer.headers.get('cache-control')).toContain('no-store');
}

/**
 * Checks the ops that a request added: in the name of whoever sent it, and of nobody else. Whoever joins
 * by the link is a guest there, also with an account.
 */
async function checkAuthors(
  changes: readonly Change[],
  checked: Checked,
  answer: Answer,
): Promise<void> {
  const { actor, g, place, row } = checked;
  const ops = changes.filter(({ table }) => table === 'ops');
  if (ops.length === 0) return;
  const id = isLive(actor)
    ? world.people[actor].device
    : String(cookiesOf(answer).session).split('.')[0];
  const { seats } = world.groups[place];
  const joins = row.route === 'POST /api/join';
  const isMember = g === NEW_GROUP || MEMBERS[place].includes(actor);
  for (const { before, after } of ops) {
    expect(before, 'no op that is there is changed').toBeNull();
    expect(after).toMatchObject({
      ...{ group_id: g, device_id: await deviceAlias(g, id ?? '') },
      actor_kind: g !== NEW_GROUP && (isPlaced(actor) || !isMember) ? 'guest' : 'account',
      actor_seat_id: joins ? answer.body['seat'] : g === NEW_GROUP ? NEW_SEAT : seats[actor],
    });
  }
}

/** Checks that whoever was let in by the link holds the name of the answer now, by the link of today. */
function checkPlace(changes: readonly Change[], { actor, g }: Checked, answer: Answer): void {
  const { link_epoch } = kept.groups.find(({ id }) => id === g) ?? {};
  const given = changes.filter(({ table }) => table === 'guest_grants').map(({ after }) => after);
  const seat_id = answer.body['seat'];
  expect(given).toEqual([
    expect.objectContaining({ group_id: g, seat_id, link_epoch, revoked_at: null }),
  ]);
  if (isLive(actor)) expect(given[0]?.['device_id']).toBe(world.people[actor].device);
}

/** Checks what a sync says of groups: all that the caller is in and no other, and why one is gone. */
function checkSync(reply: SyncReply, { row, half, actor, expected, sent, g }: Checked): void {
  const { account } = world.people[actor];
  expect(reply.me.account).toBe(account);
  const places = PLACES.filter((place) => MEMBERS[place].includes(actor));
  const made = g === NEW_GROUP && expected === 'ok' ? [g] : [];
  // The row says why the group is gone, for whoever was never in it and for whom the op put out.
  const why = row.gone?.[half]?.[actor];
  const theirs = [...places.map((place) => world.groups[place].g), ...made]
    .filter((each) => why === undefined || each !== g)
    .sort();
  expect(reply.groups.map((each) => each.g).sort()).toEqual(theirs);
  for (const op of reply.ops) expect(theirs).toContain(op.group_id);

  const { cursors } = sent.body as { cursors: Record<string, number> };
  // A group that the phone could not make is not gone: it sends the op again.
  const unmade = row.case.startsWith('group.create') && expected !== 'ok';
  const asked = Object.keys(cursors).filter((each) => !unmade && !theirs.includes(each));
  expect(reply.gone.map((each) => each.g)).toEqual(asked);
  expect(reply.gone).toEqual(why === undefined ? [] : [{ g, why }]);
}

/** The requests for what never was, by what else can be refused as if it were not there. */
const NEVER = {
  'an op': 'POST /api/sync, comment.add in a group that never was',
  'a pull': 'POST /api/sync, a pull of a group that never was',
  'a request': 'POST /api/join/peek, a group that never was',
  'a new group': 'POST /api/sync, group.create with the id of an account',
  'an invite': 'POST /api/invites/check, a wrong secret',
  'a code': 'POST /api/auth/recovery, a code that nobody has',
} as const;

/** Which of them an answer must be like, when it is about something that is not the caller's. */
function neverOf({ row, half, actor, expected, place }: Checked): keyof typeof NEVER | null {
  const isNewGroup = row.case.startsWith('group.create');
  if (isNewGroup && row.reason === 'id_taken' && expected.startsWith('result 422'))
    return 'a new group';
  if (expected === 'result 404 not_found') return 'an op';
  if (expected === '404 not_found') return 'a request';
  if (expected === '404 invite_invalid') return 'an invite';
  if (expected === '401 code_invalid') return 'a code';
  const isPull = row.route === 'POST /api/sync' && REQUESTS[keyOf(row)] === pulls;
  const isGone = row.gone?.[half]?.[actor] !== undefined;
  return isPull && isGone && !MEMBERS[place].includes(actor) ? 'a pull' : null;
}

/**
 * All of an answer but the ids that the request itself brought. Why a group is gone is left out too: the
 * row says it, and checkSync compares it.
 */
function bareOf(answer: Answer, { g, actor, place }: Checked, kind: keyof typeof NEVER): string {
  const { status, body, headers } = answer;
  const { gone } = body as Partial<SyncReply>;
  const bare = gone === undefined ? body : { ...body, gone: gone.map((each) => each.g) };
  // Whoever is in the group whose id was taken gets what is new there as well.
  const isIn = kind === 'a new group' && MEMBERS[place].includes(actor);
  const text = JSON.stringify(isIn ? resultsOf(answer) : [status, bare, [...headers]]);
  return text.replaceAll(g, 'the group').replaceAll(/"id":"[^"]*"(?=,"status")/g, '"id":"the op"');
}

/**
 * Checks that somebody gets for everything that is not theirs, whatever it is, all of the answer that they
 * get for an id that nobody ever made, and for every new group whose id is taken the answer for that of an
 * account.
 */
async function checkDenial(checked: Checked, answer: Answer): Promise<void> {
  const kind = neverOf(checked);
  if (kind === null) return;
  if (checked.row.reason === undefined) expect(reasonOf(answer)).toBeUndefined();
  const { actor, place } = checked;
  const bare = bareOf(answer, checked, kind);
  const key = `${actor}, ${kind}, ${kind === 'a new group' && MEMBERS[place].includes(actor)}`;
  let nothing = nothings.get(key);
  if (nothing === undefined) {
    const { nowhere, other } = world.groups;
    const setting = { ...settingOf(actor, nowhere), stranger: other };
    const sent = (await REQUESTS[NEVER[kind]]?.(setting)) as Sent;
    const first = await send(sent, world.people[actor].cookie);
    await takeChanges();
    const { cursors = {} } = sent.body as { cursors?: Record<string, number> };
    const [g = nowhere.g] = Object.keys(cursors);
    nothing = bareOf(first, { ...checked, g }, kind);
    nothings.set(key, nothing);
  }
  expect(bare, `the answer to ${NEVER[kind]}`).toBe(nothing);
}

/** What the requests of an actor about a group are made from. */
const settingOf = (actor: Actor, group: Group): Setting => ({
  ...{ world, person: world.people[actor], group, config: prepare() },
  stranger: world.groups[group.place === 'other' ? 'own' : 'other'],
});

/** Runs one row for one actor and checks all that the answer and the ledger show. */
async function check(row: MatrixRow, half: Half, actor: Actor): Promise<void> {
  const place: Place = row.on?.[half] ?? half;
  const group = world.groups[place];
  const sent = await REQUESTS[keyOf(row)]?.(settingOf(actor, group));
  const expected = row[half]?.[actor];
  if (sent === undefined || expected === undefined) throw new Error('no request, or no answer');
  const g = row.case === 'group.create' ? NEW_GROUP : group.g;
  const before = sent.given === true ? await dumpAll() : kept;
  const checked: Checked = { world, before, row, half, actor, expected, sent, place, g };

  const answer = await send(sent, world.people[actor].cookie);
  const changes = await takeChanges(before);
  expect(outcomeOf(answer)).toBe(expected);
  if (expected.includes('422')) expect(reasonOf(answer)).toBe(row.reason);
  checkHeaders(checked, answer);

  const granted = expected === 'ok';
  const shown = [answer.text, ...[...answer.headers].flat()].join('\n');
  // A sync names the group that it was asked for, also where it refuses the op.
  const free = answer.status === 200 ? (sent.shows ?? []) : [];
  const leaks = leaksIn(world, actor, shown, { free, as: (granted && sent.as) || null });
  expect(leaks).toEqual([]);

  if (granted && sent.says !== undefined) expect(answer.body).toEqual(sent.says);

  expect(wrongChanges(changes, checked)).toEqual([]);
  expect(missingChanges(changes, checked)).toEqual([]);
  const isSync = row.route === 'POST /api/sync' && answer.status === 200;
  const stored = changes.filter(({ table }) => table === 'ops').length;
  // The ops that start a group are its own, its first name and its link.
  if (isSync) expect(stored).toBe(granted && sent.writes === true ? (g === NEW_GROUP ? 3 : 1) : 0);
  if (granted) await checkAuthors(changes, checked, answer);
  if (granted && row.route === 'POST /api/join' && !MEMBERS[place].includes(actor))
    checkPlace(changes, checked, answer);
  if (isSync) checkSync(answer.body as unknown as SyncReply, checked);
  // Whoever is in the group does see its texts, or else the check for leaks would prove nothing.
  const isIn = MEMBERS[place].includes(actor) && row.gone?.[half]?.[actor] === undefined;
  if (granted && isIn && (isSync || row.route.includes(':group')))
    expect(answer.text).toContain(GROUPS[place].word);
  await checkDenial(checked, answer);
}

/**
 * Runs one half of every row, for every actor. Each half has a test file of its own, so that they run
 * beside each other.
 */
export function runMatrix(half: Half): void {
  beforeAll(async () => {
    prepare();
    world = await buildWorld();
    kept = await keepLedger();
  }, 60_000);

  const rows = MATRIX.filter((row) => row[half] !== undefined);
  describe.each(rows.map((row) => [keyOf(row), row] as const))('%s', (_, row) => {
    it.each(ACTORS.map((actor) => [actor, row[half]?.[actor]] as const))(
      `${row.on?.[half] ?? half}, %s: %s`,
      (actor) => check(row, half, actor),
    );
  });
}
