import type { PhoneOp } from '@pitchkin/engine';
import { invalid, rejected, replayed, type Answer } from './answers';
import { checkState } from './checks';
import { InternalError } from './internal';
import type { GroupWork, Working } from './working';

type LinkOp = Extract<PhoneOp, { k: 'link.set' | 'link.reset' }>;

/**
 * The answer to a link op whose link is there already, or null. Neither a resent reset nor a resent
 * change does anything a second time, and a reset to the same link is none.
 */
export function linkedBefore({ row }: GroupWork, { k, link }: LinkOp): Answer | null {
  if (k === 'link.reset' && link.from === link.to)
    return invalid([{ path: 'link.to', code: 'invalid' }]);
  return row.link_secret === link.to ? replayed(row.head_seq, 0) : null;
}

/**
 * Changes the link of a group, or turns it on or off; a reset also ends the place of every guest. The
 * op says that it happened and never which link: whoever reads the log could join with it.
 */
export function planLink(work: Working, group: GroupWork, op: LinkOp): Answer {
  const { g, row } = group;
  const { from, to } = op.link;
  if (row.link_secret !== from) {
    const link = { secret: row.link_secret, epoch: row.link_epoch };
    return { status: 409, code: 'conflict', head: null, since: [], link };
  }
  const isReset = op.k === 'link.reset';
  const epoch = row.link_epoch + (isReset ? 1 : 0);
  const state = isReset
    ? { le: epoch, ended: work.input.grants.get(g) ?? 0 }
    : { on: to === null ? 0 : 1 };
  const draft = { kind: op.k, entityKind: 'event', entityId: g, before: null } as const;
  const checked = checkState({ ...draft, state });
  if (!checked.ok) throw new InternalError('state_misfit');
  const reason = work.land(group, {
    ...draft,
    opId: op.id,
    state: checked.state,
    rev: 0,
    prevSeq: null,
    clientAt: op.at,
  });
  if (reason !== null) return rejected(reason);
  row.link_secret = to;
  row.link_epoch = epoch;
  if (isReset) {
    work.endGrants(g);
    if (group.via === 'guest') row.quota_guest_resets += 1;
    else {
      row.quota_account_resets += 1;
      // After a guest's reset the old count goes on: the guest may be the one who lets them all in.
      row.join_epoch = epoch;
    }
  }
  return { status: 200, seq: row.head_seq, rev: 0 };
}
