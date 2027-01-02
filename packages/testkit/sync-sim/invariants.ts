import type { Join, SessionReply, SyncReply, SyncRequest } from '@pitchkin/engine';
import { reviewList } from '../../../apps/web/src/lib/sync/outbox';
import type { Identity, OutboxItem } from '../../../apps/web/src/lib/sync/types';
import { viewGroup } from '../../../apps/web/src/lib/sync/view';
import { sha256 } from '../../../apps/worker/src/auth/keys';
import type { GroupRow, Snapshot } from './ledger';
import {
  Book,
  flat,
  isGone,
  must,
  withWhatNeeds,
  type Json,
  type LogOp,
  type RoundSeen,
  type Since,
  type Typed,
  type World,
} from './model';
import type { SimPhone } from './phone';

/** The most queries of one request. */
const MOST_QUERIES = 45;
/** The most requests of one round where nothing stands in its way but what the story put there. */
const MOST_REQUESTS = 15;
/** The gap after a round that went well, and the longest wait after any round. */
const [GAP, LONGEST] = [2_000, 87_000_000];
/** After so many rounds with a fault that stays, everything it does not touch has to be up to date. */
const USED_TO_IT = 4;

/** What a request that lost a race twice leaves in the log. Nothing else may go wrong. */
const EXPECTED_ERRORS: ReadonlySet<string> = new Set([
  'stale_guard',
  'stale_unique',
  'stale_account',
]);

/** The state after a patch: a null takes a key away. */
const patched = (before: Json, patch: Json): Json =>
  Object.fromEntries(Object.entries({ ...before, ...patch }).filter(([, value]) => value !== null));

/** The words of groups in a text. */
const wordsIn = (text: string): Set<string> => new Set(text.match(/zq\d+qz/g) ?? []);

/** The groups that a session opens, by the rows alone, each with the name it is there. */
function placesOf(
  { groups, seats, grants }: Snapshot,
  device: { id: string; account_id: string | null },
): Map<string, string> {
  const places = new Map<string, string>();
  for (const { id: g, purging_at, link_epoch } of groups) {
    if (purging_at !== null) continue;
    const own = seats.filter(({ group_id, status }) => group_id === g && status === 'active');
    const claimed = own.find(
      ({ account_id }) => account_id !== null && account_id === device.account_id,
    );
    const grant = grants.find(
      (each) =>
        each.group_id === g &&
        each.device_id === device.id &&
        each.revoked_at === null &&
        each.link_epoch === link_epoch,
    );
    const guest = own.find((seat) => seat.id === grant?.seat_id && seat.account_id === null);
    const seat = claimed ?? guest;
    if (seat !== undefined) places.set(g, seat.id);
  }
  return places;
}

const hex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

/** Who a phone's cookie lets in by the rows alone: the account and the groups; null for nobody. */
export async function sessionOf(
  w: World,
  phone: SimPhone,
  ledger: Snapshot = w.ledger,
): Promise<{ account: string | null; places: Map<string, string> } | null> {
  const [id = '', secret = ''] = (phone.jar.cookie ?? '').split('.');
  const device = ledger.devices.find((row) => row.id === id);
  if (device === undefined || device.revoked_at !== null) return null;
  if (device.expires_at <= w.clock.now() || device.secret !== hex(await sha256(secret)))
    return null;
  return { account: device.account_id, places: placesOf(ledger, device) };
}

/** The devices that sent an op since the last look. */
function carriersOf(w: World, op: string): Snapshot['devices'] {
  const senders = w.net.exchanges.filter(({ request }) => request.body?.includes(op) === true);
  const ids = senders.map(({ request }) => request.cookie?.split('.')[0]);
  return w.ledger.devices.filter(({ id }) => ids.includes(id));
}

/** The names on a bill: who paid, who owes, and between whom it is split. */
function namesOn(state: Json): string[] {
  const { in: input } = state['split'] as { in: Json };
  const between = Array.isArray(input['seats']) ? (input['seats'] as string[]) : Object.keys(input);
  const paid = (state['pay'] as { s: string }[]).map(({ s }) => s);
  return [...paid, ...Object.keys(state['owed'] as Json), ...between];
}

/** Checks that a bill names only people who are in the group, and a comment a bill that is there. */
function checkNames(book: Book, { entity_kind, state }: LogOp, story: unknown): void {
  if (isGone(state)) return;
  if (entity_kind === 'expense')
    for (const name of namesOn(state)) {
      const status = book.last(name)?.state['st'];
      must(status === 'active', 'a bill names only who is there', () => [story, status ?? null]);
    }
  if (entity_kind !== 'comment') return;
  const bill = book.last(String(state['on']));
  must(
    bill !== undefined && !isGone(bill.state),
    'a comment is on a bill that is there',
    () => story,
  );
}

/** Checks the first op of a group that somebody started: it is what they typed, and so is their name. */
function checkStarted(w: World, book: Book, { op, login }: Typed): void {
  if (op.k !== 'group.create') return;
  must(login !== null, 'a guest starts no group', () => op.k);
  const { id, name } = op.create.seat;
  const chain = book.things.get(id) ?? [];
  must(flat(book.ops[0]?.state) === flat(op.s), 'what lands is what was typed, whole', () => op.k);
  const account = w.accounts.get(login ?? '');
  const isOwn =
    chain[0]?.state['name'] === name && chain.some(({ state }) => state['acct'] === account);
  must(isOwn, 'who starts a group is in it by their own name', () => [name, chain.length]);
}

