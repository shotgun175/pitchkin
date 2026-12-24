import axe from 'axe-core';
import { expect } from 'vitest';

/** The rules of WCAG 2.2 at the levels A and AA that a program can check. */
export const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/**
 * Looks for what makes a part of the page hard to use.
 *
 * @param container The part.
 * @returns The rule and the selector of each finding.
 */
export async function axeProblems(container: Element): Promise<string[]> {
  const { violations } = await axe.run(container, {
    runOnly: { type: 'tag', values: TAGS },
    resultTypes: ['violations'],
  });
  return violations.flatMap(({ id, nodes }) =>
    nodes.map(({ target }) => `${id}: ${target.flat().join(' ')}`),
  );
}

/** Fails with the rule and the selector of whatever makes a part of the page hard to use. */
export async function expectNoAxe(container: Element): Promise<void> {
  expect(await axeProblems(container)).toEqual([]);
}
