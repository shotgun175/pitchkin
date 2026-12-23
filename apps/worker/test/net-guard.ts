import { afterEach, expect } from 'vitest';

// No Worker test reaches the network: every outbound call goes through a port with a fake.

/** The hosts asked for since blockedFetches was last read. */
const blocked: string[] = [];

/** Returns the hosts that fetch was called with since the last call, and forgets them. */
export function blockedFetches(): string[] {
  return blocked.splice(0);
}

globalThis.fetch = (input: RequestInfo | URL): Promise<Response> => {
  blocked.push(new URL(input instanceof Request ? input.url : input).host);
  return Promise.reject(new Error('network blocked'));
};

// Code under test may swallow the error, so a call nobody asked for fails the test here.
afterEach(() => {
  expect(blockedFetches(), 'requests that left the Worker without a fake').toEqual([]);
});
