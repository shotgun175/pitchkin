import {
  ERROR_STATUS,
  PHONE_KINDS,
  type ErrorCode,
  type GoneReason,
  type RejectReason,
} from '@pitchkin/engine';
import type { CapName } from '../../src/limits';
import type { RouteDef } from '../../src/route';
import { ROUTES } from '../../src/routes';
import { ACTORS, isGuest, isLive, type Actor } from './actors';
import type { Place } from './world';

/** What somebody gets: what they asked for, an error, or a 200 whose ops all have this answer. */
export type Expect = 'ok' | `${number} ${ErrorCode}` | `result ${number} ${ErrorCode}`;

/** What every actor gets. */
type Answers = Record<Actor, Expect>;

/**
 * One request and what every actor gets for it: about the own group, where most of them are or were, and
 * about the group of others. A request that is about no group has only the first.
 */
export type MatrixRow = {
  route: string;
  case: string;
  own: Answers;
  other?: Answers;
  /** The groups it is about, where they are not the two of these names. */
  on?: { own: Place; other?: Place };
  /** The reason that every 422 of it gives. */
  reason?: RejectReason;
  /** Why a sync says that the group is gone, for whoever gets it and is not in it. */
  gone?: { own?: Partial<Record<Actor, GoneReason>>; other?: Partial<Record<Actor, GoneReason>> };
  /**
   * What it writes beyond the counts, and beyond the group and the person it is about, with the reason:
   * a table, or a column of one as table.column.
   */
  writes?: Record<string, string>;
};

/**
 * What each level gives to everybody, in this order: a device, a member of the own group and of the
 * other one, an account, a fresh sign-in.
 */
const TABLE: Record<Actor, readonly [Expect, Expect, Expect, Expect, Expect]> = {
  anonymous: same('401 signed_out'),
  guest: ['ok', 'ok', '404 not_found', '403 forbidden', '403 forbidden'],
  guestOther: ['ok', '404 not_found', 'ok', '403 forbidden', '403 forbidden'],
  guestRevoked: ['ok', '404 not_found', '404 not_found', '403 forbidden', '403 forbidden'],
  guestOldLink: ['ok', '404 not_found', '404 not_found', '403 forbidden', '403 forbidden'],
  guestClaimed: ['ok', '404 not_found', '404 not_found', '403 forbidden', '403 forbidden'],
  account: ['ok', 'ok', '404 not_found', 'ok', '403 fresh_signin_required'],
  accountFresh: ['ok', 'ok', '404 not_found', 'ok', 'ok'],
  accountOther: ['ok', '404 not_found', 'ok', 'ok', '403 fresh_signin_required'],
  accountRemoved: ['ok', '404 not_found', 'ok', 'ok', '403 fresh_signin_required'],
  accountResetFresh: ['ok', 'ok', '404 not_found', 'ok', 'ok'],
  accountCodeFresh: ['ok', 'ok', '404 not_found', 'ok', 'ok'],
  deviceRevoked: same('401 device_revoked'),
  deviceExpired: same('401 signed_out'),
  deviceOldEpoch: same('401 signed_out'),
  accountDeactivated: same('401 signed_out'),
  ownerStale: ['ok', '404 not_found', '404 not_found', 'ok', '403 fresh_signin_required'],
  ownerFresh: ['ok', '404 not_found', '404 not_found', 'ok', 'ok'],
};

/** One answer at every level. */
function same(answer: Expect): readonly [Expect, Expect, Expect, Expect, Expect] {
  return [answer, answer, answer, answer, answer];
}

/** Makes the answers of all actors. */
const each = (answer: (actor: Actor) => Expect): Answers =>
  Object.fromEntries(ACTORS.map((actor) => [actor, answer(actor)])) as Answers;

/** The answer of the owner's routes, which do not admit to anyone else that they exist. */
function toOwner(actor: Actor, writes: boolean): Expect {
  if (actor === 'ownerFresh' || (actor === 'ownerStale' && !writes)) return 'ok';
  if (actor === 'ownerStale') return '403 fresh_signin_required';
  const [device] = TABLE[actor];
  return device === 'ok' ? '404 not_found' : device;
}

/** A member of the group is needed, and a sync says so in the result of each op. */
const asResult = (answer: Expect): Expect =>
  answer === '404 not_found' ? 'result 404 not_found' : answer;

