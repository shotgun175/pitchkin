import type { SyncReply } from '@pitchkin/engine';
import { beforeAll, describe, expect, it } from 'vitest';
import { deviceAlias } from '../../src/auth/alias';
import type { Dump } from '../helpers/db';
import { ACTORS, DEAD, isGuest, isLive, type Actor } from './actors';
import { keepLedger, takeChanges, type Change } from './ledger';
import { keyOf, MATRIX, type Expect, type MatrixRow } from './matrix';
import { NEW_GROUP, NEW_SEAT, REQUESTS, type Sent, type SetCookie, type Setting } from './requests';
import { cookiesOf, outcomeOf, prepare, reasonOf, resultsOf, send, type Answer } from './sending';
import { leaksIn } from './sentinels';
import { buildWorld, GROUPS, MEMBERS, PLACES, type Place, type World } from './world';

/** A half of a row: whose group its request is about. */
type Half = 'own' | 'other';

/** One check: a row for one actor, the request it made, and the group of it. */
type Checked = {
  row: MatrixRow;
  half: Half;
  actor: Actor;
  expected: Expect;
  sent: Sent;
  place: Place;
  g: string;
};

let world: World;
let kept: Dump;
/** The bodies that somebody got for a thing that is not theirs, by the kind of answer. */
const denials = new Map<string, { body: string; from: string }>();

beforeAll(async () => {
  prepare();
  world = await buildWorld();
  kept = await keepLedger();
}, 60_000);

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

/** The columns of the caller's own device that a request may move when it only reads. */
const METERS = new Set(['rows_day', 'rows_n', 'last_seen_at', 'expires_at']);

/** Says whether a job is about a group, or about an account that may be written to. */
function isJobOf(job: Record<string, unknown>, g: string, mine: (id: unknown) => boolean): boolean {
  const [kind, about] = String(job['id']).split(':');
  if (kind === 'purge_group') return about === g && job['group_id'] === g;
  return kind === 'alert' && mine(about);
}

/** Says whether a change of an account is one that no request makes. */
const isRise = (columns: readonly string[]): boolean =>
  columns.includes('role') || columns.includes('status');

/**
 * Says whether a request may make a change without a word in its row. A refused one may only count. A
 * granted one that reads may move the meters of its own device. One that writes may write to the group it
 * is about, to the caller's own device and account, to those of whom it signs in, and to new ones.
 */
function isAllowed({ table, before, after, columns }: Change, checked: Checked): boolean {
  const { expected, actor, sent, g } = checked;
  if (table === 'counters' || table === 'usage_daily') return true;
  if (expected !== 'ok') return false;
  const row = after ?? before ?? {};
  const own = isLive(actor) ? world.people[actor] : null;
  const isOwnDevice = own !== null && own.device === row['id'];
  if (table === 'devices' && isOwnDevice && columns.length > 0)
    if (columns.every((column) => METERS.has(column))) return true;
  if (sent.writes !== true) return false;

  const isNew = before === null;
  const known = kept.accounts.map(({ id }) => id);
  const mine = (id: unknown): boolean =>
    id !== null && (id === sent.as?.account || id === own?.account || !known.includes(id));
  switch (table) {
    case 'groups':
      return row['id'] === g;
    case 'seats':
      // No request gives a name of a group that is there to an account.
      if (isNew && g !== NEW_GROUP && row['account_id'] !== null) return false;
      return row['group_id'] === g && !columns.includes('account_id');
    case 'ops':
    case 'entities':
      return row['group_id'] === g;
    case 'guest_grants': {
      const isNewDevice = !kept.devices.some(({ id }) => id === row['device_id']);
      return row['group_id'] === g && (isNewDevice || row['device_id'] === own?.device);
    }
    case 'devices':
      return (isOwnDevice || isNew) && (row['account_id'] === null || mine(row['account_id']));
    case 'accounts':
      return mine(row['id']) && (isNew ? row['role'] === 'member' : !isRise(columns));
    case 'auth_links':
    case 'passkeys':
    case 'recovery_codes':
    case 'account_events':
      return mine(row['account_id']);
    case 'jobs':
      return isJobOf(row, g, mine);
    default:
      return false;
  }
}

