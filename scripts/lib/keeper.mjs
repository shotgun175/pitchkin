// Cleans up after a process that was killed and could not do it itself. The process makes a folder in the
// system's folder for temporary files, for keys that must not stay, and has this script watch it:
//
//   node keeper.mjs start <pid> <folder> [<lock>]
//
// When the process is gone and the folder is still there, the groups of processes that the folder names end,
// and the folder goes. So does the lock that the process had (folder-lock.mjs). A process that ends in the usual way deletes the folder, and nothing is left to do.
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './cli.mjs';
import { clearFolder, isAlive } from './folder-lock.mjs';

const PREFIX = 'pitchkin-keys-';
/** The file with one process id a line, each the first of a group. */
const GROUPS = 'groups';
/** How long to wait between two looks at the process, in milliseconds. */
export const LOOK_MS = 500;

/**
 * Makes a folder that is gone soon after this process, whatever ends it.
 *
 * @param {string} [lock] The folder that this process holds, to be let go for it when it is killed.
 * @returns {{ folder: string, add: (pids: number[]) => void, remove: () => void }} The folder, what notes
 *   groups of processes that have to end with this one, and what deletes the folder.
 */
export function keptFolder(lock) {
  const folder = mkdtempSync(join(tmpdir(), PREFIX));
  // Whoever kills a program with all that it started finds a process by the one that started it. So that one
  // ends at once, and nobody finds the second.
  const args = [fileURLToPath(import.meta.url), 'start', String(process.pid), folder];
  if (lock !== undefined) args.push(lock);
  spawn(process.execPath, args, { stdio: 'ignore', detached: true, windowsHide: true }).unref();
  return {
    folder,
    add: (pids) => appendFileSync(join(folder, GROUPS), pids.map((pid) => `${pid}\n`).join('')),
    remove: () => removeFolder(folder),
  };
}

/** @param {string} folder The folder; the last process that worked in it may still be going. */
const removeFolder = (folder) =>
  rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });

/**
 * Waits for the end of a process and cleans up after it.
 *
 * @param {number} pid The process.
 * @param {string} folder Its folder.
 * @param {string} [lock] The folder that it held.
 * @returns {Promise<void>} When everything is gone.
 */
async function watch(pid, folder, lock) {
  while (isAlive(pid)) {
    if (!existsSync(folder)) return;
    await new Promise((done) => setTimeout(done, LOOK_MS));
  }
  const groups = join(folder, GROUPS);
  // Windows has no groups, and ends what a Node process started with it.
  if (process.platform !== 'win32' && existsSync(groups)) {
    const { endGroup } = await import('../dev.mjs');
    const pids = readFileSync(groups, 'utf8').split('\n').map(Number).filter(Boolean);
    await Promise.all(pids.map((each) => endGroup(each)));
  }
  try {
    if (existsSync(folder)) removeFolder(folder);
  } finally {
    // Last, since the next one may start as soon as it is gone.
    if (lock !== undefined) await clearFolder(lock, pid);
  }
}

if (isMain(import.meta.url)) {
  const [mode, pid = '', folder = '', lock] = process.argv.slice(2);
  // It deletes nothing but a folder that keptFolder made.
  const isOurs = folder.startsWith(join(tmpdir(), PREFIX)) && !/[\\/]\.\.(?:[\\/]|$)/.test(folder);
  if (!/^[1-9]\d*$/.test(pid) || !isOurs) process.exitCode = 2;
  else if (mode === 'watch') await watch(Number(pid), folder, lock);
  else {
    const args = [fileURLToPath(import.meta.url), 'watch', pid, folder];
    if (lock !== undefined) args.push(lock);
    spawn(process.execPath, args, { stdio: 'ignore', detached: true, windowsHide: true }).unref();
  }
}
