import { env } from 'cloudflare:workers';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { expect } from 'vitest';
import { JOBS } from '../../src/jobs/registry';
import type { BlobStores } from '../../src/ports/blob-store';
import { apply, visitor, type Who } from './apply';
import { dumpAll } from './db';
import { MINUTE, QUIET, runAt, type Ran } from './jobs';
import { BO, CY, DAY, newId, run, shared } from './join';
import { bill, puts, seatNo } from './plan';
import { fill } from './sync';
import { makeInvite } from './world';

/** A minute at which a group that was deleted at the start of the tests is over its 90 days. */
export const OVER = QUIET + 90 * DAY;

/**
 * Receipt stores that hold how many parts each file of each owner has; a slot that was not given has
 * none. Two owners may have files of one id.
 */
export function fakeBlobs(...slots: number[]) {
  type Held = { owner: string; id: string; parts: number };
  const held = new Map(slots.map((slot): [number, Held[]] => [slot, []]));
  const removed: string[][] = [];
  const blobs: BlobStores = (slot) => {
    const files = held.get(slot);
    if (files === undefined) return null;
    return {
      put: (owner, id) => Promise.resolve(files.push({ owner, id, parts: 1 })),
      get: () => Promise.resolve(null),
      remove: (owner, ids) => {
        removed.push([...ids]);
        const gone = files.filter((file) => file.owner === owner && ids.includes(file.id));
        for (const file of gone) files.splice(files.indexOf(file), 1);
        return Promise.resolve(gone.reduce((sum, { parts }) => sum + parts, 0));
      },
    };
  };
  /** The files that still have parts. */
  const left = (): string[] =>
    [...held.values()].flatMap((files) => files.map(({ id }) => id)).sort();
  const hold = (slot: number, owner: string, id: string, parts: number): void => {
    held.get(slot)?.push({ owner, id, parts });
  };
  return { blobs, removed, left, hold };
}

/** Adds a file of a group, a stub without bytes unless it has a slot. */
export async function addFile(g: string, slot: number | null = null): Promise<string> {
  const id = newId();
  const status = slot === null ? 'purged' : 'ready';
  await run(
    'INSERT INTO files (owner_id, id, status, slot, parts) VALUES (?1, ?2, ?3, ?4, 2)',
    g,
    id,
    status,
    slot,
  );
  return id;
}

/** A name of a group with a phone that has it as a guest. */
export async function guest(g: string, seat = BO, endpoint: string | null = null): Promise<Who> {
  const who = await visitor(g, seat);
  if (endpoint !== null)
    await run(
      "UPDATE devices SET push_endpoint = ?2, push_p256dh = 'key', push_auth = 'auth' WHERE id = ?1",
      who.device,
      endpoint,
    );
  return who;
}

/** Everything that may name a group outside its own rows: a contact, an invite, a counter and a job. */
export async function mentions(g: string, account: string): Promise<void> {
  const contact = newId();
  await run(
    "INSERT INTO contacts (account_id, id, name, created_at, updated_at) VALUES (?1, ?2, 'Bo', 1, 1)",
    account,
    contact,
  );
  await run(
    'INSERT INTO contact_seats (account_id, group_id, seat_id, contact_id, created_at) VALUES (?1, ?2, ?3, ?4, 1)',
    account,
    g,
    BO,
    contact,
  );
  await makeInvite(account, { group: g, seat: CY });
  for (const bucket of [
    `join:${g}:0`,
    `newjoin:${g}:2`,
    `reset_watch:${g}`,
    `rejoin:${g}:some-device`,
    `bootstrap:${g}:some-device`,
  ])
    await run(
      'INSERT INTO counters (bucket, window_start, n, expires_at) VALUES (?1, 5, 1, ?2)',
      bucket,
      OVER + DAY,
    );
  await run(
    "INSERT INTO jobs (id, kind, due_at, group_id, created_at) VALUES (?1, 'later', ?2, ?3, 1)",
    `later:${newId()}`,
    OVER + DAY,
    g,
  );
}

/** A small group with a bill, two files and everything that may name it. */
export async function small(hold?: ReturnType<typeof fakeBlobs>): Promise<{ g: string; ana: Who }> {
  const { g, ana } = await shared();
  const e = newId();
  await apply(ana, [puts(e, 0, bill(e, [seatNo(0), BO]), { g })]);
  await guest(g);
  await mentions(g, ana.account ?? '');
  await addFile(g);
  if (hold !== undefined) hold.hold(0, g, await addFile(g, 0), 2);
  return { g, ana };
}

