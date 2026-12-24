import { expect, it } from 'vitest';
import { InternalError } from '../../src/write/internal';
import { decodeBase64, encodeBase64 } from '../../src/ports/base64';
import { photo, sameBytes } from '../helpers/receipts';

it('writes the base64 every other tool reads, with + and / and padding', () => {
  expect(encodeBase64(Uint8Array.of(0xfb, 0xff, 0xfe, 0x01))).toBe('+//+AQ==');
  expect(encodeBase64(new Uint8Array())).toBe('');
  expect(decodeBase64('+//+AQ==')).toEqual(Uint8Array.of(0xfb, 0xff, 0xfe, 0x01));
});

it.each([1, 2, 3, 67_499, 67_500])('gives back %i bytes as they were', (length) => {
  const bytes = photo(length);
  const text = encodeBase64(bytes);
  expect(text).toHaveLength(4 * Math.ceil(length / 3));
  expect(sameBytes(decodeBase64(text), bytes)).toBe(true);
});

it('refuses a text that is not base64', () => {
  expect(() => decodeBase64('a*b=')).toThrow(new InternalError('base64'));
});