/**
 * What a request changed that neither its kind nor its row allows, each as a table or a column. No word
 * lets a request move the meter of a device that did not send it.
 */
const wrongChanges = (changes: readonly Change[], checked: Checked): string[] =>
  changes
    .filter((change) => !isAllowed(change, checked))
    .flatMap(({ table, columns, after }) => {
      const isOthers = table === 'devices' && after?.['id'] !== world.people[checked.actor].device;
      const names = columns.length === 0 ? [table] : columns.map((each) => `${table}.${each}`);
      return names.filter(
        (name, i) =>
          checked.row.writes?.[name] === undefined ||
          (isOthers && METERS.has(columns[i] as string)),
      );
    });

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
      actor_kind: isGuest(actor) || !isMember ? 'guest' : 'account',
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
  if (row.gone !== undefined) expect(reply.gone).toEqual(why === undefined ? [] : [{ g, why }]);
}

/**
 * Checks that somebody gets one and the same answer for everything that is not theirs, and for every id
 * that is taken, whatever has it.
 */
function checkDenial({ expected, actor, row, half }: Checked, answer: Answer): void {
  const isTaken = row.reason === 'id_taken' && expected.startsWith('result');
  if (!isTaken && !expected.endsWith('404 not_found')) return;
  if (!isTaken) expect(reasonOf(answer)).toBeUndefined();
  const results = resultsOf(answer);
  const body = JSON.stringify(results.length > 0 ? results : [answer.text, [...answer.headers]]);
  const key = `${actor}, ${isTaken ? 'a taken id' : results.length > 0 ? 'an op' : 'a request'}`;
  const first = denials.get(key);
  if (first === undefined) denials.set(key, { body, from: `${keyOf(row)}, ${half}` });
  else expect(body, `the answer to ${first.from}`).toBe(first.body);
}

/** Runs one row for one actor and checks all that the answer and the ledger show. */
async function check(row: MatrixRow, half: Half, actor: Actor): Promise<void> {
  const place: Place = row.on?.[half] ?? half;
  const { people, groups } = world;
  const group = groups[place];
  const setting: Setting = {
    ...{ world, person: people[actor], group, config: prepare() },
    stranger: groups[place === 'other' ? 'own' : 'other'],
  };
  const sent = await REQUESTS[keyOf(row)]?.(setting);
  const expected = row[half]?.[actor];
  if (sent === undefined || expected === undefined) throw new Error('no request, or no answer');
  const g = row.case === 'group.create' ? NEW_GROUP : group.g;
  const checked: Checked = { row, half, actor, expected, sent, place, g };

  const answer = await send(sent, people[actor].cookie);
  const changes = await takeChanges();
  expect(outcomeOf(answer)).toBe(expected);
  if (expected.includes('422')) expect(reasonOf(answer)).toBe(row.reason);
  checkHeaders(checked, answer);

  const granted = expected === 'ok';
  const shown = [answer.text, ...[...answer.headers].flat()].join('\n');
  // A sync names the group that it was asked for, also where it refuses the op.
  const free = answer.status === 200 ? (sent.shows ?? []) : [];
  const leaks = leaksIn(world, actor, shown, { free, as: (granted && sent.as) || null });
  expect(leaks).toEqual([]);

  expect(wrongChanges(changes, checked)).toEqual([]);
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
  checkDenial(checked, answer);
}

describe.each(MATRIX.map((row) => [keyOf(row), row] as const))('%s', (_, row) => {
  for (const half of ['own', 'other'] as const) {
    if (row[half] === undefined) continue;
    it.each(ACTORS.map((actor) => [actor, row[half]?.[actor]] as const))(
      `${row.on?.[half] ?? half}, %s: %s`,
      (actor) => check(row, half, actor),
    );
  }
});
