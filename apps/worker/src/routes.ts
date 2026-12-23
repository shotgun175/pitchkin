import { JoinPeekSchema, JoinSchema, SYNC_LIMITS } from '@pitchkin/engine';
import { bootstrap, BootstrapQuery } from './handlers/bootstrap';
import { health } from './handlers/health';
import { history, HistoryQuery } from './handlers/history';
import { join, peek } from './handlers/join';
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

  // Loading a group.
  defineRoute({
    method: 'GET',
    path: '/api/groups/:group/bootstrap',
    auth: 'member',
    body: null,
    limits: ['bootstrap'],
    schema: () => BootstrapQuery,
    handler: bootstrap,
  }),
  defineRoute({
    method: 'GET',
    path: '/api/groups/:group/history',
    auth: 'member',
    body: null,
    limits: ['history'],
    schema: () => HistoryQuery,
    handler: history,
  }),

  // Joining a group by its link, the one way in for people without an account.
  defineRoute({
    method: 'POST',
    path: '/api/join/peek',
    auth: 'none',
    body: { cap: 16_384, type: 'json' },
    prefilter: 'join',
    limits: [],
    schema: () => JoinPeekSchema,
    handler: peek,
  }),
  defineRoute({
    method: 'POST',
    path: '/api/join',
    auth: 'none',
    body: { cap: 16_384, type: 'json' },
    prefilter: 'join',
    limits: ['join', 'join_fail'],
    schema: () => JoinSchema,
    handler: join,
  }),
];
