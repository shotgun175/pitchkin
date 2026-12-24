import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ensureAppConfig } from '../lib/app-config.mjs';

/** Stands in for SvelteKit: it writes down that it ran, and where. */
const FAKE_KIT = `
const fs = require('node:fs');
fs.appendFileSync('ran.txt', process.argv[2] + ' ');
fs.mkdirSync('node_modules/$app', { recursive: true });
fs.writeFileSync('node_modules/$app/tsconfig.json', '{}');
`;

let root = '';
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'pitchkin config '));
  const kit = join(root, 'node_modules', '@sveltejs', 'kit');
  mkdirSync(kit, { recursive: true });
  mkdirSync(join(root, 'apps', 'web'), { recursive: true });
  writeFileSync(join(root, 'apps', 'web', 'package.json'), '{}');
  writeFileSync(join(kit, 'package.json'), '{ "name": "@sveltejs/kit" }');
  writeFileSync(join(kit, 'svelte-kit.js'), FAKE_KIT);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('ensureAppConfig', () => {
  it('has SvelteKit write its config when npm has just removed it, and only then', () => {
    const ran = join(root, 'apps', 'web', 'ran.txt');
    ensureAppConfig(root);
    expect(existsSync(ran)).toBe(true);
    rmSync(ran);
    ensureAppConfig(root);
    expect(existsSync(ran)).toBe(false);
  });
});
