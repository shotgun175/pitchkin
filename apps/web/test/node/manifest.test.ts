import { describe, expect, it } from 'vitest';
import manifest from '../../package.json';

/**
 * Runtime packages the phone may ship (spec 15.2). svelte, @sveltejs/kit and
 * @sveltejs/adapter-static belong in dependencies, against SvelteKit's template, so
 * the blocking `npm audit --omit=dev` and the production license tier cover them.
 * The QR module joins this list in the piece that chooses it.
 */
const ALLOWED_RUNTIME = [
  '@pitchkin/engine',
  'svelte',
  '@sveltejs/kit',
  '@sveltejs/adapter-static',
  'valibot',
  'uuid',
  'dexie',
  '@simplewebauthn/browser',
  'tesseract.js',
  // The font ships as files of the app.
  '@fontsource-variable/bricolage-grotesque',
];

/** Returns the names in a manifest's dependencies field. */
function runtimeDependencies(pkg: Record<string, unknown>): string[] {
  const dependencies = pkg['dependencies'];
  return typeof dependencies === 'object' && dependencies !== null ? Object.keys(dependencies) : [];
}

describe('@pitchkin/web manifest', () => {
  it('is a private MIT workspace package at 0.0.0', () => {
    expect(manifest).toMatchObject({
      name: '@pitchkin/web',
      version: '0.0.0',
      private: true,
      license: 'MIT',
      type: 'module',
    });
  });

  it('ships nothing outside its runtime tree', () => {
    expect(runtimeDependencies(manifest).filter((name) => !ALLOWED_RUNTIME.includes(name))).toEqual(
      [],
    );
  });
});
