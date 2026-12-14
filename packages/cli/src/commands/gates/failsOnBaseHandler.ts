import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { stripAnsi } from '@levr/shared';

import type { LocalContext } from '../../context.js';
import {
  AUTO_BASE,
  computeChangeScope,
  GitError,
  matchesAny,
  NoMergeBaseError,
  runGit,
  type ChangeScope,
  type ChangeScopeOptions,
  type GitRunner,
} from './change-scope.js';

/**
 * `levr gates fails-on-base` (internal, plan internal D9-S3): does the named
 * test show the change? It passes only when the test FAILS at the merge base
 * on an assertion and PASSES at HEAD. The `fails_on_base` gate runs it.
 *
 * The merge base comes from `computeChangeScope`, like the other
 * change-scoped commands, and is checked out into a temporary detached
 * worktree (checkout hooks off). It is a full checkout (measured 2.5 s and
 * 607 MB on the Levr monorepo, against minutes for the test runs): a sparse
 * one would switch on `extensions.worktreeConfig` in the user's repository
 * and break tests that read files outside their workspace. The checkout's `node_modules` (root, the
 * test's workspace and every workspace it depends on) is symlinked into it, the test file is copied in from the
 * checkout, and every snapshot, fixture, mock, test helper or setup file
 * the change updated is copied too,
 * or deleted when the change deleted it (production code never is), so a
 * test is judged against its NEW expectation at base. The workspace's own
 * `vitest` binary runs with its unit config on both sides, never its
 * `test:unit` script (whose build pre-step would rebuild HEAD's packages into
 * the base worktree). The workspace's `workspace:` dependencies are built
 * once at HEAD first, because a fresh checkout may lack their `dist`.
 *
 * Linked workspace packages resolve to HEAD's code on both sides; a config
 * that aliases one to its source reads the base tree's copy instead. Either
 * way a change to a workspace the test reaches through `workspace:`
 * dependencies cannot be isolated at base: that exits 2 instead of a verdict,
 * which also keeps the base tree's copy identical to HEAD's. Markdown (`*.md`,
 * `*.mdx`) never counts: it cannot reach the test (internal review F-003).
 * A change to the vitest config the test runs with (or to a vitest or vite
 * config above its workspace) exits 2 too: base would run the test under the
 * old config, so a fixed setup, alias or define could fail it at base alone
 * (round 4 F-003).
 *
 * Only the named file runs: vitest's file filter, given the absolute path,
 * also keeps a file whose path starts with it (`orders.spec.tsx`) or whose
 * workspace-relative path contains the test's (`nested/src/orders.spec.ts`;
 * Vitest 4.1 `filterFiles`), so each side first asks
 * `vitest list --filesOnly --json=<file>` which files the filter picks and
 * excludes every other one with `--exclude`. The list is read from that JSON
 * file, never from the console, which prefixes a named project's files with
 * `[name] ` (backender's `unit` / `unit-isolated` projects). A report that
 * still holds another file exits 2 (internal review F-002, round 4 F-001).
 *
 * The verdict on each side comes from the named file's entry in vitest's
 * JSON report (at least one test passed and none failed, no suite error)
 * and the exit code, never from parsing the console output, which a test's
 * own logging could fake. Both runs use CI mode, so a missing snapshot fails
 * rather than being written into the checkout.
 *
 * Exit 0: the base run collected at least one test, at least one failure is
 * an assertion failure, HEAD passes, and that same test (by full name)
 * passed at HEAD, not skipped or todo there. Exit 1: the test passes at base
 * ("does not discriminate"), fails at base only with thrown non-assertion
 * errors, fails at HEAD, or no test that failed at base on an assertion
 * passed at HEAD. Exit 2: no merge base, the test missing or
 * outside the repository, an unsupported runner or platform, a failed or
 * timed-out dependency build, a collection or import error or no tests at
 * either side, a runner crash, the run's 13-minute budget running out, an
 * interrupt (SIGINT/SIGTERM), or a change spanning workspaces.
 * Never a pass on an environment error. The worktree is removed on every path
 * this process survives; one left by a killed run is swept by the next run.
 *
 * Platform: POSIX only. On Windows it exits 2 "unsupported platform": the
 * base worktree links `node_modules` with a directory symlink and runs the
 * `.bin/vitest` shim directly, neither of which works there.
 */

interface ProcessResult {
  code: number;
  stdout: string;
  stderr: string;
  missing: boolean;
  timedOut?: boolean;
  interrupted?: boolean;
}

interface ProcessOptions {
  timeoutMs: number;
  /** Added to the inherited environment. */
  env?: Readonly<Record<string, string>>;
  /** Aborted on SIGINT / SIGTERM: the child's process group is killed. */
  signal: AbortSignal;
}

type ProcessRunner = (
  argv: readonly string[],
  cwd: string,
  options: ProcessOptions,
) => ProcessResult | Promise<ProcessResult>;

/**
 * git's per-process variables (`git rev-parse --local-env-vars`, plus
 * GIT_NAMESPACE). Run from a git hook, the command inherits GIT_DIR and
 * GIT_INDEX_FILE; a test that builds a `git init` sandbox would then work on
 * the user's repository instead (RULE-76, scripts/CLAUDE.md, internal).
 */
const GIT_LOCAL_ENV_VARS = new Set([
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_CONFIG',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
  'GIT_OBJECT_DIRECTORY',
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_IMPLICIT_WORK_TREE',
  'GIT_GRAFT_FILE',
  'GIT_INDEX_FILE',
  'GIT_NO_REPLACE_OBJECTS',
  'GIT_REPLACE_REF_BASE',
  'GIT_PREFIX',
  'GIT_SHALLOW_FILE',
  'GIT_COMMON_DIR',
  'GIT_NAMESPACE',
]);

/**
 * The environment of a vitest or turbo child: the inherited one without
 * git's per-process variables (and the GIT_CONFIG_KEY_n / _VALUE_n pairs
 * GIT_CONFIG_COUNT points at), plus `extra`.
 */
export function childEnv(
  inherited: NodeJS.ProcessEnv,
  extra: Readonly<Record<string, string>> = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(inherited)) {
    if (GIT_LOCAL_ENV_VARS.has(key)) continue;
    if (/^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(key)) continue;
    env[key] = value;
  }
  return { ...env, ...extra };
}

