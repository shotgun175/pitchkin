import { resolve } from 'node:path';
import type { Plugin } from 'vite';

/**
 * Writes down which files the scripts, styles and fonts of a build came from, in
 * `.vite/modules-<environment>.json` beside Vite's manifest. scripts/licenses-txt.mjs reads there which
 * packages ship. SvelteKit leaves the folder .vite out of the finished app.
 *
 * @returns The plugin.
 */
export function modulesPlugin(): Plugin {
  return {
    name: 'pitchkin-modules',
    // What SvelteKit builds for a server only makes the pages here, and never reaches a phone.
    applyToEnvironment: ({ name }) => name !== 'ssr',
    generateBundle(_, bundle) {
      const { name, config } = this.environment;
      const ids = Object.values(bundle).flatMap((file) =>
        file.type === 'chunk'
          ? Object.keys(file.modules)
          : file.originalFileNames.map((path) => resolve(config.root, path)),
      );
      this.emitFile({
        type: 'asset',
        fileName: `.vite/modules-${name}.json`,
        source: JSON.stringify(ids),
      });
    },
  };
}
