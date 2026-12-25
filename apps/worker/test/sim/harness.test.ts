import { env } from 'cloudflare:workers';
import type { JoinReply, PhoneOp, SyncReply } from '@pitchkin/engine';
import { seededRng, TEST_EPOCH } from '@pitchkin/testkit';
import {
  checkInvariants,
  doStep,
  errorPage,
  Killed,
  makeNetwork,
  makePhone,
  makeWorld,
  opening,
  Stage,
  StageLock,
  type Network,
  type SimPhone,
} from '@pitchkin/testkit/sync-sim';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideDeps } from '../../src/deps';
import { adds, bill, creates, puts, SECRET, seatNo } from '../helpers/plan';
import { emptyLedger } from '../helpers/signin';
import { ISSUER } from '../helpers/tokens';
import { makeAccount } from '../helpers/world';
import { replayOf } from './hear';
import { SimServer, type ServerOptions } from './server';

const G = '0199f2a0-0000-7000-8000-0000000000aa';
const DAY = 86_400_000;
let id = 0;
/** A new id of a thing or an op. */
const newId = (): string => `0199f2a0-0000-7000-8000-1${(id += 1).toString(16).padStart(11, '0')}`;

/** A bill of two names with an op id of its own. */
const newBill = (tot: number, e = newId()): PhoneOp => ({
  ...puts(e, 0, bill(e, [seatNo(0), seatNo(1)], { tot }), { g: G }),
  id: newId(),
});

type World = { stage: Stage; server: SimServer; net: Network; ana: SimPhone; bo: SimPhone };

/** Ana, who has an account and a group with the free name Bo, and a phone without a session for Bo. */
async function world(options: ServerOptions = {}): Promise<World> {
  const stage = new Stage();
  const server = new SimServer(stage, options);
  const net = makeNetwork(server.fetch, stage);
  const o = { clock: server.clock, rng: seededRng(5) };
  const ana = makePhone(net, { ...o, name: 'ana', start: 'account' });
  const bo = makePhone(net, { ...o, name: 'bo', start: 'guest' });
  const account = await makeAccount();
  await env.LEDGER.prepare(
    'INSERT INTO auth_links (issuer, subject, account_id, created_at) VALUES (?1, ?2, ?3, 1)',
  )
    .bind(ISSUER, 'ana', account)
    .run();
  expect(await ana.signIn('ana')).toMatchObject({ kind: 'ok' });
  await ana.type({ ...creates(G), id: newId() });
  await ana.type({ ...adds(seatNo(1), 'Bo', { g: G }), id: newId() });
  expect(await ana.sync()).toMatchObject({ status: 'done' });
  net.exchanges.length = 0;
  return { stage, server, net, ana, bo };
}

/** What everybody owes on a phone. */
const balances = async (phone: SimPhone): Promise<unknown> =>
  (await phone.memory.group(G))?.member.balances;

/** How many bills the log has. */
const billsStored = async (): Promise<unknown> =>
  (await env.LEDGER.prepare("SELECT count(*) AS n FROM ops WHERE kind = 'expense.put'").first())?.[
    'n'
  ];

beforeEach(emptyLedger);
afterEach(() => overrideDeps(null));

describe('a story that went wrong', () => {
  it('comes with the command that tells it again, and as few others as that takes', () => {
    // Five seeds share the stories of a run, so the eighth story of one is there from 36 on.
    expect(replayOf(12, 6, '7')).toBe(
      'SIM_SEED=12 SIM_PHONES=6 SIM_RUNS=40 npm run test:worker -- apps/worker/test/sim/stories.test.ts -t "new stories"',
    );
    expect(replayOf(1, 12, null)).toContain('SIM_SEED=1 SIM_PHONES=12 SIM_RUNS=5 ');
  });
});

