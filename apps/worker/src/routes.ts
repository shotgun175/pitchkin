import { health } from './handlers/health';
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
];