/** Checks one op of a log against the person who typed it: it is theirs, and it is what they typed. */
function checkLanded(w: World, book: Book, op: LogOp, typed: Typed): void {
  const { op: sent, login, seat } = typed;
  must(!w.neverSent.has(op.op_id), 'what was taken back unsent stays away', () => op.kind);
  must(sent.g === op.group_id && sent.k === op.kind, 'an op lands as itself', () => op.kind);
  const entity = 'e' in sent ? sent.e : sent.g;
  must(entity === op.entity_id, 'an op lands on its own thing', () => op.kind);
  const story = { kind: op.kind, how: typed.how, phone: typed.phone };
  // Whoever claimed the name is there as an account, and everybody else as a guest.
  const carriers = carriersOf(w, op.op_id);
  const isBy = (id: unknown): boolean => carriers.some(({ account_id }) => account_id === id);
  const claimer = book.last(op.actor_seat_id ?? '')?.state['acct'] ?? null;
  must(claimer === null || isBy(claimer), 'nobody acts by the name of an account', () => story);
  const kind = claimer === null ? 'guest' : 'account';
  must(op.actor_kind === kind, 'an op says what its sender was', () => [story, op.actor_kind]);
  if (login !== null) {
    const account = w.accounts.get(login);
    must(isBy(account), 'sent by whoever typed it', () => story);
    // In a group where they claimed a name they are that one, and else the name on the screen, or the one
    // that the phone joined as since.
    const isJoined = w.ledger.grants.some(
      ({ group_id, device_id, seat_id }) =>
        group_id === op.group_id &&
        seat_id === op.actor_seat_id &&
        carriers.some(({ id }) => id === device_id),
    );
    // It may have joined once more in the same step. The log tells by which name it was there until then.
    const joined = book.ops.findLast(
      ({ kind: k, device_id }) => k === 'device.join' && device_id === op.device_id,
    );
    const wasJoined = joined?.actor_seat_id === op.actor_seat_id;
    const isTheirs = claimer !== null || op.actor_seat_id === seat || isJoined || wasJoined;
    must(isTheirs, 'in the name of who typed it', () => story);
  } else {
    // A phone hears only with its next round that a restore gave it the name before its last join back.
    // What waits in the queue is held back until then. A change of the link has gone out by then, for it
    // depends on nothing that the restore took away; the server writes it under the name it knows.
    const isRenamed =
      typed.how === 'now' &&
      sent.k.startsWith('link.') &&
      w.renamed.get(typed.phone)?.get(sent.g) === seat;
    must(op.actor_seat_id === seat || isRenamed, 'as the name that typed it', () => story);
  }
  must(op.device_id !== null, 'an op has a phone', () => story);

  const isWayOut =
    sent.k === 'group.restore' ||
    sent.k === 'link.reset' ||
    (sent.k === 'link.set' && sent.link.to === null);
  must(book.settings['del'] !== 1 || isWayOut, 'a deleted group takes no change', () => story);
  checkNames(book, op, story);

  const chain = book.things.get(op.entity_id) ?? [];
  const before = op.entity_kind === 'event' ? undefined : chain.at(-1);
  const revs = { ...story, rev: op.rev, base: 'b' in sent ? sent.b : null };
  if (sent.k === 'expense.put' || sent.k === 'comment.add' || sent.k === 'seat.add') {
    must(flat(op.state) === flat(sent.s), 'what lands is what was typed, whole', () => story);
  }
  if ('b' in sent && sent.k !== 'group.set' && sent.k !== 'seat.set') {
    must(op.rev === sent.b + 1, 'a change lands on what the person saw', () => revs);
    const isSame = typed.saw === null || flat(before?.state) === typed.saw;
    must(isSame, 'a change lands on the very state the person saw', () => revs);
  }
  if ('b' in sent && sent.b > 0) {
    // Revisions of a copy that an older ledger replaced mean nothing, also when they happen to fit.
    const epoch = w.ledger.groups.find(({ id }) => id === sent.g)?.epoch;
    must(sent.ep === epoch, 'a change lands in the epoch it was made in', () => [sent.k, sent.ep]);
  }
  if ((sent.k === 'group.set' || sent.k === 'seat.set') && before !== undefined) {
    must(op.rev > sent.b, 'a patch lands after what the person saw', () => revs);
    must(
      flat(op.state) === flat(patched(before.state, sent.p)),
      'a patch is no blend',
      () => story,
    );
    const since = chain.filter(({ rev }) => rev > sent.b);
    const keys = Object.keys(sent.p);
    const isOverwritten = since.some(
      ({ patch }) => patch === null || keys.some((key) => Object.hasOwn(patch, key)),
    );
    must(!isOverwritten, 'no patch over what the person did not see', () => revs);
  }
  if ((sent.k === 'undo' || sent.k === 'version.restore') && sent.ek === 'expense') {
    const target = sent.k === 'undo' ? before?.prev_seq : sent.u;
    const wanted = target === null ? { del: 1 } : chain.find(({ seq }) => seq === target)?.state;
    must(flat(op.state) === flat(wanted), 'what comes back is an old version, whole', () => story);
  }
}

/** Adds the new ops to the books, checking each. */
function readOps(w: World, isOldLedger: boolean): void {
  const started: [Book, Typed][] = [];
  for (const row of w.ledger.ops) {
    const op: LogOp = {
      ...row,
      state: JSON.parse(row.state) as Json,
      patch: row.patch === null ? null : (JSON.parse(row.patch) as Json),
    };
    const g = row.group_id;
    let book = w.books.get(g);
    if (book === undefined) w.books.set(g, (book = new Book(g)));
    const typed = w.typed.get(row.op_id);
    // The op that starts a group brings its first name, by which the account behind it is known. What an
    // older ledger holds was checked when it came there.
    if (typed !== undefined && op.kind === 'group.create') started.push([book, typed]);
    else if (typed !== undefined && !(isOldLedger && w.landed.has(row.op_id)))
      checkLanded(w, book, op, typed);
    const isNew = book.last(op.entity_id) === undefined;
    if (isNew && !isOldLedger && w.everMade.has(op.entity_id)) w.cameBack.add(op.entity_id);
    w.everMade.add(op.entity_id);
    book.add(op);
    if (typed === undefined) continue;
    const place = w.landed.get(row.op_id);
    must(
      place === undefined || (place.g === g && (place.seq === row.seq || w.undone.has(row.op_id))),
      'every op lands once',
      () => op.kind,
    );
    w.landed.set(row.op_id, { g, seq: row.seq });
    w.undone.delete(row.op_id);
  }
  for (const [book, typed] of started) checkStarted(w, book, typed);
}

