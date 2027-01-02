import {
  balancesOf,
  deltaOf,
  deriveId,
  effectOf,
  foldOps,
  isTombstone,
  KIND_ENTITY,
  parseWith,
  redactOp,
  SyncRequestSchema,
  syncNames,
  syncWeight,
  TOMBSTONE,
  validateOpState,
  type AccountSet,
  type BootstrapReply,
  type Effect,
  type EntityKind,
  type GoneReason,
  type GroupFold,
  type HistoryReply,
  type MembershipRow,
  type OpKind,
  type OpRecord,
  type OpResult,
  type PhoneOp,
  type RedactState,
  type SeatState,
  type SeatView,
  type SyncConfig,
  type SyncReply,
  type SyncRequest,
} from '@pitchkin/engine';
import { TEST_EPOCH } from '@pitchkin/testkit';
import type { Reply } from '../../../../src/lib/sync/ports';
import { uuid } from './make';

/** Whose cookie a phone holds. */
export type Session = { tag: string; account: string | null };

/** A group of the server: its log, and who is in it. */
type Group = {
  id: string;
  ops: OpRecord[];
  epoch: number;
  /** The secret of its link; null while that is off. */
  link: string | null;
  /** The seat of each account (`a:<id>`) and device (`d:<tag>`) in it. */
  places: Map<string, string>;
  /** Why each of those that left did. */
  left: Map<string, GoneReason>;
};

/** What an op writes. */
type Write = {
  id: string;
  kind: OpKind;
  entityKind: EntityKind;
  entityId: string;
  state: Record<string, unknown>;
  patch?: Record<string, unknown> | null;
  undoes?: number | null;
};

/** What a restore brings back. */
export type Copy = Map<string, OpRecord[]>;

/** Leaves the id to the caller. */
type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never;
type Answer = WithoutId<OpResult>;

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const DAY = 86_400_000;
/** The seconds left of a day. */
const restOf = (now: number): number => Math.ceil((DAY - (now % DAY)) / 1_000);

/** An error answer. */
export function problem(
  status: number,
  code: string,
  o: { retryAfter?: number; details?: unknown } = {},
): Reply {
  const { retryAfter = null, details } = o;
  return {
    kind: 'problem',
    status,
    code,
    retryAfter,
    ...(details === undefined ? {} : { details }),
  };
}

/**
 * A small server built on the engine's own fold: enough of the real one to run phones against it. It
 * keeps whole logs and folds them again for every question, so there is little in it that can be wrong
 * in the same way as the phone.
 */
export class LedgerServer {
  readonly groups = new Map<string, Group>();
  /** The sizes of its pages, and what it takes in one request. */
  readonly limits = {
    rows: 300,
    boot: 300,
    recent: 100,
    history: 100,
    farBehind: 2_000,
    weight: 5_000,
    seats: 2_500,
    /** Ops of one thing in a conflict. */
    since: 100,
    /** Events of an account in one answer. */
    events: 100,
    /** Loads from the start of one group on one device in a day. */
    loads: 3,
  };
  /** What the real server answers at times. A test sets these, and each is asked where it can happen. */
  readonly odd = {
    /** Says that a commit failed twice, so that every op of a request is busy. */
    isBusy: (): boolean => false,
    /** The place in a request of the first op over the limit of the day, null for none. */
    capFrom: (): number | null => null,
    /** Happens between the read of a membership and that of its rows. */
    whileLoading: (): void => undefined,
    /** Says that a group is neither listed nor gone, as when it is the caller's again by now. */
    isSilent: (): boolean => false,
  };
  /** What fails until a test says otherwise: whatever writes, and every pull of a group. */
  readonly broken: { writes: boolean; group: string | null } = { writes: false, group: null };
  /** How many events each account has. */
  readonly events = new Map<string, number>();
  private readonly loads = new Map<string, number>();
  config: SyncConfig = {
    vapid: { key: 'key', fp: 'fingerprint' },
    push: { fp: 'fingerprint', subscribed: false, ep: null },
    min_version: '0.0.0',
    notices: [],
  };
  /** Whose session brought each op of a phone that ever landed, and under which name in the group. */
  readonly landed = new Map<string, Session & { seat: string | undefined }>();
  /** Says whether ops have to name the account of their session, as those of the real server do. */
  checksAccount = true;
  /** The revision of every account's set. */
  accountRev = 1;
  private clientAt = TEST_EPOCH;

