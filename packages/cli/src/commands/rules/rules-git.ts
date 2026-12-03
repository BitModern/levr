import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/**
 * The git reads `levr rules check` and `levr rules write` need (internal
 * D9.3), behind an interface so the handlers' tests drive them without a
 * repository. Every read fails soft (null or an empty list): a caller that
 * must not proceed without the answer refuses on null.
 */
export interface RulesGit {
  /** Absolute path of the repository root, or null outside a repository. */
  root(): string | null;
  /**
   * Tracked `.md` files (repo-relative), optionally under one path. Null when
   * `git ls-files` itself failed, which is never read as "no files"
   * (internal): an empty list means the listing succeeded and found none.
   */
  listMarkdown(path?: string): string[] | null;
  /**
   * Tracked `.md` files (repo-relative), optionally under one path, whose
   * index or working-tree content differs from HEAD (staged, unstaged,
   * deleted or renamed). Null when `git status` failed. `--publish` refuses
   * on a non-empty or null answer: it hashes the working tree but records
   * HEAD, so the two must be the same text (round 3 F-202).
   */
  changedMarkdown(path?: string): string[] | null;
  /** The checked-out commit sha. */
  headCommit(): string | null;
  /** The checked-out ref, e.g. refs/heads/main; null when detached. */
  currentRef(): string | null;
  /** The remote's default branch name (origin/HEAD), e.g. main. */
  defaultBranch(): string | null;
  /**
   * The commit `refs/remotes/origin/<branch>` points at, or null when that
   * ref is missing or the name is not a plain branch name. A local
   * `--publish` refuses a HEAD the remote does not have (round 3 F-202).
   */
  remoteBranchCommit(branch: string): string | null;
  /**
   * Whether `ancestor` is an ancestor of `descendant`
   * (`git merge-base --is-ancestor`). Null when either commit is not in this
   * checkout (history rewritten, shallow clone): the caller never blocks on it.
   */
  isAncestor(ancestor: string, descendant: string): boolean | null;
  /** The last commit and author that touched lines start..end of a file. */
  lastChange(
    file: string,
    startLine: number,
    endLine: number,
  ): { commit: string; author: string } | null;
  /** owner/name of the origin remote. */
  repoFullName(): string | null;
}

/**
 * How long one git read may take (round 4 F-171): a slow or stuck git (a
 * held index lock, a long `log -L` walk) fails soft instead of hanging the
 * CLI until the CI job times out.
 */
const GIT_TIMEOUT_MS = 60_000;
/** `lastChange` is decorative (a note on a line): it gets a shorter one. */
const LAST_CHANGE_TIMEOUT_MS = 10_000;

function git(
  cwd: string,
  args: string[],
  timeoutMs = GIT_TIMEOUT_MS,
): string | null {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 64 * 1024 * 1024,
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
    });
  } catch {
    return null;
  }
}

/** A full or abbreviated hex commit name (SHA-1 or SHA-256). */
export function isCommitSha(value: string): boolean {
  return /^[0-9a-f]{7,64}$/i.test(value);
}

/** owner/name from an origin URL (https, ssh or scp-like). */
export function parseRepoFullName(url: string): string | null {
  const match = /[/:]([^/:]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url.trim());
  return match ? `${match[1] as string}/${match[2] as string}` : null;
}

