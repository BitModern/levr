import { describe, expect, it } from 'vitest';

import { ciGateApiFrom, type CiGateSdk } from './ci-workflow-api.js';
import { CiWorkflowError } from './ci-workflow.js';

const ISSUE = '01a1a3da-9cab-7f31-a5f2-1dafd9c82b80';
const LINK = '01a1a3da-0000-7000-8000-000000000001';

/** An SDK whose every call rejects, as the public runtime does on a network failure. */
function rejectingSdk(error: Error): CiGateSdk {
  return {
    issueGateVerificationGateStatusV1: () => Promise.reject(error),
    issueGateVerificationClaimGateAttemptV1: () => Promise.reject(error),
    issueGateVerificationReportGateResultsV1: () => Promise.reject(error),
  };
}

async function thrown(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

// F-006 (internal)
describe('ciGateApiFrom: a rejected SDK promise is API_FAILED', () => {
  const api = ciGateApiFrom(rejectingSdk(new TypeError('fetch failed')));

  it.each([
    ['gate-status', () => api.gateStatus(ISSUE)],
    [
      'gate-claims',
      () => api.claimGateAttempt(ISSUE, { link_id: LINK, rule_hash: 'e7' }),
    ],
    [
      'gate-results',
      () =>
        api.reportCiRun(ISSUE, {
          gate_type: 'ci_workflow',
          link_id: LINK,
          rule_hash: 'e7',
          ci_run: {
            run_id: 1,
            repository: 'acme/app',
            head_sha: 'a'.repeat(40),
            run_url: 'https://github.com/acme/app/actions/runs/1',
            status: 'queued',
            jobs: [],
          },
        }),
    ],
  ])('%s', async (op, call) => {
    const error = await thrown(call());
    expect(error).toBeInstanceOf(CiWorkflowError);
    expect((error as CiWorkflowError).code).toBe('API_FAILED');
    expect((error as CiWorkflowError).message).toContain(
      `fail_closed: ${op} request failed (fetch failed)`,
    );
  });

  it('a CiWorkflowError from the SDK passes through unchanged', async () => {
    const own = new CiWorkflowError('API_FAILED', 'HTTP 503');
    const error = await thrown(
      ciGateApiFrom(rejectingSdk(own)).gateStatus(ISSUE),
    );
    expect(error).toBe(own);
  });
});

// F-027 (internal)
describe('ciGateApiFrom: beforeCall refreshes credentials before every call', () => {
  it('runs before each of gate-status, gate-claims and gate-results', async () => {
    const order: string[] = [];
    let n = 0;
    const api = ciGateApiFrom(
      {
        issueGateVerificationGateStatusV1: () => {
          order.push('gate-status');
          return Promise.resolve({ data: { gates: [] } });
        },
        issueGateVerificationClaimGateAttemptV1: () => {
          order.push('gate-claims');
          return Promise.resolve({ data: { claim_token: 'c1' } });
        },
        issueGateVerificationReportGateResultsV1: () => {
          order.push('gate-results');
          return Promise.resolve({ data: { receipts: [] } });
        },
      },
      {
        beforeCall: () => {
          order.push(`refresh ${++n}`);
          return Promise.resolve();
        },
      },
    );
    await api.gateStatus(ISSUE);
    await api.claimGateAttempt(ISSUE, { link_id: LINK, rule_hash: 'e7' });
    await api.reportCiRun(ISSUE, {
      gate_type: 'ci_workflow',
      link_id: LINK,
      rule_hash: 'e7',
      ci_run: {
        run_id: 1,
        repository: 'acme/app',
        head_sha: 'a'.repeat(40),
        run_url: 'https://github.com/acme/app/actions/runs/1',
        status: 'queued',
        jobs: [],
      },
    });
    expect(order).toEqual([
      'refresh 1',
      'gate-status',
      'refresh 2',
      'gate-claims',
      'refresh 3',
      'gate-results',
    ]);
  });

  it('a refresh that throws is API_FAILED (retried by the poll) and sends nothing', async () => {
    let sent = 0;
    const api = ciGateApiFrom(
      {
        issueGateVerificationGateStatusV1: () => {
          sent++;
          return Promise.resolve({ data: { gates: [] } });
        },
        issueGateVerificationClaimGateAttemptV1: () =>
          Promise.reject(new Error('unused')),
        issueGateVerificationReportGateResultsV1: () =>
          Promise.reject(new Error('unused')),
      },
      {
        beforeCall: () =>
          Promise.reject(new Error('refresh failed: network error')),
      },
    );
    const error = await thrown(api.gateStatus(ISSUE));
    expect(error).toBeInstanceOf(CiWorkflowError);
    expect((error as CiWorkflowError).code).toBe('API_FAILED');
    expect(sent).toBe(0);
  });
});

// PR #4815 review 4699056114 — the release answer, mapped for the driver.
describe('ciGateApiFrom: releaseGateClaim', () => {
  const body = { link_id: LINK, rule_hash: 'e7', claim_token: 'c1' };
  const base = rejectingSdk(new Error('unused'));

  it('200 is ok, and the call carries the path and the body', async () => {
    const calls: unknown[] = [];
    const api = ciGateApiFrom({
      ...base,
      issueGateVerificationReleaseGateClaimV1: (o) => {
        calls.push(o);
        return Promise.resolve({ data: { link_id: LINK, released: true } });
      },
    });
    await expect(api.releaseGateClaim!(ISSUE, body)).resolves.toEqual({
      ok: true,
    });
    expect(calls).toEqual([{ path: { id: ISSUE }, body }]);
  });

  it('a 404 NO_CLAIM or 409 answer is not ok, with the server code', async () => {
    for (const [status, code] of [
      [404, 'NO_CLAIM'],
      [409, 'ATTEMPT_IN_PROGRESS'],
    ] as const) {
      const api = ciGateApiFrom({
        ...base,
        issueGateVerificationReleaseGateClaimV1: () =>
          Promise.resolve({
            error: { code, message: 'm' },
            response: { status },
          }),
      });
      await expect(api.releaseGateClaim!(ISSUE, body)).resolves.toMatchObject({
        ok: false,
        code,
      });
    }
  });

  it('an SDK without the call gives an adapter without releaseGateClaim', () => {
    expect(ciGateApiFrom(base).releaseGateClaim).toBeUndefined();
  });
});
