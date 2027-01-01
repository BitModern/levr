import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

// Never the login of the person who runs the tests.
vi.mock('../../auth/credentials.js', () => ({
  readCredentials: () => null,
  writeCredentials: vi.fn(),
  deleteCredentials: vi.fn(),
}));

import { recordingContext, sdk } from './ci-gate-sdk.test-helpers.js';
import { resolveToken } from '../../auth/resolve-token.js';
import { TransientRefreshError } from '../../auth/token-refresh.js';
import { configureClient } from '../../utils/sdk-client.js';

import {
  checkIssueCiGates,
  CiWorkflowError,
  MAX_TRANSIENT_FAILURES,
  settledOrphanRuns,
} from './ci-workflow.js';
import {
  deps,
  expiringLogin,
  fakeApi,
  inProgressGate,
  issuedGate,
  ISSUE,
  LINK,
  receipt,
  REPO,
  RULE,
  SHA,
  status,
  world,
} from './ci-workflow.test-helpers.js';
import { gatesRunDeps } from './runHandler.js';
import { gatesWaitHandler, waitExitCode, waitForCiGates } from './wait.js';

const done = (conclusion: string) => ({
  status: 'completed',
  conclusion,
  url: `https://github.com/${REPO}/actions/runs/123`,
  jobs: [{ name: 'test', conclusion }],
});

const finalized = (recorded: 'pass' | 'fail') =>
  receipt({
    recorded_status: recorded,
    ci_run: { kind: 'finalize', run_id: 123, written: true },
  });

const checkIn = receipt({
  ci_run: { kind: 'check_in', run_id: 123, written: false },
});

beforeEach(() => {
  settledOrphanRuns.clear();
});

