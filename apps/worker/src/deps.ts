import { SYNC_LIMITS, type Clock, type Rng } from '@pitchkin/engine';
import { firebaseTokens } from './auth/firebase';
import { CountingDb } from './db/counting';
import { parseConfig, type Config } from './env';
import { Usage } from './mw/usage';
import { cloudflareAnalytics, type Analytics } from './ports/analytics';
import type { BlobStores } from './ports/blob-store';
import { systemClock } from './ports/clock';
import { d1Db } from './ports/db';
import type { IdTokenVerifier } from './ports/id-token';
import { consoleLogger, type Logger } from './ports/logger';
import { passkeyLibrary, type Passkeys } from './ports/passkeys';
import { identityToolkit, type PasswordProvider } from './ports/password-provider';
import { pwnedPasswords, type PwnedRange } from './ports/pwned';
import { webPush, type PushSender } from './ports/push-sender';
import { anonLimit, type RateLimit } from './ports/rate-limit';
import { systemRng } from './ports/rng';

/** True only in the build the tests run; every other build leaves out the code behind it. */
declare const __TEST_HOOKS__: boolean;

/** What a request or a dispatcher run works with. */
export type Deps = {
  env: Config;
  /** The ledger, counted for this request alone. */
  db: CountingDb;
  clock: Clock;
  rng: Rng;
  log: Logger;
  limits: typeof SYNC_LIMITS;
  /** The limit on requests that need no session. */
  rate: RateLimit;
  /** What this isolate counted since it last wrote its totals. */
  usage: Usage;
  /** What signs a person in with a password. */
  tokens: IdTokenVerifier;
  passwords: PasswordProvider;
  pwned: PwnedRange;
  passkeys: Passkeys;
  push: PushSender;
  /** Cloudflare's own numbers. */
  analytics: Analytics;
  /** The receipt databases, by slot. */
  blobs: BlobStores;
};

/** The settings, parsed once: they never change while an isolate lives. */
let config: Config | null = null;
const usage = new Usage();

let overrides: Partial<Deps> | null = null;
let last: Promise<void> = Promise.resolve();

/** Puts in other parts for the requests that follow; null takes them out. Works in tests only. */
export function overrideDeps(partial: Partial<Deps> | null): void {
  if (__TEST_HOOKS__) overrides = partial;
}

/** Remembers the work a request does after its answer, so that a test can wait for it. */
export function rememberWork(work: Promise<void>): void {
  if (__TEST_HOOKS__) last = work;
}

/** Resolves when the last request has done all its work. Works in tests only. */
export function settled(): Promise<void> {
  return last;
}

/** Puts together what one request or one run works with. */
export function makeDeps(env: Env): Deps {
  config ??= parseConfig(env);
  const deps: Deps = {
    env: config,
    db: new CountingDb(d1Db(env.LEDGER)),
    clock: systemClock,
    rng: systemRng,
    log: consoleLogger,
    limits: SYNC_LIMITS,
    rate: anonLimit(env.ANON_LIMIT),
    usage,
    tokens: firebaseTokens(config),
    passwords: identityToolkit(config, consoleLogger),
    pwned: pwnedPasswords(consoleLogger),
    passkeys: passkeyLibrary(config),
    push: webPush(config, systemClock),
    analytics: cloudflareAnalytics(config, consoleLogger),
    // Files cannot be uploaded yet, so there is no slot to find.
    blobs: () => null,
  };
  return __TEST_HOOKS__ ? { ...deps, ...overrides } : deps;
}
