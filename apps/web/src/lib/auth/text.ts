import { t } from '../i18n/index.svelte';
import type { Problem } from './errors';

/** Writes a problem in the language that is shown; in a template it follows a change of the language. */
export function problemText({ key, args }: Problem): string {
  // i18n-lint key: errors.ts makes every problem from its own table, with all that a text there takes
  return t(key, args);
}