  /** Makes a group with names and gives places in it by holder, such as `d:<tag>`. */
  addGroup(id: string, names: Record<string, string>, places: Record<string, string>): Group {
    const group: Group = {
      id,
      ops: [],
      epoch: 1,
      link: 'L'.repeat(22),
      places: new Map(Object.entries(places)),
      left: new Map(),
    };
    this.groups.set(id, group);
    const state = { name: 'Book club', t: 'trip', cur: 'USD', simp: 0 };
    this.write(id, {
      ...this.stamp(),
      kind: 'group.create',
      entityKind: 'group',
      entityId: id,
      state,
    });
    for (const [seat, name] of Object.entries(names)) this.addName(id, seat, name);
    return group;
  }

  /** Adds a name, as another phone would. */
  addName(g: string, seat: string, name: string): OpRecord {
    const state = { name, st: 'active' };
    return this.write(g, {
      ...this.stamp(),
      kind: 'seat.add',
      entityKind: 'seat',
      entityId: seat,
      state,
    });
  }

  /** Writes a bill, new or changed, as another phone would. */
  putBill(g: string, id: string, state: unknown): OpRecord {
    const bill = clone(state) as Record<string, unknown>;
    return this.write(g, {
      ...this.stamp(),
      kind: 'expense.put',
      entityKind: 'expense',
      entityId: id,
      state: bill,
    });
  }

  /** Deletes a bill or a comment. */
  remove(g: string, id: string): OpRecord {
    const kind = this.head(g, id)?.entity_kind ?? 'expense';
    return this.write(g, {
      ...this.stamp(),
      kind: kind === 'comment' ? 'comment.delete' : 'expense.delete',
      entityKind: kind,
      entityId: id,
      state: { ...TOMBSTONE },
    });
  }

  /** Renames a person; the name is in the state and in the patch. */
  rename(g: string, seat: string, name: string): OpRecord {
    const state = { ...this.head(g, seat)?.state, name };
    const patch = { name };
    return this.write(g, {
      ...this.stamp(),
      kind: 'seat.set',
      entityKind: 'seat',
      entityId: seat,
      state,
      patch,
    });
  }

  /** Rewrites a text in every op of a thing that is not a delete, and says so in an event. */
  redact(g: string, id: string, set: NonNullable<RedactState['set']>): OpRecord {
    const group = this.need(g);
    const listed = group.ops.filter((op) => op.entity_id === id && !isTombstone(op.state));
    const r = {
      e: id,
      ek: listed[0]?.entity_kind as RedactState['ek'],
      seqs: listed.map(({ seq }) => seq),
      set: { ...set },
    };
    group.ops = group.ops.map((op) => redactOp(op, r));
    return this.write(g, {
      ...this.stamp(),
      kind: 'redact',
      entityKind: 'event',
      entityId: g,
      state: r,
    });
  }

  /** Ends the place of an account or a device in a group. */
  leave(g: string, holder: string, why: GoneReason): void {
    const group = this.need(g);
    group.places.delete(holder);
    group.left.set(holder, why);
  }

  /** Gives a place in a group, after a join or a claim. */
  enter(g: string, holder: string, seat: string): void {
    const group = this.need(g);
    group.places.set(holder, seat);
    group.left.delete(holder);
  }

  /** The current op of a thing. */
  head(g: string, id: string): OpRecord | undefined {
    return this.need(g).ops.findLast((op) => op.entity_id === id && op.entity_kind !== 'event');
  }

  /** The fold of a group's whole log. */
  fold(g: string): GroupFold {
    return foldOps(g, this.need(g).ops);
  }

  /** The logs as they are now, for a restore. */
  copy(): Copy {
    return new Map([...this.groups].map(([id, { ops }]) => [id, clone(ops)]));
  }

