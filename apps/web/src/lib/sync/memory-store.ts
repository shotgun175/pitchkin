import type { AccountEvent, OpRecord, SeatView } from '@pitchkin/engine';
import type { Lock } from './ports';
import {
  EMPTY_META,
  type Commit,
  type LocalEntity,
  type LocalGroup,
  type LocalStore,
  type OutboxItem,
  type SyncMeta,
} from './types';

/** The tables of the store, each by the key of its rows. */
type Tables = {
  meta: SyncMeta;
  groups: Record<string, LocalGroup>;
  seats: Record<string, SeatView[]>;
  entities: Record<string, Record<string, LocalEntity>>;
  ops: Record<string, Record<string, OpRecord>>;
  outbox: Record<string, OutboxItem>;
  events: Record<string, AccountEvent>;
};

/** Tables with nothing in them. */
const emptyTables = (): Tables => ({
  meta: { ...EMPTY_META },
  groups: {},
  seats: {},
  entities: {},
  ops: {},
  outbox: {},
  events: {},
});

/** A copy that shares nothing with a value. JSON is all a store has to hold; a BigInt throws. */
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Says whether an id lies in a range that is open at its start and closed at its end. */
const inRange = (id: string, after: string | null, upTo: string | null): boolean =>
  (after === null || id > after) && (upTo === null || id <= upTo);

/** Takes out what a commit drops. */
function applyDrops(tables: Tables, c: Commit): void {
  for (const { g, keepOutbox } of c.dropGroups ?? []) {
    for (const table of [tables.groups, tables.seats, tables.entities, tables.ops]) delete table[g];
    if (keepOutbox) continue;
    for (const item of Object.values(tables.outbox))
      if (item.g === g) delete tables.outbox[item.id];
  }
  for (const { g, after, upTo, keep } of c.dropEntities ?? []) {
    const rows = tables.entities[g] ?? {};
    const kept = new Set(keep);
    for (const id of Object.keys(rows))
      if (inRange(id, after, upTo) && !kept.has(id)) delete rows[id];
  }
  for (const { g, below } of c.dropOps ?? []) {
    const rows = tables.ops[g] ?? {};
    for (const op of Object.values(rows)) if (op.seq < below) delete rows[op.seq];
  }
}

/** Puts in what a commit brings, and deletes the queued items it names. */
function applyPuts(tables: Tables, c: Commit): void {
  for (const group of c.groups ?? []) tables.groups[group.id] = group;
  for (const { g, rows } of c.seats ?? []) tables.seats[g] = rows;
  for (const row of c.entities ?? []) (tables.entities[row.g] ??= {})[row.id] = row;
  for (const op of c.ops ?? []) (tables.ops[op.group_id] ??= {})[op.seq] = op;
  for (const event of c.events ?? []) tables.events[event.seq] = event;
  for (const item of c.outboxPut ?? []) tables.outbox[item.id] = item;
  for (const id of c.outboxDel ?? []) delete tables.outbox[id];
  const places = Object.values(tables.outbox).map(({ n }) => n);
  if (new Set(places).size < places.length) throw new Error('outbox_place_taken');
}

/**
 * A whole store in memory, for tests and simulations. It works on a copy and swaps that in, so a
 * commit is there whole or not at all, and a test can stop the phone between any two of them.
 */
export class MemoryStore implements LocalStore {
  private tables: Tables;

  /** Creates an empty store, or one from what another one held. */
  constructor(dump?: string) {
    this.tables = dump === undefined ? emptyTables() : (JSON.parse(dump) as Tables);
  }

  /** Everything the store holds as text: what a restart finds, and where a test looks for a word. */
  dump(): string {
    return JSON.stringify(this.tables);
  }

  meta(): Promise<SyncMeta> {
    return Promise.resolve(copy(this.tables.meta));
  }

  groups(): Promise<LocalGroup[]> {
    return Promise.resolve(copy(Object.values(this.tables.groups)));
  }

  group(id: string): Promise<LocalGroup | null> {
    return Promise.resolve(copy(this.tables.groups[id] ?? null));
  }

  seats(g: string): Promise<SeatView[]> {
    return Promise.resolve(copy(this.tables.seats[g] ?? []));
  }

  entity(g: string, id: string): Promise<LocalEntity | null> {
    return Promise.resolve(copy(this.tables.entities[g]?.[id] ?? null));
  }

  entities(g: string): Promise<LocalEntity[]> {
    return Promise.resolve(copy(Object.values(this.tables.entities[g] ?? {})));
  }

  ops(g: string, o: { before?: number; limit: number }): Promise<OpRecord[]> {
    const { before = Number.POSITIVE_INFINITY, limit } = o;
    const rows = Object.values(this.tables.ops[g] ?? {}).filter(({ seq }) => seq < before);
    return Promise.resolve(copy(rows.sort((a, b) => b.seq - a.seq).slice(0, limit)));
  }

  opsOf(g: string, entityId: string): Promise<OpRecord[]> {
    const rows = Object.values(this.tables.ops[g] ?? {}).filter((op) => op.entity_id === entityId);
    return Promise.resolve(copy(rows.sort((a, b) => a.seq - b.seq)));
  }

  outbox(): Promise<OutboxItem[]> {
    return Promise.resolve(copy(Object.values(this.tables.outbox).sort((a, b) => a.n - b.n)));
  }

  events({ limit }: { limit: number }): Promise<AccountEvent[]> {
    const all = Object.values(this.tables.events).sort((a, b) => b.seq - a.seq);
    return Promise.resolve(copy(all.slice(0, limit)));
  }

  /** Without a pause between reading and writing, so that no other commit comes in between. */
  async commit(c: Commit): Promise<void> {
    const change = copy(c);
    let tables = copy(this.tables);
    if (change.wipe !== undefined) {
      const { outbox } = tables;
      tables = { ...emptyTables(), ...(change.wipe === 'keepOutbox' ? { outbox } : {}) };
    }
    applyDrops(tables, change);
    applyPuts(tables, change);
    tables.meta = { ...tables.meta, ...change.meta };
    this.tables = tables;
  }
}

/** A lock in memory: the tabs of one phone in a test share one. */
export class MemoryLock implements Lock {
  /** For each name that is held, the promise of the last one in line. */
  private readonly lines = new Map<string, Promise<unknown>>();

  async run<T>(
    name: string,
    fn: () => Promise<T>,
    o: { ifFree?: boolean } = {},
  ): Promise<T | 'taken'> {
    const before = this.lines.get(name);
    if (before !== undefined && o.ifFree === true) return 'taken';
    const mine = (before ?? Promise.resolve()).then(fn);
    const settled = mine.catch(() => undefined);
    this.lines.set(name, settled);
    try {
      return await mine;
    } finally {
      if (this.lines.get(name) === settled) this.lines.delete(name);
    }
  }
}
