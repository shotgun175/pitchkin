import { env } from 'cloudflare:workers';
import { seededRng, TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hmacSha256, serverSubkey, sha256 } from '../../src/auth/keys';
import { overrideDeps, type Deps } from '../../src/deps';
import { parseConfig } from '../../src/env';
import { toB64url } from '../../src/ports/b64';
import { identityToolkit } from '../../src/ports/password-provider';
import { memoryLogger } from '../helpers/fakes';
import { emptyLedger, expectBudget, post, rowsOf } from '../helpers/signin';
import { fakePasswords, makeLink, withTokens } from '../helpers/tokens';
import { makeAccount } from '../helpers/world';

const ANA = 'ana@example.com';

let log = memoryLogger();
let passwords = fakePasswords('unavailable');

/** Replaces some parts beside the fixed time, the log and Google. */
function given(partial: Partial<Deps> = {}): void {
  withTokens({ log, clock: testClock(TEST_EPOCH), passwords, ...partial });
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

  it('asks the database as often for every address, or the time would tell what was asked before', async () => {
    const account = await makeAccount();
    await makeLink(account, 'login-ana');
    const queriesOf = async (email: string): Promise<number | undefined> => {
      expect((await ask(email)).status).toBe(200);
      return log.requests.at(-1)?.q;
    };
    // The first request of an isolate asks for the version of the schema too.
    await ask('first@example.com');
    const known = await queriesOf(ANA);
    const unknown = await queriesOf('nobody@example.com');
    await ask();
    await ask();
    const pastItsEmails = await queriesOf(ANA);
    for (let i = 0; i < 6; i += 1) await ask();
    const pastItsTries = await queriesOf(ANA);
    expect(passwords.sent.filter(([email]) => email === ANA)).toHaveLength(3);
    expect({ known, unknown, pastItsEmails, pastItsTries }).toEqual({
      known: 3,
      unknown: 3,
      pastItsEmails: 3,
      pastItsTries: 3,
    });
  });

  it('answers the same when Google fails, and before Google answers', async () => {
    const first = await whole(await ask());
    given({ passwords: { ...passwords, sendReset: () => Promise.resolve('failed') } });
    expect(await whole(await ask())).toEqual(first);
    given({ passwords: { ...passwords, sendReset: () => Promise.reject(new Error('SENTINEL')) } });
    expect(await whole(await ask())).toEqual(first);
  });

  it('stops for everyone after the 50th email of a day', async () => {
    for (let i = 0; i < 3; i += 1) await ask();
    // The 4th and 5th for one address send nothing and use nothing up.
    await ask();
    await ask();
    for (let i = 3; i < 50; i += 1) expect((await ask(`p${i}@example.com`)).status).toBe(200);
    expect(passwords.sent).toHaveLength(50);
    const response = await ask('late@example.com');
    expect(response.headers.get('retry-after')).not.toBeNull();
    const refused = await whole(response);
    expect(refused).toMatchObject([429, expect.anything(), expect.stringContaining('reset_busy')]);
    // An address that was asked for before answers no differently.
    expect(await whole(await ask())).toEqual(refused);
    expect(passwords.sent).toHaveLength(50);
  });

  it('leaves nothing behind for an address that is refused, or anybody could fill the ledger', async () => {
    for (let i = 0; i < 50; i += 1) await ask(`p${i}@example.com`);
    const before = await rowsOf('counters');
    for (const email of [ANA, 'late@example.com', 'p1@example.com'])
      expect((await ask(email)).status).toBe(429);
    expect(log.requests.slice(-3).map(({ rw }) => rw)).toEqual([0, 0, 0]);
    expect(await rowsOf('counters')).toEqual(before);
  });

  it('keeps the address out of the ledger and the log, as it is and as a plain hash', async () => {
    await ask();
    const buckets = (await rowsOf('counters')).map((row) => row['bucket'] as string);
    const key = await serverSubkey(parseConfig(env).serverKey, 'email');
    expect(buckets.sort()).toEqual(
      ['reset:*', `reset:${toB64url(await hmacSha256(key, ANA))}`].sort(),
    );
    const plain = await sha256(ANA);
    const hex = Array.from(plain, (byte) => byte.toString(16).padStart(2, '0')).join('');
    const all = JSON.stringify([buckets, log.requests, log.errors]);
    for (const text of [ANA, toB64url(plain), btoa(String.fromCharCode(...plain)), hex])
      expect(all).not.toContain(text);
  });

  it('stays in its budget', async () => {
    await ask('other@example.com');
    await expectBudget('POST /api/auth/reset#sent', given, () => ask());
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