/** Checks that a join adds one name at most, however often it was sent: its text is in no other change. */
function checkJoins(w: World): void {
  for (const { request } of w.net.exchanges) {
    if (request.path !== '/api/join') continue;
    const { group, newSeat } = JSON.parse(request.body ?? '') as Join;
    if (newSeat === undefined) continue;
    const added = (w.books.get(group)?.ops ?? []).filter(
      ({ kind, state }) => kind === 'seat.add' && state['name'] === newSeat.name,
    );
    must(added.length <= 1, 'one join adds at most one name', () => added.map(({ seq }) => seq));
  }
}

/** Checks that the rows of every group are what its log adds up to. */
function checkRows(w: World): void {
  const { groups, seats, entities, counts } = w.ledger;
  for (const [g, head] of w.erased) {
    const row = groups.find(({ id }) => id === g);
    const isUntouched = row === undefined || (row.head_seq === head && row.deleted_at !== null);
    must(isUntouched, 'nothing lands in a group that is being erased', () => [head, row?.head_seq]);
  }
  for (const group of groups) {
    if (group.purging_at !== null) continue;
    const { id: g, head_seq } = group;
    const book = w.books.get(g);
    const count = counts.find(({ group_id }) => group_id === g);
    must(book !== undefined, 'a group has a log', () => head_seq);
    if (book === undefined) continue;
    const numbers = [book.ops.length, head_seq, count?.n, count?.last];
    must(new Set(numbers).size === 1, 'the head is the last op', () => numbers);
    must(
      flat(JSON.parse(group.balances)) === flat(book.balances()),
      'the balances are what the log adds up to',
      () => [group.balances, book.balances()],
    );
    const { settings } = book;
    must(settings['name'] === group.name, 'the name is that of the log', () => head_seq);
    must((settings['del'] === 1) === (group.deleted_at !== null), 'deleted is deleted', () => g);

    const rows = [
      ...entities.filter(({ group_id }) => group_id === g),
      ...seats.filter(({ group_id }) => group_id === g).map((row) => ({ ...row, kind: 'seat' })),
      { ...group, kind: 'group' },
    ];
    must(rows.length === book.things.size, 'every thing of the log has its row', () => [
      rows.length,
      book.things.size,
    ]);
    for (const { id, kind, rev, last_seq } of rows) {
      const last = book.last(id);
      must(
        last?.entity_kind === kind && last.rev === rev && last.seq === last_seq,
        'a row is where its last op left it',
        () => [kind, rev, last_seq, last?.entity_kind, last?.rev, last?.seq],
      );
    }
    for (const seat of seats.filter(({ group_id }) => group_id === g)) {
      const state = book.last(seat.id)?.state ?? {};
      const now = [seat.name, seat.household, seat.account_id, seat.status, seat.merged_into];
      const then = [state['name'], state['hh'], state['acct'], state['st'], state['into']];
      must(
        flat(now) === flat(then.map((v) => v ?? null)),
        'a name is what its last op says',
        () => [now, then],
      );
    }
  }
}

/** Checks that nothing left the ledger but what belongs to a group that was due to be erased. */
function checkNothingLost(w: World, before: Snapshot, since: Since): void {
  const { groups, seats, entities, grants } = w.ledger;
  // A group whose time the story let run out may still wait for its turn, for the jobs do one step a run.
  // Restored, it is safe, and deleted anew it has all of its time again.
  const isOver = ({ id, deleted_at, purge_after }: GroupRow): boolean =>
    deleted_at !== null &&
    w.overdue.get(id) === deleted_at &&
    purge_after !== null &&
    purge_after <= w.clock.now();
  const isErased = (g: string): boolean =>
    since.due.has(g) || before.groups.some((group) => group.id === g && isOver(group));
  const left = {
    group: new Set(groups.map(({ id }) => id)),
    name: new Set(seats.map(({ group_id, id }) => `${group_id}/${id}`)),
    thing: new Set(entities.map(({ group_id, id }) => `${group_id}/${id}`)),
    place: new Set(grants.map(({ group_id, device_id }) => `${group_id}/${device_id}`)),
  };
  const had: [keyof typeof left, string, string][] = [
    ...before.groups.map(({ id }) => ['group', id, id] as [keyof typeof left, string, string]),
    ...before.seats.map(
      ({ group_id: g, id }) => ['name', g, `${g}/${id}`] as [keyof typeof left, string, string],
    ),
    ...before.entities.map(
      ({ group_id: g, id }) => ['thing', g, `${g}/${id}`] as [keyof typeof left, string, string],
    ),
    ...before.grants.map(
      ({ group_id: g, device_id }) =>
        ['place', g, `${g}/${device_id}`] as [keyof typeof left, string, string],
    ),
  ];
  for (const [what, g, key] of had)
    must(
      left[what].has(key) || isErased(g),
      'nothing is lost to the end of another group',
      () => what,
    );
  for (const seat of before.seats) {
    const now = seats.find(({ group_id, id }) => group_id === seat.group_id && id === seat.id);
    if (now === undefined || since.seats.has(`${seat.group_id}/${seat.id}`)) continue;
    must(
      now.account_id === seat.account_id &&
        now.status === seat.status &&
        now.merged_into === seat.merged_into,
      'who a name belongs to changes by a claim and its like alone',
      () => [seat.status, now.status],
    );
  }
}

