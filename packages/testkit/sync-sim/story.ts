import fc from 'fast-check';
import { reviewList } from '../../../apps/web/src/lib/sync/outbox';
import { COMMANDS, doStep, type Step, type Story, type Together } from './commands';
import { checkInvariants, checkQuiescent } from './invariants';
import { makeWorld, must, type Server, type World, type WorldOptions } from './model';
import type { SimPhone } from './phone';
import type { Stage } from './stage';

/** How many rounds a phone may need until it has nothing left to do. */
const MOST_ROUNDS = 8;
const DAY = 86_400_000;

/** Plain objects, which print as what one can paste back. */
const WHOLE = { noNullPrototype: true } as const;

/** Any story of up to so many steps. A short one says little; one that fails is made shorter by itself. */
export function storyArb(most: number): fc.Arbitrary<Story> {
  const drawn = (names: [string, number][]): fc.Arbitrary<Step> =>
    fc.record(
      {
        do: fc.oneof(...names.map(([name, weight]) => ({ weight, arbitrary: fc.constant(name) }))),
        p: fc.nat({ max: 11 }),
        a: fc.nat({ max: 999 }),
        b: fc.nat({ max: 999 }),
      },
      WHOLE,
    );
  const named = Object.entries(COMMANDS);
  const alone = drawn(named.map(([name, { weight }]) => [name, weight]));
  const beside = drawn(
    named.filter(([, each]) => each.beside === true).map(([name, { weight }]) => [name, weight]),
  );
  const together: fc.Arbitrary<Together> = fc.record(
    {
      do: fc.constant('together' as const),
      steps: fc.array(beside, { minLength: 2, maxLength: 4 }),
      order: fc.array(fc.nat({ max: 3 }), { maxLength: 40, size: 'max' }),
    },
    WHOLE,
  );
  // Most races are about one thing, so in every other of them all steps choose the same.
  const race = fc
    .tuple(together, fc.nat({ max: 999 }), fc.nat({ max: 999 }))
    .map(([{ steps, ...rest }, a, b]) => ({ ...rest, steps: steps.map((s) => ({ ...s, a, b })) }));
  return fc.array(
    fc.oneof(
      { weight: 10, arbitrary: alone },
      { weight: 1, arbitrary: together },
      { weight: 1, arbitrary: race },
    ),
    { minLength: Math.min(10, most), maxLength: most, size: 'max' },
  );
}

/** What everybody does before a story starts: one of them starts a group, and the others join it. */
export function opening(phones: number): Step[] {
  const steps: Step[] = [
    { do: 'signIn', p: 0, a: 1, b: 0 },
    { do: 'group', p: 0, a: 0, b: 0 },
    { do: 'sync', p: 0, a: 0, b: 0 },
    ...[1, 2, 3].map((a) => ({ do: 'person', p: 0, a, b: 0 })),
    { do: 'bill', p: 0, a: 1, b: 2 },
    { do: 'sync', p: 0, a: 0, b: 0 },
  ];
  for (let p = 1; p < phones; p += 1) {
    if (p % 2 === 0) steps.push({ do: 'signIn', p, a: 1, b: 0 });
    // There is a second group too, so that what happens to one has another to spoil.
    if (p === 2) steps.push({ do: 'group', p, a: 0, b: 0 }, { do: 'sync', p, a: 0, b: 0 });
    steps.push({ do: p % 3 === 0 ? 'joinNew' : 'join', p, a: 0, b: p });
    if (p === 3) steps.push({ do: 'joinNew', p, a: 1, b: 0 });
    steps.push({ do: 'sync', p, a: 0, b: 0 });
  }
  steps.push({ do: 'joinNew', p: 1, a: 1, b: 0 }, { do: 'sync', p: 1, a: 0, b: 0 });
  // So that an older ledger can come back at any time.
  steps.push({ do: 'backup', p: 0, a: 0, b: 0 });
  return steps;
}

