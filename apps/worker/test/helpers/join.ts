import { env } from 'cloudflare:workers';
import { newEntityId, newShortId, type JoinPeekReply, type JoinReply } from '@pitchkin/engine';
import { seededRng, TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { expect } from 'vitest';
import { apply, person, visitor, type Who } from './apply';
import { adds, creates, op, seatNo, SECRET } from './plan';
import { call } from './request';
import { tagOf } from './world';

const rng = seededRng(21);
const clock = testClock(TEST_EPOCH);
/** A new id of a group or a thing. */
export const newId = (): string => newEntityId(clock, rng);
/** What a phone sends that joins with a name of its own: it makes the id. */
export const asNew = (name: string): { newSeat: { id: string; name: string } } => ({
  newSeat: { id: newShortId(rng), name },
});

/** The names every group of these tests has: Ana, who claimed hers, and three that are free. */
export const [ANA, BO, CY, DI] = [seatNo(0), seatNo(1), seatNo(2), seatNo(3)] as const;
/** A secret of the right shape that opens nothing. */
export const WRONG = 'Z'.repeat(22);
export const DAY = 86_400_000;
const AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

/** Runs a statement on the ledger. */
export const run = (
  sql: string,
  ...values: (string | number | null)[]
): Promise<D1Result<Record<string, unknown>>> =>
  env.LEDGER.prepare(sql)
    .bind(...values)
    .all();

/** Ana's group with her phone: 6 ops. The free names are added out of their order. */
export async function shared(): Promise<{ g: string; ana: Who }> {
  const [g, ana] = [newId(), await person()];
  const names = [adds(DI, 'Di', { g }), adds(BO, 'Bo', { g }), adds(CY, 'Cy', { g })];
  await apply(ana, [{ ...creates(g), id: newId() }, ...names]);
  return { g, ana };
}

/** Asks what is behind a link. */
export const askPeek = (group: string, secret = SECRET, cookie?: string): Promise<Response> =>
  call('/api/join/peek', { method: 'POST', body: { group, secret }, cookie });

/** What is behind a link that must open. */
export async function peek(group: string, secret = SECRET): Promise<JoinPeekReply> {
  const response = await askPeek(group, secret);
  expect(response.status).toBe(200);
  return response.json();
}

/** Asks to join by a link, from a phone without a session unless it brings a cookie. */
export const askJoin = (group: string, body: object, cookie?: string): Promise<Response> =>
  call('/api/join', {
    method: 'POST',
    body: { group, secret: SECRET, locale: 'en-US', ...body },
    cookie,
    headers: { 'user-agent': AGENT },
  });

/** The session cookie an answer set, or null. */
export function cookieOf(response: Response): string | null {
  const [cookie, ...others] = response.headers.getSetCookie();
  expect(others).toEqual([]);
  return cookie === undefined ? null : (/^pk_s=([^;]*)/.exec(cookie)?.[1] ?? '');
}

/** Joins, which must work, and gives the name, and the phone when it is a new one. */
export async function join(
  group: string,
  body: object,
  who?: Who,
): Promise<{ seat: string; phone: Who }> {
  const response = await askJoin(group, body, who?.cookie);
  expect(response.status).toBe(200);
  const reply = (await response.json()) as JoinReply;
  const cookie = cookieOf(response);
  expect(cookie === null).toBe(who !== undefined);
  const phone = who ?? { device: cookie?.split('.')[0] ?? '', account: null, cookie: cookie ?? '' };
  const me = { account: phone.account, tag: await tagOf(phone.device) };
  expect(reply).toEqual({ group, seat: expect.any(String) as string, me });
  return { seat: reply.seat, phone };
}

/** The grant of a phone in a group. */
export const grantOf = async (
  { device }: Who,
  g: string,
): Promise<Record<string, unknown> | undefined> =>
  (await run('SELECT * FROM guest_grants WHERE device_id = ?1 AND group_id = ?2', device, g))
    .results[0];

/** Puts a group away as the sweep does with one that nobody used for a year. */
export async function putAway(g: string, why = 'dormant', at = TEST_EPOCH - DAY): Promise<void> {
  const until = at + 90 * DAY;
  await env.LEDGER.batch([
    env.LEDGER.prepare(
      `INSERT INTO ops (group_id, seq, op_id, kind, entity_kind, entity_id, rev, prev_seq, actor_kind, state, created_at)
      SELECT g.id, g.head_seq + 1, ?2, 'group.delete', 'group', g.id, g.rev + 1, g.last_seq, 'system',
        json_set(o.state, '$.del', 1, '$.why', ?3), ?4
      FROM groups g JOIN ops o ON o.group_id = g.id AND o.seq = g.last_seq WHERE g.id = ?1`,
    ).bind(g, newId(), why, at),
    env.LEDGER.prepare(
      `UPDATE groups SET head_seq = head_seq + 1, last_seq = head_seq + 1, rev = rev + 1, deleted_at = ?2,
        purge_after = ?3 WHERE id = ?1`,
    ).bind(g, at, until),
    env.LEDGER.prepare(
      `INSERT INTO jobs (id, kind, due_at, group_id, created_at)
      VALUES ('purge_group:' || ?1, 'purge_group', ?2, ?1, ?3)`,
    ).bind(g, until, at),
  ]);
}

/** A link that must not open, and why, each on a group of its own; the last one is put away. */
export async function shutLinks(): Promise<{ why: string; g: string; secret: string }[]> {
  const groups = await Promise.all(Array.from({ length: 9 }, () => shared()));
  const at = (i: number): string => groups[i]?.g ?? '';
  const gone = groups[3]?.ana as Who;
  await run('UPDATE groups SET purging_at = 5, deleted_at = 4 WHERE id = ?1', at(0));
  await run('UPDATE groups SET link_secret = NULL WHERE id = ?1', at(1));
  await apply(gone, [op('group.delete', { g: at(3), b: 1 })]);
  await putAway(at(4), 'dormant_nolink');
  await run('UPDATE groups SET link_secret = NULL WHERE id = ?1', at(4));
  await putAway(at(5), 'dormant_nolink');
  await putAway(at(6));
  await run('UPDATE groups SET purging_at = 5 WHERE id = ?1', at(6));
  await putAway(at(7));
  // Its 90 days are over, and the job that erases it has not started.
  await putAway(at(8), 'dormant', TEST_EPOCH - 90 * DAY);
  return [
    { why: 'unknown group', g: newId(), secret: SECRET },
    { why: 'wrong secret', g: at(2), secret: WRONG },
    { why: 'being erased', g: at(0), secret: SECRET },
    { why: 'link off', g: at(1), secret: SECRET },
    { why: 'deleted by a member', g: at(3), secret: SECRET },
    { why: 'put away with its link off', g: at(4), secret: SECRET },
    { why: 'put away as one whose link was off', g: at(5), secret: SECRET },
    { why: 'put away and being erased', g: at(6), secret: SECRET },
    { why: 'put away, wrong secret', g: at(7), secret: WRONG },
    { why: 'put away too long ago', g: at(8), secret: SECRET },
  ];
}

/** A phone with a session of a guest that is in no group. */
export const bystander = (): Promise<Who> => visitor();

/** The seqs, kinds and actors of the ops of a group from one on. */
export const opsFrom = async (g: string, seq: number): Promise<Record<string, unknown>[]> =>
  (await run('SELECT * FROM ops WHERE group_id = ?1 AND seq >= ?2 ORDER BY seq', g, seq)).results;
