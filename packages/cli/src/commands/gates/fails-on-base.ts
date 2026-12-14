import { buildCommand } from '@stricli/core';

export const gatesFailsOnBaseCommand = buildCommand({
  docs: {
    brief: 'Check a test fails at the merge base and passes at HEAD',
    fullDescription: `Run one test at the merge base and at HEAD, and pass only when it FAILS
at the merge base on an assertion and PASSES at HEAD: the test shows the
change. This is the command a fails_on_base gate runs.

The merge base is checked out into a temporary worktree (removed on every
path). The test, and any snapshot, fixture, mock, test helper or setup file
the change updated, are copied into it from the checkout (one the change
deleted is removed); production code never is. The workspace's own vitest
binary runs in CI mode with its unit config (vitest.config.unit.ts, else
vitest.config.ts) on both sides, on the named file only: other files
vitest's filter also picks for the absolute path (one whose path starts with
it, such as orders.spec.tsx, or whose relative path contains the test's, such
as nested/src/orders.spec.ts) are excluded. The workspace's dependencies on other workspaces are built once
at HEAD first (turbo run build --filter=<name>^...).

The base is, first match wins: --base (empty or 'auto' counts as not given);
the CI provider's PR target branch (e.g. GITHUB_BASE_REF); origin/HEAD.
--test and --workspace are relative to the current directory; --workspace
'auto' is the nearest directory above --test whose package.json has a name.

Exit code 0 when the test fails at the merge base on an assertion (expect,
node:assert, a custom matcher, a snapshot mismatch, .rejects/.resolves,
expect.assertions) and passes at HEAD; 1
when it passes at the merge base (does not discriminate), fails there only
with thrown errors such as a TypeError (also when a matcher such as
not.toThrow or .resolves reports it), or fails at HEAD; 2 when it cannot
judge: no merge base, the test missing, Windows, no vitest config, binary or
turbo, a failed dependency build, a collection or import error or no tests at
either side, a runner crash, the 13-minute time budget running out, an
interrupt, a change to a vitest or vite config in or above the test's
workspace or to a file that config loads (as vite reports it), or a change
to a workspace the test depends on.

Examples:
  levr gates fails-on-base --test apps/api/src/orders.spec.ts
  levr gates fails-on-base --test packages/core/src/x.test.ts --workspace packages/core --base origin/main`,
  },
  parameters: {
    flags: {
      test: {
        kind: 'parsed',
        parse: String,
        brief: 'The test file to judge, relative to the current directory',
        placeholder: 'path',
      },
      workspace: {
        kind: 'parsed',
        parse: String,
        brief:
          "Workspace directory that runs the test; 'auto' finds it from --test",
        placeholder: 'path',
        default: 'auto',
      },
      base: {
        kind: 'parsed',
        parse: String,
        brief: "Base ref to diff against; empty or 'auto' means auto-detect",
        placeholder: 'ref',
        default: '',
      },
    },
  },
  loader: async () => {
    const { gatesFailsOnBaseHandler } = await import('./failsOnBaseHandler.js');
    return gatesFailsOnBaseHandler;
  },
});