/** What everybody gets at each level, about the own group and about the other. */
const COLUMNS = {
  none: [() => 'ok'],
  device: [(actor) => TABLE[actor][0]],
  member: [(actor) => TABLE[actor][1], (actor) => TABLE[actor][2]],
  account: [(actor) => TABLE[actor][3]],
  fresh: [(actor) => TABLE[actor][4]],
  owner: [(actor) => toOwner(actor, false)],
  ownerWrite: [(actor) => toOwner(actor, true)],
  /** An op of a sync on a group. */
  op: [(actor) => asResult(TABLE[actor][1]), (actor) => asResult(TABLE[actor][2])],
} as const satisfies Record<
  string,
  readonly [(actor: Actor) => Expect, ((actor: Actor) => Expect)?]
>;

/** A column of the table. */
type Level = keyof typeof COLUMNS;

/**
 * Exceptions from a column: for whoever it lets through, for the guests or the accounts with a session,
 * and for one actor. The closest one counts.
 */
type Exceptions = Partial<Record<Actor | 'ok' | 'guests' | 'accounts', Expect>>;

/** A row as a file of the folder rows holds it. It starts from a column and says who differs. */
type StoredRow = Omit<MatrixRow, 'route' | 'own' | 'other'> & {
  as: Level;
  /** Why it is as it is, where the column does not say it. */
  why?: string;
  own?: Exceptions;
  other?: Exceptions;
};
type StoredRows = { route: string; rows: StoredRow[] };

/** The name of a route, as rows and requests have it. */
export const nameOf = ({ method, path }: Pick<RouteDef, 'method' | 'path'>): string =>
  `${method} ${path}`;

/** The name of a row, which names its request too. */
export const keyOf = (row: Pick<MatrixRow, 'route' | 'case'>): string =>
  `${row.route}, ${row.case}`;

/** The case that every route has. */
export const BASE = 'base';
/** The case of a body or a query that says who is asking, which no request may. */
export const ACTOR_FIELDS = 'who is asking';

/** The column of a route's level. */
function levelOf({ auth, method }: RouteDef): Level {
  return auth === 'owner' && method !== 'GET' ? 'ownerWrite' : auth;
}

/** Says whether a route reads a body or a query. */
export const takesInput = ({ body, schema }: Pick<RouteDef, 'body' | 'schema'>): boolean =>
  body !== null || schema !== null;

/** The rows that follow from the table of routes alone. */
export function rowsOfRoutes(routes: readonly RouteDef[]): MatrixRow[] {
  return routes.flatMap((route) => {
    const [own, other] = COLUMNS[levelOf(route)] as readonly [
      (actor: Actor) => Expect,
      ((actor: Actor) => Expect)?,
    ];
    const base: MatrixRow = {
      route: nameOf(route),
      case: BASE,
      own: each(own),
      ...(other === undefined ? {} : { other: each(other) }),
    };
    // Whoever gets past the level is told that the request is not valid, whatever the handler would say.
    const refused = (answers: Answers): Answers =>
      each((actor) => (answers[actor] === 'ok' ? '400 invalid' : answers[actor]));
    const strict: MatrixRow = {
      ...base,
      case: ACTOR_FIELDS,
      own: refused(base.own),
      ...(base.other === undefined ? {} : { other: refused(base.other) }),
    };
    return takesInput(route) ? [base, strict] : [base];
  });
}

/** What a sync writes also when it refuses the op in it. */
const METERED = {
  'devices.rows_day': 'the sync brings the phone what it asked for as well, and that is counted',
  'devices.rows_n': 'the sync brings the phone what it asked for as well, and that is counted',
};

/** Turns a stored row into one that names every actor. */
function rowOf(route: string, { as, own, other, ...stored }: StoredRow): MatrixRow {
  const rest: Partial<StoredRow> = { ...stored };
  delete rest.why;
  const column = COLUMNS[as] as readonly [(actor: Actor) => Expect, ((actor: Actor) => Expect)?];
  const answers = (level: (actor: Actor) => Expect, exceptions: Exceptions = {}): Answers =>
    each((actor) => {
      const kind = isGuest(actor) ? exceptions.guests : exceptions.accounts;
      const answer = level(actor);
      return (
        exceptions[actor] ??
        (isLive(actor) ? kind : undefined) ??
        (answer === 'ok' ? exceptions.ok : undefined) ??
        answer
      );
    });
  const second = column[1] ?? (other === undefined ? undefined : column[0]);
  // A row about a group of its own says whether there is one of others like it.
  const isTwo = second !== undefined && (stored.on === undefined || stored.on.other !== undefined);
  const row: MatrixRow = {
    ...(rest as Pick<StoredRow, 'case'>),
    route,
    own: answers(column[0], own),
    ...(isTwo ? { other: answers(second, other) } : {}),
  };
  const refuses = Object.values(row.own).some((answer) => answer.startsWith('result'));
  return refuses ? { ...row, writes: { ...METERED, ...row.writes } } : row;
}

