// Makes secrets and hands them to wrangler. A value is on wrangler's standard input and nowhere else: no
// argument, no variable of the environment, no file, no printed line.
import { spawn } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ownRoot } from './git.mjs';
import { wranglerEntry } from './wrangler.mjs';

/** The environments that are deployed, each with its name in wrangler.jsonc; production is the top level. */
const DEPLOYED = new Map([
  ['staging', 'staging'],
  ['production', ''],
]);

/**
 * Makes a server key.
 *
 * @returns {string} 32 random bytes as base64url.
 */
export function serverKey() {
  return randomBytes(32).toString('base64url');
}

/**
 * Makes the pair of keys that signs push messages.
 *
 * @returns {{ privateKey: string, publicKey: string }} The private key as a JWK, and the public key as
 *   browsers take it: an uncompressed point as base64url.
 */
export function vapidPair() {
  const jwk = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({
    format: 'jwk',
  });
  const point = [jwk.x ?? '', jwk.y ?? ''].map((part) => Buffer.from(part, 'base64url'));
  return {
    privateKey: JSON.stringify(jwk),
    publicKey: Buffer.concat([Buffer.of(4), ...point]).toString('base64url'),
  };
}

/** The file of the Worker of this repository. */
const ROOT_CONFIG = resolve(ownRoot(), 'wrangler.jsonc');

/**
 * Says whether a config file is the one of this repository, however its path is written.
 *
 * @param {string} config The path.
 * @returns {boolean} True when it is.
 */
function isRootConfig(config) {
  const real = (/** @type {string} */ path) =>
    existsSync(path) ? realpathSync.native(path) : path;
  return real(resolve(config)) === real(ROOT_CONFIG);
}

/**
 * Says which Worker a secret is for.
 *
 * @param {string} config The Worker's config file.
 * @param {string} env The name of the environment in it.
 * @returns {string} Both, in words.
 */
function whereOf(config, env) {
  const top = `the top level${isRootConfig(config) ? ' (production)' : ''}`;
  return `${config}, ${env === '' ? top : `environment ${env}`}`;
}

/**
 * Sets a secret of a deployed Worker. Whatever wrangler prints is dropped, and it is told to keep no log;
 * should it write one all the same, that goes to a folder that is deleted afterwards.
 *
 * @param {string} name The secret's name.
 * @param {string} value Its value, on one line.
 * @param {{ config: string, env: string, entry?: string }} options The Worker's config file, the name of
 *   the environment in it (empty for the top level), and another wrangler for a test.
 * @returns {Promise<string>} A line that says it is set, and on which Worker.
 * @throws {Error} When it was not set. The message says what to check, and nothing of what wrangler said.
 */
export async function pipeSecret(name, value, { config, env, entry = wranglerEntry() }) {
  if (!/^[A-Z][A-Z0-9_]*$/.test(name)) throw new Error('not the name of a secret');
  if (value === '' || /[\r\n]/.test(value)) throw new Error(`${name} must be one line of text`);
  const logs = mkdtempSync(join(tmpdir(), 'pitchkin-secret-'));
  try {
    const code = await new Promise((done, reject) => {
      const child = spawn(
        process.execPath,
        [entry, 'secret', 'put', name, `--config=${config}`, `--env=${env}`],
        {
          cwd: ownRoot(),
          shell: false,
          stdio: ['pipe', 'ignore', 'ignore'],
          env: {
            ...process.env,
            WRANGLER_LOG_PATH: logs,
            WRANGLER_LOG_SANITIZE: 'true',
            WRANGLER_WRITE_LOGS: 'false',
            WRANGLER_HIDE_BANNER: 'true',
            WRANGLER_SEND_METRICS: 'false',
          },
        },
      );
      child.once('error', () => reject(new Error('wrangler did not start')));
      child.once('close', done);
      // It may end before it has read anything; its exit code tells.
      child.stdin.once('error', () => {});
      child.stdin.end(value);
    });
    const where = whereOf(config, env);
    if (code !== 0)
      throw new Error(
        `wrangler did not set ${name} in ${where} (exit code ${code}). Check that you are signed in ` +
          '(npx wrangler whoami), that the name in the file is that of the Worker, and that the newest ' +
          'version of the Worker is deployed. While it is not, only this can set it: ' +
          `npx wrangler versions secret put ${name} --config "${config}" --env "${env}"`,
      );
    return `${name} set in ${where}`;
  } finally {
    rmSync(logs, { recursive: true, force: true });
  }
}

/**
 * Reads which Worker a secret is for.
 *
 * @param {string[]} args The arguments of the command.
 * @returns {{ config: string, env: string, name: string | undefined } | null} The config file, the name
 *   of the environment in it and the --name given; null when they cannot be read.
 */
export function secretTarget(args) {
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: { env: { type: 'string' }, worker: { type: 'string' }, name: { type: 'string' } },
    }));
  } catch {
    return null;
  }
  const { env, worker, name } = values;
  if (env === undefined) return null;
  if (worker === undefined || (worker !== '' && isRootConfig(worker))) {
    // An empty name is refused here: it would be production, and may be a variable that was never set.
    const inFile = DEPLOYED.get(env);
    return inFile === undefined ? null : { config: ROOT_CONFIG, env: inFile, name };
  }
  return worker !== '' && /^[a-z0-9-]*$/.test(env) ? { config: resolve(worker), env, name } : null;
}
