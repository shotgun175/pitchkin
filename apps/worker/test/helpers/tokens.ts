import { env } from 'cloudflare:workers';
import { TEST_EPOCH } from '@pitchkin/testkit';
import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  importJWK,
  SignJWT,
  type JWTVerifyGetKey,
} from 'jose';
import { firebaseTokens } from '../../src/auth/firebase';
import { overrideDeps, type Deps } from '../../src/deps';
import { parseConfig, type Config } from '../../src/env';
import type { PasswordProvider } from '../../src/ports/password-provider';
import type { PwnedRange } from '../../src/ports/pwned';
import { keepingUsage } from './fakes';

/** The issuer of the project the tests are configured for. */
export const ISSUER = 'https://securetoken.google.com/demo-pitchkin';
/** The login the tokens name unless a test says otherwise. */
export const SUBJECT = 'login-ana';

/** The time of the tests in whole seconds, as a token carries it. */
export const NOW_S = Math.floor(TEST_EPOCH / 1_000);

const pair = await generateKeyPair('RS256', { extractable: true });
/** A key that Google never published. */
const stranger = await generateKeyPair('RS256', { extractable: true });
export const JWKS = {
  keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'key-1', alg: 'RS256', use: 'sig' }],
};
const local = createLocalJWKSet(JWKS);

/** How often a key was looked up. */
export const keyLookups = { n: 0 };
/** The keys Google would serve. */
export const localKeys: JWTVerifyGetKey = (header, token) => {
  keyLookups.n += 1;
  return local(header, token);
};

/** What a token says; a claim of undefined is left out. */
export type Claims = Record<string, unknown>;

/** The claims of a good token for a password sign-in a moment ago. */
export function claims(changes: Claims = {}): Claims {
  return {
    iss: ISSUER,
    aud: 'demo-pitchkin',
    sub: SUBJECT,
    iat: NOW_S - 1,
    auth_time: NOW_S - 1,
    exp: NOW_S + 3_599,
    email: 'ana@example.com',
    email_verified: true,
    firebase: { identities: {}, sign_in_provider: 'password' },
    ...changes,
  };
}

/** A signed token, by Google's key and with its algorithm unless a test says otherwise. */
export async function makeToken(
  changes: Claims = {},
  options: { kid?: string; by?: 'google' | 'stranger'; alg?: string } = {},
): Promise<string> {
  const { alg = 'RS256', kid = 'key-1' } = options;
  const { privateKey } = options.by === 'stranger' ? stranger : pair;
  // A key signs with one algorithm only, so for another one it is read anew.
  const key = alg === 'RS256' ? privateKey : await importJWK(await exportJWK(privateKey), alg);
  return new SignJWT(claims(changes)).setProtectedHeader({ alg, typ: 'JWT', kid }).sign(key);
}

/** Text as base64url, for tokens made by hand. */
export function part(value: unknown): string {
  return btoa(JSON.stringify(value)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/** A token as the local sign-in emulator makes it: without a signature. */
export function emulatorToken(changes: Claims = {}): string {
  return `${part({ alg: 'none', typ: 'JWT' })}.${part(claims(changes))}.`;
}

/** Google's side of passwords: it gives one time for every token and keeps what it was asked. */
export function fakePasswords(
  at: Awaited<ReturnType<PasswordProvider['passwordUpdatedAt']>> | number,
): PasswordProvider & { asked: string[]; sent: string[][] } {
  const [asked, sent]: [string[], string[][]] = [[], []];
  return {
    asked,
    sent,
    passwordUpdatedAt: (token) => {
      asked.push(token);
      return Promise.resolve(typeof at === 'number' ? { at } : at);
    },
    sendReset: (email, locale) => {
      sent.push([email, locale]);
      return Promise.resolve('sent');
    },
  };
}

/** The list of breached passwords: one text for every prefix. */
export function fakePwned(text: string | null): PwnedRange & { asked: string[] } {
  const asked: string[] = [];
  return { asked, range: (prefix) => (asked.push(prefix), Promise.resolve(text)) };
}

/** Puts in a verifier with the local keys, for the settings of the tests or others, and other parts. */
export function withTokens(partial: Partial<Deps> = {}): Config {
  const config = partial.env ?? parseConfig(env);
  overrideDeps({
    env: config,
    tokens: firebaseTokens(config, localKeys),
    // A refusal is stored right away, which would make every test that nothing is written fail.
    usage: keepingUsage(),
    ...partial,
  });
  return config;
}

/** Links a login to an account. */
export async function makeLink(account: string, subject = SUBJECT): Promise<void> {
  await env.LEDGER.prepare(
    'INSERT INTO auth_links (issuer, subject, account_id, email, created_at) VALUES (?1, ?2, ?3, ?4, ?5)',
  )
    .bind(ISSUER, subject, account, 'ana@example.com', TEST_EPOCH - 1)
    .run();
}

/** Sets when the password of an account last changed, as the ledger knows it. */
export async function setPasswordTime(account: string, at: number | null): Promise<void> {
  await env.LEDGER.prepare('UPDATE accounts SET pw_updated_at = ?2 WHERE id = ?1')
    .bind(account, at)
    .run();
}
