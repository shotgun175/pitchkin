import { describe, expect, it } from 'vitest';
import { lintedFiles, workflowProblems } from '../workflow-lint.mjs';

const SHA = '3d3c42e5aac5ba805825da76410c181273ba90b1';
const CI = '.github/workflows/ci.yml';
const DEPLOY = '.github/workflows/deploy-staging.yml';
const BACKUP = '.github/workflows/backup.yml';
const ACTION = '.github/actions/local/action.yml';
const CHECKOUT = [
  `- uses: actions/checkout@${SHA} # v7.0.1`,
  '  with:',
  '    persist-credentials: false',
];
const GOOD = [
  '# A comment may say pull_request_target, workflow_run or secrets.',
  'name: demo',
  'on:',
  '  pull_request:',
  '    types: [opened, synchronize, reopened, edited]',
  '  push:',
  '    branches: [main]',
  'permissions: {}',
  'jobs:',
  '  build:',
  '    runs-on: ubuntu-latest',
  '    permissions:',
  '      contents: read',
  '    defaults:',
  '      run:',
  '        shell: bash',
  '    steps:',
  ...CHECKOUT.map((line) => `      ${line}`),
  '      - name: Install with npm ci',
  '        run: npm ci --ignore-scripts',
  '      - if: github.event_name == \'push\' && matrix.browser != "webkit"',
  '        run: |',
  '          version="$(npx --no-install playwright --version | cut -d\' \' -f2)"',
  '          echo "version=$version" >> "$GITHUB_OUTPUT"',
  '      - run: |',
  "          # npm ci would need --ignore-scripts, and an apostrophe here isn't a quote",
  '          if [ "$RUN" = "true" ]; then',
  '            npx --no-install vitest run',
  '          else',
  '            echo "took $(( $(date +%s) - STARTED )) seconds; npm ci was not run" >> "$GITHUB_STEP_SUMMARY"',
  '          fi',
  '          "$RUNNER_TEMP/bin/zizmor" --format=github .github',
  '      - run: >-',
  '          npm run test:e2e --',
  '          --project="$PROJECT"',
  '      - uses: ./.github/actions/local',
].join('\n');

/** A workflow that follows every rule but for these steps. */
const withSteps = (...steps: string[]): string =>
  [
    'on: push',
    'permissions: {}',
    'jobs:',
    '  build:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    ...steps.map((line) => `      ${line}`),
  ].join('\n');
const stepProblems = (...steps: string[]): string[] =>
  workflowProblems(DEPLOY, withSteps(...steps));
/** The problems of one script, written as a | block. */
const scriptProblems = (...script: string[]): string[] =>
  stepProblems('- run: |', ...script.map((line) => `    ${line}`));

describe('workflowProblems', () => {
  it('passes a workflow that follows every rule', () => {
    expect(workflowProblems(CI, GOOD)).toEqual([]);
  });

  it('names the file and the line', () => {
    expect(scriptProblems('echo one', 'npm ci')[0]).toMatch(
      /^\.github\/.*staging\.yml:9: "npm ci" /,
    );
  });
});

