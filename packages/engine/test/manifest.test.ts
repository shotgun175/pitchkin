import { describe, expect, it } from 'vitest';
import manifest from '../package.json';

/** Runtime packages the shared engine may use; the phone and the Worker get them through it (spec 15.2). */
const ALLOWED_RUNTIME = ['uuid', 'valibot'];

/** Returns the names in a manifest's dependencies field. */
function runtimeDependencies(pkg: Record<string, unknown>): string[] {
  const dependencies = pkg['dependencies'];
  return typeof dependencies === 'object' && dependencies !== null ? Object.keys(dependencies) : [];
}

describe('@pitchkin/engine manifest', () => {
  it('is a private MIT workspace package at 0.0.0', () => {
    expect(manifest).toMatchObject({
      name: '@pitchkin/engine',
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
