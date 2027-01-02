import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { needsNobody, serverBy, type Server } from '../../../src/lib/app/ask';
import type { Limit } from '../../../src/lib/app/lock';

const SYNC = { method: 'POST', path: '/api/sync', body: {} };
const SIGNIN = { method: 'POST', path: '/api/auth/signin', body: {} };

/** A browser that answers when the test says so, and what a server on it can be asked. */
function browser(): {
  server: Server;
  asked: () => number;
  answer: (text?: Promise<string>) => void;
  timers: Set<() => void>;
} {
  const answers: ((text: Promise<string>) => void)[] = [];
  const timers = new Set<() => void>();
  const limit: Limit = (_ms, fn) => {
    timers.add(fn);
    return () => timers.delete(fn);
  };
  const server = serverBy(
    (_url, { signal }) =>
      new Promise((done, fail) => {
        const ended = new Promise<never>((_, end) =>
          signal.addEventListener('abort', () => end(new Error('AbortError'))),
        );
        ended.catch(fail);
        answers.push((text) =>
          done({
            status: 200,
            headers: { get: (name) => (name === 'Content-Type' ? 'application/json' : null) },
            text: () => Promise.race([text, ended]),
          }),
        );
      }),
    limit,
  );
  return {
    server,
    timers,
    asked: () => answers.length,
    answer: (text = Promise.resolve('{}')) => answers.shift()?.(text),
  };
}

describe('the way to the server', () => {
  it('ends what is under way when the session is over, and says that it did', async () => {
    const { server, timers } = browser();
    const both = [server.send(SYNC), server.send({ method: 'POST', path: '/api/auth/signout' })];
    server.drop();
    expect(await Promise.all(both)).toEqual([{ kind: 'ended' }, { kind: 'ended' }]);
    expect(timers.size).toBe(0);
  });

  it('ends one whose answer has begun and is not read to its end', async () => {
    const { server, answer } = browser();
    const reply = server.send(SYNC);
    answer(new Promise(() => undefined));
    await new Promise((done) => setTimeout(done, 0));
    server.drop();
    expect(await reply).toEqual({ kind: 'ended' });
  });

  it('leaves alone what comes later, and what may let the next person in', async () => {
    const { server, answer } = browser();
    const signIn = server.send(SIGNIN);
    server.drop();
    const later = server.send(SYNC);
    answer();
    answer();
    expect(await Promise.all([signIn, later])).toEqual([
      { kind: 'ok', body: {} },
      { kind: 'ok', body: {} },
    ]);
  });

  it('gives up what takes too long, its answer included, and calls that no network', async () => {
    const { server, timers, answer } = browser();
    for (const hasBegun of [false, true]) {
      const reply = server.send(SYNC);
      if (hasBegun) answer(new Promise(() => undefined));
      await new Promise((done) => setTimeout(done, 0));
      expect(timers.size).toBe(1);
      for (const end of timers) end();
      expect(await reply).toEqual({ kind: 'offline' });
      expect(timers.size).toBe(0);
    }
  });

  it('lets no timer run on after an answer', async () => {
    const { server, timers, answer } = browser();
    const reply = server.send(SYNC);
    answer();
    await reply;
    expect(timers.size).toBe(0);
  });
});

describe('a request that needs no session', () => {
  const routes = [
    ...readFileSync('apps/worker/src/routes.ts', 'utf8').matchAll(
      /path: '(\/api\/[^']+)',\s+auth: '(\w+)'/g,
    ),
  ].map(([, path = '', level]) => ({ path, isOpen: level === 'none' }));

  it('is known by its path, as the server has it', () => {
    // The app does not ask for the health of the server, and what a passkey is for is in the body.
    const known = routes.filter(({ path }) => !/health|passkey/.test(path));
    expect(known.filter(({ isOpen }) => isOpen).length).toBeGreaterThan(5);
    for (const { path, isOpen } of known)
      expect([path, needsNobody({ method: 'POST', path })]).toEqual([path, isOpen]);
  });

  it.each([
    ['signin', true],
    ['signup', true],
    ['add', false],
    ['fresh', false],
    [undefined, false],
  ])('with a passkey depends on what that is for: %s', (purpose, isOpen) => {
    const path = '/api/auth/passkey/verify';
    expect(needsNobody({ method: 'POST', path, body: { purpose } })).toBe(isOpen);
  });

  it('is none with a passkey for nobody knows what', () => {
    expect(needsNobody({ method: 'POST', path: '/api/auth/passkey/options' })).toBe(false);
  });
});
