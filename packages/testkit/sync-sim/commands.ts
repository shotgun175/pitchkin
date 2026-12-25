import type { PhoneOp, SignupReply, SyncReply } from '@pitchkin/engine';
import { reviewList } from '../../../apps/web/src/lib/sync/outbox';
import type { OutboxItem } from '../../../apps/web/src/lib/sync/types';
import { viewGroups, type GroupView } from '../../../apps/web/src/lib/sync/view';
import { billState } from '../src/bill';
import { bringBack, keep } from './ledger';
import {
  must,
  onPhone,
  withWhatNeeds,
  type Json,
  type Trouble,
  type Typed,
  type World,
} from './model';
import { errorPage, type Fault, type SimRequest, type SimResponse } from './network';
import type { SimPhone } from './phone';
import * as staff from './server-events';

/** One step of a story: what to do, on which phone, and two numbers that choose the rest. */
export type Step = { do: string; p: number; a: number; b: number };
/** Some steps at the same moment. The order says who goes on wherever several of them could. */
export type Together = { do: 'together'; steps: Step[]; order: number[] };
/** A story as data: with the number of phones it is all that a failure needs to be told again. */
export type Story = (Step | Together)[];

/** Does a step, and says whether there was anything to do. */
type Act = (w: World, s: Step) => Promise<boolean>;
/**
 * A command: how often it is drawn, what it does, whether it can happen beside others, and who goes on
 * first when it is alone and lets several things happen at once.
 */
export type Command = {
  weight: number;
  run: Act;
  beside?: boolean;
  order?: (s: Step) => number[];
};

const [MINUTE, HOUR, DAY] = [60_000, 3_600_000, 86_400_000];

/** One of a list, by any number. */
const pick = <T>(list: readonly T[], n: number): T | undefined =>
  list.length === 0 ? undefined : list[n % list.length];

/** The groups in which somebody can do something on a phone, by its screen. */
async function openGroups(w: World, phone: SimPhone): Promise<GroupView[]> {
  if ((await phone.memory.meta()).identity === null && (await w.shownLogin(phone)) === null)
    return [];
  const views = await viewGroups(phone.store);
  return views.filter(({ group, reason }) => group !== null && reason === undefined);
}

/** A group that is not deleted. */
async function liveGroup(w: World, s: Step): Promise<GroupView | undefined> {
  const views = await openGroups(w, w.phone(s.p));
  return pick(
    views.filter(({ group }) => group?.del !== 1),
    s.a,
  );
}

/** A group whose rows a change can be made on. */
async function firmGroup(w: World, s: Step): Promise<(GroupView & { epoch: number }) | undefined> {
  const view = await liveGroup(w, s);
  return view === undefined || view.epoch === null ? undefined : { ...view, epoch: view.epoch };
}

/** What every op says: its id, its group and the time on the phone. */
const base = (w: World, s: Step, g: string) => ({
  id: w.newId(),
  g,
  at: w.phone(s.p).clock.now(),
});

/** The state of a bill of some of the names of a group. */
function billOf(w: World, view: GroupView, s: Step, e: string, isEqual = s.b % 2 === 0): Json {
  const seats = view.seats.filter(({ st, reason }) => st === 'active' && reason === undefined);
  const names = Array.from({ length: 1 + (s.b % 3) }, (_, i) => pick(seats, s.a + i)?.id ?? '');
  const on = [...new Set(names)];
  const tot = 100 + ((s.a * 37 + s.b * 11) % 9_000);
  const weights = Object.fromEntries(on.map((id, i) => [id, 1_000 * (i + 1)]));
  return billState(e, {
    d: w.text(view.id, 'Bill'),
    tot,
    cur: s.b % 5 === 0 ? 'JPY' : 'USD',
    split: isEqual ? { m: 'equal', in: { seats: on } } : { m: 'shares', in: weights },
    pay: [{ s: pick(seats, s.b)?.id ?? '', a: tot }],
  });
}

/** Puts a new bill in the queue. */
const newBill =
  (isEqual: boolean): Act =>
  async (w, s) => {
    const view = await liveGroup(w, s);
    if (view === undefined) return false;
    const e = w.newId();
    const state = billOf(w, view, s, e, isEqual);
    const op: PhoneOp = { ...base(w, s, view.id), k: 'expense.put', e, b: 0, s: state };
    await w.type(w.phone(s.p), op, view.member.seat);
    return true;
  };

/** Puts a comment on a bill in the queue. */
const comment: Act = async (w, s) => {
  const view = await liveGroup(w, s);
  const bill = pick(
    view?.entities.filter(({ kind, deleted }) => kind === 'expense' && !deleted) ?? [],
    s.b,
  );
  if (view === undefined || bill === undefined) return false;
  const state = { on: bill.id, text: w.text(view.id, 'Note') };
  const op: PhoneOp = { ...base(w, s, view.id), k: 'comment.add', e: w.newId(), s: state };
  await w.type(w.phone(s.p), op, view.member.seat);
  return true;
};

