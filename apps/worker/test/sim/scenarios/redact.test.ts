import type { PhoneOp, SeatState } from '@pitchkin/engine';
import { forget, FORGOTTEN, Killed, type SimPhone, type World } from '@pitchkin/testkit/sync-sim';
import { afterEach, expect, it } from 'vitest';
import { viewGroup } from '../../../../web/src/lib/sync/view';
import { overrideDeps } from '../../../src/deps';
import { dumpAll } from '../../helpers/db';
import {
  base,
  change,
  end,
  idsIn,
  join,
  letIn,
  logOf,
  pagesIn,
  party,
  pour,
  round,
  rounds,
  signIn,
  stage,
  step,
  type Party,
} from './cast';

afterEach(() => overrideDeps(null));

/** Has a phone change something of a name: what it is called, or the household it belongs to. */
async function rename(w: World, phone: SimPhone, { g }: Party, e: string, p: Partial<SeatState>) {
  const seat = (await phone.memory.seats(g)).find(({ id }) => id === e);
  const ep = (await phone.memory.group(g))?.epoch ?? 0;
  const op: PhoneOp = { ...base(w, phone, g), ep, k: 'seat.set', e, b: seat?.rev ?? 0, p };
  await change(w, phone, op);
}

/** The words that something still holds. */
const wordsIn = (text: string, words: readonly string[]) => words.filter((w) => text.includes(w));

it('a person who is forgotten leaves no word on the server or on any phone', async () => {
  let atSecondPage = (): void => undefined;
  const w = await stage(6, {
    arrives: ({ path }) => {
      if (path.includes('/bootstrap?after=')) atSecondPage();
      return Promise.resolve();
    },
  });
  // Ana is in sync all along. Bo goes offline, Cy's phone stops while it loads, and Eve is new.
  const [ana, bo, cy, eve] = [w.phone(0), w.phone(1), w.phone(3), w.phone(5)];
  await signIn(w, ana);
  const trip = await party(w, ana, 4);
  const { g, seats } = trip;
  const lee = seats[4] ?? '';
  await letIn(w, bo, trip, 1);
  await pour(w, ana, trip, 400);
  await rounds(w, ana, bo);
  expect(w.ledger.entities.length).toBeGreaterThan(300);

  // Lee gets a household and two other names; each stands in the state of an op and in its patch.
  const house = 'Elmhouse';
  const names = ['Leeward', 'Leopold'];
  const words = [house, ...names];
  await rename(w, ana, trip, lee, { hh: house });
  for (const name of names) await rename(w, ana, trip, lee, { name });
  const patches = logOf(w, g)
    .slice(-3)
    .map(({ patch }) => patch);
  expect(patches).toEqual([{ hh: house }, ...names.map((name) => ({ name }))]);
  await rounds(w, ana, bo);
  await join(w, cy, trip, 2);
  atSecondPage = () => (cy.commitsLeft = 0);
  await expect(step(w, () => w.sync(cy))).rejects.toThrow(Killed);
  atSecondPage = () => undefined;
  cy.restart();
  expect((await cy.memory.group(g))?.loading).toMatch(/.{36}/);
  w.net.offline(bo.name);
  // Everything is where it has to go from: in the ledger, and on the three phones, in an op at least.
  expect(wordsIn(JSON.stringify(await dumpAll()), words)).toEqual(words);
  for (const phone of [ana, bo, cy]) {
    expect(wordsIn(phone.memory.dump(), words)).toEqual(words);
    const old = (await phone.memory.opsOf(g, lee)).map(({ patch }) => patch);
    expect(old).toEqual(expect.arrayContaining(patches));
  }

  const head = logOf(w, g).length;
  expect((await step(w, () => forget(w, g, lee))).value).toBe(true);
  expect(logOf(w, g).slice(head)).toMatchObject([
    { kind: 'seat.forget', state: { name: FORGOTTEN, st: 'active' } },
    { kind: 'redact', state: { e: lee, set: { name: FORGOTTEN }, unset: ['hh'] } },
  ]);
  const { seqs } = logOf(w, g).at(-1)?.state as { seqs: number[] };
  // The op that added the name, the household and the two names.
  expect(seqs).toHaveLength(4);
  expect(wordsIn(JSON.stringify(await dumpAll()), words)).toEqual([]);

  // Each phone hears of it in its own way: by a pull, late, between two pages, or by a first page.
  const heard = [];
  heard.push(await round(w, ana));
  heard.push(await round(w, cy));
  await join(w, eve, trip, 3);
  heard.push(await round(w, eve));
  w.net.offline(bo.name, false);
  heard.push(await round(w, bo));
  expect(heard.map(({ rounds: ends }) => ends[0]?.status)).toEqual(heard.map(() => 'done'));
  const pages = heard.map(({ talk }) => pagesIn(talk, g));
  expect(pages.map(({ length }) => length > 0)).toEqual([false, true, true, false]);
  // Cy's phone went on with the page after the one it had.
  expect(pages[1]?.every(({ first }) => first === null)).toBe(true);
  for (const { talk } of heard) expect(wordsIn(JSON.stringify(talk), words)).toEqual([]);

  for (const phone of [ana, bo, cy, eve]) {
    expect(wordsIn(phone.memory.dump(), words), phone.name).toEqual([]);
    const view = await viewGroup(phone.memory, g);
    expect(view?.seats.find(({ id }) => id === lee)).toMatchObject({ name: FORGOTTEN, hh: null });
    // The ops themselves are still there, each about what it was about.
    const kept = (await phone.memory.opsOf(g, lee)).filter(({ patch }) => patch !== null);
    expect(kept.map(({ patch }) => patch)).toEqual(
      expect.arrayContaining([{ hh: null }, { name: FORGOTTEN }]),
    );
  }
  // Whoever opens the history up to the first op finds nothing there either.
  await rounds(w, ana);
  for (;;) {
    const { value, talk } = await step(w, () => ana.history(g));
    expect(wordsIn(JSON.stringify(talk), words)).toEqual([]);
    if (!('more' in value) || !value.more) break;
  }
  expect(await ana.memory.ops(g, { limit: 1_000 })).toHaveLength(idsIn(w, g).length);
  expect(wordsIn(ana.memory.dump(), words)).toEqual([]);
  await rounds(w, bo, cy, eve);
  await end(w);
});
