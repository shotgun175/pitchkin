import type { AccountEvent, OpRecord, SeatView } from '@pitchkin/engine';
import Dexie, { type Table } from 'dexie';
import type { Commit, LocalEntity, LocalGroup, LocalStore, OutboxItem } from '../sync';
import { EMPTY_META, type SyncMeta } from '../sync/types';
import { askTwice } from './errors';
import type { PitchkinDb } from './schema';

/** The most rows the browser takes as a limit. */
const MOST_ROWS = 2 ** 31 - 1;
/** The key of the one row of the sync's settings. */
const SYNC = 'sync';

/** The phone's copy in IndexedDB, behind the port of the sync. */
export class DexieStore implements LocalStore {
  private readonly db: PitchkinDb;

  /** Creates it on a connection. */
  constructor(db: PitchkinDb) {
    this.db = db;
  }

  /** Runs questions that belong together on one state of the store, whatever lands meanwhile. */
  read<T>(fn: (s: LocalStore) => Promise<T>): Promise<T> {
    // Dexie holds the transaction open over an await only when this function is an async one itself.
    return this.ask(() => this.db.transaction('r', this.tables(), async () => fn(this)));
  }

  meta(): Promise<SyncMeta> {
    return this.ask(async () => ({ ...EMPTY_META, ...(await this.db.meta.get(SYNC))?.value }));
  }

  groups(): Promise<LocalGroup[]> {
    return this.ask(() => this.db.groups.toArray());
  }

  group(id: string): Promise<LocalGroup | null> {
    return this.ask(async () => (await this.db.groups.get(id)) ?? null);
  }

  seats(g: string): Promise<SeatView[]> {
    return this.ask(async () => {
      const rows: (SeatView & { g?: string })[] = await this.db.seats
        .where('g')
        .equals(g)
        .toArray();
      for (const row of rows) delete row.g;
      return rows;
    });
  }

  entity(g: string, id: string): Promise<LocalEntity | null> {
    return this.ask(async () => (await this.db.entities.get([g, id])) ?? null);
  }

  entities(g: string): Promise<LocalEntity[]> {
    return this.ask(() => this.entitiesIn(g, null, null).toArray());
  }

  ops(g: string, o: { before?: number; limit: number }): Promise<OpRecord[]> {
    const upTo = o.before ?? Dexie.maxKey;
    const rows = this.db.ops.where('[group_id+seq]').between([g, Dexie.minKey], [g, upTo]);
    return this.ask(() => rows.reverse().limit(Math.min(o.limit, MOST_ROWS)).toArray());
  }

  opsOf(g: string, entityId: string): Promise<OpRecord[]> {
    const from = [g, entityId, Dexie.minKey];
    const rows = this.db.ops.where('[group_id+entity_id+seq]');
    return this.ask(() => rows.between(from, [g, entityId, Dexie.maxKey]).toArray());
  }

  outbox(): Promise<OutboxItem[]> {
    return this.ask(() => this.db.outbox.orderBy('n').toArray());
  }

  events({ limit }: { limit: number }): Promise<AccountEvent[]> {
    return this.ask(() => this.db.events.orderBy('seq').reverse().limit(limit).toArray());
  }

  /**
   * Applies a change in one transaction. It is never repeated: when the connection went in the middle,
   * nobody knows whether it landed, and whoever asked for it reads what is there.
   */
  async commit(c: Commit): Promise<void> {
    const tables = this.touched(c);
    if (tables.length === 0) return;
    await this.db.transaction('rw', tables, async () => {
      if (c.wipe !== undefined)
        for (const table of tables)
          if (c.wipe === 'all' || table !== this.db.outbox) await table.clear();
      await this.drop(c);
      await this.put(c);
      if (c.meta === undefined) return;
      const value = { ...(await this.db.meta.get(SYNC))?.value, ...c.meta };
      await this.db.meta.put({ key: SYNC, value });
    });
  }

  /** The tables of the port. The settings and the sign-up are the app's own. */
  private tables(): Table[] {
    const { meta, groups, seats, entities, ops, outbox, events } = this.db;
    return [meta, groups, seats, entities, ops, outbox, events];
  }