/**
 * How long the dependency build and both vitest runs may take together. The
 * gate runner kills a command at 15 minutes (`GATE_COMMAND_TIMEOUT_MS`), so
 * this ends first, with an exit 2 and the worktree removed, instead of a
 * SIGKILL from outside that leaves the worktree for the next run to sweep.
 */
export const RUN_BUDGET_MS = 13 * 60 * 1000;

/**
 * How long to wait, once the child has exited, for its output pipes to
 * close. A process outside its group (a detached server a test started)
 * can hold them open forever; past this the result settles without them.
 */
const PIPE_GRACE_MS = 2000;

/**
 * Spawns without a shell, as the leader of its own process group, so a
 * timeout or an interrupt kills vitest's or turbo's whole tree rather than
 * leaving workers running in a worktree that is about to be removed. It
 * settles on 'close', or on 'exit' when the pipes stay open: at once after a
 * kill, else after `PIPE_GRACE_MS` (internal review round 4 F-025).
 */
const runProcess: ProcessRunner = (argv, cwd, { timeoutMs, env, signal }) =>
  new Promise((resolve) => {
    const [cmd, ...args] = argv;
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let interrupted = false;
    let settled = false;
    let killed = false;
    let exitCode: number | null = null;
    let grace: NodeJS.Timeout | undefined;
    const child = spawn(cmd ?? '', args, {
      cwd,
      env: childEnv(process.env, env),
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const killGroup = () => {
      killed = true;
      if (exitCode !== null) settleWithoutPipes();
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // The group already exited.
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, timeoutMs);
    const onAbort = () => {
      interrupted = true;
      killGroup();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      stdout += d;
    });
    child.stderr.setEncoding('utf8').on('data', (d: string) => {
      stderr += d;
    });
    const finish = (result: ProcessResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      signal.removeEventListener('abort', onAbort);
      resolve({ ...result, timedOut, interrupted });
    };
    // The child is gone but a pipe is still held open elsewhere: stop
    // reading, so the result never waits on a process outside the group.
    function settleWithoutPipes(): void {
      child.stdout.destroy();
      child.stderr.destroy();
      finish({ code: exitCode ?? 1, stdout, stderr, missing: false });
    }
    child.on('exit', (code) => {
      exitCode = code ?? 1;
      if (killed) settleWithoutPipes();
      else grace = setTimeout(settleWithoutPipes, PIPE_GRACE_MS);
    });
    child.on('error', (error: NodeJS.ErrnoException) => {
      finish({
        code: 1,
        stdout,
        stderr: stderr || error.message,
        missing: error.code === 'ENOENT',
      });
    });
    child.on('close', (code) => {
      finish({ code: code ?? 1, stdout, stderr, missing: false });
    });
  });

export interface FailsOnBaseFlags {
  test: string;
  workspace: string;
  base: string;
}

export interface FailsOnBaseOutcome {
  exitCode: 0 | 1 | 2;
  stdout: string;
  stderr: string;
}

export interface FailsOnBaseDeps {
  /** Only the CI target branch; root, base and git stay the handler's. */
  scopeOptions?: Pick<ChangeScopeOptions, 'ciTargetBranch'>;
  git?: GitRunner;
  /** Builds the workspace's `workspace:` dependencies (turbo). */
  build?: ProcessRunner;
  /** Runs vitest. */
  test?: ProcessRunner;
  /** Runs node to ask Vite which files the vitest config loads. */
  configLoader?: ProcessRunner;
  /** `process.platform`, injectable for the Windows refusal. */
  platform?: NodeJS.Platform;
  /** The whole run's time budget; injectable for tests. */
  budgetMs?: number;
  /** A cleanup problem that does not change the verdict; stderr by default. */
  warn?: (message: string) => void;
}

export type { ProcessOptions, ProcessResult, ProcessRunner };

/** Unit configs, first match wins (backender uses the first). */
const UNIT_CONFIGS = ['vitest.config.unit.ts', 'vitest.config.ts'];

/**
 * Test-side files the change may update; copied to base with the test. Mocks,
 * test helpers and setup files count too: left at base, an old one could fail
 * the new test on an assertion the production code never caused (F-012).
 * So do in-memory fakes under a `testing/` directory and, per workspace,
 * everything under its top-level `test/` or `tests/` (`testSideGlobs`), where
 * factories, builders and `setupFiles` live (backender's `test/utils`). A
 * nested `src/**\/test/` is not one: it can be a production module
 * (backender's `src/tq/test`). Copying too much only makes base more like
 * HEAD, never a false pass (round 4 F-037): a production module that sits
 * under one of these paths (`src/testing/runtime.ts`) is copied as test-side,
 * so base carries HEAD's version of it, which can only turn a real
 * reproduction into exit 1, never a broken one into exit 0.
 */
const TEST_SIDE_GLOBS = [
  '**/__snapshots__/**',
  '*.snap',
  '**/fixtures/**',
  '**/__fixtures__/**',
  '**/__mocks__/**',
  '*test-helpers.*',
  '*test-utils.*',
  'vitest.setup.*',
  'vitest-setup-*',
  '**/testing/**',
];

/** TEST_SIDE_GLOBS plus the workspace's own top-level test directories. */
function testSideGlobs(workspaceRel: string): string[] {
  const prefix = workspaceRel ? `${workspaceRel}/` : '';
  return [...TEST_SIDE_GLOBS, `${prefix}test/**`, `${prefix}tests/**`];
}

/** Vitest and vite configs; one above the workspace may be the one it extends. */
const TEST_CONFIG_GLOBS = [
  'vitest.config*',
  'vitest.workspace*',
  'vitest.projects*',
  'vite.config*',
];

/** Files that cannot reach a test's runtime: never a cross-workspace change. */
const INERT_GLOBS = ['*.md', '*.mdx'];

/** The temp-dir prefix of a base worktree; a stale one is swept by name. */
const TMP_PREFIX = 'levr-fails-on-base-';

/**
 * A base failure counts only when the FIRST line of a failure message is an
 * assertion. The forms are Vitest's own (measured on Vitest 4.1): chai
 * `expect`, spy matchers, `toThrow` and `node:assert` (`AssertionError`); a
 * snapshot mismatch, with or without a snapshot name (`Snapshot mismatched`
 * is the property-matcher form); `expect.assertions` / `hasAssertions`; a
 * failed `.rejects` / `.resolves`; and an `expect.extend` matcher such as
 * jest-dom's, whose message starts with its `expect(…)` hint. All but the
 * first are plain `Error`s.
 */
const ASSERTION_FIRST_LINE: readonly RegExp[] = [
  /^AssertionError\b/,
  /^Error: Snapshot .* mismatched/,
  /^Error: Snapshot mismatched/,
  /^Error: expected (number of assertions|any number of assertion)/,
  /^Error: promise (resolved|rejected) .* instead of (rejecting|resolving)/,
  /^Error: expect\(/,
];

/**
 * A matcher that wraps an error the code under test threw keeps it in its
 * own assertion-shaped first line: `not.toThrow()` as `… but 'Error: …' was
 * thrown`, `.resolves` as `promise rejected "Error: …" instead of resolving`
 * (measured on Vitest 4.1). The wrapped error is judged by the same rule as
 * an unwrapped one: it counts only when it is itself an assertion, so a
 * wrapped `TypeError` (F-006) or `Error: connect ECONNREFUSED …` is a thrown
 * error, exit 1, exactly as it is unwrapped (round 4 F-024). `toThrow(Class)`
 * and `toThrow('message')` do not name the thrown error and cannot be told
 * apart from a real assertion here.
 */
const WRAPPED_ERROR: readonly RegExp[] = [
  /\bto not throw an error but '(.*)' was thrown\b/,
  /^Error: promise rejected "(.*)" instead of resolving/,
];

function firstLine(message: string): string {
  return stripAnsi(message).trimStart().split('\n')[0] ?? '';
}

export function isAssertionFailure(message: string): boolean {
  const first = firstLine(message);
  if (!ASSERTION_FIRST_LINE.some((re) => re.test(first))) return false;
  for (const re of WRAPPED_ERROR) {
    const inner = re.exec(first)?.[1];
    if (inner !== undefined) return isAssertionFailure(inner);
  }
  return true;
}

class EnvError extends Error {}

function fail2(message: string): FailsOnBaseOutcome {
  return {
    exitCode: 2,
    stdout: '',
    stderr: `gates fails-on-base: ${message}\n`,
  };
}

interface PackageJson {
  name?: unknown;
  workspaces?: unknown;
  [field: string]: unknown;
}

/** A missing directory or file: absent, not broken (RULE-70). */
function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/**
 * A package.json, or null when there is none. One that cannot be read or
 * parsed throws: treating it as absent would drop a workspace and with it
 * the cross-workspace check and the build (RULE-70, internal review F-022).
 */
function readJson(file: string): PackageJson | null {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (isMissing(error)) return null;
    throw new EnvError(
      `unsupported runner: cannot read ${file} (${(error as NodeJS.ErrnoException).code ?? String(error)})`,
    );
  }
  try {
    return JSON.parse(text) as PackageJson;
  } catch {
    throw new EnvError(`unsupported runner: ${file} is not valid JSON`);
  }
}

function rel(root: string, abs: string): string {
  return path.relative(root, abs).split(path.sep).join('/');
}

/** True when `abs` is `root` or inside it (a separator, not a prefix match). */
function within(root: string, abs: string): boolean {
  return abs === root || abs.startsWith(`${root}${path.sep}`);
}

/** `--workspace auto`: the nearest ancestor of the test with a named package.json. */
function findWorkspace(root: string, testAbs: string): string {
  let dir = path.dirname(testAbs);
  while (within(root, dir)) {
    const pkg = readJson(path.join(dir, 'package.json'));
    if (pkg && typeof pkg.name === 'string' && pkg.name.length > 0) return dir;
    if (dir === root) break;
    dir = path.dirname(dir);
  }
  throw new EnvError(
    `unsupported runner: no package.json with a name above ${rel(root, testAbs)}`,
  );
}

/**
 * Every workspace in the root package.json `workspaces`: name → directory.
 * Supports exact paths and one trailing `/*`; any other pattern is refused,
 * because a workspace it would have listed could then hide a dependency.
 */
export function listWorkspaces(root: string): Map<string, string> {
  const rootPkg = readJson(path.join(root, 'package.json'));
  const field = rootPkg?.workspaces;
  const patterns: unknown[] = Array.isArray(field)
    ? field
    : Array.isArray((field as { packages?: unknown } | undefined)?.packages)
      ? (field as { packages: unknown[] }).packages
      : [];
  const dirs: string[] = [];
  for (const pattern of patterns) {
    if (typeof pattern !== 'string') {
      throw new EnvError(
        `unsupported runner: the workspaces pattern ${JSON.stringify(pattern)} is not a string`,
      );
    }
    const base = pattern.slice(0, -2);
    if (pattern.endsWith('/*') && !base.includes('*')) {
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(path.join(root, base), {
          withFileTypes: true,
        });
      } catch (error) {
        if (isMissing(error)) continue;
        throw new EnvError(
          `unsupported runner: cannot list the workspaces in ${base} (${(error as NodeJS.ErrnoException).code ?? String(error)})`,
        );
      }
      for (const e of entries) {
        if (e.isDirectory()) dirs.push(path.join(root, base, e.name));
      }
    } else if (!pattern.includes('*')) {
      dirs.push(path.join(root, pattern));
    } else {
      throw new EnvError(
        `unsupported runner: the workspaces pattern "${pattern}" is not an exact path or one trailing /*`,
      );
    }
  }
  const byName = new Map<string, string>();
  for (const dir of dirs) {
    const pkg = readJson(path.join(dir, 'package.json'));
    if (pkg && typeof pkg.name === 'string') byName.set(pkg.name, dir);
  }
  return byName;
}

