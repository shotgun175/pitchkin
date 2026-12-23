// npm audit of shipped packages, blocking at high, with a dated allowlist whose entries expire
// after 30 days (spec 11.11).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain, report } from './lib/cli.mjs';
import { repoRoot } from './lib/git.mjs';

const DAY = 86_400_000;
const SERIOUS = new Set(['high', 'critical']);

/** The audit's arguments; the flags outrank an .npmrc that would turn it off or point it elsewhere. */
export const AUDIT_ARGS = [
  'audit',
  '--omit=dev',
  '--json',
  '--offline=false',
  '--registry=https://registry.npmjs.org/',
];

/**
 * @typedef {object} AuditVia
 * @property {string} [name] The affected package.
 * @property {string} [severity] The advisory's severity.
 * @property {string} [title] The advisory's title.
 * @property {string} [url] The advisory's URL.
 */

/**
 * @typedef {object} AuditReport
 * @property {Record<string, { name?: string, via?: (string | AuditVia)[] }>} [vulnerabilities] As npm audit --json prints them.
 */

/**
 * @typedef {object} Advisory
 * @property {string} id The GHSA id, or the URL when it has none.
 * @property {string} name The affected package.
 * @property {string} severity The severity.
 * @property {string} title The title.
 */

/**
 * @typedef {object} AuditException
 * @property {string} id The GHSA id.
 * @property {string} reason Why it is acceptable for now.
 * @property {string} added YYYY-MM-DD; the entry expires 30 days later.
 */

/**
 * Returns the high and critical advisories, once each.
 *
 * @param {AuditReport} audit Parsed `npm audit --json` output.
 * @returns {Advisory[]} The serious advisories.
 */
export function seriousAdvisories(audit) {
  /** @type {Map<string, Advisory>} */
  const found = new Map();
  for (const vulnerability of Object.values(audit.vulnerabilities ?? {})) {
    for (const via of vulnerability.via ?? []) {
      if (typeof via === 'string' || !SERIOUS.has(via.severity ?? '')) continue;
      const url = via.url ?? '';
      const id = /GHSA-[\w-]+$/.exec(url)?.[0] ?? url;
      found.set(id, {
        id,
        name: via.name ?? vulnerability.name ?? '',
        severity: via.severity ?? '',
        title: via.title ?? '',
      });
    }
  }
  return [...found.values()];
}

/**
 * Returns what to add to the ok line when the lockfile holds no runtime package, so that a
 * pass is not read as an audit of something.
 *
 * @param {import('./lockfile-lint.mjs').Lockfile} lock The parsed root lockfile.
 * @returns {string} The note, or an empty string when something ships.
 */
export function auditNote(lock) {
  const ships = Object.entries(lock.packages ?? {}).some(
    ([key, entry]) => key.includes('node_modules/') && entry.dev !== true && entry.link !== true,
  );
  return ships ? '' : ' (nothing ships yet, so npm had no runtime package to audit)';
}

/**
 * Fails advisories that no live allowlist entry names, and allowlist entries past 30 days.
 *
 * @param {Advisory[]} advisories The serious advisories.
 * @param {AuditException[]} allowlist The entries of audit-allowlist.json.
 * @param {Date} now The current time.
 * @returns {string[]} Problems.
 */
export function auditProblems(advisories, allowlist, now) {
  /** @type {string[]} */
  const problems = [];
  /** @type {Set<string>} */
  const allowed = new Set();
  for (const entry of allowlist) {
    const added = Date.parse(`${entry.added}T00:00:00Z`);
    if (!entry.id || !entry.reason || Number.isNaN(added)) {
      problems.push(
        `audit-allowlist.json: the entry ${String(entry.id)} needs id, reason and an added date (YYYY-MM-DD)`,
      );
    } else if (added - now.getTime() > DAY) {
      problems.push(
        `audit-allowlist.json: ${entry.id} has an added date in the future (${entry.added}); use the day you add it`,
      );
    } else if (now.getTime() - added > 30 * DAY) {
      problems.push(
        `audit-allowlist.json: ${entry.id} was added ${entry.added} and expired after 30 days; fix it or renew it with a new reason`,
      );
    } else {
      allowed.add(entry.id);
    }
  }
  for (const advisory of advisories) {
    if (!allowed.has(advisory.id)) {
      problems.push(
        `${advisory.name}: ${advisory.severity} advisory ${advisory.id} (${advisory.title})`,
      );
    }
  }
  return problems;
}

if (isMain(import.meta.url)) {
  const root = repoRoot();
  const npmCli = process.env['npm_execpath'];
  const options = {
    cwd: root,
    encoding: /** @type {const} */ ('utf8'),
    maxBuffer: 64 * 1024 * 1024,
  };
  const result = npmCli
    ? spawnSync(process.execPath, [npmCli, ...AUDIT_ARGS], options)
    : spawnSync('npm', AUDIT_ARGS, { ...options, shell: process.platform === 'win32' });
  /** @type {AuditReport & { error?: unknown }} */
  let audit;
  try {
    audit = JSON.parse(result.stdout);
  } catch {
    audit = { error: 'npm audit printed no JSON' };
  }
  const allowlist =
    JSON.parse(readFileSync(join(root, 'audit-allowlist.json'), 'utf8')).exceptions ?? [];
  report(
    'audit-check',
    audit.error === undefined
      ? auditProblems(seriousAdvisories(audit), allowlist, new Date())
      : [`npm audit failed: ${JSON.stringify(audit.error)}`],
    auditNote(JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))),
  );
}
