// The workflow lint (spec 11.11, 12.8, S1, S2): GitHub's own actions pinned by full SHA with a
// version comment; no pull_request_target or workflow_run; top-level permissions {}; checkout without
// persisted credentials; installs without scripts and npx without installs; the Cloudflare token only
// on wrangler steps; no printing in backup.yml; an unfiltered pull_request trigger with edited in ci.yml.
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { isMain, report } from './lib/cli.mjs';
import { listFiles, repoRoot } from './lib/git.mjs';

const USES = /^\s*(?:-\s+)?uses:\s*(['"]?)([^'"\s#]+)\1\s*(?:#\s*(.*))?$/;
const PINNED = /^(?:actions|github)\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._/-]+)?@[0-9a-f]{40}$/;
const VERSION_COMMENT = /^v\d+(?:\.\d+){0,2}$/;

/**
 * Returns the indentation width of a line.
 *
 * @param {string} line A line.
 * @returns {number} Leading spaces.
 */
function indentOf(line) {
  return line.length - line.trimStart().length;
}

/**
 * Returns the shell lines of every `run:` key, inline or as a block, with 1-based line numbers.
 *
 * @param {string[]} lines The workflow's lines.
 * @returns {{ line: number, text: string }[][]} One array per run block.
 */
export function runBlocks(lines) {
  /** @type {{ line: number, text: string }[][]} */
  const blocks = [];
  lines.forEach((text, index) => {
    const match = /^\s*(?:-\s+)?run:\s*(.*)$/.exec(text);
    if (!match) return;
    const rest = (match[1] ?? '').trim();
    if (rest !== '' && !/^[|>][-+]?$/.test(rest)) {
      blocks.push([{ line: index + 1, text: rest }]);
      return;
    }
    const keyIndent = text.indexOf('run:');
    /** @type {{ line: number, text: string }[]} */
    const block = [];
    for (let next = index + 1; next < lines.length; next += 1) {
      const candidate = lines[next] ?? '';
      if (candidate.trim() === '') continue;
      if (indentOf(candidate) <= keyIndent) break;
      block.push({ line: next + 1, text: candidate.trim() });
    }
    blocks.push(block);
  });
  return blocks;
}

/**
 * Splits YAML lines into list items: a dash line and every deeper line after it.
 *
 * @param {string[]} lines The workflow's lines.
 * @returns {{ start: number, end: number }[]} 0-based start, exclusive end.
 */
export function listItems(lines) {
  /** @type {{ start: number, end: number }[]} */
  const items = [];
  lines.forEach((text, index) => {
    const match = /^(\s*)-\s/.exec(text);
    if (!match) return;
    const dashIndent = (match[1] ?? '').length;
    let end = index + 1;
    while (end < lines.length) {
      const next = lines[end] ?? '';
      if (next.trim() !== '' && !next.trimStart().startsWith('#') && indentOf(next) <= dashIndent)
        break;
      end += 1;
    }
    items.push({ start: index, end });
  });
  return items;
}

/**
 * Checks every `uses:` reference.
 *
 * @param {string} file The workflow's path.
 * @param {string[]} lines Its lines.
 * @returns {string[]} Problems.
 */
export function usesProblems(file, lines) {
  /** @type {string[]} */
  const problems = [];
  lines.forEach((text, index) => {
    const match = USES.exec(text);
    if (!match) return;
    const ref = match[2] ?? '';
    const comment = (match[3] ?? '').trim();
    if (ref.startsWith('./')) return;
    if (!PINNED.test(ref)) {
      problems.push(
        `${file}:${index + 1}: ${ref} is not one of GitHub's own actions pinned to a full commit SHA (spec 11.11)`,
      );
    } else if (!VERSION_COMMENT.test(comment)) {
      problems.push(`${file}:${index + 1}: ${ref} needs a version comment such as "# v7.0.1"`);
    }
  });
  return problems;
}

