import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  onTestFinished,
  vi,
} from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectSource, getCiMetadata } from '../utils/ci-detect.js';
import { resetDetectionCache } from '@levr/ci-env';
import type { LocalContext } from '../context.js';
import type { PushCommandFlags } from '../types/push-types.js';
import type { StoredCredentials } from '../types/auth-types.js';

vi.mock('../auth/resolve-token.js', () => ({
  resolveToken: vi.fn().mockResolvedValue({ type: 'pat', token: 't' }),
}));

// The stored login, never the one of whoever runs the tests.
const login = vi.hoisted(() => ({ stored: null as unknown }));
vi.mock('../auth/credentials.js', () => ({
  readCredentials: () => login.stored,
  writeCredentials: (creds: unknown) => {
    login.stored = creds;
  },
  deleteCredentials: () => {
    login.stored = null;
    return true;
  },
}));

vi.mock('../utils/sdk-client.js', () => ({
  configureClient: vi.fn(),
  uploadImport: vi.fn(),
  getImport: vi.fn(),
  uploadAttachment: vi.fn(),
}));

// Counts the spinners still turning, so a test can assert none is left.
const spinners = vi.hoisted(() => ({ turning: 0 }));
vi.mock('ora', () => ({
  default: () => {
    let turning = false;
    const spinner = {
      text: '',
      start: () => {
        if (!turning) spinners.turning++;
        turning = true;
        return spinner;
      },
      stop: () => {
        if (turning) spinners.turning--;
        turning = false;
        return spinner;
      },
    };
    return spinner;
  },
}));

import { run } from '@stricli/core';
import { client } from '@levr-one/sdk';
import { app } from '../app.js';
import { stickyExitCode } from '../utils/sticky-exit-code.js';
import { pushHandler } from './pushHandler.js';
import { resolveToken } from '../auth/resolve-token.js';
import {
  configureClient,
  getImport,
  uploadAttachment,
  uploadImport,
} from '../utils/sdk-client.js';

const mockUploadImport = vi.mocked(uploadImport);

describe('pushHandler source resolution', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    resetDetectionCache();
    // Start with a minimal env so real CI variables (GITHUB_*, RUNNER_*, etc.)
    // don't leak into tests via detectCiEnvironment(). Matches the pattern in
    // sibling ci-detect.test.ts.
    process.env = {
      PATH: originalEnv['PATH'],
      HOME: originalEnv['HOME'],
    };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('should resolve source from CI environment', () => {
    process.env['GITHUB_ACTIONS'] = 'true';
    process.env['GITHUB_REPOSITORY'] = 'BitModern/tq-llm-eval';
    process.env['GITHUB_WORKFLOW'] = 'CI Tests';

    const source = detectSource();
    expect(source).toBe('tq-llm-eval/CI Tests');
  });

  it('should return CI metadata with normalized field names', () => {
    process.env['GITHUB_ACTIONS'] = 'true';
    process.env['GITHUB_REPOSITORY'] = 'BitModern/tq-llm-eval';
    process.env['GITHUB_SHA'] = 'abc123';
    process.env['GITHUB_RUN_ID'] = '99';
    process.env['GITHUB_SERVER_URL'] = 'https://github.com';
    process.env['GITHUB_REF'] = 'refs/heads/main';

    const meta = getCiMetadata();
    expect(meta?.ci_provider).toBe('github_actions');
    expect(meta?.commit_sha).toBe('abc123');
    expect(meta?.ci_build_id).toBe('99');
  });

  it('should return undefined source when not in CI', () => {
    delete process.env['CI'];
    delete process.env['GITHUB_ACTIONS'];
    delete process.env['GITLAB_CI'];
    delete process.env['CIRCLECI'];
    delete process.env['JENKINS_URL'];
    delete process.env['TF_BUILD'];

    expect(detectSource()).toBeUndefined();
    expect(getCiMetadata()).toBeUndefined();
  });
});

