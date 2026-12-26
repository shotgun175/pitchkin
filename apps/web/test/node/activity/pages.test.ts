import type { AccountEvent } from '@pitchkin/engine';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { describe, expect, it } from 'vitest';
import { readFeed, type FeedPage } from '../../../src/lib/activity/pages';
import type { LocalGroup } from '../../../src/lib/sync';
import { addBill, G, G2, local, seat, uuid } from '../sync/helpers/make';
import { addShared, ANA, GUEST, Phone } from '../sync/helpers/phone';
import { LedgerServer } from '../sync/helpers/server';

const MINUTE = 60_000;
const stateOf = (n: number): unknown => (addBill(n, [seat(1)]) as { s?: unknown }).s;
const seqsOf = (page: FeedPage, g: string): number[] =>
  page.lines.filter((line) => line.g === g).map(({ id }) => Number(id.split(':')[1]));

/** A server with two groups: the first has many changes long ago, the second a few now. */
function busy(old = 300): LedgerServer {
  const server = new LedgerServer();
  addShared(server, G);
  for (let n = 1; n <= old; n += 1) server.putBill(G, uuid('thing', 1), stateOf(1));
  addShared(server, G2);
  for (const op of server.need(G).ops) op.created_at = TEST_EPOCH + op.seq * MINUTE;
  for (const op of server.need(G2).ops) op.created_at = TEST_EPOCH + (1_000 + op.seq) * MINUTE;
  return server;
}
/** A phone that has just synced. */
async function synced(server: LedgerServer, session = ANA): Promise<Phone> {
  const phone = new Phone(server, session);
  await phone.client.sync();
  return phone;
}
const read = (phone: Phone, count = 50, left: string[] = []): Promise<FeedPage> =>
  readFeed(phone.memory, count, left);
const event = (seq: number, at: number): AccountEvent => ({
  seq,
  kind: 'invite.used',
  payload: null,
  at,
});