describe('levr gates wait (internal)', () => {
  // T19
  it('exits 0 when every in_progress gate ended pass', async () => {
    const w = world({ views: { 123: done('success') } });
    const f = fakeApi({
      statuses: [status([inProgressGate()])],
      reports: [finalized('pass')],
    });
    const result = await waitForCiGates(deps(w, f.api), ISSUE, {
      timeoutMs: 60_000,
      check: checkIssueCiGates,
    });
    expect(result.exitCode).toBe(0);
  });

  it('exits 1 when one ended fail', async () => {
    const w = world({ views: { 123: done('failure') } });
    const f = fakeApi({
      statuses: [status([inProgressGate()])],
      reports: [finalized('fail')],
    });
    const result = await waitForCiGates(deps(w, f.api), ISSUE, {
      timeoutMs: 60_000,
      check: checkIssueCiGates,
    });
    expect(result.exitCode).toBe(1);
  });

  it('exits 2 on timeout with a gate still in_progress, filing a check-in on every poll', async () => {
    const w = world();
    const f = fakeApi({
      statuses: [status([inProgressGate()])],
      reports: [checkIn],
    });
    const out: string[] = [];
    const result = await waitForCiGates(deps(w, f.api, out), ISSUE, {
      timeoutMs: 45_000,
      check: checkIssueCiGates,
      pollMs: 15_000,
    });
    expect(result.exitCode).toBe(2);
    expect(f.reported.length).toBe(4);
    expect(out.join('\n')).toMatch(/timeout: 1 gate\(s\) still in_progress/);
  });

  // T20
  it('the losing waiter gets ATTEMPT_ALREADY_REPORTED, re-reads a recorded pass and exits 0', async () => {
    const w = world({ views: { 123: done('success') } });
    const f = fakeApi({
      statuses: [
        status([inProgressGate()]),
        status([inProgressGate()]),
        status([issuedGate({ status: 'passing', issued_rule_hash: null })]),
      ],
      reports: [
        {
          receipts: [
            {
              link_id: LINK,
              accepted: false,
              code: 'ATTEMPT_ALREADY_REPORTED',
            },
          ],
        },
      ],
    });
    const result = await waitForCiGates(deps(w, f.api), ISSUE, {
      timeoutMs: 60_000,
      check: checkIssueCiGates,
    });
    expect(result.exitCode).toBe(0);
  });

  it('on ATTEMPT_ALREADY_REPORTED with a recorded fail it exits 1', async () => {
    const w = world({ views: { 123: done('failure') } });
    const f = fakeApi({
      statuses: [
        status([inProgressGate()]),
        status([inProgressGate()]),
        status([issuedGate({ status: 'failing', issued_rule_hash: null })]),
      ],
      reports: [
        {
          receipts: [
            {
              link_id: LINK,
              accepted: false,
              code: 'ATTEMPT_ALREADY_REPORTED',
            },
          ],
        },
      ],
    });
    const result = await waitForCiGates(deps(w, f.api), ISSUE, {
      timeoutMs: 60_000,
      check: checkIssueCiGates,
    });
    expect(result.exitCode).toBe(1);
  });

  // G-007 (internal)
  it.each(['waived', 'not_applicable'])(
    'on ATTEMPT_ALREADY_REPORTED with gate status %s it settles as a pass and exits 0',
    async (recorded) => {
      const w = world({ views: { 123: done('success') } });
      const f = fakeApi({
        statuses: [
          status([inProgressGate()]),
          status([inProgressGate()]),
          status([issuedGate({ status: recorded, issued_rule_hash: null })]),
        ],
        reports: [
          {
            receipts: [
              {
                link_id: LINK,
                accepted: false,
                code: 'ATTEMPT_ALREADY_REPORTED',
              },
            ],
          },
        ],
      });
      const result = await waitForCiGates(deps(w, f.api), ISSUE, {
        timeoutMs: 60_000,
        check: checkIssueCiGates,
      });
      expect(result.outcomes).toEqual([
        { state: 'pass', link_id: LINK, run_id: 123 },
      ]);
      expect(result.exitCode).toBe(0);
    },
  );

  // DEC-4750 / F-001 (internal): the receipt is the positive evidence that
  // the attempt was REPORTED, so a non-verdict status there is recorded, exit 0.
  it('on ATTEMPT_ALREADY_REPORTED (the attempt was reported) with a status that is not a verdict it is recorded, exit 0, never refused', async () => {
    const w = world({ views: { 123: done('success') } });
    const f = fakeApi({
      statuses: [
        status([inProgressGate()]),
        status([inProgressGate()]),
        status([issuedGate({ status: 'unknown', issued_rule_hash: null })]),
      ],
      reports: [
        {
          receipts: [
            {
              link_id: LINK,
              accepted: false,
              code: 'ATTEMPT_ALREADY_REPORTED',
            },
          ],
        },
      ],
    });
    const out: string[] = [];
    const result = await waitForCiGates(deps(w, f.api, out), ISSUE, {
      timeoutMs: 60_000,
      check: checkIssueCiGates,
    });
    expect(result.outcomes).toEqual([
      { state: 'recorded', link_id: LINK, status: 'unknown', run_id: 123 },
    ]);
    expect(result.exitCode).toBe(0);
    expect(out.join('\n')).toMatch(/recorded \(run 123\); gate status unknown/);
  });

  // DEC-4750 — a lost race whose re-read still shows the gate in_progress on
  // THIS run (a lagging read) is recorded, exit 0: the attempt did not move,
  // so the run is never followed again and the wait never times out on it.
  it('on ATTEMPT_ALREADY_REPORTED with the gate still in_progress on this run it is recorded, exit 0, and the run is not followed', async () => {
    const w = world({ views: { 123: done('success') } });
    const f = fakeApi({
      statuses: [status([inProgressGate()])],
      reports: [
        {
          receipts: [
            {
              link_id: LINK,
              accepted: false,
              code: 'ATTEMPT_ALREADY_REPORTED',
            },
          ],
        },
      ],
    });
    const result = await waitForCiGates(deps(w, f.api), ISSUE, {
      timeoutMs: 60_000,
      check: checkIssueCiGates,
      pollMs: 15_000,
    });
    expect(result.outcomes).toEqual([
      { state: 'recorded', link_id: LINK, status: 'unknown', run_id: 123 },
    ]);
    expect(result.exitCode).toBe(0);
    expect(f.reported).toHaveLength(1);
  });

  // A lost race after which the attempt really moved to ANOTHER run follows
  // that new live run and exits on its verdict.
  it('on ATTEMPT_ALREADY_REPORTED with the gate now in_progress on another run it follows that run', async () => {
    const w = world({
      views: {
        123: done('success'),
        456: {
          ...done('success'),
          url: `https://github.com/${REPO}/actions/runs/456`,
        },
      },
    });
    const f = fakeApi({
      statuses: [
        status([inProgressGate()]),
        status([inProgressGate()]),
        status([inProgressGate({ run_id: 456 })]),
      ],
      reports: [
        {
          receipts: [
            {
              link_id: LINK,
              accepted: false,
              code: 'ATTEMPT_ALREADY_REPORTED',
            },
          ],
        },
        receipt({
          recorded_status: 'pass',
          ci_run: { kind: 'finalize', run_id: 456, written: true },
        }),
      ],
    });
    const result = await waitForCiGates(deps(w, f.api), ISSUE, {
      timeoutMs: 60_000,
      check: checkIssueCiGates,
    });
    expect(f.reported.map((r) => r.ci_run.run_id)).toEqual([123, 456]);
    expect(result.exitCode).toBe(0);
  });

  // F-001 (internal) — between the first read and the first poll the gate
  // left in_progress with no verdict and no issued attempt. Nothing shows its
  // attempt was reported (it may have been superseded or expired with nothing
  // recorded), so it is refused and the wait exits 1, never 0.
  it('a gate that left in_progress between the first read and the first poll with no verdict (superseded or expired, nothing recorded) is refused and exits 1', async () => {
    const w = world();
    const f = fakeApi({
      statuses: [
        status([inProgressGate()]),
        status([issuedGate({ status: 'unknown', issued_rule_hash: null })]),
      ],
    });
    const result = await waitForCiGates(deps(w, f.api), ISSUE, {
      timeoutMs: 60_000,
      check: checkIssueCiGates,
    });
    expect(f.reported).toHaveLength(0);
    expect(result.outcomes).toEqual([
      expect.objectContaining({
        state: 'refused',
        link_id: LINK,
        code: 'NO_ATTEMPT',
      }),
    ]);
    expect(result.exitCode).toBe(1);
  });

  // F-019 — ATTEMPT_NOT_RECORDED is transient: the next poll files again.
  it('ATTEMPT_NOT_RECORDED keeps the gate in_progress and the next poll files the final report again', async () => {
    const w = world({ views: { 123: done('success') } });
    const f = fakeApi({
      statuses: [status([inProgressGate()])],
      reports: [
        {
          receipts: [
            {
              link_id: LINK,
              accepted: false,
              code: 'ATTEMPT_NOT_RECORDED',
              reason: 'the write failed',
            },
          ],
        },
        finalized('pass'),
      ],
    });
    const out: string[] = [];
    const result = await waitForCiGates(deps(w, f.api, out), ISSUE, {
      timeoutMs: 600_000,
      check: checkIssueCiGates,
    });
    expect(f.reported).toHaveLength(2);
    expect(result.exitCode).toBe(0);
    expect(out.join('\n')).toMatch(
      /transient ATTEMPT_NOT_RECORDED \(1\/5 in a row\)/,
    );
  });

  // T21
  it('a waiter that gets RUN_ID_MISMATCH after a rebind follows the new run', async () => {
    const w = world({
      views: {
        123: done('success'),
        456: {
          ...done('success'),
          url: `https://github.com/${REPO}/actions/runs/456`,
        },
      },
    });
    const f = fakeApi({
      statuses: [
        status([inProgressGate()]),
        status([inProgressGate()]),
        status([inProgressGate({ run_id: 456 })]),
      ],
      reports: [
        {
          receipts: [
            { link_id: LINK, accepted: false, code: 'RUN_ID_MISMATCH' },
          ],
        },
        receipt({
          recorded_status: 'pass',
          ci_run: { kind: 'finalize', run_id: 456, written: true },
        }),
      ],
    });
    const result = await waitForCiGates(deps(w, f.api), ISSUE, {
      timeoutMs: 60_000,
      check: checkIssueCiGates,
    });
    expect(f.reported.map((r) => r.ci_run.run_id)).toEqual([123, 456]);
    expect(result.exitCode).toBe(0);
  });

  it('a gate superseded by a redeploy (STALE_RULE) exits 1 and its run is cancelled', async () => {
    const w = world();
    const f = fakeApi({
      statuses: [
        status([inProgressGate()]),
        status([inProgressGate({ stale: true })]),
        status(
          [issuedGate({ issued_rule_hash: null })],
          [
            {
              link_id: LINK,
              run_id: 123,
              run_url: null,
              repository: REPO,
              reason: 'rule_changed',
              rule_hash: RULE,
              head_sha: SHA,
            },
          ],
        ),
      ],
      reports: [
        {
          receipts: [
            {
              link_id: LINK,
              accepted: false,
              code: 'STALE_RULE',
              run_id: 123,
              superseded_reason: 'rule_changed',
            },
          ],
        },
      ],
    });
    const result = await waitForCiGates(deps(w, f.api), ISSUE, {
      timeoutMs: 60_000,
      check: checkIssueCiGates,
    });
    expect(result.exitCode).toBe(1);
    expect(
      w.calls.some((c) => c.args.join(' ') === `run cancel 123 --repo ${REPO}`),
    ).toBe(true);
  });

  it('waitExitCode: fail beats a timeout, a timeout beats pass', () => {
    expect(waitExitCode([{ state: 'pass', link_id: 'a' }])).toBe(0);
    expect(
      waitExitCode([
        { state: 'pass', link_id: 'a' },
        { state: 'in_progress', link_id: 'b', run_id: 1, run_url: '' },
      ]),
    ).toBe(2);
    expect(
      waitExitCode([
        { state: 'fail', link_id: 'a' },
        { state: 'in_progress', link_id: 'b', run_id: 1, run_url: '' },
      ]),
    ).toBe(1);
  });
});

