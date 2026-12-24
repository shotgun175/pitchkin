import { OWNER_STATEMENTS } from '@pitchkin/db';
import { describe, expect, it } from 'vitest';
import { BUDGETS } from '../../src/budgets';
import { defineRoute, type RouteDef } from '../../src/route';
import { ROUTES } from '../../src/routes';

/** What a table of routes lacks. */
function problemsOf(routes: readonly RouteDef[]): string[] {
  const problems: string[] = [];
  const names = routes.map(({ method, path }) => `${method} ${path}`);
  routes.forEach((route, index) => {
    const name = names[index] as string;
    if (names.indexOf(name) !== index) problems.push(`${name}: twice`);
    if (!['none', 'device', 'member', 'account', 'fresh', 'owner'].includes(route.auth))
      problems.push(`${name}: no auth level`);
    if (route.body === undefined) problems.push(`${name}: no word on a body`);
    if (route.method === 'GET' && route.body !== null) problems.push(`${name}: a GET with a body`);
    if (route.body !== null && !(route.body?.cap > 0 && route.body.cap <= 540_000))
      problems.push(`${name}: no cap`);
    if (!Object.keys(BUDGETS).some((key) => key.startsWith(`${name}#`)))
      problems.push(`${name}: no budget`);
    if (route.auth === 'owner') {
      const statements = route.ownerStatements ?? [];
      if (statements.length === 0 || statements.some((each) => !(each in OWNER_STATEMENTS)))
        problems.push(`${name}: no statements for the owner`);
      // A cap is counted in a table that the owner's routes do not reach.
      if (route.limits.length > 0) problems.push(`${name}: a cap for the owner`);
    }
    if (route.auth === 'member' && !route.path.includes('/:group'))
      problems.push(`${name}: a member of what`);
  });
  return problems;
}

describe('the route table', () => {
  it('declares what every route needs', () => {
    expect(ROUTES.length).toBeGreaterThan(0);
    expect(problemsOf(ROUTES)).toEqual([]);
  });

  it('would show a route that lacks something', () => {
    const [health] = ROUTES as [RouteDef];
    const bare = { ...health, path: '/api/other', auth: undefined, body: undefined };
    expect(problemsOf([health, health, bare as unknown as RouteDef])).toEqual([
      'GET /api/health: twice',
      'GET /api/other: no auth level',
      'GET /api/other: no word on a body',
      'GET /api/other: a GET with a body',
      'GET /api/other: no cap',
      'GET /api/other: no budget',
    ]);
    expect(
      problemsOf([
        { ...health, auth: 'owner', limits: ['reset'] },
        { ...health, path: '/api/health2', auth: 'owner', ownerStatements: ['nope'] },
        { ...health, method: 'PUT', auth: 'member' },
      ]),
    ).toEqual([
      'GET /api/health: no statements for the owner',
      'GET /api/health: a cap for the owner',
      'GET /api/health2: no budget',
      'GET /api/health2: no statements for the owner',
      'PUT /api/health: no budget',
      'PUT /api/health: a member of what',
    ]);
  });

  it('builds a schema on first use, and once', () => {
    let built = 0;
    const [health] = ROUTES as [RouteDef];
    const route = defineRoute({
      ...health,
      schema: () => {
        built += 1;
        return {} as ReturnType<NonNullable<RouteDef['schema']>>;
      },
    });
    expect(built).toBe(0);
    expect(route.schema?.()).toBe(route.schema?.());
    expect(built).toBe(1);
    expect(defineRoute({ ...health, schema: null }).schema).toBeNull();
  });
});
