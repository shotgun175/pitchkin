import { OUTBOX_LOCK, SYNC_LOCK } from '../../../src/lib/sync';

/**
 * Counts what this page has the browser do: the transactions that are open, and who holds a lock of the sync or
 * waits for one. To ask the browser instead takes WebKit on Windows 15 ms each time, and says nothing of the
 * transactions.
 */
let open = 0;

const { transaction } = IDBDatabase.prototype;
IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...args) {
  const made = transaction.apply(this, args);
  open += 1;
  const over = (): void => void (open -= 1);
  // Exactly one of the two comes at the end of each.
  made.addEventListener('complete', over);
  made.addEventListener('abort', over);
  return made;
};

type Request = (this: LockManager, name: string, ...rest: unknown[]) => Promise<unknown>;
const locks = LockManager.prototype as unknown as { request: Request };
const { request } = locks;
locks.request = async function (name, ...rest) {
  const isOfSync = name === SYNC_LOCK || name === OUTBOX_LOCK;
  if (isOfSync) open += 1;
  try {
    return await request.call(this, name, ...rest);
  } finally {
    if (isOfSync) open -= 1;
  }
};

/** Says whether a store is asked, or a lock of the sync is held or waited for, in any tab of this page. */
export const isAtWork = (): boolean => open > 0;
