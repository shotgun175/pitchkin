import { it } from 'vitest';

/**
 * A test tagged with a feature id from tests/parity/features.json (spec 12.1): its name ends in
 * [feature], which the parity report reads.
 */
export function parity(feature: string, name: string, fn: () => void | Promise<void>): void {
  it(`${name} [${feature}]`, fn);
}
