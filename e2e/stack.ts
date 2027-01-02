// What the servers of the end-to-end tests and the tests themselves have to agree on. Node reads this file
// for scripts/e2e-stack.mjs too, so it imports nothing but Node's own modules.
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/** The repository root. */
export const ROOT = join(import.meta.dirname, '..');
/** The databases of the running stack, new at each start, and beside them the blocks that are taken. */
export const STATE = join(ROOT, '.wrangler', 'e2e-state');
export const TAKEN = join(STATE, 'invites');
/** Says which process works with these databases. */
export const LOCK = join(ROOT, '.wrangler', 'e2e-lock');
/** What the servers of the last run said. CI keeps the folder when a test fails. */
export const LOG = join(ROOT, 'e2e', 'test-results', 'stack.log');

/** Where the sign-in emulator answers. The Worker and the build name this address, so it is fixed. */
export const EMULATOR = 'http://127.0.0.1:9099';

/**
 * The port of the app and the API.
 *
 * @param given Another one than the usual, from E2E_PORT.
 */
export function appPort(given = process.env['E2E_PORT'] ?? ''): number {
  const port = given === '' ? 5173 : Number.parseInt(given, 10);
  if (String(port) !== (given === '' ? '5173' : given) || port < 1_024 || port > 65_535)
    throw new Error('E2E_PORT is not a port from 1024 to 65535');
  return port;
}

/** A link to an invite or a group: its two halves, and the path that holds both. */
export type Link = { id: string; secret: string; path: string };

/** Bytes that are the same in every run, so that the stack and the tests make the same invites. */
const derived = (what: string): Buffer =>
  createHash('sha256').update(`pitchkin end-to-end ${what}`).digest();

const inviteFrom = (id: string, secret: Buffer): Link => {
  const text = secret.toString('base64url');
  return { id, secret: text, path: `/i/${id}#${text}` };
};

/** How many tests can take a block of invites, and how many a block has. */
export const BLOCKS = 400;
export const BLOCK_SIZE = 50;

/** The invite with a number from 0. They are good for nothing but the databases in STATE. */
export const inviteOf = (index: number): Link =>
  inviteFrom(
    derived(`invite ${index}`).subarray(0, 16).toString('base64url'),
    derived(`secret ${index}`),
  );

/** The invite of the first account, which becomes the owner's. A run can use it once. */
export const OWNER_INVITE: Link = inviteFrom('owner', derived('owner'));

/**
 * Takes a block of invites that no other process has. Making a folder either works or says that it is
 * there, also when two processes try at the same moment.
 */
export function takeBlock(taken: string): number {
  for (let block = 0; block < BLOCKS; block += 1)
    try {
      mkdirSync(join(taken, String(block)));
      return block;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  throw new Error('every end-to-end invite is used');
}

/** Hands out invites one by one, from a block of its own at a time. */
export function handOut(taken: string): () => Link {
  let [next, end] = [0, 0];
  return () => {
    if (next === end) {
      next = takeBlock(taken) * BLOCK_SIZE;
      end = next + BLOCK_SIZE;
    }
    next += 1;
    return inviteOf(next - 1);
  };
}
