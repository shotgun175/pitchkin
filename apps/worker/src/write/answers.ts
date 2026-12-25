import {
  SYNC_LIMITS,
  type EntityKind,
  type Issue,
  type OpRecord,
  type OpResult,
  type RejectReason,
} from '@pitchkin/engine';
import type { GroupWork, Working } from './working';

/** Takes the id off each kind of result, which planOps puts back. */
type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never;

/** What becomes of one op. */
export type Answer = WithoutId<OpResult>;

export const NOT_FOUND: Answer = { status: 404, code: 'not_found' };
export const FORBIDDEN: Answer = { status: 403, code: 'forbidden' };
export const BUSY: Answer = { status: 409, code: 'busy' };

/** Refuses an op for a reason, and for a seat where one is the cause. */
export function rejected(reason: RejectReason, seat?: string): Answer {
  return { status: 422, code: 'rejected', reason, ...(seat === undefined ? {} : { seat }) };
}

/** Says whether an issue is about the name of a person or a group. */
const aboutName = ({ path, code }: Issue): boolean =>
  code === 'name_invalid' || path === 'name' || path.endsWith('.name');

/** Refuses an op for what is wrong in it; a phone shows a bad name at the name. */
export function invalid(issues: readonly Issue[]): Answer {
  const code = issues.length > 0 && issues.every(aboutName) ? 'name_invalid' : 'rejected';
  return { status: 422, code, reason: 'invalid', issues: [...issues] };
}

/** Says that an op landed before, and where. */
export const replayed = (seq: number, rev: number): Answer => ({
  status: 200,
  seq,
  rev,
  replay: 1,
});

/**
 * A conflict that shows what a thing is now, and the first of the ops a phone has not seen, with a sign
 * when there are more. The first ones, because there a phone finds an op of its own that landed without
 * its knowing. All conflicts of a request share one number of bytes. The first shows at least what the
 * thing is; when that of another no longer fits, its op has to be sent again.
 */
function conflict(work: Working, head: OpRecord | undefined, { ops, whole }: Since): Answer {
  if (!work.showHead(head)) return BUSY;
  const first = ops.slice(0, SYNC_LIMITS.sinceRows);
  const cut = first.findIndex((op) => !work.showOp(op));
  const since = cut === -1 ? first : first.slice(0, cut);
  return {
    status: 409,
    code: 'conflict',
    head: head ?? null,
    since,
    ...(whole && since.length === ops.length ? {} : { more: 1 }),
  };
}

/** A conflict that shows what a thing is now, and none of its ops. */
export function conflictAt(work: Working, head: OpRecord | undefined): Answer {
  return conflict(work, head, { ops: [], whole: true });
}

/** The ops of a thing after a revision, oldest first, and whether that is all of them. */
export type Since = { ops: readonly OpRecord[]; whole: boolean };

/**
 * What happened to a thing since a revision, as far as it was read without a gap. The rows of one read
 * are shared by all ops of a request: a chain of very many ops lacks its oldest, and one of too many
 * bytes those before the current op. So only a chain is whole that starts right after the revision and
 * has every op up to its last.
 */
export function sinceOf(
  work: Working,
  group: GroupWork,
  kind: EntityKind,
  e: string,
  base: number,
): Since {
  const chain = work.chainOf(group, kind, e, base);
  const all = chain.filter(({ rev }) => rev > base);
  const start = all[0]?.rev ?? 0;
  const ops = all.filter(({ rev }, i) => rev === start + i);
  return { ops, whole: start === base + 1 && ops.length === all.length };
}

/** A conflict with the ops a phone has not seen, as far as they were read. */
export function conflictSince(
  work: Working,
  group: GroupWork,
  kind: EntityKind,
  e: string,
  base: number,
): Answer {
  const head = work.headOf(group, kind, e);
  if (head === undefined || base >= head.rev) return conflictAt(work, head);
  return conflict(work, head, sinceOf(work, group, kind, e, base));
}