/**
 * Checks who a phone is after it was let in: a join gives the name that was asked for, or the one that the
 * account has there, and never one that belongs to somebody else; and a guest whom the server still knew
 * stays the same device when they sign in, or their groups and bills would not be theirs anymore.
 */
async function checkLetIn(w: World, before: Snapshot, since: Since): Promise<void> {
  for (const { request, answer } of w.net.exchanges) {
    if (answer?.status !== 200) continue;
    const { path, body = '' } = request;
    const [id = '', secret = ''] = (request.cookie ?? '').split('.');
    if (path === '/api/join') {
      const { group: g, seat: asked } = JSON.parse(body) as { group: string; seat?: string };
      const { seat } = JSON.parse(answer.text) as { seat: string };
      const account = w.ledger.devices.find((row) => row.id === id)?.account_id ?? null;
      // Within one step it may have been claimed before or after.
      const rows = [...before.seats, ...w.ledger.seats].filter(
        (row) => row.group_id === g && row.id === seat && row.status === 'active',
      );
      const isFree = rows.some(({ account_id }) => account_id === null);
      const isOwn = account !== null && rows.some(({ account_id }) => account_id === account);
      must(isFree || isOwn, 'nobody joins as a name that somebody claimed', () => rows.length);
      const isAsked = asked === undefined || asked === seat;
      must(isAsked || isOwn, 'a join gives the name that was asked for', () => rows.length);
    }
    if (since.isShared || (path !== '/api/auth/signin' && path !== '/api/auth/signup')) continue;
    const known = before.devices.find((row) => row.id === id);
    const isGuest = known?.account_id === null && known.revoked_at === null;
    if (!isGuest || known.expires_at <= w.clock.now()) continue;
    // An older ledger may know the device by another secret, which lets nobody in.
    if (known.secret !== hex(await sha256(secret))) continue;
    const isSame = answer.cookie?.split('.')[0] === id;
    must(isSame, 'a guest who signs in stays the same device', () => path);
  }
}

/** Checks that every change of money that came too late reached whoever made it. */
async function checkConflicts(w: World, since: Since): Promise<void> {
  for (const { phone: name, request, answer, heard } of w.net.exchanges) {
    if (request.path !== '/api/sync' || heard !== 'answer' || answer?.status !== 200) continue;
    const { results } = JSON.parse(answer.text) as SyncReply;
    for (const result of results) {
      if (result.status !== 409 || result.code !== 'conflict') continue;
      const typed = w.typed.get(result.id);
      if (typed === undefined || result.since.some(({ op_id }) => op_id === result.id)) continue;
      const phone = w.phones.find((each) => each.name === name) as SimPhone;
      const told = since.answers.filter(({ op }) => op.id === result.id);
      // Nobody is told anything when the app was stopped before it could.
      const isTold =
        told.length === 0 ||
        told.some(({ answer: said }) => 'result' in said && said.result.status === 409);
      const { mine } = await reviewList(phone.memory);
      const isListed = mine.some(({ id, reason }) => id === result.id && reason === 'conflict');
      const isReached = typed.how === 'now' ? isTold : isListed;
      must(isReached, 'who comes too late is told so', () => [name, typed.op.k, told.length]);
    }
  }
}

/** What a phone keeps of an account beside its groups. */
type Private = { events: Record<string, { seq: number; kind: string; payload: unknown }> };

/** Checks that nothing of another account is on a phone: no settings, no event, and no group of theirs. */
async function checkPrivate(w: World, phone: SimPhone, isShared: boolean): Promise<void> {
  const { identity, set } = await phone.memory.meta();
  const account = identity?.account ?? null;
  const rule = 'nothing of somebody else is on a phone';
  must(set === null || set.profile.id === account, rule, () => [phone.name, 'settings']);
  const { events } = JSON.parse(phone.memory.dump()) as Private;
  const kept = Object.values(events);
  if (kept.length > 0) await w.noteEvents();
  for (const { seq, kind, payload } of kept)
    must(w.events.has(flat([account, seq, kind, payload])), rule, () => [phone.name, kind]);
  const session = await sessionOf(w, phone);
  if (isShared || session === null) return;
  for (const { id } of await phone.memory.groups())
    must(session.places.has(id), rule, () => [phone.name, 'a group']);
}

/** Checks what every request cost and what its answer showed. */
function checkExchanges(
  w: World,
  before: Snapshot,
  open: ReadonlyMap<string, ReadonlySet<string>>,
): void {
  const erased = before.groups.filter(({ purging_at }) => purging_at !== null);
  const shut = new Set(erased.map(({ id }) => w.words.get(id)));
  for (const { phone, request, answer } of w.net.exchanges) {
    if (answer === null) continue;
    w.peak.queries = Math.max(w.peak.queries, answer.queries ?? 0);
    const { path } = request;
    must((answer.queries ?? 0) <= MOST_QUERIES, 'a request asks 45 things at most', () => [
      path.split('/').at(-1),
      answer.queries,
    ]);
    must(answer.status < 500, 'the server never fails', () => [
      path.split('/').at(-1),
      w.server.errors,
    ]);
    const joined =
      path === '/api/join' ? (JSON.parse(request.body ?? '') as { group: string }) : null;
    if (path === '/api/sync' && answer.status === 200) {
      const { ops } = JSON.parse(request.body ?? '') as SyncRequest;
      const { gone, results } = JSON.parse(answer.text) as SyncReply;
      const refused = ops.filter(({ k }, i) => k === 'group.create' && results[i]?.status !== 200);
      const isLost = gone.some(({ g }) => refused.some((op) => op.g === g));
      must(!isLost, 'a group that could not be made is not gone', () => [phone, gone]);
    }
    for (const word of wordsIn(answer.text)) {
      must(!shut.has(word), 'nothing of a group that is being erased is served', () => path);
      const g = [...w.words].find(([, each]) => each === word)?.[0] ?? '';
      must(
        open.get(phone)?.has(g) === true || joined?.group === g,
        'an answer shows no group that the phone is not in',
        () => [phone, path.split('/').at(-1), word],
      );
    }
  }
  for (const { code } of w.server.errors.splice(0))
    must(EXPECTED_ERRORS.has(code), 'nothing goes wrong on the server', () => code);
}

