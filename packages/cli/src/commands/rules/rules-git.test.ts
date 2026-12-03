/**
 * The real rules-git adapter against real git (internal, internal): a
 * failed `git ls-files` is null, never an empty list, and an adapter anchored
 * at the root lists root-relative paths from any subdirectory. And the
 * default-branch guard `--publish` runs behind (round 3 F-045).
 */
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  createRulesGit,
  createRulesGitAtRoot,
  isCommitSha,
  parseRepoFullName,
  PUBLISH_DEFAULT_BRANCH_ONLY,
  publishTarget,
  resolvePublishRef,
  type RulesGit,
} from './rules-git.js';

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

describe('createRulesGit (real git)', () => {
  let dir: string;

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'rules-git-')));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('listMarkdown is null outside a repository, where git ls-files fails', () => {
    expect(createRulesGit(dir).listMarkdown()).toBeNull();
    expect(createRulesGitAtRoot(dir).listMarkdown()).toBeNull();
  });

  it('listMarkdown is [] in a repository with no tracked .md file', () => {
    git(dir, 'init', '-q');
    writeFileSync(join(dir, 'a.txt'), 'x');
    git(dir, 'add', 'a.txt');
    expect(createRulesGit(dir).listMarkdown()).toEqual([]);
  });

  it('listMarkdown lists tracked .md files only', () => {
    git(dir, 'init', '-q');
    writeFileSync(join(dir, 'a.md'), '# A\n');
    writeFileSync(join(dir, 'untracked.md'), '# U\n');
    git(dir, 'add', 'a.md');
    expect(createRulesGit(dir).listMarkdown()).toEqual(['a.md']);
  });

  it('anchored at the root, it lists root-relative paths from a subdirectory', () => {
    git(dir, 'init', '-q');
    mkdirSync(join(dir, 'sub', 'deep'), { recursive: true });
    writeFileSync(join(dir, 'CLAUDE.md'), '# Root\n');
    writeFileSync(join(dir, 'sub', 'b.md'), '# B\n');
    writeFileSync(join(dir, 'sub', 'deep', 'c.md'), '# C\n');
    git(dir, 'add', '.');
    const fromSub = createRulesGitAtRoot(join(dir, 'sub', 'deep'));
    expect(fromSub.root()).toBe(dir);
    expect(fromSub.listMarkdown()?.sort()).toEqual(
      ['CLAUDE.md', 'sub/b.md', 'sub/deep/c.md'].sort(),
    );
    // A root-relative scope means the same files wherever it was started.
    expect(fromSub.listMarkdown('sub')?.sort()).toEqual([
      'sub/b.md',
      'sub/deep/c.md',
    ]);
  });
  it('changedMarkdown lists tracked md files that differ from HEAD, staged or not (round 3 F-202)', () => {
    git(dir, 'init', '-q');
    git(dir, 'config', 'user.email', 't@example.com');
    git(dir, 'config', 'user.name', 'T');
    writeFileSync(join(dir, 'a.md'), 'a\n');
    writeFileSync(join(dir, 'b.md'), 'b\n');
    writeFileSync(join(dir, 'c.txt'), 'c\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'init');
    const rg = createRulesGit(dir);
    expect(rg.changedMarkdown()).toEqual([]);
    writeFileSync(join(dir, 'a.md'), 'edited\n');
    writeFileSync(join(dir, 'c.txt'), 'edited\n');
    writeFileSync(join(dir, 'untracked.md'), 'u\n');
    git(dir, 'mv', 'b.md', 'renamed.md');
    expect(rg.changedMarkdown()?.sort()).toEqual([
      'a.md',
      'b.md',
      'renamed.md',
    ]);
    expect(rg.changedMarkdown('a.md')).toEqual(['a.md']);
  });

  it('changedMarkdown is null outside a repository', () => {
    expect(createRulesGit(dir).changedMarkdown()).toBeNull();
  });
});

