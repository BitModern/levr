import * as fs from 'node:fs';
import * as os from 'node:os';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// fs.rmSync passes through to the real one, except under a path a test sets:
// there it throws EACCES. Root ignores chmod, so a permission-based failure
// cannot be set up on CI's root Docker runners (internal).
const rmFailure = vi.hoisted(() => ({ under: null as string | null }));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    rmSync: (
      target: import('node:fs').PathLike,
      options?: import('node:fs').RmOptions,
    ): void => {
      if (
        rmFailure.under !== null &&
        String(target).startsWith(rmFailure.under)
      ) {
        const error: NodeJS.ErrnoException = new Error(
          `EACCES: permission denied, rm '${String(target)}'`,
        );
        error.code = 'EACCES';
        throw error;
      }
      actual.rmSync(target, options);
    },
  };
});

import type { LocalContext } from '../../context.js';

import { runGit, type GitRunner } from './change-scope.js';
import { GATE_COMMAND_TIMEOUT_MS } from './gate-runner.js';
import { TempRepo } from './change-scope.test-helpers.js';
import {
  childEnv,
  crossWorkspaceChange,
  executeFailsOnBase,
  gatesFailsOnBaseHandler,
  isAssertionFailure,
  listWorkspaces,
  reachableWorkspaces,
  testConfigChange,
  configDependencies,
  type FailsOnBaseDeps,
  type FailsOnBaseFlags,
  type ProcessRunner,
  RUN_BUDGET_MS,
} from './failsOnBaseHandler.js';

/**
 * internal (plan internal D9-S3) — `levr gates fails-on-base`. Git is real
 * (a temp repository, a real detached worktree); the dependency build and
 * vitest are injected fakes, so every exit path runs without a turbo build
 * or a test runner. The fake vitest answers per side (the base worktree lives
 * under a `levr-fails-on-base-` temp dir), reports the file it was asked to
 * run, and records what it saw in that tree.
 *
 * The failure first lines are Vitest's own, captured from a real Vitest 4.1
 * run (internal review F-020), not hand-written approximations.
 */

const TEST = 'apps/api/src/orders.spec.ts';
/** Stands for "the file vitest was asked to run" in a report fixture. */
const TARGET = '<target>';

type Side = {
  code: number;
  /** The JSON report to write; null writes none (a crash). */
  report: unknown;
  stdout: string;
  throws?: boolean;
  missing?: boolean;
  timedOut?: boolean;
  /**
   * What `vitest list --filesOnly` lists, relative to the workspace; by
   * default only the named file. A `{ code }` makes the list itself fail.
   */
  listed?: string[] | { code: number };
  /**
   * The vitest projects that list each file: a named project prefixes the
   * console line with `[name] ` and a file in two projects is listed twice.
   */
  listProjects?: string[];
};

const PASS_OUT =
  ' ✓ src/orders.spec.ts (1 test)\n\n Test Files  1 passed (1)\n      Tests  1 passed (1)\n';
const FAIL_OUT =
  ' ❯ src/orders.spec.ts (1 test | 1 failed)\n\n Test Files  1 failed (1)\n      Tests  1 failed (1)\n';

function report(
  tests: Array<{ status: 'passed' | 'failed'; message?: string }>,
  suiteMessage = '',
  extraSuite?: string,
) {
  const suite = (name: string) => ({
    name,
    status: tests.some((t) => t.status === 'failed') ? 'failed' : 'passed',
    message: suiteMessage,
    assertionResults: tests.map((t, i) => ({
      fullName: `orders case ${i + 1}`,
      status: t.status,
      failureMessages: t.message ? [t.message] : [],
    })),
  });
  return {
    testResults: [suite(TARGET), ...(extraSuite ? [suite(extraSuite)] : [])],
  };
}

const passed: Side = {
  code: 0,
  report: report([{ status: 'passed' }]),
  stdout: PASS_OUT,
};
const failedWith = (message: string): Side => ({
  code: 1,
  report: report([{ status: 'failed', message }]),
  stdout: FAIL_OUT,
});

/** First lines from a real Vitest 4.1.0-beta.2 JSON report. */
const REAL = {
  chai: 'AssertionError: expected +0 to be 1 // Object.is equality\n    at src/orders.spec.ts:5:20',
  nodeAssert:
    'AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n\n1 !== 0',
  toThrow: 'AssertionError: expected [Function] to throw an error',
  snapshot: 'Error: Snapshot `snap 1` mismatched',
  propertySnapshot: 'Error: Snapshot mismatched',
  assertions: 'Error: expected number of assertions to be 2, but got 1',
  hasAssertions: 'Error: expected any number of assertion, but got none',
  rejects: 'Error: promise resolved "1" instead of rejecting',
  extendMatcher:
    'Error: \u001b[2mexpect(\u001b[22m\u001b[31mreceived\u001b[39m\u001b[2m).toBeFoo()\u001b[22m\n\nnot foo',
  typeError: "TypeError: Cannot read properties of undefined (reading 'x')",
};

/**
 * A thrown error wrapped by a matcher, in the forms of a real Vitest
 * 4.1.0-beta.2 run (F-006): a crash these matchers wrap is a thrown error,
 * whatever its class (round 4 F-024).
 */
const WRAPPED = {
  notToThrow:
    "AssertionError: expected [Function] to not throw an error but 'TypeError: svc.newMethod is not a fun…' was thrown",
  resolves:
    'Error: promise rejected "TypeError: svc.newMethod is not a function" instead of resolving',
  resolvesPlainError: 'Error: promise rejected "Error: x" instead of resolving',
  resolvesConnRefused:
    'Error: promise rejected "Error: connect ECONNREFUSED 127.0.0.1:5432" instead of resolving',
  notToThrowMissingModule:
    "AssertionError: expected [Function] to not throw an error but 'Error: Cannot find module x' was thrown",
};

let repo: TempRepo;
let calls: Array<{
  side: 'base' | 'head';
  argv: string[];
  cwd: string;
  timeoutMs: number;
  env: Readonly<Record<string, string>> | undefined;
}>;
let seen: Partial<Record<'base' | 'head', Record<string, string | null>>>;
let nodeModulesLink: Partial<Record<'base' | 'head', string | null>>;
let nestedLinks: Partial<Record<'base' | 'head', Array<string | null>>>;
let builds: string[][];
let lists: Array<{ side: 'base' | 'head'; argv: string[] }>;

function fakeVitest(
  sides: { base: Side; head: Side },
  watch: string[] = [],
): ProcessRunner {
  return (argv, cwd, { timeoutMs, env }) => {
    const side = cwd.includes('levr-fails-on-base-') ? 'base' : 'head';
    if (argv[1] === 'list') {
      lists.push({ side, argv: [...argv] });
      const listed = sides[side].listed;
      if (listed && !Array.isArray(listed)) {
        return {
          code: listed.code,
          stdout: '',
          stderr: 'boom',
          missing: false,
        };
      }
      const files = (listed ?? [argv.at(-1) ?? '']).map((f) =>
        path.resolve(cwd, f),
      );
      const projects = sides[side].listProjects ?? [undefined];
      const entries = files.flatMap((file) =>
        projects.map((projectName) =>
          projectName ? { file, projectName } : { file },
        ),
      );
      // Vitest's own forms: the console line is relative and prefixed by a
      // named project; `--json=<file>` holds the absolute module id.
      const json = argv
        .find((a) => a.startsWith('--json='))
        ?.slice('--json='.length);
      if (json) fs.writeFileSync(json, JSON.stringify(entries));
      return {
        code: 0,
        stdout:
          entries
            .map(
              (e) =>
                `${'projectName' in e ? `[${e.projectName}] ` : ''}${path.relative(cwd, e.file)}`,
            )
            .join('\n') + '\n',
        stderr: '',
        missing: false,
      };
    }
    calls.push({ side, argv: [...argv], cwd, timeoutMs, env });
    const treeRoot = side === 'base' ? path.resolve(cwd, '../..') : repo.root;
    seen[side] = Object.fromEntries(
      watch.map((f) => {
        const abs = path.join(treeRoot, f);
        return [f, fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null];
      }),
    );
    const linkOf = (dir: string) => {
      const link = path.join(treeRoot, dir, 'node_modules');
      return fs.existsSync(link) && fs.lstatSync(link).isSymbolicLink()
        ? fs.readlinkSync(link)
        : null;
    };
    nodeModulesLink[side] = linkOf('');
    nestedLinks[side] = ['apps', 'apps/api'].map(linkOf);
    const s = sides[side];
    if (s.throws) throw new Error(`runner exploded at ${side}`);
    const out = argv
      .find((a) => a.startsWith('--outputFile.json='))
      ?.slice('--outputFile.json='.length);
    if (out && s.report !== null) {
      fs.writeFileSync(
        out,
        JSON.stringify(s.report).replaceAll(TARGET, argv.at(-1) ?? ''),
      );
    }
    return {
      code: s.code,
      stdout: s.stdout,
      stderr: '',
      missing: s.missing ?? false,
      timedOut: s.timedOut ?? false,
    };
  };
}

const okBuild: ProcessRunner = (argv) => {
  builds.push([...argv]);
  return { code: 0, stdout: '', stderr: '', missing: false };
};

const flags = (over: Partial<FailsOnBaseFlags> = {}): FailsOnBaseFlags => ({
  test: TEST,
  workspace: 'auto',
  base: '',
  ...over,
});