/** Puts a new name in the queue. */
const person: Act = async (w, s) => {
  const view = await liveGroup(w, s);
  if (view === undefined) return false;
  const state = { name: w.text(view.id, 'New'), st: 'active' };
  const op: PhoneOp = { ...base(w, s, view.id), k: 'seat.add', e: w.newSeat(), s: state };
  await w.type(w.phone(s.p), op, view.member.seat);
  return true;
};

/** Puts a new group in the queue, whose first name is blank when an app with a fault let it through. */
async function start(w: World, s: Step, isBlank: boolean): Promise<void> {
  const phone = w.phone(s.p);
  const g = w.newId();
  w.nameGroup(g);
  const op: PhoneOp = {
    ...base(w, s, g),
    k: 'group.create',
    s: { name: w.text(g, 'Group'), t: 'trip', cur: 'USD', simp: 0 },
    create: {
      kind: 'group',
      seat: { id: w.newSeat(), name: isBlank ? ' ' : w.text(g, 'First') },
      link: w.newLink(),
    },
  };
  await w.type(phone, op, null);
  // Every other time the first bill of the group follows at once, before anybody else knows of it.
  const view = s.a % 2 === 0 ? (await openGroups(w, phone)).find(({ id }) => id === g) : undefined;
  if (view === undefined) return;
  const e = w.newId();
  const first: PhoneOp = {
    ...{ ...base(w, s, g), k: 'expense.put', e, b: 0, s: billOf(w, view, s, e) },
  };
  await w.type(phone, first, view.member.seat);
}

/** Starts a group. */
const group: Act = async (w, s) => {
  const phone = w.phone(s.p);
  // A guest may not, which only the server can say; now and then one tries.
  const mayStart = (await w.shownLogin(phone)) !== null;
  const isGuest = (await phone.memory.groups()).length > 0;
  if (w.words.size > 4 || (!mayStart && (!isGuest || s.b % 3 > 0))) return false;
  await start(w, s, false);
  return true;
};

/** Something that is on the server and that a person can change. */
async function thing(
  w: World,
  s: Step,
  isWanted: (kind: string, isDeleted: boolean) => boolean,
): Promise<{
  view: GroupView & { epoch: number };
  e: string;
  b: number;
  seq: number;
  kind: string;
} | null> {
  const views = await openGroups(w, w.phone(s.p));
  const isHere = (each: GroupView['entities'][number]): boolean =>
    each.item === undefined && isWanted(each.kind, each.deleted);
  const view = pick(
    views.filter(({ group: g, epoch, entities }) => {
      return g?.del !== 1 && epoch !== null && entities.some(isHere);
    }),
    s.a,
  );
  const row = pick(view?.entities.filter(isHere) ?? [], s.b);
  if (view === undefined || view.epoch === null) return null;
  if (row === undefined) return null;
  return {
    view: { ...view, epoch: view.epoch },
    e: row.id,
    b: row.rev,
    seq: row.lastSeq,
    kind: row.kind,
  };
}

/** Changes a bill. */
const edit: Act = async (w, s) => {
  const found = await thing(w, s, (kind, isDeleted) => kind === 'expense' && !isDeleted);
  if (found === null) return false;
  const { view, e, b } = found;
  const head = { ...base(w, s, view.id), ep: view.epoch };
  const op: PhoneOp = { ...head, k: 'expense.put', e, b, s: billOf(w, view, s, e) };
  await w.send(w.phone(s.p), op, view.member.seat);
  return true;
};

/** Deletes a bill or a comment. */
const remove =
  (kind: 'expense' | 'comment'): Act =>
  async (w, s) => {
    const found = await thing(w, s, (each, isDeleted) => each === kind && !isDeleted);
    if (found === null) return false;
    const { view, e, b } = found;
    const op: PhoneOp = { ...base(w, s, view.id), ep: view.epoch, k: `${kind}.delete`, e, b };
    await w.send(w.phone(s.p), op, view.member.seat);
    return true;
  };

