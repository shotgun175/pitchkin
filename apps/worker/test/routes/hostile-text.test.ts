import {
  CommentStateSchema,
  ExpenseStateSchema,
  GroupStateSchema,
  LIMITS,
  parseWith,
  PHONE_KINDS,
  SeatStateSchema,
  type OpKind,
  type Result,
} from '@pitchkin/engine';
import { HOSTILE_TEXT, type HostileText } from '@pitchkin/testkit';
import { beforeAll, describe, expect, it } from 'vitest';
import type { GenericSchema } from 'valibot';
import { ROUTES } from '../../src/routes';
import type { Actor } from '../authz/actors';
import { keepLedger, takeChanges, type Change } from '../authz/ledger';
import { nameOf } from '../authz/matrix';
import { REQUESTS } from '../authz/requests';
import { prepare, resultsOf, send, type Answer } from '../authz/sending';
import { buildWorld, type World } from '../authz/world';

type Json = Record<string, unknown>;

/** A field in which a person types: the request that carries it, and where it ends up. */
type Field = {
  /** The request, by its key in the matrix, and who sends it. */
  request: string;
  as: Actor;
  /** Where the text is: in the op of a sync, else in the body. */
  path: readonly string[];
  /** The most characters that a reader sees. */
  limit: number;
  /** Notes and comments keep their lines. */
  lines?: true;
  /** What the field takes when the text is too long: a name is shown at the name. */
  tooLong: 'name_invalid' | 'rejected' | 'invalid';
  /** The columns that hold the text beside the op, as table.column. */
  columns: readonly string[];
  /** Takes away what cannot be there together with the field. */
  without?: string;
};

const FIELDS: Readonly<Record<string, Field>> = {
  'group.create s.name': {
    ...{ request: 'group.create', as: 'account', path: ['s', 'name'], limit: LIMITS.groupName },
    ...{ tooLong: 'name_invalid', columns: ['groups.name'] },
  },
  'group.create create.seat.name': {
    ...{ request: 'group.create', as: 'account', path: ['create', 'seat', 'name'] },
    ...{ limit: LIMITS.seatName, tooLong: 'name_invalid', columns: ['seats.name'] },
  },
  'group.set p.name': {
    ...{ request: 'group.set', as: 'account', path: ['p', 'name'], limit: LIMITS.groupName },
    ...{ tooLong: 'name_invalid', columns: ['groups.name'] },
  },
  'seat.add s.name': {
    ...{ request: 'seat.add', as: 'guest', path: ['s', 'name'], limit: LIMITS.seatName },
    ...{ tooLong: 'name_invalid', columns: ['seats.name'] },
  },
  'seat.add s.hh': {
    ...{ request: 'seat.add', as: 'guest', path: ['s', 'hh'], limit: LIMITS.household },
    ...{ tooLong: 'rejected', columns: ['seats.household'] },
  },
  'seat.set p.name': {
    ...{ request: 'seat.set', as: 'guest', path: ['p', 'name'], limit: LIMITS.seatName },
    ...{ tooLong: 'name_invalid', columns: ['seats.name'] },
  },
  'seat.set p.hh': {
    ...{ request: 'seat.set', as: 'guest', path: ['p', 'hh'], limit: LIMITS.household },
    ...{ tooLong: 'rejected', columns: ['seats.household'] },
  },
  'expense.put s.d': {
    ...{ request: 'expense.put', as: 'guest', path: ['s', 'd'], limit: LIMITS.description },
    ...{ tooLong: 'rejected', columns: [] },
  },
  'expense.put s.notes': {
    ...{ request: 'expense.put', as: 'guest', path: ['s', 'notes'], limit: LIMITS.note },
    ...{ lines: true, tooLong: 'rejected', columns: [] },
  },
  'comment.add s.text': {
    ...{ request: 'comment.add', as: 'guest', path: ['s', 'text'], limit: LIMITS.comment },
    ...{ lines: true, tooLong: 'rejected', columns: [] },
  },
  'POST /api/join newSeatName': {
    ...{ request: 'POST /api/join, base', as: 'anonymous', path: ['newSeatName'] },
    ...{ limit: LIMITS.seatName, tooLong: 'name_invalid', columns: ['seats.name'] },
    without: 'seat',
  },
  'POST /api/auth/signup displayName': {
    ...{ request: 'POST /api/auth/signup, base', as: 'anonymous', path: ['displayName'] },
    ...{ limit: LIMITS.displayName, tooLong: 'name_invalid', columns: ['accounts.display_name'] },
  },
  'POST /api/auth/passkey/verify displayName': {
    ...{ request: 'POST /api/auth/passkey/verify, to sign up', as: 'anonymous' },
    ...{ path: ['displayName'], limit: LIMITS.displayName, tooLong: 'name_invalid' },
    columns: ['accounts.display_name'],
  },
  'POST /api/auth/passkey/verify label': {
    ...{ request: 'POST /api/auth/passkey/verify, to add one', as: 'accountFresh' },
    ...{ path: ['label'], limit: LIMITS.passkeyLabel, tooLong: 'invalid' },
    columns: ['passkeys.label'],
  },
};

