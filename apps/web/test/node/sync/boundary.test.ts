import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const FOLDER = fileURLToPath(new URL('../../../src/lib/sync/', import.meta.url));

/** Names of the page and of its timers. The sync runs where neither exists. */
const FOREIGN =
  /\b(setTimeout|setInterval|setImmediate|requestAnimationFrame|requestIdleCallback|window|document|navigator|location|localStorage|sessionStorage|indexedDB|BroadcastChannel|process|Buffer)\b/g;

/** A source as it is built: without its types and its comments. */
function built(name: string): string {
  const { outputText } = ts.transpileModule(readFileSync(`${FOLDER}${name}`, 'utf8'), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      verbatimModuleSyntax: true,
      removeComments: true,
    },
  });
  return outputText;
}

describe('the sync folder', () => {
  const files = readdirSync(FOLDER);

  it('holds sources only', () => {
    expect(files.length).toBeGreaterThan(4);
    expect(files.filter((name) => !name.endsWith('.ts'))).toEqual([]);
  });

  it.each(files)('%s needs the engine and its neighbors only', (name) => {
    const code = built(name);
    const imports = ts.preProcessFile(code, true, true).importedFiles.map((file) => file.fileName);
    const neighbors = files.map((file) => `./${file.slice(0, -3)}`);
    expect(
      imports.filter((path) => path !== '@pitchkin/engine' && !neighbors.includes(path)),
    ).toEqual([]);
    expect(code.match(FOREIGN) ?? []).toEqual([]);
  });
});