/**
 * Checks what left a queue without landing. It goes when the person took it back or signed the phone out,
 * and when the phone was told that somebody else is here: another account, or for what a guest typed another
 * name in that group. Whoever typed while nobody could say who was here has to find it on the list. And but
 * for what they took back themselves, the phone counts all that went, so that the person can be told.
 */
async function checkLeft(w: World, phone: SimPhone, since: Since): Promise<void> {
  const left = phone.left.splice(0);
  const { discarded } = await phone.memory.meta();
  const counted = discarded - (w.discarded.get(phone.name) ?? 0);
  w.discarded.set(phone.name, discarded);
  // What landed unheard is given up like the rest, for the phone cannot know.
  const lost = left.filter(({ item }) => !w.landed.has(item.id) && !since.gaveUp.has(item.id));
  must(
    lost.length <= counted && counted <= left.length,
    'whoever loses something is told how much',
    () => [phone.name, lost.length, counted, left.length],
  );
  for (const { item, me, seats } of left) {
    if (w.landed.has(item.id)) continue;
    w.letGo.add(item.id);
    if (since.emptied.has(phone.name) || since.gaveUp.has(item.id)) continue;
    const typed = w.typed.get(item.id);
    // An account on another device may be anybody, whatever its name is. A guest who signs in on a phone
    // that lets them in keeps the device, which is a rule of its own.
    const isElsewhere = me?.account != null && phone.device !== typed?.device;
    // A phone that is out of the group says nothing of who will come back.
    const isRenamed = seats.has(item.g) && seats.get(item.g) !== typed?.seat;
    const isOther =
      typed?.login != null ? w.accounts.get(typed.login) !== me?.account : isElsewhere || isRenamed;
    must(
      isOther && typed?.isUnsure !== true && typed?.isNobodys !== true,
      'nobody loses what they typed',
      () => [phone.name, item.op.k, item.reason, item.tries, typed?.isUnsure],
    );
  }
}

/** What a phone holds of a group against what its log says. */
async function checkCopy(w: World, phone: SimPhone, g: string, seat: string): Promise<void> {
  const [local, book] = [await phone.memory.group(g), w.books.get(g)];
  const row = w.ledger.groups.find(({ id }) => id === g);
  must(local !== null, 'a phone has every group it is in', () => phone.name);
  if (local === null || book === undefined || row === undefined) return;
  const rule = 'a phone that is up to date holds what the server holds';
  const say = (what: string) => (): unknown => [phone.name, what, local.cursor, row.head_seq];
  must(local.loading === null, rule, say('loading'));
  must(local.cursor === row.head_seq, rule, say('cursor'));
  must(local.epoch === row.epoch, rule, say('epoch'));
  must(local.member.seat === seat, rule, say('seat'));
  must(flat(local.group) === flat(book.settings), rule, say('settings'));

  const ledger = w.ledger.seats
    .filter(({ group_id }) => group_id === g)
    .map((each) => [each.id, each.name, each.household, each.status, each.rev, each.last_seq]);
  const seats = (await phone.memory.seats(g))
    .map((each) => [each.id, each.name, each.hh, each.st, each.rev, each.last_seq])
    .sort(([a], [b]) => (String(a) < String(b) ? -1 : 1));
  must(flat(seats) === flat(ledger), rule, say('names'));

  const things = [...book.things.values()]
    .flatMap((ops) => ops.slice(-1))
    .filter(({ entity_kind }) => entity_kind === 'expense' || entity_kind === 'comment')
    .map(({ entity_id, rev, seq, state }) => [entity_id, rev, seq, state] as const);
  const held = new Map((await phone.memory.entities(g)).map((each) => [each.id, each]));
  for (const [id, rev, seq, state] of things) {
    const each = held.get(id);
    // What was deleted before a phone loaded the group is not sent.
    if (each === undefined && isGone(state)) continue;
    const mine = [
      each?.rev,
      each?.lastSeq,
      each?.deleted,
      each?.deleted === true ? 0 : each?.state,
    ];
    const real = [rev, seq, isGone(state), isGone(state) ? 0 : state];
    must(flat(mine) === flat(real), rule, say(`thing ${flat(mine)} for ${flat(real)}`));
    held.delete(id);
  }
  must(held.size === 0, rule, say('something the server never had'));
  for (const op of await phone.memory.ops(g, { limit: 1_000 })) {
    const real = book.ops[op.seq - 1];
    must(real?.op_id === op.op_id && flat(real.state) === flat(op.state), rule, say('an old op'));
  }
  // While a phone is lied to about the balances, all else that it holds must still be right.
  const trouble = w.trouble.get(phone.name);
  if (trouble?.kind === 'balances' && trouble.g === g) return;
  const waiting = (await phone.memory.outbox()).some((item) => item.g === g);
  const view = await viewGroup(phone.memory, g);
  must(flat(local.member.balances) === flat(book.balances()), rule, say('the server balances'));
  if (!waiting) must(flat(view?.balances) === flat(book.balances()), rule, say('its balances'));
}

/** Checks a phone whose round said that it is up to date, against a server that stood still since. */
async function checkUpToDate(w: World, phone: SimPhone, except: string | null): Promise<void> {
  const session = await sessionOf(w, phone);
  must(session !== null, 'only who is let in is up to date', () => phone.name);
  if (session === null) return;
  const { identity } = await phone.memory.meta();
  must(identity?.account === session.account, 'the phone knows who is here', () => phone.name);
  for (const [g, seat] of session.places) if (g !== except) await checkCopy(w, phone, g, seat);
  const groups = await phone.memory.groups();
  for (const { id } of groups)
    must(
      session.places.has(id) || id === except,
      'a group that was left is gone',
      () => phone.name,
    );
}