describe('what the lint cannot read', () => {
  const cannotRead = expect.arrayContaining([expect.stringMatching(/cannot read/)]) as unknown;

  it.each([
    ['a quoted key', ['- "uses": evil/action@v1']],
    ['a key with a space before its colon', ['- uses : evil/action@v1']],
    ['a flow map', ['- { uses: evil/action@v1 }']],
    ['an anchor', ['- run: &x echo hi']],
    ['an alias', ['- run: *x']],
    ['a merge key', ['- <<: *x']],
    ['a tag', ['- run: !!str npm ci']],
    ['an explicit key', ['- ? uses', '  : evil/action@v1']],
    ['a quoted uses:', [`- uses: "actions/cache@${SHA}" # v7.0.1`]],
    ['a uses: on the next line', ['- uses:', '    evil/action@v1']],
    ['a uses: in a block', ['- uses: >-', '    evil/action@v1']],
    ['a quoted run:', ["- run: 'npm ci'"]],
    ['a run: over several lines', ['- run: echo hi', '    && npm ci']],
    ['a run: on the next line', ['- run:', '    npm ci']],
    ['a block with an indentation number', ['- run: |2', '      npm ci']],
    ['a > block', ['- run: >', '    npm ci']],
    ['a dash alone on its line', ['-', '  uses: evil/action@v1']],
    ['a tab', ['- run: |', '    npm\tci']],
    ['an escape in a quoted value', ['- name: "\\x75ses"']],
    ['a list over several lines', ['- with:', '    x: [a,', '      b]']],
    ['a shell other than bash', ['- run: npm ci', '  shell: pwsh']],
  ])('rejects %s', (_name, steps) => {
    expect(stepProblems(...steps)).toEqual(cannotRead);
  });

  it.each([
    ['a command in a variable', '$NPM ci'],
    ['a command in a workflow expression', '${{ matrix.command }}'],
    ['a command in a brace pattern', '{npm,ci}'],
    ['eval', 'eval "npm ci"'],
    ['a trap', 'trap "npm ci" EXIT'],
    ['a trap behind another word', 'command trap "npm ci" EXIT'],
    ['env with a variable', 'env $NPM ci'],
    ['env with settings and a variable', 'env -i -u HOME CI=1 $NPM ci'],
    ['env that splits a text', 'env -S "npm ci"'],
    ['sudo with a variable', 'sudo $NPM ci'],
    ['sudo with options and a variable', 'sudo -E -u root "$NPM" ci'],
    ['sudo with a long option and a variable', 'sudo --user root $NPM ci'],
    ['command with a variable', 'command $NPM ci'],
    ['exec with a variable', 'exec $NPM ci'],
    ['exec with a file and a variable', 'exec 2>&1 $NPM ci'],
    ['xargs with a variable', 'echo ci | xargs $NPM'],
    ['xargs with options and a variable', 'echo ci | xargs -0 -n 1 -I{} $NPM {}'],
    ['two such words and a variable', 'sudo env CI=1 $NPM ci'],
    ['bash -c', 'bash -c "npm ci"'],
    ['a script piped into a shell', 'echo "npm ci" | sh'],
    ['backticks', 'echo `npm ci`'],
    ['a quote that never closes', "echo 'npm ci"],
    ['a here-document', 'cat <<EOF'],
    ['commands that look like arithmetic', 'echo $((npm ci); echo x)'],
    ['commands in parentheses that look like arithmetic', 'X=$((npm ci);(true))'],
    ['the same without the $', '((npm ci);(true))'],
    ['the same in quotes', 'echo "$((npm ci);(true))"'],
    ['the same with an operator', 'X=$((npm ci)||(true))'],
    ["a $' ' string", "echo $'a\\'b' npm"],
  ])('rejects %s in a script', (_name, script) => {
    expect(scriptProblems(script)).toEqual(cannotRead);
  });

  it.each([
    ['a > block', ['- run: >', '    echo hi'], /the block form >; use \|, \|- or >-/],
    ['a block that keeps its last line', ['- run: |+', '    echo hi'], /use \|, \|- or >-/],
    ['an empty map', ['- with: {}'], /leave the value empty/],
    ['a flow map', ['- with: { a: b }'], /one "key: value" on each line/],
  ])('names the accepted form for %s', (_name, steps, message) => {
    expect(stepProblems(...steps)[0]).toMatch(message);
  });

  it('names the --option="$X" form when a long option makes the command unclear', () => {
    const hint = [expect.stringMatching(/cannot read.*--option="\$X".*short form/)];
    expect(scriptProblems('sudo --user "$USER" ls')).toEqual(hint);
    expect(scriptProblems('find . -print0 | xargs --null rm -f "$FLAG"')).toEqual(hint);
    expect(scriptProblems('sudo --user="$USER" ls', 'xargs -0 rm -f "$FLAG"')).toEqual([]);
    expect(scriptProblems('$NPM ci --silent')[0]).not.toMatch(/--option/);
  });

  it('asks once for LF endings in a file with CRLF', () => {
    expect(workflowProblems(CI, GOOD.replaceAll('\n', '\r\n'))).toEqual([
      expect.stringMatching(/ci\.yml:1: .*CRLF line endings; save the file with LF endings/),
    ]);
  });

  it('reads the bash our workflows are likely to need', () => {
    expect(
      scriptProblems(
        'set -euo pipefail',
        'args=(--env "$TARGET")',
        'for i in $(seq 1 60); do',
        '  if [[ "$STATUS" == complete || "$STATUS" =~ ^(done|ok)$ ]]; then break; fi',
        '  curl -fsS -o body.json "https://example.com/$i" 2>&1 >/dev/null || sleep 5',
        'done < list.txt',
        'case "$TAG" in',
        '  v*) npx --no-install wrangler deploy "${args[@]}" ;;',
        '  *) echo "not a tag: $TAG" >&2; exit 1 ;;',
        'esac',
        'jq -r \'.a | "\\(.b)"\' body.json | sha256sum --check --strict',
        '{ echo "a"; echo "b"; } >> "$GITHUB_OUTPUT"',
        'echo "$(( (A + 1) * (B + 2) )) $(((A + 1) * 2))"',
        'for ((i = 0; i < (3); i++)); do echo "$i"; done',
        'find . -print0 | xargs -0 -n 1 rm -f "$FLAG"',
        'sudo -E apt-get install "$PACKAGE"',
        'sudo -u root rm "$FILE"',
        'command -v "$TOOL" > /dev/null',
        'exec > "$LOG" 2>&1',
        'env -u HOME CI=1 node "$SCRIPT"',
      ),
    ).toEqual([]);
  });
});

