import { vi } from 'vitest';

/** A request as the page made it. */
export type Sent = { url: string; init: RequestInit; body: string };
/** What a request is answered with: a status and a body, or an error of the network. */
export type Answer = { status?: number; json?: unknown; text?: string; type?: string } | Error;

/** A web that answers in place of the real one, and keeps every request. */
export class FakeWeb {
  readonly sent: Sent[] = [];
  /** Answers a request; an answer that is not given is an error, so nothing goes out unseen. */
  answer: (r: Sent) => Answer | Promise<Answer> = () => new Error('nobody_answers');

  readonly fetch = (async (url: string, init: RequestInit = {}): Promise<Response> => {
    const request = { url, init, body: typeof init.body === 'string' ? init.body : '' };
    this.sent.push(request);
    const answer = await this.answer(request);
    if (answer instanceof Error) throw answer;
    const { status = 200, json, text = JSON.stringify(json) } = answer;
    const problem = status < 300 ? 'application/json' : 'application/problem+json';
    return new Response(text, { status, headers: { 'Content-Type': answer.type ?? problem } });
  }) as typeof fetch;

  /** Stands in for the fetch of the page until the test is over. */
  install(): this {
    vi.stubGlobal('fetch', this.fetch);
    return this;
  }
}

const part = (value: object): string =>
  btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(value))))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');

/** A token that says something, with no signature that anybody could take for a real one. */
export const tokenOf = (claims: object): string => `${part({ alg: 'none' })}.${part(claims)}.x`;
