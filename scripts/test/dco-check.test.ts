import { afterEach, describe, expect, it } from 'vitest';
import { DEPENDABOT_EMAIL, dcoProblem, signoffs } from '../dco-check.mjs';
import { commitsBetween, type Commit } from '../lib/git.mjs';
import { makeTempRepo, type TempRepo } from './helpers/temp-repo';

const commit = (overrides: Partial<Commit>): Commit => ({
  sha: '0123456789abcdef0123',
  authorName: 'Ana Silva',
  authorEmail: 'ana.silva@example.com',
  message: 'feat: split by shares\n',
  ...overrides,
});

let repo: TempRepo | undefined;
afterEach(() => {
  repo?.remove();
  repo = undefined;
});

describe('signoffs', () => {
  it('reads every Signed-off-by trailer', () => {
    expect(
      signoffs(
        'fix: x\n\nSigned-off-by: Ana Silva <ana.silva@example.com>\r\nSigned-off-by: Bo <bo@example.com>\n',
      ),
    ).toEqual([
      { name: 'Ana Silva', email: 'ana.silva@example.com' },
      { name: 'Bo', email: 'bo@example.com' },
    ]);
  });
});

describe('dcoProblem (spec 13.2, T14)', () => {
  it('accepts a sign-off that matches the author, ignoring case', () => {
    const message = 'feat: x\n\nSigned-off-by: ana silva <Ana.Silva@Example.com>\n';
    expect(dcoProblem(commit({ message }), 'ana-silva')).toBeNull();
  });

  it('rejects a missing sign-off or one by someone else', () => {
    expect(dcoProblem(commit({}), 'ana-silva')).toMatch(
      /has no "Signed-off-by: Ana Silva <ana.silva@example.com>" line/,
    );
    const other = commit({ message: 'feat: x\n\nSigned-off-by: Bo <bo@example.com>\n' });
    expect(dcoProblem(other, 'ana-silva')).not.toBeNull();
  });

  it("exempts Dependabot's own commits only in Dependabot's pull requests (Review Focus 4)", () => {
    const bot = commit({
      authorName: 'dependabot[bot]',
      authorEmail: DEPENDABOT_EMAIL,
      message:
        'Bump hono from 4.13.13 to 4.13.14\n\nSigned-off-by: dependabot[bot] <support@github.com>\n',
    });
    expect(dcoProblem(bot, 'dependabot[bot]')).toBeNull();
    expect(dcoProblem(bot, 'someone-else')).not.toBeNull();
  });

  it('checks real commits in a folder with spaces and skips merge commits (Review Focus 1)', () => {
    repo = makeTempRepo();
    repo.write('a.txt', 'a\n');
    repo.run(['add', '.']);
    repo.run(['commit', '-q', '-m', 'chore: base']);
    repo.run(['switch', '-q', '-c', 'feature']);
    repo.write('b.txt', 'b\n');
    repo.run(['add', '.']);
    repo.run(['commit', '-q', '-s', '-m', 'feat: signed']);
    repo.write('c.txt', 'c\n');
    repo.run(['add', '.']);
    repo.run(['commit', '-q', '-m', 'feat: unsigned']);
    repo.run(['switch', '-q', 'main']);
    repo.write('d.txt', 'd\n');
    repo.run(['add', '.']);
    repo.run(['commit', '-q', '-m', 'chore: main moves']);
    repo.run(['switch', '-q', 'feature']);
    repo.run(['merge', '-q', '--no-ff', '--no-edit', 'main']);
    const commits = commitsBetween('main', 'feature', repo.root);
    expect(commits.map((item) => item.message.split('\n')[0])).toEqual([
      'feat: signed',
      'feat: unsigned',
    ]);
    const problems = commits.flatMap((item) => dcoProblem(item, 'test-person') ?? []);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(
      /has no "Signed-off-by: Test Person <test.person@example.com>" line/,
    );
  });
});