describe('uses: (spec 11.11)', () => {
  it("allows only GitHub's own actions pinned to a full SHA with a version comment", () => {
    const problems = stepProblems(
      '- uses: someone/action@v1',
      '- uses: actions/cache@v7',
      `- uses: actions/cache@${SHA}`,
      `- uses: actions/cache@${SHA} # v7.0.1`,
    );
    expect(problems).toHaveLength(3);
    expect(problems[2]).toMatch(/needs a version comment/);
  });

  it('counts only the folders it lints as local', () => {
    expect(stepProblems('- uses: ./.github/actions/local')).toEqual([]);
    for (const ref of [
      './../x',
      './tools/action',
      '../x',
      './.github/actions/../../x',
      './.github/actions',
    ])
      expect(stepProblems(`- uses: ${ref}`), ref).toHaveLength(1);
  });
});

describe('triggers and permissions', () => {
  const withTrigger = (...trigger: string[]): string =>
    withSteps('- run: echo hi').replace('on: push', trigger.join('\n'));

  it.each([
    ['a key', ['on:', '  pull_request_target:']],
    ['a list item', ['on:', '  - workflow_run']],
    ['a quoted key', ['on:', '  "pull_request_target":']],
    ['a flow list', ['on:', '  [push, workflow_run]']],
    ['a one-line list', ['on: [push, workflow_run]']],
    ['a key with a space before its colon', ['on:', '  pull_request_target :']],
  ])('finds a banned trigger written as %s', (_name, trigger) => {
    expect(workflowProblems(DEPLOY, withTrigger(...trigger))).toEqual(
      expect.arrayContaining([expect.stringMatching(/are never used/)]),
    );
  });

  it('needs permissions: {} at the top level, not inside a script', () => {
    const missing = withSteps('- run: |', '    permissions: {}').replace(
      /^permissions: \{\}\n/m,
      '',
    );
    const problem = `${DEPLOY}: top-level permissions must be {}`;
    expect(workflowProblems(DEPLOY, missing)).toContain(problem);
    const wide = withSteps('- run: echo hi').replace('{}', 'write-all');
    expect(workflowProblems(DEPLOY, wide)).toEqual([problem]);
  });
});

describe('checkout', () => {
  it('requires persist-credentials: false under with:', () => {
    expect(stepProblems(...CHECKOUT)).toEqual([]);
    expect(stepProblems(...CHECKOUT.slice(0, 1), '- run: echo hi')).toHaveLength(1);
    expect(
      stepProblems('- name: Get the code', ...CHECKOUT.map((l) => l.replace('- ', '  '))),
    ).toEqual([]);
  });

  it.each([
    ['env:', ['  env:', '    persist-credentials: false']],
    ['a block', ['  with:', '    ref: |', '      persist-credentials: false']],
    ['a comment', ['  with:', '    persist-credentials: true # persist-credentials: false']],
  ])('is not satisfied by %s', (_name, rest) => {
    expect(stepProblems(CHECKOUT[0] ?? '', ...rest)).toEqual([
      expect.stringMatching(/lacks persist-credentials: false/),
    ]);
  });

  it('finds a checkout whose name is written in other letters', () => {
    expect(stepProblems(`- uses: actions/Checkout@${SHA} # v7.0.1`)).toHaveLength(1);
  });
});