describe('a new story', () => {
  const day = new Date(TEST_EPOCH).toISOString().slice(0, 10);

  // More than half of the rows of a day make the jobs wait, and then no group is erased any more.
  it('starts without the costs and the notes of those before it', async () => {
    await env.LEDGER.batch([
      env.LEDGER.prepare(
        "INSERT INTO usage_daily (day, metric, value) VALUES (?1, 'd1_rows_written', 60000)",
      ).bind(day),
      env.LEDGER.prepare("INSERT INTO meta (key, value) VALUES ('write_budget_paused', '1')"),
    ]);
    const w = await makeWorld((stage) => new SimServer(stage), { phones: 3 });
    const kept = await env.LEDGER.prepare('SELECT key FROM meta ORDER BY key').all();
    expect(kept.results.map(({ key }) => key)).toEqual([
      'app_origin',
      'environment',
      'firebase_issuer',
      'schema_version',
    ]);
    const story = [
      { do: 'groupDelete', p: 0, a: 0, b: 0 },
      { do: 'purge', p: 0, a: 0, b: 3 },
    ];
    for (const step of [...opening(3), ...story]) {
      await doStep(w, step);
      await checkInvariants(w);
    }
    expect(w.erased.size).toBe(1);
  });

  it('starts without the names that the server kept in its memory', () => {
    const [first, second] = [new SimServer(new Stage()).deps(), new SimServer(new Stage()).deps()];
    expect(first.names).not.toBe(second.names);
  });
});

describe('a phone and the Worker', () => {
  it('join, type and read what the other one typed', async () => {
    const { net, ana, bo } = await world();
    expect(await bo.join({ group: G, secret: SECRET, seat: seatNo(1) })).toMatchObject({
      kind: 'ok',
    });
    expect(await bo.sync()).toMatchObject({ status: 'done' });
    await bo.type(newBill(1_000));
    expect(await bo.sync()).toMatchObject({ status: 'done' });
    expect(await ana.sync()).toMatchObject({ status: 'done' });
    const owed = { USD: { [seatNo(0)]: 500, [seatNo(1)]: -500 } };
    expect([await balances(ana), await balances(bo)]).toEqual([owed, owed]);
    expect(net.exchanges.every(({ answer }) => (answer?.queries ?? 99) <= 45)).toBe(true);
    expect(net.exchanges.map(({ heard }) => heard)).not.toContain('nothing');
  });

  it('has the cookies that the server gives it, and none once it is signed out', async () => {
    const { ana, bo } = await world();
    expect(ana.jar.cookie).toMatch(/^[\w-]{22}\.[\w-]{43}$/);
    expect(bo.jar.cookie).toBeNull();
    expect(await ana.signOut()).toMatchObject({ kind: 'ok' });
    expect(ana.jar.cookie).toBeNull();
    expect(await ana.memory.groups()).toEqual([]);
    expect(await ana.sync()).toMatchObject({ status: 'signed_out' });
  });

  it('follows the clock of the server, with its own mistake', async () => {
    const { server, ana } = await world();
    ana.skew(3 * DAY);
    server.clock.advance(5);
    expect(ana.clock.now()).toBe(server.clock.now() + 3 * DAY);
  });

  it('is stopped at the commit it is told, and goes on from there after a restart', async () => {
    const { ana } = await world();
    await ana.type(newBill(1_000));
    ana.commitsLeft = 1;
    await expect(ana.sync()).rejects.toThrow(Killed);
    // It was marked as sent and never heard of again.
    expect(await ana.memory.outbox()).toMatchObject([{ tries: 1 }]);
    ana.restart();
    expect(await ana.sync()).toMatchObject({ status: 'done' });
    expect([await ana.memory.outbox(), await billsStored()]).toEqual([[], 1]);
    expect(ana.left.map(({ item }) => item.op.k)).toEqual([
      'group.create',
      'seat.add',
      'expense.put',
    ]);
  });
});

