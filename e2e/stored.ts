import type { Page } from '@playwright/test';

/** What a phone keeps at the address of a page. */
export type Stored = {
  /** The names of all databases. */
  databases: string[];
  /** The rows of each table; null when there is no database. */
  tables: Record<string, unknown[]> | null;
  /** The addresses in each cache. */
  caches: Record<string, string[]>;
  /** How many service workers are registered. */
  workers: number;
  /** The names in localStorage. */
  local: string[];
  /**
   * What is in sessionStorage, but for where the router was scrolled to: it writes that down when a page goes, so
   * also after a sign-out.
   */
  session: string[];
  /** Whether a push service has an address of the phone. */
  hasPush: boolean;
};

/** A phone on which nothing is left. */
export const NOTHING: Stored = {
  ...{
    databases: [],
    tables: null,
    caches: {},
    workers: 0,
    local: [],
    session: [],
    hasPush: false,
  },
};

/** Reads all that a phone keeps, and makes nothing by that. */
export function storedOn(page: Page): Promise<Stored> {
  return page.evaluate(async () => {
    const read = (): Promise<Record<string, unknown[]> | null> =>
      new Promise((done, failed) => {
        const open = indexedDB.open('pitchkin');
        // It went away between the question for its name and this. A new one is not wanted.
        open.onupgradeneeded = () => open.transaction?.abort();
        open.onerror = () => done(null);
        open.onsuccess = () => {
          const db = open.result;
          const names = [...db.objectStoreNames];
          const tx = db.transaction(names);
          const all = names.map((name) => [name, tx.objectStore(name).getAll()] as const);
          tx.onabort = () => failed(new Error('the database of the phone does not answer'));
          tx.oncomplete = () => {
            db.close();
            done(Object.fromEntries(all.map(([name, { result }]) => [name, result as unknown[]])));
          };
        };
      });
    const databases = (await indexedDB.databases()).map(({ name }) => name ?? '');
    const files: Record<string, string[]> = {};
    for (const name of await caches.keys())
      if (await caches.has(name))
        files[name] = (await (await caches.open(name)).keys()).map(({ url }) => url);
    const workers = await navigator.serviceWorker.getRegistrations();
    const addresses = await Promise.all(
      // WebKit has no push service outside of an installed app.
      workers.map(({ pushManager }) =>
        (pushManager as PushManager | undefined)?.getSubscription().catch(() => null),
      ),
    );
    return {
      databases,
      tables: databases.includes('pitchkin') ? await read() : null,
      caches: files,
      workers: workers.length,
      local: Object.keys(localStorage),
      session: Object.entries(sessionStorage).flatMap(([name, value]) => {
        // What the router writes has numbers and these words, and nothing of a person.
        const rest = value.replace(/"(?:resetIndex|scroll|x|y)"|null|undefined/g, '');
        return name.startsWith('sveltekit:') && !/[a-z]/i.test(rest) ? [] : [`${name}=${value}`];
      }),
      hasPush: addresses.some((address) => address != null),
    };
  });
}

/** Counts the rows of the tables that have some. */
export const countsOf = ({ tables }: Stored): Record<string, number> =>
  Object.fromEntries(
    Object.entries(tables ?? {}).flatMap(([name, rows]) =>
      rows.length > 0 ? [[name, rows.length] as const] : [],
    ),
  );
