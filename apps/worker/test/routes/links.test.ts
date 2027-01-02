import { env } from 'cloudflare:workers';
import { newEntityId, type PhoneOp } from '@pitchkin/engine';
import { seededRng, TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideDeps } from '../../src/deps';
import { apply, interrupted, person, stored, visitor, type Who } from '../helpers/apply';
import { dumpAll } from '../helpers/db';
import { consoleLines } from '../helpers/fakes';
import {
  ana,
  adds,
  creates,
  G,
  op,
  refused,
  renames,
  seatNo,
  SECRET,
  startedGroup,
} from '../helpers/plan';
import { fill, given, rowIn, sync } from '../helpers/sync';
import { makeDevice, makeGrant, makeGroup, makeSeat } from '../helpers/world';

const rng = seededRng(13);
const clock = testClock(TEST_EPOCH);
const newId = (): string => newEntityId(clock, rng);
const [S1, S2, S3] = [seatNo(1), seatNo(2), seatNo(3)] as const;
const [NEXT, OTHER] = ['B'.repeat(22), 'C'.repeat(22)] as const;
const WEEK = 7 * 86_400_000;

beforeEach(() => given());
afterEach(() => overrideDeps(null));

/** An op on the link of a group. */
const links = (
  k: 'link.set' | 'link.reset',
  from: string | null,
  to: string | null,
  g = G,
): PhoneOp => op(k, { g, link: { from, to } });

/** Ana's group with three more names and the phones of three guests who hold them. */
async function joined(): Promise<{ g: string; ana: Who; guests: [Who, Who, Who] }> {
  const [g, owner] = [newId(), await person()];
  const names = [S1, S2, S3].map((seat) => adds(seat, 'Bo', { g }));
  await apply(owner, [{ ...creates(g), id: newId() }, ...names]);
  const guests = [await visitor(g, S1), await visitor(g, S2), await visitor(g, S3)] as const;
  return { g, ana: owner, guests: [...guests] };
}

/** Rows of a statement for one value. */
const rows = async (sql: string, value: string): Promise<unknown[]> =>
  (await env.LEDGER.prepare(sql).bind(value).all()).results;

describe('a link that is changed or turned off', () => {
  it('writes that it is on or off, and nobody loses their place', () => {
    const tables = startedGroup();
    tables.grants.set(G, 3);
    const steps = [
      [links('link.set', SECRET, NEXT), NEXT, 1],
      [links('link.set', NEXT, null), null, 0],
      [links('link.set', null, OTHER), OTHER, 1],
    ] as const;
    for (const [change, secret, on] of steps) {
      const { results, writes } = tables.send(ana, [change]);
      const seq = tables.logOf(G).length;
      expect(results).toEqual([{ id: change.id, status: 200, seq, rev: 0 }]);
      expect(writes.ops).toMatchObject([
        {
          kind: 'link.set',
          entity_kind: 'event',
          entity_id: G,
          rev: 0,
          prev_seq: null,
          state: `{"on":${on}}`,
          patch: null,
          delta: null,
        },
      ]);
      expect(writes.groupsAfter).toMatchObject([{ link_secret: secret, link_epoch: 1, rev: 1 }]);
      expect([writes.endGrants, writes.last]).toEqual([[], []]);
    }
  });

  it('is a replay when it is so already, and a conflict that shows the link when it is not', () => {
    const tables = startedGroup();
    const [first, reset] = [links('link.set', SECRET, NEXT), links('link.reset', SECRET, NEXT)];
    tables.one(ana, first);
    for (const again of [first, reset])
      expect(refused(tables, again)).toEqual({
        id: again.id,
        status: 200,
        seq: 6,
        rev: 0,
        replay: 1,
      });
    tables.one(ana, links('link.set', NEXT, OTHER));
    for (const late of [first, links('link.reset', SECRET, NEXT), links('link.set', null, NEXT)])
      expect(refused(tables, late)).toEqual({
        id: late.id,
        status: 409,
        code: 'conflict',
        head: null,
        since: [],
        link: { secret: OTHER, epoch: 1 },
      });
  });

  it('is not changed in a deleted group, and counts as a change of the day', () => {
    const tables = startedGroup();
    const change = links('link.set', SECRET, NEXT);
    expect(refused(tables, change, ana, { opsToday: 1_000 })).toMatchObject({ status: 429 });
    tables.one(ana, op('group.delete', { b: 1 }));
    expect(refused(tables, change)).toMatchObject({ reason: 'group_deleted' });
  });

  it('is never called reset when it stays the same', () => {
    expect(refused(startedGroup(), links('link.reset', SECRET, SECRET))).toMatchObject({
      status: 422,
      code: 'rejected',
      reason: 'invalid',
      issues: [{ path: 'link.to', code: 'invalid' }],
    });
  });

  it('does not count as a change of the settings', () => {
    const tables = startedGroup();
    tables.one(ana, links('link.set', SECRET, NEXT));
    expect(tables.one(ana, op('group.set', { b: 1, p: { name: 'Lake' } }))).toMatchObject({
      rev: 2,
    });
    expect(tables.one(ana, renames(S1, 1, { name: 'Zoe' }))).toMatchObject({ rev: 2 });
  });
});