describe('the network', () => {
  it('cuts a phone off and connects it again', async () => {
    const { net, ana } = await world();
    await ana.type(newBill(1_000));
    net.offline('ana');
    expect(await ana.sync()).toMatchObject({ status: 'offline' });
    expect(await billsStored()).toBe(0);
    net.offline('ana', false);
    expect(await ana.sync()).toMatchObject({ status: 'done' });
    expect(await billsStored()).toBe(1);
  });

  it('loses one answer, whose work is done', async () => {
    const { net, ana } = await world();
    await ana.type(newBill(1_000));
    net.loseNext('ana');
    // The phone asks once more, without its bill, and finds it in what comes back.
    expect(await ana.sync()).toMatchObject({ status: 'done' });
    expect(await billsStored()).toBe(1);
    expect(net.exchanges.map(({ heard }) => heard)).toEqual(['nothing', 'answer']);
    expect(await ana.memory.outbox()).toEqual([]);
  });

  it.each([
    ['with the cookie, asks as the same device', true],
    ['and the cookie too, asks as a new one', false],
  ])('loses the answer to a join, and a phone that lost it %s', async (_what, hasCookie) => {
    const { net, bo } = await world();
    const link = { group: G, secret: SECRET, seat: seatNo(1) };
    net.loseNext('bo');
    expect(await bo.join(link)).toEqual({ kind: 'offline' });
    // The Worker did its part, and nothing of it is on the phone.
    const [lost] = net.exchanges;
    const { me: first } = JSON.parse(lost?.answer?.text ?? '') as JoinReply;
    expect((await bo.memory.meta()).identity).toBeNull();
    // A browser keeps a cookie before it gives the answer to the app, which may be closed by then.
    if (hasCookie) bo.jar.cookie = lost?.answer?.cookie ?? null;
    expect(await bo.join(link)).toMatchObject({ kind: 'ok' });
    const { identity } = await bo.memory.meta();
    expect(identity?.tag === first.tag).toBe(hasCookie);
    await bo.type(newBill(1_000));
    expect(await bo.sync()).toMatchObject({ status: 'done', discarded: 0 });
    expect((await bo.memory.meta()).identity).toEqual(identity);
    expect(await billsStored()).toBe(1);
  });

  it('takes a request there twice, and the answer of one back', async () => {
    const { stage, net, ana } = await world();
    await ana.type(newBill(1_000));
    net.duplicateNext('ana');
    // The copy arrives last.
    await stage.play([{ label: 'ana', work: () => ana.sync() }]);
    const answers = net.exchanges.map(({ answer }) => JSON.parse(answer?.text ?? '') as SyncReply);
    expect(answers.map(({ results }) => results)).toMatchObject([
      [{ status: 200, seq: 5 }],
      [{ status: 200, seq: 5, replay: 1 }],
    ]);
    expect(net.exchanges.map(({ heard }) => heard)).toEqual(['answer', 'nothing']);
    expect(await billsStored()).toBe(1);
  });

  it('lets a request arrive after a later one', async () => {
    const { stage, net, ana } = await world();
    await ana.type(newBill(1_000));
    net.delayNext('ana');
    // The phone asks once more, without its bill. Only then the first request arrives and lands it.
    await stage.play([{ label: 'ana', work: () => ana.sync() }]);
    const [first, second] = net.exchanges;
    expect(first).toMatchObject({ answer: null, heard: 'nothing' });
    expect(second).toMatchObject({ answer: { status: 200 }, heard: 'answer' });
    const at = net.exchanges.findIndex(({ isLate }) => isLate);
    expect(at).toBeGreaterThan(1);
    expect(net.exchanges[at]).toMatchObject({
      heard: 'nothing',
      request: { body: first?.request.body },
    });
    const late = JSON.parse(net.exchanges[at]?.answer?.text ?? '') as SyncReply;
    expect(late.results).toMatchObject([{ status: 200, seq: 5 }]);
    expect(await billsStored()).toBe(1);
  });

  it('fails one request before the server sees it', async () => {
    const { net, ana } = await world();
    await ana.type(newBill(1_000));
    net.failNext('ana');
    await ana.sync();
    expect(net.exchanges[0]).toMatchObject({ answer: null, heard: 'changed' });
  });

  it('keeps a fault until it is mended', async () => {
    const { net, ana } = await world();
    net.fault('ana', { before: () => errorPage(503) });
    for (let round = 0; round < 2; round += 1)
      expect(await ana.sync()).toMatchObject({ status: 'waiting' });
    net.fault('ana', null);
    expect(await ana.sync()).toMatchObject({ status: 'done' });
  });

  it('changes an answer on its way back', async () => {
    const { net, ana } = await world();
    net.fault('ana', {
      after: (_r, answer) => ({ ...answer, text: answer.text.replace('"more":false', '"more":7') }),
    });
    await ana.sync();
    expect(net.exchanges[0]).toMatchObject({ heard: 'changed', answer: { status: 200 } });
  });
});

