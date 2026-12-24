import { env, exports } from 'cloudflare:workers';
import { HOT_STATEMENTS } from '@pitchkin/db';
import { seededRng, TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hmacSha256, serverSubkey, sha256 } from '../../src/auth/keys';
import { overrideDeps, settled, type Deps } from '../../src/deps';
import { parseConfig } from '../../src/env';
import { toB64url } from '../../src/ports/b64';
import { d1Db, type Param, type StmtResult } from '../../src/ports/db';
import { identityToolkit } from '../../src/ports/password-provider';
import { keepingUsage, memoryLogger, recordingDb } from '../helpers/fakes';
import { run } from '../helpers/join';
import { call, requestTo } from '../helpers/request';
import { emptyLedger, expectBudget, post, rowsOf, withDb } from '../helpers/signin';
import { fakePasswords, withTokens } from '../helpers/tokens';
import { makeAccount } from '../helpers/world';

const ANA = 'ana@example.com';
/** One for all tests: the Worker looks at the database of new settings first, which is a query more. */
const config = parseConfig(env);

let log = memoryLogger();
let passwords = fakePasswords('unavailable');

/** Replaces some parts beside the fixed time, the log and Google. */
function given(partial: Partial<Deps> = {}): void {
  withTokens({ env: config, log, clock: testClock(TEST_EPOCH), passwords, ...partial });
}
beforeEach(async () => {
  log = memoryLogger();
  passwords = fakePasswords('unavailable');
  await emptyLedger();
  given();
});
afterEach(() => overrideDeps(null));

/** Asks for a reset email. */
const ask = (email = ANA, locale = 'es'): Promise<Response> =>
  post('/api/auth/reset', { email, locale });

/** The status, the headers and the body of an answer. */
const whole = async (response: Response): Promise<unknown> => [
  response.status,
  [...response.headers],
  await response.text(),
];

