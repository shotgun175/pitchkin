import { describe, expect, it } from 'vitest';
import { fixtureProblems, isFixturePath } from '../fixture-check.mjs';

// Built at run time so this file passes the check it tests.
const realEmail = ['someone', 'gmail.com'].join('@');
const usPhone = ['555', '123', '4567'].join('-');
const ukPhone = ['+44', '20', '7946', '0958'].join(' ');

describe('isFixturePath', () => {
  it('covers test folders, the test kit and e2e', () => {
    expect(isFixturePath('packages/testkit/src/names.ts')).toBe(true);
    expect(isFixturePath('apps/worker/test/routes.test.ts')).toBe(true);
    expect(isFixturePath('e2e/specs/harness.spec.ts')).toBe(true);
    expect(isFixturePath('apps/worker/src/app.ts')).toBe(false);
  });
});

describe('fixtureProblems (spec 12.11)', () => {
  it('allows example domains, GitHub noreply and service addresses', () => {
    const text =
      'ana.silva@example.com test@sub.example.org 1+someone@users.noreply.github.com git@github.com support@github.com';
    expect(fixtureProblems('scripts/test/a.test.ts', text)).toEqual([]);
  });

  it('fails a real-looking email and phone numbers', () => {
    const problems = fixtureProblems(
      'scripts/test/a.test.ts',
      `${realEmail}\ncall ${usPhone} or ${ukPhone}`,
    );
    expect(problems).toHaveLength(3);
  });

  it('leaves versions, dates, money and package names alone', () => {
    const text =
      "typescript@6.0.3 '@vitest/coverage-v8' 2026-10-16 10.01 USD 1_000_001 node_modules/@scope/pkg";
    expect(fixtureProblems('scripts/test/a.test.ts', text)).toEqual([]);
  });
});