/** Undoes the last change of something, or brings an older version back. */
const goBack =
  (k: 'undo' | 'version.restore'): Act =>
  async (w, s) => {
    const phone = w.phone(s.p);
    const view = await firmGroup(w, s);
    if (view === undefined) return false;
    const ops = await phone.memory.ops(view.id, { limit: 20 });
    const last = pick(
      ops.filter(({ entity_kind }) => entity_kind === 'expense' || entity_kind === 'comment'),
      s.b,
    );
    if (last === undefined) return false;
    const { entity_kind, entity_id: e } = last;
    const held = await phone.memory.entity(view.id, e);
    if (held === null) return false;
    const older = await phone.memory.opsOf(view.id, e);
    const op = {
      ...base(w, s, view.id),
      ep: view.epoch,
      k,
      ek: entity_kind as 'expense' | 'comment',
      e,
      b: held.rev,
      u: k === 'undo' ? held.lastSeq : (pick(older, s.a)?.seq ?? held.lastSeq),
    };
    await w.send(phone, op, view.member.seat);
    return true;
  };

/** Changes a name or its household. */
const rename: Act = async (w, s) => {
  const view = await firmGroup(w, s);
  const seat = pick(
    view?.seats.filter(({ item, st }) => item === undefined && st === 'active') ?? [],
    s.b,
  );
  if (view === undefined || seat === undefined) return false;
  const p = s.a % 3 === 0 ? { hh: w.text(view.id, 'House') } : { name: w.text(view.id, 'Named') };
  const op: PhoneOp = {
    ...base(w, s, view.id),
    ep: view.epoch,
    k: 'seat.set',
    e: seat.id,
    b: seat.rev,
    p,
  };
  await w.send(w.phone(s.p), op, view.member.seat);
  return true;
};

/** Changes one of the settings of a group. */
const settings: Act = async (w, s) => {
  const view = await firmGroup(w, s);
  if (view === undefined || view.rev === null) return false;
  const patches: Json[] = [
    { name: w.text(view.id, 'Group') },
    { cur: s.a % 2 === 0 ? 'EUR' : 'USD' },
    { simp: s.a % 2 },
    { t: s.a % 2 === 0 ? 'home' : 'trip' },
  ];
  const p = pick(patches, s.b) as Json;
  const op: PhoneOp = { ...base(w, s, view.id), ep: view.epoch, k: 'group.set', b: view.rev, p };
  await w.send(w.phone(s.p), op, view.member.seat);
  return true;
};

/** Somebody else changes the bill that a phone has just changed, or tried to. */
async function getAhead(w: World, s: Step, { op }: Typed): Promise<void> {
  const others = w.phones.filter(
    ({ name }) => name !== w.phone(s.p).name && !w.net.isOffline(name),
  );
  const at = w.phones.indexOf(pick(others, s.b) ?? w.phone(s.p));
  const next = { ...s, p: at };
  if (op.k !== 'expense.put') return;
  const phone = w.phone(at);
  await w.sync(phone);
  const view = (await openGroups(w, phone)).find(({ id }) => id === op.g);
  const row = view?.entities.find(({ id, item, deleted }) => id === op.e && !item && !deleted);
  if (view === undefined || view.epoch === null || row === undefined) return;
  const head = { ...base(w, next, op.g), ep: view.epoch };
  const change: PhoneOp = {
    ...head,
    k: 'expense.put',
    e: op.e,
    b: row.rev,
    s: billOf(w, view, s, op.e),
  };
  await w.send(phone, change, view.member.seat);
}

/**
 * Sends a change once more with the id it had, as somebody does who heard no answer. Half the time it is a
 * new change whose answer is lost, and now and then somebody else changes the same bill in between.
 */
const resend: Act = async (w, s) => {
  const phone = w.phone(s.p);
  if (w.net.isOffline(phone.name)) return false;
  if (s.b % 2 === 0) {
    w.net.loseNext(phone.name);
    w.since.hasMishap = true;
    const kinds = [edit, edit, edit, remove('expense'), goBack('undo'), settings, link('link.set')];
    const isDone = await pick(kinds, s.a)?.(w, { ...s, b: Math.floor(s.b / 2) });
    w.net.calm(phone.name);
    if (isDone !== true) return false;
  }
  const last = w.lastSent.get(phone.name);
  if (last === undefined) return false;
  if (s.b % 3 === 0) await getAhead(w, s, last);
  // Only whoever made the change sends it again, and only on the screen on which they made it.
  const { op, login, seat } = last;
  const now = (await openGroups(w, phone)).find(({ id }) => id === op.g)?.member.seat;
  if ((await w.shownLogin(phone)) !== login || now !== seat) return false;
  await w.send(phone, op, seat);
  return true;
};

/**
 * An app with a fault asks for what no good one does: it makes a bill with the id of another one, it says
 * how far it is in a group that it could not start, or it starts one with a blank name, and what is typed
 * in that group stays with it. None of it may do any harm.
 */