const DEP_FIELDS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
];

/**
 * The workspace directories `from` reaches through its dependencies,
 * directly or transitively (never `from` itself): every dependency named
 * like a listed workspace, whatever its range (npm and Yarn classic link a
 * sibling by a plain semver range, not `workspace:`). A `workspace:`
 * dependency no listed workspace provides is refused: silently skipping it
 * would switch off the cross-workspace check and the build.
 */
export function reachableWorkspaces(
  from: string,
  workspaces: Map<string, string>,
): Set<string> {
  const seen = new Set<string>();
  const queue = [from];
  while (queue.length > 0) {
    const dir = queue.shift() as string;
    const pkg = readJson(path.join(dir, 'package.json'));
    if (!pkg) {
      // Listed (or the test's own) workspace whose package.json is gone:
      // its dependencies are unknown, so nothing can be skipped.
      throw new EnvError(
        `unsupported runner: no package.json in the workspace ${dir}`,
      );
    }
    for (const field of DEP_FIELDS) {
      const deps = pkg[field] as Record<string, unknown> | undefined;
      if (!deps || typeof deps !== 'object') continue;
      for (const [name, spec] of Object.entries(deps)) {
        if (typeof spec !== 'string') continue;
        const target = workspaces.get(name);
        if (!target) {
          if (!spec.startsWith('workspace:')) continue;
          throw new EnvError(
            `unsupported runner: the workspace: dependency ${name} is not a workspace listed in the root package.json`,
          );
        }
        if (target === from || seen.has(target)) continue;
        seen.add(target);
        queue.push(target);
      }
    }
  }
  return seen;
}