/** The state that an op of a phone brings, by its kind; null for one that brings no text. */
const STATES: Partial<Record<OpKind, { key: 's' | 'p'; schema: GenericSchema } | null>> = {
  'group.create': { key: 's', schema: GroupStateSchema },
  'group.set': { key: 'p', schema: GroupStateSchema },
  'seat.add': { key: 's', schema: SeatStateSchema },
  'seat.set': { key: 'p', schema: SeatStateSchema },
  'expense.put': { key: 's', schema: ExpenseStateSchema },
  'comment.add': { key: 's', schema: CommentStateSchema },
  ...{ 'group.delete': null, 'group.restore': null, 'expense.delete': null },
  ...{ 'comment.delete': null, undo: null, 'version.restore': null },
  ...{ 'link.set': null, 'link.reset': null },
};

/** A number in a query, which its schema reads from the text. */
const NUMBERS = ['GET /api/groups/:group/history before'];

/** The names of the items of a bill. No bill with items is taken yet. */
const LATER = ['expense.put s.items.lines[].name', 'expense.put s.fx.items0[].name'];

/** A field that takes typed text, as a path, and what checks it. */
type Found = [path: string, schema: GenericSchema];

/** Finds the fields of a schema that take typed text: they are the ones that change what they get. */
function textFields(schema: unknown, path = ''): Found[] {
  if (typeof schema !== 'object' || schema === null) return [];
  const each = schema as Json;
  const { type, pipe, wrapped, item, entries, options, value } = each;
  if (Array.isArray(pipe)) {
    const [first, ...steps] = pipe as Json[];
    if (first?.['type'] === 'string' && steps.some((step) => step['type'] === 'transform'))
      return [[path, schema as GenericSchema]];
    return [first, ...steps].flatMap((step) => textFields(step, path));
  }
  if (typeof entries === 'object' && entries !== null)
    return Object.entries(entries).flatMap(([key, inner]) =>
      textFields(inner, path === '' ? key : `${path}.${key}`),
    );
  if (Array.isArray(options)) return options.flatMap((option) => textFields(option, path));
  if (type === 'array') return textFields(item, `${path}[]`);
  if (type === 'record') return textFields(value, `${path}{}`);
  return textFields(wrapped, path);
}

/** Every field of the routes and of the ops that takes typed text, by the name it has in FIELDS. */
function everyField(): Map<string, GenericSchema> {
  const ofRoutes = ROUTES.flatMap((route) =>
    textFields(route.schema?.()).map(([path, schema]): Found => [
      `${nameOf(route)} ${path}`,
      schema,
    ]),
  );
  const ofOps = Object.entries(STATES).flatMap(([kind, state]) =>
    state === null
      ? []
      : textFields(state.schema).map(([path, schema]): Found => [
          `${kind} ${state.key}.${path}`,
          schema,
        ]),
  );
  return new Map([...ofRoutes, ...ofOps]);
}

