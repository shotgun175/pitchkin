import {
  CommentStateSchema,
  ExpenseStateSchema,
  GroupStateSchema,
  KnownOpSchema,
  LIMITS,
  parseWith,
  PHONE_KINDS,
  SeatStateSchema,
  SyncRequestSchema,
  type OpKind,
  type Result,
} from '@pitchkin/engine';
import { HOSTILE_TEXT, type HostileText } from '@pitchkin/testkit';
import { beforeAll, describe, expect, it } from 'vitest';
import * as v from 'valibot';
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

/** The names of the items of a bill. No bill with items is taken yet. */
const LATER = ['expense.put s.items.lines[].name', 'expense.put s.fx.items0[].name'];

/** The places that take more than a fixed form without cleaning it, each with why that does no harm. */
const OPEN: Readonly<Record<string, string>> = {
  ...Object.fromEntries(
    ['signin', 'signup', 'fresh', 'password-changed'].map((route) => [
      `POST /api/auth/${route} idToken`,
      'a token that Google signed: it is checked, and not stored',
    ]),
  ),
  'POST /api/auth/reset email': 'goes to Google as it is, and is stored only as a hash',
  'POST /api/auth/recovery code': 'is compared by its hash, and not stored',
  'POST /api/auth/passkey/verify response': 'the passkey library reads it',
  'PUT /api/push/subscription endpoint': 'an address, whose host is on a list',
  'PUT /api/push/subscription keys.p256dh': 'has to be the bytes of a key',
  'PUT /api/push/subscription keys.auth': 'has to be the bytes of a key',
  'POST /api/sync client_version': 'one line of ASCII, which nothing stores',
  'POST /api/sync cursors': 'the keys have to be ids and the values whole numbers',
  'POST /api/sync diag.dirs': 'only directives on a list are kept, with whole numbers',
  'POST /api/sync ops[]': 'each kind of op has a schema, which this test reads by itself',
  'undo e': 'has to be the id of what it names',
  'version.restore e': 'has to be the id of what it names',
};

/** A place in a request that holds what somebody chose, as a path, and what checks it. */
type Found = { path: string; kind: 'cleaned' | 'open'; schema: GenericSchema };

/** Characters that no id, code or word of a list has, and one that every free text takes. */
const SHOWN = ['<', '"', '\u{202E}', '\u{200B}', '\u{D800}', '\u{0}', ' ', '\u{E9}'];
/** Texts of every length up to that of an id, made of each of them, alone and between letters. */
const PROBES = SHOWN.flatMap((each) =>
  Array.from({ length: 48 }, (_, i) => [each.repeat(i + 1), `a${each.repeat(i + 1)}b`]).flat(),
);

/** The hostile texts that are more than a word, which an id or a language may look like. */
const HARMFUL = HOSTILE_TEXT.map(({ text }) => text).filter((text) => !/^\w*$/.test(text));

/** Says whether a schema takes a text that has not the form of an id, a code or a date. */
const isOpen = (schema: GenericSchema): boolean =>
  [...HARMFUL, ...PROBES, `${'<'.repeat(9)}@example.com`].some(
    (text) => parseWith(schema, text).ok,
  );

/** What holds no text, whatever is sent. */
const PLAIN = new Set(['number', 'boolean', 'picklist', 'literal', 'null']);

/** The steps after the first of a schema that is a pipe, those of a pipe inside it among them. */
function stepsOf({ pipe }: Json): Json[] {
  if (!Array.isArray(pipe)) return [];
  const [first, ...steps] = pipe as [Json, ...Json[]];
  return [...stepsOf(first), ...steps];
}

/**
 * Finds every place of a schema that takes text without a fixed form, and every one whose content the
 * schema does not say. A kind of schema that this does not know fails, so nothing is passed over.
 */
function placesOf(schema: unknown, path = ''): Found[] {
  const each = schema as Json;
  const { type, wrapped, item, entries, options, key, value } = each;
  const inside = (name: string): string => (path === '' ? name : `${path}.${name}`);
  const steps = stepsOf(each);
  if (type === 'string') {
    // A step that changes the text cleans it. What it makes of a text is checked with each field.
    const cleans = steps.some((step) => step['type'] === 'transform');
    const isText = isOpen(schema as GenericSchema);
    return isText
      ? [{ path, kind: cleans ? 'cleaned' : 'open', schema: schema as GenericSchema }]
      : [];
  }
  // What is only known to be a list or an object is often read by a further schema.
  const further = steps.filter((step) => step['kind'] === 'schema' && step['type'] !== 'custom');
  if (type === 'custom' || type === 'unknown' || type === 'any')
    return further.length > 0
      ? further.flatMap((step) => placesOf(step, path))
      : [{ path, kind: 'open', schema: schema as GenericSchema }];
  if (type === 'strict_object')
    return Object.entries(entries as Json).flatMap(([name, inner]) =>
      placesOf(inner, inside(name)),
    );
  if (type === 'variant' || type === 'union')
    return (options as unknown[]).flatMap((option) => placesOf(option, path));
  if (type === 'array') return placesOf(item, `${path}[]`);
  if (type === 'record') return [...placesOf(key, `${path}{key}`), ...placesOf(value, `${path}{}`)];
  if (wrapped !== undefined) return placesOf(wrapped, path);
  if (!PLAIN.has(String(type))) throw new Error(`${path}: a schema of the kind ${String(type)}`);
  return [];
}