describe('asking for a password reset', () => {
  it('sends one, to the address in lower case and in the language of the phone', async () => {
    expect(await (await ask('Ana@Example.COM')).json()).toEqual({ ok: true });
    expect(passwords.sent).toEqual([[ANA, 'es']]);
  });

  it('answers the same for the 1st and the 4th request and for an unknown address', async () => {
    const answers = [];
    for (let i = 0; i < 4; i += 1)
      answers.push(await whole(await ask(i % 2 ? ANA : 'ANA@example.com')));
    answers.push(await whole(await ask('nobody@example.com')));
    for (const answer of answers) expect(answer).toEqual(answers[0]);
    expect(answers[0]).toMatchObject([200, expect.anything(), '{"ok":true}']);
    expect(passwords.sent.map(([email]) => email)).toEqual([ANA, ANA, ANA, 'nobody@example.com']);
  });

  /** Asks for as many made-up addresses, each of which must hear that all is well. */
  async function askMadeUp(count: number, from = 0): Promise<void> {
    for (let i = from; i < from + count; i += 1)
      expect((await ask(`made-up${i}@example.net`)).status).toBe(200);
  }
  /** Makes accounts with an address each, p0 and on. */
  async function members(count: number): Promise<void> {
    for (let i = 0; i < count; i += 1) await makeAccount({ email: `p${i}@example.com` });
  }

  it('asks the database as often for every address, or the time would tell who has an account', async () => {
    await makeAccount({ email: ANA });
    const asked: Record<string, unknown> = {};
    const look = async (what: string, email: string): Promise<void> => {
      const db = recordingDb(d1Db(env.LEDGER));
      given(withDb(db));
      expect(await whole(await ask(email))).toEqual(first);
      asked[what] = [log.requests.at(-1)?.q, db.calls.length];
      given();
    };
    const first = await whole(await ask('first@example.com'));
    await look('known', ANA);
    await look('unknown', 'nobody@example.com');
    for (const email of [ANA, ANA, 'nobody@example.com', 'nobody@example.com']) await ask(email);
    await look('known, past its emails', ANA);
    await look('unknown, past its emails', 'nobody@example.com');
    expect(passwords.sent.filter(([email]) => email === ANA)).toHaveLength(3);
    await askMadeUp(200);
    await look('unknown, past those of all', 'late@example.com');
    await look('unknown and asked before, past those of all', 'nobody@example.com');
    expect(asked).toEqual(Object.fromEntries(Object.keys(asked).map((what) => [what, [3, 3]])));
    expect(Object.keys(asked)).toHaveLength(6);
  });

  it('answers after the same one question for everybody, and does the rest behind the answer', async () => {
    await makeAccount({ email: ANA });
    await askMadeUp(200);
    given();
    const before: Record<string, unknown> = {};
    for (const [what, email] of [
      ['known', ANA],
      ['unknown', 'late@example.com'],
      ['asked before', 'made-up1@example.net'],
    ] as const) {
      // Whatever comes after the first question waits until the answer is here.
      let go = (): void => undefined;
      const answered = new Promise<void>((resolve) => (go = resolve));
      const inner = recordingDb(d1Db(env.LEDGER));
      const ask = async (sql: string, ...params: Param[]): Promise<StmtResult> => {
        if (inner.calls.length > 0) await answered;
        return inner.run(sql, ...params);
      };
      given(withDb({ ...inner, run: ask }));
      const request = requestTo('/api/auth/reset', {
        method: 'POST',
        body: { email, locale: 'en' },
      });
      const response = await exports.default.fetch(request);
      before[what] = [response.status, inner.calls.map(([stmt]) => stmt?.sql)];
      go();
      await settled();
      expect(log.requests.at(-1)?.q).toBe(3);
    }
    expect(before['unknown']).toEqual(before['known']);
    expect(before['asked before']).toEqual(before['known']);
    expect(before['known']).toEqual([200, [HOT_STATEMENTS.resetState]]);
  });

  it('is not kept from anybody by 250 requests for made-up addresses', async () => {
    await makeAccount({ email: ANA });
    await askMadeUp(200);
    expect(passwords.sent).toHaveLength(200);
    const counters = await rowsOf('counters');
    await askMadeUp(50, 200);
    // Past the 200th nobody hears anything, Google is not asked, and nothing is left behind.
    expect(passwords.sent).toHaveLength(200);
    expect(await rowsOf('counters')).toEqual(counters);
    expect(log.requests.slice(-50).every(({ rw }) => rw === 0)).toBe(true);
    expect((await ask()).status).toBe(200);
    expect(passwords.sent.at(-1)).toEqual([ANA, 'es']);
    expect(passwords.sent).toHaveLength(201);
  });

  it('has room for four times as many unknown addresses as the setting allows known ones', async () => {
    const env40 = { ...parseConfig(env), capResetDay: 10 };
    given({ env: env40 });
    await askMadeUp(45);
    expect(passwords.sent).toHaveLength(40);
  });

  it('knows an address however the account has it written', async () => {
    await makeAccount({ email: 'Ana@Example.com' });
    await ask();
    expect((await rowsOf('counters')).map(({ bucket }) => bucket)).toContain('reset:*');
  });

  it('answers the same when Google fails, and before Google answers', async () => {
    const first = await whole(await ask());
    given({ passwords: { ...passwords, sendReset: () => Promise.resolve('failed') } });
    expect(await whole(await ask())).toEqual(first);
    given({ passwords: { ...passwords, sendReset: () => Promise.reject(new Error('SENTINEL')) } });
    expect(await whole(await ask())).toEqual(first);
  });

  it('stops for everyone after the 50th email of a day to people with an account', async () => {
    await members(50);
    for (let i = 0; i < 3; i += 1) await ask('p0@example.com');
    // The 4th and 5th for one address send nothing and use nothing up.
    await ask('p0@example.com');
    await ask('p0@example.com');
    for (let i = 3; i < 50; i += 1) expect((await ask(`p${i}@example.com`)).status).toBe(200);
    expect(passwords.sent).toHaveLength(50);
    const response = await ask('p1@example.com');
    expect(response.headers.get('retry-after')).not.toBeNull();
    const refused = await whole(response);
    expect(refused).toMatchObject([429, expect.anything(), expect.stringContaining('reset_busy')]);
    // An address that was asked for before, or that nobody here has, answers no differently.
    expect(await whole(await ask('p0@example.com'))).toEqual(refused);
    expect(await whole(await ask('nobody@example.com'))).toEqual(refused);
    expect(passwords.sent).toHaveLength(50);
  });

  it('never tells by a refusal that the last email of the day went to somebody else', async () => {
    await members(2);
    await run(
      `INSERT INTO counters (bucket, window_start, n, expires_at) VALUES ('reset:*', ?1, 49, ?2)`,
      TEST_EPOCH,
      TEST_EPOCH + 86_400_000,
    );
    // Both are told that all is well before either took the last one.
    let waiting = 0;
    let go = (): void => undefined;
    const both = new Promise<void>((resolve) => (go = resolve));
    const inner = d1Db(env.LEDGER);
    const ask = async (sql: string, ...params: Param[]): Promise<StmtResult> => {
      const row = await inner.run(sql, ...params);
      if (sql === HOT_STATEMENTS.resetState && waiting < 2) {
        waiting += 1;
        if (waiting === 2) go();
        await both;
      }
      return row;
    };
    given(withDb({ ...inner, run: ask }));
    const send = (email: string): Promise<Response> => {
      const body = { email, locale: 'es' };
      return exports.default.fetch(requestTo('/api/auth/reset', { method: 'POST', body }));
    };
    const answers = await Promise.all([send('p0@example.com'), send('p1@example.com')]);
    expect(answers.map(({ status }) => status)).toEqual([200, 200]);
    await expect.poll(() => log.requests.length).toBe(2);
    expect(passwords.sent).toHaveLength(1);
  });

  it('leaves nothing behind for an address that is refused, or anybody could fill the ledger', async () => {
    await members(50);
    for (let i = 0; i < 50; i += 1) await ask(`p${i}@example.com`);
    const before = await rowsOf('counters');
    for (const email of [ANA, 'late@example.com', 'p1@example.com'])
      expect((await ask(email)).status).toBe(429);
    expect(log.requests.slice(-3).map(({ rw }) => rw)).toEqual([0, 0, 0]);
    expect(await rowsOf('counters')).toEqual(before);
  });

  it('keeps every address out of the ledger, the log and the counts, as it is and as a plain hash', async () => {
    const usage = keepingUsage();
    given({ usage });
    await makeAccount({ email: ANA });
    const other = 'nobody@example.com';
    await call('/api/health');
    log.requests.length = 0;
    for (const email of [ANA, other]) await ask(email);
    const buckets = (await rowsOf('counters')).map((row) => row['bucket'] as string);
    const key = await serverSubkey(parseConfig(env).serverKey, 'email');
    const named = async (email: string): Promise<string> =>
      `reset:${toB64url(await hmacSha256(key, email))}`;
    expect(buckets.sort()).toEqual(
      ['reset:*', 'reset_other', await named(ANA), await named(other)].sort(),
    );
    const all = JSON.stringify([buckets, log.requests, log.errors, usage.take()]);
    for (const email of [ANA, other]) {
      const plain = await sha256(email);
      const hex = Array.from(plain, (byte) => byte.toString(16).padStart(2, '0')).join('');
      for (const text of [email, toB64url(plain), btoa(String.fromCharCode(...plain)), hex])
        expect(all).not.toContain(text);
    }
    // Nor do the two lines differ in more than their time.
    const lines = log.requests.map((line) => ({ ...line, ms: 0, cold: false }));
    expect({ ...lines[1], rr: 0 }).toEqual({ ...lines[0], rr: 0 });
  });

  it('stays in its budget', async () => {
    await makeAccount({ email: ANA });
    await makeAccount({ email: 'other@example.com' });
    await ask('other@example.com');
    const anew = (partial: Partial<Deps>): void => given({ env: parseConfig(env), ...partial });
    await expectBudget('POST /api/auth/reset#sent', anew, () => ask());
  });
});

