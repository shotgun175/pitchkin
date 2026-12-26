import { DEFAULTS, type Settings } from './defaults';

/** The name of the app's database. It stands here because the service worker must not load Dexie. */
export const DB_NAME = 'pitchkin';

/** How long a browser may take to answer; one that hangs must not keep the app from starting. */
const PATIENCE = 1_000;
/** The same for an answer on which it depends whether everything is deleted. */
const LONG_PATIENCE = 5_000;

/**
 * Opens the database as it is, asks one of its tables one question, and closes it again. It never makes a
 * database.
 *
 * @param name The database.
 * @param table The table.
 * @param ask Asks it.
 * @param none What to answer when there is no database.
 * @param unknown What to answer when nobody can say.
 * @param patience How long to wait for the browser.
 */
function peek<T, U>(
  name: string,
  table: string,
  ask: (rows: IDBObjectStore) => IDBRequest<T>,
  { none, unknown }: { none: T | U; unknown: T | U },
  patience = PATIENCE,
): Promise<T | U> {
  return new Promise((done) => {
    setTimeout(() => done(unknown), patience);
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(name);
    } catch {
      done(unknown);
      return;
    }
    // It only comes when there is no database yet: taking it back leaves none.
    request.onupgradeneeded = () => {
      done(none);
      request.transaction?.abort();
    };
    request.onerror = () => done(unknown);
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      try {
        const answer = ask(db.transaction(table).objectStore(table));
        answer.onsuccess = () => done(answer.result);
        answer.onerror = () => done(unknown);
      } catch {
        done(unknown);
      } finally {
        // It closes once the read is over.
        db.close();
      }
    };
  });
}

/**
 * Counts the changes that wait on this phone to be sent, for an app that cannot use its database.
 *
 * @returns Null when nobody can say.
 */
export const peekUnsent = (name: string = DB_NAME): Promise<number | null> =>
  peek<number, null>(name, 'outbox', (rows) => rows.count(), { none: 0, unknown: null });

/**
 * Reads which device this phone is, for a page that has closed its connection.
 *
 * @returns The tag; null when nobody is here, or when nobody can say.
 */
export async function peekTag(name: string): Promise<string | null> {
  type Row = { value: { identity?: { tag: string } | null } } | undefined;
  const row = await peek<Row, undefined>(
    name,
    'meta',
    (rows) => rows.get('sync') as IDBRequest<Row>,
    { none: undefined, unknown: undefined },
    LONG_PATIENCE,
  );
  return row?.value.identity?.tag ?? null;
}

/**
 * Reads one setting with the browser's own calls, for the service worker and for the first moment of a
 * page. It gives the default when there is no database or the browser refuses to open one, and never makes
 * one.
 */
export async function peekSetting<K extends keyof Settings>(key: K): Promise<Settings[K]> {
  const row = await peek<{ value: Settings[K] } | undefined, undefined>(
    DB_NAME,
    'settings',
    (rows) => rows.get(key) as IDBRequest<{ value: Settings[K] } | undefined>,
    { none: undefined, unknown: undefined },
  );
  return row === undefined ? (structuredClone(DEFAULTS[key]) as Settings[K]) : row.value;
}
