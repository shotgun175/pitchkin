import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './stack';

/**
 * Says whether the content policy is checked on every screen and in the three engines, as in the night, or
 * only on the walk of Chromium, as for a pull request.
 *
 * @param walk POLICY_WALK of the environment: "all", or "chromium" as when it is not there.
 */
export function isWholeWalk(walk = process.env['POLICY_WALK'] ?? ''): boolean {
  if (!['', 'chromium', 'all'].includes(walk))
    throw new Error('POLICY_WALK is neither chromium nor all');
  return walk === 'all';
}

/** Says whether the built app has a key of the sign-in service. Without one its emails are off. */
export function hasSigninKey(
  worker = readFileSync(join(ROOT, 'apps/web/build/service-worker.js'), 'utf8'),
): boolean {
  // Every script that reads the settings of the build holds all of them.
  const [, , key] = /\bfirebase:\{key:(["'`])(.*?)\1,/.exec(worker) ?? [];
  if (key === undefined) throw new Error('the built app does not say whether it has a key');
  return key !== '';
}