/** A changed file the base run cannot isolate, or null. */
export function crossWorkspaceChange(
  scope: Pick<ChangeScope, 'root' | 'files'>,
  reachable: ReadonlySet<string>,
): string | null {
  // A rename counts at both ends: moving a file OUT of a dependency changes
  // that dependency as much as editing it does.
  for (const file of scope.files) {
    for (const p of [file.path, file.oldPath]) {
      if (p === undefined || matchesAny(p, INERT_GLOBS)) continue;
      for (const dir of reachable) {
        if (p.startsWith(`${rel(scope.root, dir)}/`)) return p;
      }
    }
  }
  return null;
}

/** One entry of `vitest list --filesOnly --json`: `file` is the absolute module id. */
interface VitestListEntry {
  file?: unknown;
  projectName?: unknown;
}

/**
 * A changed test configuration, or null: the workspace's own `config` (the
 * one both sides run with), or any vitest or vite config in the workspace
 * directory itself (a `vite.config.ts` the selected config imports or
 * merges) or in a directory above it, or any file the config is built from
 * (`configDependencies`). Base would run under the old one, so
 * the environments of the two sides would differ (internal review round 4
 * F-003, gate G12).
 */
export function testConfigChange(
  scope: Pick<ChangeScope, 'root' | 'files'>,
  workspaceDir: string,
  config: string,
  imported: ReadonlySet<string> = new Set(),
): string | null {
  const workspaceRel = rel(scope.root, workspaceDir);
  const own = workspaceRel ? `${workspaceRel}/${config}` : config;
  for (const file of scope.files) {
    for (const p of [file.path, file.oldPath]) {
      if (p === undefined) continue;
      if (p === own || imported.has(p)) return p;
      if (!matchesAny(p, TEST_CONFIG_GLOBS)) continue;
      const dir = path.posix.dirname(p);
      const workspaceDirRel = workspaceRel === '' ? '.' : workspaceRel;
      if (
        dir === workspaceDirRel ||
        dir === '.' ||
        workspaceRel.startsWith(`${dir}/`)
      ) {
        return p;
      }
    }
  }
  return null;
}

/**
 * Asks the workspace's own Vite which files the vitest config is bundled
 * from: `loadConfigFromFile(...).dependencies`, the config and every local
 * module it imports, however they are written. Run in a child process with
 * the workspace as cwd (vite reports the paths relative to it); vitest
 * executes the same config anyway. Vite comes from the workspace, else from
 * where vitest resolves it.
 */
const CONFIG_DEPENDENCIES_SCRIPT = `
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
const config = process.argv[1];
const here = createRequire(path.join(process.cwd(), 'package.json'));
let vitePath;
try {
  vitePath = here.resolve('vite');
} catch {
  vitePath = createRequire(here.resolve('vitest/package.json')).resolve('vite');
}
const vite = await import(pathToFileURL(vitePath).href);
const loaded = await vite.loadConfigFromFile(
  { command: 'serve', mode: 'test' },
  config,
  process.cwd(),
  'silent',
);
if (!loaded) throw new Error('vite loaded no config from ' + config);
process.stdout.write(
  JSON.stringify(loaded.dependencies.map((d) => path.resolve(process.cwd(), d))),
);
`;

/**
 * The repository-relative paths of the files the vitest config is built
 * from at HEAD, as Vite itself reports them (internal gate G12). A change to
 * one changes the configuration the test runs under, so `testConfigChange`
 * refuses it. Anything that stops Vite answering is an EnvError (exit 2):
 * without the list, no verdict.
 */
export async function configDependencies(
  runner: ProcessRunner,
  root: string,
  workspaceDir: string,
  config: string,
  options: ProcessOptions,
): Promise<Set<string>> {
  const configRel = rel(root, path.join(workspaceDir, config));
  const r = await runner(
    [
      process.execPath,
      '--input-type=module',
      '-e',
      CONFIG_DEPENDENCIES_SCRIPT,
      path.join(workspaceDir, config),
    ],
    workspaceDir,
    options,
  );
  if (r.interrupted) {
    throw new EnvError('interrupted while loading the vitest config');
  }
  if (r.missing || r.timedOut || r.code !== 0) {
    throw new EnvError(
      `could not list the files the vitest config ${configRel} loads ` +
        `(${r.timedOut ? 'timed out' : `exit ${r.code}`}); no verdict` +
        tail(r.stderr),
    );
  }
  let listed: unknown;
  try {
    listed = JSON.parse(r.stdout);
  } catch {
    listed = null;
  }
  if (!Array.isArray(listed) || !listed.every((d) => typeof d === 'string')) {
    throw new EnvError(
      `vite listed no dependencies for the vitest config ${configRel}; no verdict`,
    );
  }
  return new Set(
    listed.filter((d) => within(root, d)).map((d) => rel(root, d)),
  );
}

/** The fields of vitest's JSON report the verdict reads. */
interface VitestJsonReport {
  testResults?: Array<{
    name?: string;
    message?: string;
    assertionResults?: Array<{
      fullName?: string;
      status?: string;
      failureMessages?: string[];
    }>;
  }>;
}

interface SideResult {
  /** From the named file's JSON entry and the exit code; never stdout. */
  pass: boolean;
  reason: string;
  /** Tests of the named file that ran (passed or failed; not skipped). */
  collected: number;
  /** A suite-level error: a collection or import failure. */
  suiteError: string | null;
  /** Each failed test's first failure message, first line. */
  failures: Array<{ name: string; firstLine: string; assertion: boolean }>;
  /** The full names of the tests that passed. */
  passedNames: Set<string>;
}