/** Checks a round that nothing else happened beside. */
async function checkRound(w: World, round: RoundSeen, hasMishap: boolean): Promise<void> {
  const { phone, outcome, requests, at, asked } = round;
  const { status } = outcome;
  const trouble = w.trouble.get(phone.name);
  const { nextAt } = await phone.memory.meta();
  w.peak.requests = Math.max(w.peak.requests, requests);
  must(requests <= MOST_REQUESTS, 'a round asks a few things and ends', () => [requests, status]);
  const waits = nextAt - at;
  must(waits <= LONGEST, 'no wait is longer than to the next day', () => waits);
  if (status === 'done') must(waits === GAP, 'after a good round comes the gap', () => waits);
  if (status === 'waiting' || status === 'offline')
    must(waits >= GAP, 'a phone never asks again at once', () => [status, waits]);
  // In a step of several acts somebody may have changed something after the round.
  if (w.net.exchanges.length > asked) return;
  if (status === 'done' && trouble === undefined) await checkUpToDate(w, phone, null);
  // One thing that cannot be done keeps nothing else from the phone.
  if (trouble === undefined || trouble.rounds < USED_TO_IT || hasMishap) return;
  if (w.net.isOffline(phone.name)) return;
  if ((await sessionOf(w, phone)) === null) return;
  await checkUpToDate(w, phone, trouble.kind === 'group' ? trouble.g : null);
}

/** Checks what a person was told about a change that was sent at once. */
function checkAnswers(w: World, since: Since): void {
  for (const { phone, op, answer } of since.answers) {
    if (!('result' in answer)) continue;
    const { result } = answer;
    // What an older ledger took away is not there anymore.
    const place = w.undone.has(op.id) ? undefined : w.landed.get(op.id);
    const isLinked = op.k === 'link.set' || op.k === 'link.reset';
    if (result.status === 200 && isLinked && result.replay === 1) {
      // The link was that way already, by this change or by another one.
      const row = w.ledger.groups.find(({ id }) => id === op.g);
      const isSo = since.isShared || row?.link_secret === op.link.to;
      must(isSo, 'the link is as a person is told', () => op.k);
      continue;
    }
    if (result.status === 200) {
      must(place !== undefined, 'what a person is told has landed is there', () => op.k);
      if (!since.isShared)
        must(place?.seq === result.seq, 'it is where they are told it is', () => [op.k, place]);
      continue;
    }
    // What landed and was changed since is on the list of what happened since, also when that was cut.
    const mayBeThere =
      result.status === 409 &&
      result.code === 'conflict' &&
      result.since.some(({ op_id }) => op_id === op.id);
    // To a phone that is out of the group by now, everything there is as if it never was.
    const isOut = result.status === 404 && w.places.get(phone.name)?.includes(op.g) !== true;
    // A deleted group refuses without a look at what happened to the thing since. The pull tells the phone.
    const isUnseen =
      result.status === 422 &&
      result.reason === 'group_deleted' &&
      w.books.get(op.g)?.last('e' in op ? op.e : op.g)?.op_id !== op.id;
    must(
      place === undefined || mayBeThere || isOut || isUnseen,
      'what a person is told was refused is not there',
      () => [phone.name, op.k, result],
    );
    // Who is told that somebody else was faster can see it: the thing moved on, or an older ledger came.
    // Revisions only count up, so a conflict that was one is one still.
    if (result.status === 409 && result.code === 'conflict' && 'b' in op) {
      const last = w.books.get(op.g)?.last('e' in op ? op.e : op.g);
      const epoch = w.ledger.groups.find(({ id }) => id === op.g)?.epoch;
      must(last?.rev !== op.b || epoch !== op.ep, 'a conflict is a real one', () => op.k);
    }
    // No phone changes something under the id of another op, so none is ever told that it did.
    const isTaken = result.status === 422 && result.reason === 'id_taken';
    must(!isTaken || !('b' in op) || op.b === 0, 'an id is taken by nobody else', () => op.k);
    if (result.status === 409 && result.code === 'busy')
      must(since.isShared, 'nobody is told to come back when nobody was in the way', () => op.k);
  }
}

/** Says whether the server takes a phone for whom it takes itself, as far as it lets it in at all. */
async function isHere(w: World, phone: SimPhone, who: Identity | null): Promise<boolean> {
  const session = await sessionOf(w, phone);
  return session === null || session.account === who?.account;
}

/** Says whether a phone went to another device of the server, or to another account, between two looks. */
const isSomebodyElse = (last: Identity | null, now: Identity | null): boolean =>
  last !== null &&
  now !== null &&
  (last.tag !== now.tag || (last.account !== null && last.account !== now.account));

/**
 * Checks that no phone went back in a group, but for a new epoch. What a phone holds is the copy of
 * whoever is on it: it goes with them, and somebody who comes next begins their own.
 */
async function checkCursors(w: World, isShared: boolean): Promise<void> {
  for (const phone of w.phones) {
    const now = new Map<string, [number, number]>();
    for (const { id, cursor, epoch } of await phone.memory.groups()) now.set(id, [cursor, epoch]);
    const { identity: who } = await phone.memory.meta();
    const last = w.cursors.get(phone.name);
    // Not on the word of the phone alone: the server has to know it as that account too.
    const isNext =
      last !== undefined && isSomebodyElse(last.who, who) && (await isHere(w, phone, who));
    if (isNext) await checkPrivate(w, phone, isShared);
    for (const [g, [cursor, epoch]] of isNext ? [] : (last?.at ?? [])) {
      const next = now.get(g);
      must(
        next === undefined ||
          next[1] !== epoch ||
          next[0] >= cursor ||
          (next[0] === 0 && w.misled.has(`${phone.name}/${g}`)),
        'a phone never goes back',
        () => [phone.name, cursor, next],
      );
    }
    w.cursors.set(phone.name, { who, at: now });
  }
}