  /**
   * Puts a copy back, as a restore does: what came later is gone, groups made later with it, and every
   * group that went back gets an epoch it never had.
   */
  restore(copy: Copy): void {
    for (const [id, group] of this.groups) {
      const ops = copy.get(id);
      if (ops === undefined) this.groups.delete(id);
      else if (ops.length < group.ops.length) {
        group.ops = clone(ops);
        group.epoch += 1;
      }
    }
  }

  /** Answers a request, as the session in its cookie. */
  handle(
    session: Session | null,
    r: { method: string; path: string; body?: unknown },
    now = TEST_EPOCH,
  ): Reply {
    if (session === null) return problem(401, 'signed_out');
    if (r.path === '/api/sync') return this.sync(session, r.body, now);
    const [, g = '', kind, name, value] =
      /^\/api\/groups\/([^/]+)\/(bootstrap|history)(?:\?(after|before)=([^&]+))?$/.exec(r.path) ??
      [];
    const row = this.memberships(session).find((member) => member.g === g);
    if (row === undefined) return problem(404, 'not_found');
    if (kind === 'history' && name === 'before')
      return { kind: 'ok', body: this.history(g, Number(value)) };
    if (kind === 'bootstrap' && name !== 'before') {
      const load = `${session.tag}/${g}/${Math.floor(now / DAY)}`;
      const loads = (this.loads.get(load) ?? 0) + (value === undefined ? 1 : 0);
      if (loads > this.limits.loads) return problem(429, 'daily_cap', { retryAfter: restOf(now) });
      this.loads.set(load, loads);
      this.odd.whileLoading();
      return { kind: 'ok', body: this.bootstrap(row, value) };
    }
    return problem(400, 'invalid');
  }

  /** The groups of a session, by id. An account's own seat goes before the one of its phone. */
  memberships({ tag, account }: Session): MembershipRow[] {
    return [...this.groups.values()]
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .flatMap((group): MembershipRow[] => {
        const own = account === null ? undefined : group.places.get(`a:${account}`);
        const seat = own ?? group.places.get(`d:${tag}`);
        if (seat === undefined) return [];
        const settings = this.head(group.id, group.id) as OpRecord;
        const deleted = settings.state['del'] === 1;
        return [
          {
            g: group.id,
            seat,
            via: own === undefined ? 'guest' : 'account',
            kind: 'group',
            name: settings.state['name'] as string,
            head_seq: group.ops.length,
            rev: settings.rev,
            epoch: group.epoch,
            balances: balancesOf(this.fold(group.id)),
            link_secret: group.link,
            link_epoch: 1,
            deleted_at: deleted ? settings.created_at : null,
            purge_after: null,
          },
        ];
      });
  }

