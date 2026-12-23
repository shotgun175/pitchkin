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

describe('numbers without separators, and more test files', () => {
  // Built at run time so this file passes the check it tests.
  const e164 = `+${'1415555'}${'0100'}`;
  const bare = `${'415555'}${'0100'}`;

  it('fails them', () => {
    expect(fixtureProblems('a.test.ts', `'${e164}'`)).toHaveLength(1);
    expect(fixtureProblems('a.test.ts', `phone: ${bare}.`)).toHaveLength(1);
  });

  it('flags bare digits that are a whole quoted string or follow a phone word', () => {
    for (const text of [
      `'${bare}'`,
      `"${bare}"`,
      `tel:${bare}`,
      `SMS ${bare}`,
      `mobile = ${bare}`,
    ]) {
      expect(fixtureProblems('a.test.ts', text), text).toHaveLength(1);
    }
    expect(fixtureProblems('a.json', `{ "phone": ${bare} }`)).toHaveLength(1);
  });

  it('fails an area code set apart from seven digits', () => {
    for (const text of [`(${'415'})${'5550100'}`, `${'415'}-${'5550100'}`]) {
      expect(fixtureProblems('a.test.ts', text), text).toHaveLength(1);
    }
  });

  it('leaves ordinary ten-digit numbers alone', () => {
    const why = 'the FNV-1a value is 4293585676, above 2147483647 and below 4294967295';
    const text = `{ "why": "${why}" } limit: 9999999999 recall 2147483647`;
    expect(fixtureProblems('a.json', text)).toEqual([]);
  });

  it('leaves timestamps, ids and hashes alone', () => {
    const text = `1700000000000 1700000000 id-${bare} v${bare} 0.${bare} ${bare}ab 1_000_001 +05:30`;
    expect(fixtureProblems('a.test.ts', text)).toEqual([]);
  });

  it('covers __tests__ folders and .tsx or .jsx test files', () => {
    expect(isFixturePath('apps/web/src/__tests__/a.ts')).toBe(true);
    expect(isFixturePath('apps/web/src/Bill.test.tsx')).toBe(true);
    expect(isFixturePath('apps/web/src/Bill.spec.jsx')).toBe(true);
    expect(isFixturePath('apps/web/src/Bill.tsx')).toBe(false);
  });
});