describe('isAncestor takes only commit names (round 3 F-205)', () => {
  let dir: string;
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'rules-git-')));
    git(dir, 'init', '-q');
    git(dir, 'config', 'user.email', 't@example.com');
    git(dir, 'config', 'user.name', 'T');
    writeFileSync(join(dir, 'a.md'), 'a\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'one');
    writeFileSync(join(dir, 'a.md'), 'b\n');
    git(dir, 'commit', '-q', '-am', 'two');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const sha = (rev: string) =>
    execFileSync('git', ['rev-parse', rev], {
      cwd: dir,
      encoding: 'utf-8',
    }).trim();

  it('answers for two real commits', () => {
    const rg = createRulesGit(dir);
    expect(rg.isAncestor(sha('HEAD~1'), sha('HEAD'))).toBe(true);
    expect(rg.isAncestor(sha('HEAD'), sha('HEAD~1'))).toBe(false);
  });

  it('is null for a revision expression or an option, never asking git', () => {
    const rg = createRulesGit(dir);
    for (const bad of ['HEAD', 'HEAD~1', '--all', '-h', 'main^{commit}', '']) {
      expect(rg.isAncestor(bad, sha('HEAD'))).toBeNull();
      expect(rg.isAncestor(sha('HEAD'), bad)).toBeNull();
    }
    expect(isCommitSha(sha('HEAD'))).toBe(true);
    expect(isCommitSha('abc12')).toBe(false);
  });
});

describe('the --publish default-branch guard (D9.3, round 3 F-045)', () => {
  const where = (ref: string | null, defaultBranch: string | null) => ({
    ref,
    defaultBranch,
  });

  it('allows exactly refs/heads/<default branch>, and returns that ref', () => {
    expect(publishTarget(where('refs/heads/main', 'main'))).toEqual({
      ok: true,
      ref: 'refs/heads/main',
    });
  });

  it('refuses another branch, a PR merge ref, a tag or a bare name', () => {
    for (const ref of [
      'refs/heads/feature',
      'refs/pull/7/merge',
      'refs/tags/main',
      'main',
      'refs/heads/main2',
    ]) {
      const target = publishTarget(where(ref, 'main'));
      expect(target.ok).toBe(false);
      const refusal = target.ok ? '' : target.refusal;
      expect(refusal).toContain(PUBLISH_DEFAULT_BRANCH_ONLY);
      expect(refusal).toContain(`checked out: ${ref}`);
    }
  });

  it('fails closed when the ref or the default branch is unknown', () => {
    const refusal = (w: ReturnType<typeof where>) => {
      const target = publishTarget(w);
      return target.ok ? null : target.refusal;
    };
    expect(refusal(where(null, 'main'))).toContain('checked out: unknown');
    expect(refusal(where('refs/heads/main', null))).toContain(
      'default: unknown',
    );
    expect(publishTarget(where(null, null)).ok).toBe(false);
  });

  const fakeGit = (ref: string | null, def: string | null) =>
    ({
      currentRef: () => ref,
      defaultBranch: () => def,
      remoteBranchCommit: () => null,
    }) as unknown as RulesGit;

  it('reads GITHUB_REF and the event payload default branch before git', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'rules-event-')));
    try {
      const event = join(dir, 'event.json');
      writeFileSync(
        event,
        JSON.stringify({ repository: { default_branch: 'trunk' } }),
      );
      expect(
        resolvePublishRef(
          {
            GITHUB_ACTIONS: 'true',
            GITHUB_REF: 'refs/heads/trunk',
            GITHUB_EVENT_PATH: event,
          },
          fakeGit('refs/heads/local', 'main'),
        ),
      ).toEqual({ ref: 'refs/heads/trunk', defaultBranch: 'trunk' });
      // Outside GitHub Actions the same variables are a leftover export,
      // never the ref (round 3 F-202).
      expect(
        resolvePublishRef(
          { GITHUB_REF: 'refs/heads/trunk', GITHUB_EVENT_PATH: event },
          fakeGit('refs/heads/local', 'main'),
        ),
      ).toEqual({ ref: 'refs/heads/local', defaultBranch: 'main' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('falls back to git when CI says nothing or its payload is unreadable', () => {
    expect(resolvePublishRef({}, fakeGit('refs/heads/main', 'main'))).toEqual({
      ref: 'refs/heads/main',
      defaultBranch: 'main',
    });
    expect(
      resolvePublishRef(
        { GITHUB_EVENT_PATH: '/nonexistent/event.json' },
        fakeGit('refs/heads/x', 'main'),
      ),
    ).toEqual({ ref: 'refs/heads/x', defaultBranch: 'main' });
  });
});

describe('parseRepoFullName (round 4 F-137)', () => {
  it.each([
    ['https://github.com/o/r.git', 'o/r'],
    ['https://github.com/o/r', 'o/r'],
    ['https://github.com/o/r/', 'o/r'],
    ['git@github.com:o/r.git', 'o/r'],
    ['ssh://git@github.com/o/r.git', 'o/r'],
    ['https://github.com/o/r.git\n', 'o/r'],
    ['not a url', null],
  ])('parseRepoFullName(%j) is %j', (url, want) => {
    expect(parseRepoFullName(url)).toBe(want);
  });
});