  /** Takes ops in and gives out what is new. */
  private sync(session: Session, body: unknown, now: number): Reply {
    const parsed = parseWith(SyncRequestSchema, body);
    if (!parsed.ok) return problem(400, 'invalid', { details: { issues: parsed.issues } });
    const req: SyncRequest = parsed.value;
    const weight = req.ops.reduce((sum, op) => sum + syncWeight('s' in op ? op.s : null), 0);
    const allowed = this.limits.weight;
    if (weight > allowed) return problem(413, 'too_heavy', { details: { weight, allowed } });
    const names = req.ops.reduce((sum, op) => sum + syncNames(op), 0);
    const most = this.limits.seats;
    if (names > most) return problem(413, 'too_heavy', { details: { names, most } });

    if (this.broken.writes && req.ops.length > 0)
      return problem(503, 'quota_exhausted', { retryAfter: restOf(now) });

    const isOfSession =
      req.tag === session.tag && (!this.checksAccount || req.account === session.account);
    const isBusy = !isOfSession || (req.ops.length > 0 && this.odd.isBusy());
    const capFrom = req.ops.length > 0 && !isBusy ? this.odd.capFrom() : null;
    const results = req.ops.map((op, at): OpResult => {
      const limit = { status: 429, code: 'daily_cap', retry_after: 30 } as const;
      const answer: Answer = isBusy
        ? { status: 409, code: 'busy' }
        : capFrom !== null && at >= capFrom
          ? limit
          : this.decide(session, op);
      if (answer.status === 200 && answer.replay === undefined) {
        const seat = this.memberships(session).find(({ g }) => g === op.g)?.seat;
        this.landed.set(op.id, { ...session, seat });
      }
      return { id: op.id, ...clone(answer) } as OpResult;
    });

    const page: OpRecord[] = [];
    let more = false;
    const groups = this.memberships(session).map((row) => {
      const { g, head_seq } = row;
      // A group whose create is in this request is pulled from its first op, also when it was there.
      const isNew = req.ops.some(
        (op, at) => op.k === 'group.create' && op.g === g && results[at]?.status === 200,
      );
      const cursor = req.cursors[g] ?? (isNew ? 0 : undefined);
      if (cursor === undefined || cursor > head_seq || head_seq - cursor > this.limits.farBehind)
        return { ...row, boot: 1 as const };
      const next = this.need(g).ops.slice(cursor);
      const room = this.limits.rows - page.length;
      page.push(...next.slice(0, room));
      more ||= next.length > room;
      return row;
    });
    if (this.broken.group !== null && this.broken.group in req.cursors)
      return problem(500, 'internal');
    const mine = new Set(groups.map(({ g }) => g));
    const reply: SyncReply = {
      now: TEST_EPOCH,
      me: { account: session.account, tag: session.tag },
      groups,
      gone: Object.keys(req.cursors)
        .filter((g) => !mine.has(g) && !this.odd.isSilent())
        .map((g) => ({ g, why: this.whyGone(g, session) })),
      results,
      ops: page,
      more,
      account: this.accountPart(session, req),
      config: this.config,
    };
    return { kind: 'ok', body: clone(reply) };
  }

  /** Why a group is not among those of a session. */
  private whyGone(g: string, { tag, account }: Session): GoneReason {
    const left = this.groups.get(g)?.left;
    return left?.get(`a:${account}`) ?? left?.get(`d:${tag}`) ?? 'unknown';
  }

  /** What a session's phone keeps of its account; nothing when it is up to date. */
  private accountPart({ account }: Session, req: SyncRequest): SyncReply['account'] {
    if (account === null) return null;
    const last = this.events.get(account) ?? 1;
    if (req.account_seq === last && req.account_rev === this.accountRev) return null;
    const set: AccountSet = {
      profile: {
        id: account,
        name: `Person ${account.slice(-1)}`,
        email: null,
        role: 'member',
        currency: 'USD',
        locale: 'en',
        time_zone: null,
      },
      contacts: [],
      contact_seats: [],
      blocks: [],
      invites: [],
    };
    const from = req.account_seq ?? 0;
    const count = Math.min(Math.max(last - from, 0), this.limits.events);
    const events = Array.from({ length: count }, (_, at) => ({
      seq: from + 1 + at,
      kind: 'device.signin' as const,
      payload: { l: account },
      at: TEST_EPOCH,
    }));
    const more = from + count < last;
    return {
      seq: more ? from + count : last,
      rev: this.accountRev,
      events,
      more,
      set: req.account_rev === this.accountRev ? null : set,
    };
  }

  /** One page of a group as it is now. */
  private bootstrap(row: MembershipRow, after: string | undefined): BootstrapReply {
    const { g, head_seq, epoch, balances } = row;
    const { ops } = this.need(g);
    const heads = new Map<string, OpRecord>();
    for (const op of ops)
      if (!['group', 'seat', 'event'].includes(op.entity_kind)) heads.set(op.entity_id, op);
    const rest = [...heads.values()]
      .filter((op) => after === undefined || op.entity_id > after)
      .sort((a, b) => (a.entity_id < b.entity_id ? -1 : 1));
    const page = rest.slice(0, this.limits.boot);
    const seats = [...this.fold(g).seats].map(([id, head]): SeatView => {
      const { name, hh, acct, st, into } = head.state as SeatState;
      const optional = { hh: hh ?? null, acct: acct ?? null, into: into ?? null };
      return { id, name, st, ...optional, rev: head.rev, last_seq: head.lastSeq };
    });
    const first = {
      group: this.head(g, g) as OpRecord,
      seats,
      files: [],
      recent: ops.slice(-this.limits.recent).reverse(),
      balances,
    };
    return clone({
      g,
      head_seq,
      epoch,
      ops: page,
      after: page.length < rest.length ? (page.at(-1)?.entity_id ?? null) : null,
      first: after === undefined ? first : null,
    });
  }

