import { env } from 'cloudflare:workers';
import { HOT_STATEMENTS } from '@pitchkin/db';
import { newEntityId, PHONE_KINDS, type PhoneOp, type SyncReply } from '@pitchkin/engine';
import { seededRng, TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { CountingDb } from '../../src/db/counting';
import { overrideDeps } from '../../src/deps';
import type { Db } from '../../src/ports/db';
import { apply, interrupted, person, visitor, type Who } from '../helpers/apply';
import { ledger } from '../helpers/db';
import { recordingDb } from '../helpers/fakes';
import {
  adds,
  bill,
  comments,
  creates,
  op,
  puts,
  renames,
  restores,
  seatNo,
  SECRET,
  undoes,
} from '../helpers/plan';
import { given, log, sync } from '../helpers/sync';
import { makeDevice, makeGrant } from '../helpers/world';

const rng = seededRng(47);
const clock = testClock(TEST_EPOCH);
const newId = (): string => newEntityId(clock, rng);
const [S1, S2, S3] = [seatNo(1), seatNo(2), seatNo(3)] as const;
const NEXT = 'B'.repeat(22);

afterEach(() => overrideDeps(null));

/** The statements that read for a sync and those that write the ops of a phone. */
const READS = [
  'sessionRead',
  'membership',
  'writeSeats',
  'writeSeatsAt',
  'writeEntities',
  'writeGroups',
  'opsAt',
  'groupsByIds',
  'grantCounts',
  'sinceBase',
  'pull',
  'goneReasons',
  'accountEvents',
  'accountSet',
] as const;
const WRITES = [
  'guardHeads',
  'guardRevs',
  'guardSeatRevs',
  'insertGroups',
  'insertOps',
  'insertEntities',
  'updateEntities',
  'insertSeats',
  'updateSeats',
  'upsertJobs',
  'deleteJobs',
  'takeOps',
  'updateGroups',
  'endGrants',
  'clearEndedPush',
] as const;

/** A request that needs every statement there is, and the groups it is about. */
type Worst = {
  ana: Who;
  ops: PhoneOp[];
  cursors: Record<string, number>;
  home: string;
  behind: string;
};

/** An op in a group. */
const inside = (g: string, phoneOp: PhoneOp): PhoneOp => ({ ...phoneOp, g });

/**
 * Ana's five groups, and a request with ops of every kind in them and in a sixth that it makes. Some
 * are behind: of these the settings and the name merge, and the bill is a conflict.
 */
async function worst(): Promise<Worst> {
  const ana = await person();
  const [home, reset, away, back, linked, made, lost] = Array.from({ length: 7 }, newId) as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  const [a, b, c, d, f] = Array.from({ length: 5 }, newId) as [
    string,
    string,
    string,
    string,
    string,
  ];
  const [on, off] = [newId(), newId()];
  const start = (g: string): PhoneOp[] => [
    { ...creates(g), id: newId() },
    adds(S1, 'Bo', { g }),
    adds(S2, 'Cy', { g }),
  ];
  const land = async (ops: PhoneOp[]): Promise<void> => {
    const { results } = await apply(ana, ops);
    expect(results.map(({ status }) => status)).toEqual(ops.map(() => 200));
  };
  await land([
    ...start(home),
    ...[a, b, c, d, f].map((e) => puts(e, 0, bill(e, [S1, S2]), { g: home })),
    comments(on, a, { g: home }),
    comments(off, a, { g: home }),
  ]);
  for (const g of [reset, away, back, linked]) await land(start(g));
  await land([
    puts(a, 1, bill(a, [S1]), { g: home }),
    puts(d, 1, bill(d, [S1]), { g: home }),
    puts(f, 1, bill(f, [S1]), { g: home }),
    renames(S1, 1, { hh: 'x' }, { g: home }),
    op('group.set', { g: home, b: 1, p: { simp: 1 } }),
    op('group.delete', { g: back, b: 1 }),
  ]);
  const guest = await makeDevice({ endpoint: 'https://push.example/x' });
  await makeGrant(guest.id, reset, S1);
  // Something of the account that its phone does not have yet.
  await env.LEDGER.batch([
    env.LEDGER.prepare(
      "INSERT INTO account_events (account_id, seq, kind, created_at) VALUES (?1, 1, 'device.signin', 1)",
    ).bind(ana.account),
    env.LEDGER.prepare('UPDATE accounts SET event_seq = 1, rev = 4 WHERE id = ?1').bind(
      ana.account,
    ),
  ]);

  const [bought, said] = [newId(), newId()];
  const ops = [
    adds(S3, 'Di', { g: home }),
    renames(S1, 1, { name: 'Zoe' }, { g: home }),
    op('group.set', { g: home, b: 1, p: { name: 'Lake' } }),
    puts(a, 1, bill(a, [S2]), { g: home }),
    puts(b, 1, bill(b, [S2]), { g: home }),
    op('expense.delete', { g: home, e: c, b: 1 }),
    inside(home, undoes('expense', d, 2, 14)),
    inside(home, restores('expense', f, 2, 10)),
    comments(said, b, { g: home }),
    inside(home, undoes('comment', on, 1, 11)),
    op('comment.delete', { g: home, e: off, b: 1 }),
    op('link.reset', { g: reset, link: { from: SECRET, to: NEXT } }),
    op('group.delete', { g: away, b: 1 }),
    op('group.restore', { g: back, b: 2 }),
    op('link.set', { g: linked, link: { from: SECRET, to: null } }),
    ...start(made),
    puts(bought, 0, bill(bought, [S1]), { g: made }),
    comments(newId(), bought, { g: made }),
  ];
  const cursors = { [home]: 3, [reset]: 0, [away]: 0, [back]: 0, [linked]: 0, [lost]: 0 };
  return { ana, ops, cursors, home, behind: a };
}

describe('the request that needs the most statements', () => {
  /** Sends it a day later, so that the phone and the settings are looked at again. */
  async function send({ ana, ops, cursors }: Worst, db: Db): Promise<[SyncReply, number]> {
    given({ db: new CountingDb(db) }, TEST_EPOCH + 86_400_000);
    const reply = await sync(ana, { ops, cursors, account_seq: 0, account_rev: 1 });
    return [reply, log.requests.at(-1)?.q ?? Infinity];
  }

  it('stays at 40 or less, with every kind of op, several groups and bases that are behind', async () => {
    const all = await worst();
    const db = recordingDb(ledger());
    const [{ results, gone, account }, queries] = await send(all, db);
    expect(new Set(all.ops.map(({ k }) => k))).toEqual(PHONE_KINDS);
    // Of all only the bill that somebody else changed as well does not land.
    expect(results.map(({ status }) => status)).toEqual(
      all.ops.map((each) => ('e' in each && each.e === all.behind ? 409 : 200)),
    );
    expect([gone.length, account?.events.length]).toEqual([1, 1]);
    expect(account?.set).not.toBeNull();
    const sent = new Set(db.calls.flat().map(({ sql }) => sql));
    const unsent = [...READS, ...WRITES].filter((name) => !sent.has(HOT_STATEMENTS[name]));
    expect(unsent).toEqual([]);
    expect(queries).toBeLessThanOrEqual(40);
    // What it takes today. A statement more is no fault, but should be meant. This test counts on being the
    // first of its file: it is the first to read whether the database fits and what notices there are, and
    // the Worker remembers both. After another test it takes 35.
    expect(queries).toBe(37);
  });

  it('is sent once only when somebody else writes in between, and all of it can be sent again', async () => {
    const all = await worst();
    const guest = await visitor(all.home, S2);
    const e = newId();
    const other = (): Promise<unknown> =>
      apply(guest, [puts(e, 0, bill(e, [S2]), { g: all.home })]);
    const [{ results }, queries] = await send(all, interrupted(other, 1));
    expect(results).toEqual(all.ops.map(({ id }) => ({ id, status: 409, code: 'busy' })));
    expect(queries).toBeLessThanOrEqual(40);
    const [again] = await send(all, ledger());
    expect(again.results.filter(({ status }) => status === 200)).toHaveLength(all.ops.length - 1);
  });

  it('is planned twice only when both plans and the answer fit in', async () => {
    const landed: boolean[] = [];
    // The first ops of the request, up to where a second plan would be too much.
    for (const n of [7, 8, 9, 10]) {
      const all = await worst();
      const part = { ...all, ops: all.ops.slice(0, n) };
      const guest = await visitor(all.home, S2);
      const e = newId();
      const other = (): Promise<unknown> =>
        apply(guest, [puts(e, 0, bill(e, [S2]), { g: all.home })]);
      const [{ results }, queries] = await send(part, interrupted(other, 1));
      expect(queries, String(n)).toBeLessThanOrEqual(45);
      landed.push(results.some(({ status }) => status === 200));
    }
    expect(landed).toEqual([true, true, true, false]);
  });
});