describe('the feed that the phone has', () => {
  it('has nothing on a phone without a group', async () => {
    const page = await read(new Phone(null, null));
    expect(page).toEqual({
      ...{ lines: [], titles: new Map(), ask: [], hasMore: false },
      isListed: false,
    });
  });

  it('mixes the groups by time, and names their people', async () => {
    const page = await read(await synced(busy(2)));
    expect(page.hasMore).toBe(false);
    expect(page.ask).toEqual([]);
    expect(seqsOf(page, G2)).toEqual([3, 2, 1]);
    expect(seqsOf(page, G)).toEqual([5, 4, 3, 2, 1]);
    expect(page.lines.slice(0, 2).map(({ g }) => g)).toEqual([G2, G2]);
    expect(page.lines[0]?.args).toMatchObject({
      name: { raw: 'Bruno' },
      group: { raw: 'Book club' },
    });
  });

  it('shows so many, and says whether there are more on the phone or on the server', async () => {
    const phone = await synced(busy());
    const page = await read(phone, 10);
    expect(page.lines).toHaveLength(10);
    expect(page).toMatchObject({ ask: [], hasMore: true });
    const small = await synced(busy(2));
    // Eight rows of the groups, and one event of the account.
    expect((await read(small, 9)).hasMore).toBe(false);
    expect((await read(small, 8)).hasMore).toBe(true);
  });

  it('shows no line behind a gap, and says which group has to be asked first', async () => {
    const phone = await synced(busy());
    const cached = (await phone.memory.ops(G, { limit: 1_000 })).length;
    expect(cached).toBeLessThan(300);
    // Something of the account that is older than all that the phone has of the busy group.
    await phone.memory.commit({ events: [event(1, TEST_EPOCH)] });
    const page = await read(phone, 500);
    expect(page.ask).toEqual([G]);
    expect(page.hasMore).toBe(true);
    expect(page.lines).toHaveLength(cached + 3);
    expect(page.lines.at(-1)?.g).toBe(G);
    // The server does not know the group any more, so nothing of it is waited for.
    const without = await read(phone, 500, [G]);
    expect(without).toMatchObject({ ask: [], hasMore: false });
    expect(without.lines.at(-1)?.key).toBe('feed.account.invite.used');
    // With all of the history there is no gap.
    for (;;) {
      const answer = await phone.client.history(G);
      if (!('more' in answer) || !answer.more) break;
    }
    const all = await read(phone, 500);
    expect(all).toMatchObject({ ask: [], hasMore: false });
    expect(all.lines).toHaveLength(300 + 3 + 3 + 1);
  });

  it('does not take rows below a hole for the ones that come next', async () => {
    const phone = await synced(busy());
    const [low] = (await phone.memory.ops(G, { limit: 1_000 })).slice(-1);
    const server = busy();
    const lost = server.need(G).ops.slice(0, 20);
    await phone.memory.commit({ ops: structuredClone(lost) });
    const page = await read(phone, 500);
    expect(seqsOf(page, G).at(-1)).toBe(low?.seq);
    expect(page.ask).toEqual([G]);
  });

  it('says that nothing has happened only once every group is loaded', async () => {
    const phone = await synced(busy(2));
    expect((await read(phone)).isListed).toBe(true);
    // The server has listed one more group, whose changes are still on their way.
    await phone.memory.commit({ groups: [local(uuid('group', 3), { cursor: 0, loading: '' })] });
    const page = await read(phone);
    expect(page.isListed).toBe(false);
    // That one hides nothing of the others, and older changes of it cannot be asked for yet.
    expect(seqsOf(page, G)).toEqual([5, 4, 3, 2, 1]);
    expect(seqsOf(page, G2)).toEqual([3, 2, 1]);
    expect(page).toMatchObject({ ask: [], hasMore: false });
  });

  it('shows none of the others below a group whose newest change is missing', async () => {
    const phone = await synced(busy(2));
    const { cursor } = (await phone.memory.groups()).find(({ id }) => id === G) as LocalGroup;
    // Its rows end before the change that the phone says it has.
    await phone.memory.commit({
      groups: (await phone.memory.groups()).map((group) =>
        group.id === G ? { ...group, cursor: cursor + 1 } : group,
      ),
    });
    const page = await read(phone);
    expect(page.lines).toEqual([]);
    expect(page).toMatchObject({ ask: [G], hasMore: true });
  });

  it('gets as many lines as it was asked for where many rows have none', async () => {
    const server = new LedgerServer();
    addShared(server, G);
    const before = server.need(G).ops.length;
    // Each guest who joins makes two rows, and only one of them has a line.
    for (let n = 1; n <= 20; n += 1) {
      const name = server.addName(G, seat(100 + n), `Guest ${n}`);
      Object.assign(name, { actor_kind: 'guest', actor_seat_id: name.entity_id });
      const row = server.putBill(G, uuid('thing', n), stateOf(1));
      Object.assign(row, { kind: 'device.join', entity_kind: 'event', actor_kind: 'guest' });
    }
    expect(server.need(G).ops.length).toBe(before + 40);
    const page = await read(await synced(server), 15);
    expect(page.lines).toHaveLength(15);
    expect(page.ask).toEqual([]);
  });

  it('has the events of an account, and none for a guest', async () => {
    const server = busy(2);
    server.need(G).places.set(`d:${GUEST.tag}`, seat(1));
    const events = [event(1, TEST_EPOCH + 5_000 * MINUTE)];
    for (const [session, first] of [
      [ANA, 'feed.account.invite.used'],
      [GUEST, 'feed.seat.add'],
    ] as const) {
      const phone = await synced(server, session);
      await phone.memory.commit({ events });
      const page = await read(phone);
      expect(page.lines.filter(({ key }) => key === 'feed.account.invite.used')).toHaveLength(
        session === ANA ? 1 : 0,
      );
      if (session === ANA) expect(page.lines[0]?.key).toBe(first);
    }
  });

  it('names a group of an event only while the phone has it', async () => {
    const phone = await synced(busy(1));
    await phone.memory.commit({
      events: [
        { seq: 1, kind: 'group.left', payload: { g: G }, at: TEST_EPOCH + 9_999 * MINUTE },
        { seq: 2, kind: 'group.left', payload: { g: uuid('group', 9) }, at: TEST_EPOCH },
      ],
    });
    const lines = (await read(phone)).lines.filter(({ g }) => g === null);
    expect(lines.map(({ args }) => args)).toEqual([
      { known: 'yes', group: { raw: 'Book club' } },
      { known: 'other', group: { raw: '' } },
    ]);
  });
});
