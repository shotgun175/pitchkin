import { describe, expect, it } from 'vitest';
import { CAPS } from '../../src/limits';
import type { RouteDef } from '../../src/route';
import { ROUTES } from '../../src/routes';
import { ACTORS } from './actors';
import {
  BASE,
  LEVELS,
  MATRIX,
  nameOf,
  problemsOf,
  problemsOfFiles,
  problemsOfLevels,
  rowsOfRoutes,
  STORED,
  type StoredLevel,
} from './matrix';
import { REQUESTS } from './requests';

const caps = Object.keys(CAPS);
const HEALTH = 'GET /api/health';

/** A route that no row knows. */
const added: RouteDef = {
  ...{ method: 'GET', path: '/api/groups/:group/drafts', auth: 'member', body: null },
  ...{ limits: [], schema: null, handler: () => Promise.resolve(new Response()) },
};

describe('the matrix', () => {
  it('has a row for every route and every actor, for every op and every cap', () => {
    expect(problemsOf(ROUTES, MATRIX, REQUESTS, caps)).toEqual([]);
  });

  it('is stored without a slip', () => {
    expect(Object.keys(STORED).length).toBeGreaterThan(20);
    expect(problemsOfFiles(STORED)).toEqual([]);
  });

  it('holds every route to the level that is stored for it', () => {
    expect(problemsOfLevels(ROUTES, LEVELS)).toEqual([]);
  });

  it('makes at least 400 checks', () => {
    const halves = MATRIX.flatMap(({ own, other }) => (other === undefined ? [own] : [own, other]));
    expect(halves.length * ACTORS.length).toBeGreaterThanOrEqual(400);
  });
});

/** The level that is stored for it. */
const level = (name: StoredLevel['level'], method: 'GET' | 'POST' = 'GET'): StoredLevel[] => [
  { method, path: added.path, level: name },
];

describe('the rows that follow from the levels', () => {
  /** The answers of the owner's routes, which the table of routes does not have yet. */
  const over = {
    ...Object.fromEntries(ACTORS.map((actor) => [actor, '404 not_found'])),
    ...{ anonymous: '401 signed_out', deviceRevoked: '401 device_revoked' },
    ...{ deviceExpired: '401 signed_out', deviceOldEpoch: '401 signed_out' },
    ...{ accountDeactivated: '401 signed_out', ownerStale: 'ok', ownerFresh: 'ok' },
    ...{ guestExpired: '401 signed_out', guestSignedOut: '401 device_revoked' },
  };

  it('hide the routes of the owner from everybody else', () => {
    const [row] = rowsOfRoutes([added], level('owner'));
    expect(row).toEqual({ route: nameOf(added), case: BASE, own: over });
  });

  it('ask the owner for a fresh sign-in before a write', () => {
    const [row] = rowsOfRoutes([{ ...added, method: 'POST' }], level('ownerWrite', 'POST'));
    expect(row?.own).toEqual({ ...over, ownerStale: '403 fresh_signin_required' });
  });

  it('take the level that is stored, whatever the table of routes says', () => {
    const [row] = rowsOfRoutes([{ ...added, auth: 'none' }], level('account'));
    expect(row?.own).toMatchObject({ anonymous: '401 signed_out', guest: '403 forbidden' });
    expect(rowsOfRoutes([added], [])).toEqual([]);
  });

  it('refuse a body or a query that says who sends it, once the caller may use the route', () => {
    const body = { cap: 1, type: 'json' } as const;
    const [, row] = rowsOfRoutes([{ ...added, body }], level('account'));
    expect(row?.own).toMatchObject({ guest: '403 forbidden', account: '400 invalid' });
    expect(rowsOfRoutes([added], level('account'))).toHaveLength(1);
  });
});

describe('the check of the matrix', () => {
  it('finds a route without a row', () => {
    const problems = problemsOf([...ROUTES, added], MATRIX, REQUESTS, caps);
    const name = nameOf(added);
    const unknown = ACTORS.map((actor) => `${name}: nothing expected for ${actor}`);
    expect(problems).toEqual([`${name}: no row`, ...unknown]);
  });

  it('finds an actor for whom nothing is expected', () => {
    const rows = MATRIX.map((row) =>
      row.route === HEALTH ? { ...row, own: { ...row.own, guest: undefined } } : row,
    ) as typeof MATRIX;
    const problems = problemsOf(ROUTES, rows, REQUESTS, caps);
    expect(problems).toEqual([`${HEALTH}: nothing expected for guest`]);
  });

  it('finds a kind of op without a row', () => {
    const rows = MATRIX.filter((row) => row.case !== 'undo');
    expect(problemsOf(ROUTES, rows, REQUESTS, caps)).toContain('undo: no row');
  });

  it('finds a row whose route is gone', () => {
    const routes = ROUTES.filter((route) => nameOf(route) !== HEALTH);
    const problems = problemsOf(routes, MATRIX, REQUESTS, caps);
    expect(problems).toEqual([`${HEALTH}, ${BASE}: no such route`]);
  });

  it('finds a row without a request and a request without a row', () => {
    const key = `${HEALTH}, ${BASE}`;
    const requests = Object.fromEntries(
      Object.entries({ ...REQUESTS, extra: null }).filter(([name]) => name !== key),
    );
    const problems = problemsOf(ROUTES, MATRIX, requests, caps);
    expect(problems).toEqual([`${key}: no request`, 'extra: a request without a row']);
  });

  it('finds a cap that no route has, but for the one that comes later', () => {
    const routes = ROUTES.map((route) => ({ ...route, limits: [] }));
    const later = caps.filter((cap) => cap !== 'forget');
    const problems = problemsOf(routes, MATRIX, REQUESTS, caps);
    expect(problems).toEqual(later.map((cap) => `${cap}: a cap that no route has`));
    expect(later.length).toBeGreaterThan(10);
  });

  it('finds a route whose level is not stored, differs, is there twice or belongs to no route', () => {
    const [first, second, ...others] = LEVELS as [StoredLevel, StoredLevel, ...StoredLevel[]];
    const routes = [...ROUTES.filter((route) => nameOf(route) !== nameOf(second)), added];
    const lands = ['groups.colour'];
    const levels = [{ ...first, level: 'fresh', lands } as const, second, second, ...others];
    expect(problemsOfLevels(routes, levels)).toEqual([
      `${nameOf(first)}: the ledger has no groups.colour`,
      `${nameOf(second)}: a level of no route`,
      `${nameOf(second)}: its level is there twice`,
      `${nameOf(second)}: a level of no route`,
      `${nameOf(first)}: its level is none and must be fresh`,
      `${nameOf(added)}: no level is stored`,
    ]);
  });

  it('finds a slip in a stored row', () => {
    const row = { case: BASE, as: 'none' as const };
    const problems = problemsOfFiles({
      'one.json': {
        route: HEALTH,
        rows: [row, { ...row, own: { ok: '403 not_found' }, lands: ['seats.colour', 'seats'] }],
      },
      'two.json': {
        route: 'GET /api/two',
        rows: [{ case: BASE, as: 'nobody', own: { gest: 'ok' } } as never],
      },
    });
    expect(problems).toEqual([
      `${HEALTH}, ${BASE}: there twice`,
      `one.json, ${BASE}: 403 not_found is no answer`,
      `one.json, ${BASE}: the ledger has no seats.colour`,
      `two.json, ${BASE}: no such level`,
      `two.json, ${BASE}: nobody is called gest`,
    ]);
  });
});