/** Checks that no phone holds a word of a group that it was never in. */
function checkWords(w: World): void {
  for (const phone of w.phones)
    for (const word of wordsIn(phone.memory.dump())) {
      const g = [...w.words].find(([, each]) => each === word)?.[0] ?? '';
      const isOwn = [...w.typed.values()].some(
        ({ op, phone: name }) => name === phone.name && op.g === g && op.k === 'group.create',
      );
      must(
        isOwn || w.everIn.get(phone.name)?.has(g) === true,
        'no phone holds a word of a group it never joined',
        () => [phone.name, word],
      );
    }
}

/**
 * Checks after every command what must be true at any moment: the ledger against its log, what each answer
 * cost and showed, and what each phone did with it.
 */
export async function checkInvariants(w: World): Promise<void> {
  // What an earlier step sent happens beside whatever this one did.
  if (w.net.exchanges.some(({ isLate }) => isLate)) w.since.isShared = true;
  const open = new Map<string, Set<string>>();
  const note = async (): Promise<void> => {
    for (const phone of w.phones) {
      const places = (await sessionOf(w, phone))?.places ?? new Map<string, string>();
      const list = open.get(phone.name) ?? new Set();
      for (const g of places.keys()) list.add(g);
      open.set(phone.name, list);
    }
  };
  for (const [name, places] of w.places) open.set(name, new Set(places));
  const isForgotten = w.isForgotten;
  const { before, since } = await w.lookAgain();
  if (isForgotten) for (const id of w.landed.keys()) w.undone.add(id);
  w.isForgotten = false;
  readOps(w, isForgotten);
  checkRows(w);
  checkJoins(w);
  if (!isForgotten) checkNothingLost(w, before, since);
  await note();
  w.places.clear();
  for (const phone of w.phones) {
    const places = (await sessionOf(w, phone))?.places ?? new Map<string, string>();
    w.places.set(phone.name, [...places.keys()]);
    // Somebody may have been let in and out again within one step.
    const joins = w.net.exchanges.filter(
      ({ phone: name, request }) => name === phone.name && request.path === '/api/join',
    );
    const asked = joins.map(({ request, answer }) => ({
      ...(JSON.parse(request.body ?? '') as Join),
      isIn: answer?.status === 200,
    }));
    const joined = asked.map(({ group }) => group);
    const names = [
      ...places,
      ...asked.flatMap(({ group, seat, newSeat, isIn }) =>
        isIn ? [[group, newSeat?.id ?? seat ?? ''] as const] : [],
      ),
    ];
    // What a phone does not hold it asks nothing of, so its reason may still be that of an earlier name.
    const held = new Set((await phone.memory.groups()).map(({ id }) => id));
    for (const g of new Set(names.map(([id]) => id))) {
      const key = `${phone.name}/${g}`;
      const now = names.filter(([id]) => id === g).map(([, name]) => name);
      w.lastAs.set(key, new Set([...(held.has(g) ? [] : (w.lastAs.get(key) ?? [])), ...now]));
    }
    const ever = w.everIn.get(phone.name) ?? new Set<string>();
    for (const g of [...(open.get(phone.name) ?? []), ...joined]) ever.add(g);
    w.everIn.set(phone.name, ever);
    if (!since.isShared) continue;
    // Whoever signed in may have seen a group of theirs that was gone by the end of the step.
    const theirs = w.net.exchanges
      .filter(({ phone: name, answer }) => name === phone.name && answer?.status === 200)
      .filter(({ request }) => request.path === '/api/auth/signin')
      .map(({ answer }) => (JSON.parse(answer?.text ?? '') as SessionReply).account.id)
      .flatMap((id) => [...placesOf(before, { id: '', account_id: id }).keys()]);
    for (const g of theirs) ever.add(g);
    open.set(phone.name, new Set([...(open.get(phone.name) ?? []), ...joined, ...theirs]));
  }
  // Somebody who signs out while their new group lands was in it for a moment.
  for (const { op_id, kind } of w.ledger.ops)
    if (kind === 'group.create') {
      const typed = w.typed.get(op_id);
      if (typed !== undefined) open.get(typed.phone)?.add(typed.op.g);
    }
  checkExchanges(w, before, open);
  await checkLetIn(w, before, since);
  checkAnswers(w, since);
  for (const phone of w.phones) await checkLeft(w, phone, since);
  await checkConflicts(w, since);
  await checkCursors(w, since.isShared);
  checkWords(w);
  const [round] = since.rounds;
  if (!since.isShared && since.rounds.length === 1 && round !== undefined)
    await checkRound(w, round, since.hasMishap);
  w.net.exchanges.length = 0;
}

/** Says whether a thing never was, or was deleted at some time. */
const isOrWasGone = (w: World, book: Book | undefined, id: string): boolean =>
  w.cameBack.has(id) || book?.things.get(id)?.some(({ state }) => isGone(state)) !== false;

/** What an older ledger may have changed since somebody typed: names, bills and groups come and go. */
const isFromBefore = (w: World, typed: Typed | undefined): boolean =>
  typed === undefined || typed.travels < w.travels;

/**
 * Says whether the model agrees with the reason that a queued item has for good, by the log of its group
 * and who was on the phone: a refusal that was wrong would keep what somebody typed from landing.
 */