export function createRulesGit(cwd: string): RulesGit {
  return {
    root() {
      return git(cwd, ['rev-parse', '--show-toplevel'])?.trim() || null;
    },
    listMarkdown(path) {
      const out = git(cwd, [
        'ls-files',
        '-z',
        '--full-name',
        '--',
        ...(path ? [path] : ['.']),
      ]);
      if (out === null) return null;
      return out
        .split('\u0000')
        .filter((f) => f.length > 0 && f.toLowerCase().endsWith('.md'));
    },
    changedMarkdown(path) {
      const out = git(cwd, [
        'status',
        '--porcelain=v1',
        '-z',
        '--untracked-files=no',
        '--',
        ...(path ? [path] : ['.']),
      ]);
      if (out === null) return null;
      // Porcelain paths are relative to the repository root.
      const entries = out.split('\u0000');
      const changed: string[] = [];
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i] as string;
        if (entry.length < 4) continue;
        const xy = entry.slice(0, 2);
        const paths = [entry.slice(3)];
        // A rename or copy is followed by its original path.
        if (/[RC]/.test(xy)) paths.push(entries[++i] ?? '');
        for (const f of paths) {
          if (f.toLowerCase().endsWith('.md')) changed.push(f);
        }
      }
      return changed;
    },
    headCommit() {
      return git(cwd, ['rev-parse', 'HEAD'])?.trim() || null;
    },
    currentRef() {
      return git(cwd, ['symbolic-ref', '-q', 'HEAD'])?.trim() || null;
    },
    defaultBranch() {
      const ref = git(cwd, [
        'symbolic-ref',
        '-q',
        'refs/remotes/origin/HEAD',
      ])?.trim();
      return ref ? ref.replace(/^refs\/remotes\/origin\//, '') : null;
    },
    remoteBranchCommit(branch) {
      // Only a plain branch name reaches git, never an option or a
      // revision expression.
      if (!/^[A-Za-z0-9._/-]+$/.test(branch) || branch.startsWith('-')) {
        return null;
      }
      return (
        git(cwd, [
          'rev-parse',
          '--verify',
          '--quiet',
          `refs/remotes/origin/${branch}^{commit}`,
        ])?.trim() || null
      );
    },
    isAncestor(ancestor, descendant) {
      // Both shas come from outside (a stored placement's commit is a
      // server value): only a hex object name reaches git, never an option
      // or a revision expression (round 3 F-205).
      if (!isCommitSha(ancestor) || !isCommitSha(descendant)) return null;
      for (const sha of [ancestor, descendant]) {
        if (git(cwd, ['cat-file', '-e', `${sha}^{commit}`]) === null) {
          return null;
        }
      }
      try {
        execFileSync(
          'git',
          ['merge-base', '--is-ancestor', '--', ancestor, descendant],
          {
            cwd,
            stdio: 'ignore',
            // A timeout has no exit status 1: it reads as unknown (null).
            timeout: GIT_TIMEOUT_MS,
            killSignal: 'SIGKILL',
          },
        );
        return true;
      } catch (error) {
        // Exit 1 means "not an ancestor"; anything else is unknown.
        const status = (error as { status?: number }).status;
        return status === 1 ? false : null;
      }
    },
    lastChange(file, startLine, endLine) {
      const out = git(
        cwd,
        [
          'log',
          '-1',
          '--format=%H%x09%an <%ae>',
          '-s',
          `-L${startLine},${endLine}:${file}`,
        ],
        LAST_CHANGE_TIMEOUT_MS,
      );
      const line = out?.split('\n').find((l) => l.includes('\t'));
      if (!line) return null;
      const [commit, author] = line.split('\t');
      return commit && author ? { commit, author } : null;
    },
    repoFullName() {
      const url = git(cwd, ['remote', 'get-url', 'origin']);
      return url ? parseRepoFullName(url) : null;
    },
  };
}

/**
 * A RulesGit whose commands all run at the repository root (internal), so
 * pathspecs and the paths it returns are root-relative wherever the command
 * was started. Outside a repository it runs in `cwd`, and its reads fail.
 */
export function createRulesGitAtRoot(cwd: string): RulesGit {
  const root = createRulesGit(cwd).root();
  return createRulesGit(root ?? cwd);
}

/** Where `--publish` is allowed: the checked-out ref and the default branch. */
export interface PublishRef {
  ref: string | null;
  defaultBranch: string | null;
}

/**
 * The checked-out ref and the repository's default branch (D9.3). In CI,
 * `GITHUB_REF` and the event payload's `repository.default_branch`; locally,
 * `git symbolic-ref HEAD` and `refs/remotes/origin/HEAD`.
 */
export function resolvePublishRef(
  env: NodeJS.ProcessEnv,
  rulesGit: RulesGit,
): PublishRef {
  // GITHUB_REF and the event payload are trusted only inside GitHub Actions:
  // a leftover export in a developer's shell never names the ref (round 3
  // F-202).
  const inActions = env['GITHUB_ACTIONS'] === 'true';
  let defaultBranch: string | null = null;
  if (inActions && env['GITHUB_EVENT_PATH']) {
    try {
      const event = JSON.parse(
        readFileSync(env['GITHUB_EVENT_PATH'], 'utf-8'),
      ) as {
        repository?: { default_branch?: unknown };
      };
      const branch = event.repository?.default_branch;
      if (typeof branch === 'string' && branch) defaultBranch = branch;
    } catch {
      defaultBranch = null;
    }
  }
  return {
    ref: (inActions && env['GITHUB_REF']) || rulesGit.currentRef(),
    defaultBranch: defaultBranch ?? rulesGit.defaultBranch(),
  };
}

export const PUBLISH_DEFAULT_BRANCH_ONLY = 'PUBLISH_DEFAULT_BRANCH_ONLY';

/**
 * Whether `--publish` may run here (D9.3). Fails closed: an unknown ref or
 * default branch refuses. When it may, `ref` is the checked ref itself, so a
 * caller publishes exactly the value this guard checked, typed as a string
 * (round 3 F-106, F-172).
 */
export function publishTarget(
  where: PublishRef,
): { ok: true; ref: string } | { ok: false; refusal: string } {
  if (
    where.ref &&
    where.defaultBranch &&
    where.ref === `refs/heads/${where.defaultBranch}`
  ) {
    return { ok: true, ref: where.ref };
  }
  return { ok: false, refusal: refusalMessage(where) };
}

function refusalMessage(where: PublishRef): string {
  return (
    `${PUBLISH_DEFAULT_BRANCH_ONLY}: --publish writes to Levr only from the default branch ` +
    `(checked out: ${where.ref ?? 'unknown'}, default: ${where.defaultBranch ? `refs/heads/${where.defaultBranch}` : 'unknown'}). ` +
    'Run without --publish to compare and report.'
  );
}
