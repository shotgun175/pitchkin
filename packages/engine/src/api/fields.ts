import * as v from 'valibot';

/** Bytes as text: base64url without padding. */
export type ByteText = string;

/** Text of one exact shape, such as a secret; every failure of the shape answers invalid. */
export function shaped(pattern: RegExp) {
  return v.pipe(v.string('type'), v.regex(pattern, 'invalid'));
}

/** Text of 1 to max characters that only its reader checks further, such as a token or a code. */
export function opaque(max: number) {
  return v.pipe(v.string('type'), v.minLength(1, 'empty'), v.maxLength(max, 'too_long'));
}

/** The secret in a group's link: 22 base64url characters. */
export const linkSecret = shaped(/^[A-Za-z0-9_-]{22}$/);

/** The longest language tag taken, in characters. */
const MAX_LOCALE = 20;

/** A language tag such as en, en-US or the test language en-XA. */
export const locale = v.pipe(
  v.string('type'),
  v.maxLength(MAX_LOCALE, 'too_long'),
  v.regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/, 'invalid'),
);