describe('installs (S1)', () => {
  it.each([
    'npm ci',
    'npm install',
    'npm i left-pad',
    'npm add left-pad',
    'npm --prefix tools ci',
    'npm --loglevel=error ci',
    'npm update',
    'npm audit fix',
    'npm ci --ignore-scripts=false',
    'npm ci --ignore-scripts false',
    'npm ci --ignore-scripts --no-ignore-scripts',
    'npm ci --ignore-scripts --ig=false',
    'npm ci --ignore-scripts --ignor false',
    'npm ci --ignore-scripts --no-ig',
    'npm ci && echo --ignore-scripts',
    'npm ci; npm ci --ignore-scripts',
    'npm ci | tee --ignore-scripts',
    'npm ci # --ignore-scripts',
    'npm ci -- --ignore-scripts',
    'n"p"m ci',
    'sudo npm ci',
    'CI=1 npm ci',
    'echo "$(npm ci)"',
    '(cd tools && npm ci)',
    'diff <(npm ci) x',
    'for ((i = 0; i < 3; i++)); do npm ci; done',
    'case a in a) npm ci ;; esac',
    'npm>log ci',
    'if true; then npm ci; fi',
    'npm exec vitest --ignore-scripts',
    'npm init vite --ignore-scripts',
    'npx vitest',
    'npx -y vitest --no-install',
    'npx --no-install --yes vitest',
    'yarn',
    'pnpm install --ignore-scripts',
    'bun x vitest',
    'bunx vitest',
  ])('rejects %s', (script) => {
    expect(scriptProblems(script)).toEqual([
      expect.stringMatching(/yml:\d+: .*\b(?:npm|npx|yarn|pnpm|bunx?)\b/),
    ]);
  });

  it('joins continued lines and folded blocks before it judges them', () => {
    expect(scriptProblems('npm \\', '  ci')).toHaveLength(1);
    expect(scriptProblems('npm ci \\', '  --ignore-scripts')).toEqual([]);
    expect(scriptProblems('# a comment never continues \\', 'npm ci')).toHaveLength(1);
    expect(stepProblems('- run: >-', '    npm', '    ci')).toHaveLength(1);
    expect(stepProblems('- run: >-', '    npm ci', '    --ignore-scripts')).toEqual([]);
  });

  it.each([
    'npm ci --ignore-scripts',
    'npm --prefix=tools ci --ignore-scripts',
    'npm run ci',
    'npm run test:e2e -- --project="$PROJECT"',
    'npm audit signatures',
    'npm --version',
    'npx --no-install playwright install --with-deps webkit',
    'echo "run npm ci or yarn"',
  ])('passes %s', (script) => {
    expect(scriptProblems(script)).toEqual([]);
  });

  it.each([
    ['npm --silent run build', /put npm's options after the command: npm run build -w apps\/web/],
    ['npm -w apps/web run build', /put npm's options after the command/],
    ['npm why left-pad', /"npm why" is not on the list of npm commands that install nothing/],
    ['npm start', /"npm start" is not on the list of npm commands that install nothing/],
    ['npm pack --dry-run', /"npm pack" is not on the list of npm commands that install nothing/],
    [
      'npm ci --ignore-scripts --ig=false',
      /need --ignore-scripts written in full, and no other form of it/,
    ],
    ['echo npm is ready', /takes the word npm for a command.*quote a text/],
    ['which npx', /takes the word npx for a command/],
  ])('says what to do about %s', (script, message) => {
    expect(scriptProblems(script)).toEqual([expect.stringMatching(message)]);
  });

  it('keeps the hint about texts for words that are not the command', () => {
    for (const script of ['npm ci', 'sudo npm ci', 'CI=1 npx vitest'])
      expect(scriptProblems(script), script).toEqual([expect.not.stringMatching(/quote a text/)]);
  });

  it('leaves a step name alone', () => {
    expect(stepProblems('- name: npm ci without flags', '  run: echo hi')).toEqual([]);
  });
});

describe('step outputs', () => {
  it.each([
    ['in double quotes', 'echo "tag=$(node tag.mjs)" >> "$GITHUB_OUTPUT"'],
    ['without quotes', 'echo tag=$(node tag.mjs) >> $GITHUB_OUTPUT'],
    ['through a pipe inside', 'echo "v=$(npx --no-install x | cut -c2-)" >> "$GITHUB_OUTPUT"'],
    ['with printf', 'printf "tag=%s" "$(node tag.mjs)" >> "$GITHUB_OUTPUT"'],
    ['with the file first', '>> "$GITHUB_OUTPUT" echo "tag=$(node tag.mjs)"'],
    ['with braces', 'echo "tag=$(node tag.mjs)" >> "${GITHUB_OUTPUT}"'],
    ['through tee', 'echo "tag=$(node tag.mjs)" | tee -a "$GITHUB_OUTPUT"'],
    ['in a group', '{ echo "tag=$(node tag.mjs)"; echo "x=1"; } >> "$GITHUB_OUTPUT"'],
    ['inside arithmetic', 'echo "s=$(( $(date +%s) - START ))" >> "$GITHUB_OUTPUT"'],
    ['after a condition', 'if true; then echo "a=$(date)" >> "$GITHUB_OUTPUT"; fi'],
  ])('refuses a command substitution that echo would swallow, %s', (_name, script) => {
    expect(scriptProblems(script)).toContainEqual(
      expect.stringMatching(/hides a failed command.*tag="\$\(/),
    );
  });

  it.each([
    ['export', 'export tag="$(node tag.mjs)"'],
    ['local', 'local tag="$(node tag.mjs)"'],
    ['readonly', 'readonly tag=$(node tag.mjs)'],
    ['declare', 'declare -r tag="$(node tag.mjs)"'],
    ['typeset', 'typeset tag="$(node tag.mjs)"'],
    ['export after a condition', 'if true; then export tag="$(node tag.mjs)"; fi'],
    ['export that writes elsewhere', 'export tag="$(node tag.mjs)" 2> /dev/null'],
  ])('refuses a command substitution that a declaration would swallow, %s', (_name, script) => {
    expect(scriptProblems(script, 'echo "tag=$tag" >> "$GITHUB_OUTPUT"')).toEqual([
      expect.stringMatching(/hides a failed command.*tag="\$\(/),
    ]);
  });

  it('accepts a declaration without a command, and the word as an argument', () => {
    expect(
      scriptProblems(
        'tag="$(node tag.mjs)"',
        'export tag',
        'declare -i next=$((COUNT + 1))',
        'node report.mjs export "$(date)" > report.txt',
        'echo "tag=$tag" >> "$GITHUB_OUTPUT"',
      ),
    ).toEqual([]);
  });

  it('accepts a variable assigned first, and an echo that writes elsewhere', () => {
    expect(
      scriptProblems(
        'tag="$(node tag.mjs)"',
        'echo "tag=$tag" >> "$GITHUB_OUTPUT"',
        'echo "next=$((COUNT + 1))" >> "$GITHUB_OUTPUT"',
        'echo "took $(date) seconds" >> "$GITHUB_STEP_SUMMARY"',
        'echo "found $(date)" >&2',
      ),
    ).toEqual([]);
    expect(scriptProblems('echo "found $(date)"')).toEqual([]);
  });
});

describe('the Cloudflare token (S1)', () => {
  const TOKEN = 'CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}';

  it('stays in the env of wrangler steps', () => {
    expect(
      stepProblems(
        '- env:',
        `    ${TOKEN}`,
        '  run: |',
        '    npm run build',
        '    npx --no-install wrangler versions upload',
      ),
    ).toEqual([]);
    expect(stepProblems('- env:', `    ${TOKEN}`, '  run: npm run build')).toHaveLength(1);
    const jobLevel = withSteps('- run: npx --no-install wrangler deploy').replace(
      '    steps:',
      `    env:\n      ${TOKEN}\n    steps:`,
    );
    expect(workflowProblems(DEPLOY, jobLevel)).toHaveLength(1);
  });

  it('is not allowed by a comment or a name that mentions wrangler', () => {
    expect(
      stepProblems(
        '- name: npx --no-install wrangler deploy',
        '  env:',
        `    ${TOKEN}`,
        '  run: |',
        '    # npx --no-install wrangler deploy',
        '    npm run build',
      ),
    ).toHaveLength(1);
  });
});

describe('backup.yml (S2)', () => {
  it('never prints', () => {
    const text = withSteps(
      '- env:',
      '    WRANGLER_LOG: debug',
      '  run: |',
      '    set -x',
      '    echo "$URL"',
      '    cat export.json',
      '    printenv',
      '    curl -sSv https://example.com',
      '    zstd -q ledger.sql',
      '    echo "::add-mask::$URL"',
      '    echo "name=pitchkin-ledger-$DAY" >> "$GITHUB_OUTPUT"',
    );
    expect(workflowProblems(BACKUP, text)).toHaveLength(6);
    expect(workflowProblems(DEPLOY, text)).toEqual([]);
  });
});

describe('ci.yml (spec 12.8, Review Focus 5)', () => {
  const TYPES = '    types: [opened, synchronize, reopened, edited]';
  const changed = (from: string, to: string): string[] => {
    expect(GOOD).toContain(from);
    return workflowProblems(CI, GOOD.replace(from, to));
  };

  it('needs an unfiltered pull_request trigger with a types list that holds edited', () => {
    expect(changed(TYPES, `${TYPES}\n    paths: ['src/**']`)).toHaveLength(1);
    expect(changed(TYPES, '    types: [opened] # edited')).toEqual([
      expect.stringMatching(/lists edited/),
    ]);
    expect(changed(TYPES, '    # types: [edited]')).toHaveLength(1);
    expect(changed(TYPES, '    types:\n      - opened\n      - edited')).toEqual([]);
  });

  it.each([
    'secrets.TOKEN',
    "secrets['TOKEN']",
    'toJSON(secrets)',
    'SECRETS.TOKEN',
    "format('}}', secrets.TOKEN)",
  ])('holds no secrets: %s', (expression) => {
    const step = `      - env:\n          TOKEN: \${{ ${expression} }}\n        run: echo hi`;
    expect(workflowProblems(CI, `${GOOD}\n${step}`)).toEqual([
      expect.stringMatching(/holds no secrets/),
    ]);
  });

  it('finds secrets: inherit and an environment', () => {
    expect(changed('    runs-on:', '    secrets: inherit\n    runs-on:')).toHaveLength(1);
    expect(changed('    runs-on:', '    environment: staging\n    runs-on:')).toHaveLength(1);
  });

  it('lets a job hold only contents: read', () => {
    const only = [expect.stringMatching(/holds only contents: read/)];
    expect(changed('contents: read', 'contents: write')).toEqual(only);
    expect(changed('contents: read', 'contents: read\n      id-token: write')).toEqual(only);
    expect(changed('permissions:\n      contents: read', 'permissions: read-all')).toEqual(only);
  });

  it('leaves other workflows to their own rules', () => {
    const nightly = GOOD.replace('contents: read', 'issues: write').replace(
      '    runs-on:',
      '    environment: staging\n    runs-on:',
    );
    expect(workflowProblems('.github/workflows/nightly.yml', nightly)).toEqual([]);
  });
});

describe('local actions', () => {
  const action = (...steps: string[]): string =>
    [
      'name: local',
      'description: A local action.',
      'runs:',
      '  using: composite',
      '  steps:',
      ...steps.map((line) => `    ${line}`),
    ].join('\n');

  it('follow the uses, checkout and run rules', () => {
    expect(
      workflowProblems(
        ACTION,
        action(...CHECKOUT, '- run: npm ci --ignore-scripts', '  shell: bash'),
      ),
    ).toEqual([]);
    expect(
      workflowProblems(
        ACTION,
        action('- uses: evil/action@v1', ...CHECKOUT.slice(0, 1), '- run: npm ci', '  shell: bash'),
      ),
    ).toHaveLength(3);
  });

  it('are composite, because an action with its own code or image hides its steps', () => {
    const node = action('- run: echo hi').replace('composite', 'node24');
    expect(workflowProblems(ACTION, node)).toEqual([expect.stringMatching(/is composite/)]);
  });

  it('are picked with the workflows', () => {
    const paths = [
      '.github/workflows/ci.yml',
      '.github/workflows/nightly.yaml',
      '.github/actions/local/action.yml',
      '.github/actions/deep/er/action.yaml',
      '.github/actions/image/Dockerfile',
    ];
    expect(
      lintedFiles([...paths, '.github/dependabot.yml', '.github/actions/a/README.md']),
    ).toEqual(paths);
  });
});
