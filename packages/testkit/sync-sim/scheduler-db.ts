import type { Db } from '../../../apps/worker/src/ports/db';
import type { Turns } from './stage';

/**
 * A database that waits for its turn before every batch, so that another request may read or write between
 * what a request read and what it writes.
 */
export function pausingDb(db: Db, turns: Turns): Db {
  return {
    ...db,
    batch: async (stmts) => {
      await turns.schedule(Promise.resolve(), 'batch');
      return db.batch(stmts);
    },
  };
}