/** Has Ana and Bo send a bill each at the same moment. */
async function atOnce(order: readonly number[]): Promise<World> {
  const w = await world();
  await w.bo.join({ group: G, secret: SECRET, seat: seatNo(1) });
  await w.bo.sync();
  await w.ana.type(newBill(1_000));
  await w.bo.type(newBill(3_000));
  w.net.exchanges.length = 0;
  await w.stage.play(
    [w.ana, w.bo].map((phone) => ({ label: phone.name, work: () => phone.sync() })),
    order,
  );
  return w;
}

describe('the stage', () => {
  it('lets two requests read one head and commit one after the other, and the second tries again', async () => {
    // Both start, both arrive, both read, and only then does one of them write.
    const { net, server } = await atOnce([0, 1, 0, 1, 0, 1, 0, 1]);
    const queries = net.exchanges.slice(0, 2).map(({ answer }) => answer?.queries ?? 0);
    expect(Math.max(...queries)).toBeGreaterThan(Math.min(...queries) + 5);
    expect([await billsStored(), server.errors]).toEqual([2, []]);
  });

  it('lets one after the other through without a word about order', async () => {
    const { stage } = await atOnce([]);
    const [first] = stage.trace;
    const change = stage.trace.findIndex((label) =>
      label.startsWith(first === 'ana' ? 'bo' : 'ana'),
    );
    expect(change).toBeGreaterThan(0);
    expect(await billsStored()).toBe(2);
  });

  it('gives the same story for the same order', async () => {
    const order = [3, 1, 4, 1, 5, 9, 2, 6, 5, 3, 5, 8, 9, 7, 9];
    const stories = [];
    for (let time = 0; time < 2; time += 1) {
      await emptyLedger();
      id = 100;
      const { stage, net } = await atOnce(order);
      stories.push([[...stage.trace], net.exchanges.map(({ request }) => request.path)]);
    }
    expect(stories[0]).toEqual(stories[1]);
  });

  it('works with the scheduler of fast-check as well', async () => {
    const order = fc.schedulerFor([2, 1]);
    const said: string[] = [];
    const works = ['one', 'two'].map(async (name) => {
      await order.schedule(Promise.resolve(), name);
      said.push(name);
    });
    await order.waitNext(2);
    await Promise.all(works);
    expect(said).toEqual(['two', 'one']);
  });

  it('gives a lock to one at a time, in the order in which they asked', async () => {
    const stage = new Stage();
    const lock = new StageLock(stage);
    const said: string[] = [];
    const work = (name: string) => ({
      label: name,
      work: () =>
        lock.run('a', async () => {
          said.push(`${name} in`);
          await stage.schedule(Promise.resolve(), name);
          said.push(`${name} out`);
        }),
    });
    await stage.play([work('one'), work('two'), work('three')], [2, 1, 1, 0, 0]);
    expect(said).toEqual(['three in', 'three out', 'two in', 'two out', 'one in', 'one out']);
    const taken = lock.run('a', () => lock.run('a', () => Promise.resolve(1), { ifFree: true }));
    expect(await taken).toBe('taken');
  });

  it('says so when everybody waits for somebody else', async () => {
    const stage = new Stage();
    const lock = new StageLock(stage);
    const both = (a: string, b: string) => ({
      label: a,
      work: () =>
        lock.run(a, async () => {
          await stage.schedule(Promise.resolve(), a);
          await lock.run(b, () => Promise.resolve());
        }),
    });
    await expect(stage.play([both('a', 'b'), both('b', 'a')])).rejects.toThrow('everybody waits');
  });

  it('passes on what a piece of work throws, once the others have ended', async () => {
    const stage = new Stage();
    let ended = false;
    const works = [
      { label: 'one', work: () => Promise.reject(new Error('one failed')) },
      {
        label: 'two',
        work: async () => {
          await stage.schedule(Promise.resolve(), 'two');
          ended = true;
        },
      },
    ];
    await expect(stage.play(works)).rejects.toThrow('one failed');
    expect(ended).toBe(true);
  });
});
