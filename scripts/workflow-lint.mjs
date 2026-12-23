// The workflow lint (spec 11.11, 12.8, S1, S2): only the plain YAML and bash it can read; GitHub's
// own actions pinned by full SHA with a version comment; no pull_request_target or workflow_run;
// top-level permissions {}; checkout without persisted credentials; installs without scripts and npx
// without installs; no step output that hides a failed command; the Cloudflare token only on wrangler
// steps; no printing in backup.yml; in ci.yml an unfiltered pull_request trigger with edited, no
// secrets and read-only jobs. Local actions under .github/actions/ follow the same step rules.
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { isMain, report } from './lib/cli.mjs';
import { listFiles, repoRoot } from './lib/git.mjs';
import { programName, programPlaces, readShell } from './lib/shell.mjs';
import { childrenOf, listItems, listValues, readWorkflow } from './lib/workflow-file.mjs';

/** @typedef {import('./lib/workflow-file.mjs').WorkflowFile} WorkflowFile */
/** @typedef {import('./lib/workflow-file.mjs').Entry} Entry */

const PINNED = /^(?:actions|github)\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._/-]+)?@[0-9a-f]{40}$/;
const VERSION_COMMENT = /^v\d+(?:\.\d+){0,2}$/;
/** The local files this lint reads, and so the only ones a step or a job may use. */
const LOCAL = /^\.\/\.github\/(?:actions(?:\/[\w.-]+)+\/?|workflows\/[\w.-]+\.ya?ml)$/;
const WORKFLOW_FILE = /^\.github\/workflows\/[^/]+\.ya?ml$/;
const ACTION_FILE = /^\.github\/actions\/(?:.+\/)?(?:action\.ya?ml|dockerfile)$/i;

/** npm commands that install nothing. Any other command needs --ignore-scripts. */
const NPM_SAFE = new Set(
  'run run-script test audit ls list outdated view config pkg version query sbom help'.split(' '),
);
/** npm commands that fetch a package and run it, whatever the flags. */
const NPM_FETCH_AND_RUN = new Set(['exec', 'x', 'init', 'create', 'innit']);
/** Builtins whose own exit code replaces that of a $( ) in the value they are given. */
const DECLARATIONS = new Set(['export', 'local', 'readonly', 'declare', 'typeset']);
const OTHER_PACKAGE_MANAGERS = new Set(['yarn', 'yarnpkg', 'pnpm', 'pnpx', 'bun', 'bunx']);

/**
 * Returns the script of a run entry. A >- block is folded as YAML folds it: a line break becomes a
 * space, except next to an empty or a more indented line.
 *
 * @param {Entry} run A run entry.
 * @returns {{ text: string, lineOf: (offset: number) => number }} The script, and the file's line
 *   for a 0-based line of the script.
 */
function scriptOf(run) {
  if (run.block.length === 0) return { text: run.value, lineOf: () => run.line };
  if (run.value !== '>-')
    return { text: run.block.join('\n'), lineOf: (offset) => run.line + 1 + offset };
  const text = run.block.reduce((script, line, index) => {
    const folds = /^[^ ]/.test(run.block[index - 1] ?? '') && /^[^ ]/.test(line);
    return `${script}${folds ? ' ' : '\n'}${line}`;
  });
  return { text, lineOf: () => run.line };
}

/**
 * Returns the run entries that hold a script. Under defaults:, run: holds settings instead.
 *
 * @param {WorkflowFile} doc A read file.
 * @returns {Entry[]} The entries.
 */
function runEntries(doc) {
  return doc.entries.filter((entry) => entry.key === 'run' && entry.parent?.key !== 'defaults');
}

/**
 * Rejects everything this lint cannot read, so that no other rule passes on text it misread.
 *
 * @param {string} file The file's path.
 * @param {WorkflowFile} doc The read file.
 * @returns {string[]} Problems.
 */