/**
 * Bans dangerous triggers and requires top-level permissions {}.
 *
 * @param {string} file The workflow's path.
 * @param {string} text Its text.
 * @returns {string[]} Problems.
 */
export function triggerProblems(file, text) {
  /** @type {string[]} */
  const problems = [];
  const keyForm = /^\s*(?:pull_request_target|workflow_run)\s*:/m.test(text);
  const inlineForm = /^on:[^\n]*\b(?:pull_request_target|workflow_run)\b/m.test(text);
  if (keyForm || inlineForm)
    problems.push(`${file}: pull_request_target and workflow_run are never used (spec 11.11)`);
  if (!/^permissions:\s*\{\s*\}\s*$/m.test(text))
    problems.push(`${file}: top-level permissions must be {} (spec 11.11)`);
  return problems;
}

/**
 * Requires persist-credentials: false on every checkout step.
 *
 * @param {string} file The workflow's path.
 * @param {string[]} lines Its lines.
 * @returns {string[]} Problems.
 */
export function checkoutProblems(file, lines) {
  return listItems(lines)
    .map((item) => lines.slice(item.start, item.end))
    .filter((step) => step.some((line) => /uses:\s*['"]?actions\/checkout@/.test(line)))
    .filter((step) => !step.some((line) => /^\s*persist-credentials:\s*false\s*$/.test(line)))
    .map(
      (step) =>
        `${file}: a checkout step lacks persist-credentials: false (${(step[0] ?? '').trim()})`,
    );
}

/**
 * Requires --ignore-scripts on npm installs and --no-install on npx, inside run blocks (S1).
 *
 * @param {string} file The workflow's path.
 * @param {string[]} lines Its lines.
 * @returns {string[]} Problems.
 */
export function installProblems(file, lines) {
  /** @type {string[]} */
  const problems = [];
  for (const block of runBlocks(lines)) {
    for (const { line, text } of block) {
      if (text.startsWith('#')) continue;
      if (/\bnpm\s+(?:ci|install|i)\b/.test(text) && !/--ignore-scripts\b/.test(text)) {
        problems.push(`${file}:${line}: npm installs run with --ignore-scripts (S1)`);
      }
      if (/\bnpx\b/.test(text) && !/\bnpx\s+--no-install\b/.test(text)) {
        problems.push(`${file}:${line}: npx runs with --no-install, from the lockfile (S1)`);
      }
    }
  }
  return problems;
}

/**
 * Keeps CLOUDFLARE_API_TOKEN in the env of a step that runs wrangler, never wider (S1).
 *
 * @param {string} file The workflow's path.
 * @param {string[]} lines Its lines.
 * @returns {string[]} Problems.
 */
export function tokenProblems(file, lines) {
  const items = listItems(lines);
  /** @type {string[]} */
  const problems = [];
  lines.forEach((text, index) => {
    if (!text.includes('CLOUDFLARE_API_TOKEN') || text.trimStart().startsWith('#')) return;
    const step = items.filter((item) => item.start <= index && index < item.end).pop();
    const stepText = step ? lines.slice(step.start, step.end).join('\n') : '';
    const envKey = /^\s*CLOUDFLARE_API_TOKEN\s*:/.test(text);
    if (!step || !envKey || !/\bnpx\s+--no-install\s+wrangler\b/.test(stepText)) {
      problems.push(
        `${file}:${index + 1}: CLOUDFLARE_API_TOKEN belongs only in the env of a step that runs npx --no-install wrangler (S1)`,
      );
    }
  });
  return problems;
}

/**
 * Bans printing in backup.yml (S2): echoing variables, cat, printenv, set -x, verbose curl and
 * WRANGLER_LOG=debug.
 *
 * @param {string} file The workflow's path.
 * @param {string[]} lines Its lines.
 * @returns {string[]} Problems.
 */
export function backupProblems(file, lines) {
  if (basename(file) !== 'backup.yml') return [];
  const rules = [
    {
      pattern: /\becho\b(?![^\n]*(?:::add-mask::|GITHUB_OUTPUT))[^\n]*\$/,
      why: 'echoes a variable',
    },
    { pattern: /(^|[\s;|&(])cat(\s|$)/, why: 'uses cat' },
    { pattern: /\bprintenv\b/, why: 'uses printenv' },
    { pattern: /\bset\s+-[a-zA-Z]*x|\bset\s+-o\s+xtrace\b/, why: 'turns on set -x' },
    {
      pattern: /\bcurl\b[^\n]*\s(?:--verbose\b|-[a-zA-Z]*v[a-zA-Z]*\b)/,
      why: 'runs curl verbosely',
    },
  ];
  /** @type {string[]} */
  const problems = [];
  for (const block of runBlocks(lines)) {
    for (const { line, text } of block) {
      for (const rule of rules) {
        if (rule.pattern.test(text))
          problems.push(`${file}:${line}: backup.yml never prints: this line ${rule.why} (S2)`);
      }
    }
  }
  lines.forEach((text, index) => {
    if (/WRANGLER_LOG\s*[:=]\s*['"]?debug/i.test(text))
      problems.push(`${file}:${index + 1}: WRANGLER_LOG=debug is banned in backup.yml (S2)`);
  });
  return problems;
}

/**
 * ci.yml only: the pull_request trigger has no paths or branches filter and lists edited; pull
 * request CI holds no secrets and uses no environment (spec 12.8, 15.3.23).
 *
 * @param {string} file The workflow's path.
 * @param {string} text Its text.
 * @returns {string[]} Problems.
 */
export function ciTriggerProblems(file, text) {
  if (basename(file) !== 'ci.yml') return [];
  /** @type {string[]} */
  const problems = [];
  const lines = text.split('\n');
  const start = lines.findIndex((line) => /^ {2}pull_request:\s*$/.test(line));
  if (start === -1) {
    problems.push(`${file}: ci.yml runs on pull_request with a types list`);
  } else {
    /** @type {string[]} */
    const block = [];
    for (let next = start + 1; next < lines.length; next += 1) {
      const line = lines[next] ?? '';
      if (line.trim() === '') continue;
      if (indentOf(line) <= 2) break;
      block.push(line);
    }
    if (
      block.some((line) => /^\s*(?:paths|paths-ignore|branches|branches-ignore)\s*:/.test(line))
    ) {
      problems.push(
        `${file}: the pull_request trigger never filters by paths or branches; a workflow that never starts never reports`,
      );
    }
    if (!/\bedited\b/.test(block.join('\n'))) {
      problems.push(
        `${file}: the pull_request trigger lists edited, so a retitled pull request reruns pr-metadata`,
      );
    }
  }
  if (/\$\{\{[^}]*\bsecrets\./.test(text))
    problems.push(`${file}: pull request CI holds no secrets (spec 15.3.23)`);
  if (/^\s*environment\s*:/m.test(text))
    problems.push(`${file}: pull request CI uses no environment`);
  return problems;
}

/**
 * Runs every workflow rule.
 *
 * @param {string} file The workflow's path.
 * @param {string} text Its text.
 * @returns {string[]} Problems.
 */
export function workflowProblems(file, text) {
  const lines = text.split('\n');
  return [
    ...usesProblems(file, lines),
    ...triggerProblems(file, text),
    ...checkoutProblems(file, lines),
    ...installProblems(file, lines),
    ...tokenProblems(file, lines),
    ...backupProblems(file, lines),
    ...ciTriggerProblems(file, text),
  ];
}

if (isMain(import.meta.url)) {
  const root = repoRoot();
  const workflows = listFiles(root).filter((path) =>
    /^\.github\/workflows\/[^/]+\.ya?ml$/.test(path),
  );
  report(
    'workflow-lint',
    workflows.flatMap((path) => workflowProblems(path, readFileSync(join(root, path), 'utf8'))),
  );
}
