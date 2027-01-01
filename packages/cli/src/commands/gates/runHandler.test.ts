import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';

interface ReportCall {
  path: { id: string };
  body: { results: Array<Record<string, unknown>> };
}

const sdk = vi.hoisted(() => ({
  issueFindAllV1: vi.fn(),
  issueGateVerificationVerifyGatesV1: vi.fn(),
  issueGateVerificationReportGateResultsV1: vi.fn(),
  issueGateVerificationGateStatusV1: vi.fn(),
  issueGateVerificationClaimGateAttemptV1: vi.fn(),
  issueGateVerificationReleaseGateClaimV1: vi.fn(),
  authGetSitesV1: vi.fn(),
  client: { setConfig: vi.fn(), getConfig: vi.fn(() => ({})) },
}));
vi.mock('@levr-one/sdk', () => sdk);
vi.mock('../../auth/resolve-token.js', () => ({
  resolveToken: vi.fn(() => Promise.resolve({ type: 'pat', token: 't' })),
}));
vi.mock('../../utils/sdk-client.js', () => ({ configureClient: vi.fn() }));
// Never the login of the person who runs the tests.
vi.mock('../../auth/credentials.js', () => ({
  readCredentials: () => null,
  writeCredentials: vi.fn(),
  deleteCredentials: vi.fn(),
}));

import type { LocalContext } from '../../context.js';
import { resolveToken } from '../../auth/resolve-token.js';
import { configureClient } from '../../utils/sdk-client.js';
import type { ResolvedAuth } from '../../types/auth-types.js';
import { NoPosixShellError, runLocalCommands } from './gate-runner.js';
import {
  exitCodeOf,
  foregroundExitOf,
  gatesRunDeps,
  gatesRunHandler,
  isAdvisoryUnconfiguredOutcome,
  withCiOutcomes,
} from './runHandler.js';
import {
  deps as ciDeps,
  inProgressGate,
  issuedGate,
  LINK as CI_LINK,
  OP as CI_OP,
  RULE as CI_RULE,
  status as ciStatus,
  world,
} from './ci-workflow.test-helpers.js';
import type { CiGateOutcome, GateStatusGate } from './ci-workflow.js';

const ISSUE_ID = '01a0d934-729d-7b5f-ac4e-f1551571453f';

function context() {
  const written: string[] = [];
  const errWritten: string[] = [];
  const ctx = {
    process: {
      stdout: { write: (s: string) => written.push(s) },
      stderr: { write: (s: string) => errWritten.push(s) },
      exitCode: undefined as number | undefined,
    },
    logger: {
      setVerbose: vi.fn(),
      error: vi.fn((m: string) => written.push(`error ${m}`)),
      info: vi.fn(),
      debug: vi.fn(),
    },
  } as unknown as LocalContext & { process: { exitCode?: number } };
  return { ctx, written, errWritten };
}

const flags = {
  'dry-run': false,
  json: false,
  verbose: false,
  ci: false,
  background: false,
  rerun: false,
};

describe('internal F — levr gates run', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sdk.issueFindAllV1.mockResolvedValue({
      data: { data: [{ id: ISSUE_ID, workspace_id: 'ws-1' }] },
    });
    sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
      data: {
        deliverable: 'internal',
        status: 'pending_local',
        local_commands: [
          {
            gate_type: 'file_exists',
            command: 'yarn playwright test',
            expected: 'exit 0',
            link_id: 'link-1',
            test_name: 'E2E suite passes',
            step_id: 'step-3',
            rule_hash: 'e3.abc',
          },
        ],
        manual_tasks: [
          {
            gate_type: 'guided',
            instruction: 'Walk through the app at 375px',
            link_id: 'link-2',
            test_name: 'Manual walkthrough',
          },
        ],
      },
    });
    sdk.issueGateVerificationReportGateResultsV1.mockResolvedValue({
      data: {
        deliverable: 'internal',
        status: 'all_pass',
        gates_passing: 1,
        gates_total: 1,
        gates: [],
        receipts: [],
      },
    });
    gatesRunDeps.run = vi.fn(() => ({
      exitCode: 0,
      stdout: '  8 passed (2.0s)\n',
      stderr: '',
    }));
    gatesRunDeps.resolveShell = () => ({ file: '/bin/bash' });
  });

  // F-020 — no bash and no sh (a bare Windows box): refuse before anything
  // runs or is reported, and name what to install. Never cmd.exe.
  it('with no POSIX shell, REFUSES — nothing run, nothing reported, Git Bash / WSL named', async () => {
    const { ctx, written } = context();
    gatesRunDeps.resolveShell = () => {
      throw new NoPosixShellError('win32');
    };
    await gatesRunHandler.call(ctx, flags, ISSUE_ID);
    expect(gatesRunDeps.run).not.toHaveBeenCalled();
    expect(sdk.issueGateVerificationReportGateResultsV1).not.toHaveBeenCalled();
    expect(ctx.process.exitCode).toBe(1);
    expect(written.join('')).toMatch(/Git Bash[\s\S]*WSL/);
  });

  it('resolves an identifier, runs each command EXACTLY as given, and reports raw steps with step_id and rule_hash', async () => {
    const { ctx } = context();
    await gatesRunHandler.call(ctx, flags, 'internal');

    expect(sdk.issueFindAllV1).toHaveBeenCalledWith({
      query: { 'filter.identifier': ['$eq:internal'], limit: 1 },
    });
    expect(gatesRunDeps.run).toHaveBeenCalledWith(
      'yarn playwright test',
      expect.any(Number),
    );
    const call = sdk.issueGateVerificationReportGateResultsV1.mock
      .calls[0]![0] as ReportCall;
    expect(call.path).toEqual({ id: ISSUE_ID });
    expect(call.body.results).toEqual([
      {
        gate_type: 'file_exists',
        link_id: 'link-1',
        status: 'pass',
        output: '  8 passed (2.0s)\n',
        expected: 'exit 0',
        step_id: 'step-3',
        rule_hash: 'e3.abc',
        steps: [
          {
            command: 'yarn playwright test',
            exit_code: 0,
            stdout_tail: '  8 passed (2.0s)\n',
            stderr_tail: '',
            step_id: 'step-3',
          },
        ],
      },
    ]);
    expect(ctx.process.exitCode).toBe(0);
  });

  it('still reports the results when the login could not be renewed after the gates ran', async () => {
    const { ctx, written, errWritten } = context();
    onTestFinished(() => {
      vi.mocked(resolveToken).mockImplementation(() =>
        Promise.resolve({ type: 'pat', token: 't' }),
      );
    });
    gatesRunDeps.run = vi.fn(() => {
      vi.mocked(resolveToken).mockRejectedValue(new Error('refresh refused'));
      return { exitCode: 0, stdout: '8 passed\n', stderr: '' };
    });
    await gatesRunHandler.call(ctx, { ...flags, json: true }, ISSUE_ID);

    expect(sdk.issueGateVerificationReportGateResultsV1).toHaveBeenCalledTimes(
      1,
    );
    expect(ctx.process.exitCode).toBe(0);
    expect(errWritten.join('')).toContain(
      'Your login was not renewed, so this run goes on with the one it started with. refresh refused',
    );
    expect(() => JSON.parse(written.join('')) as unknown).not.toThrow();
  });

  it('lists guided gates by their test name and never reports them', async () => {
    const { ctx, written } = context();
    await gatesRunHandler.call(ctx, flags, ISSUE_ID);
    expect(sdk.issueFindAllV1).not.toHaveBeenCalled();
    const text = written.join('');
    expect(text).toContain('Manual walkthrough: Walk through the app at 375px');
    const reported = (
      sdk.issueGateVerificationReportGateResultsV1.mock
        .calls[0]![0] as ReportCall
    ).body.results;
    expect(reported.map((r) => r['link_id'])).toEqual(['link-1']);
  });

  it('exits 1 when the server says the gates are not all passing', async () => {
    sdk.issueGateVerificationReportGateResultsV1.mockResolvedValue({
      data: {
        status: 'some_fail',
        gates: [{ status: 'fail', test_name: 'E2E suite passes', actual: 'x' }],
      },
    });
    const { ctx, written } = context();
    await gatesRunHandler.call(ctx, flags, ISSUE_ID);
    expect(ctx.process.exitCode).toBe(1);
    expect(written.join('')).toContain('FAIL E2E suite passes');
  });

  it('--dry-run lists the commands and runs NOTHING (F-008)', async () => {
    const { ctx, written } = context();
    await gatesRunHandler.call(ctx, { ...flags, 'dry-run': true }, ISSUE_ID);
    expect(gatesRunDeps.run).not.toHaveBeenCalled();
    expect(sdk.issueGateVerificationReportGateResultsV1).not.toHaveBeenCalled();
    const listing = JSON.parse(written[0]!) as {
      dry_run: boolean;
      commands: Array<Record<string, unknown>>;
    };
    expect(listing.dry_run).toBe(true);
    expect(listing.commands).toEqual([
      {
        test_name: 'E2E suite passes',
        gate_type: 'file_exists',
        link_id: 'link-1',
        command: 'yarn playwright test',
        runs: 'shell',
        expected: 'exit 0',
        step_id: 'step-3',
        rule_hash: 'e3.abc',
      },
    ]);
  });

  it('--ci declares CI and omits the OIDC header when Actions did not mint a token', async () => {
    const prevUrl = process.env['ACTIONS_ID_TOKEN_REQUEST_URL'];
    const prevToken = process.env['ACTIONS_ID_TOKEN_REQUEST_TOKEN'];
    delete process.env['ACTIONS_ID_TOKEN_REQUEST_URL'];
    delete process.env['ACTIONS_ID_TOKEN_REQUEST_TOKEN'];
    try {
      const { ctx } = context();
      await gatesRunHandler.call(ctx, { ...flags, ci: true }, ISSUE_ID);
      expect(sdk.client.setConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          headers: { 'X-Levr-CI-Declared': '1' },
        }),
      );
      const headers = sdk.client.setConfig.mock.calls[0]?.[0] as {
        headers?: Record<string, string>;
      };
      expect(headers.headers?.['X-Levr-CI-OIDC']).toBeUndefined();
    } finally {
      if (prevUrl === undefined) {
        delete process.env['ACTIONS_ID_TOKEN_REQUEST_URL'];
      } else {
        process.env['ACTIONS_ID_TOKEN_REQUEST_URL'] = prevUrl;
      }
      if (prevToken === undefined) {
        delete process.env['ACTIONS_ID_TOKEN_REQUEST_TOKEN'];
      } else {
        process.env['ACTIONS_ID_TOKEN_REQUEST_TOKEN'] = prevToken;
      }
    }
  });

  it('--ci mints a fresh workspace-bound token before verify AND before report, and sends the commit (review H7)', async () => {
    const saved = {
      url: process.env['ACTIONS_ID_TOKEN_REQUEST_URL'],
      token: process.env['ACTIONS_ID_TOKEN_REQUEST_TOKEN'],
      sha: process.env['GITHUB_SHA'],
    };
    process.env['ACTIONS_ID_TOKEN_REQUEST_URL'] = 'https://actions.test/token';
    process.env['ACTIONS_ID_TOKEN_REQUEST_TOKEN'] = 'req';
    process.env['GITHUB_SHA'] = 'c'.repeat(40);
    let minted = 0;
    const audiences: Array<string | null> = [];
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation((input) => {
        const url = input instanceof URL ? input : new URL(input as string);
        audiences.push(url.searchParams.get('audience'));
        minted++;
        return Promise.resolve(
          new Response(JSON.stringify({ value: `tok-${minted}` })),
        );
      });
    // The OIDC header in force when each SDK call is made.
    const oidcAt: string[] = [];
    let lastHeaders: Record<string, string> = {};
    sdk.client.setConfig.mockImplementation(
      (cfg: { headers?: Record<string, string> }) => {
        if (cfg.headers) lastHeaders = cfg.headers;
      },
    );
    sdk.issueGateVerificationVerifyGatesV1.mockImplementationOnce(
      (opts: unknown) => {
        oidcAt.push(lastHeaders['X-Levr-CI-OIDC'] ?? '');
        verifyOpts = opts;
        return Promise.resolve({
          data: {
            deliverable: 'internal',
            local_commands: [
              { gate_type: 'file_exists', command: 'true', link_id: 'link-1' },
            ],
          },
        });
      },
    );
    let verifyOpts: unknown;
    sdk.issueGateVerificationReportGateResultsV1.mockImplementationOnce(
      (opts: unknown) => {
        oidcAt.push(lastHeaders['X-Levr-CI-OIDC'] ?? '');
        reportOpts = opts as ReportCall;
        return Promise.resolve({ data: { status: 'all_pass' } });
      },
    );
    let reportOpts: ReportCall | undefined;
    gatesRunDeps.run = vi.fn(() => ({ exitCode: 0, stdout: '', stderr: '' }));
    try {
      const { ctx } = context();
      await gatesRunHandler.call(ctx, { ...flags, ci: true }, ISSUE_ID);
      expect(audiences).toEqual(['levr:ws-1', 'levr:ws-1']);
      expect(oidcAt).toEqual(['tok-1', 'tok-2']);
      expect((verifyOpts as { body?: unknown }).body).toEqual({
        commit_sha: 'c'.repeat(40),
      });
      expect(
        (reportOpts?.body as unknown as { commit_sha?: string }).commit_sha,
      ).toBe('c'.repeat(40));
    } finally {
      fetchSpy.mockRestore();
      sdk.client.setConfig.mockReset();
      for (const [key, value] of [
        ['ACTIONS_ID_TOKEN_REQUEST_URL', saved.url],
        ['ACTIONS_ID_TOKEN_REQUEST_TOKEN', saved.token],
        ['GITHUB_SHA', saved.sha],
      ] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('prints each command BEFORE it runs (F-008)', async () => {
    const { ctx, written } = context();
    const seenAtRun: string[] = [];
    gatesRunDeps.run = vi.fn(() => {
      seenAtRun.push(written.join(''));
      return { exitCode: 0, stdout: '  8 passed (2.0s)\n', stderr: '' };
    });
    await gatesRunHandler.call(ctx, flags, ISSUE_ID);
    expect(seenAtRun).toHaveLength(1);
    expect(seenAtRun[0]).toContain(
      '[1/1] E2E suite passes: yarn playwright test',
    );
  });

  it('under --json, announces commands on stderr so stdout stays one JSON document', async () => {
    const { ctx, written, errWritten } = context();
    await gatesRunHandler.call(ctx, { ...flags, json: true }, ISSUE_ID);
    expect(errWritten.join('')).toContain('yarn playwright test');
    expect(() => JSON.parse(written.join('')) as unknown).not.toThrow();
  });

  // internal — a judge runs as "${__j[@]}", so its command names no program;
  // the server sends judge_program and the run names it before running.
  describe('a judge check', () => {
    beforeEach(() => {
      sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
        data: {
          deliverable: 'internal',
          status: 'pending_local',
          local_commands: [
            {
              gate_type: 'spec_conformance',
              command:
                "GATE_JUDGE_ARGV='my-judge\n--strict' GATE_PATH=src/x.ts bash -c 'x'",
              expected: 'PASS',
              link_id: 'link-9',
              test_name: 'Spec conforms',
              step_id: 'step-9',
              judge_program: 'my-judge',
            },
          ],
          manual_tasks: [],
        },
      });
    });

    it('prints the judge program before it runs the command', async () => {
      const { ctx, written } = context();
      const seenAtRun: string[] = [];
      gatesRunDeps.run = vi.fn(() => {
        seenAtRun.push(written.join(''));
        return { exitCode: 0, stdout: 'PASS\n', stderr: '' };
      });
      await gatesRunHandler.call(ctx, flags, ISSUE_ID);
      expect(seenAtRun).toHaveLength(1);
      expect(seenAtRun[0]).toContain('[judge] running my-judge');
    });

    it('prints the judge program on stderr under --json', async () => {
      const { ctx, written, errWritten } = context();
      await gatesRunHandler.call(ctx, { ...flags, json: true }, ISSUE_ID);
      expect(errWritten.join('')).toContain('[judge] running my-judge');
      expect(written.join('')).not.toContain('[judge] running');
      expect(() => JSON.parse(written.join('')) as unknown).not.toThrow();
    });

    it('prints no judge line for a check that is not a judge', async () => {
      sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
        data: {
          deliverable: 'internal',
          status: 'pending_local',
          local_commands: [
            {
              gate_type: 'file_exists',
              command: 'test -f x',
              expected: 'exit 0',
              link_id: 'link-1',
            },
          ],
          manual_tasks: [],
        },
      });
      const { ctx, written } = context();
      await gatesRunHandler.call(ctx, flags, ISSUE_ID);
      expect(written.join('')).not.toContain('[judge]');
    });
  });

  describe('no local allowlist — the server validates (R3-01, user decision 2026-09-25)', () => {
    beforeEach(() => {
      sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
        data: {
          deliverable: 'internal',
          status: 'pending_local',
          local_commands: [
            {
              gate_type: 'shell',
              command: 'grep -c x f.ts',
              link_id: 'link-1',
              test_name: 'Harmless',
            },
            {
              gate_type: 'shell',
              command: 'bash -c \'cd apps/x && node -e "process.exit(0)"\'',
              link_id: 'link-2',
              test_name: 'Inline code',
            },
          ],
        },
      });
    });

    it('runs every command exactly as given, printing each first, and reports them all', async () => {
      const order: string[] = [];
      const { ctx, written } = context();
      gatesRunDeps.run = vi.fn((command: string) => {
        // Every line printed so far, then this run.
        order.push(
          ...written
            .filter((w) => w.startsWith('['))
            .map((w) => `print ${w.trim()}`)
            .filter((l) => !order.includes(l)),
        );
        order.push(`run ${command}`);
        return { exitCode: 0, stdout: '', stderr: '' };
      });
      await gatesRunHandler.call(ctx, flags, ISSUE_ID);
      expect(order).toEqual([
        'print [1/2] Harmless: grep -c x f.ts',
        'run grep -c x f.ts',
        `print [2/2] Inline code: bash -c 'cd apps/x && node -e "process.exit(0)"'`,
        `run bash -c 'cd apps/x && node -e "process.exit(0)"'`,
      ]);
      const call = sdk.issueGateVerificationReportGateResultsV1.mock
        .calls[0]![0] as ReportCall;
      expect(call.body.results.map((r) => r['link_id'])).toEqual([
        'link-1',
        'link-2',
      ]);
      expect(written.join('')).not.toContain('Refusing');
    });

    it('--dry-run lists every command with no refusal marker and runs nothing', async () => {
      const { ctx, written } = context();
      await gatesRunHandler.call(ctx, { ...flags, 'dry-run': true }, ISSUE_ID);
      expect(gatesRunDeps.run).not.toHaveBeenCalled();
      expect(
        sdk.issueGateVerificationReportGateResultsV1,
      ).not.toHaveBeenCalled();
      const listing = JSON.parse(written[0]!) as {
        commands: Array<Record<string, unknown>>;
      };
      expect(listing.commands.map((c) => c['command'])).toEqual([
        'grep -c x f.ts',
        `bash -c 'cd apps/x && node -e "process.exit(0)"'`,
      ]);
      for (const c of listing.commands) {
        expect(Object.keys(c)).not.toContain('refused_without_yes');
      }
    });
  });

  it('an unknown identifier is an error, not a verify of nothing', async () => {
    sdk.issueFindAllV1.mockResolvedValue({ data: { data: [] } });
    const { ctx } = context();
    await gatesRunHandler.call(ctx, flags, 'internal');
    expect(ctx.process.exitCode).toBe(1);
    expect(sdk.issueGateVerificationVerifyGatesV1).not.toHaveBeenCalled();
  });

  // internal review R5 M3 — a required dead gate means the deliverable
  // cannot pass: the command names it and exits 1 even when the (older)
  // server's report summary says all_pass.
  it('a required DEAD gate from verify is printed with its remedy, and the run exits 1 even on an all_pass report', async () => {
    const { ctx, written } = context();
    const verified: unknown = await sdk.issueGateVerificationVerifyGatesV1();
    sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
      data: {
        ...(verified as { data: Record<string, unknown> }).data,
        dead_gates: [
          {
            link_id: 'link-dead',
            test_name: 'Dead',
            reason: 'test_deleted',
            required: true,
            remedy: 'Restore it by redeploying "Dead" with deploy_gates.',
          },
        ],
      },
    });
    await gatesRunHandler.call(ctx, flags, ISSUE_ID);
    expect(written.join('')).toContain('DEAD "Dead"');
    expect(written.join('')).toContain('deploy_gates');
    expect(ctx.process.exitCode).toBe(1);
  });

  it('an ADVISORY dead gate does not fail an all_pass run', async () => {
    const { ctx } = context();
    sdk.issueGateVerificationReportGateResultsV1.mockResolvedValue({
      data: {
        deliverable: 'internal',
        status: 'all_pass',
        gates_passing: 1,
        gates_total: 1,
        gates: [],
        receipts: [],
        dead_gates: [
          { link_id: 'link-dead', test_name: 'Old', required: false },
        ],
      },
    });
    await gatesRunHandler.call(ctx, flags, ISSUE_ID);
    expect(ctx.process.exitCode).toBe(0);
  });
});