/** Each copies the rows of group ?1 in one table for group ?2. */
const COPIES = [
  `INSERT INTO groups (id, kind, name, head_seq, rev, last_seq, balances, link_secret, link_epoch, created_at,
      last_activity_at)
    SELECT ?2, kind, name, head_seq, rev, last_seq, balances, link_secret, link_epoch, created_at,
      last_activity_at
    FROM groups WHERE id = ?1`,
  `INSERT INTO seats (group_id, id, name, account_id, status, rev, last_seq, created_seq, created_op_id,
      created_at)
    SELECT ?2, id, name, account_id, status, rev, last_seq, created_seq, created_op_id, created_at
    FROM seats WHERE group_id = ?1`,
  `INSERT INTO entities (group_id, id, kind, rev, last_seq, last_op_id, created_seq, updated_at)
    SELECT ?2, id, kind, rev, last_seq, last_op_id, created_seq, updated_at
    FROM entities WHERE group_id = ?1`,
  `INSERT INTO ops (group_id, seq, op_id, kind, entity_kind, entity_id, rev, prev_seq, actor_kind, state,
      created_at)
    SELECT ?2, seq, op_id, kind, entity_kind, CASE entity_id WHEN ?1 THEN ?2 ELSE entity_id END, rev,
      prev_seq, actor_kind, state, created_at
    FROM ops WHERE group_id = ?1`,
  `INSERT INTO guest_grants (device_id, group_id, seat_id, link_epoch, created_at)
    SELECT device_id, ?2, seat_id, link_epoch, created_at
    FROM guest_grants WHERE group_id = ?1`,
  `INSERT INTO contact_seats (account_id, group_id, seat_id, contact_id, created_at)
    SELECT account_id, ?2, seat_id, contact_id, created_at
    FROM contact_seats WHERE group_id = ?1`,
  `INSERT INTO files (owner_id, id, status, slot, parts)
    SELECT ?2, id, status, slot, parts
    FROM files WHERE owner_id = ?1`,
];

/**
 * A copy of a group under an id of its own, with the same names, bills, ops, phones and files: only the
 * id of the group tells their rows apart. It also gets what may name a group from outside.
 */
export async function twinOf(g: string, account: string): Promise<string> {
  const twin = newId();
  for (const copy of COPIES) await run(copy, g, twin);
  await makeInvite(account, { group: twin, seat: CY });
  for (const bucket of [
    `join:${twin}:0`,
    `newjoin:${twin}:2`,
    `reset_watch:${twin}`,
    `rejoin:${twin}:d`,
    `bootstrap:${twin}:d`,
  ])
    await run(
      'INSERT INTO counters (bucket, window_start, n, expires_at) VALUES (?1, 5, 1, ?2)',
      bucket,
      OVER + DAY,
    );
  await run(
    "INSERT INTO jobs (id, kind, due_at, group_id, created_at) VALUES (?1, 'later', ?2, ?3, 1)",
    `later:${twin}`,
    OVER + DAY,
    twin,
  );
  return twin;
}

/** Every row that names a group or its phones, by table. */
export async function rowsOfGroup(g: string): Promise<Record<string, unknown[]>> {
  const dump = await dumpAll();
  const phones = new Set(
    dump.guest_grants.filter((row) => row['group_id'] === g).map((row) => row['device_id']),
  );
  return Object.fromEntries(
    Object.entries(dump).map(([table, rows]) => [
      table,
      rows.filter((row) => JSON.stringify(row).includes(g) || phones.has(row['id'])),
    ]),
  );
}

/** Gives a group ops up to a number and that many bills and comments. */
export async function grow(g: string, ops: number, entities: number): Promise<void> {
  await fill(g, ops);
  await env.LEDGER.prepare(
    `INSERT INTO entities (group_id, id, kind, rev, last_seq, last_op_id, created_seq, updated_at)
    SELECT group_id, op_id, 'comment', 1, seq, op_id, seq, ?3 FROM ops
    WHERE group_id = ?1 AND entity_kind = 'comment' ORDER BY seq LIMIT ?2`,
  )
    .bind(g, entities, TEST_EPOCH)
    .run();
}

/** The tables that hold the id of a group, but for the history of accounts. */
export async function tablesWith(g: string): Promise<string[]> {
  return Object.entries(await dumpAll())
    .filter(([name, rows]) => name !== 'account_events' && JSON.stringify(rows).includes(g))
    .map(([name]) => name);
}

/** Runs the dispatcher each minute from a time until a run has nothing to do; it must come to that. */
export async function runOut(
  from: number,
  parts: Parameters<typeof runAt>[2] = {},
): Promise<Ran[]> {
  const runs: Ran[] = [];
  for (let i = 0; i < 20; i += 1) {
    const line = await runAt(from + i * MINUTE, JOBS, parts);
    if (line.jobs.length === 0) return runs;
    runs.push(line);
  }
  expect(runs).toEqual('fewer');
  return runs;
}