  /** The tables a change writes to. */
  private touched(c: Commit): Table[] {
    if (c.wipe !== undefined) return this.tables();
    const { meta, groups, seats, entities, ops, outbox, events } = this.db;
    const tables = new Set<Table>();
    if (c.dropGroups !== undefined)
      for (const table of [groups, seats, entities, ops, outbox]) tables.add(table);
    if (c.groups !== undefined) tables.add(groups);
    if (c.seats !== undefined) tables.add(seats);
    if ((c.entities ?? c.dropEntities) !== undefined) tables.add(entities);
    if ((c.ops ?? c.dropOps) !== undefined) tables.add(ops);
    if ((c.outboxPut ?? c.outboxDel) !== undefined) tables.add(outbox);
    if (c.events !== undefined) tables.add(events);
    if (c.meta !== undefined) tables.add(meta);
    return [...tables];
  }

  /** The things of a group with after < id <= upTo, null being open. */
  private entitiesIn(
    g: string,
    after: string | null,
    upTo: string | null,
  ): ReturnType<Table<LocalEntity>['toCollection']> {
    const [from, to] = [after ?? Dexie.minKey, upTo ?? Dexie.maxKey];
    return this.db.entities.where('[g+id]').between([g, from], [g, to], after === null, true);
  }

  /** The ops of a group below a seq. */
  private opsBelow(g: string, below: number | typeof Dexie.maxKey): Promise<number> {
    const rows = this.db.ops.where('[group_id+seq]').between([g, Dexie.minKey], [g, below]);
    return rows.delete();
  }

  /** Takes out what a change drops. */
  private async drop(c: Commit): Promise<void> {
    const { groups, seats, outbox } = this.db;
    for (const { g, keepOutbox } of c.dropGroups ?? []) {
      await groups.delete(g);
      await seats.where('g').equals(g).delete();
      await this.entitiesIn(g, null, null).delete();
      await this.opsBelow(g, Dexie.maxKey);
      if (!keepOutbox) await outbox.filter((item) => item.g === g).delete();
    }
    for (const { g, after, upTo, keep } of c.dropEntities ?? []) {
      const kept = new Set(keep);
      const rows = this.entitiesIn(g, after, upTo);
      await (kept.size === 0 ? rows : rows.filter(({ id }) => !kept.has(id))).delete();
    }
    for (const { g, below } of c.dropOps ?? []) await this.opsBelow(g, below);
  }

  /**
   * Puts the names of a group in place of the ones it had. Only what differs is written: every request costs
   * time while a person waits for the screen, and most changes are about one name of up to 200.
   */
  private async putSeats(g: string, rows: readonly SeatView[]): Promise<void> {
    const { seats } = this.db;
    // The columns stand in the order in which they were stored. Another order only costs a write.
    const had = new Map(
      (await seats.where('g').equals(g).toArray()).map((row) => [row.id, JSON.stringify(row)]),
    );
    const next = new Map(rows.map((seat) => [seat.id, { ...seat, g }]));
    const gone = [...had.keys()].filter((id) => !next.has(id));
    const changed = [...next.values()].filter((row) => had.get(row.id) !== JSON.stringify(row));
    if (gone.length > 0) await seats.bulkDelete(gone.map((id): [string, string] => [g, id]));
    if (changed.length > 0) await seats.bulkPut(changed);
  }

  /** Puts in what a change brings, and deletes the queued items it names. */
  private async put(c: Commit): Promise<void> {
    const { groups, entities, ops, outbox, events } = this.db;
    if (c.groups !== undefined) await groups.bulkPut(c.groups);
    for (const { g, rows } of c.seats ?? []) await this.putSeats(g, rows);
    if (c.entities !== undefined) await entities.bulkPut(c.entities);
    if (c.ops !== undefined) await ops.bulkPut(c.ops);
    if (c.events !== undefined) await events.bulkPut(c.events);
    if ((c.outboxPut ?? c.outboxDel) === undefined) return;
    // All of them leave their places first, or one could not take the place of another.
    const gone = new Set(c.outboxDel);
    const items = (c.outboxPut ?? []).filter(({ id }) => !gone.has(id));
    await outbox.bulkDelete([...gone, ...items.map(({ id }) => id)]);
    await outbox.bulkPut(items);
  }

  /** Asks the database; within `read` only the whole of it is asked again. */
  private ask<T>(question: () => PromiseLike<T>): Promise<T> {
    return askTwice(this.db, question, Dexie.currentTransaction !== null);
  }
}