describe('the reset email at Google', () => {
  /** Google answering one thing, and what was sent there. */
  const google = (answer: () => Response | Promise<Response>) => {
    const sent: { url: string; init: RequestInit }[] = [];
    const config = { ...parseConfig(env), environment: 'staging', firebaseApiKey: 'k' };
    const provider = identityToolkit(config, log, async (url, init) => {
      sent.push({ url, init });
      return answer();
    });
    return { sent, provider };
  };
  const refusal = (status: number, message: string): Response =>
    Response.json({ error: { code: status, message } }, { status });

  it('is asked for with the locale header and the Referer', async () => {
    const { sent, provider } = google(() => Response.json({ email: ANA }));
    given({ passwords: provider });
    expect((await ask()).status).toBe(200);
    expect(sent.map(({ url }) => url)).toEqual([
      'https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=k',
    ]);
    const headers = new Headers(sent[0]?.init.headers);
    expect([headers.get('x-firebase-locale'), headers.get('referer')]).toEqual([
      'es',
      'http://localhost:5173/',
    ]);
    expect(JSON.parse(sent[0]?.init.body as string)).toEqual({
      requestType: 'PASSWORD_RESET',
      email: ANA,
    });
    expect(sent[0]?.init.signal).toBeInstanceOf(AbortSignal);
  });

  it.each<[string, () => Response | Promise<Response>, string, string[]]>([
    ['sent', () => Response.json({}), 'sent', []],
    ['an unknown address', () => refusal(400, 'EMAIL_NOT_FOUND'), 'sent', []],
    [
      'too many',
      () => refusal(400, 'RESET_PASSWORD_EXCEED_LIMIT'),
      'limited',
      ['google_reset_limit'],
    ],
    ['the quota', () => refusal(400, 'QUOTA_EXCEEDED : SENTINEL'), 'limited', ['google_quota']],
    ['a 429', () => refusal(429, 'SENTINEL'), 'limited', ['google_busy']],
    ['any other refusal', () => refusal(400, `INVALID ${ANA}`), 'failed', ['google_refused']],
    ['a fault', () => refusal(503, 'SENTINEL'), 'failed', ['google_down']],
    ['no network', () => Promise.reject(new Error(ANA)), 'failed', ['google_unreachable']],
  ])('that is %s is told by a fixed code alone', async (_, answer, outcome, codes) => {
    expect(await google(answer).provider.sendReset(ANA, 'en')).toBe(outcome);
    expect(log.errors.map(({ code }) => code)).toEqual(codes);
    expect(JSON.stringify(log.errors)).not.toMatch(/SENTINEL|example/);
  });
});

describe('the keyed hash', () => {
  it('is HMAC-SHA-256, checked with Web Crypto', async () => {
    const key = new Uint8Array(seededRng(3).fill(new Uint8Array(32)));
    const algorithm = { name: 'HMAC', hash: 'SHA-256' };
    const verifier = await crypto.subtle.importKey('raw', key, algorithm, false, ['verify']);
    const text = new TextEncoder().encode('ana');
    const mac = await hmacSha256(key, 'ana');
    expect(await crypto.subtle.verify('HMAC', verifier, mac, text)).toBe(true);
  });
});
