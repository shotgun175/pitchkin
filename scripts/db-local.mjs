// npm run db:local: makes or updates the databases on this computer. It applies the migrations they do not
// have yet and marks them as this environment's. Nothing in them is lost, and running it again is safe.
//
//   npm run db:local [-- --env <dev|e2e>] [--persist-to <folder>]
//
// They are in .wrangler/state unless another folder is given.
import { isMain } from './lib/cli.mjs';
import { ownRoot } from './lib/git.mjs';
import { migrationFiles } from './lib/sql.mjs';
import { d1Execute, d1Migrate } from './lib/wrangler.mjs';
import { readArgs, readEnvironment, seedMeta } from './db-seed-meta.mjs';

const USAGE = 'Usage: npm run db:local [-- --env <dev|e2e> --persist-to <folder>]';

/**
 * Runs the command.
 *
 * @param {string[]} args The arguments of the command.
 * @param {{ entry?: string, root?: string, print?: (line: string) => void, signal?: AbortSignal }} [parts]
 *   What a test puts in the place of wrangler, the repository and the terminal, and what says that nobody
 *   wants the databases any more. A step that is under way still comes to its end, so none is left half done.
 * @returns {Promise<number>} The exit code.
 */
export async function main(args, parts = {}) {
  const { entry, root = ownRoot(), print = (line) => console.log(line), signal } = parts;
  const read = readArgs(args);
  if (read === null || read.slots !== undefined || !['dev', 'e2e'].includes(read.env)) {
    print(USAGE);
    return 2;
  }
  const { env, persistTo } = read;
  const target = env === 'e2e' ? 'e2e' : 'local';
  const options = {
    ...(persistTo === undefined ? {} : { persistTo }),
    ...(entry === undefined ? {} : { entry }),
  };
  try {
    const databases = [...readEnvironment(root, env).databases];
    // Without migrations for them the receipt databases would stay empty, and cannot be marked.
    const receipts = migrationFiles(root, 'receipts').length > 0;
    const slots = receipts
      ? databases.flatMap(([binding]) => Number(/^RECEIPTS_(\d+)$/.exec(binding)?.[1] ?? 0) || [])
      : [];
    for (const [binding, name] of databases)
      if (binding === 'LEDGER' || receipts) {
        signal?.throwIfAborted();
        await d1Migrate(target, name, options);
      }
    await seedMeta({ env, slots, persistTo, root }, (to, database, file) => {
      signal?.throwIfAborted();
      return d1Execute(to, database, file, options);
    });
    print(`The databases of ${env} on this computer are ready.`);
    return 0;
  } catch (error) {
    print(error instanceof Error ? error.message : 'It failed.');
    return 1;
  }
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