// PR #4815 review 4699056124 — `gates wait` and `gates run` agree: a
// required CI gate that failed before the wait's first read exits 1, and an
// advisory (required: false) gate's fail never does.
describe('levr gates wait — agrees with gates run', () => {
  it('exits 1 when a required CI gate already has a fail recorded before the first read', async () => {
    const w = world();
    const f = fakeApi({
      statuses: [
        status([issuedGate({ status: 'failing', gate_key: 'ci_workflow' })]),
      ],
    });
    const result = await waitForCiGates(deps(w, f.api), ISSUE, {
      timeoutMs: 60_000,
      check: checkIssueCiGates,
    });
    expect(result.exitCode).toBe(1);
    expect(result.outcomes).toEqual([{ state: 'fail', link_id: LINK }]);
  });

  it.each(['pending', 'unverified', 'unknown'])(
    'exits non-zero when a required CI gate is %s with no run in_progress (re-issued or never begun)',
    async (st) => {
      const w = world();
      const f = fakeApi({
        statuses: [
          status([issuedGate({ status: st, gate_key: 'ci_workflow' })]),
        ],
      });
      const result = await waitForCiGates(deps(w, f.api), ISSUE, {
        timeoutMs: 60_000,
        check: checkIssueCiGates,
      });
      expect(result.exitCode).toBe(1);
      expect(result.outcomes[0]).toMatchObject({
        state: 'refused',
        code: 'NOT_RUN',
      });
    },
  );

  it('an advisory or unconfigured CI gate with no run never fails the wait', async () => {
    const w = world();
    const f = fakeApi({
      statuses: [
        status([
          issuedGate({
            status: 'pending',
            required: false,
            gate_key: 'ci_workflow',
          }),
          issuedGate({
            link_id: 'u',
            status: 'unconfigured',
            gate_key: 'ci_workflow',
          }),
        ]),
      ],
    });
    const result = await waitForCiGates(deps(w, f.api), ISSUE, {
      timeoutMs: 60_000,
      check: checkIssueCiGates,
    });
    expect(result.exitCode).toBe(0);
  });

  it('a fail recorded before the first read fails the exit code beside a tracked gate that passes', async () => {
    const w = world({ views: { 123: done('success') } });
    const f = fakeApi({
      statuses: [
        status([
          inProgressGate(),
          issuedGate({
            link_id: 'other-link',
            status: 'failing',
            gate_key: 'ci_workflow',
          }),
        ]),
      ],
      reports: [finalized('pass')],
    });
    const result = await waitForCiGates(deps(w, f.api), ISSUE, {
      timeoutMs: 60_000,
      check: checkIssueCiGates,
    });
    expect(result.exitCode).toBe(1);
  });

  it('a recorded fail on a non-CI gate, or on an advisory CI gate, still exits 0 with nothing in_progress', async () => {
    const w = world();
    const f = fakeApi({
      statuses: [
        status([
          issuedGate({ status: 'failing', gate_key: 'lint' }),
          issuedGate({
            link_id: 'adv',
            status: 'failing',
            gate_key: 'ci_workflow',
            required: false,
          }),
        ]),
      ],
    });
    const result = await waitForCiGates(deps(w, f.api), ISSUE, {
      timeoutMs: 60_000,
      check: checkIssueCiGates,
    });
    expect(result.exitCode).toBe(0);
  });

  it('an advisory gate that ends fail exits 0, as gates run does', async () => {
    const w = world({ views: { 123: done('failure') } });
    const f = fakeApi({
      statuses: [status([inProgressGate({}, { required: false })])],
      reports: [finalized('fail')],
    });
    const result = await waitForCiGates(deps(w, f.api), ISSUE, {
      timeoutMs: 60_000,
      check: checkIssueCiGates,
    });
    expect(result.outcomes[0]?.state).toBe('fail');
    expect(result.exitCode).toBe(0);
  });

  it('waitExitCode skips an advisory fail but still times out on an advisory in_progress', () => {
    const adv = new Set(['a']);
    expect(waitExitCode([{ state: 'fail', link_id: 'a' }], adv)).toBe(0);
    expect(
      waitExitCode(
        [{ state: 'in_progress', link_id: 'a', run_id: 1, run_url: '' }],
        adv,
      ),
    ).toBe(2);
    expect(
      waitExitCode(
        [
          { state: 'fail', link_id: 'a' },
          { state: 'refused', link_id: 'b', code: 'X', reason: 'r' },
        ],
        adv,
      ),
    ).toBe(1);
  });
});

