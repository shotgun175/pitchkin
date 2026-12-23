import { describe, expect, it } from 'vitest';
import manifest from '../../apps/worker/package.json';

/**
 * Runtime packages the Worker may ship (spec 15.2), plus the two the spec names as
 * fallbacks: @levischuck/tiny-cbor for the hand-rolled passkey verifier and
 * @pushforge/builder as the drop-in push alternative.
 */
const ALLOWED_RUNTIME = [
  '@pitchkin/db',
  '@pitchkin/engine',
  'hono',
  '@hono/standard-validator',
  'valibot',
  'jose',
  '@simplewebauthn/server',
  '@block65/webcrypto-web-push',
  'uuid',
  '@levischuck/tiny-cbor',
  '@pushforge/builder',
];

/** Returns the names in a manifest's dependencies field. */
function runtimeDependencies(pkg: Record<string, unknown>): string[] {
  const dependencies = pkg['dependencies'];
  return typeof dependencies === 'object' && dependencies !== null ? Object.keys(dependencies) : [];
}

describe('@pitchkin/worker manifest', () => {
  it('is a private MIT workspace package at 0.0.0', () => {
    expect(manifest).toMatchObject({
      name: '@pitchkin/worker',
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