/** Mends everything, and has every phone sync until none has anything left to do. */
export async function comeToRest(w: World): Promise<void> {
  // A request that is under way still may arrive beside each of these, which takes a stage.
  const alone = (phone: SimPhone, work: () => Promise<unknown>): Promise<unknown> =>
    w.stage.play([{ label: phone.name, work }]);
  for (const phone of w.phones) {
    w.net.fault(phone.name, null);
    w.net.calm(phone.name);
    w.net.offline(phone.name, false);
    phone.restart();
  }
  w.trouble.clear();
  for (const phone of w.phones) {
    // Whoever has an account signs in again, for what they typed waits for them alone.
    const waits = (await phone.memory.outbox()).find(({ by }) => by.account !== null);
    await alone(phone, () => w.sync(phone, { isPatient: true }));
    if (waits !== undefined && (await w.shownLogin(phone)) === null && phone.jar.cookie === null) {
      const login = w.loginOf(waits.by.account) ?? phone.name;
      await alone(phone, async () => {
        if ((await phone.signIn(login)).kind === 'ok') w.signedIn.set(phone.name, login);
      });
    }
    await checkInvariants(w);
  }
  const quiet = new Set<string>();
  for (let round = 0; quiet.size < w.phones.length; round += 1) {
    must(round < MOST_ROUNDS, 'everything comes to rest', () => [...quiet]);
    quiet.clear();
    // What a limit of the day holds back goes on after midnight.
    if (round > 2) w.clock.advance(DAY);
    for (const phone of w.phones) {
      const heads = JSON.stringify(w.ledger.counts);
      await alone(phone, () => w.sync(phone, { isPatient: true }));
      const status = w.since.rounds.at(-1)?.outcome.status ?? '';
      await checkInvariants(w);
      const isStill = JSON.stringify(w.ledger.counts) === heads;
      // What nobody can say the owner of waits for good, and keeps a round from being done.
      const isStuck =
        round > 2 && status === 'waiting' && (await reviewList(phone.memory)).nobodys.count > 0;
      const isOver = ['done', 'signed_out', 'device_revoked'].includes(status) || isStuck;
      if (isStill && isOver) quiet.add(phone.name);
    }
  }
}

/** Tells a story from its opening to the end, checking after every step, and gives the world it left. */
export async function tell(
  makeServer: (stage: Stage) => Server,
  options: WorldOptions,
  story: Story,
): Promise<World> {
  const w = await makeWorld(makeServer, options);
  for (const step of [...opening(options.phones), ...story]) {
    await doStep(w, step);
    await checkInvariants(w);
  }
  await comeToRest(w);
  await checkQuiescent(w);
  return w;
}

/** The stories that are a little shorter or plainer than one: a run of steps less, or one step less wild. */
function* plainer(story: Story): Generator<Story> {
  for (let size = Math.ceil(story.length / 2); size > 0; size = size > 1 ? Math.ceil(size / 2) : 0)
    for (let at = 0; at < story.length; at += size)
      yield [...story.slice(0, at), ...story.slice(at + size)];
  for (const [at, step] of story.entries()) {
    const put = (...instead: Story): Story => [
      ...story.slice(0, at),
      ...instead,
      ...story.slice(at + 1),
    ];
    if (!('steps' in step)) {
      if (step.a > 0) yield put({ ...step, a: step.a < 10 ? 0 : step.a % 10 });
      if (step.b > 0) yield put({ ...step, b: step.b < 10 ? 0 : step.b % 10 });
      continue;
    }
    yield put(...step.steps);
    for (const less of step.steps)
      yield put({ ...step, steps: step.steps.filter((s) => s !== less) });
    if (step.order.length > 0) yield put({ ...step, order: step.order.slice(0, -1) });
  }
}

/** The shortest story it finds, in so many tries, that still goes wrong as the first one did. */
export async function shorten(
  story: Story,
  isStillWrong: (shorter: Story) => Promise<boolean>,
  tries: number,
): Promise<Story> {
  let best = story;
  let left = tries;
  for (let isBetter = true; isBetter;) {
    isBetter = false;
    for (const next of plainer(best)) {
      if (left === 0) return best;
      left -= 1;
      if (!(await isStillWrong(next))) continue;
      best = next;
      isBetter = true;
      break;
    }
  }
  return best;
}
