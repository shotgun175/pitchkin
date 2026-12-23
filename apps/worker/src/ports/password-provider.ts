import type { Config } from '../env';
import { EMULATOR_API, usesEmulator } from '../auth/emulator';
import { errorLine, type InternalCode, type Logger } from './logger';
import { systemSend, UpstreamError, type Send } from './upstream';

declare const __DEV_AUTH_EMULATOR__: boolean;

/** The service that keeps the passwords. */
export interface PasswordProvider {
  /**
   * When the password of a token's login last changed, in milliseconds. 'refused' when the service no
   * longer accepts the token, 'unavailable' when it did not say.
   */
  passwordUpdatedAt(token: string): Promise<{ at: number } | 'refused' | 'unavailable'>;
  /** Sends the email with which a password is reset. */
  sendReset(email: string, locale: string): Promise<'sent' | 'limited' | 'failed'>;
}

/** How long Google may take, in milliseconds. */
const TIMEOUT_MS = 5_000;

/** The errors with which Google says that a token is not good, or no longer. */
const TOKEN_REFUSALS: ReadonlySet<string> = new Set([
  'INVALID_ID_TOKEN',
  'TOKEN_EXPIRED',
  'CREDENTIAL_TOO_OLD_LOGIN_AGAIN',
  'USER_NOT_FOUND',
  'USER_DISABLED',
]);

/** Google's other known errors and what the log calls them. */
const KNOWN: ReadonlyMap<string, InternalCode> = new Map([
  ['QUOTA_EXCEEDED', 'google_quota'],
  ['RESET_PASSWORD_EXCEED_LIMIT', 'google_reset_limit'],
  ['TOO_MANY_ATTEMPTS_TRY_LATER', 'google_too_many'],
  ['API_KEY_INVALID', 'google_key_invalid'],
  ['API_KEY_HTTP_REFERRER_BLOCKED', 'google_referrer_blocked'],
  ['API_KEY_SERVICE_BLOCKED', 'google_service_blocked'],
]);
/** Those that mean no more for now. */
const LIMITS: ReadonlySet<InternalCode> = new Set<InternalCode>([
  'google_quota',
  'google_reset_limit',
  'google_too_many',
  'google_busy',
]);

/** Google's answer: its JSON, the error code of a refusal, or why there is neither. */
type Answer =
  | { data: Record<string, unknown> }
  | { refusal: string; code: InternalCode }
  | { code: InternalCode };

/** Says whether a value is an object of any fields. */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The error code of a refusal: the first word of its message, or the reason beside it. */
function errorCodes(data: unknown): string[] {
  const error = isRecord(data) ? data['error'] : null;
  if (!isRecord(error)) return [];
  const [, word = ''] = /^([A-Z][A-Z_]*)(?:$| :)/.exec(String(error['message'])) ?? [];
  const details: unknown[] = Array.isArray(error['details']) ? error['details'] : [];
  const reasons = details.map((detail) => (isRecord(detail) ? String(detail['reason']) : ''));
  return [...reasons, word];
}

/** The address of Google's Identity Toolkit, or of the emulator on the computer of whoever works on this. */
function baseOf(config: Config): { base: string; key: string } {
  if (__DEV_AUTH_EMULATOR__ && usesEmulator(config)) return EMULATOR_API;
  return {
    base: 'https://identitytoolkit.googleapis.com/v1/accounts:',
    key: config.firebaseApiKey,
  };
}

/**
 * Google's Identity Toolkit, called with the public web key. The key works only for the app's own
 * address, which the Referer names. Of Google's errors nothing but a fixed code is kept.
 */
export function identityToolkit(
  config: Config,
  log: Logger,
  send: Send = systemSend,
): PasswordProvider {
  /** Asks Google one thing. */
  const ask = async (
    method: 'lookup' | 'sendOobCode',
    body: object,
    headers: Record<string, string> = {},
  ): Promise<Answer> => {
    const { base, key } = baseOf(config);
    let status: number;
    let text: string;
    try {
      const answer = await send(`${base}${method}?key=${encodeURIComponent(key)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Referer: `${config.appOrigin}/`,
          ...headers,
        },
        body: JSON.stringify(body),
        // A redirect would carry the token to another address.
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      status = answer.status;
      text = await answer.text();
    } catch {
      return { code: 'google_unreachable' };
    }
    if (status === 429) return { code: 'google_busy' };
    if (status !== 200 && (status < 400 || status >= 500)) return { code: 'google_down' };
    let data: unknown = null;
    try {
      data = JSON.parse(text) as unknown;
    } catch {
      // The error quotes the text, so it goes no further.
    }
    if (status === 200) return isRecord(data) ? { data } : { code: 'google_answer' };
    const codes = errorCodes(data);
    const known = codes.find((code) => KNOWN.has(code)) ?? '';
    return { refusal: codes.at(-1) ?? '', code: KNOWN.get(known) ?? 'google_refused' };
  };
  const report = (code: InternalCode): void => log.error(errorLine('', new UpstreamError(code)));

  return {
    passwordUpdatedAt: async (idToken) => {
      const answer = await ask('lookup', { idToken });
      if ('data' in answer) {
        const { users } = answer.data;
        const [user]: unknown[] = Array.isArray(users) ? users : [];
        if (user === undefined) return 'refused';
        const at = isRecord(user) ? user['passwordUpdatedAt'] : null;
        if (typeof at === 'number' && at > 0 && Number.isSafeInteger(Math.floor(at)))
          return { at: Math.floor(at) };
        report('google_answer');
        return 'unavailable';
      }
      if ('refusal' in answer && TOKEN_REFUSALS.has(answer.refusal)) return 'refused';
      report(answer.code);
      return 'unavailable';
    },
    sendReset: async (email, locale) => {
      const answer = await ask(
        'sendOobCode',
        { requestType: 'PASSWORD_RESET', email },
        { 'X-Firebase-Locale': locale },
      );
      // For an address without a login there is nothing to send, and nothing went wrong.
      if ('data' in answer || ('refusal' in answer && answer.refusal === 'EMAIL_NOT_FOUND'))
        return 'sent';
      report(answer.code);
      return LIMITS.has(answer.code) ? 'limited' : 'failed';
    },
  };
}