/** The kinds of the ops that a schema of one op is for. */
function kindsOf({ entries }: { entries: { k: unknown } }): string[] {
  const { literal, options } = entries.k as { literal?: string; options?: string[] };
  return options ?? [literal ?? ''];
}

/** The schemas of the bodies that a handler reads by itself. */
const OWN_SCHEMAS: Readonly<Record<string, GenericSchema>> = {
  'POST /api/sync': SyncRequestSchema,
};

/** Every such place of the routes and of the ops, by the name it has in the lists above. */
function everyPlace(): Map<string, Found> {
  const ofRoutes = ROUTES.flatMap((route) => {
    const schema = route.schema?.() ?? OWN_SCHEMAS[nameOf(route)];
    // What a route reads by itself has to be known here.
    if (schema === undefined && route.body !== null) throw new Error(`${nameOf(route)} has a body`);
    return schema === undefined
      ? []
      : placesOf(schema).map((found) => [`${nameOf(route)} ${found.path}`, found] as const);
  });
  const ofOps = KnownOpSchema.options.flatMap((option) =>
    kindsOf(option).flatMap((kind) =>
      placesOf(option).map((found) => [`${kind} ${found.path}`, found] as const),
    ),
  );
  const ofStates = Object.entries(STATES).flatMap(([kind, state]) =>
    state === null
      ? []
      : placesOf(state.schema, state.key).map((found) => [`${kind} ${found.path}`, found] as const),
  );
  // The state in an op is any object to the schema of the op. The one of its kind stands for it.
  const states = new Set(
    Object.entries(STATES).flatMap(([kind, state]) => (state ? [`${kind} ${state.key}`] : [])),
  );
  return new Map([...ofRoutes, ...ofOps, ...ofStates].filter(([name]) => !states.has(name)));
}

let world: World;
beforeAll(async () => {
  prepare();
  world = await buildWorld();
  await keepLedger();
}, 60_000);

const PLACES = everyPlace();

/** The key of a request: a plain name is an op of a sync. */
const keyOf = ({ request }: Field): string =>
  request.startsWith('POST') ? request : `POST /api/sync, ${request}`;

/** Puts a text at a place in an object, which gets it when it is not there. */
function put(target: Json, [key = '', ...rest]: readonly string[], text: string): void {
  if (rest.length === 0) target[key] = text;
  else put(target[key] as Json, rest, text);
}

/** What a schema says of a text. */
const checked = (name: string, text: string): Result<string> =>
  parseWith(PLACES.get(name)?.schema as GenericSchema<string, string>, text);

/** What no stored text holds: control characters, turned directions, zero width and half a character. */
const UNSEEN = /[\p{Cc}\p{Cs}\u{202A}-\u{202E}\u{2066}-\u{2069}\u{200B}\u{2060}\u{FEFF}]/u;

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
    expect(lines === true ? wanted.value.replaceAll('\n', '') : wanted.value, what).not.toMatch(
      UNSEEN,
    );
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
  /** The names of the places of a kind. */
  const namesOf = (kind: Found['kind']): string[] =>
    [...PLACES].flatMap(([name, found]) => (found.kind === kind ? [name] : [])).sort();

  it('is cleaned, whatever route or op of a phone has it, or is open for a reason', () => {
    expect(Object.keys(STATES).sort()).toEqual([...PHONE_KINDS].sort());
    expect(namesOf('cleaned')).toEqual([...Object.keys(FIELDS), ...LATER].sort());
    expect(namesOf('open')).toEqual(Object.keys(OPEN).sort());
  });

  it('is found when a schema has a new one, at any depth and in any form', () => {
    const mood = v.pipe(v.string(), v.maxLength(3));
    const found = placesOf(
      v.pipe(
        v.strictObject({
          mood,
          maybe: v.exactOptional(v.nullable(mood)),
          list: v.pipe(
            v.pipe(v.custom(Array.isArray), v.array(v.strictObject({ mood }))),
            v.minLength(1),
          ),
          map: v.record(mood, v.variant('k', [v.strictObject({ k: v.literal('a'), mood })])),
          any: v.unknown(),
          clean: v.pipe(
            v.string(),
            v.transform((text) => text.trim()),
          ),
          id: v.pipe(v.string(), v.regex(/^[a-z0-9]{10}$/)),
        }),
        v.check(() => true),
      ),
    );
    expect(found.map(({ path, kind }) => `${path} ${kind}`)).toEqual([
      ...['mood open', 'maybe open', 'list[].mood open', 'map{key} open', 'map{}.mood open'],
      ...['any open', 'clean cleaned'],
    ]);
    expect(() => placesOf(v.strictObject({ a: v.bigint() }))).toThrow('a: a schema of the kind');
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
