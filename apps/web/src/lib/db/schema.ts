// The database of the phone. Phones have databases of every version that was ever shipped, so a version
// is never changed once it is out. A new one gets its number, its upgrade and a fixture of its own in
// test/browser/fixtures, and the older fixtures stay as they are: upgrade.test.ts opens each of them.
import type { AccountEvent, OpRecord, SeatView } from '@pitchkin/engine';
import Dexie, { type Table } from 'dexie';
import { reloadPage } from '../app/page';
import type { LocalEntity, LocalGroup, OutboxItem, SyncMeta } from '../sync';
import { DB_NAME } from './peek';
import type { SignupState } from './settings';

export { DB_NAME };

/** What `openDb` takes. */
type Options = {
  name?: string;
  /** Called once when the database is gone: this page must not go on. */
  deleted?: () => void;
  /** Settles when this tab may let go, so that another one can upgrade the database. */
  upgrade?: () => Promise<void>;
  /** Loads the page again, once this tab has let go. */
  reload?: () => void;
};

/** The database, as a connection that never makes a new one in place of one that was deleted. */
export class PitchkinDb extends Dexie {
  declare readonly meta: Table<{ key: 'sync'; value: Partial<SyncMeta> }, string>;
  declare readonly groups: Table<LocalGroup, string>;
  declare readonly seats: Table<SeatView & { g: string }, [string, string]>;
  declare readonly entities: Table<LocalEntity, [string, string]>;
  declare readonly ops: Table<OpRecord, [string, number]>;
  declare readonly outbox: Table<OutboxItem, string>;
  declare readonly events: Table<AccountEvent, number>;
  declare readonly settings: Table<{ key: string; value: unknown }, string>;
  declare readonly signup: Table<{ key: string; value: SignupState }, string>;
  /** Says that this page has let go of the database and opens it no more. */
  isOver: boolean;

  /** Creates a connection, which opens at the first question. */
  constructor(name: string) {
    // Its cache would answer with rows that others hold too.
    super(name, { chromeTransactionDurability: 'strict', cache: 'disabled' });
    this.isOver = false;
    // i18n-lint words: the keys and the indexes of the tables
    this.version(1).stores({
      meta: 'key',
      groups: 'id',
      seats: '[g+id], g',
      entities: '[g+id], [g+kind]',
      ops: '[group_id+seq], [group_id+entity_id+seq]',
      outbox: 'id, &n',
      events: 'seq',
      settings: 'key',
      signup: 'key',
    });
  }

  /** Lets go for good, unless it is told that it may open again. */
  override close(o: { disableAutoOpen: boolean } = { disableAutoOpen: true }): void {
    if (o.disableAutoOpen) this.isOver = true;
    super.close(o);
  }
}

/**
 * Gives a connection to the database. When another tab deletes the database, or the browser empties its
 * storage, the connection is over and `deleted` is told; when another tab brings a new version, it lets
 * go as soon as `upgrade` has settled, and the page loads again.
 */
export function openDb(o: Options = {}): PitchkinDb {
  const { name = DB_NAME, deleted, upgrade, reload = reloadPage } = o;
  const db = new PitchkinDb(name);
  let wasOpen = false;
  let isLeaving = false;

  /** Ends this page's use of a database that is gone. */
  const end = (): void => {
    if (db.isOver) return;
    db.close();
    deleted?.();
  };
  /** Lets another tab upgrade the database once nothing here is in the way. */
  const leave = async (): Promise<void> => {
    await upgrade?.().catch(() => undefined);
    if (db.isOver) return;
    db.close();
    reload();
  };

  db.on('versionchange', (event) => {
    // One that was closed while it opened got its connection only after that, and nobody else closes it.
    if (db.isOver) db.close();
    else if (!event.newVersion) end();
    else if (!isLeaving) {
      isLeaving = true;
      void leave();
    }
    // Dexie's own handler comes after this one: it would let the next question make a new database.
    return false;
  });
  db.on('populate', () => {
    if (!wasOpen) return;
    end();
    // The one that is being made goes with this.
    throw new Dexie.DatabaseClosedError('deleted');
  });
  db.on(
    'ready',
    () => {
      wasOpen = true;
      // The browser closed it, for want of memory or because it emptied its storage: a look tells.
      db.backendDB().addEventListener('close', () => {
        setTimeout(() => {
          if (!db.isOver) void db.open().catch(() => undefined);
        }, 0);
      });
    },
    true,
  );
  return db;
}