const faulty: Act = async (w, s) => {
  const phone = w.phone(s.p);
  if (s.b % 3 === 0) {
    const found = await thing(w, s, (kind) => kind === 'expense');
    if (found === null) return false;
    const { view, e } = found;
    const op: PhoneOp = {
      ...{ ...base(w, s, view.id), k: 'expense.put', e, b: 0, s: billOf(w, view, s, e) },
    };
    await w.send(phone, op, view.member.seat);
    return true;
  }
  const isGuest = (await w.shownLogin(phone)) === null;
  if (s.b % 3 === 1) {
    if (isGuest || w.words.size > 4) return false;
    await start(w, s, true);
    return true;
  }
  const { identity } = await phone.memory.meta();
  if (identity === null || !isGuest) return false;

  const g = w.newId();
  const state = { name: w.text(g, 'Group'), t: 'trip', cur: 'USD', simp: 0 } as const;
  const seat = { id: w.newSeat(), name: w.text(g, 'First') };
  const op: PhoneOp = {
    ...{ ...base(w, s, g), k: 'group.create', s: state },
    create: { kind: 'group', seat, link: w.newLink() },
  };
  w.sentByHand(phone, op);
  await phone.ask({
    ...{ tag: identity.tag, account: null, account_seq: null, account_rev: null },
    ...{ client_version: '1.0.0', diag: null, cursors: { [g]: 0 }, ops: [op] },
  });
  return true;
};

/** The most hands that write to one group at the same moment. */
const HANDS = 5;

/** So many people write to one group at the same moment that some of them are too late twice. */
const crowd: Act = async (w, s) => {
  const here: { phone: SimPhone; view: GroupView }[] = [];
  const g = pick(
    w.ledger.groups.filter(({ deleted_at, purging_at }) => (deleted_at ?? purging_at) === null),
    s.a,
  )?.id;
  for (const phone of w.phones) {
    if (w.net.isOffline(phone.name) || w.trouble.has(phone.name) || here.length === HANDS) continue;
    const view = (await openGroups(w, phone)).find(
      ({ id, group: is }) => id === g && is?.del !== 1,
    );
    if (view !== undefined) here.push({ phone, view });
  }
  if (here.length < 3) return false;
  w.since.isShared = true;
  for (const [n, { phone, view }] of here.entries())
    w.stage.spawn(`${phone.name} of many`, async () => {
      const e = w.newId();
      const state = billOf(w, view, { ...s, a: s.a + n }, e);
      const at = { ...s, p: w.phones.indexOf(phone) };
      const op: PhoneOp = { ...base(w, at, view.id), k: 'expense.put', e, b: 0, s: state };
      await onPhone(phone, async () => {
        await w.type(phone, op, view.member.seat);
        await w.sync(phone);
      });
    });
  return true;
};

/** Changes the link of a group: a new secret, with or without everybody signed out, or none. */
const link =
  (k: 'link.set' | 'link.reset', isOff = false): Act =>
  async (w, s) => {
    const view = await liveGroup(w, s);
    if (view === undefined || view.epoch === null) return false;
    const change = { from: view.member.link_secret, to: isOff ? null : w.newLink() };
    const op: PhoneOp = { ...base(w, s, view.id), k, link: change };
    await w.send(w.phone(s.p), op, view.member.seat);
    return true;
  };

/** Puts a group away, or brings it back. */
const lifecycle =
  (k: 'group.delete' | 'group.restore'): Act =>
  async (w, s) => {
    const views = await openGroups(w, w.phone(s.p));
    const wanted = views.filter(({ group: g }) => (g?.del === 1) === (k === 'group.restore'));
    const view = pick(wanted, s.a);
    if (view === undefined || view.epoch === null || view.rev === null) return false;
    const op: PhoneOp = { ...base(w, s, view.id), ep: view.epoch, k, b: view.rev };
    await w.send(w.phone(s.p), op, view.member.seat);
    return true;
  };

/** Brings a group back in the very minute in which its time runs out. */
const reprieve: Act = async (w, s) => {
  const phone = w.phone(s.p);
  const views = await openGroups(w, phone);
  if (!views.some(({ group: g }) => g?.del === 1)) await lifecycle('group.delete')(w, s);
  const deleted = (await openGroups(w, phone)).filter(({ group: g }) => g?.del === 1);
  const g = pick(deleted, s.a)?.id;
  if (g === undefined) return false;
  w.since.isShared = true;
  w.stage.spawn('the job that erases', async () => void (await staff.purgeGroup(w, g, 1)));
  return lifecycle('group.restore')(w, s);
};

/** One round of a phone. */
const sync: Act = async (w, s) => w.sync(w.phone(s.p));

/** A round in which something happens to one of the requests. */
const syncWith =
  (mishap: 'loseNext' | 'duplicateNext' | 'failNext' | 'delayNext'): Act =>
  async (w, s) => {
    const phone = w.phone(s.p);
    if (w.net.isOffline(phone.name)) return false;
    // The mishap may meet the first request, or the one after it.
    if (s.a % 3 === 0) w.net.calmNext(phone.name);
    w.net[mishap](phone.name);
    w.since.hasMishap = true;
    if (mishap === 'duplicateNext') w.since.isShared = true;
    const done = await w.sync(phone);
    w.net.calm(phone.name);
    return done;
  };