describe('internal review C1 — inspect ops run in process', () => {
  const inspectOp = {
    op: 'inspect',
    check: 'contains',
    params: { path: 'note.txt', pattern: 'alpha' },
  };
  const display = `npx '@levr-one/cli@0.10.0' gates inspect '${JSON.stringify(inspectOp)}'`;
  let root = '';

  beforeEach(async () => {
    vi.clearAllMocks();
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'gates-run-inspect-'));
    fs.writeFileSync(path.join(root, 'note.txt'), 'alpha\n');
    const { executeInspect } = await import('./inspect.js');
    gatesRunDeps.inspect = vi.fn((json: string) => executeInspect(json, root));
    gatesRunDeps.run = vi.fn(() => ({ exitCode: 251, stdout: '', stderr: '' }));
    // No shell at all: an all-inspect run must not need one.
    gatesRunDeps.resolveShell = () => {
      throw new NoPosixShellError('win32');
    };
    sdk.issueGateVerificationReportGateResultsV1.mockResolvedValue({
      data: { status: 'all_pass', gates: [], receipts: [] },
    });
  });

  afterEach(async () => {
    const fs = await import('node:fs');
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  it('--dry-run shows where each command runs and its approval, and runs nothing', async () => {
    sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
      data: {
        status: 'pending_local',
        local_commands: [
          {
            gate_type: 'file_contains',
            link_id: 'link-9',
            command: display,
            op: {
              contract_version: 1,
              op: inspectOp,
              approval: 'server_approved',
              approval_basis: 'kind',
            },
          },
          {
            gate_type: 'typecheck',
            link_id: 'link-10',
            command: "cd 'apps/web' && 'test' '-f' 'tsconfig.json'",
            op: {
              contract_version: 1,
              op: {
                op: 'argv',
                cwd: 'apps/web',
                argv: ['test', '-f', 'tsconfig.json'],
              },
              approval: 'confirm',
            },
          },
          // An older server: no envelope, so no approval is claimed.
          { gate_type: 'shell', link_id: 'link-11', command: 'true' },
        ],
      },
    });
    const { ctx, written } = context();
    await gatesRunHandler.call(ctx, { ...flags, 'dry-run': true }, ISSUE_ID);
    expect(gatesRunDeps.run).not.toHaveBeenCalled();
    expect(gatesRunDeps.inspect).not.toHaveBeenCalled();
    expect(sdk.issueGateVerificationReportGateResultsV1).not.toHaveBeenCalled();
    const listing = JSON.parse(written[0]!) as {
      commands: Array<Record<string, unknown>>;
    };
    expect(
      listing.commands.map((c) => [
        c['link_id'],
        c['runs'],
        c['approval'],
        c['approval_basis'],
      ]),
    ).toEqual([
      ['link-9', 'in-process', 'server_approved', 'kind'],
      ['link-10', 'shell', 'confirm', undefined],
      ['link-11', 'shell', undefined, undefined],
    ]);
  });

  it.each([
    [
      'the op envelope',
      { op: { contract_version: 1, op: inspectOp }, command: display },
    ],
    ['the display string alone (older server)', { command: display }],
  ])(
    'from %s: never spawns npx, reports the issued command with the in-process result',
    async (_label, shape) => {
      sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
        data: {
          status: 'pending_local',
          local_commands: [
            { gate_type: 'file_contains', link_id: 'link-9', ...shape },
          ],
        },
      });
      const { ctx } = context();
      await gatesRunHandler.call(ctx, flags, ISSUE_ID);
      expect(gatesRunDeps.run).not.toHaveBeenCalled();
      expect(gatesRunDeps.inspect).toHaveBeenCalledWith(
        JSON.stringify(inspectOp),
      );
      const call = sdk.issueGateVerificationReportGateResultsV1.mock
        .calls[0]![0] as ReportCall;
      const step = (
        call.body.results[0]!['steps'] as Array<Record<string, unknown>>
      )[0]!;
      expect(step['command']).toBe(display);
      expect(step['exit_code']).toBe(0);
      expect(step['stdout_tail']).toBe('1\n');
      expect(ctx.process.exitCode).toBe(0);
    },
  );
});