const run = (
  sides: { base: Side; head: Side },
  over: Partial<FailsOnBaseFlags> = {},
  watch: string[] = [],
  deps: Partial<FailsOnBaseDeps> = {},
) =>
  executeFailsOnBase(flags(over), repo.root, {
    scopeOptions: { ciTargetBranch: '' },
    build: okBuild,
    test: fakeVitest(sides, watch),
    configLoader: loads(),
    platform: 'linux',
    ...deps,
  });

const ok = () => run({ base: failedWith(REAL.chai), head: passed });

/** A two-workspace repository: apps/api depends on packages/lib. */
function scaffold(): void {
  repo.write(
    'package.json',
    JSON.stringify({ name: 'root', workspaces: ['apps/*', 'packages/*'] }),
  );
  repo.write('.gitignore', 'node_modules\n');
  repo.write('node_modules/.bin/turbo', '');
  repo.write('node_modules/.bin/vitest', '');
  repo.write(
    'apps/api/package.json',
    JSON.stringify({
      name: '@acme/api',
      dependencies: { '@acme/lib': 'workspace:*', zod: '^3.0.0' },
    }),
  );
  repo.write('apps/api/vitest.config.ts', 'export default {};\n');
  repo.write('apps/api/src/orders.ts', 'export const total = () => 0;\n');
  repo.write(
    'apps/api/src/__snapshots__/orders.spec.ts.snap',
    'exports[`a 1`] = `"old"`;\n',
  );
  repo.write('apps/api/src/fixtures/order.json', '{"v":1}\n');
  repo.write('apps/api/src/fixtures/legacy.json', '{"legacy":true}\n');
  repo.write(
    'packages/lib/package.json',
    JSON.stringify({ name: '@acme/lib' }),
  );
  repo.write('packages/lib/src/index.ts', 'export const lib = 1;\n');
  repo.write('packages/lib/README.md', '# lib\n');
  repo.write(
    'packages/other/package.json',
    JSON.stringify({ name: '@acme/other' }),
  );
  repo.write('packages/other/src/index.ts', 'export const o = 1;\n');
}

/** The change under test: a new test and a fix to the production file. */
function change(): void {
  repo.write(TEST, "it('totals', () => expect(total()).toBe(1));\n");
  repo.write('apps/api/src/orders.ts', 'export const total = () => 1;\n');
}

function worktrees(): string[] {
  return repo
    .git('worktree', 'list', '--porcelain')
    .split('\n')
    .filter((l) => l.startsWith('worktree '));
}

beforeEach(() => {
  repo = new TempRepo('gates-fails-on-base-');
  calls = [];
  seen = {};
  nodeModulesLink = {};
  nestedLinks = {};
  builds = [];
  lists = [];
  scaffold();
  repo.commitBase();
  change();
});
afterEach(() => {
  repo.dispose();
});

describe('executeFailsOnBase — verdicts', () => {
  it('exits 0 when the test fails at base on an assertion and passes at HEAD', async () => {
    const r = await ok();
    expect(r.stderr).toBe('');
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toMatch(/^PASS .*1 assertion\(s\) and passes at HEAD/);
    expect(calls.map((c) => c.side)).toEqual(['base', 'head']);
    // The worktree is gone and git no longer lists it.
    expect(worktrees()).toHaveLength(1);
    expect(fs.existsSync(calls[0]?.cwd ?? '')).toBe(false);
  });

  it('exits 1 "does not discriminate" when the test passes at base', async () => {
    const r = await run({ base: passed, head: passed });
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toContain('does not discriminate');
  });

  it('exits 1 when the test fails at HEAD', async () => {
    const r = await run({
      base: failedWith(REAL.chai),
      head: failedWith(REAL.chai),
    });
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toContain('fails at HEAD');
  });

  it('exits 1, never 0, when the base failure is only a thrown TypeError', async () => {
    const r = await run({
      base: failedWith('TypeError: x.newMethod is not a function\n    at x'),
      head: passed,
    });
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toContain('base failure is not an assertion');
    expect(r.stdout).toContain('TypeError: x.newMethod is not a function');
  });

  it.each([
    ['ReferenceError', 'ReferenceError: total is not defined'],
    ['a real TypeError', REAL.typeError],
    ['a plain Error', 'Error: connect ECONNREFUSED 127.0.0.1:5432'],
  ])('exits 1 for %s at base', async (_label, message) => {
    expect(
      (await run({ base: failedWith(message), head: passed })).exitCode,
    ).toBe(1);
  });

  it.each(Object.entries(WRAPPED))(
    'exits 1, never 0, when %s wraps a thrown error at base (F-006, F-024 r4)',
    async (_label, message) => {
      const r = await run({ base: failedWith(message), head: passed });
      expect(r.exitCode).toBe(1);
      expect(r.stdout).toContain('base failure is not an assertion');
    },
  );

  it.each(Object.entries(REAL).filter(([k]) => k !== 'typeError'))(
    'counts the real Vitest %s failure at base as an assertion (exit 0)',
    async (_label, message) => {
      const r = await run({ base: failedWith(message), head: passed });
      expect(r.exitCode).toBe(0);
    },
  );

  it('exits 0 when one base failure is an assertion and another a TypeError', async () => {
    const r = await run({
      base: {
        code: 1,
        report: report([
          { status: 'failed', message: REAL.typeError },
          { status: 'failed', message: REAL.chai },
        ]),
        stdout: FAIL_OUT,
      },
      head: {
        code: 0,
        report: report([{ status: 'passed' }, { status: 'passed' }]),
        stdout: PASS_OUT,
      },
    });
    expect(r.exitCode).toBe(0);
  });

  it('exits 1, never 0, when the test that failed at base is skipped at HEAD beside a passing one (F-004 r4)', async () => {
    const r = await run({
      base: {
        code: 1,
        report: report([
          { status: 'failed', message: REAL.chai },
          { status: 'passed' },
        ]),
        stdout: FAIL_OUT,
      },
      head: {
        code: 0,
        report: {
          testResults: [
            {
              ...report([]).testResults[0],
              assertionResults: [
                { fullName: 'orders case 1', status: 'skipped' },
                { fullName: 'orders case 2', status: 'passed' },
              ],
            },
          ],
        },
        stdout: PASS_OUT,
      },
    });
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toContain(
      'passes at HEAD (skipped, todo or renamed there)',
    );
    expect(r.stdout).toContain('orders case 1');
  });
});

describe('executeFailsOnBase — only the named file runs (F-001, F-002 r3)', () => {
  const other = () =>
    path.join(repo.root, 'apps/api/nested/src/orders.spec.ts');
  /**
   * What vitest's filter picks for the absolute test path: a path that
   * starts with it, or a relative path that contains the test's.
   */
  const lookalikes = [
    'src/orders.spec.ts',
    'src/orders.spec.tsx',
    'nested/src/orders.spec.ts',
    'lib[1]/src/orders.spec.ts',
  ];

  it('excludes every other file vitest matches by name, on both sides', async () => {
    const r = await run({
      base: { ...failedWith(REAL.chai), listed: lookalikes },
      head: { ...passed, listed: lookalikes },
    });
    expect(r.exitCode).toBe(0);
    expect(lists.map((l) => l.side)).toEqual(['base', 'head']);
    expect(lists[0]?.argv).toContain('--filesOnly');
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      const excluded = call.argv.flatMap((a, k) =>
        call.argv[k - 1] === '--exclude' ? [a] : [],
      );
      expect(excluded).toEqual([
        path.join(call.cwd, 'src/orders.spec.tsx'),
        path.join(call.cwd, 'nested/src/orders.spec.ts'),
        // Glob characters in a name are escaped: it excludes that file only.
        path.join(call.cwd, 'lib\\[1\\]/src/orders.spec.ts'),
      ]);
      expect(call.argv.at(-1)).toBe(path.join(call.cwd, 'src/orders.spec.ts'));
    }
  });

  it('reads the file list from JSON, so named vitest projects still match (F-001 r4)', async () => {
    // backender's unit config: projects `unit` and `unit-isolated` prefix
    // every console line with `[name] `, and may list a file twice.
    const projects = { listProjects: ['unit', 'unit-isolated'] };
    const r = await run({
      base: { ...failedWith(REAL.chai), listed: lookalikes, ...projects },
      head: { ...passed, listed: lookalikes, ...projects },
    });
    expect(r.stderr).toBe('');
    expect(r.exitCode).toBe(0);
    for (const l of lists) {
      expect(l.argv.some((a) => a.startsWith('--json='))).toBe(true);
    }
    for (const call of calls) {
      const excluded = call.argv.flatMap((a, k) =>
        call.argv[k - 1] === '--exclude' ? [a] : [],
      );
      expect(excluded).toEqual([
        path.join(call.cwd, 'src/orders.spec.tsx'),
        path.join(call.cwd, 'nested/src/orders.spec.ts'),
        path.join(call.cwd, 'lib\\[1\\]/src/orders.spec.ts'),
      ]);
    }
  });

  it('exits 2 when another matched file fails at base while the named test passes there (F-020)', async () => {
    // The exclusion did not hold: the report still has another file.
    const extra = report([{ status: 'failed', message: REAL.chai }])
      .testResults[0];
    const r = await run({
      base: {
        code: 1,
        report: {
          testResults: [
            ...report([{ status: 'passed' }]).testResults,
            { ...extra, name: other() },
          ],
        },
        stdout: FAIL_OUT,
      },
      head: passed,
    });
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('file(s) besides');
    expect(r.stderr).toContain('at base');
  });

  it('exits 2 when every named test is skipped at HEAD (F-002)', async () => {
    const r = await run({
      base: failedWith(REAL.chai),
      head: {
        code: 0,
        report: {
          testResults: [
            {
              ...report([]).testResults[0],
              assertionResults: [
                { fullName: 'orders skipped', status: 'skipped' },
                { fullName: 'orders todo', status: 'todo' },
              ],
            },
          ],
        },
        stdout: PASS_OUT,
      },
    });
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('no tests ran at HEAD');
  });

  it('exits 2 when the config does not collect the named file', async () => {
    const r = await run({
      base: { ...failedWith(REAL.chai), listed: ['src/big-orders.spec.ts'] },
      head: passed,
    });
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('vitest does not collect');
    expect(calls).toHaveLength(0);
    expect(worktrees()).toHaveLength(1);
  });

  it('exits 2 when vitest list fails', async () => {
    const r = await run({
      base: failedWith(REAL.chai),
      head: { ...passed, listed: { code: 1 } },
    });
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('vitest list failed at HEAD (exit 1)');
  });

  it('takes the verdict from the JSON report, never the console output (F-004)', async () => {
    // A test that logs a runner-looking failure line must not fail HEAD.
    const r = await run({
      base: failedWith(REAL.chai),
      head: {
        ...passed,
        stdout: `${PASS_OUT}\n FAIL  something it logged\n Tests  3 failed (3)\n`,
      },
    });
    expect(r.stderr).toBe('');
    expect(r.exitCode).toBe(0);
  });

  it('runs both sides in CI mode, so a missing snapshot is never written (F-012)', async () => {
    await ok();
    expect(calls.map((c) => c.env)).toEqual([{ CI: 'true' }, { CI: 'true' }]);
  });

  it('exits 2 when the report does not contain the named file', async () => {
    const r = await run({
      base: failedWith(REAL.chai),
      head: {
        code: 0,
        report: JSON.parse(
          JSON.stringify(report([{ status: 'passed' }])).replace(
            TARGET,
            '/elsewhere/orders.spec.ts',
          ),
        ) as unknown,
        stdout: PASS_OUT,
      },
    });
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('vitest did not run');
    expect(r.stderr).toContain('at HEAD');
  });
});

