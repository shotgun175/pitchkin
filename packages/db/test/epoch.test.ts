import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { epochBump } from '../src/epoch';
import { addGroups, sql } from './ledger';

const NOW = 1_792_022_400_000;

/** Gives groups an epoch, runs the statement, and says which epoch each of them has then. */
async function bump(epochs: Record<string, number>, before: object[], now = NOW) {
  await addGroups(...Object.keys(epochs));
  for (const [id, epoch] of Object.entries(epochs))
    await sql('UPDATE groups SET epoch = ?2 WHERE id = ?1', id, epoch);
  await env.LEDGER.prepare(epochBump).bind(JSON.stringify(before), now).run();
  const { results } = await sql('SELECT id, epoch FROM groups ORDER BY id');
  const after = results.map(({ id, epoch }): [string, unknown] => [String(id), epoch]);
  return Object.fromEntries(after.filter(([id]) => id in epochs));
}

describe('epochBump', () => {
  it('moves every group but those that are the same in both copies', async () => {
    const before = [
      { g: 'a', ep: 3 },
      { g: 'b', ep: 3, same: 1 },
      { g: 'c', ep: 7, same: 1 },
      { g: 'd', ep: 2, same: 1 },
      { g: 'e', ep: 3, same: 0 },
      { g: 'gone', ep: 3 },
    ];
    // One that is the same keeps the larger epoch, which no phone has with anything else in it.
    expect(await bump({ a: 3, b: 3, c: 3, d: 3, e: 3 }, before)).toEqual({
      ...{ a: NOW, b: 3, c: 7, d: 3, e: NOW },
    });
  });

  it('moves a group that was not there before the restore, because it was erased since', async () => {
    const before = [{ g: 'kept', ep: 3, same: 1 }];
    expect(await bump({ erased: 3, kept: 3 }, before)).toEqual({ erased: NOW, kept: 3 });
  });

  it('goes above both copies when the clock went back', async () => {
    const [low, high] = [NOW + 10, NOW + 20];
    const before = [{ g: 'f', ep: high }, { g: 'h', ep: low }, { g: 'i' }];
    expect(await bump({ f: low, h: high, i: high, j: high }, before)).toEqual({
      ...{ f: high + 1, h: high + 1, i: high + 1, j: high + 1 },
    });
  });
});
