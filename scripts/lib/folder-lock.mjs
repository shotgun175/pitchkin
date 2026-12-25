// A folder that one process holds at a time, on one computer. In it is a file that names the process, and a
// port at which that process answers with a word of its own for as long as it lives. The number of the
// process alone would not do: the system gives it to another program some day.
//
// A holder that was killed leaves its folder behind. Whoever wants it then takes the folder "next" in it,
// and with that alone the right to put its own in the place of all. So a lock is only ever taken by giving a
// folder a name that is free, which one of several processes can do. (Renaming the file would not do: on
// Windows two processes can both rename the same file, one after the other, and both hear that it worked.)
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { join, relative } from 'node:path';

/** @typedef {{ pid: number, port: number, word: string }} Holder */

const FILE = 'holder';
const NEXT = 'next';
/** What a system says when the name is taken, or when the folder around it has just gone. */
const NOT_FREE = new Set(['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES', 'ENOENT']);
/** How often to try while others come and go, and how long to wait in between, in milliseconds. */
const TRIES = 40;
const WAIT_MS = 50;
/** How long a holder has to be there to count: one that only clears up is gone by then. */
const STAYS_MS = 500;
/** How long to wait for an answer, before the holder counts as busy. */
const ANSWER_MS = 1_000;

/** @param {number} [ms] @returns {Promise<void>} */
const pause = (ms = WAIT_MS) => new Promise((done) => setTimeout(done, ms));

/** @param {number} pid @returns {boolean} Whether there is such a process. */
export function isAlive(pid) {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error).code === 'EPERM';
  }
}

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

/** @param {string} folder @returns {Holder | null} Who left its name in it, if that can be read. */
function read(folder) {
  try {
    const { pid, port, word } = JSON.parse(readFileSync(join(folder, FILE), 'utf8'));
    return Number.isInteger(pid) && Number.isInteger(port) && typeof word === 'string'
      ? { pid, port, word }
      : null;
  } catch {
    return null;
  }
}

/**
 * Asks whether a holder is still there.
 *
 * @param {Holder} holder The holder.
 * @returns {Promise<boolean>} True when it answers with its word, or takes long to answer at all: it is
 *   busy then, and not gone.
 */
function answers({ pid, port, word }) {
  if (!isAlive(pid) || port < 1 || port > 65_535) return Promise.resolve(false);
  return new Promise((done) => {
    let said = '';
    const socket = connect({ host: '127.0.0.1', port });
    socket.setEncoding('utf8').on('data', (text) => (said += text));
    socket.once('error', () => done(false));
    socket.once('close', () => done(said === word));
    socket.setTimeout(ANSWER_MS, () => {
      done(true);
      socket.destroy();
    });
  });
}

/** @param {string} folder @returns {Promise<Holder | null>} Who has a folder and is still there. */
async function holderOf(folder) {
  const holder = read(folder);
  return holder !== null && (await answers(holder)) ? holder : null;
}

/**
 * Answers with a word until it is told to stop, or this process ends.
 *
 * @param {string} word The word.
 * @returns {Promise<{ port: number, stop: () => void }>} Where, and what stops it.
 */
async function answering(word) {
  const server = createServer((socket) => {
    // Whoever asked may be gone already.
    socket.on('error', () => undefined);
    socket.end(word);
  });
  await new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => done(undefined));
  });
  // It keeps no process alive that has nothing else to do.
  server.unref();
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  return { port, stop: () => void server.close() };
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
  const word = randomUUID();
  const aside = `${folder}-${word}`;
  const old = `${aside}-old`;
  const isMine = (/** @type {string} */ place) => read(place)?.word === word;
  /** @param {string} place */
  const remove = (place) => rmSync(place, { recursive: true, force: true, maxRetries: 5 });
  /**
   * Moves the whole lock away while a folder in it is this process's. On Windows somebody who reads in it
   * at this moment prevents that.
   *
   * @param {string} mine The folder of this process.
   * @param {string} to Where the lock goes.
   * @returns {Promise<boolean>} Whether it went.
   */
  const moveAway = async (mine, to) => {
    for (let tries = 0; tries < TRIES && isMine(mine); tries += 1) {
      if (renamed(folder, to)) return true;
      await pause();
    }
    return false;
  };
  const own = await answering(word);
  let isTaken = false;
  const release = async () => {
    await moveAway(folder, aside);
    own.stop();
    remove(aside);
  };
  /** The word of the holder that was there at the last look. */
  let seen = '';
  try {
    for (let tries = 0; tries < TRIES; tries += 1) {
      const around = [];
      let holder = null;
      let free = folder;
      while (holder === null && existsSync(free)) {
        holder = await holderOf(free);
        around.push(free);
        free = join(free, NEXT);
      }
      if (holder !== null) {
        if (holder.word === seen) return { holder: holder.pid };
        seen = holder.word;
        await pause(STAYS_MS);
        continue;
      }
      mkdirSync(aside, { recursive: true });
      writeFileSync(join(aside, FILE), JSON.stringify({ pid: process.pid, port: own.port, word }));
      if (renamed(aside, free)) {
        if (free === folder) isTaken = true;
        else {
          // The folders around it may have been let go and taken anew since the look at them. If not, they
          // stay as they are, since nobody but the one in the innermost folder moves them.
          const left = await Promise.all(around.map(holderOf));
          if (left.every((each) => each === null) && (await moveAway(free, old)))
            // Somebody may be quicker, and has it then.
            isTaken = renamed(join(old, relative(folder, free)), folder);
          else renamed(free, aside);
          remove(old);
        }
        if (isTaken) return { release };
      }
      await pause();
    }
  } finally {
    remove(aside);
    if (!isTaken) own.stop();
  }
  throw new Error(`${folder} cannot be taken. If no other run is going on, delete it.`);
}

/**
 * Deletes what a process left behind that was killed. If somebody else has the folder by now, it stays.
 *
 * @param {string} folder The folder.
 * @param {number} pid The process.
 * @returns {Promise<void>} When that is done.
 */
export async function clearFolder(folder, pid) {
  if (read(folder)?.pid !== pid) return;
  const taken = await takeFolder(folder);
  if ('release' in taken) await taken.release();
}
