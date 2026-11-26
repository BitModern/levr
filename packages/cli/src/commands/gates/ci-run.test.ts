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
import { gatesCiRunHandler } from './ci-run.js';
import { settledOrphanRuns } from './ci-workflow.js';
import {
  deps as ciDeps,
  expiringLogin,
  ghCalls,
  issuedGate,
  LINK,
  OP,
  status,
  world,
} from './ci-workflow.test-helpers.js';
import { gatesRunDeps } from './runHandler.js';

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

// F-006 (internal) — the handler must build its API with the credential
// refresh: the claim and the begin report go out after the start-up token
// has expired.
describe('levr gates ci-run — handler credential refresh', () => {
  const realCiDeps = gatesRunDeps.ciDeps;
  beforeEach(() => {
    vi.clearAllMocks();
    settledOrphanRuns.clear();
  });

  it('refreshes a stored login before every call: once the start-up token expires, the claim and the begin report carry fresh tokens and it exits 0', async () => {
    onTestFinished(() => {
      gatesRunDeps.ciDeps = realCiDeps;
      vi.mocked(configureClient).mockImplementation(() => undefined);
      vi.mocked(resolveToken).mockImplementation(() =>
        Promise.resolve({ type: 'pat', token: 't' }),
      );
      sdk.issueGateVerificationGateStatusV1.mockReset();
      sdk.issueGateVerificationClaimGateAttemptV1.mockReset();
      sdk.issueGateVerificationReportGateResultsV1.mockReset();
    });
    const login = expiringLogin();
    vi.mocked(resolveToken).mockImplementation(login.issue);
    vi.mocked(configureClient).mockImplementation(login.capture);
    const w = world();
    gatesRunDeps.ciDeps = (api, out) => ({ ...ciDeps(w, api), out });
    sdk.issueGateVerificationGateStatusV1.mockImplementation(() => {
      const denied = login.send();
      if (denied) return Promise.resolve(denied);
      // After the gate-status read every token used so far expires.
      login.expireAll();
      return Promise.resolve({ data: status([issuedGate()]) });
    });
    sdk.issueGateVerificationClaimGateAttemptV1.mockImplementation(() => {
      const denied = login.send();
      if (denied) return Promise.resolve(denied);
      return Promise.resolve({ data: { claim_token: 'claim-1' } });
    });
    sdk.issueGateVerificationReportGateResultsV1.mockImplementation(() => {
      const denied = login.send();
      if (denied) return Promise.resolve(denied);
      return Promise.resolve({
        data: {
          receipts: [
            {
              link_id: LINK,
              accepted: true,
              ci_run: { kind: 'begin', run_id: 101, written: true },
            },
          ],
        },
      });
    });
    const { ctx, written } = context();
    await gatesCiRunHandler.call(ctx, { verbose: false }, JSON.stringify(OP));
    expect(sdk.issueGateVerificationClaimGateAttemptV1).toHaveBeenCalledTimes(
      1,
    );
    expect(sdk.issueGateVerificationReportGateResultsV1).toHaveBeenCalledTimes(
      1,
    );
    expect(ghCalls(w).filter((c) => c.startsWith('workflow run'))).toHaveLength(
      1,
    );
    expect(login.seen).not.toContain('t0');
    expect(login.seen).toHaveLength(3);
    expect(new Set(login.seen).size).toBe(3);
    expect(written.join('')).not.toMatch(/HTTP 401/);
    expect(written.join('')).toContain(`${LINK}: in_progress (run 101`);
    expect(ctx.process.exitCode).toBe(0);
  });
});
