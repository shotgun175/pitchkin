import { describe, expect, it } from 'vitest';
import { fnv1a32, rotationStart, uuidBytes } from '../../src/money/rotation';

const E1 = '0199f2a0-0000-7000-8000-000000000001';
const E2 = '0199f2a0-0000-7000-8000-000000000002';
const E3 = '0199f2a0-0000-7000-8000-000000000003';
const E5 = '0199f2a0-0000-7000-8000-000000000005';

describe('uuidBytes', () => {
  it('reads the 16 bytes of a canonical lower-case id', () => {
    expect([...uuidBytes(E1)]).toEqual([
      0x01, 0x99, 0xf2, 0xa0, 0, 0, 0x70, 0, 0x80, 0, 0, 0, 0, 0, 0, 0x01,
    ]);
  });

  it('refuses upper case, missing hyphens and other lengths', () => {
    for (const id of [
      '0199F2A0-0000-7000-8000-000000000001',
      '0199f2a00000700080000000000000001',
      's000000001',
      '',
    ]) {
      expect(() => uuidBytes(id), id).toThrow('bad_id');
    }
  });
});

describe('fnv1a32 (spec 7.7, T7)', () => {
  it('matches the published FNV-1a 32-bit values', () => {
    const ascii = (text: string): Uint8Array => Uint8Array.from(text, (char) => char.charCodeAt(0));
    expect(fnv1a32(new Uint8Array(0))).toBe(0x811c9dc5);
    expect(fnv1a32(ascii('a'))).toBe(0xe40c292c);
    expect(fnv1a32(ascii('foobar'))).toBe(0xbf9cf968);
  });

  it('hashes the golden cases entity ids to the values their hand arithmetic uses', () => {
    expect(fnv1a32(uuidBytes(E1))).toBe(0x01eaee32);
    expect(fnv1a32(uuidBytes(E2))).toBe(0x00eaec9f);
    expect(fnv1a32(uuidBytes(E3))).toBe(0xffeaeb0c);
    expect(fnv1a32(uuidBytes(E5))).toBe(0xfdeae7e6);
  });
});

describe('rotationStart', () => {
  it('is the hash of the entity id mod n', () => {
    expect(rotationStart(E1, 3)).toBe(1);
    expect(rotationStart(E2, 3)).toBe(2);
    expect(rotationStart(E5, 3)).toBe(0);
    expect(rotationStart(E1, 4)).toBe(2);
    expect(rotationStart(E2, 4)).toBe(3);
    expect(rotationStart(E3, 4)).toBe(0);
    expect(rotationStart(E1, 1)).toBe(0);
  });

  it('refuses a rotation over no seats or a fractional count', () => {
    expect(() => rotationStart(E1, 0)).toThrow('no_seats');
    expect(() => rotationStart(E1, 1.5)).toThrow('no_seats');
  });
});
