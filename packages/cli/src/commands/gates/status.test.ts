import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

const sdk = vi.hoisted(() => ({
  issueFindAllV1: vi.fn(),
  issueGateVerificationGateStatusV1: vi.fn(),
  issueGateVerificationClaimGateAttemptV1: vi.fn(),
  issueGateVerificationReportGateResultsV1: vi.fn(),
  client: { setConfig: vi.fn(), getConfig: vi.fn(() => ({})) },
}));
vi.mock('@levr-one/sdk', () => sdk);
vi.mock('../../auth/resolve-token.js', () => ({
  resolveToken: vi.fn(() => Promise.resolve({ type: 'pat', token: 't' })),
}));
vi.mock('../../utils/sdk-client.js', () => ({ configureClient: vi.fn() }));

import type { LocalContext } from '../../context.js';
import { resolveToken } from '../../auth/resolve-token.js';
import { configureClient } from '../../utils/sdk-client.js';
import { settledOrphanRuns } from './ci-workflow.js';
import {
  deps as ciDeps,
  expiringLogin,
  inProgressGate,
  ISSUE,
  status,
  world,
} from './ci-workflow.test-helpers.js';
import { gatesRunDeps } from './runHandler.js';
import { gatesStatusHandler } from './status.js';

function context() {
  const written: string[] = [];
  const ctx = {
    process: {
      stdout: { write: (s: string) => written.push(s) },
      stderr: { write: (s: string) => written.push(s) },
      exitCode: undefined as number | undefined,
    },
    logger: {
      setVerbose: vi.fn(),
      error: vi.fn((m: string) => written.push(`error ${m}`)),
      info: vi.fn(),
      debug: vi.fn(),
    },
  } as unknown as LocalContext & { process: { exitCode?: number } };
  return { ctx, written };
}

// F-043 (internal)
describe('levr gates status — one pass', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    settledOrphanRuns.clear();
    sdk.issueGateVerificationGateStatusV1.mockResolvedValue({
      data: status([inProgressGate()]),
    });
  });

  it('a persistent gh failure is refused on the single pass and exits 1, never 0 with only a transient line', async () => {
    // gh run view answers 401 every time: GH_FAILED, a transient code.
    const w = world({ views: { 123: 'auth_error' } });
    gatesRunDeps.ciDeps = (api, out) => ({ ...ciDeps(w, api), out });
    const { ctx, written } = context();
    await gatesStatusHandler.call(ctx, { verbose: false }, ISSUE);
    expect(sdk.issueGateVerificationReportGateResultsV1).not.toHaveBeenCalled();
    expect(written.join('')).toMatch(/refused GH_FAILED/);
    expect(written.join('')).not.toMatch(/transient GH_FAILED/);
    expect(ctx.process.exitCode).toBe(1);
  });

  it('a run still going files its check-in and exits 0', async () => {
    const w = world();
    gatesRunDeps.ciDeps = (api, out) => ({ ...ciDeps(w, api), out });
    sdk.issueGateVerificationReportGateResultsV1.mockResolvedValue({
      data: {
        receipts: [
          {
            link_id: inProgressGate().link_id,
            accepted: true,
            ci_run: { kind: 'check_in', run_id: 123, written: true },
          },
        ],
      },
    });
    const { ctx } = context();
    await gatesStatusHandler.call(ctx, { verbose: false }, ISSUE);
    expect(sdk.issueGateVerificationReportGateResultsV1).toHaveBeenCalledTimes(
      1,
    );
    expect(ctx.process.exitCode).toBe(0);
  });

  // F-002 (internal)
  it('refreshes a stored login before every call: once the start-up token expires, no request carries it and the pass exits 0', async () => {
    onTestFinished(() => {
      vi.mocked(configureClient).mockImplementation(() => undefined);
      vi.mocked(resolveToken).mockImplementation(() =>
        Promise.resolve({ type: 'pat', token: 't' }),
      );
      sdk.issueGateVerificationReportGateResultsV1.mockReset();
    });
    const login = expiringLogin();
    vi.mocked(resolveToken).mockImplementation(login.issue);
    vi.mocked(configureClient).mockImplementation(login.capture);
    const w = world();
    gatesRunDeps.ciDeps = (api, out) => ({ ...ciDeps(w, api), out });
    let reads = 0;
    sdk.issueGateVerificationGateStatusV1.mockImplementation(() => {
      const denied = login.send();
      if (denied) return Promise.resolve(denied);
      // After the first read, every token used so far (the start-up one
      // included) expires.
      if (++reads === 1) login.expireAll();
      return Promise.resolve({ data: status([inProgressGate()]) });
    });
    sdk.issueGateVerificationReportGateResultsV1.mockImplementation(() => {
      const denied = login.send();
      if (denied) return Promise.resolve(denied);
      return Promise.resolve({
        data: {
          receipts: [
            {
              link_id: inProgressGate().link_id,
              accepted: true,
              ci_run: { kind: 'check_in', run_id: 123, written: true },
            },
          ],
        },
      });
    });
    const { ctx, written } = context();
    await gatesStatusHandler.call(ctx, { verbose: false }, ISSUE);
    expect(login.seen).not.toContain('t0');
    expect(login.seen.length).toBeGreaterThanOrEqual(3);
    expect(new Set(login.seen).size).toBe(login.seen.length);
    expect(written.join('')).not.toMatch(/HTTP 401/);
    expect(ctx.process.exitCode).toBe(0);
  });
});
