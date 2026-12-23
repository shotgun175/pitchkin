import type { InternalCode } from './logger';

/** Sends a request to another service. Every address it is given is a fixed host of this folder. */
export type Send = (url: string, init: RequestInit) => Promise<Response>;

/** The runtime's fetch, looked up at each call so that a test can stand in for it. */
export const systemSend: Send = (url, init) => fetch(url, init);

/** How many times other services were asked something. */
export type Calls = { n: number };

/** The same fetch, which adds each call to a count. */
export function countedSend(calls: Calls): Send {
  return (url, init) => {
    calls.n += 1;
    return systemSend(url, init);
  };
}

/** Another service failed. Only a fixed code tells how: its own words can quote what was sent. */
export class UpstreamError extends Error {
  readonly code: InternalCode;

  /** Creates the error. */
  constructor(code: InternalCode) {
    super(code);
    this.name = 'UpstreamError';
    this.code = code;
  }
}