  /** The ops before a seq, newest first. */
  private history(g: string, before: number): HistoryReply {
    const older = this.need(g).ops.slice(0, before - 1);
    const ops = older.slice(-this.limits.history).reverse();
    return clone({ ops, more: older.length > ops.length });
  }

  /** Decides one op of a phone and writes it if it may land. */
  private decide(session: Session, op: PhoneOp): Answer {
    if (op.k === 'group.create') return this.create(session, op);
    const holder = this.memberships(session).find(({ g }) => g === op.g);
    if (holder === undefined) return { status: 404, code: 'not_found' };
    if (op.k === 'malformed') return refused('invalid');
    if (op.k === 'expense.put' || op.k === 'seat.add' || op.k === 'comment.add')
      if (!('b' in op) || op.b === 0) return this.add(op);
    if (!('b' in op)) return refused('kind_not_supported');
    return this.change(op, holder.epoch);
  }

  /** Starts a group for an account. */
  private create({ account }: Session, op: Extract<PhoneOp, { k: 'group.create' }>): Answer {
    if (account === null) return { status: 403, code: 'forbidden' };
    const there = this.groups.get(op.g);
    if (there !== undefined)
      return there.ops[0]?.op_id === op.id
        ? { status: 200, seq: 1, rev: 1, replay: 1 }
        : refused('id_taken');
    const { seat, link } = op.create;
    const places = new Map([[`a:${account}`, seat.id]]);
    this.groups.set(op.g, { id: op.g, ops: [], epoch: 1, link, places, left: new Map() });
    const state = clone(op.s) as Record<string, unknown>;
    this.write(op.g, { id: op.id, kind: op.k, entityKind: 'group', entityId: op.g, state });
    const free = { name: seat.name, st: 'active' };
    const own = { entityKind: 'seat' as const, entityId: seat.id };
    this.write(op.g, { ...own, id: deriveId(op.id, 'seat.add'), kind: 'seat.add', state: free });
    const claimed = { ...free, acct: account };
    this.write(op.g, {
      ...own,
      id: deriveId(op.id, 'seat.claim'),
      kind: 'seat.claim',
      state: claimed,
    });
    return { status: 200, seq: 1, rev: 1 };
  }

  /** Adds a new thing, or says that it landed before. */
  private add(op: Extract<PhoneOp, { k: 'expense.put' | 'seat.add' | 'comment.add' }>): Answer {
    const { ops } = this.need(op.g);
    const first = ops.find(({ entity_id }) => entity_id === op.e);
    if (first !== undefined)
      return first.op_id === op.id
        ? { status: 200, seq: first.seq, rev: 1, replay: 1 }
        : refused('id_taken');
    if (this.isDeleted(op.g)) return refused('group_deleted');
    const entityKind = KIND_ENTITY[op.k] as EntityKind;
    const checked = validateOpState({
      kind: op.k,
      entity_kind: entityKind,
      entity_id: op.e,
      state: op.s as Record<string, unknown>,
    });
    if (!checked.ok) return { ...refused('invalid'), issues: [...checked.issues] };
    const state = checked.value as Record<string, unknown>;
    if (op.k === 'expense.put') {
      const named = Object.keys(state['owed'] as object);
      const stranger = named.find((seat) => this.head(op.g, seat) === undefined);
      if (stranger !== undefined) return { ...refused('seat_unknown'), seat: stranger };
    }
    if (op.k === 'comment.add' && this.head(op.g, state['on'] as string) === undefined)
      return refused('target_missing');
    const { seq } = this.write(op.g, { id: op.id, kind: op.k, entityKind, entityId: op.e, state });
    return { status: 200, seq, rev: 1 };
  }

