import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SECURITY_TXT, securityTxtProblems } from '../security-txt-check.mjs';

const NOW = new Date('2026-10-16T00:00:00Z');
const valid = [
  '# comment',
  'Contact: https://github.com/someone/pitchkin/security/advisories/new',
  'Expires: 2027-10-01T00:00:00.000Z',
  'Policy: https://github.com/someone/pitchkin/blob/main/SECURITY.md',
  'Preferred-Languages: en',
].join('\n');

describe('securityTxtProblems (RFC 9116, spec 11.11)', () => {
  it('accepts the four fields with Expires 30 to 366 days away', () => {
    expect(securityTxtProblems(valid, NOW)).toEqual([]);
  });

  it('fails an Expires closer than 30 days or more than a year away', () => {
    expect(securityTxtProblems(valid.replace('2027-10-01', '2026-11-01'), NOW)[0]).toMatch(
      /less than 30 days/,
    );
    expect(securityTxtProblems(valid.replace('2027-10-01', '2028-01-01'), NOW)[0]).toMatch(
      /more than a year/,
    );
  });

  it('fails missing, repeated or malformed fields', () => {
    expect(securityTxtProblems(valid.replace(/^Contact:.*$/m, ''), NOW)).toEqual([
      'contact is missing',
    ]);
    expect(
      securityTxtProblems(valid.replace('Contact: https://', 'Contact: http://'), NOW)[0],
    ).toMatch(/not an https URL/);
    expect(securityTxtProblems(`${valid}\nExpires: 2027-09-01T00:00:00Z`, NOW)[0]).toMatch(
      /exactly once/,
    );
    expect(
      securityTxtProblems(valid.replace('2027-10-01T00:00:00.000Z', 'next year'), NOW)[0],
    ).toMatch(/RFC 3339/);
  });

  it('passes the repository file', () => {
    expect(securityTxtProblems(readFileSync(SECURITY_TXT, 'utf8'), NOW)).toEqual([]);
  });
});