/** The system stops the app at some commit of a round. */
const stop: Act = async (w, s) => {
  const phone = w.phone(s.p);
  phone.commitsLeft = s.a % 6;
  const done = await w.sync(phone);
  return done;
};

/** Two tabs of a phone, of which one types while the other syncs, or both sync. */
const tabs: Act = async (w, s) => {
  const phone = w.phone(s.p);
  const other = phone.tab();
  w.since.isShared = true;
  w.stage.spawn(`${phone.name} other tab`, async () => {
    if (s.b % 2 === 0) await w.sync(phone, { client: other });
    else await newBill(true)(w, s);
  });
  await w.sync(phone);
  return true;
};

/**
 * Joins a group by its link: as a name that is there, or as a new one. A phone without a session may lose
 * the answer and send the same again, which the server cannot tell from another phone.
 */
const join =
  (isNew: boolean, isTwice = false): Act =>
  async (w, s) => {
    const phone = w.phone(s.p);
    if (isTwice && (phone.jar.cookie !== null || w.net.isOffline(phone.name))) return false;
    const { groups, seats } = w.ledger;
    const wanted = pick(
      groups.filter(({ link_secret, purging_at }) => link_secret !== null && purging_at === null),
      s.a,
    );
    if (wanted === undefined) return false;
    const { id: g, link_secret: secret, deleted_at } = wanted;
    // Mostly a name that is free, now and then one that is not.
    const names = seats.filter(({ group_id, status, account_id }) =>
      s.b % 7 === 0 ? group_id === g : group_id === g && status === 'active' && account_id === null,
    );
    const seat = pick(names, s.b)?.id;
    if (!isNew && seat === undefined) return false;
    const as = isNew
      ? { newSeat: { id: w.newSeat(), name: w.text(g, 'Joined') } }
      : { seat: seat ?? '' };
    const asked = {
      group: g,
      secret: secret ?? '',
      ...as,
      ...(deleted_at === null ? {} : { restore: true }),
    };
    if (isTwice) {
      w.net.loseNext(phone.name);
      w.since.hasMishap = true;
      await phone.join(asked);
      w.net.calm(phone.name);
    }
    await phone.join(asked);
    return true;
  };

/** Signs in: mostly the person whose phone it is, now and then somebody else. */
const signIn: Act = async (w, s) => {
  const phone = w.phone(s.p);
  if ((await w.shownLogin(phone)) !== null) return false;
  const login = s.a % 4 === 0 ? w.phone(s.b).name : phone.name;
  if ((await phone.signIn(login)).kind === 'ok') w.signedIn.set(phone.name, login);
  return true;
};

/** Makes an account by an invite, on the phone of a guest or on one that nobody uses. */
const signUp: Act = async (w, s) => {
  const phone = w.phone(s.p);
  if ((await w.shownLogin(phone)) !== null || w.accounts.size > w.phones.length + 2) return false;
  const login = `n${w.accounts.size}`;
  const invite = await staff.invite(w);
  try {
    if ((await phone.signUp(invite, login)).kind === 'ok') w.signedIn.set(phone.name, login);
  } finally {
    // The account is there also when the phone did not hear of it.
    for (const { phone: name, request, answer } of w.net.exchanges)
      if (name === phone.name && request.path === '/api/auth/signup' && answer?.status === 200)
        w.accounts.set(login, (JSON.parse(answer.text) as SignupReply).account.id);
  }
  return true;
};

/** A phone whose session ran out with something in its queue goes to somebody else, who signs in. */
const handOver: Act = async (w, s) => {
  const phone = w.phone(s.p);
  if (!(await staff.expire(w, phone))) return false;
  await w.sync(phone);
  if ((await w.shownLogin(phone)) !== null || phone.jar.cookie !== null) return true;
  const { name } = w.phone(s.p + 1 + (s.b % (w.phones.length - 1)));
  if ((await phone.signIn(name)).kind === 'ok') w.signedIn.set(phone.name, name);
  await w.sync(phone);
  return true;
};

/** Signs out by hand, after which nothing is left on the phone. */
const signOut: Act = async (w, s) => {
  const phone = w.phone(s.p);
  if (phone.jar.cookie === null) return false;
  if ((await phone.signOut()).kind !== 'ok') return true;
  w.since.emptied.add(phone.name);
  w.signedIn.set(phone.name, null);
  return true;
};

/** What can change who is on a phone. */
const ASKS = [join(false), join(true), signIn, signUp, signOut] as const;

