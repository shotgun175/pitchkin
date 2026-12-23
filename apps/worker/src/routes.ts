import { SYNC_LIMITS } from '@pitchkin/engine';
import { health } from './handlers/health';
import { sync } from './handlers/sync';
import { defineRoute, type RouteDef } from './route';

/** Every route of the API. */
export const ROUTES: readonly RouteDef[] = [
  defineRoute({
    method: 'GET',
    path: '/api/health',
    auth: 'none',
    body: null,
    limits: [],
    schema: null,
    handler: health,
  }),
  defineRoute({
    method: 'POST',
    path: '/api/sync',
    auth: 'device',
    body: { cap: SYNC_LIMITS.bodyBytes, type: 'json' },
    limits: [],
    // The handler checks the body itself, once it knows that the body is not too much work to check.
    schema: null,
    handler: sync,
  }),
];
