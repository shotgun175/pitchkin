import type { World } from '@pitchkin/testkit/sync-sim';
import { afterEach, expect, it } from 'vitest';
import { overrideDeps } from '../../../src/deps';
import {
  atOnce,
  end,
  idsIn,
  letIn,
  noted,
  party,
  queueBill,
  resultsOf,
  round,
  rounds,
  sendsIn,
  signIn,
  stage,
  type Attempt,
  type BillOp,
  type Talk,
} from './cast';

/** How many people save a bill in the same moment. */
const PEOPLE = 12;
/** How often a phone sends its bill in one round. */
const MOST_TRIES = 5;
/** How long each step of a request takes, in milliseconds. */
const STEP = 25;

afterEach(() => overrideDeps(null));

/** 12 phones in one group, each with a bill that waits. */
async function crowd(): Promise<{ w: World; g: string; bills: BillOp[]; attempts: Attempt[] }> {
  const attempts: Attempt[] = [];
  const w = await stage(PEOPLE, { db: noted(attempts) });
  await signIn(w, w.phone(0));
  const trip = await party(w, w.phone(0), PEOPLE - 1);
  for (let n = 1; n < PEOPLE; n += 1) await letIn(w, w.phone(n), trip, n);
  await rounds(w, ...w.phones);
  const bills = [];
  for (const phone of w.phones) bills.push(await queueBill(w, phone, trip));
  attempts.length = 0;
  for (const { pauses } of w.phones) pauses.length = 0;
  return { w, g: trip.g, bills, attempts };
}

/** Lets time pass: a phone that waits goes on when its wait is over, and the others in their turn. */
function byTheClock(w: World): (waiting: readonly string[]) => number {
  const until = new Map<string, number>();
  let now = 0;
  return (waiting) => {
    now += STEP;
    for (const { name, pauses } of w.phones) {
      const label = `${name} waited`;
      if (!waiting.includes(label)) until.delete(label);
      else if (!until.has(label)) until.set(label, now + (pauses.at(-1) ?? 0));
    }
    const ends = waiting.map((label) => until.get(label) ?? 0);
    if (ends.every((end) => end > now)) now = Math.min(...ends);
    return ends.findIndex((end) => end <= now);
  };
}

/** Checks how the bills got there, and gives how often one had to be sent. */
function checkTries(talk: readonly Talk[], bills: readonly BillOp[], attempts: readonly Attempt[]) {
  return bills.map(({ id }) => {
    const sends = sendsIn(talk).filter(({ sync }) => sync.ops.some((op) => op.id === id));
    const answers = resultsOf(talk, id);
    // Each request but the last was told to come back.
    expect(answers.slice(0, -1)).toEqual(
      answers.slice(1).map(() => ({ id, status: 409, code: 'busy' })),
    );
    // For each the server tries once, and once more when somebody was faster; then it says so.
    const tried = attempts.filter(({ ids }) => ids.includes(id));
    expect(tried.length).toBeLessThanOrEqual(2 * sends.length);
    expect(tried.length).toBeGreaterThan(2 * (sends.length - 1));
    return sends.length;
  });
}

it('SY12: 12 phones that post to one group in the same moment all land, each bill once', async () => {
  const { w, g, bills, attempts } = await crowd();
  const before = idsIn(w, g).length;
  const { talk, rounds: ends } = await atOnce(
    w,
    w.phones.map((phone) => () => w.sync(phone)),
    byTheClock(w),
  );
  expect(ends.map(({ status }) => status)).toEqual(w.phones.map(() => 'done'));
  expect(idsIn(w, g).slice(before).toSorted()).toEqual(bills.map(({ id }) => id).toSorted());
  const tries = checkTries(talk, bills, attempts);
  expect(Math.max(...tries)).toBeLessThanOrEqual(MOST_TRIES);
  // They were in each other's way, or this would say nothing, and who was told to come back waited.
  expect(attempts.filter(({ landed }) => !landed).length).toBeGreaterThan(PEOPLE);
  expect(tries.filter((n) => n > 1).length).toBeGreaterThan(PEOPLE / 2);
  for (const [n, { pauses }] of w.phones.entries()) {
    expect(pauses).toHaveLength((tries[n] ?? 0) - 1);
    expect(pauses.every((ms) => ms >= 200 && ms <= 1_500)).toBe(true);
  }
  expect(await Promise.all(w.phones.map((phone) => phone.memory.outbox()))).toEqual(
    w.phones.map(() => []),
  );
  await end(w);
});

it('SY12: even when their waits spread nobody, the last bill lands with the next round', async () => {
  const { w, g, bills, attempts } = await crowd();
  const before = idsIn(w, g).length;
  // All take turns, however long they wait: each time one lands and all others were too slow.
  const { talk, rounds: ends } = await atOnce(
    w,
    w.phones.map((phone) => () => w.sync(phone)),
  );
  const tries = checkTries(talk, bills, attempts);
  expect(Math.max(...tries)).toBe(MOST_TRIES);
  const names = ends.filter(({ status }) => status === 'waiting').map(({ phone }) => phone);
  expect(names.length).toBeLessThanOrEqual(2);
  const late = w.phones.filter(({ name }) => names.includes(name));
  for (const phone of late)
    expect((await round(w, phone)).rounds).toMatchObject([{ status: 'done' }]);
  expect(idsIn(w, g).slice(before).toSorted()).toEqual(bills.map(({ id }) => id).toSorted());
  await end(w);
});