// internal — `--workspace-id` / LEVR_WORKSPACE_ID were resolved only for a
// stored-credentials JWT. Every LEVR_TOKEN was called a PAT, so an OAuth
// access token in CI lost the flag and the request went out with no
// Workspace-Id at all; the server's answer came back as a bare not-found.
describe('internal — --workspace-id with LEVR_TOKEN', () => {
  const env = process.env;
  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...env };
    delete process.env['LEVR_WORKSPACE_ID'];
    sdk.issueFindAllV1.mockResolvedValue({
      data: { data: [{ id: ISSUE_ID, workspace_id: 'ws-1' }] },
    });
    sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
      data: {
        deliverable: 'internal',
        status: 'all_pass',
        local_commands: [],
        manual_tasks: [],
      },
    });
    sdk.issueGateVerificationReportGateResultsV1.mockResolvedValue({
      data: {
        deliverable: 'internal',
        status: 'all_pass',
        gates_passing: 0,
        gates_total: 0,
        gates: [],
        receipts: [],
      },
    });
    gatesRunDeps.run = vi.fn(() => ({ exitCode: 0, stdout: '', stderr: '' }));
    gatesRunDeps.resolveShell = () => ({ file: '/bin/bash' });
  });
  afterEach(() => {
    process.env = env;
  });

  it('an OAuth access token in LEVR_TOKEN resolves --workspace-id like a login session and sends it', async () => {
    vi.mocked(resolveToken).mockResolvedValueOnce({
      type: 'jwt',
      token: 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1In0.c2ln',
    });
    sdk.authGetSitesV1.mockResolvedValue({
      data: {
        sites: [{ workspace_id: 'ws-9', workspace_name: 'Nine' }],
        current_workspace_id: 'ws-9',
      },
    });
    const { ctx } = context();
    await gatesRunHandler.call(
      ctx,
      { ...flags, 'workspace-id': 'ws-9' },
      'internal',
    );
    expect(sdk.authGetSitesV1).toHaveBeenCalled();
    expect(sdk.client.setConfig).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: 'ws-9' }),
    );
    expect(ctx.process.exitCode).not.toBe(1);
  });

  it('a PAT sends an explicit --workspace-id as given, without listing sites', async () => {
    const { ctx } = context();
    await gatesRunHandler.call(
      ctx,
      { ...flags, 'workspace-id': 'ws-7' },
      'internal',
    );
    expect(sdk.authGetSitesV1).not.toHaveBeenCalled();
    expect(sdk.client.setConfig).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: 'ws-7' }),
    );
    expect(ctx.process.exitCode).not.toBe(1);
  });

  it('a PAT honours LEVR_WORKSPACE_ID', async () => {
    process.env['LEVR_WORKSPACE_ID'] = 'ws-7';
    const { ctx } = context();
    await gatesRunHandler.call(ctx, flags, 'internal');
    expect(sdk.client.setConfig).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: 'ws-7' }),
    );
  });

  it("a PAT with no workspace named sends none: the token's own applies", async () => {
    const { ctx } = context();
    await gatesRunHandler.call(ctx, flags, 'internal');
    const sentWorkspace = sdk.client.setConfig.mock.calls.some(
      ([config]) =>
        typeof (config as { workspaceId?: unknown }).workspaceId === 'string',
    );
    expect(sentWorkspace).toBe(false);
    expect(ctx.process.exitCode).not.toBe(1);
  });

  it("a failed lookup names the workspace searched and carries the server's reason, as a lookup failure rather than a not-found", async () => {
    sdk.issueFindAllV1.mockResolvedValue({
      error: {
        statusCode: 403,
        message:
          'This personal access token belongs to a different workspace than Workspace-Id names',
      },
    });
    const { ctx, written } = context();
    await gatesRunHandler.call(
      ctx,
      { ...flags, 'workspace-id': 'ws-7' },
      'internal',
    );
    expect(ctx.process.exitCode).toBe(1);
    expect(written.join('')).toMatch(
      /Could not look up issue internal in workspace ws-7 \(HTTP 403: This personal access token belongs to a different workspace/,
    );
  });

  it("…and says 'the token's workspace' when none was named", async () => {
    sdk.issueFindAllV1.mockResolvedValue({ data: { data: [] } });
    const { ctx, written } = context();
    await gatesRunHandler.call(ctx, flags, 'internal');
    expect(written.join('')).toMatch(/not found in the token's workspace\./);
  });
});

