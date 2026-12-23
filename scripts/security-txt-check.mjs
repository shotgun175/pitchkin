// security.txt (RFC 9116): Contact, Expires, Policy and Preferred-Languages, with Expires at least
// 30 days and at most a year away, so CI asks for renewal in time (spec 11.11, 13.3).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain, report } from './lib/cli.mjs';
import { repoRoot } from './lib/git.mjs';

export const SECURITY_TXT = 'apps/web/static/.well-known/security.txt';
const DAY = 86_400_000;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * Checks a security.txt body.
 *
 * @param {string} text The file's text.
 * @param {Date} now The current time.
 * @returns {string[]} Problems.
 */
export function securityTxtProblems(text, now) {
  /** @type {string[]} */
  const problems = [];
  /** @type {Map<string, string[]>} */
  const fields = new Map();
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const colon = line.indexOf(':');
    if (colon <= 0) {
      problems.push(`not a field: "${line}"`);
      continue;
    }
    const name = line.slice(0, colon).trim().toLowerCase();
    fields.set(name, [...(fields.get(name) ?? []), line.slice(colon + 1).trim()]);
  }
  /** @param {string} name @returns {string} */
  const one = (name) => {
    const values = fields.get(name) ?? [];
    if (values.length !== 1)
      problems.push(`${name} must appear exactly once (found ${values.length})`);
    return values[0] ?? '';
  };
  const contacts = fields.get('contact') ?? [];
  if (contacts.length === 0) problems.push('contact is missing');
  for (const contact of contacts) {
    if (!contact.startsWith('https://')) problems.push(`contact ${contact} is not an https URL`);
  }
  const expires = one('expires');
  if (expires !== '') {
    const time = Date.parse(expires);
    if (!DATE_TIME.test(expires) || Number.isNaN(time)) {
      problems.push(`expires ${expires} is not an RFC 3339 date and time`);
    } else if (time - now.getTime() < 30 * DAY) {
      problems.push(`expires ${expires} is less than 30 days away; renew it to about a year out`);
    } else if (time - now.getTime() > 366 * DAY) {
      problems.push(`expires ${expires} is more than a year away; RFC 9116 asks for less`);
    }
  }
  const policy = one('policy');
  if (policy !== '' && !policy.startsWith('https://'))
    problems.push(`policy ${policy} is not an https URL`);
  one('preferred-languages');
  return problems;
}

if (isMain(import.meta.url)) {
  const root = repoRoot();
  report(
    'security-txt',
    securityTxtProblems(readFileSync(join(root, SECURITY_TXT), 'utf8'), new Date()),
  );
}