describe('executeFailsOnBase — environment errors exit 2, never 0', () => {
  it('no merge base', async () => {
    repo.git('update-ref', '-d', 'refs/remotes/origin/HEAD');
    repo.git('update-ref', '-d', 'refs/remotes/origin/main');
    const r = await ok();
    expect(r.exitCode).toBe(2);
    expect(calls).toHaveLength(0);
  });

  it('the named test file is absent at HEAD', async () => {
    const r = await run(
      { base: failedWith(REAL.chai), head: passed },
      { test: 'apps/api/src/missing.spec.ts' },
    );
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('test file not found');
  });

  it('a test or workspace outside the repository (F-006)', async () => {
    const outside = fs.mkdtempSync(
      path.join(fs.realpathSync(os.tmpdir()), 'fob-outside-'),
    );
    try {
      fs.writeFileSync(path.join(outside, 'x.spec.ts'), '');
      const t = await run(
        { base: failedWith(REAL.chai), head: passed },
        { test: path.join(outside, 'x.spec.ts') },
      );
      expect(t.exitCode).toBe(2);
      expect(t.stderr).toContain('outside the repository');
      // A sibling directory that merely shares the root's prefix.
      fs.mkdirSync(`${repo.root}-sibling`, { recursive: true });
      const w = await run(
        { base: failedWith(REAL.chai), head: passed },
        { workspace: `${repo.root}-sibling` },
      );
      expect(w.exitCode).toBe(2);
      expect(w.stderr).toContain('outside the repository');
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
      fs.rmSync(`${repo.root}-sibling`, { recursive: true, force: true });
    }
    expect(calls).toHaveLength(0);
  });

  it('a test outside the named workspace, and a workspace with no name (F-010)', async () => {
    const t = await run(
      { base: failedWith(REAL.chai), head: passed },
      { workspace: 'packages/lib' },
    );
    expect(t.exitCode).toBe(2);
    expect(t.stderr).toContain('is not inside the workspace packages/lib');
    repo.write('apps/api/package.json', JSON.stringify({ private: true }));
    const n = await run(
      { base: failedWith(REAL.chai), head: passed },
      { workspace: 'apps/api' },
    );
    expect(n.exitCode).toBe(2);
    expect(n.stderr).toContain('no package.json with a name in apps/api');
    expect(calls).toHaveLength(0);
  });

  it('zero tests collected at base', async () => {
    const r = await run({
      base: { code: 1, report: report([]), stdout: 'No test files found' },
      head: passed,
    });
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('no tests ran at the merge base');
  });

  it('no tests ran at HEAD', async () => {
    const r = await run({
      base: failedWith(REAL.chai),
      head: { code: 0, report: report([]), stdout: PASS_OUT },
    });
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('no tests ran at HEAD');
  });

  const collectionError: Side = {
    code: 1,
    report: report(
      [],
      'Failed to load url ./helpers/new-helper (resolved id: ./helpers/new-helper). Does the file exist?',
    ),
    stdout: FAIL_OUT,
  };

  it('a collection or import error at base (a helper new in the change)', async () => {
    const r = await run({ base: collectionError, head: passed });
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('base could not run the test');
    expect(r.stderr).toContain('collection or import error at the merge base');
  });

  it('a collection or import error at HEAD (F-018)', async () => {
    const r = await run({ base: failedWith(REAL.chai), head: collectionError });
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('HEAD could not run the test');
    expect(r.stderr).toContain('collection or import error at HEAD');
  });

  it('the runner crashes before collecting (no JSON report) — the worktree is still removed', async () => {
    const r = await run({
      base: { code: 134, report: null, stdout: 'Segmentation fault' },
      head: passed,
    });
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('crashed before collecting at base');
    expect(worktrees()).toHaveLength(1);
  });

  it('the runner crashes at HEAD (F-018)', async () => {
    const r = await run({
      base: failedWith(REAL.chai),
      head: { code: 134, report: null, stdout: 'Segmentation fault' },
    });
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('crashed before collecting at HEAD');
    expect(worktrees()).toHaveLength(1);
  });

  it('the runner times out at HEAD (F-024)', async () => {
    const r = await run({
      base: failedWith(REAL.chai),
      head: { ...passed, timedOut: true },
    });
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('timed out at HEAD');
    expect(worktrees()).toHaveLength(1);
  });

  it('the dependency build times out (F-024)', async () => {
    const r = await run({ base: failedWith(REAL.chai), head: passed }, {}, [], {
      build: () => ({
        code: 1,
        stdout: '',
        stderr: '',
        missing: false,
        timedOut: true,
      }),
    });
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain(
      'building the dependencies of @acme/api timed out',
    );
    expect(calls).toHaveLength(0);
  });

  it('an interrupt while building exits 2 before any vitest run (F-017 r3)', async () => {
    const r = await run({ base: failedWith(REAL.chai), head: passed }, {}, [], {
      build: () => ({
        code: 1,
        stdout: '',
        stderr: '',
        missing: false,
        interrupted: true,
      }),
    });
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('interrupted while building');
    expect(r.stderr).not.toContain('failed (exit');
    expect(calls).toHaveLength(0);
    expect(worktrees()).toHaveLength(1);
  });

  it('the runner times out (F-004)', async () => {
    const r = await run({
      base: { ...failedWith(REAL.chai), timedOut: true },
      head: passed,
    });
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('timed out at base');
    expect(worktrees()).toHaveLength(1);
  });

  it('spends one budget, under the gate runner kill, across build and both runs (F-004)', async () => {
    expect(RUN_BUDGET_MS).toBeLessThan(GATE_COMMAND_TIMEOUT_MS);
    // A controlled clock: the build spends 200 s and the base run 150 s. One
    // shared deadline leaves base about 400 s and HEAD about 250 s; a fresh
    // budget per step would hand each the full 600 s (F-004 r3).
    let offset = 0;
    const realNow = Date.now.bind(Date);
    const clock = vi
      .spyOn(Date, 'now')
      .mockImplementation(() => realNow() + offset);
    try {
      let buildTimeout = 0;
      const sides = { base: failedWith(REAL.chai), head: passed };
      const vitest = fakeVitest(sides, []);
      const r = await run(sides, {}, [], {
        budgetMs: 600_000,
        build: (_argv, _cwd, { timeoutMs }) => {
          buildTimeout = timeoutMs;
          offset += 200_000;
          return { code: 0, stdout: '', stderr: '', missing: false };
        },
        test: (argv, cwd, options) => {
          const result = vitest(argv, cwd, options);
          if (argv[1] === 'run') offset += 150_000;
          return result;
        },
      });
      expect(r.exitCode).toBe(0);
      const [base, head] = calls.map((c) => c.timeoutMs);
      expect(buildTimeout).toBeLessThanOrEqual(600_000);
      expect(buildTimeout).toBeGreaterThan(590_000);
      expect(base).toBeLessThanOrEqual(400_000);
      expect(base).toBeGreaterThan(390_000);
      expect(head).toBeLessThanOrEqual(250_000);
      expect(head).toBeGreaterThan(240_000);
    } finally {
      clock.mockRestore();
    }
  });

  it('the vitest binary cannot be started (F-023)', async () => {
    const r = await run({ base: { ...passed, missing: true }, head: passed });
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('could not be started');
    expect(worktrees()).toHaveLength(1);
  });

  it('git worktree add fails (F-023)', async () => {
    const git: GitRunner = (args, cwd) =>
      args.includes('add') && args.includes('worktree')
        ? { code: 128, stdout: '', stderr: 'fatal: disk full' }
        : runGit(args, cwd);
    const r = await run({ base: failedWith(REAL.chai), head: passed }, {}, [], {
      git,
    });
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain(
      'git worktree add failed (exit 128): fatal: disk full',
    );
    expect(calls).toHaveLength(0);
    expect(worktrees()).toHaveLength(1);
  });

  it('the runner throws at base after the worktree exists — the worktree is still removed', async () => {
    const r = await run({ base: { ...passed, throws: true }, head: passed });
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('runner exploded at base');
    expect(worktrees()).toHaveLength(1);
    expect(fs.existsSync(calls[0]?.cwd ?? '')).toBe(false);
  });

  it('a base run that exits non-zero with no failed test', async () => {
    const r = await run({
      base: { code: 1, report: report([{ status: 'passed' }]), stdout: '' },
      head: passed,
    });
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('outside any test');
  });

  it('a HEAD run that exits non-zero with every named test passing is exit 2 (F-001 r3)', async () => {
    const r = await run({
      base: failedWith(REAL.chai),
      head: { code: 1, report: report([{ status: 'passed' }]), stdout: '' },
    });
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('the runner failed at HEAD outside any test');
  });

  it('Windows is an unsupported platform (F-005)', async () => {
    const r = await run({ base: failedWith(REAL.chai), head: passed }, {}, [], {
      platform: 'win32',
    });
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('unsupported platform: Windows');
    expect(calls).toHaveLength(0);
  });

  it('a workspace with no vitest config is an unsupported runner', async () => {
    fs.rmSync(path.join(repo.root, 'apps/api/vitest.config.ts'));
    const r = await ok();
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('unsupported runner');
  });

  it('no local vitest binary is an unsupported runner', async () => {
    fs.rmSync(path.join(repo.root, 'node_modules/.bin/vitest'));
    const r = await ok();
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('no local vitest binary');
  });

  it('no turbo is an unsupported runner when there are workspace: dependencies to build (F-009)', async () => {
    fs.rmSync(path.join(repo.root, 'node_modules/.bin/turbo'));
    const r = await ok();
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('no turbo at the repository root');
  });

  it('no turbo is fine when there is nothing to build (F-009)', async () => {
    fs.rmSync(path.join(repo.root, 'node_modules/.bin/turbo'));
    repo.write(
      'apps/api/package.json',
      JSON.stringify({ name: '@acme/api', dependencies: { zod: '^3.0.0' } }),
    );
    const r = await ok();
    expect(r.stderr).toBe('');
    expect(r.exitCode).toBe(0);
    expect(builds).toEqual([]);
  });

  it('a failed dependency build', async () => {
    const r = await run({ base: failedWith(REAL.chai), head: passed }, {}, [], {
      build: () => ({
        code: 1,
        stdout: '',
        stderr: 'tsc failed',
        missing: false,
      }),
    });
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('building the dependencies of @acme/api failed');
    expect(calls).toHaveLength(0);
  });

  it('a workspace: dependency no listed workspace provides (F-013)', async () => {
    repo.write(
      'apps/api/package.json',
      JSON.stringify({
        name: '@acme/api',
        dependencies: { '@acme/ghost': 'workspace:*' },
      }),
    );
    const r = await ok();
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('@acme/ghost is not a workspace listed');
  });

  it('a workspaces pattern it cannot expand (F-013)', async () => {
    repo.write(
      'package.json',
      JSON.stringify({ name: 'root', workspaces: ['apps/**'] }),
    );
    const r = await ok();
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('the workspaces pattern "apps/**"');
  });
});