// internal — routing and the source guard. `-a` alone must work outside CI
// (the guard used to run before the UUID was read), and both flags now
// reach POST /v1/imports: the name as `automation_source`, the UUID as
// `automation_source_id`, never both.
describe('pushHandler routing', () => {
  const originalEnv = process.env;
  let dir: string;
  let file: string;
  const errors: string[] = [];
  const warnings: string[] = [];

  function ctx(): LocalContext {
    return {
      process: {
        stdout: { write: vi.fn(() => true) },
        stderr: { write: vi.fn() },
        exitCode: 0,
      },
      logger: {
        error: (m: string) => errors.push(m),
        warning: (m: string) => warnings.push(m),
        info: vi.fn(),
        success: vi.fn(),
        debug: vi.fn(),
        setVerbose: vi.fn(),
      },
    } as unknown as LocalContext;
  }

  function flags(extra: Partial<PushCommandFlags> = {}): PushCommandFlags {
    return { verbose: false, ...extra };
  }

  beforeEach(() => {
    resetDetectionCache();
    // No CI variables: outside CI there is no auto-detected source name.
    process.env = { PATH: originalEnv['PATH'], HOME: originalEnv['HOME'] };
    errors.length = 0;
    warnings.length = 0;
    mockUploadImport.mockReset();
    mockUploadImport.mockResolvedValue({ status: 'completed' });
    dir = mkdtempSync(join(tmpdir(), 'levr-push-'));
    file = join(dir, 'results.xml');
    writeFileSync(file, '<testsuites/>');
  });

  afterEach(() => {
    process.env = originalEnv;
    rmSync(dir, { recursive: true, force: true });
  });

  it('-a alone succeeds outside CI and sends only automation_source_id', async () => {
    const c = ctx();
    await pushHandler.call(c, flags({ 'automation-source': 'src-uuid' }), file);

    expect(c.process.exitCode).toBe(0);
    expect(errors).toEqual([]);
    expect(mockUploadImport).toHaveBeenCalledTimes(1);
    const opts = mockUploadImport.mock.calls[0]![0];
    expect(opts.automationSourceId).toBe('src-uuid');
    expect(opts.automationSource).toBeUndefined();
  });

  it('LEVR_AUTOMATION_SOURCE_ID alone behaves like -a', async () => {
    process.env['LEVR_AUTOMATION_SOURCE_ID'] = 'env-uuid';
    const c = ctx();
    await pushHandler.call(c, flags(), file);

    expect(c.process.exitCode).toBe(0);
    expect(mockUploadImport.mock.calls[0]![0].automationSourceId).toBe(
      'env-uuid',
    );
  });

  it('-s alone sends only the source name', async () => {
    const c = ctx();
    await pushHandler.call(c, flags({ source: 'backend-unit' }), file);

    expect(c.process.exitCode).toBe(0);
    const opts = mockUploadImport.mock.calls[0]![0];
    expect(opts.automationSource).toBe('backend-unit');
    expect(opts.automationSourceId).toBeUndefined();
  });

  it('neither -s nor -a outside CI errors before any upload', async () => {
    const c = ctx();
    await pushHandler.call(c, flags(), file);

    expect(c.process.exitCode).toBe(1);
    expect(errors[0]).toMatch(/--source is required/);
    expect(mockUploadImport).not.toHaveBeenCalled();
  });

  it('-a with an explicit -s uses the UUID and warns that the name is ignored', async () => {
    const c = ctx();
    await pushHandler.call(
      c,
      flags({ source: 'backend-unit', 'automation-source': 'src-uuid' }),
      file,
    );

    expect(c.process.exitCode).toBe(0);
    const opts = mockUploadImport.mock.calls[0]![0];
    expect(opts.automationSourceId).toBe('src-uuid');
    expect(opts.automationSource).toBeUndefined();
    expect(warnings[0]).toMatch(/ignoring source name "backend-unit"/);
  });

  it('-a in CI drops the auto-detected name without a warning', async () => {
    process.env['GITHUB_ACTIONS'] = 'true';
    process.env['GITHUB_REPOSITORY'] = 'BitModern/tq-llm-eval';
    process.env['GITHUB_WORKFLOW'] = 'CI Tests';
    const c = ctx();
    await pushHandler.call(c, flags({ 'automation-source': 'src-uuid' }), file);

    const opts = mockUploadImport.mock.calls[0]![0];
    expect(opts.automationSourceId).toBe('src-uuid');
    expect(opts.automationSource).toBeUndefined();
    expect(warnings).toEqual([]);
  });

  it('-a does not forward a LEVR_TEAM_ID default, which may name another team', async () => {
    process.env['LEVR_TEAM_ID'] = 'env-team';
    const c = ctx();
    await pushHandler.call(c, flags({ 'automation-source': 'src-uuid' }), file);

    expect(mockUploadImport.mock.calls[0]![0].teamId).toBeUndefined();
  });

  it('-s still forwards a LEVR_TEAM_ID default', async () => {
    process.env['LEVR_TEAM_ID'] = 'env-team';
    const c = ctx();
    await pushHandler.call(c, flags({ source: 'backend-unit' }), file);

    expect(mockUploadImport.mock.calls[0]![0].teamId).toBe('env-team');
  });

  it('-a forwards --team-id so the server can check it against the source', async () => {
    const c = ctx();
    await pushHandler.call(
      c,
      flags({ 'automation-source': 'src-uuid', 'team-id': 'team-uuid' }),
      file,
    );

    expect(mockUploadImport.mock.calls[0]![0].teamId).toBe('team-uuid');
  });

  // internal DD5 / internal AC: an artifact problem is a summary line, never
  // the push's exit code.
  it('artifact failures never change the push exit code', async () => {
    const cwd = process.cwd();
    const reports = join(dir, 'e2e-reports');
    mkdirSync(join(dir, 'test-results', 't'), { recursive: true });
    mkdirSync(reports, { recursive: true });
    writeFileSync(join(dir, 'test-results', 't', 'trace.zip'), 'zip');
    const out = join(dir, 'levr-results.json');
    const results = [
      {
        id: '01a10000-0000-7000-8000-0000000000c3',
        name: 'checkout pays',
        suite: 'checkout',
        classname: 'checkout.spec.ts',
        status: 'failed',
        test_key: 'k1',
        attempts: 1,
        attachments: [
          // exists, but the upload is refused (404)
          {
            path: '../test-results/t/trace.zip',
            name: 'trace.zip',
            kind: 'trace',
            attempt_index: null,
            stored: false,
          },
          // missing on disk
          {
            path: '../test-results/t/gone.png',
            name: 'gone.png',
            kind: 'screenshot',
            attempt_index: null,
            stored: false,
          },
          // outside the working directory
          {
            path: '../../../../etc/passwd',
            name: 'passwd',
            kind: 'attachment',
            attempt_index: null,
            stored: false,
          },
          // stored server-side already: never uploaded
          {
            path: null,
            name: 'log.txt',
            kind: 'attachment',
            attempt_index: null,
            stored: true,
          },
        ],
      },
    ];
    mockUploadImport.mockResolvedValue({
      status: 'completed',
      result: { results },
    } as never);
    vi.mocked(uploadAttachment).mockResolvedValue({
      status: 404,
      error: { message: 'automation_run_result not found' },
    });

    process.chdir(dir);
    try {
      const c = ctx();
      await pushHandler.call(
        c,
        flags({ source: 'e2e', artifacts: reports, 'output-results': out }),
        file,
      );

      expect(c.process.exitCode).toBe(0);
      expect(mockUploadImport.mock.calls[0]![0].includeResults).toBe(true);
      // The traced file was tried once (a definite 4xx is never retried);
      // the missing and the escaping paths were never read.
      expect(vi.mocked(uploadAttachment)).toHaveBeenCalledTimes(1);
      expect(warnings.join('\n')).toContain(
        'uploaded 0, deduplicated 0, skipped 0 (too large), missing 1, rejected 1 (outside the working directory), failed 1',
      );
      expect(existsSync(out)).toBe(true);
      expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual(results);
    } finally {
      process.chdir(cwd);
    }
  });

  it('a plain push asks for no results', async () => {
    const c = ctx();
    await pushHandler.call(c, flags({ source: 'e2e' }), file);
    expect(c.process.exitCode).toBe(0);
    expect(mockUploadImport.mock.calls[0]![0].includeResults).toBe(false);
  });

  // internal — with a PAT, an explicit --workspace-id is sent as the
  // Workspace-Id header (it used to be dropped); with nothing named, none is.
  it('a PAT sends an explicit --workspace-id and none when nothing is named', async () => {
    const setConfig = vi.spyOn(client, 'setConfig');
    await pushHandler.call(
      ctx(),
      flags({ source: 'backend-unit', 'workspace-id': 'ws-7' }),
      file,
    );
    expect(setConfig).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: 'ws-7' }),
    );

    setConfig.mockClear();
    await pushHandler.call(ctx(), flags({ source: 'backend-unit' }), file);
    const sentWorkspace = setConfig.mock.calls.some(
      ([config]) =>
        typeof (config as { workspaceId?: unknown }).workspaceId === 'string',
    );
    expect(sentWorkspace).toBe(false);
    setConfig.mockRestore();
  });
});