/** A path as a literal glob: vitest's `--exclude` takes globs. */
function globLiteral(p: string): string {
  return p.replace(/[\\*?[\]{}()!+@|]/g, '\\$&');
}

function processFailure(
  r: ProcessResult,
  side: 'base' | 'HEAD',
  vitest: string,
): EnvError | null {
  if (r.interrupted) return new EnvError(`interrupted at ${side}`);
  if (r.missing) {
    return new EnvError(`unsupported runner: ${vitest} could not be started`);
  }
  if (r.timedOut) {
    return new EnvError(
      `the runner timed out at ${side}: the run's time budget ran out`,
    );
  }
  return null;
}

async function runSide(
  side: 'base' | 'HEAD',
  runner: ProcessRunner,
  vitest: string,
  workspaceDir: string,
  config: string,
  testAbs: string,
  listOut: string,
  jsonOut: string,
  remaining: () => number,
  signal: AbortSignal,
): Promise<SideResult> {
  // CI mode: a missing snapshot fails instead of being written into the
  // checkout and passing on itself.
  const env = { CI: 'true' };
  // The files vitest's file filter picks for the test; every one but
  // the named file is excluded from the run.
  const listed = await runner(
    [
      vitest,
      'list',
      '--config',
      config,
      '--filesOnly',
      `--json=${listOut}`,
      testAbs,
    ],
    workspaceDir,
    { timeoutMs: remaining(), env, signal },
  );
  const listFailure = processFailure(listed, side, vitest);
  if (listFailure) throw listFailure;
  if (listed.code !== 0) {
    throw new EnvError(
      `vitest list failed at ${side} (exit ${listed.code})` +
        tail(listed.stdout + listed.stderr),
    );
  }
  // The JSON list, never stdout: the console form is `[<project>] <path>`
  // for a named project (F-001), and a file in two projects is listed twice.
  let entries: unknown = null;
  try {
    entries = JSON.parse(fs.readFileSync(listOut, 'utf8')) as unknown;
  } catch {
    entries = null;
  }
  if (!Array.isArray(entries)) {
    throw new EnvError(
      `vitest list wrote no file list at ${side}` +
        tail(listed.stdout + listed.stderr),
    );
  }
  const matched = [
    ...new Set(
      (entries as VitestListEntry[]).flatMap((e) =>
        typeof e?.file === 'string' && e.file.length > 0
          ? [path.resolve(workspaceDir, e.file)]
          : [],
      ),
    ),
  ];
  if (!matched.includes(testAbs)) {
    throw new EnvError(
      `vitest does not collect ${testAbs} with ${config} at ${side}`,
    );
  }
  const excludes = matched
    .filter((f) => f !== testAbs)
    .flatMap((f) => ['--exclude', globLiteral(f)]);

  const r = await runner(
    [
      vitest,
      'run',
      '--config',
      config,
      '--reporter=default',
      '--reporter=json',
      `--outputFile.json=${jsonOut}`,
      ...excludes,
      testAbs,
    ],
    workspaceDir,
    { timeoutMs: remaining(), env, signal },
  );
  const runFailure = processFailure(r, side, vitest);
  if (runFailure) throw runFailure;
  let report: VitestJsonReport | null = null;
  try {
    report = JSON.parse(fs.readFileSync(jsonOut, 'utf8')) as VitestJsonReport;
  } catch {
    report = null;
  }
  if (!report) {
    throw new EnvError(
      `the runner crashed before collecting at ${side} (exit ${r.code}, no JSON report)` +
        tail(r.stdout + r.stderr),
    );
  }
  const suites = report.testResults ?? [];
  const named = suites.filter(
    (s) => path.resolve(workspaceDir, s.name ?? '') === testAbs,
  );
  if (named.length === 0) {
    throw new EnvError(
      `vitest did not run ${testAbs} at ${side}` + tail(r.stdout + r.stderr),
    );
  }
  const others = suites.length - named.length;
  if (others > 0) {
    throw new EnvError(
      `vitest ran ${others} file(s) besides ${testAbs} at ${side}; no verdict`,
    );
  }
  const suiteError =
    named.map((s) => (s.message ?? '').trim()).find((m) => m.length > 0) ??
    null;
  const results = named.flatMap((s) => s.assertionResults ?? []);
  const passedNames = new Set(
    results
      .filter((a) => a.status === 'passed')
      .map((a) => a.fullName ?? '(unnamed test)'),
  );
  const passed = results.filter((a) => a.status === 'passed').length;
  const failures = results
    .filter((a) => a.status === 'failed')
    .map((a) => {
      const message = a.failureMessages?.[0] ?? '';
      return {
        name: a.fullName ?? '(unnamed test)',
        firstLine: firstLine(message),
        assertion: isAssertionFailure(message),
      };
    });
  const namedPass = !suiteError && passed > 0 && failures.length === 0;
  return {
    pass: namedPass && r.code === 0,
    reason: !namedPass
      ? `${failures.length} test(s) failed`
      : `vitest exited ${r.code} with every test of the file passing`,
    collected: passed + failures.length,
    suiteError,
    failures,
    passedNames,
  };
}

