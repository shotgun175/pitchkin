import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { vi } from 'vitest';
import { git } from '../../lib/git.mjs';

/** A throwaway git repository in a folder whose name contains a space. */
export type TempRepo = {
  root: string;
  run: (args: string[]) => string;
  write: (path: string, text: string) => void;
  remove: () => void;
};

/**
 * Creates a repository that ignores the owner's global and system git config (hooks, signing,
 * autocrlf) and every GIT_ variable: a git hook sets GIT_DIR, and git would then write into the
 * repository of that hook.
 */
export function makeTempRepo(): TempRepo {
  const parent = mkdtempSync(join(tmpdir(), 'pitchkin '));
  const root = join(parent, 'pitchkin repo');
  const emptyConfig = join(parent, 'empty.gitconfig');
  writeFileSync(emptyConfig, '');
  for (const name of Object.keys(process.env)) if (/^GIT_/i.test(name)) vi.stubEnv(name, undefined);
  vi.stubEnv('GIT_CONFIG_GLOBAL', emptyConfig);
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  git(['init', '-q', '-b', 'main', root], parent);
  const run = (args: string[]): string => git(args, root);
  run(['config', 'user.name', 'Test Person']);
  run(['config', 'user.email', 'test.person@example.com']);
  return {
    root,
    run,
    write: (path: string, text: string): void => {
      const full = join(root, path);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, text);
    },
    remove: (): void => {
      vi.unstubAllEnvs();
      rmSync(parent, { recursive: true, force: true });
    },
  };
}
