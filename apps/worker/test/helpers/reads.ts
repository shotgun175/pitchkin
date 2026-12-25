import { env } from 'cloudflare:workers';
import { parseOpRecord, type BootstrapReply, type HistoryReply } from '@pitchkin/engine';
import { expect } from 'vitest';
import type { Who } from './apply';
import { call } from './request';
import { fill } from './sync';

/** Asks for a page of a group's current state, the first one unless told after which id. */
export const askBoot = (who: Who, g: string, after?: string): Promise<Response> =>
  call(`/api/groups/${g}/bootstrap${after === undefined ? '' : `?after=${after}`}`, {
    cookie: who.cookie,
  });

/** Asks for a page of a group's older ops. */
export const askHistory = (who: Who, g: string, before: number | string): Promise<Response> =>
  call(`/api/groups/${g}/history?before=${before}`, { cookie: who.cookie });

/** A page of the current state that must come; every op in it must be one a phone can read. */
export async function boot(who: Who, g: string, after?: string): Promise<BootstrapReply> {
  const response = await askBoot(who, g, after);
  expect(response.status).toBe(200);
  const reply = (await response.json()) as BootstrapReply;
  const { first } = reply;
  for (const op of [...reply.ops, ...(first === null ? [] : [first.group, ...first.recent])])
    expect(parseOpRecord(op)).toEqual({ ok: true, value: op });
  return reply;
}

/** A page of older ops that must come. */
export async function history(who: Who, g: string, before: number): Promise<HistoryReply> {
  const response = await askHistory(who, g, before);
  expect(response.status).toBe(200);
  const reply = (await response.json()) as HistoryReply;
  for (const op of reply.ops) expect(parseOpRecord(op)).toEqual({ ok: true, value: op });
  return reply;
}

/**
 * Adds ops to a group up to a seq and an entity for each, a comment whose text has some letters. Every
 * seventh one is deleted.
 */
export async function fillThings(g: string, to: number, letters = 1): Promise<void> {
  await fill(g, to, letters);
  await env.LEDGER.batch([
    env.LEDGER.prepare(
      `INSERT INTO entities (group_id, id, kind, rev, last_seq, last_op_id, created_seq, deleted, updated_at)
      SELECT group_id, entity_id, entity_kind, 1, seq, op_id, seq, seq % 7 = 0, created_at
      FROM ops WHERE group_id = ?1 AND entity_kind = 'comment'
        AND entity_id NOT IN (SELECT id FROM entities WHERE group_id = ?1)`,
    ).bind(g),
    env.LEDGER.prepare(
      `UPDATE ops SET kind = 'comment.delete', state = '{"del":1}'
      WHERE group_id = ?1 AND entity_kind = 'comment' AND seq % 7 = 0`,
    ).bind(g),
  ]);
}
