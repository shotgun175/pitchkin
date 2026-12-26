import { ERROR_STATUS, type ErrorCode } from '@pitchkin/engine';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { server } from 'vitest/browser';
import type { App } from '../../../src/lib/app/app.svelte';
import { askInside, isLost, refusal, type Trouble } from '../../../src/lib/auth/api';
import { World } from '../app/tab';

let world: World;
beforeEach(() => {
  world = new World();
  world.session = null;
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  await world.end();
  vi.restoreAllMocks();
});

const CODES: Trouble[] = [
  ...(Object.keys(ERROR_STATUS) as ErrorCode[]),
  'offline',
  'blocked',
  'ended',
];

describe('an answer that was lost', () => {
  // Which codes these are does not hang on the browser, and WebKit takes half a second for each of them.
  it.runIf(server.browser === 'chromium')('is the same to the texts and to the app', async () => {
    const app: App = await world.started();
    await world.pass(5_000);
    const different: string[] = [];
    for (const code of CODES) {
      const heard = await askInside(
        (ask) => app.enter(ask),
        () => Promise.resolve(refusal(code)),
      );
      expect(heard).toEqual(refusal(code));
      if (app.asking !== isLost(code)) different.push(code);
      if (!app.asking) continue;
      // The person leaves, and the app asks the server who is here before the next answer.
      app.askWho();
      await world.quiet();
      expect(app.asking).toBe(false);
    }
    expect(different).toEqual([]);
    expect(CODES.filter(isLost)).toHaveLength(5);
  });
});