let world: World;
beforeAll(async () => {
  prepare();
  world = await buildWorld();
  await keepLedger();
}, 60_000);

/** The key of a request: a plain name is an op of a sync. */
const keyOf = ({ request }: Field): string =>
  request.startsWith('POST') ? request : `POST /api/sync, ${request}`;

/** Puts a text at a place in an object, which gets it when it is not there. */
function put(target: Json, [key = '', ...rest]: readonly string[], text: string): void {
  if (rest.length === 0) target[key] = text;
  else put(target[key] as Json, rest, text);
}

/** What a schema says of a text. */
const checked = (name: string, text: string): Result<string> => {
  // The name that comes with a new group is checked as the name of a seat is.
  const field = name === 'group.create create.seat.name' ? 'seat.add s.name' : name;
  return parseWith(everyField().get(field) as GenericSchema<string, string>, text);
};

/** Sends a text in a field. */
async function sendText(field: Field, text: string): Promise<{ answer: Answer; bytes: number }> {
  const { people, groups } = world;
  const setting = { world, person: people[field.as], group: groups.own, stranger: groups.other };
  const sent = await REQUESTS[keyOf(field)]?.({ ...setting, config: prepare() });
  if (sent === undefined) throw new Error('no such request');
  const body = structuredClone(sent.body) as Json;
  if (field.without !== undefined) delete body[field.without];
  put(
    field.request.startsWith('POST') ? body : ((body['ops'] as Json[])[0] as Json),
    field.path,
    text,
  );
  const answer = await send({ ...sent, body }, people[field.as].cookie);
  return { answer, bytes: new TextEncoder().encode(JSON.stringify(body)).byteLength };
}

/** What an answer is: its status and its code, or those of its one op. */
function outcomeOf(answer: Answer): [number, unknown] {
  if (answer.status !== 200) return [answer.status, answer.body['code']];
  const [result] = resultsOf(answer);
  if (result === undefined || result.status === 200) return [200, 'ok'];
  return [result.status, result.code];
}

/** The columns of a device that count what it read. */
const METERS = new Set(['rows_day', 'rows_n']);
/** The rows that a request wrote beyond its counts. */
const written = (changes: readonly Change[]): Change[] =>
  changes.filter(({ table, columns }) => {
    if (table === 'devices' && columns.length > 0)
      return !columns.every((each) => METERS.has(each));
    return table !== 'counters' && table !== 'usage_daily';
  });

/** What the ledger holds of a field after a request: in the columns, and in the ops. */
function stored({ request, path, columns }: Field, changes: readonly Change[]): unknown[] {
  const inColumns = columns.map((name) => {
    const [table, column = ''] = name.split('.');
    const isNew = (change: Change): boolean =>
      change.table === table && (change.before === null || change.columns.includes(column));
    return changes.find(isNew)?.after?.[column];
  });
  const key = path.at(-1) === 'newSeatName' ? 'name' : (path.at(-1) as string);
  const isSeat = path.includes('seat');
  const ops = changes
    .filter(({ table }) => table === 'ops')
    .map(({ after }) => after as { kind: string; state: string })
    .filter(({ kind }) => !kind.startsWith('link.') && kind !== 'device.join')
    .filter(({ kind }) => request !== 'group.create' || kind === (isSeat ? 'seat.add' : request))
    .map(({ state }) => (JSON.parse(state) as Json)[key]);
  return [...inColumns, ...ops];
}

