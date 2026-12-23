import { isObject, type BootstrapReply, type HistoryReply, type SyncReply } from '@pitchkin/engine';
import { canRead } from './apply';
import { rowsOn } from './bootstrap';

/** An answer that was read: its value, one from a newer server, or something that is no answer. */
export type Read<T> = { ok: T } | 'newer' | 'broken';

/** Says whether a value is a list of objects. */
const isList = (value: unknown): value is Record<string, unknown>[] =>
  Array.isArray(value) && value.every((entry) => isObject(entry));

/** Compares two versions number by number; a missing part counts as 0. */
export function isOlder(version: string, least: string): boolean {
  const [mine = [], theirs = []] = [version, least].map((text) =>
    text.split('.').map((part) => Number.parseInt(part, 10) || 0),
  );
  for (let at = 0; at < Math.max(mine.length, theirs.length); at += 1) {
    const difference = (mine[at] ?? 0) - (theirs[at] ?? 0);
    if (difference !== 0) return difference < 0;
  }
  return false;
}

/** Reads the answer to a sync by its outline; its op rows are read once it is known whose they are. */
export function readSync(body: unknown): SyncReply | null {
  if (!isObject(body) || !isObject(body['me']) || !isObject(body['config'])) return null;
  const { me, groups, gone, results, ops, config } = body as Record<string, unknown> & {
    me: Record<string, unknown>;
    config: Record<string, unknown>;
  };
  const isWhole =
    typeof me['tag'] === 'string' &&
    (me['account'] === null || typeof me['account'] === 'string') &&
    typeof config['min_version'] === 'string' &&
    [groups, gone, results, ops].every(isList);
  return isWhole ? (body as unknown as SyncReply) : null;
}

/** Every op row an answer to a sync brings, those of its conflicts too. */
export const rowsIn = ({ ops, results }: SyncReply): unknown[] => [
  ...ops,
  ...results.flatMap((result) =>
    result.status === 409 && result.code === 'conflict'
      ? [...(result.head === null ? [] : [result.head]), ...result.since]
      : [],
  ),
];

/** Reads a page of a load. */
export function readPage(body: unknown): Read<BootstrapReply> {
  if (!isObject(body) || !isList(body['ops'])) return 'broken';
  const { first, after, head_seq, epoch } = body;
  if (first !== null) {
    if (!isObject(first) || !isObject(first['group']) || !isObject(first['balances']))
      return 'broken';
    if (!isList(first['seats']) || !isList(first['recent'])) return 'broken';
  }
  if (!Number.isSafeInteger(head_seq) || !Number.isSafeInteger(epoch)) return 'broken';
  if (after !== null && typeof after !== 'string') return 'broken';
  const page = body as unknown as BootstrapReply;
  return canRead(rowsOn(page)) ? { ok: page } : 'newer';
}

/** Reads a page of older ops. */
export function readHistory(body: unknown): Read<HistoryReply> {
  if (!isObject(body) || !isList(body['ops']) || typeof body['more'] !== 'boolean') return 'broken';
  const page = body as unknown as HistoryReply;
  return canRead(page.ops) ? { ok: page } : 'newer';
}
