import { appendFileSync } from 'node:fs';
import { relative, sep } from 'node:path';
import type { FullConfig, Reporter, Suite, TestCase } from '@playwright/test/reporter';

/**
 * Lists in the summary of a GitHub job which tests needed more than one attempt (spec 12.8): a pull request
 * passes with such a test, and nobody would hear of it. A run that takes no shaky test (failOnFlakyTests)
 * lists the same tests, as what became of their last attempt, and ends red. Elsewhere this does nothing.
 */
export default class RetryReporter implements Reporter {
  #rootDir = '';
  #projects: Suite[] = [];

  onBegin({ rootDir }: FullConfig, { suites }: Suite): void {
    this.#rootDir = rootDir;
    this.#projects = suites;
  }

  onEnd(): void {
    const summary = process.env['GITHUB_STEP_SUMMARY'];
    if (summary === undefined || summary === '') return;
    for (const project of this.#projects) {
      const lines = project
        .allTests()
        .filter(({ results }) => results.length > 1)
        .map((test) => `- ${this.#describe(test)}`);
      const body = lines.length === 0 ? 'No test was retried.' : lines.join('\n');
      appendFileSync(summary, `## Retried tests in ${project.title}\n\n${body}\n\n`);
    }
  }

  #describe(test: TestCase): string {
    const file = relative(this.#rootDir, test.location.file).split(sep).join('/');
    // The first three are the run, the project and the file.
    const title = test.titlePath().slice(3).join(' > ');
    return `${file}: ${title} (${test.results.length} attempts, ${test.ok() ? 'passed' : 'failed'})`;
  }
}
