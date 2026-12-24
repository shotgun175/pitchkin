import * as v from 'valibot';
import { jsonObject, text } from '../schemas/common';
import { LIMITS } from '../text/normalize';
import { locale, opaque, shaped } from './fields';
import type { Me } from './sync';

/** The longest ID token and recovery code taken, in characters. */
const MAX_TOKEN = 4_096;
const MAX_CODE = 40;

/** A Firebase ID token, which the Worker verifies. */
const idToken = opaque(MAX_TOKEN);

/**
 * An email address, checked only as far as Pitchkin needs: at most 254 characters, one "@" with text
 * on both sides, and no white space, control character or half of a surrogate pair.
 */
const email = v.pipe(
  v.string('type'),
  v.maxLength(254, 'too_long'),
  v.regex(/^[^@\s\p{Cc}\p{Cs}]+@[^@\s\p{Cc}\p{Cs}]+$/u, 'invalid'),
);

/** An invite as its link carries it; "owner" is the id of the invite that starts an environment. */
const invite = v.strictObject(
  { id: shaped(/^(owner|[A-Za-z0-9_-]{22})$/), secret: shaped(/^[A-Za-z0-9_-]{43}$/) },
  'type',
);

/** The name an account shows. */
const displayName = text('line', LIMITS.displayName);

/** What a passkey ceremony is for. */
const purpose = v.picklist(['signup', 'signin', 'add', 'fresh'], 'enum');

/** Signing in with a password: the body of POST /api/auth/signin. */
export const SigninSchema = v.strictObject({ idToken, locale }, 'type');
/** A sign-in's body. */
export type Signin = v.InferOutput<typeof SigninSchema>;

/** Signing up with a password and an invite. */
export const SignupSchema = v.strictObject({ invite, idToken, displayName, locale }, 'type');
/** A sign-up's body. */
export type Signup = v.InferOutput<typeof SignupSchema>;

/** Proving the password again before a sensitive step. */
export const FreshSchema = v.strictObject({ idToken }, 'type');
/** A fresh sign-in's body. */
export type Fresh = v.InferOutput<typeof FreshSchema>;

/** Telling the Worker that the password was changed. */
export const PasswordChangedSchema = v.strictObject({ idToken }, 'type');
/** A password change's body. */
export type PasswordChanged = v.InferOutput<typeof PasswordChangedSchema>;

/** Asking for a password reset email. */
export const ResetSchema = v.strictObject({ email, locale }, 'type');
/** A reset request's body. */
export type Reset = v.InferOutput<typeof ResetSchema>;

/** Signing in with a recovery code, dashes and spaces as typed. */
export const RecoverySchema = v.strictObject({ code: opaque(MAX_CODE), locale }, 'type');
/** A recovery sign-in's body. */
export type Recovery = v.InferOutput<typeof RecoverySchema>;

/** Asking for the breached passwords whose SHA-1 starts with five characters. */
export const PwnedRangeSchema = v.strictObject({ prefix: shaped(/^[0-9A-Fa-f]{5}$/) }, 'type');
/** A breached-password lookup's body. */
export type PwnedRange = v.InferOutput<typeof PwnedRangeSchema>;

/** Starting a passkey ceremony. */
export const PasskeyOptionsSchema = v.strictObject(
  { purpose, invite: v.exactOptional(invite) },
  'type',
);
/** The body that starts a passkey ceremony. */
export type PasskeyOptions = v.InferOutput<typeof PasskeyOptionsSchema>;

/** Finishing a passkey ceremony; the passkey library checks the browser's response itself. */
export const PasskeyVerifySchema = v.strictObject(
  {
    purpose,
    response: jsonObject,
    invite: v.exactOptional(invite),
    displayName: v.exactOptional(displayName),
    label: v.exactOptional(text('line', LIMITS.passkeyLabel)),
    locale,
  },
  'type',
);
/** The body that finishes a passkey ceremony. */
export type PasskeyVerify = v.InferOutput<typeof PasskeyVerifySchema>;

/** Asking what an invite link is worth. */
export const InviteCheckSchema = invite;
/** An invite check's body. */
export type InviteCheckBody = v.InferOutput<typeof InviteCheckSchema>;

/** A signed-in session: the account, that its sign-in counts as fresh, and who the phone is since then. */
export type SessionReply = { account: { id: string; name: string }; fresh: true; me: Me };

/** A new account's session and its recovery codes, shown once. */
export type SignupReply = SessionReply & { codes: string[] };

/** What an invite is worth, and the name and group it is for when it is bound to one. */
export type InviteCheckReply = {
  state: 'valid' | 'expired' | 'used' | 'revoked';
  seat?: string;
  group?: string;
};