// internal: the server queues the import and answers at once. `levr push`
// waits for it only when asked, and never reports an unfinished import as done.
describe('pushHandler with a queued import', () => {
  const originalEnv = process.env;
  const mockGetImport = vi.mocked(getImport);
  const JOB = '01a28abf-0000-7000-8000-000000000001';
  const STATUS_PATH = `/v1/imports/${JOB}`;
  const STATUS_URL = `https://levr.test${STATUS_PATH}`;
  const RESULTS = [
    {
      id: '01a10000-0000-7000-8000-0000000000c3',
      name: 'checkout pays',
      suite: 'checkout',
      classname: 'checkout.spec.ts',
      status: 'failed',
      test_key: 'k1',
      attempts: 1,
      attachments: [
        {
          path: 'trace.zip',
          name: 'trace.zip',
          kind: 'trace',
          attempt_index: null,
          stored: false,
        },
      ],
    },
  ];
  const cwd = process.cwd();
  let dir: string;
  let file: string;

  /** The import the fake server holds; it answers `queued` until `endsAtMs`. */
  function serverImport(options: {
    endsAtMs: number;
    status?: string;
    error?: { message: string };
  }): void {
    const start = Date.now();
    mockGetImport.mockImplementation((id, includeResults) => {
      if (id !== JOB) return Promise.resolve({ status: 404, error: {} });
      const ended = Date.now() - start >= options.endsAtMs;
      return Promise.resolve({
        status: 200,
        data: ended
          ? {
              id: JOB,
              status: options.status ?? 'completed',
              error: options.error,
              result: {
                run_id: 'run-1',
                results: includeResults ? RESULTS : undefined,
              },
            }
          : { id: JOB, status: 'queued' },
      });
    });
  }

  /** Run `levr push <file> <args>` as the binary does, under a fake clock. */
  async function push(
    ...args: string[]
  ): Promise<{ code: number; output: string }> {
    let output = '';
    const write = (text: string) => {
      output += text;
      return true;
    };
    const sticky = stickyExitCode({
      stdout: { write },
      stderr: { write },
      env: {},
      exitCode: 0,
    });
    const line = (text: string) => write(`${text}\n`);
    const running = run(app, ['push', file, '--source', 'e2e', ...args], {
      process: sticky.process,
      logger: {
        error: line,
        warning: line,
        info: line,
        success: line,
        debug: vi.fn(),
        setVerbose: vi.fn(),
      },
    } as unknown as LocalContext);
    // Longer than every deadline used here, so a push that never ends fails
    // on its exit code instead of hanging.
    await vi.advanceTimersByTimeAsync(20 * 60 * 1000);
    await running;
    return { code: sticky.failed() ?? 0, output };
  }

  beforeEach(() => {
    resetDetectionCache();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    process.env = {
      PATH: originalEnv['PATH'],
      HOME: originalEnv['HOME'],
      LEVR_URL: 'https://levr.test',
    };
    spinners.turning = 0;
    mockGetImport.mockReset();
    vi.mocked(uploadAttachment).mockReset();
    vi.mocked(uploadAttachment).mockResolvedValue({
      status: 201,
      data: {} as never,
    });
    mockUploadImport.mockReset();
    mockUploadImport.mockResolvedValue({
      id: JOB,
      status: 'queued',
      status_url: STATUS_PATH,
    });
    dir = mkdtempSync(join(tmpdir(), 'levr-push-wait-'));
    file = join(dir, 'results.xml');
    writeFileSync(file, '<testsuites/>');
    writeFileSync(join(dir, 'trace.zip'), 'zip');
    process.chdir(dir);
  });

  afterEach(() => {
    process.chdir(cwd);
    vi.useRealTimers();
    process.env = originalEnv;
    rmSync(dir, { recursive: true, force: true });
    expect(spinners.turning).toBe(0);
  });

  it('deadline exits 3 with the job id', async () => {
    serverImport({ endsAtMs: Infinity });
    const { code, output } = await push('--wait', '--wait-timeout', '30');

    expect(code).toBe(3);
    expect(output).toContain(
      `Import still running: job ${JOB}, ${STATUS_URL}\n`,
    );
    expect(output).not.toContain('Import completed!');
    expect(output).not.toContain('artifacts were not uploaded');
    expect(output).not.toContain('last status check failed');
  });

  it('a deadline reached while status reads fail says why they failed', async () => {
    mockGetImport.mockResolvedValue({ status: 503, error: {} });
    const { code, output } = await push('--wait', '--wait-timeout', '30');

    expect(code).toBe(3);
    expect(output).toContain(`Import not confirmed: job ${JOB}`);
    expect(output).not.toContain('still running');
    expect(output).toContain('The last status check failed: HTTP 503');
  });

  it('waits 900 seconds when no --wait-timeout is given', async () => {
    serverImport({ endsAtMs: 890_000 });
    expect((await push('--wait')).code).toBe(0);

    serverImport({ endsAtMs: 910_000 });
    expect((await push('--wait')).code).toBe(3);
  });

  it('counts a slow upload against --wait-timeout', async () => {
    mockUploadImport.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25_000));
      return { id: JOB, status: 'queued', status_url: STATUS_PATH };
    });
    serverImport({ endsAtMs: 40_000 });
    const { code, output } = await push('--wait', '--wait-timeout', '30');

    expect(code).toBe(3);
    expect(output).toContain(`job ${JOB}`);
  });

  it('a deadline with --artifacts and --output-results says neither was done', async () => {
    serverImport({ endsAtMs: Infinity });
    const { code, output } = await push(
      '--artifacts',
      '.',
      '--output-results',
      'out.json',
      '--wait-timeout',
      '30',
    );

    expect(code).toBe(3);
    expect(output).toContain('artifacts were not uploaded');
    expect(output).toContain('out.json was not written');
    expect(uploadAttachment).not.toHaveBeenCalled();
    expect(existsSync(join(dir, 'out.json'))).toBe(false);
  });

  it('without --wait prints the job and its status URL, and exits 0', async () => {
    const { code, output } = await push();

    expect(code).toBe(0);
    expect(output).toContain(`Import queued: job ${JOB}\n`);
    expect(output).toContain(`  Status:   ${STATUS_URL}\n`);
    expect(output).not.toContain('Import completed!');
    expect(mockGetImport).not.toHaveBeenCalled();
  });

  it('names a status URL when the reply has none', async () => {
    mockUploadImport.mockResolvedValue({ id: JOB, status: 'queued' });
    expect((await push()).output).toContain(STATUS_URL);
  });

  it('keeps the path of an API base URL that has one', async () => {
    process.env['LEVR_URL'] = 'https://app.test/api';
    expect((await push()).output).toContain(
      ` https://app.test/api${STATUS_PATH}\n`,
    );
  });

  it('prints a full status URL as the server gave it', async () => {
    mockUploadImport.mockResolvedValue({
      id: JOB,
      status: 'queued',
      status_url: `https://other.test${STATUS_PATH}`,
    });
    const { output } = await push();
    expect(output).toContain(` https://other.test${STATUS_PATH}\n`);
  });

  it('--wait prints the finished import and exits 0', async () => {
    serverImport({ endsAtMs: 10_000 });
    const { code, output } = await push('--wait');

    expect(code).toBe(0);
    expect(output).toContain('Import completed!');
    expect(output).toContain('Run:      run-1');
  });

  it('artifacts imply wait', async () => {
    serverImport({ endsAtMs: 10_000 });
    const { code, output } = await push('--artifacts', '.');

    expect(code).toBe(0);
    expect(output).toContain('Import completed!');
    expect(uploadAttachment).toHaveBeenCalledTimes(1);
  });

  it('--output-results implies wait and writes the finished results', async () => {
    serverImport({ endsAtMs: 10_000 });
    const { code } = await push('--output-results', 'out.json');

    expect(code).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8'))).toEqual(
      RESULTS,
    );
  });

  it('exits 1 when the import fails after the wait', async () => {
    serverImport({
      endsAtMs: 10_000,
      status: 'failed',
      error: { message: 'Source name is in use.' },
    });
    const { code, output } = await push('--wait');

    expect(code).toBe(1);
    expect(output).toContain('Source name is in use.');
    expect(output).not.toContain('Import completed!');
  });

  it('exits 1 when the first reply says failed, without asking again', async () => {
    mockUploadImport.mockResolvedValue({ id: JOB, status: 'failed' });
    const { code, output } = await push('--wait');

    expect(code).toBe(1);
    expect(output).not.toContain('Import completed!');
    expect(mockGetImport).not.toHaveBeenCalled();
  });

  it('exits 1 and names the job when its status cannot be read', async () => {
    mockGetImport.mockResolvedValue({ status: 403, error: {} });
    const { code, output } = await push('--wait');

    expect(code).toBe(1);
    expect(output).toContain(JOB);
    expect(output).not.toContain('Import completed!');
  });

  it('uses a finished first reply of an older server without asking again', async () => {
    mockUploadImport.mockResolvedValue({
      id: JOB,
      status: 'completed',
      result: { run_id: 'run-1', results: RESULTS },
    });
    const { code, output } = await push(
      '--artifacts',
      '.',
      '--output-results',
      'out.json',
    );

    expect(code).toBe(0);
    expect(output).toContain('Import completed!');
    expect(uploadAttachment).toHaveBeenCalledTimes(1);
    expect(JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8'))).toEqual(
      RESULTS,
    );
    expect(mockGetImport).not.toHaveBeenCalled();
  });

  it('exits 1 when an unfinished reply names no job', async () => {
    mockUploadImport.mockResolvedValue({ status: 'queued' });
    const { code, output } = await push();

    expect(code).toBe(1);
    expect(output).not.toContain('Import completed!');
  });

  it.each(['abc', '0', '1.5', '-5', 'Infinity'])(
    'refuses --wait-timeout "%s" before any upload',
    async (value) => {
      const { code, output } = await push('--wait', `--wait-timeout=${value}`);

      expect(code).toBe(1);
      expect(output).toContain(
        '--wait-timeout must be a whole number of seconds, 1 or more.',
      );
      expect(mockUploadImport).not.toHaveBeenCalled();
    },
  );

  it('accepts --wait-timeout 1', async () => {
    serverImport({ endsAtMs: 0 });
    expect((await push('--wait', '--wait-timeout', '1')).code).toBe(0);
  });

  it('says that --wait-timeout alone does not wait', async () => {
    const alone = await push('--wait-timeout', '30');
    expect(alone.code).toBe(0);
    expect(alone.output).toContain('--wait-timeout has no effect');
    expect(mockGetImport).not.toHaveBeenCalled();

    serverImport({ endsAtMs: 0 });
    const waiting = await push('--wait', '--wait-timeout', '30');
    expect(waiting.output).not.toContain('--wait-timeout has no effect');
  });
});