function tail(output: string): string {
  const lines = output.trim().split('\n').slice(-15).join('\n');
  return lines ? `:\n${lines}` : '';
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function lexists(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Refuses a test-side path whose existing parent resolves outside the base
 * tree: a directory symlink committed at the merge base (`__fixtures__` ->
 * an absolute path) would otherwise have the copy overwrite, or the removal
 * delete, files outside the temporary worktree (internal review F-049).
 */
function assertInsideTree(tree: string, file: string): string {
  const target = path.join(tree, file);
  let dir = path.dirname(target);
  while (!lexists(dir) && within(tree, dir) && dir !== tree) {
    dir = path.dirname(dir);
  }
  let real: string | null;
  try {
    real = fs.realpathSync(dir);
  } catch {
    real = null;
  }
  if (!real || !within(tree, real)) {
    throw new EnvError(`test-side path escapes the base worktree: ${file}`);
  }
  return target;
}

function realpathOrSelf(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

/**
 * Remove one base worktree this command made, and only its registration.
 * Never a repository-wide `git worktree prune`: that also silently drops the
 * entry of any other worktree whose directory is unreachable right now (an
 * unmounted drive or /mnt path) (internal review F-034). When `git worktree
 * remove` fails, the tree is deleted by hand, with the admin entry whose
 * `gitdir` names it, and the failure is reported.
 */
function removeWorktree(
  git: GitRunner,
  root: string,
  tree: string,
  warn: (message: string) => void,
): void {
  const removed = git(['worktree', 'remove', '--force', tree], root);
  if (removed.code === 0) return;
  let adminDir: string | null = null;
  try {
    const dotGit = fs.readFileSync(path.join(tree, '.git'), 'utf8');
    adminDir = /^gitdir: (.+)$/m.exec(dotGit)?.[1]?.trim() ?? null;
  } catch {
    adminDir = null;
  }
  const treeExisted = fs.existsSync(tree);
  fs.rmSync(tree, { recursive: true, force: true });
  adminDir ??= adminEntryFor(git, root, tree);
  // A failed add that left nothing behind: nothing to remove, nothing to say.
  if (!treeExisted && adminDir === null) return;
  if (adminDir && path.basename(path.dirname(adminDir)) === 'worktrees') {
    let back: string | null;
    try {
      back = fs.readFileSync(path.join(adminDir, 'gitdir'), 'utf8');
    } catch {
      back = null; // No admin entry to remove.
    }
    // A failure to remove it throws, so the caller's cleanupStep reports it
    // instead of the "removed it by hand" below.
    if (
      back !== null &&
      path.resolve(back.trim()) === path.resolve(tree, '.git')
    ) {
      fs.rmSync(adminDir, { recursive: true, force: true });
    }
  }
  warn(
    `gates fails-on-base: warning: git worktree remove ${tree} failed (exit ${removed.code}): ${removed.stderr.trim()}; removed it by hand\n`,
  );
}

/**
 * The admin entry (`<common-dir>/worktrees/<id>`) whose `gitdir` names
 * `tree`, or null. Found by its back-pointer, so a registration whose tree
 * directory never got a `.git` file (an add that failed half-way) is found
 * too.
 */
function adminEntryFor(
  git: GitRunner,
  root: string,
  tree: string,
): string | null {
  const common = git(['rev-parse', '--git-common-dir'], root);
  if (common.code !== 0) return null;
  const dir = path.join(path.resolve(root, common.stdout.trim()), 'worktrees');
  let ids: string[];
  try {
    ids = fs.readdirSync(dir);
  } catch {
    return null;
  }
  const want = path.resolve(tree, '.git');
  for (const id of ids) {
    try {
      const back = fs.readFileSync(path.join(dir, id, 'gitdir'), 'utf8');
      if (path.resolve(back.trim()) === want) return path.join(dir, id);
    } catch {
      // Not a worktree entry.
    }
  }
  return null;
}

/**
 * Remove base worktrees left by runs that were killed before their `finally`
 * (a gate timeout's SIGKILL). Only a tree this command could have made is
 * swept: a `base` directly inside a `levr-fails-on-base-` dir of
 * `os.tmpdir()`, whose `owner.pid` names a dead process. A live owner, an
 * owner we may not signal, and a missing or unreadable `owner.pid` (every run
 * writes it before `worktree add`, so its absence means the tree is not ours)
 * all keep the tree.
 */
function sweepStaleWorktrees(
  git: GitRunner,
  root: string,
  warn: (message: string) => void,
): void {
  const list = git(['worktree', 'list', '--porcelain'], root);
  if (list.code !== 0) return;
  const tmpRoot = realpathOrSelf(os.tmpdir());
  for (const line of list.stdout.split('\n')) {
    if (!line.startsWith('worktree ')) continue;
    const tree = line.slice('worktree '.length);
    const owner = path.dirname(tree);
    if (
      path.basename(tree) !== 'base' ||
      !path.basename(owner).startsWith(TMP_PREFIX) ||
      realpathOrSelf(path.dirname(owner)) !== tmpRoot
    ) {
      continue;
    }
    if (!fs.existsSync(owner)) {
      // Ours, and its temp dir is gone (a tmp cleanup): only the entry is left.
      cleanupStep(warn, `remove the stale base worktree ${tree}`, () => {
        removeWorktree(git, root, tree, warn);
      });
      continue;
    }
    let pidText: string;
    try {
      pidText = fs.readFileSync(path.join(owner, 'owner.pid'), 'utf8').trim();
    } catch {
      continue;
    }
    if (!/^[1-9][0-9]*$/.test(pidText)) continue;
    if (pidAlive(Number(pidText))) continue;
    // A stale leftover must never stop this run, nor one step the next.
    cleanupStep(warn, `remove the stale base worktree ${tree}`, () => {
      removeWorktree(git, root, tree, warn);
    });
    cleanupStep(warn, `remove ${owner}`, () => {
      fs.rmSync(owner, { recursive: true, force: true });
    });
  }
}

async function runFailsOnBase(
  flags: FailsOnBaseFlags,
  cwd: string,
  deps: FailsOnBaseDeps,
  signal: AbortSignal,
): Promise<FailsOnBaseOutcome> {
  const git = deps.git ?? runGit;
  const build = deps.build ?? runProcess;
  const test = deps.test ?? runProcess;
  const configLoader = deps.configLoader ?? runProcess;
  const warn =
    deps.warn ??
    ((message: string) => {
      process.stderr.write(message);
    });
  const deadline = Date.now() + (deps.budgetMs ?? RUN_BUDGET_MS);
  /** What is left of the budget; at least 1 s, so a spawn always starts. */
  const remaining = () => Math.max(1000, deadline - Date.now());
  if ((deps.platform ?? process.platform) === 'win32') {
    return fail2(
      'unsupported platform: Windows (the base worktree needs directory symlinks and a POSIX .bin/vitest)',
    );
  }
  const testFlag = (flags.test ?? '').trim();
  if (!testFlag) return fail2('--test is required');

  const top = git(['rev-parse', '--show-toplevel'], cwd);
  if (top.code !== 0) {
    return fail2(`not a git repository: ${top.stderr.trim()}`);
  }
  const root = path.resolve(top.stdout.trim());
  const testAbs = path.resolve(cwd, testFlag);
  if (!within(root, testAbs)) {
    return fail2(`${testFlag} is outside the repository ${root}`);
  }
  if (!fs.existsSync(testAbs) || !fs.statSync(testAbs).isFile()) {
    return fail2(`test file not found at HEAD: ${testFlag}`);
  }

  const workspaceFlag = (flags.workspace ?? '').trim();
  const workspaceDir =
    !workspaceFlag || workspaceFlag === AUTO_BASE
      ? findWorkspace(root, testAbs)
      : path.resolve(cwd, workspaceFlag);
  if (!within(root, workspaceDir)) {
    return fail2(`--workspace ${workspaceFlag} is outside the repository`);
  }
  const pkg = readJson(path.join(workspaceDir, 'package.json'));
  if (!pkg || typeof pkg.name !== 'string' || !pkg.name) {
    return fail2(
      `unsupported runner: no package.json with a name in ${rel(root, workspaceDir) || '.'}`,
    );
  }
  if (!within(workspaceDir, testAbs)) {
    return fail2(
      `${testFlag} is not inside the workspace ${rel(root, workspaceDir)}`,
    );
  }
  const config = UNIT_CONFIGS.find((c) =>
    fs.existsSync(path.join(workspaceDir, c)),
  );
  if (!config) {
    return fail2(
      `unsupported runner: ${rel(root, workspaceDir)} has no ${UNIT_CONFIGS.join(' or ')}`,
    );
  }
  const vitest = [
    path.join(workspaceDir, 'node_modules', '.bin', 'vitest'),
    path.join(root, 'node_modules', '.bin', 'vitest'),
  ].find((p) => fs.existsSync(p));
  if (!vitest) {
    return fail2('unsupported runner: no local vitest binary');
  }

  const scope = computeChangeScope({
    ...deps.scopeOptions,
    cwd: root,
    base: flags.base,
    git,
  });

  const reachable = reachableWorkspaces(workspaceDir, listWorkspaces(root));
  const spanning = crossWorkspaceChange(scope, reachable);
  if (spanning) {
    return fail2(
      `change spans workspaces; base not isolable: ${spanning} is in a workspace ${pkg.name} depends on`,
    );
  }
  // Every file the config loads counts, a test-side one included: simpler
  // and fail-closed, at the cost of exit 2 for a change to a config-loaded
  // helper (backender's test/utils/unit-isolation.ts).
  const configFiles = await configDependencies(
    configLoader,
    root,
    workspaceDir,
    config,
    { timeoutMs: remaining(), signal },
  );
  const configChange = testConfigChange(
    scope,
    workspaceDir,
    config,
    configFiles,
  );
  if (configChange) {
    return fail2(
      `the change updates the test configuration ${configChange}; base would run the test under the old one, no verdict`,
    );
  }

  if (reachable.size > 0) {
    const turbo = path.join(root, 'node_modules', '.bin', 'turbo');
    if (!fs.existsSync(turbo)) {
      return fail2(
        `unsupported runner: no turbo at the repository root to build the workspace: dependencies of ${pkg.name}`,
      );
    }
    const built = await build(
      [turbo, 'run', 'build', `--filter=${pkg.name}^...`],
      root,
      { timeoutMs: remaining(), signal },
    );
    if (built.interrupted) return fail2('interrupted while building');
    if (built.timedOut || built.code !== 0) {
      return fail2(
        `building the dependencies of ${pkg.name} ${built.timedOut ? 'timed out' : `failed (exit ${built.code})`}` +
          tail(built.stdout + built.stderr),
      );
    }
  }

  sweepStaleWorktrees(git, root, warn);

  const workspaceRel = rel(root, workspaceDir);
  // Everything after mkdtemp, realpath included, runs inside the try, so
  // the finally always removes what mkdtemp made.
  const made = fs.mkdtempSync(path.join(os.tmpdir(), TMP_PREFIX));
  let tmp = made;
  let baseTree = path.join(made, 'base');
  let worktreeAttempted = false;
  try {
    tmp = fs.realpathSync(made);
    baseTree = path.join(tmp, 'base');
    fs.writeFileSync(path.join(tmp, 'owner.pid'), String(process.pid));
    const noHooks = path.join(tmp, 'no-hooks');
    fs.mkdirSync(noHooks);
    worktreeAttempted = true;
    const add = git(
      [
        '-c',
        `core.hooksPath=${noHooks}`,
        'worktree',
        'add',
        '--detach',
        baseTree,
        scope.mergeBase,
      ],
      root,
    );
    if (add.code !== 0) {
      throw new EnvError(
        `git worktree add failed (exit ${add.code}): ${add.stderr.trim()}`,
      );
    }

    // Every node_modules from the root down to the workspace: a nested
    // workspace also resolves through its ancestors'. And each reachable
    // workspace's own: a config aliasing one to its source loads it from the
    // base tree, and its non-hoisted dependencies live there (F-024).
    const chain: string[] = [];
    for (let dir = workspaceDir; within(root, dir); dir = path.dirname(dir)) {
      chain.push(dir);
      if (dir === root) break;
    }
    for (const dir of [...chain.reverse(), ...reachable]) {
      const source = path.join(dir, 'node_modules');
      const target = path.join(baseTree, rel(root, dir), 'node_modules');
      if (fs.existsSync(source) && !fs.existsSync(target)) {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.symlinkSync(source, target, 'dir');
      }
    }

    // The test and the test-side files the change touched, as at HEAD: a
    // changed one is copied, a deleted one (or a renamed one's old path) is
    // removed from the base. Production files are never touched.
    const copies = new Set<string>([rel(root, testAbs)]);
    const removals = new Set<string>();
    const testSide = testSideGlobs(workspaceRel);
    for (const file of scope.files) {
      if (file.oldPath && matchesAny(file.oldPath, testSide)) {
        removals.add(file.oldPath);
      }
      if (!matchesAny(file.path, testSide)) continue;
      if (file.status === 'deleted') removals.add(file.path);
      else copies.add(file.path);
    }
    for (const file of removals) {
      if (!copies.has(file)) {
        fs.rmSync(assertInsideTree(baseTree, file), { force: true });
      }
    }
    for (const file of copies) {
      const target = assertInsideTree(baseTree, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      // A file symlink at base: replace the link, never write through it.
      if (lexists(target) && fs.lstatSync(target).isSymbolicLink()) {
        fs.rmSync(target);
      }
      fs.copyFileSync(path.join(root, file), target);
    }

    const base = await runSide(
      'base',
      test,
      vitest,
      path.join(baseTree, workspaceRel),
      config,
      path.join(baseTree, rel(root, testAbs)),
      path.join(tmp, 'base-list.json'),
      path.join(tmp, 'base.json'),
      remaining,
      signal,
    );
    const head = await runSide(
      'HEAD',
      test,
      vitest,
      workspaceDir,
      config,
      testAbs,
      path.join(tmp, 'head-list.json'),
      path.join(tmp, 'head.json'),
      remaining,
      signal,
    );
    return judge(testFlag, scope.mergeBase, base, head);
  } finally {
    // Each step runs whatever the other did: a failed worktree removal must
    // not leave the temp dir behind, and a cleanup error never replaces the
    // verdict or the error that ended the run (internal gate G12).
    // A failed or interrupted `git worktree add` can leave the directory or
    // only its registration behind, so removal runs once add was attempted.
    if (worktreeAttempted) {
      cleanupStep(warn, `remove the base worktree ${baseTree}`, () => {
        removeWorktree(git, root, baseTree, warn);
      });
    }
    cleanupStep(warn, `remove ${made}`, () => {
      fs.rmSync(made, { recursive: true, force: true });
    });
  }
}

/**
 * Run one cleanup step; a failure is reported, never thrown. Reporting it
 * cannot throw either (a broken stderr or `warn`), so the next step always
 * runs.
 */
function cleanupStep(
  warn: (message: string) => void,
  what: string,
  step: () => void,
): void {
  try {
    step();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    try {
      warn(`gates fails-on-base: warning: could not ${what}: ${message}\n`);
    } catch {
      // Nowhere left to report it; the remaining cleanup still runs.
    }
  }
}

function judge(
  testFlag: string,
  mergeBase: string,
  base: SideResult,
  head: SideResult,
): FailsOnBaseOutcome {
  const at = `at the merge base ${mergeBase.slice(0, 12)}`;
  for (const [side, who, r] of [
    ['the merge base', 'base', base],
    ['HEAD', 'HEAD', head],
  ] as const) {
    if (r.suiteError) {
      return fail2(
        `${who} could not run the test (new imports or fixtures in the change?): ` +
          `a collection or import error at ${side}: ${r.suiteError.split('\n')[0]}`,
      );
    }
    if (r.collected === 0) {
      return fail2(
        `${who} could not run the test (new imports or fixtures in the change?): no tests ran at ${side}`,
      );
    }
  }
  if (!head.pass && head.failures.length === 0) {
    // Every test of the file passed but vitest exited non-zero (an unhandled
    // error, a teardown or a threshold): the runner failed, not the test.
    return fail2(
      `the runner failed at HEAD outside any test (${head.reason}); no verdict`,
    );
  }
  if (!head.pass) {
    return {
      exitCode: 1,
      stdout: `FAIL ${testFlag} fails at HEAD: ${head.reason}\n`,
      stderr: '',
    };
  }
  if (base.pass) {
    return {
      exitCode: 1,
      stdout: `FAIL ${testFlag} passes ${at}: the test does not discriminate\n`,
      stderr: '',
    };
  }
  if (base.failures.length === 0) {
    return fail2(
      `the runner failed ${at} outside any test (${base.reason}); no verdict`,
    );
  }
  const baseAssertions = base.failures.filter((f) => f.assertion);
  if (baseAssertions.length === 0) {
    return {
      exitCode: 1,
      stdout:
        `FAIL ${testFlag} fails ${at} only with thrown errors, not assertions; ` +
        `base failure is not an assertion; the test does not show missing behaviour:\n` +
        base.failures.map((f) => `  ${f.name}: ${f.firstLine}`).join('\n') +
        '\n',
      stderr: '',
    };
  }
  // The reproduction itself must pass at HEAD: a file whose failing test is
  // skipped or todo at HEAD beside an unrelated passing one shows nothing
  // (internal review round 4 F-004).
  const assertions = baseAssertions.filter((f) => head.passedNames.has(f.name));
  if (assertions.length === 0) {
    return {
      exitCode: 1,
      stdout:
        `FAIL ${testFlag}: no test that fails ${at} on an assertion passes at HEAD ` +
        `(skipped, todo or renamed there):\n` +
        baseAssertions.map((f) => `  ${f.name}: ${f.firstLine}`).join('\n') +
        '\n',
      stderr: '',
    };
  }
  return {
    exitCode: 0,
    stdout:
      `PASS ${testFlag} fails ${at} on ${assertions.length} assertion(s) and passes at HEAD:\n` +
      assertions.map((f) => `  ${f.name}: ${f.firstLine}`).join('\n') +
      '\n',
    stderr: '',
  };
}

/**
 * The whole command minus process I/O, so tests can drive it. Any throw is
 * exit 2, never an uncaught error: stricli would exit 1 for it, which reads
 * as a verdict. SIGINT and SIGTERM are caught while it runs: they kill the
 * running child's process group, and the worktree is removed before the
 * command exits 2. A second one while that is still under way is not
 * swallowed: the listeners are removed and the signal re-raised, so its
 * default action ends the process (internal review round 4 F-025).
 */
export async function executeFailsOnBase(
  flags: FailsOnBaseFlags,
  cwd?: string,
  deps: FailsOnBaseDeps = {},
): Promise<FailsOnBaseOutcome> {
  const abort = new AbortController();
  const onSignal = (sig: NodeJS.Signals) => {
    if (abort.signal.aborted) {
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      process.kill(process.pid, sig);
      return;
    }
    abort.abort(sig);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  try {
    return await runFailsOnBase(
      flags,
      cwd ?? process.cwd(),
      deps,
      abort.signal,
    );
  } catch (error) {
    if (
      error instanceof EnvError ||
      error instanceof NoMergeBaseError ||
      error instanceof GitError
    ) {
      return fail2(error.message);
    }
    const message = error instanceof Error ? error.message : String(error);
    return fail2(`crashed: ${message}`);
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
}

export async function gatesFailsOnBaseHandler(
  this: LocalContext,
  flags: FailsOnBaseFlags,
): Promise<void> {
  const result = await executeFailsOnBase(flags, undefined, {
    warn: (message) => {
      this.process.stderr.write(message);
    },
  });
  if (result.stdout.length > 0) this.process.stdout.write(result.stdout);
  if (result.stderr.length > 0) this.process.stderr.write(result.stderr);
  this.process.exitCode = result.exitCode;
}