describe('levr gates wait — final-review fixes (internal)', () => {
  // F-003 (internal) — the server's receipt for a report on the run a rerun
  // moved off (gate-verification.service.ts, CI_RUN_REBOUND_REASON).
  const reboundReceipt = {
    receipts: [
      {
        link_id: LINK,
        accepted: false,
        code: 'STALE_RULE',
        reason: 'run 123 is no longer the attempt: it was rebound to run 456',
        run_id: 123,
        superseded_reason: 'rebound',
      },
    ],
  };

  it('a STALE_RULE receipt with superseded_reason rebound re-reads gate status and follows the new run', async () => {
    const w = world({
      views: {
        123: done('success'),
        456: {
          ...done('success'),
          url: `https://github.com/${REPO}/actions/runs/456`,
        },
      },
    });
    const f = fakeApi({
      statuses: [
        status([inProgressGate()]),
        status([inProgressGate()]),
        status([inProgressGate({ run_id: 456 })]),
      ],
      reports: [
        reboundReceipt,
        receipt({
          recorded_status: 'pass',
          ci_run: { kind: 'finalize', run_id: 456, written: true },
        }),
      ],
    });
    const result = await waitForCiGates(deps(w, f.api), ISSUE, {
      timeoutMs: 60_000,
      check: checkIssueCiGates,
    });
    expect(f.reported.map((r) => r.ci_run.run_id)).toEqual([123, 456]);
    expect(result.exitCode).toBe(0);
  });

  it('a rebound receipt with no other live run on the gate is superseded (rebound)', async () => {
    const w = world({ views: { 123: done('success') } });
    const f = fakeApi({
      statuses: [
        status([inProgressGate()]),
        status([inProgressGate()]),
        status([issuedGate({ issued_rule_hash: null })]),
      ],
      reports: [reboundReceipt],
    });
    const result = await waitForCiGates(deps(w, f.api), ISSUE, {
      timeoutMs: 60_000,
      check: checkIssueCiGates,
    });
    expect(result.outcomes[0]).toMatchObject({
      state: 'superseded',
      reason: 'rebound',
    });
    expect(result.exitCode).toBe(1);
  });

  // F-017 CLI half
  it('an accepted finalize with no recorded_status re-reads gate status for the verdict instead of failing', async () => {
    const w = world({ views: { 123: done('success') } });
    const f = fakeApi({
      statuses: [
        status([inProgressGate()]),
        status([inProgressGate()]),
        status([inProgressGate({}, { status: 'passing' })]),
      ],
      reports: [
        receipt({ ci_run: { kind: 'finalize', run_id: 123, written: true } }),
      ],
    });
    const result = await waitForCiGates(deps(w, f.api), ISSUE, {
      timeoutMs: 60_000,
      check: checkIssueCiGates,
    });
    expect(result.exitCode).toBe(0);
    expect(result.outcomes[0]).toMatchObject({ state: 'pass' });
  });

  // F-004 (internal)
  it('one transient gh failure does not end the wait: the gate stays pending and the next poll passes', async () => {
    const w = world({ views: { 123: 'auth_error' } });
    const f = fakeApi({
      statuses: [status([inProgressGate()])],
      reports: [finalized('pass')],
    });
    const out: string[] = [];
    const d = deps(w, f.api, out);
    const sleep = d.sleep;
    d.sleep = async (ms) => {
      w.views[123] = done('success');
      await sleep(ms);
    };
    const result = await waitForCiGates(d, ISSUE, {
      timeoutMs: 600_000,
      check: checkIssueCiGates,
    });
    expect(out.join('\n')).toMatch(/transient GH_FAILED \(1\/5 in a row\)/);
    expect(result.exitCode).toBe(0);
  });

  it('MAX_TRANSIENT_FAILURES transient failures in a row refuse the gate and exit 1', async () => {
    const w = world({ views: { 123: 'auth_error' } });
    const f = fakeApi({ statuses: [status([inProgressGate()])] });
    const result = await waitForCiGates(deps(w, f.api), ISSUE, {
      timeoutMs: 3_600_000,
      check: checkIssueCiGates,
    });
    expect(result.exitCode).toBe(1);
    expect(result.outcomes[0]).toMatchObject({
      state: 'refused',
      code: 'GH_FAILED',
    });
    expect(
      w.calls.filter((c) => c.args[0] === 'run' && c.args[1] === 'view'),
    ).toHaveLength(MAX_TRANSIENT_FAILURES);
  });

  it('a poll whose gate-status read fails with API_FAILED is retried; a non-transient error still ends the wait', async () => {
    const w = world({ views: { 123: done('success') } });
    const f = fakeApi({
      statuses: [status([inProgressGate()])],
      reports: [finalized('pass')],
    });
    let failures = 1;
    const real = f.api.gateStatus.bind(f.api);
    let reads = 0;
    f.api.gateStatus = (id) => {
      reads++;
      if (reads === 2 && failures-- > 0) {
        return Promise.reject(new CiWorkflowError('API_FAILED', 'HTTP 502'));
      }
      return real(id);
    };
    const ok = await waitForCiGates(deps(w, f.api), ISSUE, {
      timeoutMs: 60_000,
      check: checkIssueCiGates,
    });
    expect(ok.exitCode).toBe(0);

    const w2 = world();
    const f2 = fakeApi({ statuses: [status([inProgressGate()])] });
    let reads2 = 0;
    const real2 = f2.api.gateStatus.bind(f2.api);
    f2.api.gateStatus = (id) =>
      ++reads2 === 2
        ? Promise.reject(new CiWorkflowError('INVALID_OP', 'bad op'))
        : real2(id);
    await expect(
      waitForCiGates(deps(w2, f2.api), ISSUE, {
        timeoutMs: 60_000,
        check: checkIssueCiGates,
      }),
    ).rejects.toThrow('INVALID_OP');
  });
});