describe('executeFailsOnBase — what reaches the base worktree', () => {
  it('copies the test and changed snapshots and fixtures, deletes deleted ones, never touches production code', async () => {
    repo.write(
      'apps/api/src/__snapshots__/orders.spec.ts.snap',
      'exports[`a 1`] = `"new"`;\n',
    );
    repo.write('apps/api/src/fixtures/order.json', '{"v":2}\n');
    fs.rmSync(path.join(repo.root, 'apps/api/src/fixtures/legacy.json'));
    const watch = [
      TEST,
      'apps/api/src/__snapshots__/orders.spec.ts.snap',
      'apps/api/src/fixtures/order.json',
      'apps/api/src/fixtures/legacy.json',
      'apps/api/src/orders.ts',
    ];
    const r = await run(
      { base: failedWith(REAL.snapshot), head: passed },
      {},
      watch,
    );
    expect(r.exitCode).toBe(0);
    expect(seen.base?.[TEST]).toContain('totals');
    expect(
      seen.base?.['apps/api/src/__snapshots__/orders.spec.ts.snap'],
    ).toContain('"new"');
    expect(seen.base?.['apps/api/src/fixtures/order.json']).toBe('{"v":2}\n');
    // F-002: a fixture the change deleted is gone at base too.
    expect(seen.base?.['apps/api/src/fixtures/legacy.json']).toBeNull();
    // The production fix stays at HEAD only.
    expect(seen.base?.['apps/api/src/orders.ts']).toContain('=> 0');
    expect(seen.head?.['apps/api/src/orders.ts']).toContain('=> 1');
  });

  it('copies changed mocks, test helpers and setup files to base (F-012)', async () => {
    const helpers = [
      'apps/api/src/__mocks__/db.ts',
      'apps/api/src/orders.test-helpers.ts',
      'apps/api/test/test-utils.ts',
      'apps/api/vitest.setup.ts',
    ];
    // At base with the old content; the change updates each of them.
    for (const f of helpers) repo.write(f, 'export const v = 1;\n');
    repo.git('add', '--', ...helpers);
    repo.git('commit', '-q', '-m', 'helpers', '--', ...helpers);
    repo.git(
      'update-ref',
      'refs/remotes/origin/main',
      repo.git('rev-parse', 'HEAD').trim(),
    );
    for (const f of helpers) repo.write(f, 'export const v = 2;\n');
    const r = await run({ base: failedWith(REAL.chai), head: passed }, {}, [
      ...helpers,
      'apps/api/src/orders.ts',
    ]);
    expect(r.exitCode).toBe(0);
    for (const f of helpers) {
      expect(seen.base?.[f]).toBe('export const v = 2;\n');
    }
    // The production fix still stays at HEAD only.
    expect(seen.base?.['apps/api/src/orders.ts']).toContain('=> 0');
  });

  it('copies changed helpers under the workspace test/ dir and testing/ dirs, never a src/**/test/ module (F-037 r4)', async () => {
    const helpers = [
      'apps/api/test/utils/order-factory.ts',
      'apps/api/test/utils/vitest-unit-setup.ts',
      'apps/api/src/testing/in-memory-orders.ts',
    ];
    // A production module that only happens to be named `test`.
    const production = 'apps/api/src/test/test-entity.ts';
    for (const f of [...helpers, production]) {
      repo.write(f, 'export const v = 1;\n');
    }
    repo.git('add', '--', ...helpers, production);
    repo.git('commit', '-q', '-m', 'helpers', '--', ...helpers, production);
    repo.git(
      'update-ref',
      'refs/remotes/origin/main',
      repo.git('rev-parse', 'HEAD').trim(),
    );
    for (const f of [...helpers, production]) {
      repo.write(f, 'export const v = 2;\n');
    }
    const r = await run({ base: failedWith(REAL.chai), head: passed }, {}, [
      ...helpers,
      production,
    ]);
    expect(r.exitCode).toBe(0);
    for (const f of helpers) {
      expect(seen.base?.[f]).toBe('export const v = 2;\n');
    }
    expect(seen.base?.[production]).toBe('export const v = 1;\n');
  });

  it('removes a renamed fixture from its old path at base (F-002)', async () => {
    repo.git(
      'mv',
      'apps/api/src/fixtures/legacy.json',
      'apps/api/src/fixtures/renamed.json',
    );
    const watch = [
      'apps/api/src/fixtures/legacy.json',
      'apps/api/src/fixtures/renamed.json',
    ];
    expect(
      (await run({ base: failedWith(REAL.chai), head: passed }, {}, watch))
        .exitCode,
    ).toBe(0);
    expect(seen.base?.['apps/api/src/fixtures/legacy.json']).toBeNull();
    expect(seen.base?.['apps/api/src/fixtures/renamed.json']).toBe(
      '{"legacy":true}\n',
    );
  });

  it('exits 2, and writes nothing outside, when a test-side path crosses a directory symlink committed at base (F-049)', async () => {
    const outside = fs.mkdtempSync(
      path.join(fs.realpathSync(os.tmpdir()), 'fob-outside-'),
    );
    try {
      fs.writeFileSync(path.join(outside, 'x.json'), 'precious\n');
      const link = path.join(repo.root, 'apps/api/src/__fixtures__');
      fs.symlinkSync(outside, link, 'dir');
      repo.git('add', '--', 'apps/api/src/__fixtures__');
      repo.git('commit', '-q', '-m', 'link', '--', 'apps/api/src/__fixtures__');
      repo.git(
        'update-ref',
        'refs/remotes/origin/main',
        repo.git('rev-parse', 'HEAD').trim(),
      );
      // The change turns the link into a real directory with a fixture.
      fs.rmSync(link);
      repo.write('apps/api/src/__fixtures__/x.json', '{"new":true}\n');
      repo.git('add', '-A', '--', 'apps/api/src/__fixtures__');
      const r = await ok();
      expect(r.exitCode).toBe(2);
      expect(r.stderr).toContain(
        'test-side path escapes the base worktree: apps/api/src/__fixtures__/x.json',
      );
      expect(fs.readFileSync(path.join(outside, 'x.json'), 'utf8')).toBe(
        'precious\n',
      );
      expect(calls).toHaveLength(0);
      expect(worktrees()).toHaveLength(1);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("runs the workspace's vitest directly with both reporters and the absolute test path, never test:unit", async () => {
    await ok();
    expect(calls).toHaveLength(2);
    for (const c of calls) {
      expect(c.argv[0]).toBe(path.join(repo.root, 'node_modules/.bin/vitest'));
      expect(c.argv.slice(1, 4)).toEqual([
        'run',
        '--config',
        'vitest.config.ts',
      ]);
      expect(c.argv).toContain('--reporter=default');
      expect(c.argv).toContain('--reporter=json');
      expect(c.argv.join(' ')).not.toContain('test:unit');
    }
    const [base, head] = calls;
    expect(base?.cwd.endsWith(path.join('base', 'apps', 'api'))).toBe(true);
    expect(base?.argv.at(-1)).toBe(
      path.join(path.resolve(base?.cwd ?? '', '../..'), TEST),
    );
    expect(head?.cwd).toBe(path.join(repo.root, 'apps/api'));
    expect(head?.argv.at(-1)).toBe(path.join(repo.root, TEST));
    expect(builds).toEqual([
      [
        path.join(repo.root, 'node_modules/.bin/turbo'),
        'run',
        'build',
        '--filter=@acme/api^...',
      ],
    ]);
  });

  it("symlinks the checkout's node_modules into the base worktree (F-008)", async () => {
    await ok();
    expect(nodeModulesLink.base).toBe(path.join(repo.root, 'node_modules'));
    expect(nodeModulesLink.head).toBeNull();
  });

  it('runs no checkout hook while creating the base worktree (F-019)', async () => {
    const marker = path.join(
      repo.root,
      '..',
      `${path.basename(repo.root)}-hook-ran`,
    );
    repo.write('.git/hooks/post-checkout', `#!/bin/sh\ntouch '${marker}'\n`);
    fs.chmodSync(path.join(repo.root, '.git/hooks/post-checkout'), 0o755);
    try {
      expect((await ok()).exitCode).toBe(0);
      expect(fs.existsSync(marker)).toBe(false);
    } finally {
      fs.rmSync(marker, { force: true });
    }
  });

  it('sweeps a base worktree left by a killed run, and keeps a live one (F-004)', async () => {
    const make = (pid: string) => {
      const owner = fs.mkdtempSync(
        path.join(fs.realpathSync(os.tmpdir()), 'levr-fails-on-base-'),
      );
      fs.writeFileSync(path.join(owner, 'owner.pid'), pid);
      repo.git('worktree', 'add', '--detach', path.join(owner, 'base'), 'HEAD');
      return owner;
    };
    const dead = make('999999999');
    const live = make(String(process.pid));
    try {
      expect(worktrees()).toHaveLength(3);
      expect((await ok()).exitCode).toBe(0);
      expect(fs.existsSync(dead)).toBe(false);
      expect(fs.existsSync(path.join(live, 'base'))).toBe(true);
      expect(worktrees()).toHaveLength(2);
    } finally {
      repo.git('worktree', 'remove', '--force', path.join(live, 'base'));
      fs.rmSync(live, { recursive: true, force: true });
    }
  });

  it('a stale leftover whose removal throws still loses its temp dir, and never changes the verdict (gate G12)', async () => {
    // Canonical: git records a worktree by its realpath, and the sweep removes
    // the path `git worktree list` prints. On macOS os.tmpdir() is under the
    // /var -> /private/var symlink, so an uncanonical `stale` never matches
    // the remove call the fake must make throw (internal).
    const owner = fs.mkdtempSync(
      path.join(fs.realpathSync(os.tmpdir()), 'levr-fails-on-base-'),
    );
    fs.writeFileSync(path.join(owner, 'owner.pid'), '999999999');
    const stale = path.join(owner, 'base');
    repo.git('worktree', 'add', '--detach', stale, 'HEAD');
    const git: GitRunner = (args, cwd) => {
      if (
        args[0] === 'worktree' &&
        args[1] === 'remove' &&
        args.at(-1) === stale
      ) {
        throw new Error('EBUSY: stale tree locked');
      }
      return runGit(args, cwd);
    };
    const warnings: string[] = [];
    try {
      const r = await run(
        { base: failedWith(REAL.chai), head: passed },
        {},
        [],
        {
          git,
          warn: (m) => warnings.push(m),
        },
      );
      expect(r.exitCode).toBe(0);
      expect(warnings.join('')).toContain(
        'could not remove the stale base worktree',
      );
      expect(fs.existsSync(owner)).toBe(false);
    } finally {
      fs.rmSync(owner, { recursive: true, force: true });
      repo.git('worktree', 'prune');
    }
  });

  it('sweeps only its own dead base worktrees (F-018)', async () => {
    const made: string[] = [];
    const make = (dirName: string, leaf: string, pid: string | null) => {
      const owner = fs.mkdtempSync(
        path.join(fs.realpathSync(os.tmpdir()), dirName),
      );
      made.push(owner);
      if (pid !== null) fs.writeFileSync(path.join(owner, 'owner.pid'), pid);
      repo.git('worktree', 'add', '--detach', path.join(owner, leaf), 'HEAD');
      return path.join(owner, leaf);
    };
    // Someone else's worktree that happens to be called base.
    const foreign = make('my-wt-', 'base', '999999999');
    // Our prefix, but not the base leaf.
    const otherLeaf = make('levr-fails-on-base-', 'other', '999999999');
    // pid 1 is alive whoever runs the sweep (EPERM as a user, success as
    // root): a tree whose owner is alive is never swept.
    const eperm = make('levr-fails-on-base-', 'base', '1');
    // No owner.pid, or an unreadable one: every run writes it before
    // `worktree add`, so the tree is not ours: kept.
    const noPid = make('levr-fails-on-base-', 'base', null);
    const garbled = make('levr-fails-on-base-', 'base', 'not-a-pid');
    // Our prefix and leaf with a dead owner, but not directly in the temp
    // dir: never ours, kept (F-005 r3).
    const nest = fs.mkdtempSync(
      path.join(fs.realpathSync(os.tmpdir()), 'fob-nest-'),
    );
    made.push(nest);
    const nestedOwner = path.join(nest, 'levr-fails-on-base-x');
    fs.mkdirSync(nestedOwner);
    fs.writeFileSync(path.join(nestedOwner, 'owner.pid'), '999999999');
    const nested = path.join(nestedOwner, 'base');
    repo.git('worktree', 'add', '--detach', nested, 'HEAD');
    // The positive control: ours, in the temp dir, dead owner: swept.
    const dead = make('levr-fails-on-base-', 'base', '999999999');
    try {
      expect(worktrees()).toHaveLength(8);
      expect((await ok()).exitCode).toBe(0);
      expect(fs.existsSync(foreign)).toBe(true);
      expect(fs.existsSync(otherLeaf)).toBe(true);
      expect(fs.existsSync(eperm)).toBe(true);
      expect(fs.existsSync(noPid)).toBe(true);
      expect(fs.existsSync(garbled)).toBe(true);
      expect(fs.existsSync(nested)).toBe(true);
      expect(fs.existsSync(dead)).toBe(false);
    } finally {
      for (const tree of [foreign, otherLeaf, eperm, noPid, garbled, nested]) {
        if (fs.existsSync(tree)) {
          repo.git('worktree', 'remove', '--force', tree);
        }
      }
      for (const owner of made)
        fs.rmSync(owner, { recursive: true, force: true });
      repo.git('worktree', 'prune');
    }
  });

  it('keeps the registration of another worktree whose directory is unreachable right now (F-034)', async () => {
    // Canonical, so `tree` is spelled as `git worktree list` prints it (its
    // realpath; /var is /private/var on macOS) (internal).
    const parent = fs.mkdtempSync(
      path.join(fs.realpathSync(os.tmpdir()), 'fob-unmounted-'),
    );
    const tree = path.join(parent, 'wt');
    const away = path.join(parent, 'wt-away');
    repo.git('worktree', 'add', '--detach', tree, 'HEAD');
    // An unmounted drive: the directory is not there during the run.
    fs.renameSync(tree, away);
    try {
      expect(worktrees()).toHaveLength(2);
      expect((await ok()).exitCode).toBe(0);
      expect(worktrees()).toContain(`worktree ${tree}`);
    } finally {
      if (fs.existsSync(away)) fs.renameSync(away, tree);
      repo.git('worktree', 'remove', '--force', tree);
      fs.rmSync(parent, { recursive: true, force: true });
    }
  });

  it('removes its own worktree by hand and warns when git worktree remove fails (F-034)', async () => {
    const warnings: string[] = [];
    const git: GitRunner = (args, cwd) =>
      args[0] === 'worktree' && args[1] === 'remove'
        ? { code: 128, stdout: '', stderr: 'fatal: boom' }
        : runGit(args, cwd);
    const r = await run({ base: failedWith(REAL.chai), head: passed }, {}, [], {
      git,
      warn: (m) => warnings.push(m),
    });
    expect(r.exitCode).toBe(0);
    expect(worktrees()).toHaveLength(1);
    expect(warnings.join('')).toContain('git worktree remove');
    expect(warnings.join('')).toContain('fatal: boom');
  });

  it('keeps production files at base when the change renames or deletes them (F-021)', async () => {
    repo.git('mv', 'apps/api/src/orders.ts', 'apps/api/src/order-total.ts');
    fs.rmSync(path.join(repo.root, 'packages/other/src/index.ts'));
    const watch = [
      'apps/api/src/orders.ts',
      'apps/api/src/order-total.ts',
      'packages/other/src/index.ts',
    ];
    expect(
      (await run({ base: failedWith(REAL.chai), head: passed }, {}, watch))
        .exitCode,
    ).toBe(0);
    expect(seen.base?.['apps/api/src/orders.ts']).toContain('=> 0');
    expect(seen.base?.['apps/api/src/order-total.ts']).toBeNull();
    expect(seen.base?.['packages/other/src/index.ts']).toContain('o = 1');
  });

  it("links every ancestor's node_modules down to a nested workspace (F-011)", async () => {
    repo.write('apps/api/node_modules/.keep', '');
    repo.write('apps/node_modules/.keep', '');
    expect((await ok()).exitCode).toBe(0);
    expect(nodeModulesLink.base).toBe(path.join(repo.root, 'node_modules'));
    expect(nestedLinks.base).toEqual([
      path.join(repo.root, 'apps/node_modules'),
      path.join(repo.root, 'apps/api/node_modules'),
    ]);
  });

  it('links the node_modules of every workspace the test depends on, and only those (F-024)', async () => {
    repo.write('packages/lib/node_modules/.keep', '');
    repo.write('packages/other/node_modules/.keep', '');
    const sides = { base: failedWith(REAL.chai), head: passed };
    const inner = fakeVitest(sides, []);
    const links: Record<string, string | null> = {};
    const r = await run(sides, {}, [], {
      test: (argv, cwd, options) => {
        if (cwd.includes('levr-fails-on-base-')) {
          const tree = path.resolve(cwd, '../..');
          for (const ws of ['packages/lib', 'packages/other']) {
            const link = path.join(tree, ws, 'node_modules');
            links[ws] =
              fs.existsSync(link) && fs.lstatSync(link).isSymbolicLink()
                ? fs.readlinkSync(link)
                : null;
          }
        }
        return inner(argv, cwd, options);
      },
    });
    expect(r.exitCode).toBe(0);
    expect(links['packages/lib']).toBe(
      path.join(repo.root, 'packages/lib/node_modules'),
    );
    expect(links['packages/other']).toBeNull();
  });

  it('resolves --test and --workspace from the current directory (F-003)', async () => {
    const r = await executeFailsOnBase(
      { test: 'src/orders.spec.ts', workspace: '.', base: '' },
      path.join(repo.root, 'apps/api'),
      {
        scopeOptions: { ciTargetBranch: '' },
        build: okBuild,
        test: fakeVitest({ base: failedWith(REAL.chai), head: passed }),
        configLoader: loads(),
        platform: 'linux',
      },
    );
    expect(r.stderr).toBe('');
    expect(r.exitCode).toBe(0);
    expect(calls[1]?.cwd).toBe(path.join(repo.root, 'apps/api'));
  });

  it('prefers vitest.config.unit.ts and accepts an explicit --workspace', async () => {
    // At base already: a config the change adds is a config change (F-003 r4).
    const unit = 'apps/api/vitest.config.unit.ts';
    repo.write(unit, 'export default {};\n');
    repo.git('add', '--', unit);
    repo.git('commit', '-q', '-m', 'unit config', '--', unit);
    repo.git(
      'update-ref',
      'refs/remotes/origin/main',
      repo.git('rev-parse', 'HEAD').trim(),
    );
    const r = await run(
      { base: failedWith(REAL.chai), head: passed },
      { workspace: 'apps/api' },
    );
    expect(r.exitCode).toBe(0);
    expect(calls[0]?.argv[3]).toBe('vitest.config.unit.ts');
  });

  it('skips the dependency build for a workspace with no workspace: dependencies', async () => {
    repo.write(
      'apps/api/package.json',
      JSON.stringify({ name: '@acme/api', dependencies: { zod: '^3.0.0' } }),
    );
    expect((await ok()).exitCode).toBe(0);
    expect(builds).toEqual([]);
  });
});

describe('executeFailsOnBase — changes to the test configuration (F-003 r4)', () => {
  it('exits 2, never 0, when the change updates the vitest config the test runs with', async () => {
    repo.write(
      'apps/api/vitest.config.ts',
      "export default { test: { setupFiles: ['./fixed-setup.ts'] } };\n",
    );
    const r = await ok();
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain(
      'the change updates the test configuration apps/api/vitest.config.ts',
    );
    expect(calls).toHaveLength(0);
    expect(worktrees()).toHaveLength(1);
  });

  it('refuses a config above the workspace or beside the one it runs with, and ignores other workspaces (gate G12)', () => {
    const scope = (...paths: string[]) => ({
      root: repo.root,
      files: paths.map((p) => ({
        path: p,
        status: 'modified' as const,
        addedLines: [],
        binary: false,
        untracked: false,
      })),
    });
    const api = path.join(repo.root, 'apps/api');
    expect(
      testConfigChange(scope('vitest.workspace.ts'), api, 'vitest.config.ts'),
    ).toBe('vitest.workspace.ts');
    expect(
      testConfigChange(scope('apps/vite.config.ts'), api, 'vitest.config.ts'),
    ).toBe('apps/vite.config.ts');
    // In the workspace itself: the selected config may import or merge it.
    expect(
      testConfigChange(
        scope('apps/api/vite.config.ts'),
        api,
        'vitest.config.ts',
      ),
    ).toBe('apps/api/vite.config.ts');
    expect(
      testConfigChange(
        scope('apps/api/vitest.config.e2e.ts'),
        api,
        'vitest.config.ts',
      ),
    ).toBe('apps/api/vitest.config.e2e.ts');
    // A workspace at the repository root: its own directory is '.'.
    expect(
      testConfigChange(scope('vite.config.ts'), repo.root, 'vitest.config.ts'),
    ).toBe('vite.config.ts');
    expect(
      testConfigChange(
        scope('packages/lib/vitest.config.ts', 'apps/api/src/vite.config.ts'),
        api,
        'vitest.config.ts',
      ),
    ).toBeNull();
  });
});

/** A config loader that reports these repository-relative files. */
const loads =
  (...files: string[]): ProcessRunner =>
  () => ({
    code: 0,
    stdout: JSON.stringify(files.map((f) => path.join(repo.root, f))),
    stderr: '',
    missing: false,
  });

describe('executeFailsOnBase — the files the vitest config loads (gate G12)', () => {
  it('exits 2, never 0, when the change updates a module the config loads', async () => {
    repo.write('apps/api/config/vite.base.ts', 'export default { a: 1 };\n');
    const r = await run({ base: failedWith(REAL.chai), head: passed }, {}, [], {
      configLoader: loads(
        'apps/api/vitest.config.ts',
        'apps/api/config/vite.base.ts',
      ),
    });
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain(
      'the change updates the test configuration apps/api/config/vite.base.ts',
    );
    expect(calls).toHaveLength(0);
  });

  it('exits 2 for a change to a test-side file the config loads too', async () => {
    repo.write('apps/api/test/utils/isolation.ts', 'export const iso = 2;\n');
    const r = await run({ base: failedWith(REAL.chai), head: passed }, {}, [], {
      configLoader: loads(
        'apps/api/vitest.config.ts',
        'apps/api/test/utils/isolation.ts',
      ),
    });
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain(
      'the change updates the test configuration apps/api/test/utils/isolation.ts',
    );
  });

  it.each([
    [
      'vite cannot load the config',
      { code: 1, stdout: '', stderr: 'SyntaxError: bad config' },
      'could not list the files the vitest config apps/api/vitest.config.ts loads (exit 1)',
    ],
    [
      'vite prints no list',
      { code: 0, stdout: 'warming up', stderr: '' },
      'vite listed no dependencies',
    ],
    [
      'vite times out',
      { code: 1, stdout: '', stderr: '', timedOut: true },
      'loads (timed out)',
    ],
  ])('exits 2 when %s', async (_name, result, message) => {
    const r = await run({ base: failedWith(REAL.chai), head: passed }, {}, [], {
      configLoader: () => ({ missing: false, ...result }),
    });
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain(message);
    expect(calls).toHaveLength(0);
  });

  it("asks the workspace's real vite, which sees imports no text scan reads", async () => {
    // A unicode escape in the specifier, behind a comment, naming a .ts by
    // its .js name: only a real module loader resolves it.
    fs.symlinkSync(
      path.dirname(createRequire(import.meta.url).resolve('vite/package.json')),
      path.join(repo.root, 'node_modules/vite'),
      'dir',
    );
    repo.write(
      'apps/api/vitest.config.ts',
      "import { shared } from /* cfg */ './shared\\u002econfig.js';\nexport default { test: shared };\n",
    );
    repo.write('apps/api/shared.config.ts', 'export const shared = {};\n');
    expect(
      await configDependencies(
        // The default loader: node + the workspace's vite.
        (argv, cwd) => {
          const r = spawnSync(argv[0] ?? '', argv.slice(1), {
            cwd,
            encoding: 'utf8',
          });
          return {
            code: r.status ?? 1,
            stdout: r.stdout,
            stderr: r.stderr,
            missing: false,
          };
        },
        repo.root,
        path.join(repo.root, 'apps/api'),
        'vitest.config.ts',
        { timeoutMs: 60_000, signal: new AbortController().signal },
      ),
    ).toEqual(
      new Set(['apps/api/shared.config.ts', 'apps/api/vitest.config.ts']),
    );
    repo.git('add', '-A');
    repo.git('commit', '-qm', 'shared config');
    repo.git('branch', '-f', 'main');
    change();
    repo.write(
      'apps/api/shared.config.ts',
      'export const shared = { globals: true };\n',
    );
    const r = await run({ base: failedWith(REAL.chai), head: passed }, {}, [], {
      configLoader: undefined,
    });
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain(
      'the change updates the test configuration apps/api/shared.config.ts',
    );
  });
});

describe('executeFailsOnBase — cleanup never masks the verdict (gate G12)', () => {
  it('keeps the verdict and removes the temp dir when removing the base worktree throws', async () => {
    const warnings: string[] = [];
    let threw = false;
    const git: GitRunner = (args, cwd) => {
      if (args[0] === 'worktree' && args[1] === 'remove') {
        threw = true;
        throw new Error('EBUSY: worktree locked');
      }
      return runGit(args, cwd);
    };
    const r = await run({ base: failedWith(REAL.chai), head: passed }, {}, [], {
      git,
      warn: (m) => warnings.push(m),
    });
    expect(threw).toBe(true);
    expect(r.exitCode).toBe(0);
    expect(warnings.join('')).toContain('could not remove the base worktree');
    // The temp dir holding the base tree is gone all the same.
    const baseCwd = calls[0]?.cwd ?? '';
    const tmp = baseCwd.slice(0, baseCwd.indexOf('/base/'));
    expect(path.basename(tmp)).toMatch(/^levr-fails-on-base-/);
    expect(fs.existsSync(tmp)).toBe(false);
    // Clean up the registration the throwing git left behind.
    repo.git('worktree', 'prune');
  });

  it('asks git to remove the base tree a failed git worktree add left behind', async () => {
    let added = '';
    const removed: string[] = [];
    const git: GitRunner = (args, cwd) => {
      if (args.includes('worktree') && args.includes('add')) {
        added = args[args.indexOf('--detach') + 1] ?? '';
        fs.mkdirSync(path.join(added, 'partial'), { recursive: true });
        return { code: 128, stdout: '', stderr: 'fatal: checkout failed' };
      }
      if (args[0] === 'worktree' && args[1] === 'remove') {
        removed.push(args.at(-1) ?? '');
      }
      return runGit(args, cwd);
    };
    const r = await run({ base: failedWith(REAL.chai), head: passed }, {}, [], {
      git,
      warn: () => undefined,
    });
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('git worktree add failed (exit 128)');
    // Its registration may exist too: git is asked to drop it, then the dir goes.
    expect(removed).toEqual([added]);
    expect(fs.existsSync(added)).toBe(false);
  });

  it('drops the registration a failed git worktree add left without a directory', async () => {
    let added = '';
    const git: GitRunner = (args, cwd) => {
      if (args.includes('worktree') && args.includes('add')) {
        added = args[args.indexOf('--detach') + 1] ?? '';
        // Register it for real, then lose the directory: git's half-way state.
        const r = runGit(args, cwd);
        expect(r.code).toBe(0);
        fs.rmSync(added, { recursive: true, force: true });
        return { code: 128, stdout: '', stderr: 'fatal: checkout failed' };
      }
      return runGit(args, cwd);
    };
    const r = await run({ base: failedWith(REAL.chai), head: passed }, {}, [], {
      git,
      warn: () => undefined,
    });
    expect(r.exitCode).toBe(2);
    expect(worktrees()).toHaveLength(1);
  });

  it('reports a registration it could not remove, never "removed it by hand" (gate G12)', async () => {
    const admin = path.join(repo.root, '.git', 'worktrees');
    const git: GitRunner = (args, cwd) => {
      if (args[0] === 'worktree' && args[1] === 'remove') {
        // git cannot remove it, and its admin entry cannot be deleted either.
        rmFailure.under = admin;
        return { code: 1, stdout: '', stderr: 'fatal: locked' };
      }
      return runGit(args, cwd);
    };
    const warnings: string[] = [];
    try {
      const r = await run(
        { base: failedWith(REAL.chai), head: passed },
        {},
        [],
        {
          git,
          warn: (m) => warnings.push(m),
        },
      );
      expect(r.exitCode).toBe(0);
      expect(warnings.join('')).toContain('could not remove the base worktree');
      expect(warnings.join('')).not.toContain('removed it by hand');
    } finally {
      rmFailure.under = null;
      repo.git('worktree', 'prune');
    }
  });

  it('still removes the temp dir when warn throws while reporting a failed removal', async () => {
    const git: GitRunner = (args, cwd) => {
      if (args[0] === 'worktree' && args[1] === 'remove') {
        throw new Error('EBUSY: worktree locked');
      }
      return runGit(args, cwd);
    };
    const r = await run({ base: failedWith(REAL.chai), head: passed }, {}, [], {
      git,
      warn: () => {
        throw new Error('stderr closed');
      },
    });
    expect(r.exitCode).toBe(0);
    const baseCwd = calls[0]?.cwd ?? '';
    const tmp = baseCwd.slice(0, baseCwd.indexOf('/base/'));
    expect(path.basename(tmp)).toMatch(/^levr-fails-on-base-/);
    expect(fs.existsSync(tmp)).toBe(false);
    repo.git('worktree', 'prune');
  });
});

describe('executeFailsOnBase — changes in other workspaces', () => {
  it('exits 2 when a workspace the test depends on changes', async () => {
    repo.write('packages/lib/src/index.ts', 'export const lib = 2;\n');
    const r = await ok();
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('change spans workspaces; base not isolable');
    expect(r.stderr).toContain('packages/lib/src/index.ts');
    expect(calls).toHaveLength(0);
  });

  it('exits 2 for a non-Markdown change in help content the test depends on (F-003)', async () => {
    repo.write(
      'packages/help-content/package.json',
      JSON.stringify({ name: '@acme/help-content' }),
    );
    repo.write('packages/help-content/src/index.ts', 'export const h = 1;\n');
    repo.write(
      'apps/api/package.json',
      JSON.stringify({
        name: '@acme/api',
        dependencies: { '@acme/help-content': 'workspace:*' },
      }),
    );
    // Make help content part of the base, then change only its code.
    repo.git('update-ref', 'refs/remotes/origin/main', repo.commit('help'));
    repo.write('packages/help-content/src/index.ts', 'export const h = 2;\n');
    const r = await ok();
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('packages/help-content/src/index.ts');
  });

  it('exits 2 when the change moves a file out of a workspace the test depends on (F-001)', async () => {
    repo.git('mv', 'packages/lib/src/index.ts', 'apps/api/src/lib-index.ts');
    const r = await ok();
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain(
      'change spans workspaces; base not isolable: packages/lib/src/index.ts',
    );
  });

  it('counts a sibling linked by a plain range (npm, Yarn classic) as a dependency (F-008)', async () => {
    repo.write(
      'apps/api/package.json',
      JSON.stringify({
        name: '@acme/api',
        dependencies: { '@acme/lib': '^1.0.0', zod: '^3.0.0' },
      }),
    );
    repo.write('packages/lib/src/index.ts', 'export const lib = 2;\n');
    const r = await ok();
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('packages/lib/src/index.ts');
  });

  it('exits 2 when a workspace package.json is not valid JSON, never drops the workspace (F-022)', async () => {
    repo.write(
      'apps/api/package.json',
      JSON.stringify({
        name: '@acme/api',
        dependencies: { '@acme/lib': '^1.0.0', zod: '^3.0.0' },
      }),
    );
    repo.write('packages/lib/package.json', '{ "name": "@acme/lib",');
    repo.write('packages/lib/src/index.ts', 'export const lib = 2;\n');
    const r = await ok();
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('packages/lib/package.json is not valid JSON');
    expect(calls).toHaveLength(0);
  });

  it('refuses a workspaces entry that is not a string (F-022)', () => {
    repo.write(
      'package.json',
      JSON.stringify({ name: 'root', workspaces: ['apps/*', 42] }),
    );
    expect(() => listWorkspaces(repo.root)).toThrow(
      'the workspaces pattern 42 is not a string',
    );
  });

  it('reaches workspace: dependencies transitively, and only those', () => {
    repo.write(
      'packages/lib/package.json',
      JSON.stringify({
        name: '@acme/lib',
        dependencies: { '@acme/other': 'workspace:^' },
      }),
    );
    const reach = reachableWorkspaces(
      path.join(repo.root, 'apps/api'),
      listWorkspaces(repo.root),
    );
    expect([...reach].map((d) => path.relative(repo.root, d)).sort()).toEqual([
      'packages/lib',
      'packages/other',
    ]);
    expect(
      crossWorkspaceChange(
        {
          root: repo.root,
          files: [
            {
              path: 'packages/other/src/index.ts',
              status: 'modified',
              addedLines: [1],
              binary: false,
              untracked: false,
            },
          ],
        },
        reach,
      ),
    ).toBe('packages/other/src/index.ts');
  });

  it('still judges a change to an unrelated workspace', async () => {
    repo.write('packages/other/src/index.ts', 'export const o = 2;\n');
    const r = await ok();
    expect(r.stderr).toBe('');
    expect(r.exitCode).toBe(0);
  });

  it.each([
    ['packages/lib/README.md', '# lib, documented\n'],
    ['packages/lib/docs/guide.mdx', '# guide\n'],
  ])(
    'still judges a Markdown change %s inside a workspace the test depends on (F-011)',
    async (file, content) => {
      repo.write(file, content);
      const r = await ok();
      expect(r.stderr).toBe('');
      expect(r.exitCode).toBe(0);
    },
  );
});

describe('executeFailsOnBase — real processes', () => {
  /**
   * A fake vitest that starts a grandchild (as vitest starts workers), records
   * the grandchild's pid and waits: only killing the whole process group
   * ends the grandchild.
   */
  function sleepingVitest(): string {
    const pidFile = path.join(
      repo.root,
      '..',
      `${path.basename(repo.root)}.pid`,
    );
    repo.write(
      'node_modules/.bin/vitest',
      `#!/bin/sh\nsleep 30 &\necho $! > '${pidFile}.tmp'\nmv '${pidFile}.tmp' '${pidFile}'\nwait\n`,
    );
    fs.chmodSync(path.join(repo.root, 'node_modules/.bin/vitest'), 0o755);
    return pidFile;
  }

  /**
   * Polled (internal): the command sends the group SIGKILL and settles when
   * the group's leader exits, but on a loaded machine another member can take
   * a moment longer to die and be reaped.
   */
  async function expectGone(pidFile: string): Promise<void> {
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    fs.rmSync(pidFile, { force: true });
    expect(pid).toBeGreaterThan(0);
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), {
      timeout: 2000,
      interval: 20,
    });
  }

  it.each(['SIGINT', 'SIGTERM'] as const)(
    'on %s kills the runner, removes the worktree and exits 2 (F-005)',
    async (sig) => {
      const pidFile = sleepingVitest();
      const started = Date.now();
      const pending = run({ base: passed, head: passed }, {}, [], {
        test: undefined,
      });
      while (!fs.existsSync(pidFile) && Date.now() - started < 10_000) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      process.emit(sig);
      const r = await pending;
      expect(r.exitCode).toBe(2);
      expect(r.stderr).toContain('interrupted at base');
      expect(Date.now() - started).toBeLessThan(15_000);
      expect(worktrees()).toHaveLength(1);
      await expectGone(pidFile);
      expect(process.listenerCount(sig)).toBe(0);
    },
    20_000,
  );

  it('settles on a timeout even when a process outside the group holds the output pipe (F-025 r4)', async () => {
    // The runner starts a process in its own session that inherits stdout,
    // then waits: killing the group leaves that process holding the pipe.
    const escapedPidFile = path.join(
      repo.root,
      '..',
      `${path.basename(repo.root)}.escaped.pid`,
    );
    const spawnEscaped = [
      "const c = require('node:child_process').spawn('sleep', ['30'],",
      "{ detached: true, stdio: ['ignore', 'inherit', 'inherit'] });",
      "require('node:fs').writeFileSync(process.argv[1], String(c.pid));",
      'c.unref();',
    ].join(' ');
    repo.write(
      'node_modules/.bin/vitest',
      `#!/bin/sh\n'${process.execPath}' -e "${spawnEscaped}" '${escapedPidFile}'\nsleep 30 &\nwait\n`,
    );
    fs.chmodSync(path.join(repo.root, 'node_modules/.bin/vitest'), 0o755);
    const started = Date.now();
    try {
      const r = await run({ base: passed, head: passed }, {}, [], {
        test: undefined,
        // Covers the worktree setup and the start of the escaped process.
        budgetMs: 4000,
      });
      expect(fs.existsSync(escapedPidFile)).toBe(true);
      expect(r.exitCode).toBe(2);
      expect(r.stderr).toContain('timed out at base');
      expect(Date.now() - started).toBeLessThan(10_000);
      expect(worktrees()).toHaveLength(1);
    } finally {
      try {
        process.kill(
          Number(fs.readFileSync(escapedPidFile, 'utf8')),
          'SIGKILL',
        );
      } catch {
        // Never started, or already gone.
      }
      fs.rmSync(escapedPidFile, { force: true });
    }
  }, 20_000);

  it('when the time budget runs out kills the runner and exits 2 (F-024)', async () => {
    const pidFile = sleepingVitest();
    const r = await run({ base: passed, head: passed }, {}, [], {
      test: undefined,
      // Covers the worktree setup too, which takes over 1 s on a loaded machine.
      budgetMs: 4000,
    });
    expect(r.exitCode).toBe(2);
    expect(r.stderr).toContain('timed out at base');
    expect(worktrees()).toHaveLength(1);
    await expectGone(pidFile);
  }, 20_000);

  it.each([
    ['a config with no project name', 'export default {};\n'],
    [
      'named projects that extend the root config (F-001 r4)',
      `export default { test: { projects: [
  { extends: true, test: { name: 'unit', include: ['src/**/*.test.ts'], exclude: ['src/**/*.iso.test.ts'] } },
  { extends: true, test: { name: 'unit-isolated', include: ['src/**/*.iso.test.ts'] } },
] } };\n`,
    ],
  ])(
    'judges a real Vitest run with %s: only the named file, from its JSON report (F-019)',
    async (_label, vitestConfig) => {
      const real = new TempRepo('gates-fails-on-base-real-');
      try {
        const monorepoModules = path.resolve(
          import.meta.dirname,
          '../../../../../node_modules',
        );
        real.write('package.json', JSON.stringify({ name: 'solo' }));
        real.write('.gitignore', 'node_modules\n');
        real.write('vitest.config.ts', vitestConfig);
        real.write(
          'src/sum.ts',
          'export const sum = (a: number, b: number) => a - b;\n',
        );
        // Its relative path contains src/sum.test.ts, so vitest's filter
        // picks it too (F-005). It fails on both sides: only the --exclude
        // keeps it out of the run, else HEAD fails and the report holds it.
        real.write(
          'nested/src/sum.test.ts',
          "import { it, expect } from 'vitest';\nit('lookalike', () => expect(1).toBe(2));\n",
        );
        real.commitBase();
        fs.symlinkSync(
          monorepoModules,
          path.join(real.root, 'node_modules'),
          'dir',
        );
        real.write(
          'src/sum.ts',
          'export const sum = (a: number, b: number) => a + b;\n',
        );
        real.write(
          'src/sum.test.ts',
          "import { it, expect } from 'vitest';\nimport { sum } from './sum';\nit('adds', () => expect(sum(1, 2)).toBe(3));\nit.skip('later', () => {});\n",
        );
        const r = await executeFailsOnBase(
          { test: 'src/sum.test.ts', workspace: 'auto', base: '' },
          real.root,
          { scopeOptions: { ciTargetBranch: '' } },
        );
        expect(r.stderr).toBe('');
        expect(r.exitCode).toBe(0);
        expect(r.stdout).toContain('on 1 assertion(s) and passes at HEAD');
        expect(r.stdout).toContain('AssertionError: expected -1 to be 3');
      } finally {
        real.dispose();
      }
    },
    120_000,
  );
});

describe('gatesFailsOnBaseHandler (F-009 r3)', () => {
  const context = () => {
    const out: string[] = [];
    const err: string[] = [];
    const ctx = {
      process: {
        stdout: { write: (s: string) => out.push(s) },
        stderr: { write: (s: string) => err.push(s) },
        exitCode: undefined as number | undefined,
      },
    } as unknown as LocalContext & { process: { exitCode?: number } };
    return { ctx, out, err };
  };

  it('writes the outcome and sets the exit code', async () => {
    const { ctx, out, err } = context();
    await gatesFailsOnBaseHandler.call(ctx, {
      test: 'src/no-such-file.test.ts',
      workspace: 'auto',
      base: '',
    });
    expect(ctx.process.exitCode).toBe(2);
    expect(out).toEqual([]);
    expect(err.join('')).toContain(
      'test file not found at HEAD: src/no-such-file.test.ts',
    );
  });

  it('an empty --test is exit 2, never the default 0', async () => {
    const { ctx, err } = context();
    await gatesFailsOnBaseHandler.call(ctx, {
      test: ' ',
      workspace: 'auto',
      base: '',
    });
    expect(ctx.process.exitCode).toBe(2);
    expect(err.join('')).toContain('--test is required');
  });
});

describe('childEnv (F-027)', () => {
  it("drops git's per-process variables a hook exports, keeps the rest and adds CI", () => {
    const env = childEnv(
      {
        PATH: '/usr/bin',
        HOME: '/home/u',
        GIT_DIR: '/repo/.git/worktrees/wt',
        GIT_INDEX_FILE: '/repo/.git/worktrees/wt/index',
        GIT_WORK_TREE: '/repo',
        GIT_COMMON_DIR: '/repo/.git',
        GIT_PREFIX: 'apps/',
        GIT_CONFIG_PARAMETERS: "'core.bare'='true'",
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'core.hooksPath',
        GIT_CONFIG_VALUE_0: '/tmp',
        GIT_OBJECT_DIRECTORY: '/repo/.git/objects',
        GIT_ALTERNATE_OBJECT_DIRECTORIES: '/x',
        GIT_NAMESPACE: 'ns',
        GIT_EDITOR: 'vi',
      },
      { CI: 'true' },
    );
    expect(Object.keys(env).sort()).toEqual([
      'CI',
      'GIT_EDITOR',
      'HOME',
      'PATH',
    ]);
    expect(env['CI']).toBe('true');
  });
});

describe('isAssertionFailure', () => {
  it('reads only the first line, with colour codes stripped', () => {
    expect(
      isAssertionFailure('TypeError: boom\nAssertionError: not the first line'),
    ).toBe(false);
    expect(isAssertionFailure('\u001b[31mAssertionError\u001b[39m: x')).toBe(
      true,
    );
    expect(isAssertionFailure('Error: something else')).toBe(false);
    expect(isAssertionFailure('Error: expected a string')).toBe(false);
  });

  it('never counts a matcher-wrapped thrown error, whatever its class (F-006, F-024 r4)', () => {
    for (const message of Object.values(WRAPPED)) {
      expect(isAssertionFailure(message)).toBe(false);
    }
    expect(
      isAssertionFailure(
        'Error: promise rejected "ReferenceError: x is not defined" instead of resolving',
      ),
    ).toBe(false);
    // A wrapped assertion, and a TypeError inside a compared value, still count.
    expect(
      isAssertionFailure(
        'Error: promise rejected "AssertionError: expected 1 to be 2" instead of resolving',
      ),
    ).toBe(true);
    expect(
      isAssertionFailure(
        "AssertionError: expected 'TypeError: bad' to be 'ok' // Object.is equality",
      ),
    ).toBe(true);
  });
});
