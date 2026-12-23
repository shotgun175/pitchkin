import { HOT_STATEMENTS } from '@pitchkin/db';
import type { AccountEvent, AccountSet, SyncReply, SyncRequest } from '@pitchkin/engine';
import type { Session } from '../auth/session';
import type { Ctx } from '../route';

/** The most events one answer holds. */
const EVENTS = 100;

/** Reads the events of an account after a seq. One more than a page holds tells that there are more. */
async function eventsAfter(ctx: Ctx, account: string, seq: number): Promise<AccountEvent[]> {
  type Row = { seq: number; kind: string; payload: string | null; created_at: number };
  const rows = await ctx.deps.db.all<Row>(HOT_STATEMENTS.accountEvents, account, seq, EVENTS + 1);
  return rows.map(({ seq: at, kind, payload, created_at }) => ({
    seq: at,
    kind: kind as AccountEvent['kind'],
    payload: payload === null ? null : (JSON.parse(payload) as Record<string, unknown>),
    at: created_at,
  }));
}

/** The list of the account set that each part of the statement fills. */
const LISTS = {
  contact: 'contacts',
  contact_seat: 'contact_seats',
  block: 'blocks',
  invite: 'invites',
} as const;

/** Reads everything about the account that its phones keep a copy of. */
async function readSet(ctx: Ctx, account: string): Promise<AccountSet | null> {
  type Row = { t: 'profile' | keyof typeof LISTS; j: string };
  const rows = await ctx.deps.db.all<Row>(HOT_STATEMENTS.accountSet, account);
  const profile = rows.find(({ t }) => t === 'profile');
  if (profile === undefined) return null;
  const set: AccountSet = {
    profile: JSON.parse(profile.j) as AccountSet['profile'],
    contacts: [],
    contact_seats: [],
    blocks: [],
    invites: [],
  };
  for (const { t, j } of rows) if (t !== 'profile') set[LISTS[t]].push(JSON.parse(j));
  return set;
}

/**
 * What changed about the caller's account: nothing for a guest, and nothing when the phone has it all,
 * which the session tells without a statement.
 */
export async function accountPart(ctx: Ctx, req: SyncRequest): Promise<SyncReply['account']> {
  const { accountId, eventSeq, accountRev } = ctx.session as Session;
  if (accountId === null || eventSeq === null || accountRev === null) return null;
  const { account_seq, account_rev } = req;
  if (account_seq === eventSeq && account_rev === accountRev) return null;

  const read = account_seq === eventSeq ? [] : await eventsAfter(ctx, accountId, account_seq ?? 0);
  const events = read.slice(0, EVENTS);
  const more = read.length > EVENTS;
  // The phone asks from here next time; where nothing is left, that is the last event there is.
  const last = events.at(-1)?.seq ?? 0;
  return {
    seq: more ? last : Math.max(last, eventSeq),
    rev: accountRev,
    events,
    more,
    set: account_rev === accountRev ? null : await readSet(ctx, accountId),
  };
}
