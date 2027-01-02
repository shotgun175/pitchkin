import { env } from 'cloudflare:workers';
import { HOT_STATEMENTS } from '@pitchkin/db';
import { TEST_EPOCH } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overrideDeps } from '../../src/deps';
import { CHILDREN, MENTIONS } from '../../src/jobs/purge-group';
import { apply } from '../helpers/apply';
import { op } from '../helpers/plan';
import { fakeBlobs, OVER, runOut, small, tablesWith } from '../helpers/purge';
import { emptyReceipts } from '../helpers/receipts';
import { emptyLedger } from '../helpers/signin';

// A group that was deleted is erased completely. The purge knows its tables by name, so a table that a
// later migration adds is one that it leaves behind, unless somebody thinks of it. This makes them.

/** The tables whose rows the purge deletes by its two lists. */
const ERASED: readonly string[] = [...CHILDREN, ...MENTIONS].map(([table]) => table);

/**
 * The other tables with a column that may hold the id of a group or of an account, and why the purge
 * needs no line in its lists for them. A group is erased whole or not at all: "it is small" is no reason.
 */
const OTHERWISE: Readonly<Record<string, string>> = {
  'LEDGER.jobs': 'dropMentions deletes the jobs about the group, through the index jobs_group',
  'RECEIPTS_1.blobs': 'dropParts deletes the parts of its files, before their rows in the ledger',
  'RECEIPTS_2.blobs': 'dropParts deletes the parts of its files, before their rows in the ledger',
  'LEDGER.account_events':
    'the history of an account: a payload names the group by its id alone, so that phones hear that it is gone, until sweep:retention',
  'LEDGER.auth_links': 'a login of an account, which says nothing of groups',
  'LEDGER.blocks': 'whom an account blocked, which says nothing of groups',
  'LEDGER.contacts': 'the address book of an account; what ties it to a group is in contact_seats',
  'LEDGER.devices':
    'a phone, which may be in other groups; its place in this one is in guest_grants',
  'LEDGER.passkeys': 'a passkey of an account, which says nothing of groups',
  'LEDGER.recovery_codes': 'a recovery code of an account, which says nothing of groups',
};

/** The databases that the Worker has, by the names of their bindings. */
const databases = (): [string, D1Database][] =>
  // A binding to a service has every method that it is asked for, so only the class tells them apart.
  Object.entries(env as unknown as Record<string, unknown>).filter(
    (binding): binding is [string, D1Database] =>
      (binding[1] as object | null)?.constructor.name === 'D1Database',
  );

/** The tables of a database with a column that may say to whom a row belongs. */
async function ownedTables(database: D1Database): Promise<string[]> {
  const { results } = await database
    .prepare(
      `SELECT DISTINCT t.name AS name FROM sqlite_master t JOIN pragma_table_xinfo(t.name) c
WHERE t.type = 'table' AND t.name NOT LIKE 'sqlite_%' AND t.name NOT LIKE '_cf_%'
  AND c.name IN ('group_id', 'owner_id', 'account_id') ORDER BY t.name`,
    )
    .all<{ name: string }>();
  return results.map(({ name }) => name);
}

beforeEach(async () => {
  await emptyLedger();
  await emptyReceipts();
});
afterEach(() => overrideDeps(null));

describe('the purge of a group, against the schema of today', () => {
  it('knows every table that may hold something of a group, in every database', async () => {
    const found: string[] = [];
    for (const [name, database] of databases())
      for (const table of await ownedTables(database)) found.push(`${name}.${table}`);
    expect(new Set(found.map((name) => name.split('.')[0]))).toEqual(
      new Set(['LEDGER', 'RECEIPTS_1', 'RECEIPTS_2']),
    );
    const known = [...ERASED.map((table) => `LEDGER.${table}`), ...Object.keys(OTHERWISE)];
    // A new table goes into CHILDREN or MENTIONS of src/jobs/purge-group.ts, or into OTHERWISE with a
    // reason that holds. "What is stored, and why" in handbook/testing.md says how.
    expect(found.sort()).toEqual(known.sort());
  });

  it('deletes from the tables that its lists name, and counts each that goes by its key', async () => {
    for (const [table, sql] of [...CHILDREN, ...MENTIONS.map(([name, , drop]) => [name, drop])])
      expect(sql).toMatch(new RegExp(`^DELETE FROM ${table} `));
    for (const [table, find] of MENTIONS) expect(find).toContain(` FROM ${table}`);
    const [counted] = await env.LEDGER.prepare(HOT_STATEMENTS.purgeLeft)
      .bind('g', 1)
      .raw({ columnNames: true });
    expect(counted?.sort()).toEqual(CHILDREN.map(([table]) => table as string).sort());
  });

  it('leaves no row in any of them', async () => {
    const store = fakeBlobs(0);
    const { g, ana } = await small(store);
    await apply(ana, [op('group.delete', { g, b: 1 })], { now: TEST_EPOCH });
    // A table without a row here would prove nothing: the helper has to make one.
    expect(await tablesWith(g)).toEqual(
      expect.arrayContaining([...ERASED, 'groups', 'jobs', 'counters']),
    );
    await runOut(OVER, { blobs: store.blobs });
    expect(await tablesWith(g)).toEqual([]);
    expect(store.left()).toEqual([]);
  });
});