/**
 * Something that changes who is here goes wrong on its way: the answer is lost, with or without the cookie
 * that came with it, or the request is, or the app is stopped before it stored the answer. Every other
 * time somebody goes on and types a bill.
 */
const unheard: Act = async (w, s) => {
  const phone = w.phone(s.p);
  if (w.net.isOffline(phone.name)) return false;
  const how = pick(['loseNext', 'cutNext', 'dropNext', 'stop'] as const, s.b) ?? 'stop';
  // The mark that something was asked is stored first.
  if (how === 'stop') phone.commitsLeft = phone.isUnsure ? 0 : 1;
  else w.net[how](phone.name);
  w.since.hasMishap = true;
  const inner = { ...s, a: Math.floor(s.a / 10), b: Math.floor(s.b / 4) };
  let isDone = false;
  await onPhone(phone, async () => {
    isDone = true;
    isDone = (await pick(ASKS, Math.floor(s.a / 2))?.(w, inner)) === true;
  });
  w.net.calm(phone.name);
  if (isDone && s.a % 2 === 0) await newBill(true)(w, inner);
  return isDone;
};

/** Takes something that waits out of the queue. */
const takeBack: Act = async (w, s) => {
  const phone = w.phone(s.p);
  const item = pick(await phone.memory.outbox(), s.a);
  if (item === undefined) return false;
  const before = await phone.memory.outbox();

  const { mayHaveLanded } = await phone.takeBack(item.id);
  // Another tab may have typed something that needs it meanwhile.
  const all = [...before, ...phone.left.map((each) => each.item)];
  for (const id of withWhatNeeds(all, new Set([item.id]))) w.since.gaveUp.add(id);
  const kept = new Set((await phone.memory.outbox()).map(({ id }) => id));
  for (const { id } of before)
    if (!kept.has(id) && !mayHaveLanded.includes(id)) w.neverSent.add(id);
  return true;
};

/** The refusals of the simulator that pass, by what the others do. */
const PASSING = ['group_deleted', 'target_missing', 'seat_unknown'];

/**
 * Sends something again that was refused, for a reason that can pass. When nothing was, somebody deletes a
 * group before a bill gets there, and mostly brings it back.
 */
const retry: Act = async (w, s) => {
  const phone = w.phone(s.p);
  const refused = async (): Promise<OutboxItem | undefined> => {
    const { mine } = await reviewList(phone.memory);
    return pick(
      mine.filter(({ reason }) => reason !== null && PASSING.includes(reason)),
      s.a,
    );
  };
  if ((await refused()) === undefined) {
    const other = { ...s, p: s.p + 1 };
    if (!(await newBill(true)(w, s))) return false;
    await w.sync(w.phone(other.p));
    await lifecycle('group.delete')(w, other);
    await w.sync(phone);
    if (s.b % 4 !== 0) await lifecycle('group.restore')(w, other);
  }
  const item = await refused();
  if (item === undefined) return false;
  const isWaiting = await phone.retry(item.id);
  // Another tab may have taken it back meanwhile, or somebody else is here now.
  const isThere = (await reviewList(phone.memory)).mine.some(({ id }) => id === item.id);
  must(isWaiting || !isThere, 'what was refused can be sent again', () => item.reason);
  await w.sync(phone);
  return true;
};

/** Brings an older page of a group. */
const history: Act = async (w, s) => {
  const view = await liveGroup(w, s);
  if (view === undefined) return false;
  const phone = w.phone(s.p);
  const answer = await phone.history(view.id);
  if ('problem' in answer) w.heardOf(phone, answer.problem);
  return true;
};

/** Reads the body of a sync, or null for any other request. */
const syncBody = ({ path, body }: SimRequest): { ops: PhoneOp[]; cursors: Json } | null =>
  path === '/api/sync' ? (JSON.parse(body ?? '') as { ops: PhoneOp[]; cursors: Json }) : null;

/** Changes the body of a good answer to a sync. */
function changed(
  r: SimRequest,
  answer: SimResponse,
  change: (reply: SyncReply) => void,
): SimResponse {
  if (r.path !== '/api/sync' || answer.status !== 200) return answer;
  const reply = JSON.parse(answer.text) as SyncReply;
  change(reply);
  return { ...answer, text: JSON.stringify(reply) };
}