/** Sends a text in a field, and checks that the answer and the ledger are what the engine says. */
async function check(name: string, { what, text, line }: HostileText): Promise<void> {
  const field = FIELDS[name] as Field;
  const { answer, bytes } = await sendText(field, text);
  const changes = written(await takeChanges());
  const { request, lines, tooLong } = field;
  const isSync = !request.startsWith('POST');
  const cap = ROUTES.find((route) => keyOf(field).startsWith(`${nameOf(route)},`))?.body?.cap ?? 0;
  const wanted = checked(name, text);
  expect(answer.headers.get('x-content-type-options')).toBe('nosniff');
  expect(answer.headers.get('content-type')).toMatch(/^application\/(problem\+)?json/);

  if (line === null) expect(wanted.ok, `${what} shows nothing`).toBe(false);
  if (wanted.ok) {
    if (lines !== true && line !== null) expect(wanted.value).toBe(line);
    expect(outcomeOf(answer), what).toEqual([200, 'ok']);
    const texts = stored(field, changes);
    expect(texts.length, what).toBeGreaterThan(0);
    expect(new Set(texts), what).toEqual(new Set([wanted.value]));
    return;
  }
  const code = wanted.issues[0]?.code === 'name_invalid' ? 'name_invalid' : tooLong;
  if (bytes > cap) expect(outcomeOf(answer), what).toEqual([413, 'too_large']);
  else expect(outcomeOf(answer), what).toEqual([code === 'invalid' ? 400 : 422, code]);
  expect(isSync ? answer.status : 0, what).toBe(isSync ? 200 : 0);
  expect(changes, what).toEqual([]);
}

describe('a text field', () => {
  it('is on the list when a route or an op of a phone has it', () => {
    expect(Object.keys(STATES).sort()).toEqual([...PHONE_KINDS].sort());
    const known = [...Object.keys(FIELDS), ...NUMBERS, ...LATER];
    // The sync checks its ops one by one, so the name in a create is not found in a schema.
    const found = [...everyField().keys(), 'group.create create.seat.name'];
    expect(found.sort()).toEqual(known.sort());
  });

  it.each(Object.keys(FIELDS))(
    '%s stores hostile text as the engine cleans it, or refuses it',
    async (name) => {
      for (const each of HOSTILE_TEXT) await check(name, each);
    },
    120_000,
  );

  it.each(Object.keys(FIELDS))(
    '%s takes a text of its full length, and none that is longer',
    async (name) => {
      const { limit } = FIELDS[name] as Field;
      const full = '\u{E9}'.repeat(limit);
      await check(name, { what: 'a full text', text: full, line: full });
      expect(checked(name, full).ok).toBe(true);
      await check(name, { what: 'one letter more', text: `${full}x`, line: `${full}x` });
      expect(checked(name, `${full}x`).ok).toBe(false);
    },
  );
});

/** The places of every text in a value, but for those of one key. */
function textsIn(value: unknown, path: string[] = []): string[][] {
  if (typeof value === 'string') return [path];
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, each]) => textsIn(each, [...path, key]));
}

/** What no other field may store: markup, a turned direction, half a character, and nothing at all. */
const ELSEWHERE = ['a script tag', 'a turned direction', 'a high half alone', 'only zero width'];

describe('a field that takes no typed text', () => {
  const keys = Object.keys(REQUESTS).filter((key) => /, (base|to sign up|to add one)$/.test(key));
  it.each(keys)(
    '%s does not fail for hostile text, and stores none of it',
    async (key) => {
      const { people, groups } = world;
      const person = people.accountFresh;
      const setting = { world, person, group: groups.own, stranger: groups.other };
      const plain = await REQUESTS[key]?.({ ...setting, config: prepare() });
      if (plain === undefined) throw new Error('no such request');
      const places = textsIn(plain.body).filter(
        (path) => !['displayName', 'label'].includes(path[0] ?? ''),
      );
      for (const path of places)
        for (const { what, text } of HOSTILE_TEXT.filter((each) => ELSEWHERE.includes(each.what))) {
          const body = structuredClone(plain.body) as Json;
          put(body, path, text);
          const answer = await send({ ...plain, body }, person.cookie);
          const changes = written(await takeChanges());
          expect(answer.status, `${path.join('.')}: ${what}`).toBeLessThan(500);
          expect(JSON.stringify(changes), `${path.join('.')}: ${what}`).not.toContain(
            JSON.stringify(text).slice(1, -1),
          );
        }
    },
    60_000,
  );
});