// internal — ci_workflow ops are routed to runCiWorkflowOp (the in-process
// GitHub Actions driver), never to runLocalCommands or a shell.
describe('internal — levr gates run with ci_workflow gates', () => {
  const ciDisplay = `npx '@levr-one/cli@^0.15.0' gates ci-run '${JSON.stringify(CI_OP)}'`;
  const ciCommand = {
    gate_type: 'ci_workflow',
    command: ciDisplay,
    link_id: CI_LINK,
    test_name: 'CI suite',
    rule_hash: CI_RULE,
    op: { op: CI_OP },
  };
  const localCommand = {
    gate_type: 'shell',
    command: 'yarn test',
    link_id: 'link-local',
    test_name: 'Unit tests',
    rule_hash: 'e1.a',
  };
  let w: ReturnType<typeof world>;

  beforeEach(() => {
    vi.clearAllMocks();
    w = world();
    gatesRunDeps.ciDeps = (api, out) => ({ ...ciDeps(w, api), out });
    gatesRunDeps.resolveShell = () => ({ file: '/bin/bash' });
    sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
      data: {
        deliverable: 'internal',
        status: 'pending_local',
        local_commands: [ciCommand, localCommand],
      },
    });
    sdk.issueGateVerificationGateStatusV1.mockResolvedValue({
      data: ciStatus([issuedGate()]),
    });
    sdk.issueGateVerificationClaimGateAttemptV1.mockResolvedValue({
      data: { claim_token: 'c1', lease_expires_at: 'x' },
    });
  });

  it('T7/T25 --background: the local gate runs to completion and is reported first; the ci_workflow op goes to runCiWorkflowOp and returns in_progress; exit 0', async () => {
    const order: string[] = [];
    gatesRunDeps.run = vi.fn((command: string) => {
      order.push(`run ${command}`);
      return { exitCode: 0, stdout: 'ok\n', stderr: '' };
    });
    sdk.issueGateVerificationReportGateResultsV1.mockImplementation(
      (call: ReportCall) => {
        const ci = call.body.results[0]?.['ci_run'] !== undefined;
        order.push(ci ? 'report ci' : 'report local');
        return Promise.resolve({
          data: ci
            ? {
                status: 'in_progress',
                gates: [
                  { link_id: 'link-local', status: 'pass' },
                  { link_id: CI_LINK, status: 'in_progress' },
                ],
                receipts: [
                  {
                    link_id: CI_LINK,
                    accepted: true,
                    ci_run: { kind: 'begin', run_id: 101, written: true },
                  },
                ],
              }
            : {
                status: 'some_fail',
                gates: [{ link_id: 'link-local', status: 'pass' }],
                receipts: [],
              },
        });
      },
    );
    const { ctx, written } = context();
    await gatesRunHandler.call(
      ctx,
      { ...flags, background: true },
      '01a0d934-729d-7b5f-ac4e-f1551571453f',
    );

    // The shell ran only the local command; the ci_workflow display string
    // was never executed.
    expect(gatesRunDeps.run).toHaveBeenCalledTimes(1);
    expect(gatesRunDeps.run).toHaveBeenCalledWith(
      'yarn test',
      expect.any(Number),
    );
    expect(order).toEqual(['run yarn test', 'report local', 'report ci']);
    const localReport = sdk.issueGateVerificationReportGateResultsV1.mock
      .calls[0]![0] as ReportCall;
    expect(localReport.body.results.map((r) => r['link_id'])).toEqual([
      'link-local',
    ]);
    const ciReport = sdk.issueGateVerificationReportGateResultsV1.mock
      .calls[1]![0] as ReportCall;
    expect(ciReport.body.results[0]).toMatchObject({
      link_id: CI_LINK,
      claim_token: 'c1',
      ci_run: { run_id: 101 },
    });
    expect(
      w.calls.some((c) => c.file === 'gh' && c.args[0] === 'workflow'),
    ).toBe(true);
    expect(written.join('')).toMatch(/in_progress \(run 101/);
    expect(ctx.process.exitCode).toBe(0);
  });

  it('--background exits 1 when a local gate failed, even with the CI gate in_progress', async () => {
    gatesRunDeps.run = vi.fn(() => ({
      exitCode: 1,
      stdout: '',
      stderr: 'boom',
    }));
    sdk.issueGateVerificationReportGateResultsV1.mockImplementation(
      (call: ReportCall) =>
        Promise.resolve({
          data: {
            status:
              call.body.results[0]?.['ci_run'] !== undefined
                ? 'in_progress'
                : 'some_fail',
            gates: [
              { link_id: 'link-local', status: 'fail' },
              { link_id: CI_LINK, status: 'in_progress' },
            ],
            receipts: [
              {
                link_id: CI_LINK,
                accepted: true,
                ci_run: { kind: 'begin', run_id: 101, written: true },
              },
            ],
          },
        }),
    );
    const { ctx } = context();
    await gatesRunHandler.call(
      ctx,
      { ...flags, background: true },
      '01a0d934-729d-7b5f-ac4e-f1551571453f',
    );
    expect(ctx.process.exitCode).toBe(1);
  });

  it('without --background an in_progress summary is never exit 0: it waits for the run and exits on its verdict', async () => {
    sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
      data: {
        deliverable: 'internal',
        status: 'pending_local',
        local_commands: [ciCommand],
      },
    });
    w.views[101] = {
      status: 'completed',
      conclusion: 'failure',
      url: 'https://github.com/acme/app/actions/runs/101',
      jobs: [{ name: 'test', conclusion: 'failure' }],
    };
    sdk.issueGateVerificationGateStatusV1
      .mockResolvedValueOnce({ data: ciStatus([issuedGate()]) })
      .mockResolvedValue({ data: ciStatus([inProgressGate({ run_id: 101 })]) });
    sdk.issueGateVerificationReportGateResultsV1.mockResolvedValue({
      data: {
        status: 'some_fail',
        receipts: [
          {
            link_id: CI_LINK,
            accepted: true,
            recorded_status: 'fail',
            ci_run: { kind: 'finalize', run_id: 101, written: true },
          },
        ],
      },
    });
    const { ctx } = context();
    await gatesRunHandler.call(
      ctx,
      flags,
      '01a0d934-729d-7b5f-ac4e-f1551571453f',
    );
    expect(ctx.process.exitCode).toBe(1);
  });

  // F-027 (internal)
  it('a foreground wait that outlives the access token refreshes the stored login before every CI call, so no poll is sent with the expired token', async () => {
    // The SDK reads `auth.token` from the object configureClient was handed,
    // on every request: capture it and read it as each request goes out.
    onTestFinished(() => {
      vi.mocked(configureClient).mockImplementation(() => undefined);
      vi.mocked(resolveToken).mockImplementation(() =>
        Promise.resolve({ type: 'pat', token: 't' }),
      );
    });
    let sent: ResolvedAuth | undefined;
    vi.mocked(configureClient).mockImplementation((a) => {
      sent = a;
    });
    // A stored login: every resolveToken after the first hands a refreshed
    // token (the type does not matter to the refresh; a PAT keeps workspace
    // resolution off disk).
    let issued = 0;
    vi.mocked(resolveToken).mockImplementation(() =>
      Promise.resolve({
        type: 'pat',
        token: `t${issued++}`,
        source: 'stored',
      }),
    );
    const expired = new Set<string>();
    const tokensSeen: string[] = [];
    const unauthorized = {
      error: { message: 'jwt expired' },
      response: { status: 401 },
    };
    sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
      data: {
        deliverable: 'internal',
        status: 'pending_local',
        local_commands: [ciCommand],
      },
    });
    w.views[101] = {
      status: 'completed',
      conclusion: 'success',
      url: 'https://github.com/acme/app/actions/runs/101',
      jobs: [{ name: 'test', conclusion: 'success' }],
    };
    let reportedPass = false;
    let reads = 0;
    sdk.issueGateVerificationGateStatusV1.mockImplementation(() => {
      const token = sent!.token;
      tokensSeen.push(token);
      if (expired.has(token)) return Promise.resolve(unauthorized);
      reads++;
      // Once the dispatch has been read (two reads), the start-up token and
      // every token used so far expire: a poll still carrying one gets 401.
      if (reads === 2) for (const t of tokensSeen) expired.add(t);
      if (reportedPass) {
        return Promise.resolve({
          data: ciStatus([
            { ...issuedGate(), status: 'passing', issued_rule_hash: null },
          ]),
        });
      }
      return Promise.resolve({
        data: ciStatus([
          reads === 1 ? issuedGate() : inProgressGate({ run_id: 101 }),
        ]),
      });
    });
    sdk.issueGateVerificationReportGateResultsV1.mockImplementation(
      (call: ReportCall) => {
        if (expired.has(sent!.token)) return Promise.resolve(unauthorized);
        const entry = call.body.results[0]!;
        const run = entry['ci_run'] as { status: string } | undefined;
        if (run?.status === 'completed') {
          reportedPass = true;
          return Promise.resolve({
            data: {
              status: 'all_pass',
              receipts: [
                {
                  link_id: CI_LINK,
                  accepted: true,
                  recorded_status: 'pass',
                  ci_run: { kind: 'finalize', run_id: 101, written: true },
                },
              ],
            },
          });
        }
        return Promise.resolve({
          data: {
            status: 'in_progress',
            receipts: [
              {
                link_id: CI_LINK,
                accepted: true,
                ci_run: { kind: 'begin', run_id: 101, written: true },
              },
            ],
          },
        });
      },
    );
    const { ctx, written } = context();
    await gatesRunHandler.call(ctx, flags, ISSUE_ID);

    // No request ever went out with an expired token, each one carried a
    // token refreshed for it, and the wait ended on the run's verdict.
    expect(tokensSeen.some((t) => t === 't0')).toBe(false);
    expect(new Set(tokensSeen).size).toBe(tokensSeen.length);
    expect(written.join('')).not.toMatch(/HTTP 401/);
    expect(ctx.process.exitCode).toBe(0);
  });

  it('with only ci_workflow commands, guided gates are still listed (G16)', async () => {
    sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
      data: {
        deliverable: 'internal',
        status: 'pending_local',
        local_commands: [ciCommand],
        manual_tasks: [
          {
            gate_type: 'guided',
            instruction: 'Walk through the app',
            link_id: 'link-guided',
            test_name: 'Walkthrough',
          },
        ],
      },
    });
    sdk.issueGateVerificationReportGateResultsV1.mockResolvedValue({
      data: {
        status: 'in_progress',
        gates: [{ link_id: CI_LINK, status: 'in_progress' }],
        receipts: [
          {
            link_id: CI_LINK,
            accepted: true,
            ci_run: { kind: 'begin', run_id: 101, written: true },
          },
        ],
      },
    });
    const { ctx, written } = context();
    await gatesRunHandler.call(
      ctx,
      { ...flags, background: true },
      '01a0d934-729d-7b5f-ac4e-f1551571453f',
    );
    expect(written.join('')).toMatch(
      /\[link-guided\] Walkthrough: Walk through the app/,
    );
  });

  it('--dry-run lists a ci_workflow op as in-process and dispatches nothing', async () => {
    const { ctx, written } = context();
    await gatesRunHandler.call(
      ctx,
      { ...flags, 'dry-run': true },
      '01a0d934-729d-7b5f-ac4e-f1551571453f',
    );
    const json = JSON.parse(written.join('')) as {
      commands: Array<{ link_id: string; runs: string }>;
    };
    expect(json.commands.find((c) => c.link_id === CI_LINK)?.runs).toBe(
      'in-process',
    );
    expect(w.calls).toHaveLength(0);
    expect(sdk.issueGateVerificationClaimGateAttemptV1).not.toHaveBeenCalled();
  });

  // G28 — a --background --dry-run never falls through without an exit code.
  it('--background --dry-run settles the exit code from the listed gates: 0 only when none failed and the rest are in_progress or passed', async () => {
    const dry = { ...flags, background: true, 'dry-run': true };
    const cases: Array<{
      status: string;
      gates: Array<{ link_id: string; status: string }>;
      want: number;
    }> = [
      {
        status: 'some_fail',
        gates: [
          { link_id: 'link-local', status: 'fail' },
          { link_id: CI_LINK, status: 'in_progress' },
        ],
        want: 1,
      },
      {
        status: 'pending_local',
        gates: [
          { link_id: 'link-local', status: 'unknown' },
          { link_id: CI_LINK, status: 'in_progress' },
        ],
        want: 1,
      },
      { status: 'pending_local', gates: [], want: 1 },
      {
        status: 'in_progress',
        gates: [
          { link_id: 'link-local', status: 'error' },
          { link_id: CI_LINK, status: 'in_progress' },
        ],
        want: 1,
      },
      {
        status: 'in_progress',
        gates: [
          { link_id: 'link-local', status: 'pass' },
          { link_id: CI_LINK, status: 'in_progress' },
        ],
        want: 0,
      },
      // DEC-2953 — the summary status is not read: passing and in_progress
      // gates exit 0 whatever status the summary carries.
      {
        status: 'pending_local',
        gates: [
          { link_id: 'link-local', status: 'pass' },
          { link_id: CI_LINK, status: 'in_progress' },
        ],
        want: 0,
      },
    ];
    for (const c of cases) {
      sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
        data: {
          deliverable: 'internal',
          status: c.status,
          gates: c.gates,
          local_commands: [ciCommand, localCommand],
        },
      });
      const { ctx } = context();
      await gatesRunHandler.call(
        ctx,
        dry,
        '01a0d934-729d-7b5f-ac4e-f1551571453f',
      );
      expect(ctx.process.exitCode).toBe(c.want);
    }
    expect(w.calls).toHaveLength(0);
    expect(sdk.issueGateVerificationReportGateResultsV1).not.toHaveBeenCalled();
  });

  // G28 / F-008 — an advisory (required: false) gate never fails the exit
  // code on any --background path: the early return, the dry run and a run
  // with no CI gate. Its required-ness is read from gate status.
  describe('an advisory gate under --background, on every path', () => {
    const advisoryStatus = {
      data: ciStatus([
        issuedGate({ link_id: 'link-adv', required: false }),
        issuedGate({ link_id: 'link-req' }),
      ]),
    };
    const listed = (advStatus: string) => [
      { link_id: 'link-adv', status: advStatus },
      { link_id: 'link-req', status: 'pass' },
    ];

    it('the early return (no local command) exits 0 with only an advisory gate failing', async () => {
      sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
        data: {
          deliverable: 'internal',
          status: 'some_fail',
          gates: listed('fail'),
          local_commands: [],
        },
      });
      sdk.issueGateVerificationGateStatusV1.mockResolvedValue(advisoryStatus);
      const { ctx } = context();
      await gatesRunHandler.call(ctx, { ...flags, background: true }, ISSUE_ID);
      expect(ctx.process.exitCode).toBe(0);
    });

    it('the dry run exits 0 with only an advisory gate failing, and 1 when a required one fails', async () => {
      sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
        data: {
          deliverable: 'internal',
          status: 'some_fail',
          gates: listed('fail'),
          local_commands: [ciCommand, localCommand],
        },
      });
      sdk.issueGateVerificationGateStatusV1.mockResolvedValue(advisoryStatus);
      const dry = { ...flags, background: true, 'dry-run': true };
      const first = context();
      await gatesRunHandler.call(first.ctx, dry, ISSUE_ID);
      expect(first.ctx.process.exitCode).toBe(0);

      sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
        data: {
          deliverable: 'internal',
          status: 'some_fail',
          gates: [
            { link_id: 'link-adv', status: 'fail' },
            { link_id: 'link-req', status: 'fail' },
          ],
          local_commands: [ciCommand, localCommand],
        },
      });
      const second = context();
      await gatesRunHandler.call(second.ctx, dry, ISSUE_ID);
      expect(second.ctx.process.exitCode).toBe(1);
      expect(w.calls).toHaveLength(0);
    });

    it('an unreadable gate status keeps the exit 1 (fail closed)', async () => {
      sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
        data: {
          deliverable: 'internal',
          status: 'some_fail',
          gates: listed('fail'),
          local_commands: [],
        },
      });
      sdk.issueGateVerificationGateStatusV1.mockResolvedValue({
        error: { message: 'boom' },
        response: { status: 500 },
      });
      const { ctx } = context();
      await gatesRunHandler.call(ctx, { ...flags, background: true }, ISSUE_ID);
      expect(ctx.process.exitCode).toBe(1);
    });

    it('a run with only local gates exits 0 when the gate that failed is advisory', async () => {
      sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
        data: {
          deliverable: 'internal',
          status: 'pending_local',
          local_commands: [{ ...localCommand, link_id: 'link-adv' }],
        },
      });
      sdk.issueGateVerificationReportGateResultsV1.mockResolvedValue({
        data: { status: 'some_fail', gates: listed('fail') },
      });
      sdk.issueGateVerificationGateStatusV1.mockResolvedValue(advisoryStatus);
      gatesRunDeps.run = vi.fn(() => ({
        exitCode: 1,
        stdout: '',
        stderr: 'failed',
      }));
      const { ctx } = context();
      await gatesRunHandler.call(ctx, { ...flags, background: true }, ISSUE_ID);
      expect(ctx.process.exitCode).toBe(0);
    });
  });

  // G28 — outside --background a dry run never counts in_progress as success.
  // A-006 — one per-gate rule: 0 only when every listed gate is pass or
  // not_applicable; fail, error, unknown and in_progress are 1.
  it('plain --dry-run exits 0 only when every listed gate is pass or not_applicable: fail, error, unknown and in_progress exit 1', async () => {
    const cases: Array<{
      gates: Array<{ link_id: string; status: string }>;
      want: number;
    }> = [
      {
        gates: [
          { link_id: 'link-local', status: 'pass' },
          { link_id: CI_LINK, status: 'in_progress' },
        ],
        want: 1,
      },
      {
        gates: [
          { link_id: 'link-local', status: 'fail' },
          { link_id: CI_LINK, status: 'unknown' },
        ],
        want: 1,
      },
      {
        gates: [
          { link_id: 'link-local', status: 'unknown' },
          { link_id: CI_LINK, status: 'pass' },
        ],
        want: 1,
      },
      {
        gates: [
          { link_id: 'link-local', status: 'error' },
          { link_id: CI_LINK, status: 'pass' },
        ],
        want: 1,
      },
      {
        gates: [
          { link_id: 'link-local', status: 'not_applicable' },
          { link_id: CI_LINK, status: 'pass' },
        ],
        want: 0,
      },
      { gates: [], want: 1 },
    ];
    for (const c of cases) {
      sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
        data: {
          deliverable: 'internal',
          status: 'pending_local',
          gates: c.gates,
          local_commands: [ciCommand, localCommand],
        },
      });
      const { ctx } = context();
      await gatesRunHandler.call(
        ctx,
        { ...flags, 'dry-run': true },
        '01a0d934-729d-7b5f-ac4e-f1551571453f',
      );
      expect(ctx.process.exitCode).toBe(c.want);
    }
    expect(w.calls).toHaveLength(0);
  });

  // F-004 (internal) — one JSON document on stdout, CI outcomes included.
  const backgroundReports = (call: ReportCall) => {
    const ci = call.body.results[0]?.['ci_run'] !== undefined;
    return Promise.resolve({
      data: ci
        ? {
            status: 'in_progress',
            gates: [
              { link_id: 'link-local', status: 'pass' },
              { link_id: CI_LINK, status: 'in_progress' },
            ],
            receipts: [
              {
                link_id: CI_LINK,
                accepted: true,
                ci_run: { kind: 'begin', run_id: 101, written: true },
              },
            ],
          }
        : {
            status: 'some_fail',
            gates: [{ link_id: 'link-local', status: 'pass' }],
            receipts: [],
          },
    });
  };

  it('--json --background with a local and a CI gate writes exactly one JSON document holding both', async () => {
    gatesRunDeps.run = vi.fn(() => ({
      exitCode: 0,
      stdout: 'ok\n',
      stderr: '',
    }));
    sdk.issueGateVerificationReportGateResultsV1.mockImplementation(
      backgroundReports,
    );
    const { ctx, written } = context();
    await gatesRunHandler.call(
      ctx,
      { ...flags, json: true, background: true },
      ISSUE_ID,
    );
    const doc = JSON.parse(written.join('')) as {
      results: unknown[];
      report: unknown;
      ci: { outcomes: Array<{ state: string; link_id: string }> };
      exit_code: number;
    };
    expect(doc.results).toHaveLength(1);
    expect(doc.ci.outcomes).toEqual([
      expect.objectContaining({ state: 'in_progress', link_id: CI_LINK }),
    ]);
    expect(doc.exit_code).toBe(0);
    expect(ctx.process.exitCode).toBe(0);
  });

  it('--json with only a CI gate (foreground) writes one JSON document with the outcomes and the exit code', async () => {
    sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
      data: {
        deliverable: 'internal',
        status: 'pending_local',
        local_commands: [ciCommand],
      },
    });
    sdk.issueGateVerificationReportGateResultsV1.mockResolvedValue({
      data: {
        status: 'some_fail',
        receipts: [
          {
            link_id: CI_LINK,
            accepted: true,
            recorded_status: 'fail',
            ci_run: { kind: 'finalize', run_id: 101, written: true },
          },
        ],
      },
    });
    sdk.issueGateVerificationGateStatusV1
      .mockResolvedValueOnce({ data: ciStatus([issuedGate()]) })
      .mockResolvedValue({
        data: ciStatus([
          issuedGate({ status: 'failing', issued_rule_hash: null }),
        ]),
      });
    const { ctx, written } = context();
    await gatesRunHandler.call(ctx, { ...flags, json: true }, ISSUE_ID);
    const doc = JSON.parse(written.join('')) as {
      ci: {
        outcomes: Array<{ state: string }>;
        wait?: Array<{ state: string }>;
      };
      exit_code: number;
    };
    expect(doc.ci.outcomes).toEqual([
      expect.objectContaining({ state: 'in_progress', link_id: CI_LINK }),
    ]);
    // The wait reads the fail recorded before its first read (PR #4815
    // review 4699056124), so the exit is 1 from the wait itself.
    expect(doc.ci.wait).toEqual([{ state: 'fail', link_id: CI_LINK }]);
    expect(doc.exit_code).toBe(1);
    expect(ctx.process.exitCode).toBe(1);
  });

  // G28 — a CI outcome goes through the per-gate rule like every other gate:
  // a refused ADVISORY CI gate never fails the exit code, a refused REQUIRED
  // one exits 1, in the foreground and under --background alike.
  it.each([
    ['foreground', false, false, 0],
    ['foreground', false, true, 1],
    ['--background', true, false, 0],
    ['--background', true, true, 1],
  ])(
    '%s: a refused CI gate exits by its required-ness (background %s, required %s → exit %i)',
    async (_path, background, required, want) => {
      sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
        data: {
          deliverable: 'internal',
          status: 'pending_local',
          local_commands: [ciCommand],
        },
      });
      // The claim fails: the driver refuses the gate (fail closed).
      sdk.issueGateVerificationClaimGateAttemptV1.mockResolvedValue({
        error: { message: 'boom' },
        response: { status: 500 },
      });
      sdk.issueGateVerificationGateStatusV1.mockResolvedValue({
        data: ciStatus([issuedGate(required ? {} : { required: false })]),
      });
      const { ctx, written } = context();
      await gatesRunHandler.call(ctx, { ...flags, background }, ISSUE_ID);
      expect(written.join('\n')).toMatch(/refused/);
      expect(ctx.process.exitCode).toBe(want);
    },
  );

  // F-003 — the foreground path applies the same refused-on-unconfigured
  // rule (`isAdvisoryUnconfiguredOutcome`) as --background: a REQUIRED CI gate the
  // verify summary lists as `unconfigured` and the driver refuses exits 0;
  // the control, the same refusal on a gate the summary lists as configured,
  // exits 1. Only the summary's status differs between the two cases.
  it.each([
    ['unconfigured', 0],
    ['unknown', 1],
  ])(
    'foreground: a refused required CI gate the summary lists as %s exits %i',
    async (summaryStatus, want) => {
      sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
        data: {
          deliverable: 'internal',
          status: 'pending_local',
          local_commands: [ciCommand],
          gates: [{ link_id: CI_LINK, status: summaryStatus }],
        },
      });
      // The claim fails: the driver refuses the gate (fail closed).
      sdk.issueGateVerificationClaimGateAttemptV1.mockResolvedValue({
        error: { message: 'boom' },
        response: { status: 500 },
      });
      sdk.issueGateVerificationGateStatusV1.mockResolvedValue({
        data: ciStatus([issuedGate({ status: 'unconfigured' })]),
      });
      const { ctx, written } = context();
      await gatesRunHandler.call(ctx, { ...flags }, ISSUE_ID);
      expect(written.join('\n')).toMatch(/refused/);
      expect(ctx.process.exitCode).toBe(want);
    },
  );

  // DEC-5721 — not only a refusal: a FAILED required CI gate the verify
  // summary lists as `unconfigured` exits 0 on the foreground path too (the
  // `isAdvisoryUnconfiguredOutcome` rule); the control, the same failure on a
  // gate the summary lists as configured, exits 1.
  it.each([
    ['unconfigured', 0],
    ['unknown', 1],
  ])(
    'foreground: a failed required CI gate the summary lists as %s exits %i',
    async (summaryStatus, want) => {
      sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
        data: {
          deliverable: 'internal',
          status: 'pending_local',
          local_commands: [ciCommand],
          gates: [{ link_id: CI_LINK, status: summaryStatus }],
        },
      });
      sdk.issueGateVerificationReportGateResultsV1.mockResolvedValue({
        data: {
          status: 'some_fail',
          receipts: [
            {
              link_id: CI_LINK,
              accepted: true,
              recorded_status: 'fail',
              ci_run: { kind: 'finalize', run_id: 101, written: true },
            },
          ],
        },
      });
      w.views[101] = {
        status: 'completed',
        conclusion: 'failure',
        url: 'https://github.com/acme/app/actions/runs/101',
        jobs: [{ name: 'test', conclusion: 'failure' }],
      };
      const running = { data: ciStatus([inProgressGate({ run_id: 101 })]) };
      sdk.issueGateVerificationGateStatusV1
        .mockResolvedValueOnce({ data: ciStatus([issuedGate()]) })
        .mockResolvedValueOnce(running)
        .mockResolvedValueOnce(running)
        .mockResolvedValueOnce(running)
        // The wait settles the concluded run on a failing verdict...
        .mockResolvedValueOnce({
          data: ciStatus([
            issuedGate({ status: 'failing', issued_rule_hash: null }),
          ]),
        })
        // ...and the final read lists the gate failing: the server ranks
        // the written fail first (newest ledger row wins), so the gate no
        // longer reads unconfigured. The pre-run verify summary decides.
        .mockResolvedValue({
          data: ciStatus([
            issuedGate({ status: 'failing', issued_rule_hash: null }),
          ]),
        });
      const { ctx, written } = context();
      await gatesRunHandler.call(ctx, flags, ISSUE_ID);
      expect(written.join('')).toMatch(/: fail \(run 101\)/);
      expect(ctx.process.exitCode).toBe(want);
    },
  );

  // internal — under --background the unconfigured exemption is read from
  // the PRE-RUN verify summary, never from the post-report summary: once a
  // CI outcome is on the ledger the server lists the gate failing. A refused
  // required CI gate the verify summary lists as `unconfigured` exits 0 even
  // though the post-report summary lists it `fail`; the control, the same
  // refusal on a gate the verify summary lists as configured, exits 1.
  it.each([
    ['unconfigured', 0],
    ['unknown', 1],
  ])(
    '--background: a refused required CI gate the verify summary lists as %s, failing after the report, exits %i',
    async (summaryStatus, want) => {
      sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
        data: {
          deliverable: 'internal',
          status: 'pending_local',
          local_commands: [ciCommand, localCommand],
          gates: [
            { link_id: 'link-local', status: 'unknown' },
            { link_id: CI_LINK, status: summaryStatus },
          ],
        },
      });
      gatesRunDeps.run = vi.fn(() => ({
        exitCode: 0,
        stdout: 'ok\n',
        stderr: '',
      }));
      // The post-report summary lists the CI gate failing.
      sdk.issueGateVerificationReportGateResultsV1.mockResolvedValue({
        data: {
          status: 'some_fail',
          gates: [
            { link_id: 'link-local', status: 'pass' },
            { link_id: CI_LINK, status: 'fail' },
          ],
          receipts: [],
        },
      });
      // The claim fails: the driver refuses the gate (fail closed).
      sdk.issueGateVerificationClaimGateAttemptV1.mockResolvedValue({
        error: { message: 'boom' },
        response: { status: 500 },
      });
      sdk.issueGateVerificationGateStatusV1.mockResolvedValue({
        data: ciStatus([
          issuedGate({ status: 'failing', issued_rule_hash: null }),
        ]),
      });
      const { ctx, written } = context();
      await gatesRunHandler.call(ctx, { ...flags, background: true }, ISSUE_ID);
      expect(written.join('\n')).toMatch(/refused/);
      expect(ctx.process.exitCode).toBe(want);
    },
  );

  // F-008 — an advisory (required: false) CI gate never fails the exit code.
  it('a failed ADVISORY CI gate does not fail a foreground run', async () => {
    sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
      data: {
        deliverable: 'internal',
        status: 'pending_local',
        local_commands: [ciCommand],
      },
    });
    sdk.issueGateVerificationReportGateResultsV1.mockResolvedValue({
      data: {
        status: 'some_fail',
        receipts: [
          {
            link_id: CI_LINK,
            accepted: true,
            recorded_status: 'fail',
            ci_run: { kind: 'finalize', run_id: 101, written: true },
          },
        ],
      },
    });
    w.views[101] = {
      status: 'completed',
      conclusion: 'failure',
      url: 'https://github.com/acme/app/actions/runs/101',
      jobs: [{ name: 'test', conclusion: 'failure' }],
    };
    const advisoryRunning = {
      data: ciStatus([inProgressGate({ run_id: 101 }, { required: false })]),
    };
    // Reads: the op's, the orphan cancel's, the wait's first read and its
    // poll (the run concluded failure: the wait's outcome is fail), then
    // the final read.
    sdk.issueGateVerificationGateStatusV1
      .mockResolvedValueOnce({
        data: ciStatus([issuedGate({ required: false })]),
      })
      .mockResolvedValueOnce(advisoryRunning)
      .mockResolvedValueOnce(advisoryRunning)
      .mockResolvedValueOnce(advisoryRunning)
      .mockResolvedValue({
        data: ciStatus([
          issuedGate({
            status: 'failing',
            issued_rule_hash: null,
            required: false,
          }),
        ]),
      });
    const { ctx, written } = context();
    await gatesRunHandler.call(ctx, flags, ISSUE_ID);
    expect(written.join('')).toMatch(/: fail \(run 101\)/);
    expect(ctx.process.exitCode).toBe(0);
  });

  // PR #4815 review 4699056114 — through the real SDK wiring: a dispatch
  // refused 422 after the claim releases it, and the exit code stays 1.
  it('a dispatch 422 after the claim releases it through the SDK; the error and exit 1 stand', async () => {
    sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
      data: {
        deliverable: 'internal',
        status: 'pending_local',
        gates: [{ link_id: CI_LINK, status: 'unknown' }],
        local_commands: [ciCommand],
      },
    });
    sdk.issueGateVerificationReleaseGateClaimV1.mockResolvedValue({
      data: { link_id: CI_LINK, released: true },
    });
    gatesRunDeps.ciDeps = (api, out) => {
      const d = { ...ciDeps(w, api), out };
      const exec = d.exec;
      d.exec = (file, args) =>
        file === 'gh' && args[0] === 'workflow' && args[1] === 'run'
          ? Promise.resolve({
              code: 1,
              stdout: '',
              stderr: 'HTTP 422: Unexpected inputs provided',
            })
          : exec(file, args);
      return d;
    };
    const { ctx, written } = context();
    await gatesRunHandler.call(ctx, { ...flags, background: true }, ISSUE_ID);
    expect(sdk.issueGateVerificationReleaseGateClaimV1).toHaveBeenCalledWith({
      path: { id: ISSUE_ID },
      body: { link_id: CI_LINK, rule_hash: CI_RULE, claim_token: 'c1' },
    });
    expect(written.join('')).toMatch(/error GH_FAILED: .*422/);
    expect(ctx.process.exitCode).toBe(1);
  });

  it('a successful begin never calls the release', async () => {
    sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
      data: {
        deliverable: 'internal',
        status: 'pending_local',
        gates: [{ link_id: CI_LINK, status: 'unknown' }],
        local_commands: [ciCommand],
      },
    });
    sdk.issueGateVerificationReportGateResultsV1.mockResolvedValue({
      data: {
        status: 'in_progress',
        gates: [{ link_id: CI_LINK, status: 'in_progress' }],
        receipts: [
          {
            link_id: CI_LINK,
            accepted: true,
            ci_run: { kind: 'begin', run_id: 101, written: true },
          },
        ],
      },
    });
    const { ctx } = context();
    await gatesRunHandler.call(ctx, { ...flags, background: true }, ISSUE_ID);
    expect(sdk.issueGateVerificationReleaseGateClaimV1).not.toHaveBeenCalled();
    expect(ctx.process.exitCode).toBe(0);
  });

  // gate_waived — a waiver that superseded a live CI attempt is excused:
  // under --background it is folded in as waived and never fails the exit.
  it('withCiOutcomes folds a gate_waived supersession in as waived, which exits 0 under --background', () => {
    const folded = withCiOutcomes(
      {
        status: 'in_progress',
        gates: [{ link_id: CI_LINK, status: 'unknown' }],
      },
      [{ state: 'superseded', link_id: CI_LINK, reason: 'gate_waived' }],
    );
    expect(folded.gates?.[0]?.status).toBe('waived');
    expect(exitCodeOf(folded, { background: true })).toBe(0);
    const failed = withCiOutcomes(
      {
        status: 'in_progress',
        gates: [{ link_id: CI_LINK, status: 'unknown' }],
      },
      [{ state: 'superseded', link_id: CI_LINK, reason: 'rule_changed' }],
    );
    expect(exitCodeOf(failed, { background: true })).toBe(1);
  });

  // PR #4815 review 4699056056 — after a push, a gate in_progress on the old
  // commit's run is never followed as if it gated HEAD.
  describe('a gate in_progress on a run for another commit than HEAD', () => {
    const NEW_HEAD = 'b'.repeat(40);
    const inProgressAtVerify = {
      data: {
        deliverable: 'internal',
        status: 'in_progress',
        gates: [{ link_id: CI_LINK, status: 'in_progress' }],
        local_commands: [],
      },
    };

    for (const background of [false, true]) {
      it(`without --rerun${background ? ' (--background)' : ''} refuses HEAD_MOVED, exit 1, and neither waits nor reports`, async () => {
        w.head = NEW_HEAD;
        w.remoteHeads = { 'acme/app feat': NEW_HEAD };
        sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue(
          inProgressAtVerify,
        );
        sdk.issueGateVerificationGateStatusV1.mockResolvedValue({
          data: ciStatus([inProgressGate()]),
        });
        const { ctx, written } = context();
        await gatesRunHandler.call(ctx, { ...flags, background }, ISSUE_ID);
        const text = written.join('');
        expect(text).toMatch(/error HEAD_MOVED: .*run 123 .*--rerun/);
        expect(ctx.process.exitCode).toBe(1);
        expect(
          sdk.issueGateVerificationReportGateResultsV1,
        ).not.toHaveBeenCalled();
        expect(w.calls.some((c) => c.args[0] === 'run')).toBe(false);
      });
    }

    it('with HEAD unchanged it still follows the bound run (no refusal)', async () => {
      w.views = {
        123: {
          status: 'completed',
          conclusion: 'success',
          url: 'https://github.com/acme/app/actions/runs/123',
          jobs: [{ name: 'test', conclusion: 'success' }],
        },
      };
      sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue(
        inProgressAtVerify,
      );
      sdk.issueGateVerificationGateStatusV1.mockResolvedValue({
        data: ciStatus([inProgressGate()]),
      });
      sdk.issueGateVerificationReportGateResultsV1.mockResolvedValue({
        data: {
          receipts: [
            {
              link_id: CI_LINK,
              accepted: true,
              recorded_status: 'pass',
              ci_run: { kind: 'finalize', run_id: 123, written: true },
            },
          ],
        },
      });
      const { ctx, written } = context();
      await gatesRunHandler.call(ctx, { ...flags, background: true }, ISSUE_ID);
      expect(written.join('')).not.toMatch(/HEAD_MOVED/);
      expect(ctx.process.exitCode).toBe(0);
    });

    it('--rerun retires the old run (final report) and dispatches a new run for HEAD under the re-issued attempt', async () => {
      w.head = NEW_HEAD;
      w.remoteHeads = { 'acme/app feat': NEW_HEAD };
      w.views = {
        123: {
          status: 'completed',
          conclusion: 'cancelled',
          url: 'https://github.com/acme/app/actions/runs/123',
          jobs: [],
        },
      };
      sdk.issueGateVerificationVerifyGatesV1
        .mockResolvedValueOnce(inProgressAtVerify)
        .mockResolvedValue({
          data: {
            deliverable: 'internal',
            status: 'pending_local',
            gates: [{ link_id: CI_LINK, status: 'fail' }],
            local_commands: [ciCommand],
          },
        });
      sdk.issueGateVerificationGateStatusV1
        .mockResolvedValueOnce({ data: ciStatus([inProgressGate()]) })
        .mockResolvedValue({
          data: ciStatus([issuedGate({ status: 'failing' })]),
        });
      const reports: ReportCall[] = [];
      sdk.issueGateVerificationReportGateResultsV1.mockImplementation(
        (call: ReportCall) => {
          reports.push(call);
          const run = call.body.results[0]?.['ci_run'] as { run_id: number };
          return Promise.resolve({
            data: {
              status: 'in_progress',
              gates: [{ link_id: CI_LINK, status: 'in_progress' }],
              receipts: [
                run.run_id === 123
                  ? {
                      link_id: CI_LINK,
                      accepted: true,
                      recorded_status: 'fail',
                      ci_run: { kind: 'finalize', run_id: 123, written: true },
                    }
                  : {
                      link_id: CI_LINK,
                      accepted: true,
                      ci_run: {
                        kind: 'begin',
                        run_id: run.run_id,
                        written: true,
                      },
                    },
              ],
            },
          });
        },
      );
      const { ctx, written } = context();
      await gatesRunHandler.call(
        ctx,
        { ...flags, rerun: true, background: true },
        ISSUE_ID,
      );
      // The old run's final report, then a begin for a run dispatched for HEAD.
      const runs = reports.map(
        (r) =>
          r.body.results[0]?.['ci_run'] as { run_id: number; head_sha: string },
      );
      expect(runs[0]).toMatchObject({ run_id: 123, head_sha: 'a'.repeat(40) });
      expect(runs[1]).toMatchObject({ run_id: 101, head_sha: NEW_HEAD });
      expect(
        w.calls.some(
          (c) => c.args[0] === 'workflow' && c.args.includes(`sha=${NEW_HEAD}`),
        ),
      ).toBe(true);
      expect(written.join('')).not.toMatch(/SHA_NOT_PUSHED_HEAD/);
      expect(sdk.issueGateVerificationVerifyGatesV1).toHaveBeenCalledTimes(2);
      expect(ctx.process.exitCode).toBe(0);
    });
  });

  // PR #4815 review — the CLI-side fixes to the moved-HEAD --rerun path.
  describe('moved-HEAD --rerun review fixes', () => {
    const NEW_HEAD = 'b'.repeat(40);
    const atVerify = {
      data: {
        deliverable: 'internal',
        status: 'in_progress',
        gates: [{ link_id: CI_LINK, status: 'in_progress' }],
        local_commands: [],
      },
    };

    it('--rerun refuses SHA_NOT_PUSHED_HEAD BEFORE cancelling the old run when HEAD is not pushed', async () => {
      w.head = NEW_HEAD; // remoteHeads still has the old head
      w.views = {
        123: {
          status: 'in_progress',
          conclusion: null,
          url: 'https://github.com/acme/app/actions/runs/123',
          jobs: [],
        },
      };
      sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue(atVerify);
      sdk.issueGateVerificationGateStatusV1.mockResolvedValue({
        data: ciStatus([inProgressGate()]),
      });
      const { ctx, written } = context();
      await gatesRunHandler.call(
        ctx,
        { ...flags, rerun: true, background: true },
        ISSUE_ID,
      );
      expect(written.join('')).toMatch(
        /SHA_NOT_PUSHED_HEAD|not the pushed head/,
      );
      expect(
        w.calls.some((c) => c.args[0] === 'run' && c.args[1] === 'cancel'),
      ).toBe(false);
      expect(w.calls.some((c) => c.args[0] === 'workflow')).toBe(false);
      expect(sdk.issueGateVerificationVerifyGatesV1).toHaveBeenCalledTimes(1);
      expect(ctx.process.exitCode).toBe(1);
    });

    it("the second verify's command for ANOTHER CI gate is dispatched too, never stranded", async () => {
      w.head = NEW_HEAD;
      w.remoteHeads = { 'acme/app feat': NEW_HEAD };
      w.views = {
        123: {
          status: 'completed',
          conclusion: 'cancelled',
          url: 'https://github.com/acme/app/actions/runs/123',
          jobs: [],
        },
      };
      const otherCommand = {
        ...ciCommand,
        link_id: '01a1a3da-0000-7000-8000-0000000000aa',
        rule_hash: 'e7.beef',
        op: {
          op: { ...CI_OP, levr_gate: '01a1a3da-0000-7000-8000-0000000000aa' },
        },
      };
      sdk.issueGateVerificationVerifyGatesV1
        .mockResolvedValueOnce(atVerify)
        .mockResolvedValue({
          data: {
            deliverable: 'internal',
            status: 'pending_local',
            gates: [],
            local_commands: [ciCommand, otherCommand],
          },
        });
      sdk.issueGateVerificationGateStatusV1
        .mockResolvedValueOnce({ data: ciStatus([inProgressGate()]) })
        .mockResolvedValue({
          data: ciStatus([issuedGate({ status: 'failing' })]),
        });
      sdk.issueGateVerificationReportGateResultsV1.mockImplementation(
        (call: ReportCall) => {
          const run = call.body.results[0]?.['ci_run'] as { run_id: number };
          return Promise.resolve({
            data: {
              status: 'in_progress',
              gates: [],
              receipts: [
                run.run_id === 123
                  ? {
                      link_id: CI_LINK,
                      accepted: true,
                      recorded_status: 'fail',
                      ci_run: { kind: 'finalize', run_id: 123, written: true },
                    }
                  : {
                      link_id: String(call.body.results[0]?.['link_id']),
                      accepted: true,
                      ci_run: {
                        kind: 'begin',
                        run_id: run.run_id,
                        written: true,
                      },
                    },
              ],
            },
          });
        },
      );
      const { ctx } = context();
      await gatesRunHandler.call(
        ctx,
        { ...flags, rerun: true, background: true },
        ISSUE_ID,
      );
      const dispatched = w.calls.filter(
        (c) => c.args[0] === 'workflow' && c.args[1] === 'run',
      );
      expect(
        dispatched.some((c) =>
          c.args.some((a) =>
            a.includes('01a1a3da-0000-7000-8000-0000000000aa'),
          ),
        ),
      ).toBe(true);
      expect(
        dispatched.some((c) => c.args.some((a) => a.includes(CI_LINK))),
      ).toBe(true);
    });
  });

  // PR #4815 gate-judge fixes — local gates and the moved-HEAD paths.
  describe('moved-HEAD local gates', () => {
    const NEW_HEAD = 'b'.repeat(40);
    const gateAtVerify = {
      deliverable: 'internal',
      status: 'in_progress',
      gates: [{ link_id: CI_LINK, status: 'in_progress' }],
    };

    it('--rerun runs and reports the shell command the second verify re-issues, never stranding it', async () => {
      w.head = NEW_HEAD;
      w.remoteHeads = { 'acme/app feat': NEW_HEAD };
      w.views = {
        123: {
          status: 'completed',
          conclusion: 'cancelled',
          url: 'https://github.com/acme/app/actions/runs/123',
          jobs: [],
        },
      };
      gatesRunDeps.run = vi.fn(() => ({
        exitCode: 0,
        stdout: 'ok\n',
        stderr: '',
      }));
      sdk.issueGateVerificationVerifyGatesV1
        .mockResolvedValueOnce({
          data: { ...gateAtVerify, local_commands: [] },
        })
        .mockResolvedValue({
          data: {
            deliverable: 'internal',
            status: 'pending_local',
            gates: [],
            local_commands: [ciCommand, localCommand],
          },
        });
      sdk.issueGateVerificationGateStatusV1
        .mockResolvedValueOnce({ data: ciStatus([inProgressGate()]) })
        .mockResolvedValue({
          data: ciStatus([issuedGate({ status: 'failing' })]),
        });
      const reports: ReportCall[] = [];
      sdk.issueGateVerificationReportGateResultsV1.mockImplementation(
        (call: ReportCall) => {
          reports.push(call);
          const first = call.body.results[0] ?? {};
          const run = first['ci_run'] as { run_id: number } | undefined;
          return Promise.resolve({
            data: {
              status: 'in_progress',
              gates: [],
              receipts: [
                !run
                  ? { link_id: 'link-local', accepted: true }
                  : run.run_id === 123
                    ? {
                        link_id: CI_LINK,
                        accepted: true,
                        recorded_status: 'fail',
                        ci_run: {
                          kind: 'finalize',
                          run_id: 123,
                          written: true,
                        },
                      }
                    : {
                        link_id: CI_LINK,
                        accepted: true,
                        ci_run: {
                          kind: 'begin',
                          run_id: run.run_id,
                          written: true,
                        },
                      },
              ],
            },
          });
        },
      );
      const { ctx } = context();
      await gatesRunHandler.call(
        ctx,
        { ...flags, rerun: true, background: true },
        ISSUE_ID,
      );
      expect(gatesRunDeps.run).toHaveBeenCalledTimes(1);
      expect(
        reports.some((r) => r.body.results[0]?.['link_id'] === 'link-local'),
      ).toBe(true);
    });

    for (const background of [false, true]) {
      it(`without --rerun${background ? ' (--background)' : ''} the local gates run and are reported first, then HEAD_MOVED is refused (exit 1) with nothing dispatched`, async () => {
        w.head = NEW_HEAD;
        w.remoteHeads = { 'acme/app feat': NEW_HEAD };
        gatesRunDeps.run = vi.fn(() => ({
          exitCode: 0,
          stdout: 'ok\n',
          stderr: '',
        }));
        sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
          data: { ...gateAtVerify, local_commands: [localCommand] },
        });
        sdk.issueGateVerificationGateStatusV1.mockResolvedValue({
          data: ciStatus([inProgressGate()]),
        });
        sdk.issueGateVerificationReportGateResultsV1.mockResolvedValue({
          data: {
            status: 'in_progress',
            gates: [{ link_id: 'link-local', status: 'pass' }],
            receipts: [{ link_id: 'link-local', accepted: true }],
          },
        });
        const { ctx, written } = context();
        await gatesRunHandler.call(ctx, { ...flags, background }, ISSUE_ID);
        expect(gatesRunDeps.run).toHaveBeenCalledTimes(1);
        expect(
          sdk.issueGateVerificationReportGateResultsV1,
        ).toHaveBeenCalledTimes(1);
        expect(written.join('')).toMatch(/error HEAD_MOVED: .*run 123/);
        expect(ctx.process.exitCode).toBe(1);
        expect(w.calls.some((c) => c.args[0] === 'workflow')).toBe(false);
        expect(
          w.calls.some((c) => c.args[0] === 'run' && c.args[1] === 'cancel'),
        ).toBe(false);
      });
    }
  });

  // PR #4815 — the moved-HEAD early return and the per-gate exit rule.
  describe('moved-HEAD refusal: guided gates and the per-gate exit code', () => {
    const NEW_HEAD = 'b'.repeat(40);
    const guided = {
      gate_type: 'guided',
      instruction: 'Walk through the app at 375px',
      link_id: 'link-guided',
      test_name: 'Manual walkthrough',
    };
    const moved = (
      gate: Record<string, unknown> = {},
      local: unknown[] = [],
    ) => {
      w.head = NEW_HEAD;
      w.remoteHeads = { 'acme/app feat': NEW_HEAD };
      sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
        data: {
          deliverable: 'internal',
          status: 'in_progress',
          gates: [{ link_id: CI_LINK, status: 'in_progress' }],
          local_commands: local,
          manual_tasks: [guided],
        },
      });
      sdk.issueGateVerificationGateStatusV1.mockResolvedValue({
        data: ciStatus([inProgressGate({}, gate)]),
      });
    };

    for (const background of [false, true]) {
      it(`with no local command${background ? ' (--background)' : ''} the refusal still lists guided gates`, async () => {
        moved();
        const { ctx, written } = context();
        await gatesRunHandler.call(ctx, { ...flags, background }, ISSUE_ID);
        const text = written.join('');
        expect(text).toMatch(/error HEAD_MOVED/);
        expect(text).toMatch(/guided gate\(s\)/);
        expect(text).toContain('Walk through the app at 375px');
        expect(ctx.process.exitCode).toBe(1);
      });

      it(`with no local command${background ? ' (--background)' : ''} --json carries the guided gates`, async () => {
        moved();
        const { ctx, written } = context();
        await gatesRunHandler.call(
          ctx,
          { ...flags, background, json: true },
          ISSUE_ID,
        );
        const doc = JSON.parse(
          written.filter((l) => l.trim().startsWith('{')).join(''),
        ) as {
          verify: { manual_tasks: unknown[] };
          ci: { outcomes: Array<{ code: string }> };
          exit_code: number;
        };
        expect(doc.verify.manual_tasks).toHaveLength(1);
        expect(doc.ci.outcomes[0]?.code).toBe('HEAD_MOVED');
        expect(doc.exit_code).toBe(1);
      });
    }

    it('a refused ADVISORY gate never makes the exit code 1 (no local command)', async () => {
      moved({ required: false });
      const { ctx, written } = context();
      await gatesRunHandler.call(ctx, flags, ISSUE_ID);
      expect(written.join('')).toMatch(/error HEAD_MOVED/);
      expect(ctx.process.exitCode).toBe(0);
    });

    it('a refused REQUIRED gate makes the exit code 1', async () => {
      moved({ required: true });
      const { ctx } = context();
      await gatesRunHandler.call(ctx, flags, ISSUE_ID);
      expect(ctx.process.exitCode).toBe(1);
    });

    it('a refused ADVISORY gate does not fail a run whose local gates passed', async () => {
      moved({ required: false }, [localCommand]);
      gatesRunDeps.run = vi.fn(() => ({
        exitCode: 0,
        stdout: 'ok\n',
        stderr: '',
      }));
      sdk.issueGateVerificationReportGateResultsV1.mockResolvedValue({
        data: {
          status: 'in_progress',
          gates: [
            { link_id: 'link-local', status: 'pass' },
            { link_id: CI_LINK, status: 'in_progress' },
          ],
          receipts: [{ link_id: 'link-local', accepted: true }],
        },
      });
      const { ctx } = context();
      await gatesRunHandler.call(ctx, flags, ISSUE_ID);
      expect(ctx.process.exitCode).toBe(0);
    });

    it('a refused REQUIRED gate fails a run whose local gates passed', async () => {
      moved({ required: true }, [localCommand]);
      gatesRunDeps.run = vi.fn(() => ({
        exitCode: 0,
        stdout: 'ok\n',
        stderr: '',
      }));
      sdk.issueGateVerificationReportGateResultsV1.mockResolvedValue({
        data: {
          status: 'in_progress',
          gates: [{ link_id: 'link-local', status: 'pass' }],
          receipts: [{ link_id: 'link-local', accepted: true }],
        },
      });
      const { ctx } = context();
      await gatesRunHandler.call(ctx, flags, ISSUE_ID);
      expect(ctx.process.exitCode).toBe(1);
    });
  });

  it('withCiOutcomes leaves a waived gate waived whatever the CI outcome', () => {
    for (const o of [
      { state: 'refused', link_id: CI_LINK, code: 'HEAD_MOVED', reason: 'x' },
      { state: 'superseded', link_id: CI_LINK, reason: 'rule_changed' },
      { state: 'in_progress', link_id: CI_LINK },
    ] as const) {
      const folded = withCiOutcomes(
        {
          status: 'all_pass',
          gates: [{ link_id: CI_LINK, status: 'waived' }],
        },
        [o as never],
      );
      expect(folded.gates?.[0]?.status).toBe('waived');
      expect(exitCodeOf(folded, { background: true })).toBe(0);
    }
  });

  // PR #4815 review — what the first verify carries on a dry run.
  describe('verify body intent', () => {
    it('a --dry-run verify carries intent check; a real run sends none', async () => {
      sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
        data: {
          deliverable: 'internal',
          status: 'pending_local',
          local_commands: [ciCommand],
        },
      });
      const dry = context();
      await gatesRunHandler.call(
        dry.ctx,
        { ...flags, 'dry-run': true },
        ISSUE_ID,
      );
      const dryCall = sdk.issueGateVerificationVerifyGatesV1.mock
        .calls[0]?.[0] as {
        body?: Record<string, unknown>;
      };
      expect(dryCall.body).toMatchObject({ intent: 'check' });
      sdk.issueGateVerificationVerifyGatesV1.mockClear();
      const real = context();
      await gatesRunHandler.call(
        real.ctx,
        { ...flags, background: true },
        ISSUE_ID,
      );
      const realCall = sdk.issueGateVerificationVerifyGatesV1.mock
        .calls[0]?.[0] as {
        body?: Record<string, unknown>;
      };
      expect(realCall.body?.['intent']).toBeUndefined();
    });
  });

  // F-014 (internal) — an unreadable gate status on --rerun refuses the
  // gate, and the orphan cancel and outcome printing still run.
  it('--rerun with gate status unreadable refuses the in_progress gate and still reaches the orphan cancel', async () => {
    sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue({
      data: {
        deliverable: 'internal',
        status: 'in_progress',
        gates: [{ link_id: CI_LINK, status: 'in_progress' }],
        local_commands: [],
      },
    });
    sdk.issueGateVerificationGateStatusV1
      .mockResolvedValueOnce({
        error: { message: 'boom' },
        response: { status: 503 },
      })
      .mockResolvedValue({
        data: ciStatus(
          [issuedGate()],
          [
            {
              link_id: CI_LINK,
              run_id: 77,
              run_url: null,
              repository: 'acme/app',
              reason: 'rebound',
              rule_hash: CI_RULE,
              head_sha: 'a'.repeat(40),
            },
          ],
        ),
      });
    const { ctx, written } = context();
    await gatesRunHandler.call(
      ctx,
      { ...flags, rerun: true, background: true },
      ISSUE_ID,
    );
    // logger.error writes `error <message>` in this context.
    expect(written.join('')).toMatch(/error .*gate-status failed/);
    expect(written.join('')).toMatch(/refused API_FAILED/);
    // The orphan read happened after the failed one.
    expect(sdk.issueGateVerificationGateStatusV1).toHaveBeenCalledTimes(2);
    expect(
      w.calls.some((c) => c.args.join(' ').startsWith('run view 77')),
    ).toBe(true);
    expect(ctx.process.exitCode).toBe(1);
  });

  it('runLocalCommands refuses a ci_workflow op outright (fail_closed): it belongs to runCiWorkflowOp', () => {
    const run = vi.fn();
    expect(() => runLocalCommands([ciCommand], run)).toThrow(/runCiWorkflowOp/);
    expect(run).not.toHaveBeenCalled();
  });
});