/** What each fault that stays does to the requests of its phone. */
export function faultOf({ kind, g, op }: Pick<Trouble, 'kind' | 'g' | 'op'>): Fault {
  if (kind === 'writes')
    return { before: (r) => ((syncBody(r)?.ops.length ?? 0) > 0 ? errorPage(503) : r) };
  if (kind === 'group')
    return {
      before: (r) => {
        const body = syncBody(r);
        const isAbout =
          body === null
            ? r.path.includes(g ?? '')
            : Object.hasOwn(body.cursors, g ?? '') || body.ops.some((each) => each.g === g);
        return isAbout ? errorPage(500) : r;
      },
    };
  if (kind === 'balances')
    return {
      after: (r, answer) =>
        changed(r, answer, ({ groups }) => {
          const wrong = groups.find((each) => each.g === g);
          if (wrong !== undefined) wrong.balances = { ...wrong.balances, KWD: { a: 1, b: -1 } };
        }),
    };
  const held = new Set<string>();
  return {
    before: (r) => {
      const body = syncBody(r);
      if (body === null || !body.ops.some(({ id }) => id === op)) return r;
      held.add(r.ray);
      const ops = body.ops.filter(({ id }) => id !== op);
      return { ...r, body: JSON.stringify({ ...body, ops }) };
    },
    after: (r, answer) =>
      changed(r, answer, ({ results }) => {
        const strange = { id: op, status: 418, code: 'teapot' };
        if (held.has(r.ray)) results.push(strange as unknown as SyncReply['results'][number]);
      }),
  };
}

/** Breaks the line of a phone in one of the ways that stay. */
const breaks: Act = async (w, s) => {
  const phone = w.phone(s.p);
  const kind = pick(['writes', 'group', 'status', 'balances'] as const, s.a) ?? 'writes';
  const g = pick(await phone.memory.groups(), s.b)?.id ?? null;
  const op = pick(await phone.memory.outbox(), s.b)?.id ?? null;
  if (w.trouble.has(phone.name) || (kind === 'status' ? op : g) === null) return false;
  w.trouble.set(phone.name, { kind, g, op, rounds: 0 });
  if (kind === 'balances') w.misled.add(`${phone.name}/${g ?? ''}`);
  w.net.fault(phone.name, faultOf({ kind, g, op }));
  return true;
};

/** Mends the line of one of the phones that have a fault. */
const mend: Act = (w, s) => {
  const name = pick([...w.trouble.keys()], s.a);
  if (name === undefined) return Promise.resolve(false);
  w.net.fault(name, null);
  return Promise.resolve(w.trouble.delete(name));
};

/** Cuts a phone off. */
const disconnect: Act = (w, s) => {
  const { name } = w.phone(s.p);
  const isNews = !w.net.isOffline(name);
  w.net.offline(name);
  return Promise.resolve(isNews);
};

/** Connects one of the phones that are cut off. */
const connect: Act = (w, s) => {
  const phone = pick(
    w.phones.filter(({ name }) => w.net.isOffline(name)),
    s.a,
  );
  if (phone !== undefined) w.net.offline(phone.name, false);
  return Promise.resolve(phone !== undefined);
};

/** Sets a phone's clock up to three days wrong. */
const skew: Act = (w, s) => {
  w.phone(s.p).skew(((s.a % 7) - 3) * DAY + s.b * MINUTE);
  return Promise.resolve(true);
};

/** Lets some time pass. */
const wait: Act = (w, s) => {
  w.clock.advance(pick([5_000, 10 * MINUTE, HOUR, DAY, 8 * DAY], s.a) ?? 0);
  return Promise.resolve(true);
};

/** Puts a backup of the ledger on one of two shelves. */
const backup: Act = async (w, { b }) => {
  const shelf = b % 2 === 0 ? 0 : 1;
  await keep(w.server.ledger, shelf);
  w.backups.add(shelf);
  return true;
};

/**
 * Puts the backup of a shelf in the ledger's place, as after an accident. Every other time what is there
 * goes on the other shelf first, and after a restore the next one mostly takes the other shelf: so a restore
 * is undone too, by a copy that is younger than the one before it.
 */
const travel: Act = async (w, { a, b }) => {
  const isBack = b % 3 > 0 && w.lastShelf !== null;
  const isSecond = isBack ? w.lastShelf === 0 : b % 2 === 1;
  const [wanted, other] = isSecond ? ([1, 0] as const) : ([0, 1] as const);
  const shelf = w.backups.has(wanted) ? wanted : other;
  if (!w.backups.has(shelf)) return false;
  if (b % 2 === 1) {
    const spare = shelf === 0 ? 1 : 0;
    await keep(w.server.ledger, spare);
    w.backups.add(spare);
  }
  w.lastShelf = shelf;
  await staff.travel(w, () => bringBack(w.server.ledger, shelf), a % 2 === 0);
  return true;
};

/** Who of two goes on, thirty times, by the bits of a number. */
const bitsOf = (a: number): number[] => Array.from({ length: 30 }, (_, i) => (a >> (i % 10)) & 1);

