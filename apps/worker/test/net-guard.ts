import { afterEach, expect } from 'vitest';

// No Worker test reaches the network: every outbound call goes through a port with a fake. And none prints
// anything but the lines of the log, whether the Worker or a library does it.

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

/* eslint-disable no-console -- the guard stands between every way to print and the console */
/** Every way to print. */
const PRINTS = [
  ...(['log', 'info', 'warn', 'error', 'debug', 'dir', 'dirxml', 'table', 'trace'] as const),
  ...(['group', 'groupCollapsed'] as const),
];
/** What was printed since the last test that is no line of the log. */
const printed: string[] = [];

/** Says whether something printed is a line of the log: one text, which is an object in JSON. */
function isLine(parts: unknown[]): boolean {
  const [text] = parts;
  return parts.length === 1 && typeof text === 'string' && /^\{"(?:rid|t)":.*\}$/.test(text);
}

for (const method of PRINTS) {
  const print = console[method].bind(console) as (...parts: unknown[]) => void;
  console[method] = (...parts: unknown[]): void => {
    if (method !== 'log' || !isLine(parts)) printed.push(method);
    print(...parts);
  };
}

// The message names the way alone: what was printed stands above it.
afterEach(() => {
  expect(printed.splice(0), 'prints that are no line of the log').toEqual([]);
});