  /** Changes a thing that is there, if the phone saw what it is now. */
  private change(op: Extract<PhoneOp, { b: number }>, epoch: number): Answer {
    const entityId = 'e' in op ? op.e : op.g;
    const head = this.head(op.g, entityId);
    if (head === undefined) return refused('target_missing');
    if (head.op_id === op.id) return { status: 200, seq: head.seq, rev: head.rev, replay: 1 };
    if (op.ep !== epoch) return { status: 409, code: 'conflict', head, since: [] };
    if (head.rev !== op.b) {
      const since = this.need(op.g).ops.filter(
        ({ entity_id, entity_kind, rev }) =>
          entity_id === entityId && entity_kind !== 'event' && rev > op.b,
      );
      const { since: most } = this.limits;
      const more = since.length > most ? { more: 1 as const } : {};
      return { status: 409, code: 'conflict', head, since: since.slice(0, most), ...more };
    }
    if (this.isDeleted(op.g) && op.k !== 'group.restore') return refused('group_deleted');
    const settings = Object.fromEntries(
      Object.entries(head.state).filter(([key]) => key !== 'del'),
    );
    const states: Record<string, Record<string, unknown>> = {
      'expense.put': 's' in op ? (op.s as Record<string, unknown>) : {},
      'expense.delete': { ...TOMBSTONE },
      'comment.delete': { ...TOMBSTONE },
      'group.set': { ...head.state, ...('p' in op ? op.p : {}) },
      'seat.set': { ...head.state, ...('p' in op ? op.p : {}) },
      'group.delete': { ...head.state, del: 1 },
      'group.restore': settings,
    };
    const state = states[op.k];
    if (state === undefined) return refused('kind_not_supported');
    const { seq, rev } = this.write(op.g, {
      id: op.id,
      kind: op.k,
      entityKind: head.entity_kind,
      entityId,
      state: clone(state),
      patch: 'p' in op ? clone(op.p) : null,
    });
    return { status: 200, seq, rev };
  }

  /** Says whether a group is deleted. */
  private isDeleted(g: string): boolean {
    return this.head(g, g)?.state['del'] === 1;
  }

  /** A group that must be there. */
  need(g: string): Group {
    const group = this.groups.get(g);
    if (group === undefined) throw new Error('no such group');
    return group;
  }

  /** An op id for a change that no phone of the test made. */
  private stamp(): { id: string } {
    this.clientAt += 1;
    return { id: uuid('op', 0x1_0000_0000 + this.clientAt - TEST_EPOCH) };
  }

  /** Appends an op to a group's log. */
  write(g: string, w: Write): OpRecord {
    const { ops } = this.need(g);
    const event = w.entityKind === 'event';
    const before = event ? undefined : this.head(g, w.entityId);
    const money = w.entityKind === 'expense';
    const live = (state: unknown): Effect | null =>
      state === undefined || isTombstone(state) ? null : effectOf(w.entityKind, state);
    const op: OpRecord = {
      group_id: g,
      seq: ops.length + 1,
      op_id: w.id,
      bundle_id: null,
      kind: w.kind,
      entity_kind: w.entityKind,
      entity_id: w.entityId,
      rev: event ? 0 : (before?.rev ?? 0) + 1,
      prev_seq: before?.seq ?? null,
      undoes_seq: w.undoes ?? null,
      actor_seat_id: null,
      actor_kind: 'system',
      device_id: null,
      state: w.state,
      patch: w.patch ?? null,
      delta: money ? deltaOf(live(before?.state), live(w.state)) : null,
      client_at: null,
      created_at: TEST_EPOCH + ops.length,
      schema_v: 1,
      redacted_at: null,
    };
    ops.push(op);
    return op;
  }
}

/** A refusal with 422. */
function refused(reason: Extract<OpResult, { status: 422 }>['reason']): Answer & { status: 422 } {
  return { status: 422, code: 'rejected', reason };
}