/** Everything that can happen, by its name. Later parts of the app add theirs. */
export const COMMANDS: Record<string, Command> = {
  bill: { weight: 10, run: newBill(true), beside: true },
  shares: { weight: 4, run: newBill(false), beside: true },
  comment: { weight: 8, run: comment, beside: true },
  person: { weight: 3, run: person, beside: true },
  group: { weight: 3, run: group, beside: true },
  edit: { weight: 9, run: edit, beside: true },
  delete: { weight: 3, run: remove('expense'), beside: true },
  uncomment: { weight: 10, run: remove('comment'), beside: true },
  undo: { weight: 4, run: goBack('undo'), beside: true },
  version: { weight: 3, run: goBack('version.restore'), beside: true },
  rename: { weight: 3, run: rename, beside: true },
  settings: { weight: 3, run: settings, beside: true },
  linkReset: { weight: 2, run: link('link.reset'), beside: true },
  linkChange: { weight: 1, run: link('link.set'), beside: true },
  linkOff: { weight: 1, run: link('link.set', true), beside: true },
  groupDelete: { weight: 5, run: lifecycle('group.delete'), beside: true },
  groupRestore: { weight: 5, run: lifecycle('group.restore'), beside: true },
  resend: { weight: 5, run: resend, beside: true },
  faulty: { weight: 2, run: faulty, beside: true },
  crowd: { weight: 2, run: crowd, order: ({ a }) => (a % 4 === 0 ? bitsOf(a) : []) },
  reprieve: { weight: 2, run: reprieve },
  sync: { weight: 22, run: sync, beside: true },
  tabs: { weight: 3, run: tabs },
  lose: { weight: 4, run: syncWith('loseNext'), beside: true },
  double: { weight: 4, run: syncWith('duplicateNext'), beside: true },
  late: { weight: 4, run: syncWith('delayNext'), beside: true },
  fail: { weight: 2, run: syncWith('failNext'), beside: true },
  stop: { weight: 4, run: stop, beside: true },
  history: { weight: 2, run: history, beside: true },
  takeBack: { weight: 5, run: takeBack, beside: true },
  retry: { weight: 4, run: retry, beside: true },
  offline: { weight: 3, run: disconnect },
  online: { weight: 4, run: connect },
  skew: { weight: 2, run: skew },
  wait: { weight: 3, run: wait },
  join: { weight: 6, run: join(false), beside: true },
  joinNew: { weight: 3, run: join(true), beside: true },
  joinTwice: { weight: 4, run: join(true, true), beside: true },
  signIn: { weight: 5, run: signIn, beside: true },
  signUp: { weight: 2, run: signUp, beside: true },
  handOver: { weight: 2, run: handOver, beside: true },
  expire: { weight: 2, run: (w, s) => staff.expire(w, w.phone(s.p)), beside: true },
  signOut: { weight: 2, run: signOut, beside: true },
  unheard: { weight: 8, run: unheard, beside: true },
  break: { weight: 5, run: breaks },
  mend: { weight: 6, run: mend },
  claim: { weight: 3, run: (w, s) => staff.claim(w, s.a, s.b), beside: true },
  unclaim: { weight: 1, run: (w, s) => staff.unclaim(w, s.a), beside: true },
  removeSeat: { weight: 1, run: (w, s) => staff.removeSeat(w, s.a), beside: true },
  revoke: { weight: 1, run: (w, s) => staff.revoke(w, w.phone(s.p)), beside: true },
  dormant: { weight: 1, run: (w, s) => staff.dormant(w, s.a), beside: true },
  purge: { weight: 6, run: (w, s) => staff.purge(w, s.a, s.b), beside: true },
  // Never beside a request: the model would have to say of each op whether the older ledger was there
  // before or after it, which is a model of its own.
  backup: { weight: 3, run: backup },

  travel: { weight: 6, run: travel },
};

/** Does one step of a story, or some of them at once. */
export async function doStep(w: World, step: Step | Together): Promise<void> {
  const count = (name: string, isDone: boolean): void => {
    if (isDone) w.tally.set(name, (w.tally.get(name) ?? 0) + 1);
  };
  const one = async (s: Step): Promise<void> => {
    const command = COMMANDS[s.do];
    if (command === undefined) throw new Error(`no command ${s.do}`);
    await onPhone(w.phone(s.p), async () => count(s.do, await command.run(w, s)));
  };
  const isMany = 'steps' in step;
  if (isMany) w.since.isShared = true;
  const works = (isMany ? step.steps : [step]).map((s) => ({
    label: `${s.do} ${w.phone(s.p).name}`,
    work: () => one(s),
  }));
  // A step alone may still have company, such as a request that arrives twice.
  const order = isMany ? step.order : (COMMANDS[step.do]?.order?.(step) ?? bitsOf(step.a));
  await w.stage.play(works, order);
  if (isMany) count('together', true);
}
