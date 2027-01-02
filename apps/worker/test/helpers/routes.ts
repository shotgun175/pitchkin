import { SYNC_LIMITS } from '@pitchkin/engine';
import * as v from 'valibot';
import { defineRoute, type RouteDef } from '../../src/route';
import { reply } from '../../src/mw/problem';

/** The input of the last handler that ran, to prove that one ran or did not. */
export const seen: { inputs: unknown[]; params: Record<string, string>[] } = {
  inputs: [],
  params: [],
};

/** Answers what the handler was given. */
const echo: RouteDef['handler'] = (ctx, input) => {
  seen.inputs.push(input);
  seen.params.push(ctx.params);
  const shown = input instanceof Uint8Array ? input.byteLength : (input ?? null);
  return Promise.resolve(reply(ctx, { ok: true, input: shown }));
};

const Named = v.strictObject(
  {
    name: v.pipe(v.string('type'), v.minLength(1, 'name_invalid')),
    n: v.optional(v.number('type')),
  },
  'type',
);

/** Routes with one of each trait of the pipeline, for the tests of its steps. */
export const PROBES: readonly RouteDef[] = [
  defineRoute({
    method: 'POST',
    path: '/api/probe/json',
    auth: 'none',
    body: { cap: 16_384, type: 'json' },
    limits: [],
    schema: () => Named,
    handler: echo,
  }),
  defineRoute({
    method: 'POST',
    path: '/api/probe/raw',
    auth: 'none',
    body: { cap: 16_384, type: 'json' },
    limits: [],
    schema: null,
    handler: echo,
  }),
  defineRoute({
    method: 'POST',
    path: '/api/probe/large',
    auth: 'none',
    body: { cap: SYNC_LIMITS.bodyBytes, type: 'json' },
    limits: [],
    schema: null,
    handler: echo,
  }),
  defineRoute({
    method: 'PUT',
    path: '/api/probe/bytes',
    auth: 'none',
    body: { cap: 100, type: 'octet' },
    limits: [],
    schema: null,
    handler: echo,
  }),
  defineRoute({
    method: 'DELETE',
    path: '/api/probe/bytes',
    auth: 'none',
    body: null,
    limits: [],
    schema: null,
    handler: echo,
  }),
  defineRoute({
    method: 'GET',
    path: '/api/probe/:id/read',
    auth: 'none',
    body: null,
    limits: [],
    schema: () => v.strictObject({ before: v.optional(v.string('type')) }, 'type'),
    handler: echo,
  }),
  defineRoute({
    method: 'POST',
    path: '/api/probe/anonymous',
    auth: 'none',
    body: { cap: 16_384, type: 'json' },
    prefilter: 'join',
    limits: [],
    schema: () => Named,
    handler: echo,
  }),
];

/** A route whose handler throws the value given. */
export function throwing(value: unknown): RouteDef[] {
  return [
    defineRoute({
      method: 'GET',
      path: '/api/probe/throws',
      auth: 'none',
      body: null,
      limits: [],
      schema: null,
      handler: () => Promise.reject(value as Error),
    }),
  ];
}
