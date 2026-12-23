import { describe, expect, it } from 'vitest';
import { seededRng, TEST_EPOCH, testClock } from '../src/rng';

describe('seededRng (spec 12.11)', () => {
  it('gives the same bytes for the same seed, and fills the buffer it is given', () => {
    const buffer = new Uint8Array(4);
    expect(seededRng(1).fill(buffer)).toBe(buffer);
    expect([...buffer]).toEqual([243, 201, 235, 253]);
    expect([...seededRng(1).fill(new Uint8Array(4))]).toEqual([243, 201, 235, 253]);
  });

  it('moves on between calls and differs between seeds', () => {
    const rng = seededRng(7);
    expect([...rng.fill(new Uint8Array(4))]).toEqual([44, 18, 94, 150]);
    expect([...rng.fill(new Uint8Array(4))]).toEqual([231, 244, 149, 171]);
  });
});

describe('testClock', () => {
  it('reads the same time until it is advanced', () => {
    const clock = testClock(TEST_EPOCH);
    expect(clock.now()).toBe(1_792_022_400_000);
    expect(clock.now()).toBe(TEST_EPOCH);
    clock.advance(1500);
    expect(clock.now()).toBe(TEST_EPOCH + 1500);
  });
});
