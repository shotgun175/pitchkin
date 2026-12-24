import type { PhoneOp, SignupReply, SyncReply } from '@pitchkin/engine';
import { viewGroups, type GroupView } from '../../../apps/web/src/lib/sync/view';
import { billState } from '../src/bill';
import { bringBack, keep } from './ledger';
import { onPhone, type Json, type Trouble, type World } from './model';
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
/** A command: how often it is drawn, what it does, and whether it can happen beside others. */
export type Command = { weight: number; run: Act; beside?: boolean };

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

/** Starts a group. */
const group: Act = async (w, s) => {
  const phone = w.phone(s.p);
  // A guest may not, which only the server can say; now and then one tries.
  const mayStart = (await w.shownLogin(phone)) !== null;
  const isGuest = (await phone.memory.groups()).length > 0;
  if (w.words.size > 4 || (!mayStart && (!isGuest || s.b % 3 > 0))) return false;
  const g = w.newId();
  w.nameGroup(g);
  const op: PhoneOp = {
    ...base(w, s, g),
    k: 'group.create',
    s: { name: w.text(g, 'Group'), t: 'trip', cur: 'USD', simp: 0 },
    create: {
      kind: 'group',
      seat: { id: w.newSeat(), name: w.text(g, 'First') },
      link: w.newLink(),
    },
  };
  await w.type(phone, op, null);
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
  (mishap: 'loseNext' | 'duplicateNext' | 'failNext'): Act =>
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
  const reply = await phone.signUp(await staff.invite(w), login);
  if (reply.kind !== 'ok') return true;
  w.accounts.set(login, (reply.body as SignupReply).account.id);
  w.signedIn.set(phone.name, login);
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
  w.since.gaveUp.add(phone.name);
  if ((await phone.signOut()).kind === 'ok') w.signedIn.set(phone.name, null);
  return true;
};

/** Takes something that waits out of the queue. */
const takeBack: Act = async (w, s) => {
  const phone = w.phone(s.p);
  const item = pick(await phone.memory.outbox(), s.a);
  if (item === undefined) return false;
  w.since.gaveUp.add(phone.name);
  const before = await phone.memory.outbox();
  const { mayHaveLanded } = await phone.takeBack(item.id);
  const kept = new Set((await phone.memory.outbox()).map(({ id }) => id));
  for (const { id } of before)
    if (!kept.has(id) && !mayHaveLanded.includes(id)) w.neverSent.add(id);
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

/** Makes a backup of the ledger. */
const backup: Act = async (w) => {
  await keep(w.server.ledger);
  w.hasBackup = true;
  return true;
};

/** Puts the last backup in the ledger's place, as after an accident. */
const travel: Act = async (w) => {
  if (!w.hasBackup) return false;
  await staff.travel(w, () => bringBack(w.server.ledger));
  return true;
};

/** Everything that can happen, by its name. Later parts of the app add theirs. */
export const COMMANDS: Record<string, Command> = {
  bill: { weight: 10, run: newBill(true), beside: true },
  shares: { weight: 4, run: newBill(false), beside: true },
  comment: { weight: 6, run: comment, beside: true },
  person: { weight: 3, run: person, beside: true },
  group: { weight: 3, run: group, beside: true },
  edit: { weight: 9, run: edit, beside: true },
  delete: { weight: 3, run: remove('expense'), beside: true },
  uncomment: { weight: 5, run: remove('comment'), beside: true },
  undo: { weight: 4, run: goBack('undo'), beside: true },
  version: { weight: 3, run: goBack('version.restore'), beside: true },
  rename: { weight: 3, run: rename, beside: true },
  settings: { weight: 3, run: settings, beside: true },
  linkReset: { weight: 2, run: link('link.reset'), beside: true },
  linkChange: { weight: 1, run: link('link.set'), beside: true },
  linkOff: { weight: 1, run: link('link.set', true), beside: true },
  groupDelete: { weight: 5, run: lifecycle('group.delete'), beside: true },
  groupRestore: { weight: 5, run: lifecycle('group.restore'), beside: true },
  reprieve: { weight: 2, run: reprieve },
  sync: { weight: 22, run: sync, beside: true },
  tabs: { weight: 3, run: tabs },
  lose: { weight: 4, run: syncWith('loseNext'), beside: true },
  double: { weight: 4, run: syncWith('duplicateNext'), beside: true },
  fail: { weight: 2, run: syncWith('failNext'), beside: true },
  stop: { weight: 4, run: stop, beside: true },
  history: { weight: 1, run: history, beside: true },
  takeBack: { weight: 5, run: takeBack, beside: true },
  offline: { weight: 3, run: disconnect },
  online: { weight: 4, run: connect },
  skew: { weight: 2, run: skew },
  wait: { weight: 3, run: wait },
  join: { weight: 6, run: join(false), beside: true },
  joinNew: { weight: 3, run: join(true), beside: true },
  joinTwice: { weight: 3, run: join(true, true), beside: true },
  signIn: { weight: 5, run: signIn, beside: true },
  signUp: { weight: 2, run: signUp, beside: true },
  handOver: { weight: 2, run: handOver, beside: true },
  expire: { weight: 2, run: (w, s) => staff.expire(w, w.phone(s.p)), beside: true },
  signOut: { weight: 2, run: signOut, beside: true },
  break: { weight: 3, run: breaks },
  mend: { weight: 3, run: mend },
  claim: { weight: 3, run: (w, s) => staff.claim(w, s.a, s.b), beside: true },
  unclaim: { weight: 1, run: (w, s) => staff.unclaim(w, s.a), beside: true },
  removeSeat: { weight: 1, run: (w, s) => staff.removeSeat(w, s.a), beside: true },
  revoke: { weight: 1, run: (w, s) => staff.revoke(w, w.phone(s.p)), beside: true },
  dormant: { weight: 1, run: (w, s) => staff.dormant(w, s.a) },
  purge: { weight: 6, run: (w, s) => staff.purge(w, s.a, s.b), beside: true },
  backup: { weight: 3, run: backup },
  travel: { weight: 3, run: travel },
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
  const order = isMany
    ? step.order
    : Array.from({ length: 30 }, (_, i) => (step.a >> (i % 10)) & 1);
  await w.stage.play(works, order);
  if (isMany) count('together', true);
}
