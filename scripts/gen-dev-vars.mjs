// npm run dev:keys: makes the keys the Worker needs on this computer and writes them to .dev.vars, which
// git ignores and only wrangler reads. They are good for nothing else.
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain } from './lib/cli.mjs';
import { ownRoot } from './lib/git.mjs';
import { serverKey, vapidPair } from './lib/secret-pipe.mjs';

const FILE = '.dev.vars';

/**
 * Writes the file.
 *
 * @param {string[]} args The arguments of the command.
 * @param {{ folder?: string, print?: (line: string) => void }} [parts] What a test puts in the place of
 *   the repository and the terminal.
 * @returns {number} The exit code.
 */
export function main(args, { folder = ownRoot(), print = (line) => console.log(line) } = {}) {
  const force = args.length === 1 && args[0] === '--force';
  if (args.length > 0 && !force) {
    print('Usage: npm run dev:keys [-- --force]');
    return 2;
  }
  const file = join(folder, FILE);
  if (!force && existsSync(file)) {
    print(
      `${FILE} is there already and was left as it is. For new keys: npm run dev:keys -- --force`,
    );
    return 1;
  }
  const { privateKey, publicKey } = vapidPair();
  const vars = {
    SERVER_KEY: serverKey(),
    VAPID_PRIVATE_KEY: `'${privateKey}'`,
    VAPID_PUBLIC_KEY: publicKey,
  };
  const lines = Object.entries(vars).map(([name, value]) => `${name}=${value}`);
  const text = ['# Keys for this computer only, made by npm run dev:keys.', ...lines, ''].join(
    '\n',
  );
  // Written over, it would keep the rights it had.
  if (force) rmSync(file, { force: true });
  writeFileSync(file, text, { mode: 0o600, flag: 'wx' });
  print(`${FILE} holds new values for ${Object.keys(vars).join(', ')}.`);
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
