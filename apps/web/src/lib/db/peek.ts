import { DEFAULTS, type Settings } from './settings';

/** The name of the app's database. It stands here because the service worker must not load Dexie. */
export const DB_NAME = 'pitchkin';

/** How long a browser may take to answer; one that hangs must not keep the app from starting. */
const PATIENCE = 1_000;

/**
 * Reads one setting with the browser's own calls, for the service worker and for the first moment of a
 * page. It gives the default when there is no database or the browser refuses to open one, and never makes
 * one.
 */
export function peekSetting<K extends keyof Settings>(key: K): Promise<Settings[K]> {
  const usual = structuredClone(DEFAULTS[key]) as Settings[K];
  return new Promise((done) => {
    setTimeout(() => done(usual), PATIENCE);
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME);
    } catch {
      done(usual);
      return;
    }
    // It only comes when there is no database yet: taking it back leaves none.
    request.onupgradeneeded = () => request.transaction?.abort();
    request.onerror = () => done(usual);
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      try {
        const row = db.transaction('settings').objectStore('settings').get(key);
        row.onsuccess = () => {
          const found = row.result as { value: Settings[K] } | undefined;
          done(found === undefined ? usual : found.value);
        };
        row.onerror = () => done(usual);
      } catch {
        done(usual);
      } finally {
        // It closes once the read is over.
        db.close();
      }
    };
  });
}
