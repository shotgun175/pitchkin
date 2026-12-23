// Makes the pair of keys that signs push messages, sets the private one on a deployed Worker and shows the
// public one, which goes into wrangler.jsonc as VAPID_PUBLIC_KEY.
//
//   node scripts/gen-vapid.mjs --env <staging|production>
//   node scripts/gen-vapid.mjs --worker <config> --env <name, or "" for none>
//
// Only the owner runs it. A new pair ends every push subscription; each phone makes a new one when the
// app is opened.
import { isMain } from './lib/cli.mjs';
import { pipeSecret, secretTarget, vapidPair } from './lib/secret-pipe.mjs';

const USAGE = 'Usage: node scripts/gen-vapid.mjs --env <staging|production> [--worker <config>]';

/**
 * Makes the pair, sets the private key and shows the public one.
 *
 * @param {string[]} args The arguments of the command.
 * @param {{ entry?: string, print?: (line: string) => void }} [parts] What a test puts in the place of
 *   wrangler and the terminal.
 * @returns {Promise<number>} The exit code.
 */
export async function main(args, { entry, print = (line) => console.log(line) } = {}) {
  const target = secretTarget(args);
  if (target === null || target.name !== undefined) {
    print(USAGE);
    return 2;
  }
  try {
    const { privateKey, publicKey } = vapidPair();
    print(await pipeSecret('VAPID_PRIVATE_KEY', privateKey, { ...target, entry }));
    print(`VAPID_PUBLIC_KEY ${publicKey}`);
    return 0;
  } catch (error) {
    print(error instanceof Error ? error.message : 'It failed.');
    return 1;
  }
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