// internal: a wait can outlive a stored login. The real token code and SDK
// client run here, against a server that checks the token of every request.
describe('pushHandler login during a wait', () => {
  const originalEnv = process.env;
  const cwd = process.cwd();
  const JOB = '01a28abf-0000-7000-8000-000000000002';
  const MINUTE = 60_000;
  let dir: string;
  let start: number;
  let endsAt: number;
  let refresh: (signal?: AbortSignal | null) => Response | Promise<Response>;
  let refreshes: number;
  let attachments: string[];
  /** Token to the time it stops working. */
  let validUntil: Map<string, number>;
  /** `<method> <path> <token>` of every request but a refresh. */
  let requests: string[];

  function answer(method: string, path: string): Response {
    if (path.endsWith('/sites')) {
      return Response.json({ sites: [{ workspace_id: 'ws-1' }] });
    }
    if (path === '/v1/attachment/upload') {
      return Response.json({ id: 'att-1' }, { status: 201 });
    }
    if (method === 'POST') {
      return Response.json({ id: JOB, status: 'queued' }, { status: 202 });
    }
    if (Date.now() < endsAt) {
      return Response.json({ id: JOB, status: 'processing' });
    }
    const files = attachments.map((name) => ({
      path: name,
      name,
      kind: 'trace',
      attempt_index: null,
      stored: false,
    }));
    return Response.json({
      id: JOB,
      status: 'completed',
      result: { results: [{ id: 'result-1', attachments: files }] },
    });
  }

  function fakeFetch(
    input: Request | string,
    init?: RequestInit,
  ): Promise<Response> {
    const { pathname } = new URL(typeof input === 'string' ? input : input.url);
    if (pathname === '/v1/oauth/token') {
      refreshes++;
      return Promise.resolve(refresh(init?.signal));
    }
    const { method, headers } = input as Request;
    const token = headers.get('Authorization')?.replace('Bearer ', '') ?? '';
    requests.push(`${method} ${pathname} ${token}`);
    return Promise.resolve(
      Date.now() < (validUntil.get(token) ?? 0)
        ? answer(method, pathname)
        : Response.json({ message: 'Unauthenticated' }, { status: 401 }),
    );
  }

  /** The server replaces the login: the old token stops working at once. */
  function rotate(): Response {
    validUntil = new Map([['new-token', Infinity]]);
    return Response.json({
      access_token: 'new-token',
      refresh_token: 'new-refresh',
      expires_in: 24 * 3600,
    });
  }

  async function push(): Promise<{ code: number; output: string }> {
    let output = '';
    const write = (text: string) => {
      output += text;
      return true;
    };
    const sticky = stickyExitCode({
      stdout: { write },
      stderr: { write },
      env: {},
      exitCode: 0,
    });
    const line = (text: string) => write(`${text}\n`);
    let ended = false;
    const running = run(
      app,
      [
        'push',
        join(dir, 'results.xml'),
        '--source',
        'e2e',
        '--workspace-id',
        'ws-1',
        '--artifacts',
        '.',
      ],
      {
        process: sticky.process,
        logger: {
          error: line,
          warning: line,
          info: line,
          success: line,
          debug: (text: string) => line(`debug ${text}`),
          setVerbose: vi.fn(),
        },
      } as unknown as LocalContext,
    ).finally(() => {
      ended = true;
    });
    // Second by second, with real time for the requests to settle in between.
    for (let second = 0; !ended && second < 20 * 60; second++) {
      for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(ended).toBe(true);
    await running;
    return { code: sticky.failed() ?? 0, output };
  }

  beforeEach(async () => {
    resetDetectionCache();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    start = Date.now();
    process.env = {
      PATH: originalEnv['PATH'],
      HOME: originalEnv['HOME'],
      LEVR_URL: 'https://levr.test',
    };
    const sdk = await vi.importActual<typeof import('../utils/sdk-client.js')>(
      '../utils/sdk-client.js',
    );
    const auth = await vi.importActual<
      typeof import('../auth/resolve-token.js')
    >('../auth/resolve-token.js');
    vi.mocked(configureClient).mockImplementation(sdk.configureClient);
    vi.mocked(uploadImport).mockImplementation(sdk.uploadImport);
    vi.mocked(getImport).mockImplementation(sdk.getImport);
    vi.mocked(uploadAttachment).mockImplementation(sdk.uploadAttachment);
    vi.mocked(resolveToken).mockReset();
    vi.mocked(resolveToken).mockImplementation(auth.resolveToken);
    vi.stubGlobal('fetch', fakeFetch);
    refreshes = 0;
    refresh = rotate;
    attachments = ['trace.zip'];
    requests = [];

    // Renewed from 5 minutes before it expires, so from minute 1 on.
    const expiresAt = start + 6 * MINUTE;
    validUntil = new Map([['old-token', expiresAt]]);
    login.stored = {
      version: 1,
      api_url: 'https://levr.test',
      access_token: 'old-token',
      refresh_token: 'old-refresh',
      expires_at: new Date(expiresAt).toISOString(),
      user: { id: 'u', email: 'e', workspace_id: 'ws-1' },
    };
    dir = mkdtempSync(join(tmpdir(), 'levr-push-login-'));
    writeFileSync(join(dir, 'results.xml'), '<testsuites/>');
    writeFileSync(join(dir, 'trace.zip'), 'zip');
    process.chdir(dir);
  });

  afterEach(() => {
    process.chdir(cwd);
    vi.useRealTimers();
    vi.unstubAllGlobals();
    process.env = originalEnv;
    login.stored = null;
    rmSync(dir, { recursive: true, force: true });
  });

  it('renews a stored login and uses it for the later reads and the artifacts', async () => {
    endsAt = start + 10 * MINUTE;
    const { code, output } = await push();

    expect(output).toContain('Import completed!');
    expect(code).toBe(0);
    expect(refreshes).toBe(1);
    expect(requests).toContain(`GET /v1/imports/${JOB} old-token`);
    expect(requests).toContain(`GET /v1/imports/${JOB} new-token`);
    expect(requests.at(-1)).toBe('POST /v1/attachment/upload new-token');
  });

  it('goes on when a renewal fails for now, and does not repeat it on every read', async () => {
    refresh = () => new Response('', { status: 503 });
    endsAt = start + 4 * MINUTE;
    const { code, output } = await push();

    expect(output).toContain('Import completed!');
    expect(code).toBe(0);
    // At minutes 1 and 3: the server allows 5 in 10 minutes.
    expect(refreshes).toBe(2);
    expect(output).toContain('debug Token refresh failed (HTTP 503)');
    expect(output).not.toContain('Your login was not renewed');
  });

  it('renews again after a renewal that failed', async () => {
    refresh = () =>
      refreshes === 1 ? new Response('', { status: 503 }) : rotate();
    endsAt = start + 10 * MINUTE;
    const { code } = await push();

    expect(code).toBe(0);
    expect(refreshes).toBe(2);
    expect(requests.at(-1)).toBe('POST /v1/attachment/upload new-token');
  });

  it('goes on after a refused renewal, and says once that the login is gone', async () => {
    refresh = () => Response.json({ error: 'invalid_grant' }, { status: 400 });
    endsAt = start + 5.5 * MINUTE;
    const { code, output } = await push();

    expect(output).toContain('Import completed!');
    expect(code).toBe(0);
    expect(output.match(/Your login was not renewed/g)).toHaveLength(1);
    expect(output).toContain("Run 'levr auth login'");
  });

  it('fails when the import outlives a login that could not be renewed', async () => {
    refresh = () => Response.json({ error: 'invalid_grant' }, { status: 400 });
    endsAt = start + 10 * MINUTE;
    const { code, output } = await push();

    expect(code).toBe(1);
    expect(output).toContain('authentication failed');
  });

  it('never goes on as another user who logs in during the wait', async () => {
    refresh = () => {
      login.stored = {
        ...(login.stored as StoredCredentials),
        access_token: 'other-token',
        expires_at: new Date(start + 60 * MINUTE).toISOString(),
        user: { id: 'other', email: 'o', workspace_id: 'ws-2' },
      };
      return new Response('', { status: 503 });
    };
    validUntil.set('other-token', Infinity);
    endsAt = start + 5 * MINUTE;
    const { code, output } = await push();

    expect(code).toBe(0);
    expect(output).toContain('now for another user or server');
    expect(requests.some((r) => r.endsWith(' other-token'))).toBe(false);
  });

  it('renews the login between artifact uploads', async () => {
    endsAt = start + 30_000;
    const upload = vi.mocked(uploadAttachment).getMockImplementation()!;
    vi.mocked(uploadAttachment).mockImplementationOnce((body) => {
      vi.setSystemTime(start + 2 * MINUTE);
      return upload(body);
    });
    // One more than are uploaded at a time.
    attachments = Array.from({ length: 5 }, (_, i) => `trace-${i}.zip`);
    for (const name of attachments) writeFileSync(join(dir, name), name);
    const { code } = await push();

    expect(code).toBe(0);
    expect(refreshes).toBe(1);
    expect(requests.at(-1)).toBe('POST /v1/attachment/upload new-token');
  });

  it('says once that the login is gone when uploads share the renewal', async () => {
    refresh = () => Response.json({ error: 'invalid_grant' }, { status: 400 });
    // Before the first renewal, which the uploads then start together.
    endsAt = start + 30_000;
    attachments = Array.from({ length: 4 }, (_, i) => `trace-${i}.zip`);
    for (const name of attachments) writeFileSync(join(dir, name), name);
    const read = vi.mocked(getImport).getMockImplementation()!;
    vi.mocked(getImport).mockImplementation((...args) => {
      if (Date.now() >= endsAt) vi.setSystemTime(start + 2 * MINUTE);
      return read(...args);
    });
    const { output } = await push();

    expect(refreshes).toBe(1);
    expect(output.match(/Your login was not renewed/g)).toHaveLength(1);
  });

  it('sends a stuck renewal again once, and no more', async () => {
    // On the fake clock, unlike the real AbortSignal.timeout.
    const timeout = vi
      .spyOn(AbortSignal, 'timeout')
      .mockImplementation((ms) => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(new Error('timed out')), ms);
        return controller.signal;
      });
    onTestFinished(() => timeout.mockRestore());
    refresh = (signal) =>
      new Promise<Response>((_resolve, reject) => {
        signal!.addEventListener('abort', () =>
          reject(signal!.reason as Error),
        );
      });
    endsAt = start + 3 * MINUTE;
    const { code } = await push();

    expect(code).toBe(0);
    // After 3 s: the server still takes the same refresh token then.
    expect(refreshes).toBe(2);
  });

  it('never resolves a LEVR_TOKEN again', async () => {
    process.env['LEVR_TOKEN'] = 'tq_pat_env';
    validUntil.set('tq_pat_env', Infinity);
    endsAt = start + 10 * MINUTE;
    const { code } = await push();

    expect(code).toBe(0);
    expect(resolveToken).toHaveBeenCalledTimes(1);
    expect(requests.every((r) => r.endsWith(' tq_pat_env'))).toBe(true);
  });
});
