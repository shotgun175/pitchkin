import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { epochBump } from '../src/epoch';
import { addGroups, sql } from './ledger';

describe('epochBump', () => {
  it('moves only the groups whose head went back, and never lowers an epoch', async () => {
    await addGroups('a', 'b', 'c', 'd', 'e');
    const heads = { a: 10, b: 15, c: 30, d: 40, e: 50 };
    for (const [id, head] of Object.entries(heads))
      await sql('UPDATE groups SET head_seq = ?2, epoch = 3 WHERE id = ?1', id, head);
    const before = [
      { g: 'a', h: 10, ep: 3 },
      { g: 'b', h: 20, ep: 3 },
      { g: 'c', h: 30, ep: 3 },
      { g: 'd', h: 40, ep: 7 },
      { g: 'e', h: 50 },
      { g: 'gone', h: 60, ep: 3 },
    ];
    await env.LEDGER.prepare(epochBump).bind(JSON.stringify(before), 1_792_022_400_000).run();
    expect((await sql('SELECT id, epoch FROM groups ORDER BY id')).results).toEqual([
      { id: 'a', epoch: 3 },
      { id: 'b', epoch: 1_792_022_400_000 },
      { id: 'c', epoch: 3 },
      { id: 'd', epoch: 7 },
      { id: 'e', epoch: 3 },
    ]);
  });

  it('moves a group that was not there before the restore, because it was erased since', async () => {
    await addGroups('erased', 'kept');
    await sql("UPDATE groups SET head_seq = 5, epoch = 3 WHERE id IN ('erased', 'kept')");
    const before = JSON.stringify([{ g: 'kept', h: 5, ep: 3 }]);
    await env.LEDGER.prepare(epochBump).bind(before, 1_792_022_400_000).run();
    const after = await sql(
      "SELECT id, epoch FROM groups WHERE id IN ('erased', 'kept') ORDER BY id",
    );
    expect(after.results).toEqual([
      { id: 'erased', epoch: 1_792_022_400_000 },
      { id: 'kept', epoch: 3 },
    ]);
  });
});
