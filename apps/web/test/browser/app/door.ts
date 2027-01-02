import type { Join, JoinPeek, JoinReply, OpenSeat, PhoneOp, SyncReply } from '@pitchkin/engine';
import { FakeWeb, type Answer } from '../../node/auth/web';
import { G } from '../../node/sync/helpers/make';
import type { Request } from '../../node/sync/helpers/phone';
import type { LinkOp } from '../../../src/lib/groups/links';
import type { Reply } from '../../../src/lib/sync';
import type { World } from './tab';

/** The two requests of a screen on which somebody joins. */
export type Asked = { path: string; body: JoinPeek | Join };

/** A refusal of the server, as an answer of the web. */
export const refusal = (
  status: number,
  code: string,
  more: { reason?: string; retry_after?: number } = {},
): Answer => {
  const { reason, ...rest } = more;
  return {
    status,
    json: { code, ...rest, ...(reason === undefined ? {} : { details: { reason } }) },
  };
};

/** The door of the groups of a world: it answers whoever has a link, as the Worker does. */
export class Door {
  readonly web = new FakeWeb();
  readonly asked: Asked[] = [];
  /** Until when the group can be brought back, for one that was put away. */
  until: number | null = null;
  /** Answers in place of the door, or lets a request through with null. */
  before: (r: Asked) => Answer | Promise<Answer> | null = () => null;
  private readonly world: World;
  private phones = 0;

  /** Puts it in front of a world, until the test is over. */
  constructor(world: World) {
    this.world = world;
    this.web.install();
    this.web.answer = async ({ url, body }) => {
      const r = { path: url, body: JSON.parse(body) as JoinPeek | Join };
      this.asked.push(r);
      const instead = await this.before(r);
      if (instead !== null) return instead;
      if (!world.isOnline) return new TypeError('failed');
      return this.let(r);
    };
  }

  /** The joins that were sent. */
  get joins(): Join[] {
    return this.asked.filter(({ path }) => path === '/api/join').map(({ body }) => body as Join);
  }

  /** The names that nobody with an account has. */
  seats(g = G): OpenSeat[] {
    const { server } = this.world;
    const group = server.need(g);
    const claimed = [...group.places].flatMap(([who, id]) => (who.startsWith('a:') ? [id] : []));
    const ids = new Set(
      group.ops.filter((op) => op.entity_kind === 'seat').map((op) => op.entity_id),
    );
    return [...ids]
      .map((id) => ({ id, state: server.head(g, id)?.state ?? {} }))
      .filter(({ id, state }) => state['st'] === 'active' && !claimed.includes(id))
      .map(({ id, state }) => ({ id, name: String(state['name']) }))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  /** Answers as the server does. */
  let({ path, body }: Asked): Answer {
    const { server } = this.world;
    const group = server.groups.get(body.group);
    if (group === undefined || group.link !== body.secret) return refusal(404, 'not_found');
    const seats = this.seats(body.group);
    if (path === '/api/join/peek') {
      const away = this.until === null ? {} : { deleted: true, restorable_until: this.until };
      return { json: { ...away, name: server.head(group.id, group.id)?.state['name'], seats } };
    }
    if (path !== '/api/join') return refusal(404, 'not_found');
    return this.join(body as Join, seats);
  }

  private join({ group: g, seat, newSeat, restore }: Join, seats: readonly OpenSeat[]): Answer {
    const { world } = this;
    const account = world.session?.account ?? null;
    const own =
      account === null ? undefined : world.server.groups.get(g)?.places.get(`a:${account}`);
    if (this.until !== null && restore !== true) return refusal(409, 'conflict');
    this.until = null;
    const picked = seat ?? newSeat?.id ?? '';
    if (own === undefined) {
      if (!seats.some(({ id }) => id === picked)) {
        if (newSeat === undefined) return refusal(422, 'rejected', { reason: 'seat_inactive' });
        world.server.addName(g, newSeat.id, newSeat.name);
      }
      if (world.session === null) {
        this.phones += 1;
        world.session = {
          tag: `tag-of-phone-${String(this.phones).padStart(3, '0')}`,
          account: null,
        };
      }
      world.server.enter(g, `d:${world.session.tag}`, picked);
    }
    const me = world.session ?? { tag: '', account: null };
    return { json: { group: g, seat: own ?? picked, me } satisfies JoinReply };
  }
}

/** Has the server of a world take changes of a link, which it does not know by itself. */
export function takesLinks(world: World): (r: Request) => Reply | null {
  return (r) => {
    if (r.path !== '/api/sync' || world.session === null || !world.isOnline) return null;
    const body = r.body as { ops: PhoneOp[] };
    const changes = body.ops.filter((op): op is LinkOp => op.k === 'link.set');
    if (changes.length === 0) return null;
    const results = changes.map((op) => {
      const group = world.server.groups.get(op.g);
      if (group === undefined) return { id: op.id, status: 404, code: 'not_found' };
      if (group.link === op.link.to) return { id: op.id, status: 200, seq: 1, rev: 0, replay: 1 };
      if (group.link !== op.link.from)
        return {
          ...{ id: op.id, status: 409, code: 'conflict', head: null, since: [] },
          link: { secret: group.link, epoch: 1 },
        };
      group.link = op.link.to;
      return { id: op.id, status: 200, seq: group.ops.length, rev: 0 };
    });
    const rest = { ...body, ops: body.ops.filter((op) => op.k !== 'link.set') };
    const reply = world.server.handle(
      world.session,
      { ...r, body: rest },
      world.timers.clock.now(),
    );
    if (reply.kind !== 'ok') return reply;
    const synced = reply.body as SyncReply;
    return { kind: 'ok', body: { ...synced, results: [...synced.results, ...results] } };
  };
}

/**
 * Lets the clock of a world run until something is so. The round after a join, or after a change, comes some
 * seconds later by that clock, and what the browser itself does in between takes real time.
 */
export async function later(world: World, is: () => void): Promise<void> {
  for (let turns = 200; ; turns -= 1) {
    try {
      is();
      return;
    } catch (error) {
      if (turns === 0) throw error;
    }
    await world.pass(1_000);
    await new Promise((done) => setTimeout(done, 30));
  }
}