/**
 * The files of rows, by path. A new file counts as soon as it is there. A file that a release contains
 * changes only with an entry in the amendments file, so new rows go in a file of their own.
 */
export const STORED: Readonly<Record<string, StoredRows>> = Object.fromEntries(
  Object.entries(
    import.meta.glob('./rows/**/*.json', { query: '?raw', import: 'default', eager: true }),
  ).map(([path, text]) => [path, JSON.parse(text) as StoredRows]),
);

/** The rows that are stored, as they are and as the matrix has them. */
const stored = Object.values(STORED).flatMap(({ route, rows }) =>
  rows.map((row) => rowOf(route, row)),
);
const storedKeys = new Set(stored.map(keyOf));

/** Every row of the matrix: what follows from the routes, except where a stored row says otherwise. */
export const MATRIX: readonly MatrixRow[] = [
  ...rowsOfRoutes(ROUTES).filter((row) => !storedKeys.has(keyOf(row))),
  ...stored,
];

/** Says whether a text is an answer the API can give. */
function isExpect(text: string): boolean {
  if (text === 'ok') return true;
  const [, status, code] = /^(?:result )?(\d{3}) (\w+)$/.exec(text) ?? [];
  return code !== undefined && String(ERROR_STATUS[code as ErrorCode]) === status;
}

/** What the files of rows get wrong: a name or an answer that does not exist, or a row there twice. */
export function problemsOfFiles(files: Readonly<Record<string, StoredRows>>): string[] {
  const problems: string[] = [];
  const known = new Set<string>();
  for (const [path, { route, rows }] of Object.entries(files))
    for (const row of rows) {
      const key = keyOf({ route, case: row.case });
      if (known.has(key)) problems.push(`${key}: there twice`);
      known.add(key);
      if (!Object.hasOwn(COLUMNS, row.as)) problems.push(`${path}, ${row.case}: no such level`);
      for (const [name, answer] of [row.own, row.other].flatMap((some) =>
        Object.entries(some ?? {}),
      )) {
        if (!['ok', 'guests', 'accounts', ...ACTORS].includes(name))
          problems.push(`${path}, ${row.case}: nobody is called ${name}`);
        if (!isExpect(answer)) problems.push(`${path}, ${row.case}: ${answer} is no answer`);
      }
    }
  return problems;
}

/** What a matrix lacks for a table of routes, the kinds of ops a phone sends, and the caps. */
export function problemsOf(
  routes: readonly RouteDef[],
  rows: readonly MatrixRow[],
  requests: Readonly<Record<string, unknown>>,
  caps: readonly string[],
): string[] {
  const names = new Set(routes.map(nameOf));
  const problems: string[] = [];
  for (const name of names) {
    const own = rows.filter((row) => row.route === name);
    if (!own.some((row) => row.case === BASE)) problems.push(`${name}: no row`);
    for (const actor of ACTORS)
      if (
        own.length === 0 ||
        own.some((row) => !row.own[actor] || (row.other && !row.other[actor]))
      )
        problems.push(`${name}: nothing expected for ${actor}`);
  }
  for (const kind of PHONE_KINDS)
    if (!rows.some((row) => row.route === 'POST /api/sync' && row.case === kind))
      problems.push(`${kind}: no row`);
  for (const row of rows) {
    if (!names.has(row.route)) problems.push(`${keyOf(row)}: no such route`);
    if (!Object.hasOwn(requests, keyOf(row))) problems.push(`${keyOf(row)}: no request`);
  }
  const keys = new Set(rows.map(keyOf));
  for (const key of Object.keys(requests))
    if (!keys.has(key)) problems.push(`${key}: a request without a row`);
  // Forgetting a name comes with the part of the app that does it.
  for (const cap of caps)
    if (cap !== 'forget' && !routes.some(({ limits }) => limits.includes(cap as CapName)))
      problems.push(`${cap}: a cap that no route has`);
  return problems;
}
