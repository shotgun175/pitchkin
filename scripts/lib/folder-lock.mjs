// A folder that one process holds at a time. In it is a file named after that process. Whoever finds one
// whose process is gone takes the folder "next" in it instead, and so on. So each of them is taken by giving
// a folder a name that is free, which only one of several processes can do. (Renaming the file would not do:
// on Windows two processes can both rename the same file, one after the other, and both hear that it worked.)
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isAlive } from './keeper.mjs';

const NEXT = 'next';
/** What a system says when the name is taken, or when the folder around it has just gone. */
const NOT_FREE = new Set(['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES', 'ENOENT']);
/** How often to try while others come and go, and how long to wait in between, in milliseconds. */
const TRIES = 40;
const WAIT_MS = 50;

const pause = () => new Promise((done) => setTimeout(done, WAIT_MS));

/**
 * Gives a folder another name.
 *
 * @param {string} from Its name.
 * @param {string} to The other one.
 * @returns {boolean} Whether that worked; false when the name was not free.
 * @throws {Error} When it cannot work at all.
 */
function renamed(from, to) {
  try {
    renameSync(from, to);
    return true;
  } catch (error) {
    if (NOT_FREE.has(/** @type {NodeJS.ErrnoException} */ (error).code ?? '')) return false;
    throw error;
  }
}

/**
 * Finds who has a folder.
 *
 * @param {string} folder The folder.
 * @returns {number | undefined} The process, if it is still going.
 */
function holderOf(folder) {
  try {
    return readdirSync(folder)
      .map(Number)
      .find((pid) => pid > 0 && isAlive(pid));
  } catch {
    // It is not there, or went at this moment.
    return undefined;
  }
}

/**
 * Takes a folder for this process, also one that a process left behind that is gone.
 *
 * @param {string} folder The folder, which nothing else uses.
 * @returns {Promise<{ release: () => Promise<void> } | { holder: number }>} What lets it go again, or the
 *   process that has it.
 * @throws {Error} When the folder cannot be made.
 */
export async function takeFolder(folder) {
  const own = String(process.pid);
  const aside = `${folder}-${own}`;
  const remove = () => rmSync(aside, { recursive: true, force: true, maxRetries: 5 });
  /** @param {string} mine The folder that this process has. */
  const release = async (mine) => {
    for (let tries = 0; tries < TRIES && existsSync(join(mine, own)); tries += 1) {
      // The whole name at once. On Windows somebody who looks into it at this moment prevents that. If it
      // stays for good, it names a process that is gone soon.
      if (renamed(folder, aside)) break;
      await pause();
    }
    remove();
  };
  try {
    for (let tries = 0; tries < TRIES; tries += 1) {
      const around = [];
      let free = folder;
      while (existsSync(free)) {
        const holder = holderOf(free);
        if (holder !== undefined) return { holder };
        around.push(free);
        free = join(free, NEXT);
      }
      mkdirSync(aside, { recursive: true });
      writeFileSync(join(aside, own), '');
      if (renamed(aside, free)) {
        if (around.every((each) => holderOf(each) === undefined))
          return { release: () => release(free) };
        // The folders around it were let go and taken anew since the look at them.
        renamed(free, aside);
      }
      await pause();
    }
  } finally {
    remove();
  }
  throw new Error(`${folder} cannot be taken.`);
}