describe('a link that is reset', () => {
  it('signs every guest out of the group, once', async () => {
    const { g, ana: owner, guests } = await joined();
    // A phone that left before is not one of them.
    await makeGrant((await makeDevice()).id, g, S3, { revokedAt: 5 });
    const reset = links('link.reset', SECRET, NEXT, g);
    const { results } = await apply(owner, [reset]);
    expect(results).toMatchObject([{ status: 200, seq: 7, rev: 0 }]);
    const after = await stored(g);
    expect(after.ops.at(-1)).toMatchObject({ kind: 'link.reset', state: { le: 2, ended: 3 } });
    expect(after.group).toMatchObject({ link_secret: NEXT, link_epoch: 2 });
    expect(
      await rows(
        'SELECT n, window_start, expires_at FROM counters WHERE bucket = ?1',
        `reset_watch:${g}`,
      ),
    ).toEqual([{ n: 1, window_start: 0, expires_at: TEST_EPOCH + WEEK }]);
    for (const guest of guests)
      expect(await sync(guest, { cursors: { [g]: 6 } })).toMatchObject({
        groups: [],
        gone: [{ g, why: 'link_reset' }],
      });
    expect(rowIn(await sync(owner), g)).toMatchObject({ link_secret: NEXT, link_epoch: 2 });

    const before = await dumpAll();
    const again = await apply(owner, [reset]);
    expect(again.results).toEqual([{ id: reset.id, status: 200, seq: 7, rev: 0, replay: 1 }]);
    expect(await dumpAll()).toEqual(before);
  });

  it('is not undone by the same request after somebody changed the link again', async () => {
    const { g, ana: owner } = await joined();
    const bo = await person('Bo');
    await env.LEDGER.prepare(
      "UPDATE seats SET account_id = ?2 WHERE group_id = ?1 AND id = 's000000001'",
    )
      .bind(g, bo.account)
      .run();
    const reset = links('link.reset', SECRET, NEXT, g);
    await apply(owner, [reset]);
    await apply(bo, [links('link.set', NEXT, OTHER, g)]);
    const before = await dumpAll();
    const { results } = await apply(owner, [reset]);
    expect(results).toMatchObject([
      { status: 409, code: 'conflict', link: { secret: OTHER, epoch: 2 } },
    ]);
    expect(await dumpAll()).toEqual(before);
    // A second reset ends nobody, because nobody has joined since, and watches for a week from then.
    const later = TEST_EPOCH + 5_000;
    await apply(bo, [links('link.reset', OTHER, SECRET, g)], { now: later });
    expect((await stored(g)).ops.at(-1)?.state).toEqual({ le: 3, ended: 0 });
    expect(
      await rows('SELECT expires_at FROM counters WHERE bucket = ?1', `reset_watch:${g}`),
    ).toEqual([{ expires_at: later + WEEK }]);
  });

  it('stops the notices of a phone only where no other group is left to it', async () => {
    const { g, ana: owner } = await joined();
    const elsewhere = await makeGroup();
    const seat = await makeSeat(elsewhere);
    const phones: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      const { id } = await makeDevice({ endpoint: `https://push.example/${i}` });
      await makeGrant(id, g, S1);
      phones.push(id);
    }
    await makeGrant(phones[1] as string, elsewhere, seat);
    await apply(owner, [links('link.reset', SECRET, NEXT, g)]);
    const endpoints = await Promise.all(
      phones.map((id) => rows('SELECT push_endpoint AS at FROM devices WHERE id = ?1', id)),
    );
    expect(endpoints).toEqual([[{ at: null }], [{ at: 'https://push.example/1' }]]);
  });

  it('leaves the group with whoever does it by a name of their account', async () => {
    const { g, ana: owner } = await joined();
    const reply = await sync(owner, {
      cursors: { [g]: 6 },
      ops: [links('link.reset', SECRET, NEXT, g)],
    });
    expect(reply.results).toMatchObject([{ status: 200, seq: 7 }]);
    expect(rowIn(reply, g)).toMatchObject({ link_secret: NEXT, link_epoch: 2, head_seq: 7 });
    expect(reply.ops.map(({ seq, kind }) => [seq, kind])).toEqual([[7, 'link.reset']]);
    expect(reply.gone).toEqual([]);
  });

  it('ends the place of the guest who does it as well, in the same answer', async () => {
    const { g, guests } = await joined();
    const [guest] = guests;
    const reply = await sync(guest, {
      cursors: { [g]: 6 },
      ops: [links('link.reset', SECRET, NEXT, g)],
    });
    expect(reply.results).toMatchObject([{ status: 200 }]);
    expect([reply.groups, reply.ops, reply.gone]).toEqual([[], [], [{ g, why: 'link_reset' }]]);
    expect(JSON.stringify(reply)).not.toContain(NEXT);
  });

  it('is stopped by a phone that joined in between, and then counts it', async () => {
    const { g, ana: owner } = await joined();
    // Whoever joins also writes an op.
    const joins = async (): Promise<void> => {
      await visitor(g, S2);
      await fill(g, 7);
    };
    const reset = links('link.reset', SECRET, NEXT, g);
    const { results } = await apply(owner, [reset], { db: interrupted(joins, 1) });
    expect(results).toMatchObject([{ status: 200, seq: 8 }]);
    expect((await stored(g)).ops.at(-1)?.state).toEqual({ le: 2, ended: 4 });
  });

  it('leaves its secrets in no op, no other row and no line of the log', async () => {
    overrideDeps({ clock });
    const lines = consoleLines();
    const { g, ana: owner } = await joined();
    for (const change of [
      links('link.reset', SECRET, NEXT, g),
      links('link.reset', SECRET, OTHER, g),
      links('link.set', NEXT, OTHER, g),
    ])
      await sync(owner, { ops: [change] });
    const { groups, ...others } = await dumpAll();
    expect(JSON.stringify(groups)).toContain(OTHER);
    const text = JSON.stringify([others, lines]);
    for (const secret of [SECRET, NEXT, OTHER]) expect(text).not.toContain(secret);
    expect(lines.length).toBeGreaterThan(0);
  });
});
