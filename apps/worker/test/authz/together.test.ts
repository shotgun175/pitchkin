import { TEST_EPOCH } from '@pitchkin/testkit';
import { beforeAll, describe, expect, it } from 'vitest';
import { deviceAlias } from '../../src/auth/alias';
import { uuid } from '../helpers/plan';
import { tagOf } from '../helpers/world';
import { ACTORS, isLive, isPlaced, type Actor } from './actors';
import { keepLedger, takeChanges, type Change } from './ledger';
import { prepare, resultsOf, send, type Answer } from './sending';
import { leaksIn } from './sentinels';
import { buildWorld, MEMBERS, type Place, type World } from './world';

let world: World;
beforeAll(async () => {
  prepare();
  world = await buildWorld();
  await keepLedger();
}, 60_000);

/** A comment in a group on a bill, which may be of another one. */
type Comment = { on: Place; bill: Place };

/** Sends comments in one sync, and gives the answer and what it changed. */
async function comments(
  actor: Actor,
  list: readonly Comment[],
): Promise<{ answer: Answer; changes: Change[] }> {
  const { people, groups } = world;
  const { device, account, cookie } = people[actor];
  const ops = list.map(({ on, bill }, i) => ({
    ...{ id: uuid(0x10 + i, 0xd), g: groups[on].g, at: TEST_EPOCH - 5, ep: groups[on].ep },
    ...{
      k: 'comment.add',
      e: uuid(0x20 + i, 0xd),
      s: { on: groups[bill].plain.e, text: 'Thanks' },
    },
  }));
  const body = {
    ...{ tag: await tagOf(device ?? ''), account, account_seq: 0, account_rev: null },
    ...{ cursors: Object.fromEntries(list.map(({ on }) => [groups[on].g, 0])) },
    ...{ client_version: '1.0.0', ops, diag: null },
  };
  const answer = await send({ path: '/api/sync', method: 'POST', body }, cookie);
  expect(answer.status).toBe(200);
  return { answer, changes: await takeChanges() };
}

/** The result of each op, as its status and its reason or code. */
const outcomes = (answer: Answer): unknown[] =>
  resultsOf(answer).map((result) =>
    result.status === 200 ? 200 : [result.status, 'reason' in result ? result.reason : result.code],
  );

describe('ops on several groups in one sync', () => {
  const ALL = ['nowhere', 'own', 'other', 'friend', 'purging'] as const satisfies readonly Place[];

  it.each(ACTORS.filter(isLive))('are each taken as if they came alone: %s', async (actor) => {
    const { answer, changes } = await comments(
      actor,
      ALL.map((place) => ({ on: place, bill: place })),
    );
    const theirs = ALL.filter((place) => MEMBERS[place].includes(actor));
    expect(outcomes(answer)).toEqual(
      ALL.map((place) => (theirs.includes(place) ? 200 : [404, 'not_found'])),
    );
    const asked = ALL.map((place) => world.groups[place].g);
    expect(leaksIn(world, actor, answer.text, { free: asked })).toEqual([]);

    // Every group that was written to is the caller's, and each knows the phone by a name of its own.
    const written = (table: string): Record<string, unknown>[] =>
      changes.flatMap((change) => (change.table === table && change.after ? [change.after] : []));
    const { device } = world.people[actor];
    const ops = await Promise.all(
      theirs.map(async (place) => {
        const { g, seats } = world.groups[place];
        return expect.objectContaining({
          ...{
            group_id: g,
            actor_seat_id: seats[actor],
            device_id: await deviceAlias(g, device ?? ''),
          },
          actor_kind: isPlaced(actor) ? 'guest' : 'account',
        }) as unknown;
      }),
    );
    expect(written('ops')).toEqual(ops);
    const groups = theirs.map((place) => world.groups[place].g);
    expect(written('entities').map((row) => row['group_id'])).toEqual(groups);
    expect(written('groups').map((row) => row['id'])).toEqual(groups);
  });

  it.each([
    ['account', 'own', 'friend'],
    ['accountOther', 'other', 'friend'],
    ['accountOther', 'friend', 'other'],
  ] as const)(
    'do not lend the bill of one group to another: %s, %s and %s',
    async (actor, first, second) => {
      const { answer, changes } = await comments(actor, [
        { on: second, bill: second },
        { on: first, bill: second },
      ]);
      expect(outcomes(answer)).toEqual([200, [422, 'target_missing']]);
      const ops = changes.filter(({ table }) => table === 'ops');
      expect(ops.map(({ after }) => after?.['group_id'])).toEqual([world.groups[second].g]);
    },
  );
});