// G28 — under --background the exit code comes from the per-gate statuses.
describe('internal — exitCodeOf under --background', () => {
  const bg = { background: true };
  // F-008 — unconfigured and advisory gates never fail the exit code.
  it('is 0 with an unconfigured gate, or a failing gate the advisory set names', () => {
    expect(
      exitCodeOf(
        {
          status: 'in_progress',
          gates: [{ status: 'unconfigured' }, { status: 'in_progress' }],
        },
        bg,
      ),
    ).toBe(0);
    expect(
      exitCodeOf(
        {
          status: 'in_progress',
          gates: [
            { link_id: 'adv', status: 'fail' },
            { link_id: 'ci', status: 'in_progress' },
          ],
        },
        { background: true, advisory: new Set(['adv']) },
      ),
    ).toBe(0);
    expect(
      exitCodeOf(
        {
          status: 'in_progress',
          gates: [
            { link_id: 'req', status: 'fail' },
            { link_id: 'ci', status: 'in_progress' },
          ],
        },
        { background: true, advisory: new Set(['adv']) },
      ),
    ).toBe(1);
  });

  // Judge point (a): unconfigured is advisory (internal), so a CI outcome
  // refused on an unconfigured gate never fails the --background exit code.
  it('is 0 when a CI outcome on an unconfigured gate is refused; a refused configured gate is still 1', () => {
    const summary = {
      status: 'in_progress',
      gates: [
        { link_id: 'unc', status: 'unconfigured' },
        { link_id: 'ci', status: 'in_progress' },
      ],
    };
    const refused = (link_id: string) => ({
      state: 'refused' as const,
      link_id,
      code: 'GATE_UNCONFIGURED',
      reason: 'no binding',
    });
    const folded = withCiOutcomes(summary, [refused('unc')]);
    expect(folded.gates).toContainEqual({
      link_id: 'unc',
      status: 'unconfigured',
    });
    expect(exitCodeOf(folded, bg)).toBe(0);
    // Control: the same refusal on a configured (in_progress) gate fails.
    expect(exitCodeOf(withCiOutcomes(summary, [refused('ci')]), bg)).toBe(1);
    // A real verdict still replaces the status.
    expect(
      withCiOutcomes(summary, [{ state: 'pass', link_id: 'unc' }]).gates,
    ).toContainEqual({ link_id: 'unc', status: 'pass' });
  });

  // DEC-5721 — EVERY outcome on an unconfigured gate is advisory, not only a
  // refusal: fail, superseded and in_progress keep `unconfigured` and exit 0
  // under --background; the same outcome on a configured gate is still 1
  // (in_progress excepted: it is a success under --background anyway).
  // Each row builds a fully typed outcome for a link: a malformed row does
  // not compile (no cast).
  const outcomeRows: ReadonlyArray<
    readonly [string, (link_id: string) => CiGateOutcome]
  > = [
    ['fail', (link_id) => ({ state: 'fail', link_id })],
    [
      'superseded',
      (link_id) => ({
        state: 'superseded',
        link_id,
        run_id: 7,
        reason: 'a newer run replaced it',
      }),
    ],
  ];
  it.each(outcomeRows)(
    'is 0 when a CI outcome on an unconfigured gate is %s; on a configured gate it is still 1',
    (_name, on) => {
      const summary = {
        status: 'in_progress',
        gates: [
          { link_id: 'unc', status: 'unconfigured' },
          { link_id: 'ci', status: 'in_progress' },
        ],
      };
      const folded = withCiOutcomes(summary, [on('unc')]);
      expect(folded.gates).toContainEqual({
        link_id: 'unc',
        status: 'unconfigured',
      });
      expect(exitCodeOf(folded, bg)).toBe(0);
      expect(exitCodeOf(withCiOutcomes(summary, [on('ci')]), bg)).toBe(1);
    },
  );

  // internal — a `recorded` verdict (judged, DEC-4750) is the exception the
  // predicate names besides `pass`: on an unconfigured gate it is not held as
  // unconfigured but replaces the status with `pass`, and exits 0.
  it('folds a recorded CI outcome on an unconfigured gate to pass (exit 0)', () => {
    const summary = {
      status: 'in_progress',
      gates: [{ link_id: 'unc', status: 'unconfigured' }],
    };
    const recorded: CiGateOutcome = {
      state: 'recorded',
      link_id: 'unc',
      status: 'passing',
      run_id: 9,
    };
    expect(isAdvisoryUnconfiguredOutcome(recorded, 'unconfigured')).toBe(false);
    const folded = withCiOutcomes(summary, [recorded]);
    expect(folded.gates).toContainEqual({ link_id: 'unc', status: 'pass' });
    expect(exitCodeOf(folded, bg)).toBe(0);
  });

  // internal — the pre-run unconfigured set holds a gate the post-report
  // summary already lists failing; without it the same outcome is a fail.
  it('holds a failed CI outcome as unconfigured when the pre-run set names the gate, though the summary lists it fail', () => {
    const summary = {
      status: 'some_fail',
      gates: [{ link_id: 'unc', status: 'fail' }],
    };
    const failed: CiGateOutcome = { state: 'fail', link_id: 'unc' };
    const held = withCiOutcomes(summary, [failed], new Set(['unc']));
    expect(held.gates).toContainEqual({
      link_id: 'unc',
      status: 'unconfigured',
    });
    expect(exitCodeOf(held, bg)).toBe(0);
    expect(exitCodeOf(withCiOutcomes(summary, [failed]), bg)).toBe(1);
  });

  // G28 — a CI gate the summary does not list is added under the same
  // unconfigured rule: the pre-run set holds its fail or superseded too.
  it('holds a failed or superseded CI outcome as unconfigured when the pre-run set names a gate the summary does not list', () => {
    const summary = {
      status: 'all_pass',
      gates: [{ link_id: 'ok', status: 'pass' }],
    };
    const outcomes: CiGateOutcome[] = [
      { state: 'fail', link_id: 'unc' },
      {
        state: 'superseded',
        link_id: 'unc2',
        reason: 'a newer run replaced it',
      },
    ];
    for (const o of outcomes) {
      const held = withCiOutcomes(summary, [o], new Set([o.link_id]));
      expect(held.gates).toContainEqual({
        link_id: o.link_id,
        gate_type: 'ci_workflow',
        status: 'unconfigured',
      });
      expect(exitCodeOf(held, bg)).toBe(0);
      expect(exitCodeOf(withCiOutcomes(summary, [o]), bg)).toBe(1);
    }
  });

  it('keeps unconfigured for an in_progress CI outcome on an unconfigured gate (exit 0)', () => {
    const summary = {
      status: 'in_progress',
      gates: [{ link_id: 'unc', status: 'unconfigured' }],
    };
    const folded = withCiOutcomes(summary, [
      {
        state: 'in_progress',
        link_id: 'unc',
        run_id: 8,
        run_url: 'https://github.com/acme/app/actions/runs/8',
      },
    ]);
    expect(folded.gates).toContainEqual({
      link_id: 'unc',
      status: 'unconfigured',
    });
    expect(exitCodeOf(folded, bg)).toBe(0);
  });

  it('is 0 only when no gate failed and every gate not passed is in_progress', () => {
    expect(
      exitCodeOf(
        {
          status: 'in_progress',
          gates: [{ status: 'pass' }, { status: 'in_progress' }],
        },
        bg,
      ),
    ).toBe(0);
    expect(
      exitCodeOf(
        {
          status: 'in_progress',
          gates: [{ status: 'fail' }, { status: 'in_progress' }],
        },
        bg,
      ),
    ).toBe(1);
    expect(
      exitCodeOf(
        {
          status: 'in_progress',
          gates: [{ status: 'unknown' }, { status: 'in_progress' }],
        },
        bg,
      ),
    ).toBe(1);
  });

  it('never trusts an all_pass summary alone: a listed failed or pending gate, or no gates at all, exits 1', () => {
    expect(
      exitCodeOf({ status: 'all_pass', gates: [{ status: 'fail' }] }, bg),
    ).toBe(1);
    expect(
      exitCodeOf({ status: 'all_pass', gates: [{ status: 'unknown' }] }, bg),
    ).toBe(1);
    expect(exitCodeOf({ status: 'all_pass', gates: [] }, bg)).toBe(1);
    expect(
      exitCodeOf({ status: 'all_pass', gates: [{ status: 'pass' }] }, bg),
    ).toBe(0);
  });

  // DEC-2953 — the exit code is exactly the per-gate rule: the summary
  // status is never read under --background.
  it('ignores the summary status: the listed gates alone decide', () => {
    const ok = [{ status: 'pass' }, { status: 'in_progress' }];
    for (const status of ['some_fail', 'pending_local', 'unknown', '']) {
      expect(exitCodeOf({ status, gates: ok }, bg)).toBe(0);
      expect(
        exitCodeOf({ status, gates: [...ok, { status: 'fail' }] }, bg),
      ).toBe(1);
    }
    expect(
      exitCodeOf(
        { status: 'some_fail', gates: [{ status: 'not_applicable' }] },
        bg,
      ),
    ).toBe(0);
    // A required dead gate still makes it 1.
    expect(
      exitCodeOf(
        {
          status: 'in_progress',
          gates: ok,
          dead_gates: [{ link_id: 'x', reason: 'test_deleted' }],
        },
        bg,
      ),
    ).toBe(1);
  });

  it('in_progress is success only under the flag', () => {
    const summary = {
      status: 'in_progress',
      gates: [{ status: 'pass' }, { status: 'in_progress' }],
    };
    expect(exitCodeOf(summary)).toBe(1);
    expect(exitCodeOf(summary, bg)).toBe(0);
    // Not even under an all_pass status.
    expect(
      exitCodeOf({ status: 'all_pass', gates: [{ status: 'in_progress' }] }),
    ).toBe(1);
  });
});

