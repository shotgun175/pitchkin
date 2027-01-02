import type { OpResult, PhoneOp } from '@pitchkin/engine';
import { findOwnOp, type OutboxReason, type SyncClient } from '../sync';

/** What became of a change that only the server can take. */
export type ChangeAnswer =
  | { ok: true }
  | { ok: false; why: 'offline' | 'later' | 'conflict' | 'limit' | 'gone' }
  | { ok: false; why: 'refused'; reason: Exclude<OutboxReason, null> };

/** Says whether a conflict shows that the change was made after all, as when its first answer was lost. */
function isOwn(op: PhoneOp, result: Extract<OpResult, { code: 'conflict' }>): boolean {
  if (op.k === 'link.set' || op.k === 'link.reset')
    // The link has no history to look in, but nobody else can have made the same secret.
    return op.link.to !== null && result.link?.secret === op.link.to;
  return findOwnOp(result, op.id) !== 'conflict';
}

/**
 * Says what the answer to a change means for the person who made it.
 *
 * @param op The change.
 * @param answer What the client gave.
 * @param isThere Whether its group is still on the phone.
 */
export function answerOf(
  op: PhoneOp,
  answer: Awaited<ReturnType<SyncClient['sendNow']>>,
  isThere: boolean,
): ChangeAnswer {
  if ('offline' in answer) return { ok: false, why: 'offline' };
  if ('problem' in answer) return { ok: false, why: 'later' };
  const { result } = answer;
  if (result.status === 200) return { ok: true };
  if (result.status === 409 && result.code === 'conflict' && isOwn(op, result)) return { ok: true };
  if (result.status === 429) return { ok: false, why: 'limit' };
  if (result.status === 404 || !isThere) return { ok: false, why: 'gone' };
  if (result.status === 409)
    return { ok: false, why: result.code === 'conflict' ? 'conflict' : 'later' };
  if (result.status === 403) return { ok: false, why: 'refused', reason: 'forbidden' };
  const reason = result.code === 'name_invalid' ? result.code : result.reason;
  return { ok: false, why: 'refused', reason };
}
