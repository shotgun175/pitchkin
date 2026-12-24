import type { PasskeyOptions, PasskeyVerify, SessionReply, SignupReply } from '@pitchkin/engine';
import {
  browserSupportsWebAuthn,
  browserSupportsWebAuthnAutofill,
  startAuthentication,
  startRegistration,
  WebAuthnAbortService,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';
import { i18n } from '../i18n/index.svelte';
import { askInside, call, isLost, type Api, type Refusal, type Trouble, type Way } from './api';
import { whileUnseen, type CodesSettings } from './codes';
import { problemIn, problemOf, type AuthCode, type Problem } from './errors';

/** Why a passkey did not work: what the server said, or the prompt of the browser. */
export type PasskeyCode = Trouble | 'cancelled' | 'unsupported' | 'already';
/**
 * The answer to a passkey. `problem` is null when there is nothing to say, as after a person closed the
 * prompt. With `unsure` it may have worked, though its answer was lost.
 */
export type PasskeyAnswer<T> =
  | { ok: true; body: T }
  | { ok: false; code: PasskeyCode; unsure: boolean; problem: Problem | null };

type Failed = Extract<PasskeyAnswer<never>, { ok: false }>;
/** One use of a passkey. */
type Ceremony<T> = {
  purpose: PasskeyOptions['purpose'];
  /** What goes along with both requests, and with the second one only. */
  both?: Pick<PasskeyOptions, 'invite'>;
  last?: Pick<PasskeyVerify, 'displayName' | 'label'>;
  /** Opens the prompt of the browser. */
  prompt: (options: unknown) => Promise<object>;
  /** The text for an answer that was lost. */
  lost: AuthCode;
  /** What surrounds the last request. */
  around?: (send: () => Promise<Api<T>>) => Promise<Api<T>>;
};

/** What the errors of the prompt mean. Everything else is a passkey that did not work. */
const PROMPT: Readonly<Record<string, PasskeyCode>> = {
  // The person closed it or let it wait too long; or another use of a passkey took its place.
  NotAllowedError: 'cancelled',
  AbortError: 'cancelled',
  InvalidStateError: 'already',
  NotSupportedError: 'unsupported',
  SecurityError: 'unsupported',
  ConstraintError: 'unsupported',
};

const failed = (code: Exclude<PasskeyCode, 'cancelled'>): Failed => ({
  ok: false,
  code,
  unsure: false,
  problem: problemOf(code),
});
const CANCELLED: Failed = { ok: false, code: 'cancelled', unsure: false, problem: null };

/** The number of the last use of a passkey; a browser has one prompt, and the last one gets it. */
let latest = 0;

/** Ends whatever waits for a passkey, and says who comes now. */
function next(): number {
  WebAuthnAbortService.cancelCeremony();
  latest += 1;
  return latest;
}

/** Ends whatever waits for a passkey, as when the person leaves the page. */
export function endPasskeys(): void {
  next();
}

/** Asks for the options, opens the prompt, and sends what it gave inside the app's one way in. */
async function run<T extends SessionReply>(
  { purpose, both = {}, last = {}, prompt, lost, around = (send) => send() }: Ceremony<T>,
  { enter }: Way,
  mine: number,
): Promise<PasskeyAnswer<T>> {
  const options = await call<{ options: unknown }>('POST', '/api/auth/passkey/options', {
    purpose,
    ...both,
  });
  if (mine !== latest) return CANCELLED;
  if (!options.ok) return refused(options);
  let response: object;
  try {
    response = await prompt(options.body.options);
  } catch (e) {
    const code = PROMPT[e instanceof Error ? e.name : ''] ?? 'passkey_invalid';
    return code === 'cancelled' ? CANCELLED : failed(code);
  }
  if (mine !== latest) return CANCELLED;
  const body = { purpose, response, ...both, ...last, locale: i18n.locale };
  const answer = await askInside(enter, () =>
    around(() => call<T>('POST', '/api/auth/passkey/verify', body)),
  );
  return answer.ok ? answer : refused(answer, lost);
}

/** Says what a refusal means; `lost` is the text for when the request may have done its work. */
function refused(answer: Refusal, lost?: AuthCode): Failed {
  const unsure = lost !== undefined && isLost(answer.code);
  return {
    ok: false,
    code: answer.code,
    unsure,
    problem: unsure ? problemOf(lost) : problemIn(answer),
  };
}

/**
 * Signs in with a passkey.
 *
 * @param o With `autofill` the browser offers the passkeys below the field for the email, and nothing is
 *   said until the person picks one. A tap on a button takes its place.
 * @param way What it needs of the app.
 */
export async function passkeySignIn(
  { autofill }: { autofill: boolean },
  way: Way,
): Promise<PasskeyAnswer<SessionReply>> {
  const mine = next();
  if (!browserSupportsWebAuthn())
    return autofill ? quiet(failed('unsupported')) : failed('unsupported');
  if (autofill && !(await browserSupportsWebAuthnAutofill())) return quiet(failed('unsupported'));
  if (mine !== latest) return CANCELLED;
  let isPicked = false;
  const ask = (useBrowserAutofill: boolean): Promise<PasskeyAnswer<SessionReply>> =>
    run<SessionReply>(
      {
        purpose: 'signin',
        prompt: async (options) => {
          const optionsJSON = options as PublicKeyCredentialRequestOptionsJSON;
          const response = await startAuthentication({ optionsJSON, useBrowserAutofill });
          isPicked = true;
          return response;
        },
        lost: 'signin_unsure',
      },
      way,
      mine,
    );
  const answer = await ask(autofill);
  if (answer.ok) return answer;
  // The options live for five minutes, and below a field they wait for longer than that. Nothing was used
  // up, so the person need not hear of it.
  if (answer.code === 'challenge_invalid' && mine === latest) return ask(false);
  return autofill && !isPicked ? quiet(answer) : answer;
}

/** The same without a word, for what the person did not ask for. */
const quiet = (answer: Failed): Failed => ({ ...answer, problem: null });

/** Makes a passkey. */
const make = async (options: unknown): Promise<object> =>
  startRegistration({ optionsJSON: options as PublicKeyCredentialCreationOptionsJSON });

/**
 * Signs up with a passkey. When the answer is lost, the account may be there with nobody having seen its
 * recovery codes; `unsure` then says so, and the person signs in with the passkey they just made.
 *
 * @param invite The invite of the link.
 * @param name The name for the account.
 * @param way What it needs of the app.
 */
export async function passkeySignUp(
  invite: { id: string; secret: string },
  name: string,
  way: Way & { settings: () => CodesSettings },
): Promise<PasskeyAnswer<SignupReply>> {
  const mine = next();
  if (!browserSupportsWebAuthn()) return failed('unsupported');
  // Without an answer of the store the last request is not sent either.
  const before = await way.settings().all().catch(() => null);
  const answer = await run<SignupReply>(
    {
      purpose: 'signup',
      both: { invite },
      last: { displayName: name },
      prompt: make,
      lost: 'signup_unsure',
      around: (send) => whileUnseen(way.settings(), { by: 'passkey', invite: invite.id }, send),
    },
    way,
    mine,
  );
  // The sign-up whose answer was lost may be the one that used the invite.
  return !answer.ok && answer.code === 'invite_invalid' && before?.codesUnseen.some((one) => one.invite === invite.id) === true
    ? { ...answer, unsure: true, problem: problemOf('signup_unsure') }
    : answer;
}

/**
 * Adds a passkey to the account that is signed in. The server wants a sign-in of the last minutes for it,
 * and answers `fresh_signin_required` otherwise.
 *
 * @param label The name of the passkey, such as the phone it is on.
 * @param way What it needs of the app.
 */
export async function passkeyAdd(
  label: string,
  way: Way,
): Promise<PasskeyAnswer<SessionReply>> {
  const mine = next();
  if (!browserSupportsWebAuthn()) return failed('unsupported');
  return run<SessionReply>(
    { purpose: 'add', last: { label }, prompt: make, lost: 'add_unsure' },
    way,
    mine,
  );
}

/** Says whether this device itself can keep a passkey, as with a face, a finger or a PIN. */
export async function hasPlatformPasskey(): Promise<boolean> {
  if (!browserSupportsWebAuthn()) return false;
  // Older browsers have neither of the two.
  const can: Partial<typeof PublicKeyCredential> = PublicKeyCredential;
  const asked = await can.getClientCapabilities?.().catch(() => null);
  const says = asked?.['userVerifyingPlatformAuthenticator'];
  if (says !== undefined) return says;
  return (await can.isUserVerifyingPlatformAuthenticatorAvailable?.().catch(() => false)) ?? false;
}