function isRightReason(
  w: World,
  phone: SimPhone,
  { g, op, reason }: OutboxItem,
  places: ReadonlyMap<string, string> | null,
): boolean {
  const typed = w.typed.get(op.id);
  if (isFromBefore(w, typed)) return true;
  const book = w.books.get(g);
  const wasIn = w.everIn.get(phone.name)?.has(g) === true;
  const named = (): string[] => (op.k === 'expense.put' ? namesOn(op.s as unknown as Json) : []);
  const onBill = (): (Json | undefined)[] => named().map((id) => book?.last(id)?.state);
  const isOut = wasIn && places?.has(g) !== true;
  // Somebody may take a new group back in one tab while they type in it in another.
  const isTakenBack = [...w.typed.values()].some(
    (each) => each.op.k === 'group.create' && each.op.g === g && w.letGo.has(each.op.id),
  );
  // The reason is that of the phone, which may have had another name since the change was typed. A log that
  // was erased says nothing.
  const names = [...(w.lastAs.get(`${phone.name}/${g}`) ?? [])];
  const was = (isSo: (op: LogOp) => boolean): boolean =>
    book === undefined || names.some((name) => book.things.get(name)?.some(isSo) === true);
  switch (reason) {
    case 'identity':
      return typed?.isNobodys === true || typed?.mayBeNobodys === true;
    // Only somebody without an account may not do something new, and that is to start a group.
    case 'forbidden':
      return op.k === 'group.create' && typed?.login === null;
    // Only the blank name of an app with a fault.
    case 'name_invalid':
      return op.k === 'group.create' && op.create.seat.name === ' ';
    // A group that never was, or in which the phone is, is not one that it left.
    case 'not_found':
      return isOut || (isTakenBack && places?.has(g) !== true);
    case 'unknown':
    case 'link_reset':
    case 'signed_out':
      return isOut;
    // The group is being erased, or is gone.
    case 'purged':
      return (
        isOut && !w.ledger.groups.some(({ id, purging_at }) => id === g && purging_at === null)
      );
    // Of these two the log has to know.
    case 'claimed':
      return isOut && was(({ kind }) => kind === 'seat.claim');
    case 'removed':
      return isOut && was(({ state }) => state['st'] !== 'active');
    case 'seat_unknown':
      return onBill().includes(undefined) || named().some((id) => w.cameBack.has(id));
    case 'seat_inactive':
      return onBill().some((state) => state !== undefined && state['st'] !== 'active');
    case 'target_missing':
      return op.k === 'comment.add' && isOrWasGone(w, book, String((op.s as { on: unknown }).on));
    case 'group_deleted':
      return book === undefined || book.ops.some(({ kind }) => kind === 'group.delete');
    default:
      return false;
  }
}

/** Says why an item may still be in a queue when everything is quiet, or null when it may not. */
async function reasonToStay(w: World, phone: SimPhone, id: string): Promise<string | null> {
  const items = await phone.memory.outbox();
  const item = items.find((each) => each.id === id);
  if (item === undefined) return null;
  if (item.reason !== null) return item.reason;
  // Nobody is here to send it, or nobody can say whether it is theirs.
  const session = await sessionOf(w, phone);
  if (session === null) return 'nobody is here';
  // Whether a guest's change is that of whoever is here now cannot be said without the group. It is on
  // the list of such things, which tells how many there are and nothing of what they hold.
  const isOut = !session.places.has(item.g);
  const nobodys = isOut ? (await reviewList(phone.memory)).nobodys.ids : [];
  if (nobodys.includes(id)) return "nobody's";
  // What it needs may itself wait for something that was refused or is nobody's, however many steps away.
  const refused = items.filter(({ reason }) => reason !== null).map((each) => each.id);
  const isStuck = withWhatNeeds(items, new Set([...refused, ...nobodys])).has(id);
  return isStuck ? 'what it needs does not go' : null;
}

/** Checks what must be true once every phone is connected and has nothing left to do. */
export async function checkQuiescent(w: World): Promise<void> {
  const waiting = new Set<string>();
  for (const phone of w.phones) for (const { id } of await phone.memory.outbox()) waiting.add(id);
  for (const [id, { how, op, phone }] of w.typed)
    must(
      how === 'now' || w.landed.has(id) || waiting.has(id) || w.letGo.has(id),
      'everything that was typed is in the log or still in its queue',
      () => [phone, op.k],
    );
  for (const phone of w.phones) {
    const session = await sessionOf(w, phone);
    if (session === null) {
      must(
        (await phone.memory.groups()).length === 0,
        'who is not let in holds no group',
        () => phone.name,
      );
    } else await checkUpToDate(w, phone, null);
    await checkPrivate(w, phone, false);
    // What somebody typed stays theirs to read; of all else a phone keeps only the groups it is in.
    const queue = JSON.stringify(await phone.memory.outbox());
    const known = new Set([...(session?.places.keys() ?? [])].map((g) => w.words.get(g)));
    for (const word of wordsIn(phone.memory.dump()))
      must(known.has(word) || queue.includes(word), 'who left a group holds nothing of it', () => [
        phone.name,
        word,
      ]);
    for (const item of await phone.memory.outbox()) {
      const { id, g, op, reason, tries } = item;
      // Who lost the answer and then the group, or the session, hears no more of it. It says that it was
      // sent. This alone would let any of them rest; the next rules ask why it waits, and whether that is
      // right.
      const isOut = session?.places.has(g) !== true && tries > 0;
      const hasLanded = w.landed.has(id) && !w.undone.has(id);
      must(!hasLanded || isOut, 'what landed is in no queue', () => [phone.name, op.k, reason]);
      must((await reasonToStay(w, phone, id)) !== null, 'what waits has a reason to', () => [
        phone.name,
        op.k,
      ]);
      const isRight = reason === null || isRightReason(w, phone, item, session?.places ?? null);
      must(isRight, 'what was refused was refused rightly', () => [phone.name, op.k, reason]);
    }
  }
}
