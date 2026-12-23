// Makes a random secret and sets it on a deployed Worker.
//
//   node scripts/gen-secret.mjs --env <staging|production> [--name SERVER_KEY]
//   node scripts/gen-secret.mjs --worker <config> --env <name, or "" for none> [--name SERVER_KEY]
//
// Only the owner runs it. Nobody sees the value, so there is nothing to keep: run it again for a new one.
import { isMain } from './lib/cli.mjs';
import { pipeSecret, secretTarget, serverKey } from './lib/secret-pipe.mjs';

const USAGE =
  'Usage: node scripts/gen-secret.mjs --env <staging|production> [--worker <config>] [--name SERVER_KEY]';
/** Secrets that random bytes would break. */
const NOT_RANDOM = ['VAPID_PRIVATE_KEY', 'CF_ANALYTICS_TOKEN'];

/**
 * Makes and sets the secret.
 *
 * @param {string[]} args The arguments of the command.
 * @param {{ entry?: string, print?: (line: string) => void }} [parts] What a test puts in the place of
 *   wrangler and the terminal.
 * @returns {Promise<number>} The exit code.
 */
export async function main(args, { entry, print = (line) => console.log(line) } = {}) {
  const target = secretTarget(args);
  const name = target?.name ?? 'SERVER_KEY';
  if (target === null || NOT_RANDOM.includes(name)) {
    print(USAGE);
    return 2;
  }
  try {
    print(await pipeSecret(name, serverKey(), { ...target, entry }));
    return 0;
  } catch (error) {
    print(error instanceof Error ? error.message : 'It failed.');
    return 1;
  }
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
