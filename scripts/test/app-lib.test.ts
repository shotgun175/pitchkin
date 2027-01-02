import { join, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Type-checks a text as if it were a file of the app, with the app's own settings.
 *
 * @param path Where the file would be, under apps/web.
 * @param text The file's text.
 * @returns What TypeScript says about it.
 */
function typeErrors(path: string, text: string): string[] {
  const settings = path.includes('service-worker') ? 'tsconfig.sw.json' : 'tsconfig.json';
  const config = resolve('apps/web', settings);
  const parsed = ts.getParsedCommandLineOfConfigFile(
    config,
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (problem) => {
        throw new Error(ts.flattenDiagnosticMessageText(problem.messageText, ' '));
      },
    },
  );
  if (!parsed) throw new Error(`apps/web/${settings} cannot be read`);
  const file = join('apps', 'web', path).replaceAll('\\', '/');
  const host = ts.createCompilerHost(parsed.options);
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (name, ...rest) =>
    name === file ? ts.createSourceFile(name, text, rest[0]) : read(name, ...rest);
  const program = ts.createProgram([file], { ...parsed.options, noEmit: true }, host);
  return ts
    .getPreEmitDiagnostics(program, program.getSourceFile(file))
    .map((problem) => ts.flattenDiagnosticMessageText(problem.messageText, ' '));
}

describe('the types of the app', () => {
  it('hold what the oldest phones have', () => {
    const text = 'export const last = [1].findLast((n) => n > 0) ?? document.title.length;';
    expect(typeErrors('src/probe.ts', text)).toEqual([]);
    expect(typeErrors('src/probe.ts', 'export const all = [...document.links];')).toEqual([]);
  });

  it('hold the page or the worker, and never both', () => {
    const worker = 'export const a = (e: ExtendableEvent) => e.waitUntil(Promise.resolve());';
    expect(typeErrors('src/service-worker.ts', worker)).toEqual([]);
    expect(typeErrors('src/service-worker.ts', 'export const b = document.title;')).not.toEqual([]);
    expect(typeErrors('src/probe.ts', worker)).not.toEqual([]);
  });

  it('do not hold what came later', () => {
    for (const [name, text] of [
      ['groupBy', "export const by = Object.groupBy(['a'], (name) => name);"],
      ['withResolvers', 'export const later = Promise.withResolvers<void>();'],
      ['union', 'export const both = new Set([1]).union(new Set([2]));'],
      ['try', 'export const done = Promise.try(() => 1);'],
    ] as const)
      for (const path of ['src/probe.ts', 'src/service-worker.ts'])
        expect(typeErrors(path, text).join(), `${path}: ${name}`).toContain(
          `'${name}' does not exist`,
        );
  });
});
