import { env } from 'cloudflare:workers';
import {
  parseOpRecord,
  SYNC_LIMITS,
  type MembershipRow,
  type PhoneOp,
  type SyncReply,
  type SyncRequest,
} from '@pitchkin/engine';
import { TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { expect } from 'vitest';
import { overrideDeps, type Deps } from '../../src/deps';
import type { Who } from './apply';
import { keepingUsage, memoryLogger } from './fakes';
import { call } from './request';
import { tagOf } from './world';

/** The log of the requests since given was called last. */
export let log = memoryLogger();

/** Sets the time of the requests that follow and starts a new log. */
export function given(partial: Partial<Deps> = {}, now = TEST_EPOCH): void {
  log = memoryLogger();
  overrideDeps({ log, clock: testClock(now), usage: keepingUsage(), ...partial });
}

/**
 * For the tests that count what each of 50 ops reads: the limit of names would refuse 50 ops on stored bills
 * before anything is read, and the rows of an op must stay few whatever that limit is.
 */
export const ANY_NAMES: Partial<Deps> = { limits: { ...SYNC_LIMITS, seats: Infinity } };

/** Sends a sync as a phone would, as its own session unless told, and gives the answer. */
export async function post(who: Who, body: Partial<SyncRequest> = {}): Promise<Response> {
  const whole: SyncRequest = {
    tag: await tagOf(who.device),
    account: who.account,
    cursors: {},
    account_seq: null,
    account_rev: null,
    client_version: '1.0.0',
    ops: [],
    diag: null,
    ...body,
  };
  return call('/api/sync', { method: 'POST', body: whole, cookie: who.cookie });
}

/** Sends a sync that must succeed and gives its reply; every op in it must be one a phone can read. */
export async function sync(who: Who, body: Partial<SyncRequest> = {}): Promise<SyncReply> {
  const response = await post(who, body);
  expect(response.status).toBe(200);
  const reply = (await response.json()) as SyncReply;
  for (const op of reply.ops) expect(parseOpRecord(op)).toEqual({ ok: true, value: op });
  return reply;
}

/** Sends ops alone and gives their results. */
export const send = async (who: Who, ops: PhoneOp[]): Promise<SyncReply['results']> =>
  (await sync(who, { ops })).results;

/** The row of a group in a reply. */
export const rowIn = ({ groups }: SyncReply, g: string): MembershipRow | undefined =>
  groups.find((row) => row.g === g);

/** Adds ops to a group up to a seq, each a comment of its own with a text of some letters. */
export async function fill(g: string, to: number, letters = 1): Promise<void> {
  await env.LEDGER.batch([
    env.LEDGER.prepare(
      `WITH RECURSIVE n (seq) AS (
        SELECT head_seq + 1 FROM groups WHERE id = ?1
        UNION ALL SELECT seq + 1 FROM n WHERE seq < ?2)
      INSERT INTO ops (group_id, seq, op_id, kind, entity_kind, entity_id, rev, actor_kind, state, created_at)
      SELECT ?1, seq, id, 'comment.add', 'comment', id, 1, 'guest',
        json_object('on', id, 'text', replace(hex(zeroblob(?3)), '00', 'x')), ?4
      FROM (SELECT seq, printf('0199f2a0-0000-7000-9000-%012x', seq) AS id FROM n)`,
    ).bind(g, to, letters, TEST_EPOCH),
    env.LEDGER.prepare('UPDATE groups SET head_seq = ?2 WHERE id = ?1').bind(g, to),
  ]);
}
