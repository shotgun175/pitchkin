import type { Plugin } from 'vite';
import { tokensCss } from '../src/lib/ui/tokens.ts';

const ID = 'virtual:tokens.css';

/**
 * Gives the app its colors as a style sheet, virtual:tokens.css, made from tokens.ts.
 *
 * @returns The plugin.
 */
export function tokensPlugin(): Plugin {
  return {
    name: 'pitchkin-tokens',
    resolveId: (id) => (id === ID ? `\0${ID}` : null),
    load: (id) => (id === `\0${ID}` ? tokensCss() : null),
  };
}