// G28 — outside --background an in_progress gate, advisory included, is
// never success for the exit code.
describe('internal — foregroundExitOf', () => {
  const g = (
    status: string,
    extra: Partial<GateStatusGate> = {},
  ): GateStatusGate => ({
    link_id: 'l',
    status,
    issued_rule_hash: null,
    in_progress: null,
    ...extra,
  });

  it('is 0 when every required gate passed and nothing is in_progress', () => {
    expect(
      foregroundExitOf(
        {
          gates: [g('passing'), g('unknown', { required: false })],
          orphaned_runs: [],
        },
        [],
      ).exitCode,
    ).toBe(0);
  });

  it('is 1 when an ADVISORY gate is still in_progress, by status or by its live run', () => {
    const byStatus = foregroundExitOf(
      {
        gates: [g('passing'), g('in_progress', { required: false })],
        orphaned_runs: [],
      },
      [],
    );
    expect(byStatus.exitCode).toBe(1);
    expect(byStatus.line).toMatch(/in_progress/);
    expect(
      foregroundExitOf(
        {
          gates: [g('passing'), inProgressGate({}, { required: false })],
          orphaned_runs: [],
        },
        [],
      ).exitCode,
    ).toBe(1);
  });

  // F-008 — unconfigured is advisory (internal D3): never a failure.
  it('is 0 with a REQUIRED unconfigured gate', () => {
    expect(
      foregroundExitOf(
        { gates: [g('passing'), g('unconfigured')], orphaned_runs: [] },
        [],
      ).exitCode,
    ).toBe(0);
  });

  // internal — a gate the pre-run verify summary listed unconfigured is
  // exempt though the final read lists it failing; it is NOT exempt from the
  // in_progress rule (G28: in_progress is success only under --background).
  it('exempts a failing gate the pre-run unconfigured set names, but never an in_progress one', () => {
    const unc = new Set(['u']);
    expect(
      foregroundExitOf(
        {
          gates: [g('passing'), g('failing', { link_id: 'u' })],
          orphaned_runs: [],
        },
        [],
        unc,
      ).exitCode,
    ).toBe(0);
    expect(
      foregroundExitOf(
        {
          gates: [g('passing'), g('failing', { link_id: 'other' })],
          orphaned_runs: [],
        },
        [],
        unc,
      ).exitCode,
    ).toBe(1);
    expect(
      foregroundExitOf(
        {
          gates: [g('passing'), g('in_progress', { link_id: 'u' })],
          orphaned_runs: [],
        },
        [],
        unc,
      ).exitCode,
    ).toBe(1);
  });

  it('is 1 on a required gate not passing, or a required dead gate', () => {
    expect(
      foregroundExitOf({ gates: [g('failing')], orphaned_runs: [] }, [])
        .exitCode,
    ).toBe(1);
    expect(
      foregroundExitOf({ gates: [g('passing')], orphaned_runs: [] }, [
        { link_id: 'd', required: true },
      ]).exitCode,
    ).toBe(1);
  });
});

