import { beforeAll, describe, expect, it } from 'vitest';
import type { OpRow } from '../src/rows';
import { addGroups, addOps, read } from './ledger';

/** The seqs from one to another. */
const seqs = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe('pull', () => {
  beforeAll(async () => {
    await addGroups('a', 'b', 'c');
    await addOps('a', 1, 10);
    await addOps('b', 1, 3);
    await addOps('c', 1, 400);
  });

  it('fills a page group by group in the order given, without a gap', async () => {
    const list = [
      { g: 'c', lo: 0, hi: 400 },
      { g: 'b', lo: 2, hi: 3 },
      { g: 'a', lo: 5, hi: 10 },
    ];
    const page = await read<OpRow>('pull', list, 300, 1_000_000);
    expect(page.map((row) => row.group_id)).toEqual(Array(300).fill('c'));
    expect(page.map((row) => row.seq)).toEqual(seqs(1, 300));

    const other = await read<OpRow>('pull', [list[2], list[1], list[0]], 300, 1_000_000);
    const of = (g: string): number[] =>
      other.filter((row) => row.group_id === g).map((row) => row.seq);
    expect(other.slice(0, 5).map((row) => row.group_id)).toEqual(Array(5).fill('a'));
    expect(of('a')).toEqual(seqs(6, 10));
    expect(of('b')).toEqual([3]);
    expect(of('c')).toEqual(seqs(1, 294));
  });

  it('compares seqs as numbers: 10 comes after 9', async () => {
    const page = await read<OpRow>('pull', [{ g: 'a', lo: 9, hi: 10 }], 300, 1_000_000);
    expect(page.map((row) => row.seq)).toEqual([10]);
  });

  it('stops at hi, below the head', async () => {
    const page = await read<OpRow>('pull', [{ g: 'c', lo: 2, hi: 12 }], 300, 1_000_000);
    expect(page.map((row) => row.seq)).toEqual(seqs(3, 12));
  });
});