export function unreadableProblems(file, doc) {
  /** @param {number} line @param {string} what @returns {string} */
  const problem = (line, what) =>
    `${file}:${line}: this lint cannot read ${what}; write it plainly (scripts/workflow-lint.mjs)`;
  const problems = doc.problems.map(({ line, why }) => problem(line, why));
  for (const entry of doc.entries) {
    if (entry.key === 'uses' && !/^[\w.]/.test(entry.value))
      problems.push(problem(entry.line, 'a uses: that is not one plain value on its line'));
    if (entry.key === 'shell' && entry.value !== 'bash')
      problems.push(problem(entry.line, 'scripts for a shell other than bash'));
  }
  for (const run of runEntries(doc)) {
    if (run.value === '' || /^['"[]/.test(run.value) || run.value === '{}') {
      problems.push(problem(run.line, 'a run: that is not a plain line or a |, |- or >- block'));
      continue;
    }
    const { text, lineOf } = scriptOf(run);
    for (const { line, what } of readShell(text).problems)
      problems.push(problem(lineOf(line), what));
  }
  return problems;
}

/**
 * Checks every `uses:` reference.
 *
 * @param {string} file The file's path.
 * @param {WorkflowFile} doc The read file.
 * @returns {string[]} Problems.
 */
export function usesProblems(file, doc) {
  /** @type {string[]} */
  const problems = [];
  for (const { key, value: ref, comment, line } of doc.entries) {
    if (key !== 'uses') continue;
    const climbs = ref.split('/').includes('..');
    if (ref.startsWith('.')) {
      if (climbs || !LOCAL.test(ref))
        problems.push(
          `${file}:${line}: ${ref} is not under ./.github/actions/ or ./.github/workflows/, where this lint reads it`,
        );
    } else if (climbs || !PINNED.test(ref)) {
      problems.push(
        `${file}:${line}: ${ref} is not one of GitHub's own actions pinned to a full commit SHA`,
      );
    } else if (!VERSION_COMMENT.test(comment)) {
      problems.push(`${file}:${line}: ${ref} needs a version comment such as "# v7.0.1"`);
    }
  }
  return problems;
}

/**
 * Bans dangerous triggers, wherever their names stand outside a comment, and requires top-level
 * permissions {}.
 *
 * @param {string} file The workflow's path.
 * @param {WorkflowFile} doc The read file.
 * @returns {string[]} Problems.
 */
export function triggerProblems(file, doc) {
  /** @type {string[]} */
  const problems = [];
  doc.code.forEach((text, index) => {
    if (/\b(?:pull_request_target|workflow_run)\b/i.test(text))
      problems.push(`${file}:${index + 1}: pull_request_target and workflow_run are never used`);
  });
  if (!childrenOf(doc, null).some(({ key, value }) => key === 'permissions' && value === '{}'))
    problems.push(`${file}: top-level permissions must be {}`);
  return problems;
}

/**
 * Requires persist-credentials: false under with: on every checkout step.
 *
 * @param {string} file The file's path.
 * @param {WorkflowFile} doc The read file.
 * @returns {string[]} Problems.
 */
export function checkoutProblems(file, doc) {
  return listItems(doc).flatMap((item) => {
    // The step's own keys, not those of a list inside it.
    const step = item.filter((entry) => entry.column === item[0]?.column);
    const uses = step.find((entry) => entry.key === 'uses');
    if (!uses || !/^actions\/checkout[@/]/i.test(uses.value)) return [];
    const settings = step.filter((entry) => entry.key === 'with');
    const safe = settings
      .flatMap((entry) => childrenOf(doc, entry))
      .some((entry) => entry.key === 'persist-credentials' && entry.value === 'false');
    return safe
      ? []
      : [`${file}:${uses.line}: a checkout step lacks persist-credentials: false under with:`];
  });
}

/**
 * Says what is wrong with an npm command.
 *
 * @param {string[]} words The words after npm.
 * @returns {string | null} The problem, or null.
 */
function npmProblem(words) {
  const end = words.indexOf('--');
  const args = end === -1 ? words : words.slice(0, end);
  const names = args.filter((word) => !word.startsWith('-'));
  // In "npm --prefix x ci", x may be the option's value: then every word may be the command.
  const first = args.findIndex((word) => !word.startsWith('-'));
  const unclear = args.slice(0, first).some((option) => !option.includes('='));
  const candidates = unclear ? names : names.slice(0, 1);
  if (candidates.some((name) => NPM_FETCH_AND_RUN.has(name)))
    return 'npm exec and npm init fetch and run packages; use npx --no-install';
  const installs =
    candidates.some((name) => !NPM_SAFE.has(name)) || (names[0] === 'audit' && names[1] === 'fix');
  if (!installs) return null;
  // npm takes any clear beginning of an option for the option: --ig is --ignore-scripts.
  const flags = args.filter((word) => /^-+(?:no-)?ig/.test(word));
  const ignored =
    flags.length > 0 &&
    flags.every((flag) => flag === '--ignore-scripts') &&
    args[args.lastIndexOf('--ignore-scripts') + 1] !== 'false';
  if (ignored) return null;
  if (unclear) return "put npm's options after the command: npm run build -w apps/web";
  if (flags.length > 0)
    return 'npm installs need --ignore-scripts written in full, and no other form of it';
  const name = names[0] === 'audit' ? 'audit fix' : names[0];
  return `"npm ${name}" is not on the list of npm commands that install nothing (NPM_SAFE in scripts/workflow-lint.mjs), so it runs with --ignore-scripts`;
}

/**
 * Requires --ignore-scripts on npm installs and --no-install on npx, and bans other package
 * managers, in every command of every run step (S1).
 *
 * @param {string} file The file's path.
 * @param {WorkflowFile} doc The read file.
 * @returns {string[]} Problems.
 */
export function installProblems(file, doc) {
  /** @type {string[]} */
  const problems = [];
  for (const run of runEntries(doc)) {
    const { text, lineOf } = scriptOf(run);
    for (const { line, words } of readShell(text).commands) {
      // Any word may name the program: sudo npm ci, xargs npm install.
      words.forEach((word, index) => {
        const program = programName(word);
        const hint = programPlaces(words).includes(index)
          ? ''
          : `; this lint takes the word ${word} for a command wherever it stands alone, so quote a text that holds it`;
        const args = words.slice(index + 1);
        /** @type {string | null} */
        let problem = null;
        if (program === 'npm') problem = npmProblem(args);
        if (program === 'npx' && !(args[0] === '--no-install' && /^[^-]/.test(args[1] ?? '')))
          problem = 'npx runs with --no-install first, then a package from the lockfile';
        if (OTHER_PACKAGE_MANAGERS.has(program))
          problem = `${program} is not used here; npm and its lockfile are`;
        if (problem !== null) problems.push(`${file}:${lineOf(line)}: ${problem}${hint}`);
      });
    }
  }
  return problems;
}

/**
 * Refuses a command substitution inside echo or printf that writes a step output, and inside export,
 * local, readonly, declare or typeset in a script that writes one. The exit code is then that of the
 * outer command, so a crash of the inner one reads as an empty output.
 *
 * @param {string} file The file's path.
 * @param {WorkflowFile} doc The read file.
 * @returns {string[]} Problems.
 */
export function outputProblems(file, doc) {
  /** @type {string[]} */
  const problems = [];
  for (const run of runEntries(doc)) {
    const { text, lineOf } = scriptOf(run);
    if (!text.includes('GITHUB_OUTPUT')) continue;
    for (const { line, words } of readShell(text).commands) {
      if (!words.some((word) => word.includes('$()'))) continue;
      const declaration = programPlaces(words)
        .map((place) => words[place] ?? '')
        .find((word) => DECLARATIONS.has(word));
      if (declaration !== undefined) {
        problems.push(
          `${file}:${lineOf(line)}: $( ) inside ${declaration} hides a failed command from GITHUB_OUTPUT; give the variable its value on a line of its own, tag="$(command)", and put ${declaration} on another line`,
        );
        continue;
      }
      if (!words.some((word) => ['echo', 'printf'].includes(programName(word)))) continue;
      // Without a file of its own it may write there through a pipe or the { } around it.
      const elsewhere = words.some((word) => /^&?>/.test(word));
      if (!elsewhere || words.some((word) => word.includes('GITHUB_OUTPUT')))
        problems.push(
          `${file}:${lineOf(line)}: $( ) inside echo or printf hides a failed command from GITHUB_OUTPUT; write tag="$(command)" on its own line, then echo "tag=$tag"`,
        );
    }
  }
  return problems;
}

/**
 * Keeps CLOUDFLARE_API_TOKEN in the env of a step that runs wrangler, never wider (S1).
 *
 * @param {string} file The file's path.
 * @param {WorkflowFile} doc The read file.
 * @returns {string[]} Problems.
 */
export function tokenProblems(file, doc) {
  const allowed = new Set(
    listItems(doc).flatMap((item) => {
      const step = item.filter((entry) => entry.column === item[0]?.column);
      const runsWrangler = step
        .filter((entry) => entry.key === 'run')
        .flatMap((run) => readShell(scriptOf(run).text).commands)
        .some(({ words }) => / npx --no-install wrangler /.test(` ${words.join(' ')} `));
      return step
        .filter((entry) => entry.key === 'env' && runsWrangler)
        .flatMap((env) => childrenOf(doc, env))
        .filter((entry) => entry.key === 'CLOUDFLARE_API_TOKEN')
        .map((entry) => entry.line);
    }),
  );
  return doc.code.flatMap((text, index) =>
    text.includes('CLOUDFLARE_API_TOKEN') && !allowed.has(index + 1)
      ? [
          `${file}:${index + 1}: CLOUDFLARE_API_TOKEN belongs only in the env of a step that runs npx --no-install wrangler`,
        ]
      : [],
  );
}

/**
 * Bans printing in backup.yml (S2): echoing variables, cat, printenv, set -x, verbose curl and
 * WRANGLER_LOG=debug.
 *
 * @param {string} file The workflow's path.
 * @param {WorkflowFile} doc The read file.
 * @returns {string[]} Problems.
 */
export function backupProblems(file, doc) {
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
  for (const run of runEntries(doc)) {
    const { text, lineOf } = scriptOf(run);
    text.split('\n').forEach((line, offset) => {
      for (const rule of rules) {
        if (rule.pattern.test(line))
          problems.push(
            `${file}:${lineOf(offset)}: backup.yml never prints: this line ${rule.why}`,
          );
      }
    });
  }
  doc.code.forEach((text, index) => {
    if (/WRANGLER_LOG\s*[:=]\s*['"]?debug/i.test(text))
      problems.push(`${file}:${index + 1}: WRANGLER_LOG=debug is banned in backup.yml`);
  });
  return problems;
}

/**
 * ci.yml only: the pull_request trigger has no paths or branches filter and lists edited; pull
 * request CI holds no secrets, uses no environment and only reads the repository (spec 12.8,
 * 15.3.23).
 *
 * @param {string} file The workflow's path.
 * @param {WorkflowFile} doc The read file.
 * @returns {string[]} Problems.
 */
export function ciProblems(file, doc) {
  if (basename(file) !== 'ci.yml') return [];
  /** @type {string[]} */
  const problems = [];
  const trigger = doc.entries.find(
    ({ key, parent }) => key === 'pull_request' && parent?.key === 'on' && parent.parent === null,
  );
  const settings = trigger ? childrenOf(doc, trigger) : [];
  const types = settings.find((entry) => entry.key === 'types');
  if (!trigger || !types) problems.push(`${file}: ci.yml runs on pull_request with a types list`);
  if (settings.some(({ key }) => /^(?:paths|branches)(?:-ignore)?$/.test(key))) {
    problems.push(
      `${file}: the pull_request trigger never filters by paths or branches; a workflow that never starts never reports`,
    );
  }
  if (types && !listValues(doc, types).includes('edited')) {
    problems.push(
      `${file}: the pull_request trigger lists edited, so a retitled pull request reruns pr-metadata`,
    );
  }
  doc.code.forEach((text, index) => {
    if (/\bsecrets\b/i.test(text))
      problems.push(`${file}:${index + 1}: pull request CI holds no secrets`);
  });
  for (const entry of doc.entries) {
    if (entry.key === 'environment')
      problems.push(`${file}:${entry.line}: pull request CI uses no environment`);
    if (entry.key !== 'permissions' || entry.value === '{}') continue;
    const grants = childrenOf(doc, entry).map(({ key, value }) => `${key}: ${value}`);
    if (entry.value !== '' || grants.join() !== 'contents: read')
      problems.push(`${file}:${entry.line}: a job in ci.yml holds only contents: read`);
  }
  return problems;
}

/**
 * Requires a local action to be a composite one: its steps are all this lint can read of an action.
 *
 * @param {string} file The action's path.
 * @param {WorkflowFile} doc The read file.
 * @returns {string[]} Problems.
 */
export function compositeProblems(file, doc) {
  const composite = doc.entries.some(
    ({ key, value, parent }) =>
      key === 'using' && parent?.key === 'runs' && /^(['"]?)composite\1$/.test(value),
  );
  return composite ? [] : [`${file}: a local action is composite, so that its steps can be linted`];
}

/**
 * Runs every rule on one workflow or local action.
 *
 * @param {string} file Its path.
 * @param {string} text Its text.
 * @returns {string[]} Problems.
 */
export function workflowProblems(file, text) {
  const doc = readWorkflow(text);
  const isAction = ACTION_FILE.test(file);
  return [
    ...unreadableProblems(file, doc),
    ...usesProblems(file, doc),
    ...checkoutProblems(file, doc),
    ...installProblems(file, doc),
    ...outputProblems(file, doc),
    ...tokenProblems(file, doc),
    ...(isAction
      ? compositeProblems(file, doc)
      : [...triggerProblems(file, doc), ...backupProblems(file, doc), ...ciProblems(file, doc)]),
  ];
}

/**
 * Picks the files this lint reads: the workflows and the local actions.
 *
 * @param {string[]} paths Repository paths.
 * @returns {string[]} Those paths. A Dockerfile action is one of them, and fails.
 */
export function lintedFiles(paths) {
  return paths.filter((path) => WORKFLOW_FILE.test(path) || ACTION_FILE.test(path));
}

if (isMain(import.meta.url)) {
  const root = repoRoot();
  report(
    'workflow-lint',
    lintedFiles(listFiles(root)).flatMap((path) =>
      workflowProblems(path, readFileSync(join(root, path), 'utf8')),
    ),
  );
}