// [issue:internal] D6.5 — a ux_flow task is walked by the agent and judged
// by `levr gates judge`: `gates run` lists it with its walk instruction and
// that command, and never runs or reports it.
describe('internal D6.5 — a ux_flow task in levr gates run', () => {
  const JUDGE_COMMAND =
    "npx '@levr-one/cli@^0.16.0' gates judge internal --link link-ux --recording <recording-id>";
  const uxTask = {
    gate_type: 'ux_flow',
    instruction: [
      'Walk this flow in Levr Browser with recording on: Open Settings and rename the workspace',
      'What the user should see: The new name in the page header',
      `6. Put the recording's id in this command and run it: ${JUDGE_COMMAND}`,
    ].join('\n'),
    expected: 'The new name in the page header',
    link_id: 'link-ux',
    test_name: 'Rename the workspace',
    step_ids: [],
    ux_flow: {
      task: 'Open Settings and rename the workspace',
      should_see: 'The new name in the page header',
      command: JUDGE_COMMAND,
    },
  };
  const verifyWith = (task: Record<string, unknown>) => ({
    data: {
      deliverable: 'internal',
      status: 'pending_local',
      gates: [{ link_id: 'link-1', gate_type: 'file_exists', status: 'pass' }],
      local_commands: [
        {
          gate_type: 'file_exists',
          command: 'yarn playwright test',
          expected: 'exit 0',
          link_id: 'link-1',
          test_name: 'E2E suite passes',
        },
      ],
      manual_tasks: [task],
    },
  });

  beforeEach(() => {
    vi.clearAllMocks();
    sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue(
      verifyWith(uxTask),
    );
    sdk.issueGateVerificationReportGateResultsV1.mockResolvedValue({
      data: {
        deliverable: 'internal',
        status: 'all_pass',
        gates_passing: 1,
        gates_total: 1,
        gates: [],
        receipts: [],
      },
    });
    gatesRunDeps.run = vi.fn(() => ({
      exitCode: 0,
      stdout: 'ok\n',
      stderr: '',
    }));
    gatesRunDeps.resolveShell = () => ({ file: '/bin/bash' });
  });

  it('lists a ux_flow task with its levr gates judge command and never runs it', async () => {
    const { ctx, written } = context();
    await gatesRunHandler.call(ctx, flags, ISSUE_ID);

    const lines = written.join('').split('\n');
    // The command on a line of its own, ready to run after the walk.
    expect(lines).toContain(`    judge command: ${JUDGE_COMMAND}`);
    // The walk instruction is listed, under the UX flow heading, never as
    // a guided gate to report with step_results.
    expect(lines).toContain(
      '    Walk this flow in Levr Browser with recording on: Open Settings and rename the workspace',
    );
    expect(lines.some((l) => l.includes('UX flow check(s)'))).toBe(true);
    expect(lines.some((l) => l.includes('guided gate(s)'))).toBe(false);
    // Only the local command ran, and only it was reported.
    expect(gatesRunDeps.run).toHaveBeenCalledTimes(1);
    expect(gatesRunDeps.run).toHaveBeenCalledWith(
      'yarn playwright test',
      expect.any(Number),
    );
    const reported = (
      sdk.issueGateVerificationReportGateResultsV1.mock
        .calls[0]![0] as ReportCall
    ).body.results;
    expect(reported.map((r) => r['link_id'])).toEqual(['link-1']);
    expect(ctx.process.exitCode).toBe(0);
  });

  it('lists a ux_flow task without running it or failing the dry run', async () => {
    const dry = { ...flags, 'dry-run': true };
    const { ctx, written } = context();
    await gatesRunHandler.call(ctx, dry, ISSUE_ID);

    expect(gatesRunDeps.run).not.toHaveBeenCalled();
    expect(sdk.issueGateVerificationReportGateResultsV1).not.toHaveBeenCalled();
    const listing = JSON.parse(written[0]!) as {
      commands: Array<{ link_id: string }>;
    };
    // Not a command to run: no recording exists yet.
    expect(listing.commands.map((c) => c.link_id)).toEqual(['link-1']);
    expect(written.join('').split('\n')).toContain(
      `    judge command: ${JUDGE_COMMAND}`,
    );
    // Every listed gate passes, so the ux_flow task does not fail it.
    expect(ctx.process.exitCode).toBe(0);

    // The same dry run with the task as a plain guided gate exits the same:
    // a ux_flow task counts no more than a guided one.
    sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue(
      verifyWith({
        gate_type: 'guided',
        instruction: 'Walk through the app at 375px',
        link_id: 'link-ux',
        test_name: 'Manual walkthrough',
      }),
    );
    const guided = context();
    await gatesRunHandler.call(guided.ctx, dry, ISSUE_ID);
    expect(guided.ctx.process.exitCode).toBe(ctx.process.exitCode);
  });

  it('says a ux_flow task handed out with no command cannot be judged from this verify', async () => {
    const { command: _omit, ...readOnly } = uxTask.ux_flow;
    sdk.issueGateVerificationVerifyGatesV1.mockResolvedValue(
      verifyWith({ ...uxTask, ux_flow: readOnly, reportable: false }),
    );
    const { ctx, written } = context();
    await gatesRunHandler.call(ctx, flags, ISSUE_ID);
    const lines = written.join('').split('\n');
    expect(lines.some((l) => l.startsWith('    judge command:'))).toBe(false);
    expect(lines).toContain(
      '    no judge command: this verify handed out no check to judge',
    );
    expect(gatesRunDeps.run).toHaveBeenCalledTimes(1);
  });
});