// F-006 (internal) — the handler, not just waitForCiGates: it must build its
// API with the credential refresh, or a wait outliving the token 401s.
describe('levr gates wait — handler credential refresh', () => {
  const realCiDeps = gatesRunDeps.ciDeps;
  beforeEach(() => {
    vi.clearAllMocks();
    settledOrphanRuns.clear();
  });

  it('refreshes a stored login before every call: once the start-up token expires, no poll carries it and the wait exits 0 on the pass', async () => {
    onTestFinished(() => {
      gatesRunDeps.ciDeps = realCiDeps;
      vi.mocked(configureClient).mockImplementation(() => undefined);
      vi.mocked(resolveToken).mockImplementation(() =>
        Promise.resolve({ type: 'pat', token: 't' }),
      );
      sdk.issueGateVerificationGateStatusV1.mockReset();
      sdk.issueGateVerificationReportGateResultsV1.mockReset();
    });
    const login = expiringLogin();
    vi.mocked(resolveToken).mockImplementation(login.issue);
    vi.mocked(configureClient).mockImplementation(login.capture);
    const w = world({ views: { 123: done('success') } });
    gatesRunDeps.ciDeps = (api, out) => ({ ...deps(w, api), out });
    let reads = 0;
    let reported = false;
    sdk.issueGateVerificationGateStatusV1.mockImplementation(() => {
      const denied = login.send();
      if (denied) return Promise.resolve(denied);
      // After the first read every token used so far expires.
      if (++reads === 1) login.expireAll();
      return Promise.resolve({
        data: status([
          reported
            ? issuedGate({ status: 'passing', issued_rule_hash: null })
            : inProgressGate(),
        ]),
      });
    });
    sdk.issueGateVerificationReportGateResultsV1.mockImplementation(() => {
      const denied = login.send();
      if (denied) return Promise.resolve(denied);
      reported = true;
      return Promise.resolve({
        data: {
          receipts: [
            {
              link_id: LINK,
              accepted: true,
              recorded_status: 'pass',
              ci_run: { kind: 'finalize', run_id: 123, written: true },
            },
          ],
        },
      });
    });
    const { ctx, written } = recordingContext();
    await gatesWaitHandler.call(ctx, { timeout: 60, verbose: false }, ISSUE);
    expect(reported).toBe(true);
    expect(login.seen).not.toContain('t0');
    expect(login.seen.length).toBeGreaterThanOrEqual(3);
    expect(new Set(login.seen).size).toBe(login.seen.length);
    expect(written.join('')).not.toMatch(/HTTP 401/);
    expect(ctx.process.exitCode).toBe(0);
  });

  it('goes on with the login it holds while a renewal keeps failing, instead of using up its failed polls', async () => {
    onTestFinished(() => {
      gatesRunDeps.ciDeps = realCiDeps;
      vi.mocked(resolveToken).mockImplementation(() =>
        Promise.resolve({ type: 'pat', token: 't' }),
      );
      sdk.issueGateVerificationGateStatusV1.mockReset();
      sdk.issueGateVerificationReportGateResultsV1.mockReset();
    });
    vi.mocked(resolveToken)
      .mockResolvedValueOnce({ type: 'pat', token: 't', source: 'stored' })
      // The first read of the gates, before the wait begins.
      .mockResolvedValueOnce({ type: 'pat', token: 't', source: 'stored' })
      .mockRejectedValue(new TransientRefreshError('HTTP 503'));
    const w = world();
    gatesRunDeps.ciDeps = (api, out) => ({ ...deps(w, api), out });
    let reads = 0;
    sdk.issueGateVerificationGateStatusV1.mockImplementation(() => {
      reads++;
      return Promise.resolve({ data: status([inProgressGate()]) });
    });
    sdk.issueGateVerificationReportGateResultsV1.mockResolvedValue({
      data: checkIn,
    });
    const { ctx, written } = recordingContext();
    await gatesWaitHandler.call(ctx, { timeout: 300, verbose: false }, ISSUE);

    expect(written.join('').match(/poll failed/g)).toHaveLength(1);
    expect(reads).toBeGreaterThan(5);
    // The gate never ended: the whole wait was used.
    expect(ctx.process.exitCode).toBe(2);
  });
});
