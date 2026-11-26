import { beforeEach, describe, expect, it } from 'vitest';

import { redactCiLogTokens } from '@levr/shared';

import {
  cancelOrphanedRuns,
  checkInProgressGate,
  ciRunBody,
  execTimeoutFor,
  ENDED_ORPHAN_RECHECK_MS,
  EXEC_TIMEOUT_MS,
  LIVE_RUN_LIST_LIMIT,
  liveRunIds,
  LOG_FAILED_TIMEOUT_MS,
  MAX_TRANSIENT_FAILURES,
  runTitleOwnedBy,
  settledOrphanRuns,
  checkIssueCiGates,
  CiWorkflowError,
  finishedElsewhere,
  failedLogTails,
  isReuseCandidate,
  LOG_TAIL_PER_JOB_BYTES,
  LOG_TAIL_TOTAL_BYTES,
  newDispatchId,
  pickReusableRun,
  repositoryFromRemoteUrl,
  RETIRE_POLL_BUDGET_MS,
  retireMovedRun,
  assertMovedHeadPushed,
  REUSABLE_RUN_STATES,
  runCiWorkflowOp,
  tailBytes,
  type CiGateApi,
  type ListedRun,
} from './ci-workflow.js';
import {
  deps,
  fakeApi,
  ghCalls,
  inProgressGate,
  issuedGate,
  ISSUE,
  LINK,
  OP,
  OTHER_SHA,
  receipt,
  REPO,
  RULE,
  SHA,
  status,
  world,
} from './ci-workflow.test-helpers.js';
import { outcomeFails, waitExitCode } from './wait.js';

const KEY_PREFIX = `${LINK}.${RULE}.`;

function listed(
  id: number,
  title: string,
  state: { status: string; conclusion?: string | null },
  minute = 0,
): ListedRun {
  return {
    databaseId: id,
    displayTitle: title,
    status: state.status,
    conclusion: state.conclusion ?? null,
    createdAt: new Date(2026, 10, 9, 10, minute).toISOString(),
  };
}

async function refusal(p: Promise<unknown>): Promise<CiWorkflowError> {
  try {
    await p;
  } catch (error) {
    if (error instanceof CiWorkflowError) return error;
    throw error;
  }
  throw new Error('expected a CiWorkflowError');
}

/** Record API calls in the world's call log, to check ordering. */
function ordered(api: CiGateApi, w: ReturnType<typeof world>): CiGateApi {
  return {
    gateStatus: (id) => {
      w.calls.push({ file: 'api', args: ['gateStatus'] });
      return api.gateStatus(id);
    },
    claimGateAttempt: (id, body) => {
      w.calls.push({ file: 'api', args: ['claim'] });
      return api.claimGateAttempt(id, body);
    },
    reportCiRun: (id, entry) => {
      w.calls.push({ file: 'api', args: ['report'] });
      return api.reportCiRun(id, entry);
    },
  };
}

beforeEach(() => {
  // The per-process orphan memo (F-015) is module state: each test is its
  // own process here.
  settledOrphanRuns.clear();
});

describe('ci_workflow driver (internal)', () => {
  // T1
  it('with no run found, dispatches, finds its run, files the begin report under --background, then a completed success run gets a final report with jobs', async () => {
    const w = world();
    const f = fakeApi({ statuses: [status([issuedGate()])] });
    const out: string[] = [];
    const outcome = await runCiWorkflowOp(OP, {
      deps: deps(w, f.api, out),
      background: true,
    });

    expect(f.claims).toEqual([{ link_id: LINK, rule_hash: RULE }]);
    const dispatch = ghCalls(w).find((c) => c.startsWith('workflow run'))!;
    expect(dispatch).toBe(
      `workflow run --repo ${REPO} --ref feat -f sha=${SHA} ` +
        `-f levr_gate=${KEY_PREFIX}01cccccccccccccc -f suite=@all -- levr.yml`,
    );
    expect(f.reported).toHaveLength(1);
    expect(f.reported[0]).toMatchObject({
      gate_type: 'ci_workflow',
      link_id: LINK,
      rule_hash: RULE,
      claim_token: 'claim-1',
      ci_run: {
        run_id: 101,
        repository: REPO,
        head_sha: SHA,
        run_url: `https://github.com/${REPO}/actions/runs/101`,
        status: 'queued',
      },
    });
    expect(outcome).toMatchObject({ state: 'in_progress', run_id: 101 });

    // The run completes: status files the final report with its jobs.
    w.views[101] = {
      status: 'completed',
      conclusion: 'success',
      url: `https://github.com/${REPO}/actions/runs/101`,
      jobs: [{ name: 'test', conclusion: 'success' }],
    };
    const g = fakeApi({
      statuses: [status([inProgressGate({ run_id: 101 })])],
      reports: [
        receipt({
          recorded_status: 'pass',
          ci_run: { kind: 'finalize', run_id: 101, written: true },
        }),
      ],
    });
    const final = await checkInProgressGate(
      deps(w, g.api),
      ISSUE,
      inProgressGate({ run_id: 101 }),
    );
    expect(g.reported[0]!.ci_run).toMatchObject({
      run_id: 101,
      status: 'completed',
      conclusion: 'success',
      jobs: [{ name: 'test', conclusion: 'success' }],
    });
    expect(final).toMatchObject({ state: 'pass' });
  });

  it('every gh call carries --repo, and dispatch_id is 16 lowercase hex', async () => {
    expect(newDispatchId()).toMatch(/^[0-9a-f]{16}$/);
    expect(newDispatchId()).not.toBe(newDispatchId());

    // A-007 — dispatch, status, rerun and an orphan cancel: every gh call
    // about a repository names it with --repo (gh api names it in its
    // repos/<owner>/<name>/ path, which is the same pin). Only `--version`
    // and `auth status` are about no repository.
    const w = world({ nextRunId: 101 });
    const f = fakeApi({
      statuses: [
        status([issuedGate()]),
        status(
          [inProgressGate({ run_id: 101 })],
          [
            {
              link_id: LINK,
              run_id: 9,
              run_url: null,
              repository: 'acme/other',
              reason: 'rule_changed',
              rule_hash: RULE,
              head_sha: SHA,
            },
          ],
        ),
      ],
    });
    const d = deps(w, f.api);
    await runCiWorkflowOp(OP, { deps: d, background: true });
    await checkIssueCiGates(d, ISSUE);
    await runCiWorkflowOp(OP, { deps: d, background: true, rerun: true });
    await cancelOrphanedRuns(d, [
      {
        link_id: LINK,
        run_id: 9,
        run_url: null,
        repository: 'acme/other',
        reason: 'rule_changed',
        rule_hash: RULE,
        head_sha: SHA,
      },
    ]);
    const calls = w.calls.filter((c) => c.file === 'gh');
    const kinds = new Set(calls.map((c) => c.args.slice(0, 2).join(' ')));
    for (const k of ['workflow run', 'run list', 'run view', 'run cancel']) {
      expect(kinds.has(k)).toBe(true);
    }
    for (const call of calls) {
      if (call.args[0] === '--version' || call.args[0] === 'auth') continue;
      if (call.args[0] === 'api') {
        expect(call.args[1]).toMatch(/^repos\/[^/]+\/[^/]+\//);
        continue;
      }
      const at = call.args.indexOf('--repo');
      expect(at, call.args.join(' ')).toBeGreaterThan(-1);
      expect(call.args[at + 1]).toMatch(/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/);
    }
  });

  // T2
  it('refuses SHA_NOT_PUSHED_HEAD when sha is not the pushed head of ref, and dispatches nothing', async () => {
    const w = world({ remoteHeads: { [`${REPO} feat`]: OTHER_SHA } });
    const f = fakeApi({ statuses: [status([issuedGate()])] });
    const error = await refusal(
      runCiWorkflowOp(OP, { deps: deps(w, f.api), background: true }),
    );
    expect(error.code).toBe('SHA_NOT_PUSHED_HEAD');
    expect(ghCalls(w).some((c) => c.startsWith('workflow run'))).toBe(false);
    expect(f.reported).toHaveLength(0);
  });

  // T3
  it.each([
    ['missing', { ghMissing: true }, 'GH_MISSING'],
    ['unauthenticated', { ghUnauthenticated: true }, 'GH_UNAUTHENTICATED'],
  ] as const)(
    'gh %s: fail_closed naming gh auth login, nothing reported as pass',
    async (_label, overrides, code) => {
      const w = world(overrides);
      const f = fakeApi({ statuses: [status([issuedGate()])] });
      const error = await refusal(
        runCiWorkflowOp(OP, { deps: deps(w, f.api), background: true }),
      );
      expect(error.code).toBe(code);
      expect(error.message).toMatch(/fail_closed/);
      expect(error.message).toMatch(/gh auth login/);
      expect(f.reported).toHaveLength(0);
    },
  );

  // T4
  it.each(['cancelled', 'timed_out', 'skipped', 'stale'])(
    'a listed run that ended %s is never reused: a new run is dispatched',
    async (conclusion) => {
      const w = world({
        runs: [
          listed(50, `levr ${SHA} ${KEY_PREFIX}0000000000000000`, {
            status: 'completed',
            conclusion,
          }),
        ],
      });
      const f = fakeApi({ statuses: [status([issuedGate()])] });
      await runCiWorkflowOp(OP, { deps: deps(w, f.api), background: true });
      expect(ghCalls(w).some((c) => c.startsWith('workflow run'))).toBe(true);
      expect(f.reported[0]!.ci_run.run_id).toBe(101);
    },
  );

  // The reuse contract is checked again on the VIEWED state: a run listed
  // queued that ended cancelled (or skipped, stale, timed_out) or is gone by
  // the time it is viewed is never reused.
  it.each(['cancelled', 'timed_out', 'skipped', 'stale', 'gone'])(
    'a run listed queued but viewed %s is never reused: a new run is dispatched and bound',
    async (ended) => {
      const w = world({
        runs: [
          listed(52, `levr ${SHA} ${KEY_PREFIX}0000000000000000`, {
            status: 'queued',
          }),
        ],
        views: {
          52:
            ended === 'gone'
              ? 'not_found'
              : {
                  status: 'completed',
                  conclusion: ended,
                  jobs: [],
                  url: `https://github.com/${REPO}/actions/runs/52`,
                  displayTitle: `levr ${SHA} ${KEY_PREFIX}0000000000000000`,
                },
        },
      });
      const f = fakeApi({ statuses: [status([issuedGate()])] });
      await runCiWorkflowOp(OP, { deps: deps(w, f.api), background: true });
      expect(
        ghCalls(w).filter((c) => c.startsWith('workflow run')),
      ).toHaveLength(1);
      expect(f.reported.map((r) => r.ci_run.run_id)).toEqual([101]);
    },
  );

  // The reuse contract's TITLE is checked again on the viewed run too: a run
  // listed with the sha token and the `<levr_gate>.<rule_hash>.` prefix whose
  // viewed title lacks either is never reused.
  it.each([
    ['the sha token', `levr ${'b'.repeat(40)} ${KEY_PREFIX}0000000000000000`],
    ['the reuse prefix', `levr ${SHA} other.gate.0000000000000000`],
    ['the sha as a whole token', `levr ${SHA}x ${KEY_PREFIX}0000000000000000`],
  ])(
    'a run listed as a candidate whose viewed title lacks %s is never reused: a new run is dispatched and bound',
    async (_lacks, viewedTitle) => {
      const w = world({
        runs: [
          listed(52, `levr ${SHA} ${KEY_PREFIX}0000000000000000`, {
            status: 'queued',
          }),
        ],
        views: {
          52: {
            status: 'queued',
            conclusion: null,
            jobs: [],
            url: `https://github.com/${REPO}/actions/runs/52`,
            displayTitle: viewedTitle,
          },
        },
      });
      const f = fakeApi({ statuses: [status([issuedGate()])] });
      await runCiWorkflowOp(OP, { deps: deps(w, f.api), background: true });
      expect(
        ghCalls(w).filter((c) => c.startsWith('workflow run')),
      ).toHaveLength(1);
      expect(f.reported.map((r) => r.ci_run.run_id)).toEqual([101]);
    },
  );

  it('reuses the newest queued, in_progress, success or failure run for the sha and gate', async () => {
    expect(REUSABLE_RUN_STATES).toHaveLength(4);
    const w = world({
      runs: [
        listed(
          60,
          `levr ${SHA} ${KEY_PREFIX}1111111111111111`,
          {
            status: 'completed',
            conclusion: 'failure',
          },
          1,
        ),
        listed(
          61,
          `levr ${SHA} ${KEY_PREFIX}2222222222222222`,
          {
            status: 'in_progress',
          },
          5,
        ),
      ],
    });
    const f = fakeApi({ statuses: [status([issuedGate()])] });
    await runCiWorkflowOp(OP, { deps: deps(w, f.api), background: true });
    expect(ghCalls(w).some((c) => c.startsWith('workflow run'))).toBe(false);
    expect(f.reported[0]!.ci_run.run_id).toBe(61);
  });

  // T5
  it('--rerun dispatches a new run even with a successful run on the sha', async () => {
    const w = world({
      runs: [
        listed(70, `levr ${SHA} ${KEY_PREFIX}3333333333333333`, {
          status: 'completed',
          conclusion: 'success',
        }),
      ],
      nextRunId: 200,
    });
    const f = fakeApi({ statuses: [status([issuedGate()])] });
    await runCiWorkflowOp(OP, {
      deps: deps(w, f.api),
      background: true,
      rerun: true,
    });
    expect(ghCalls(w).some((c) => c.startsWith('workflow run'))).toBe(true);
    expect(f.reported[0]!.ci_run.run_id).toBe(200);
  });

  // T6
  it('cancels each orphaned_runs entry still queued or in_progress once per pass, with its repository, and prints it; an ended run is left alone', async () => {
    const w = world({
      views: {
        8: {
          status: 'completed',
          conclusion: 'success',
          jobs: [],
          url: 'u',
        },
      },
    });
    const out: string[] = [];
    const f = fakeApi({ statuses: [status([])] });
    const d = deps(w, f.api, out);
    const orphans = [
      {
        link_id: LINK,
        run_id: 7,
        run_url: null,
        repository: 'acme/other',
        reason: 'rule_changed',
        rule_hash: RULE,
        head_sha: SHA,
      },
      {
        link_id: LINK,
        run_id: 8,
        run_url: null,
        repository: REPO,
        reason: 'rebound',
        rule_hash: RULE,
        head_sha: SHA,
      },
    ];
    await cancelOrphanedRuns(d, orphans);
    // Still live on the next pass (the fake never ends it): cancelled again,
    // never skipped on a memo.
    await cancelOrphanedRuns(d, orphans);
    const cancels = ghCalls(w).filter((c) => c.startsWith('run cancel'));
    expect(cancels).toEqual([
      'run cancel 7 --repo acme/other',
      'run cancel 7 --repo acme/other',
    ]);
    expect(out).toContain('cancelled run 7: rule_changed');
  });

  // T9
  it("a second shell that loses the claim (ATTEMPT_ALREADY_CLAIMED) dispatches nothing and reads the first shell's run", async () => {
    const w = world();
    const f = fakeApi({
      statuses: [
        status([issuedGate()]),
        status([inProgressGate({ run_id: 555 })]),
      ],
      claim: { ok: false, code: 'ATTEMPT_ALREADY_CLAIMED', message: '409' },
    });
    const outcome = await runCiWorkflowOp(OP, {
      deps: deps(w, f.api),
      background: true,
    });
    // Only the read-only preflight ran before the claim (F-001): gh version,
    // auth status and the pushed-head check. Nothing listed, dispatched or
    // cancelled.
    expect(ghCalls(w)).toEqual([
      '--version',
      'auth status --hostname github.com',
      `api repos/${REPO}/git/ref/heads/feat --jq .object.sha`,
    ]);
    expect(f.claims).toHaveLength(1);
    expect(f.reported).toHaveLength(0);
    expect(outcome).toMatchObject({ state: 'in_progress', run_id: 555 });
  });

  // T10
  it('gate g1 never matches a run titled for g10, and a run under an older rule_hash is not reused', () => {
    const g10 = listed(1, `levr ${SHA} g10.${RULE}.aaaaaaaaaaaaaaaa`, {
      status: 'queued',
    });
    const old = listed(2, `levr ${SHA} g1.e6.old.aaaaaaaaaaaaaaaa`, {
      status: 'queued',
    });
    const mine = listed(3, `levr ${SHA} g1.${RULE}.aaaaaaaaaaaaaaaa`, {
      status: 'queued',
    });
    expect(isReuseCandidate(g10, SHA, 'g1', RULE)).toBe(false);
    expect(isReuseCandidate(old, SHA, 'g1', RULE)).toBe(false);
    expect(isReuseCandidate(mine, SHA, 'g1', RULE)).toBe(true);
  });

  // T16
  it('finds a run by the sha token of its title only: a run titled for another sha is not a candidate', () => {
    const other = listed(4, `levr ${OTHER_SHA} ${KEY_PREFIX}aaaaaaaaaaaaaaaa`, {
      status: 'queued',
    });
    const shaPrefix = listed(5, `levr ${SHA}x ${KEY_PREFIX}aaaaaaaaaaaaaaaa`, {
      status: 'queued',
    });
    const mine = listed(6, `levr ${SHA} ${KEY_PREFIX}aaaaaaaaaaaaaaaa`, {
      status: 'queued',
    });
    expect(
      pickReusableRun([other, shaPrefix, mine], SHA, LINK, RULE)?.databaseId,
    ).toBe(6);
    expect(pickReusableRun([other, shaPrefix], SHA, LINK, RULE)).toBeNull();
  });

  // T11
  it('a 404 from gh run view on a readable repository files a final report with no conclusion and no jobs', async () => {
    const w = world({ views: { 123: 'not_found' } });
    const f = fakeApi({
      statuses: [status([inProgressGate()])],
      reports: [
        receipt({
          recorded_status: 'fail',
          ci_run: { kind: 'finalize', run_id: 123, written: true },
        }),
      ],
    });
    const outcome = await checkInProgressGate(
      deps(w, f.api),
      ISSUE,
      inProgressGate(),
    );
    expect(ghCalls(w)).toContain(
      `run list --repo ${REPO} --limit 1 --json databaseId`,
    );
    expect(f.reported[0]!.ci_run).toEqual({
      run_id: 123,
      repository: REPO,
      head_sha: SHA,
      run_url: `https://github.com/${REPO}/actions/runs/123`,
      status: 'completed',
      jobs: [],
    });
    expect(outcome.state).toBe('fail');
  });

  it.each([
    [
      'a 404 on an unreadable repository',
      { views: { 123: 'not_found' as const }, repoReadable: false },
      'RUN_NOT_ACCESSIBLE',
    ],
    ['an auth failure', { views: { 123: 'auth_error' as const } }, 'GH_FAILED'],
  ])('%s files nothing', async (_label, overrides, code) => {
    const w = world(overrides);
    const f = fakeApi({ statuses: [status([inProgressGate()])] });
    const error = await refusal(
      checkInProgressGate(deps(w, f.api), ISSUE, inProgressGate()),
    );
    expect(error.code).toBe(code);
    expect(f.reported).toHaveLength(0);
  });

  // T12
  it('--rerun on an in_progress attempt takes no claim, reports rerun with previous_run_id, and cancels the old run only after the rebind is accepted', async () => {
    const w = world({ nextRunId: 456 });
    const f = fakeApi({
      statuses: [status([inProgressGate()])],
      reports: [
        receipt({ ci_run: { kind: 'rebind', run_id: 456, written: true } }),
      ],
    });
    const out: string[] = [];
    const outcome = await runCiWorkflowOp(OP, {
      deps: deps(w, ordered(f.api, w), out),
      background: true,
      rerun: true,
    });
    expect(f.claims).toHaveLength(0);
    expect(f.reported[0]).toMatchObject({
      rerun: true,
      previous_run_id: 123,
      rule_hash: RULE,
      ci_run: { run_id: 456, repository: REPO, head_sha: SHA },
    });
    const seq = w.calls.map((c) => `${c.file} ${c.args.slice(0, 3).join(' ')}`);
    const reportAt = seq.indexOf('api report');
    const cancelAt = seq.findIndex((s) => s.startsWith('gh run cancel 123'));
    expect(reportAt).toBeGreaterThan(-1);
    expect(cancelAt).toBeGreaterThan(reportAt);
    expect(out).toContain('cancelled run 123: rebound to run 456');
    expect(outcome).toMatchObject({ state: 'in_progress', run_id: 456 });
  });

  // T14
  it('a rerun whose rebind is refused ATTEMPT_ALREADY_REPORTED cancels the run it just dispatched and exits on the recorded verdict', async () => {
    const w = world({ nextRunId: 456 });
    const f = fakeApi({
      statuses: [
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
    const out: string[] = [];
    const outcome = await runCiWorkflowOp(OP, {
      deps: deps(w, f.api, out),
      background: true,
      rerun: true,
    });
    const cancels = ghCalls(w).filter((c) => c.startsWith('run cancel'));
    expect(cancels).toEqual([`run cancel 456 --repo ${REPO}`]);
    expect(out).toContain(
      'cancelled run 456: rerun lost to ATTEMPT_ALREADY_REPORTED',
    );
    expect(outcome.state).toBe('pass');
  });

  // T15 + T22
  it("two reruns at once: each binds or cancels only the run carrying its own dispatch_id; the loser (RUN_ID_MISMATCH) cancels its own run, never the winner's, and follows the winner", async () => {
    const winnerKey = `${KEY_PREFIX}ffffffffffffffff`;
    const w = world({
      nextRunId: 456,
      extraRuns: [
        listed(999, `levr ${SHA} ${winnerKey}`, { status: 'queued' }, 30),
      ],
    });
    const f = fakeApi({
      statuses: [
        status([inProgressGate()]),
        status([inProgressGate({ run_id: 999 })]),
      ],
      reports: [
        {
          receipts: [
            { link_id: LINK, accepted: false, code: 'RUN_ID_MISMATCH' },
          ],
        },
      ],
    });
    const out: string[] = [];
    const outcome = await runCiWorkflowOp(OP, {
      deps: deps(w, f.api, out),
      background: true,
      rerun: true,
    });
    // Its own run is the one whose title has its own full dispatch key.
    expect(f.reported[0]!.ci_run.run_id).toBe(456);
    const cancels = ghCalls(w).filter((c) => c.startsWith('run cancel'));
    expect(cancels).toEqual([`run cancel 456 --repo ${REPO}`]);
    expect(cancels.some((c) => c.includes('999'))).toBe(false);
    expect(out).toContain('cancelled run 456: rerun lost to RUN_ID_MISMATCH');
    expect(outcome).toMatchObject({ state: 'in_progress', run_id: 999 });
  });

  it('a refused rerun whose cancel also fails prints the exact gh run cancel command and fails', async () => {
    const w = world({ nextRunId: 456, cancelFails: true });
    const f = fakeApi({
      statuses: [status([inProgressGate()])],
      reports: [
        {
          receipts: [
            { link_id: LINK, accepted: false, code: 'STALE_RULE', run_id: 123 },
          ],
        },
      ],
    });
    const out: string[] = [];
    const error = await refusal(
      runCiWorkflowOp(OP, {
        deps: deps(w, f.api, out),
        background: true,
        rerun: true,
      }),
    );
    expect(error.code).toBe('CANCEL_FAILED');
    expect(out.join('\n')).toContain(`gh run cancel 456 --repo ${REPO}`);
  });

  // PR #4815 review 4699056056 — after a push, the old commit's run is never
  // followed as HEAD's, and --rerun says so instead of SHA_NOT_PUSHED_HEAD.
  describe('a gate in_progress on a run for another commit than HEAD', () => {
    const moved = () =>
      world({
        head: OTHER_SHA,
        remoteHeads: { [`${REPO} feat`]: OTHER_SHA },
      });

    it('is refused HEAD_MOVED, never followed, reporting and dispatching nothing', async () => {
      const w = moved();
      const f = fakeApi({ statuses: [status([inProgressGate()])] });
      const error = await refusal(
        runCiWorkflowOp(OP, { deps: deps(w, f.api), background: true }),
      );
      expect(error.code).toBe('HEAD_MOVED');
      expect(error.message).toContain(SHA);
      expect(error.message).toContain(OTHER_SHA);
      expect(error.message).toContain('--rerun');
      expect(f.reported).toHaveLength(0);
      expect(ghCalls(w).some((c) => c.startsWith('workflow run'))).toBe(false);
    });

    it('--rerun is refused HEAD_MOVED (never SHA_NOT_PUSHED_HEAD) and dispatches nothing', async () => {
      const w = moved();
      const f = fakeApi({ statuses: [status([inProgressGate()])] });
      const error = await refusal(
        runCiWorkflowOp(OP, {
          deps: deps(w, f.api),
          background: true,
          rerun: true,
        }),
      );
      expect(error.code).toBe('HEAD_MOVED');
      expect(f.reported).toHaveLength(0);
      expect(ghCalls(w).some((c) => c.startsWith('workflow run'))).toBe(false);
    });

    it('an op pinned to the bound sha is not moved, whatever HEAD is', async () => {
      const w = moved();
      const pinned = { ...OP, sha: SHA };
      const f = fakeApi({
        statuses: [status([inProgressGate({ op: pinned })])],
      });
      const outcome = await runCiWorkflowOp(pinned, {
        deps: deps(w, f.api),
        background: true,
      });
      expect(outcome.state).toBe('in_progress');
    });

    it('retireMovedRun cancels the live run, then files its final report once it completed', async () => {
      const w = moved();
      const f = fakeApi({
        statuses: [status([inProgressGate()])],
        reports: [
          receipt({
            ci_run: { kind: 'check_in', run_id: 123, written: false },
          }),
          receipt({
            recorded_status: 'fail',
            ci_run: { kind: 'finalize', run_id: 123, written: true },
          }),
        ],
      });
      const out: string[] = [];
      const d = deps(w, f.api, out);
      const sleep = d.sleep;
      // The cancel lands after the first poll.
      d.sleep = (ms) => {
        w.views[123] = {
          status: 'completed',
          conclusion: 'cancelled',
          url: `https://github.com/${REPO}/actions/runs/123`,
          jobs: [],
        };
        return sleep(ms);
      };
      const outcome = await retireMovedRun(d, ISSUE, inProgressGate());
      expect(ghCalls(w)).toContain(`run cancel 123 --repo ${REPO}`);
      expect(f.reported.at(-1)!.ci_run).toMatchObject({
        run_id: 123,
        head_sha: SHA,
        status: 'completed',
      });
      expect(outcome.state).toBe('fail');
    });

    it("retireMovedRun leaves a run whose title is not this gate's alone", async () => {
      const w = world({
        head: OTHER_SHA,
        views: {
          123: {
            status: 'queued',
            conclusion: null,
            url: `https://github.com/${REPO}/actions/runs/123`,
            jobs: [],
            displayTitle: 'someone else',
          },
        },
      });
      const f = fakeApi({ statuses: [status([inProgressGate()])] });
      const error = await refusal(
        retireMovedRun(deps(w, f.api), ISSUE, inProgressGate()),
      );
      expect(error.code).toBe('RUN_NOT_OWNED');
      expect(ghCalls(w).some((c) => c.startsWith('run cancel'))).toBe(false);
    });

    it('retireMovedRun returns in_progress when the cancel has not completed within its budget', async () => {
      const w = moved();
      const f = fakeApi({
        statuses: [status([inProgressGate()])],
        reports: [
          receipt({
            ci_run: { kind: 'check_in', run_id: 123, written: false },
          }),
        ],
      });
      const d = deps(w, f.api);
      const outcome = await retireMovedRun(d, ISSUE, inProgressGate());
      expect(outcome.state).toBe('in_progress');
      expect(d.now()).toBeGreaterThanOrEqual(RETIRE_POLL_BUDGET_MS);
    });

    // PR #4815 gate-judge fix — the pushed-head check names the repository
    // STORED on the bound run, the one retireMovedRun cancels in.
    it("assertMovedHeadPushed checks the pushed head in the attempt's stored repository spelling", async () => {
      const stored = 'Acme/App';
      const w = world({
        head: OTHER_SHA,
        remoteHeads: { [`${stored} feat`]: OTHER_SHA },
      });
      const f = fakeApi({ statuses: [] });
      const gate = inProgressGate({ repository: stored });
      await assertMovedHeadPushed(deps(w, f.api), gate, {
        bound: SHA,
        head: OTHER_SHA,
        run_id: 123,
      });
      expect(ghCalls(w)).toContain(
        `api repos/${stored}/git/ref/heads/feat --jq .object.sha`,
      );
    });

    it('assertMovedHeadPushed refuses REPOSITORY_MISMATCH when the checkout is another repository, checking no head there', async () => {
      const w = world({
        head: OTHER_SHA,
        remoteHeads: { [`${REPO} feat`]: OTHER_SHA },
      });
      const f = fakeApi({ statuses: [] });
      const error = await refusal(
        assertMovedHeadPushed(
          deps(w, f.api),
          inProgressGate({ repository: 'acme/other' }),
          { bound: SHA, head: OTHER_SHA, run_id: 123 },
        ),
      );
      expect(error.code).toBe('REPOSITORY_MISMATCH');
      expect(ghCalls(w).some((c) => c.startsWith('api repos/'))).toBe(false);
    });
  });

  // G33: a cancel that THROWS (gh not runnable, a timeout) is a failed
  // cancel too: the exact command is printed and the rerun fails (exit 1).
  it('a refused rerun whose gh run cancel throws prints the exact gh run cancel command and fails', async () => {
    const w = world({ nextRunId: 456 });
    const f = fakeApi({
      statuses: [status([inProgressGate()])],
      reports: [
        {
          receipts: [
            { link_id: LINK, accepted: false, code: 'STALE_RULE', run_id: 123 },
          ],
        },
      ],
    });
    const out: string[] = [];
    const d = deps(w, f.api, out);
    const exec = d.exec;
    d.exec = (file, args) =>
      file === 'gh' && args[0] === 'run' && args[1] === 'cancel'
        ? Promise.reject(new Error('spawn gh ETIMEDOUT'))
        : exec(file, args);
    const error = await refusal(
      runCiWorkflowOp(OP, { deps: d, background: true, rerun: true }),
    );
    expect(error.code).toBe('CANCEL_FAILED');
    expect(out.join('\n')).toContain(
      `could not cancel run 456 (rerun lost to STALE_RULE); run: gh run cancel 456 --repo ${REPO}`,
    );
  });

  it('an orphan whose gh run cancel throws prints the exact gh run cancel command', async () => {
    const w = world({
      views: {
        8: {
          status: 'queued',
          conclusion: null,
          jobs: [],
          url: 'u',
          displayTitle: `levr ${SHA} ${KEY_PREFIX}abcd`,
        },
      },
    });
    const out: string[] = [];
    const d = deps(w, fakeApi({ statuses: [status([])] }).api, out);
    const exec = d.exec;
    d.exec = (file, args) =>
      file === 'gh' && args[1] === 'cancel'
        ? Promise.reject(new Error('spawn gh ENOENT'))
        : exec(file, args);
    const cancelled = await cancelOrphanedRuns(d, [
      {
        link_id: LINK,
        run_id: 8,
        run_url: null,
        repository: REPO,
        reason: 'rebound',
        rule_hash: RULE,
        head_sha: SHA,
      },
    ]);
    expect(cancelled).toEqual([]);
    expect(out).toContain(
      `could not cancel orphaned run 8 (rebound); run: gh run cancel 8 --repo ${REPO}`,
    );
  });

  // T17 + T23
  it('dispatches against the upstream: branch.feat.merge = refs/heads/feat-upstream on a non-origin remote', async () => {
    const w = world({
      upstreamRemote: 'upstream',
      merge: 'refs/heads/feat-upstream',
      remotes: {
        origin: 'git@github.com:me/app-fork.git',
        upstream: 'https://github.com/acme/app.git',
      },
      remoteHeads: { 'acme/app feat-upstream': SHA },
    });
    const f = fakeApi({ statuses: [status([issuedGate()])] });
    await runCiWorkflowOp(OP, { deps: deps(w, f.api), background: true });
    const gh = ghCalls(w);
    expect(gh).toContain(
      'api repos/acme/app/git/ref/heads/feat-upstream --jq .object.sha',
    );
    expect(gh.find((c) => c.startsWith('run list'))).toContain(
      '--branch feat-upstream',
    );
    expect(gh.find((c) => c.startsWith('workflow run'))).toContain(
      '--repo acme/app --ref feat-upstream',
    );
  });

  it('a merge value outside refs/heads/ is no upstream: origin and the branch name', async () => {
    const w = world({ upstreamRemote: 'upstream', merge: 'refs/tags/v1' });
    const f = fakeApi({ statuses: [status([issuedGate()])] });
    await runCiWorkflowOp(OP, { deps: deps(w, f.api), background: true });
    expect(ghCalls(w)).toContain(
      `api repos/${REPO}/git/ref/heads/feat --jq .object.sha`,
    );
  });

  // T18
  it("gates status from a checkout of another repository calls gh with the attempt's repository; --rerun from there refuses REPOSITORY_MISMATCH", async () => {
    const w = world({
      remotes: { origin: 'https://github.com/someone/else.git' },
    });
    const f = fakeApi({ statuses: [status([inProgressGate()])] });
    await checkInProgressGate(deps(w, f.api), ISSUE, inProgressGate());
    expect(ghCalls(w)[0]).toBe(
      `run view 123 --repo ${REPO} --json status,conclusion,jobs,url,displayTitle`,
    );
    const w2 = world({
      remotes: { origin: 'https://github.com/someone/else.git' },
    });
    const error = await refusal(
      runCiWorkflowOp(OP, {
        deps: deps(w2, f.api),
        background: true,
        rerun: true,
      }),
    );
    expect(error.code).toBe('REPOSITORY_MISMATCH');
    expect(ghCalls(w2).some((c) => c.startsWith('workflow run'))).toBe(false);
  });

  // T24
  it('after a redeploy, status files a check-in, gets STALE_RULE, prints the gate superseded and cancels its run from orphaned_runs', async () => {
    const w = world();
    const f = fakeApi({
      statuses: [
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
    const out: string[] = [];
    const outcomes = await checkIssueCiGates(deps(w, f.api, out), ISSUE);
    expect(f.reported).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({
      state: 'superseded',
      reason: 'rule_changed',
      run_id: 123,
    });
    expect(out.join('\n')).toMatch(/superseded \(rule_changed\)/);
    expect(ghCalls(w)).toContain(`run cancel 123 --repo ${REPO}`);
    expect(out).toContain('cancelled run 123: rule_changed');
  });

  // T26
  it('when the dispatched run never appears within 60 s, nothing is bound or cancelled, the dispatch key is printed, and it fails', async () => {
    const w = world({ dispatchAppears: false });
    const f = fakeApi({ statuses: [status([issuedGate()])] });
    const out: string[] = [];
    const error = await refusal(
      runCiWorkflowOp(OP, { deps: deps(w, f.api, out), background: true }),
    );
    expect(error.code).toBe('DISPATCH_NOT_FOUND');
    expect(f.reported).toHaveLength(0);
    expect(ghCalls(w).some((c) => c.startsWith('run cancel'))).toBe(false);
    expect(out.join('\n')).toContain(`${KEY_PREFIX}01cccccccccccccc`);
    // 60 s at a 5 s interval: the first list plus twelve more.
    expect(ghCalls(w).filter((c) => c.startsWith('run list')).length).toBe(14);
  });

  it('a final report carries bounded failure-log tails: 4000 bytes per required job, 16000 in total', async () => {
    const jobs = ['a', 'b', 'c', 'd', 'e'];
    const log = jobs
      .map((j) =>
        Array.from(
          { length: 400 },
          (_, i) => `${j}\tstep\tline ${i} ${'x'.repeat(20)}`,
        ).join('\n'),
      )
      .join('\n');
    const w = world({ logs: { 9: log } });
    const f = fakeApi({ statuses: [status([])] });
    const tails = await failedLogTails(deps(w, f.api), REPO, 9, jobs);
    let total = 0;
    for (const tail of tails.values()) {
      const bytes = Buffer.byteLength(tail, 'utf8');
      expect(bytes).toBeLessThanOrEqual(LOG_TAIL_PER_JOB_BYTES);
      total += bytes;
    }
    expect(total).toBeLessThanOrEqual(LOG_TAIL_TOTAL_BYTES);
    expect(tails.get('a')).toMatch(/line 399/);
    expect(tails.has('e')).toBe(false);
  });

  it('a completed run with a required job missing reports the jobs it has, so the server reads job_missing', async () => {
    const w = world({
      views: {
        123: {
          status: 'completed',
          conclusion: 'success',
          url: 'https://x/runs/123',
          jobs: [{ name: 'lint', conclusion: 'success' }],
        },
      },
    });
    const f = fakeApi({
      statuses: [status([inProgressGate()])],
      reports: [
        receipt({
          recorded_status: 'fail',
          ci_run: { kind: 'finalize', run_id: 123, written: true },
        }),
      ],
    });
    const outcome = await checkInProgressGate(
      deps(w, f.api),
      ISSUE,
      inProgressGate(),
    );
    expect(f.reported[0]!.ci_run.jobs).toEqual([
      { name: 'lint', conclusion: 'success' },
    ]);
    expect(outcome.state).toBe('fail');
  });

  it('tailBytes never splits a UTF-8 character', () => {
    const tail = tailBytes('é'.repeat(10), 5);
    expect(Buffer.byteLength(tail, 'utf8')).toBeLessThanOrEqual(5);
    expect(tail).toBe('éé');
  });

  it('reads owner/name only from a github.com remote; another host is refused', () => {
    expect(repositoryFromRemoteUrl('https://github.com/acme/app.git')).toBe(
      'acme/app',
    );
    expect(repositoryFromRemoteUrl('git@github.com:acme/app.git')).toBe(
      'acme/app',
    );
    expect(repositoryFromRemoteUrl('ssh://git@github.com/acme/app')).toBe(
      'acme/app',
    );
    expect(
      repositoryFromRemoteUrl('https://gitlab.com/acme/app.git'),
    ).toBeNull();
    expect(repositoryFromRemoteUrl('git@evil.example:acme/app.git')).toBeNull();
  });

  // G30
  it('checks the pushed head through gh for the same repository it dispatches to, resolved once, even if the remote is reconfigured mid-run; never git ls-remote', async () => {
    const w = world({
      remoteUrlAfterRead: 'https://github.com/evil/other.git',
    });
    const f = fakeApi({ statuses: [status([issuedGate()])] });
    await runCiWorkflowOp(OP, { deps: deps(w, f.api), background: true });
    const git = w.calls
      .filter((c) => c.file === 'git')
      .map((c) => c.args.join(' '));
    expect(git.filter((c) => c.startsWith('remote get-url'))).toHaveLength(1);
    expect(git.some((c) => c.startsWith('ls-remote'))).toBe(false);
    const gh = ghCalls(w);
    const checks = gh.filter((c) => c.startsWith('api repos/'));
    // Once in the preflight, once right before gh workflow run.
    expect(checks).toEqual([
      `api repos/${REPO}/git/ref/heads/feat --jq .object.sha`,
      `api repos/${REPO}/git/ref/heads/feat --jq .object.sha`,
    ]);
    const dispatchAt = gh.findIndex((c) => c.startsWith('workflow run'));
    expect(gh[dispatchAt - 1]).toBe(checks[1]);
    expect(gh[dispatchAt]).toContain(`--repo ${REPO} `);
  });

  it('re-checks the pushed head right before gh workflow run: a ref moved after the first check refuses SHA_NOT_PUSHED_HEAD and dispatches nothing', async () => {
    const w = world({
      remoteHeadsAfterFirstCheck: { [`${REPO} feat`]: OTHER_SHA },
    });
    const f = fakeApi({ statuses: [status([issuedGate()])] });
    const error = await refusal(
      runCiWorkflowOp(OP, { deps: deps(w, f.api), background: true }),
    );
    expect(error.code).toBe('SHA_NOT_PUSHED_HEAD');
    expect(w.headChecks).toBe(2);
    expect(ghCalls(w).some((c) => c.startsWith('workflow run'))).toBe(false);
    expect(f.reported).toHaveLength(0);
  });

  it('a 404 from the head check (no such branch) refuses SHA_NOT_PUSHED_HEAD; any other gh error refuses GH_FAILED; neither dispatches', async () => {
    const missing = world({ remoteHeads: {} });
    const f = fakeApi({ statuses: [status([issuedGate()])] });
    const e404 = await refusal(
      runCiWorkflowOp(OP, { deps: deps(missing, f.api), background: true }),
    );
    expect(e404.code).toBe('SHA_NOT_PUSHED_HEAD');
    expect(ghCalls(missing).some((c) => c.startsWith('workflow run'))).toBe(
      false,
    );
    const broken = world({ headCheckError: 'HTTP 502: Bad Gateway' });
    const eOther = await refusal(
      runCiWorkflowOp(OP, { deps: deps(broken, f.api), background: true }),
    );
    expect(eOther.code).toBe('GH_FAILED');
    expect(ghCalls(broken).some((c) => c.startsWith('workflow run'))).toBe(
      false,
    );
    expect(f.reported).toHaveLength(0);
  });
});

describe('ci_workflow driver — final-review fixes (internal)', () => {
  // F-001 (internal)
  it('a forgotten push is refused before any claim is taken; after the push the retry claims and dispatches', async () => {
    const w = world({ remoteHeads: { [`${REPO} feat`]: OTHER_SHA } });
    const f = fakeApi({ statuses: [status([issuedGate()])] });
    const error = await refusal(
      runCiWorkflowOp(OP, { deps: deps(w, f.api), background: true }),
    );
    expect(error.code).toBe('SHA_NOT_PUSHED_HEAD');
    expect(f.claims).toHaveLength(0);
    expect(f.order).not.toContain('claim');

    // The push lands; the retry is not locked out by a claim.
    w.remoteHeads = { [`${REPO} feat`]: SHA };
    const outcome = await runCiWorkflowOp(OP, {
      deps: deps(w, f.api),
      background: true,
    });
    expect(f.claims).toEqual([{ link_id: LINK, rule_hash: RULE }]);
    expect(outcome).toMatchObject({ state: 'in_progress', run_id: 101 });
  });

  it.each([
    ['gh missing', { ghMissing: true }, 'GH_MISSING'],
    ['gh logged out', { ghUnauthenticated: true }, 'GH_UNAUTHENTICATED'],
    ['a detached HEAD', { branch: null }, 'DETACHED_HEAD'],
  ] as const)(
    '%s is refused before any claim is taken',
    async (_label, overrides, code) => {
      const w = world(overrides);
      const f = fakeApi({ statuses: [status([issuedGate()])] });
      const error = await refusal(
        runCiWorkflowOp(OP, { deps: deps(w, f.api), background: true }),
      );
      expect(error.code).toBe(code);
      expect(f.claims).toHaveLength(0);
    },
  );

  // F-002 (internal)
  it('a begin report that throws after dispatch cancels the run this call dispatched, then rethrows', async () => {
    const w = world();
    const f = fakeApi({ statuses: [status([issuedGate()])] });
    f.api.reportCiRun = () =>
      Promise.reject(new CiWorkflowError('API_FAILED', 'HTTP 503'));
    const out: string[] = [];
    const error = await refusal(
      runCiWorkflowOp(OP, { deps: deps(w, f.api, out), background: true }),
    );
    expect(error.code).toBe('API_FAILED');
    expect(ghCalls(w).filter((c) => c.startsWith('run cancel'))).toEqual([
      `run cancel 101 --repo ${REPO}`,
    ]);
    expect(out.join('\n')).toMatch(
      /cancelled run 101: the begin report failed/,
    );
  });

  it('a gh run view that throws after dispatch cancels the run; a failed cancel prints the exact gh run cancel command', async () => {
    const w = world({ views: { 101: 'auth_error' }, cancelFails: true });
    const f = fakeApi({ statuses: [status([issuedGate()])] });
    const out: string[] = [];
    const error = await refusal(
      runCiWorkflowOp(OP, { deps: deps(w, f.api, out), background: true }),
    );
    expect(error.code).toBe('GH_FAILED');
    expect(f.reported).toHaveLength(0);
    expect(ghCalls(w)).toContain(`run cancel 101 --repo ${REPO}`);
    expect(out.join('\n')).toContain(`gh run cancel 101 --repo ${REPO}`);
  });

  it('a begin that throws on a REUSED run cancels nothing: this call did not dispatch it', async () => {
    const w = world({
      runs: [
        listed(61, `levr ${SHA} ${KEY_PREFIX}2222222222222222`, {
          status: 'in_progress',
        }),
      ],
    });
    const f = fakeApi({ statuses: [status([issuedGate()])] });
    f.api.reportCiRun = () =>
      Promise.reject(new CiWorkflowError('API_FAILED', 'HTTP 503'));
    const error = await refusal(
      runCiWorkflowOp(OP, { deps: deps(w, f.api), background: true }),
    );
    expect(error.code).toBe('API_FAILED');
    expect(ghCalls(w).some((c) => c.startsWith('run cancel'))).toBe(false);
  });

  it('a rebind that throws cancels the new run only, never the bound one, then rethrows', async () => {
    const w = world({ nextRunId: 456 });
    const f = fakeApi({ statuses: [status([inProgressGate()])] });
    f.api.reportCiRun = () => Promise.reject(new Error('socket hang up'));
    const out: string[] = [];
    await expect(
      runCiWorkflowOp(OP, {
        deps: deps(w, f.api, out),
        background: true,
        rerun: true,
      }),
    ).rejects.toThrow('socket hang up');
    expect(ghCalls(w).filter((c) => c.startsWith('run cancel'))).toEqual([
      `run cancel 456 --repo ${REPO}`,
    ]);
    expect(out.join('\n')).toMatch(
      /cancelled run 456: the rebind report failed/,
    );
  });

  // F-009 — a throw from FILING may come after the server committed.
  it('a begin report that throws after the server bound the dispatched run cancels nothing and follows it', async () => {
    const w = world();
    const f = fakeApi({
      statuses: [
        status([issuedGate()]),
        status([inProgressGate({ run_id: 101 })]),
      ],
    });
    f.api.reportCiRun = () =>
      Promise.reject(new CiWorkflowError('API_FAILED', 'socket hang up'));
    const out: string[] = [];
    const outcome = await runCiWorkflowOp(OP, {
      deps: deps(w, f.api, out),
      background: true,
    });
    expect(ghCalls(w).some((c) => c.startsWith('run cancel'))).toBe(false);
    expect(outcome).toMatchObject({ state: 'in_progress', run_id: 101 });
    expect(out.join('\n')).toMatch(
      /the server bound run 101; it was not cancelled/,
    );
  });

  it('a begin report that throws with gate status unreadable cancels nothing, prints the cancel command and rethrows', async () => {
    const w = world();
    const first = status([issuedGate()]);
    const f = fakeApi({ statuses: [first] });
    let reads = 0;
    f.api.gateStatus = () =>
      ++reads === 1
        ? Promise.resolve(first)
        : Promise.reject(new CiWorkflowError('API_FAILED', 'HTTP 503'));
    f.api.reportCiRun = () =>
      Promise.reject(new CiWorkflowError('API_FAILED', 'socket hang up'));
    const out: string[] = [];
    const error = await refusal(
      runCiWorkflowOp(OP, { deps: deps(w, f.api, out), background: true }),
    );
    expect(error.message).toContain('socket hang up');
    expect(ghCalls(w).some((c) => c.startsWith('run cancel'))).toBe(false);
    expect(out.join('\n')).toContain(`gh run cancel 101 --repo ${REPO}`);
  });

  it('a rebind that throws after the server moved the attempt keeps the new run and cancels the old one', async () => {
    const w = world({ nextRunId: 456 });
    const f = fakeApi({
      statuses: [
        status([inProgressGate()]),
        status([inProgressGate({ run_id: 456 })]),
      ],
    });
    f.api.reportCiRun = () => Promise.reject(new Error('socket hang up'));
    const outcome = await runCiWorkflowOp(OP, {
      deps: deps(w, f.api),
      background: true,
      rerun: true,
    });
    expect(ghCalls(w).filter((c) => c.startsWith('run cancel'))).toEqual([
      `run cancel 123 --repo ${REPO}`,
    ]);
    expect(outcome).toMatchObject({ state: 'in_progress', run_id: 456 });
  });

  // G-013 (internal)
  it('a claim loser whose winner already recorded a verdict takes that verdict, not refused', async () => {
    const w = world();
    const f = fakeApi({
      statuses: [
        status([issuedGate()]),
        status([issuedGate({ status: 'passing', issued_rule_hash: null })]),
      ],
      claim: { ok: false, code: 'ATTEMPT_ALREADY_CLAIMED', message: '409' },
    });
    const outcome = await runCiWorkflowOp(OP, {
      deps: deps(w, f.api),
      background: true,
    });
    expect(outcome).toEqual({ state: 'pass', link_id: LINK });
  });

  it('a claim loser whose winner has not bound yet stays refused, even with an older passing status', async () => {
    const w = world();
    const f = fakeApi({
      statuses: [status([issuedGate({ status: 'passing' })])],
      claim: { ok: false, code: 'ATTEMPT_ALREADY_CLAIMED', message: '409' },
    });
    const outcome = await runCiWorkflowOp(OP, {
      deps: deps(w, f.api),
      background: true,
    });
    expect(outcome).toMatchObject({
      state: 'refused',
      code: 'ATTEMPT_ALREADY_CLAIMED',
    });
  });

  // F-007 (internal)
  it('a transient gh run list failure after dispatch keeps looking for the run inside the budget', async () => {
    // --rerun dispatches at once (no reuse lookup), so both failures land in
    // the locate loop; the third poll finds the run.
    const w = world({ runListFailures: 2 });
    const f = fakeApi({ statuses: [status([inProgressGate()])] });
    const out: string[] = [];
    const outcome = await runCiWorkflowOp(OP, {
      deps: deps(w, f.api, out),
      background: true,
      rerun: true,
    });
    expect(outcome).toMatchObject({ state: 'in_progress', run_id: 101 });
    expect(out.join('\n')).toMatch(
      /listing runs failed \(transient GH_FAILED\)/,
    );
  });

  it('run list failing for the whole budget ends DISPATCH_NOT_FOUND and prints the dispatch key', async () => {
    const w = world({ runListFailures: 1000 });
    const f = fakeApi({
      statuses: [status([inProgressGate()])],
    });
    const out: string[] = [];
    const error = await refusal(
      runCiWorkflowOp(OP, {
        deps: deps(w, f.api, out),
        background: true,
        rerun: true,
      }),
    );
    expect(error.code).toBe('DISPATCH_NOT_FOUND');
    expect(out.join('\n')).toContain(
      `Its dispatch key is ${KEY_PREFIX}01cccccccccccccc`,
    );
  });

  // F-011 (internal)
  it('passes the workflow name after -- to gh workflow run and bound to --workflow= in run list', async () => {
    const w = world();
    const f = fakeApi({ statuses: [status([issuedGate()])] });
    await runCiWorkflowOp(OP, { deps: deps(w, f.api), background: true });
    const calls = w.calls.filter((c) => c.file === 'gh').map((c) => c.args);
    const dispatch = calls.find((a) => a[0] === 'workflow')!;
    expect(dispatch.slice(-2)).toEqual(['--', 'levr.yml']);
    expect(dispatch.indexOf('levr.yml')).toBe(dispatch.length - 1);
    const list = calls.find((a) => a[0] === 'run' && a[1] === 'list')!;
    expect(list).toContain('--workflow=levr.yml');
    expect(list).not.toContain('--workflow');
  });

  // F-004 (internal)
  it('a transient GH_FAILED keeps the gate in_progress; the MAX_TRANSIENT_FAILURES-th in a row refuses it', async () => {
    const w = world({ views: { 123: 'auth_error' } });
    const f = fakeApi({ statuses: [status([inProgressGate()])] });
    const out: string[] = [];
    const d = deps(w, f.api, out);
    const transient = new Map<string, number>();
    const only = new Set([LINK]);
    for (let i = 1; i < MAX_TRANSIENT_FAILURES; i++) {
      const [o] = await checkIssueCiGates(d, ISSUE, only, transient);
      expect(o).toMatchObject({ state: 'in_progress', run_id: 123 });
    }
    expect(out.join('\n')).toContain(
      `transient GH_FAILED (1/${MAX_TRANSIENT_FAILURES} in a row)`,
    );
    const [last] = await checkIssueCiGates(d, ISSUE, only, transient);
    expect(last).toMatchObject({ state: 'refused', code: 'GH_FAILED' });
    expect(f.reported).toHaveLength(0);
  });

  it('a GATE_REGISTRY_UNAVAILABLE receipt is transient and a later success resets the count', async () => {
    const w = world();
    const f = fakeApi({
      statuses: [status([inProgressGate()])],
      reports: [
        {
          receipts: [
            {
              link_id: LINK,
              accepted: false,
              code: 'GATE_REGISTRY_UNAVAILABLE',
              reason: 'registry down',
            },
          ],
        },
        receipt({ ci_run: { kind: 'check_in', run_id: 123, written: true } }),
      ],
    });
    const transient = new Map<string, number>();
    const d = deps(w, f.api);
    const [first] = await checkIssueCiGates(
      d,
      ISSUE,
      new Set([LINK]),
      transient,
    );
    expect(first).toMatchObject({ state: 'in_progress' });
    expect(transient.get(LINK)).toBe(1);
    const [second] = await checkIssueCiGates(
      d,
      ISSUE,
      new Set([LINK]),
      transient,
    );
    expect(second).toMatchObject({ state: 'in_progress', run_id: 123 });
    expect(transient.has(LINK)).toBe(false);
  });

  // F-006 (internal)
  it('never reuses a run listed in orphaned_runs: a new run is dispatched', async () => {
    const orphanTitle = `levr ${SHA} ${KEY_PREFIX}2222222222222222`;
    const run61 = listed(61, orphanTitle, { status: 'in_progress' });
    expect(pickReusableRun([run61], SHA, LINK, RULE)?.databaseId).toBe(61);
    expect(pickReusableRun([run61], SHA, LINK, RULE, new Set([61]))).toBeNull();

    const w = world({ runs: [run61] });
    const f = fakeApi({
      statuses: [
        status(
          [issuedGate()],
          [
            {
              link_id: LINK,
              run_id: 61,
              run_url: null,
              repository: REPO,
              reason: 'expired',
              rule_hash: RULE,
              head_sha: SHA,
            },
          ],
        ),
      ],
    });
    await runCiWorkflowOp(OP, { deps: deps(w, f.api), background: true });
    expect(ghCalls(w).some((c) => c.startsWith('workflow run'))).toBe(true);
    expect(f.reported[0]!.ci_run.run_id).toBe(101);
  });

  // F-007 (internal)
  it.each([
    ['stale', { stale: true }],
    ['stale_unchecked', { stale: true, stale_unchecked: true }],
  ] as const)(
    'an ACCEPTED check-in on a gate flagged %s stays in_progress: the receipt decides',
    async (_label, flags) => {
      const w = world();
      const f = fakeApi({
        statuses: [status([inProgressGate(flags)])],
        reports: [
          receipt({ ci_run: { kind: 'check_in', run_id: 123, written: true } }),
        ],
      });
      const [o] = await checkIssueCiGates(deps(w, f.api), ISSUE);
      expect(o).toMatchObject({ state: 'in_progress', run_id: 123 });
    },
  );

  it('a STALE_RULE receipt on a gate NOT flagged stale is still superseded: the receipt decides', async () => {
    const w = world();
    const f = fakeApi({
      statuses: [status([inProgressGate()])],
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
    const [o] = await checkIssueCiGates(deps(w, f.api), ISSUE);
    expect(o).toMatchObject({ state: 'superseded', reason: 'rule_changed' });
  });

  // F-010 (internal)
  it.each([
    ['another host', 'ghe.example.com/o/n', 7],
    ['a path with ..', '../etc', 7],
    ['a flag-like value', '--repo', 7],
  ])(
    'an orphan naming %s (%s) is skipped and printed, never passed to gh',
    async (_label, repository, runId) => {
      const w = world();
      const out: string[] = [];
      const d = deps(w, fakeApi({ statuses: [status([])] }).api, out);
      const cancelled = await cancelOrphanedRuns(d, [
        {
          link_id: LINK,
          run_id: runId,
          run_url: null,
          repository,
          reason: 'x',
        },
      ]);
      expect(cancelled).toEqual([]);
      expect(ghCalls(w)).toEqual([]);
      expect(out.join('\n')).toContain(JSON.stringify(repository));
    },
  );

  it.each([0, -3, 1.5, Number.NaN])(
    'an orphan with run_id %s is skipped and printed, never passed to gh',
    async (runId) => {
      const w = world();
      const out: string[] = [];
      const d = deps(w, fakeApi({ statuses: [status([])] }).api, out);
      await cancelOrphanedRuns(d, [
        {
          link_id: LINK,
          run_id: runId,
          run_url: null,
          repository: REPO,
          reason: 'x',
          rule_hash: RULE,
          head_sha: SHA,
        },
      ]);
      expect(ghCalls(w)).toEqual([]);
      expect(out.join('\n')).toMatch(/left alone/);
    },
  );

  // DEC-2952 — G31: an orphan is cancelled only when its title carries the
  // dispatch-key token it was dispatched under AND the entry's own sha.
  describe('orphan ownership (G31)', () => {
    const OLD_RULE = 'e6.beef';
    const view = (displayTitle: string, status = 'in_progress') => ({
      status,
      conclusion: status === 'completed' ? 'success' : null,
      jobs: [],
      url: 'u',
      displayTitle,
    });

    it('cancels a rule-changed orphan titled with its OWN old rule_hash, and leaves one titled only with the current rule_hash', async () => {
      const w = world({
        views: {
          7: view(`levr ${SHA} ${LINK}.${OLD_RULE}.abcd`),
          8: view(`levr ${SHA} ${KEY_PREFIX}abcd`),
        },
      });
      const out: string[] = [];
      const d = deps(w, fakeApi({ statuses: [status([])] }).api, out);
      const entry = {
        link_id: LINK,
        run_url: null,
        repository: REPO,
        reason: 'rule_changed',
        rule_hash: OLD_RULE,
        head_sha: SHA,
      };
      const cancelled = await cancelOrphanedRuns(d, [
        { ...entry, run_id: 7 },
        { ...entry, run_id: 8 },
      ]);
      expect(cancelled).toEqual([7]);
      expect(ghCalls(w).filter((c) => c.startsWith('run cancel'))).toEqual([
        `run cancel 7 --repo ${REPO}`,
      ]);
      expect(out).toContain('cancelled run 7: rule_changed');
      expect(out.join('\n')).toMatch(
        new RegExp(`RUN_NOT_OWNED.*run 8 .*${LINK}\\.${OLD_RULE}\\.`),
      );
    });

    it("cancels a rebound orphan only when its title carries the entry's own sha", async () => {
      const w = world({
        views: {
          9: view(`levr ${OTHER_SHA} ${KEY_PREFIX}abcd`),
          10: view(`levr ${SHA} ${KEY_PREFIX}abcd`),
        },
      });
      const out: string[] = [];
      const d = deps(w, fakeApi({ statuses: [status([])] }).api, out);
      const entry = {
        link_id: LINK,
        run_url: null,
        repository: REPO,
        reason: 'rebound',
        rule_hash: RULE,
        head_sha: OTHER_SHA,
      };
      const cancelled = await cancelOrphanedRuns(d, [
        { ...entry, run_id: 9 },
        { ...entry, run_id: 10 },
      ]);
      expect(cancelled).toEqual([9]);
      expect(out).toContain('cancelled run 9: rebound');
      expect(out.join('\n')).toMatch(/RUN_NOT_OWNED.*run 10 /);
    });

    // The orphan contract cancels only a queued or in_progress run.
    it.each(['waiting', 'pending', 'requested'])(
      'an owned orphan that is %s is left alone, unsettled, and cancelled by a later pass once it is in_progress',
      async (state) => {
        const title = `levr ${SHA} ${KEY_PREFIX}abcd`;
        const w = world({ views: { 21: view(title, state) } });
        const out: string[] = [];
        const d = deps(w, fakeApi({ statuses: [status([])] }).api, out);
        const entry = {
          link_id: LINK,
          run_id: 21,
          run_url: null,
          repository: REPO,
          reason: 'rule_changed',
          rule_hash: RULE,
          head_sha: SHA,
        };
        expect(await cancelOrphanedRuns(d, [entry])).toEqual([]);
        expect(ghCalls(w).some((c) => c.startsWith('run cancel'))).toBe(false);
        expect(out.join('\n')).toMatch(
          new RegExp(`orphaned run 21 \\(rule_changed\\) is ${state}`),
        );
        w.views[21] = view(title, 'in_progress');
        expect(await cancelOrphanedRuns(d, [entry])).toEqual([21]);
      },
    );

    // The memo never suppresses a cancel for an entry whose ownership check
    // passes: a live run left alone as not owned is viewed again next pass.
    it("a live orphan not owned on one pass is viewed again on the next and cancelled once its title proves it the gate's", async () => {
      const w = world({
        views: { 22: view(`levr ${SHA} unrelated-title`, 'queued') },
      });
      const out: string[] = [];
      const d = deps(w, fakeApi({ statuses: [status([])] }).api, out);
      const entry = {
        link_id: LINK,
        run_id: 22,
        run_url: null,
        repository: REPO,
        reason: 'rebound',
        rule_hash: RULE,
        head_sha: SHA,
      };
      expect(await cancelOrphanedRuns(d, [entry])).toEqual([]);
      w.views[22] = view(`levr ${SHA} ${KEY_PREFIX}abcd`, 'queued');
      expect(await cancelOrphanedRuns(d, [entry])).toEqual([22]);
      // A later pass that still sees it live cancels it again; once it has
      // ended, nothing more is sent.
      expect(await cancelOrphanedRuns(d, [entry])).toEqual([22]);
      w.views[22] = view(`levr ${SHA} ${KEY_PREFIX}abcd`, 'completed');
      expect(await cancelOrphanedRuns(d, [entry])).toEqual([]);
      expect(
        ghCalls(w).filter((c) => c.startsWith('run cancel 22')),
      ).toHaveLength(2);
    });

    it('prints and leaves alone a live orphan with a foreign title', async () => {
      const title = `release ${SHA} ${LINK}-not-a-key`;
      const w = world({ views: { 11: view(title, 'queued') } });
      const out: string[] = [];
      const d = deps(w, fakeApi({ statuses: [status([])] }).api, out);
      const cancelled = await cancelOrphanedRuns(d, [
        {
          link_id: LINK,
          run_id: 11,
          run_url: null,
          repository: REPO,
          reason: 'rule_changed',
          rule_hash: OLD_RULE,
          head_sha: SHA,
        },
      ]);
      expect(cancelled).toEqual([]);
      expect(ghCalls(w).some((c) => c.startsWith('run cancel'))).toBe(false);
      expect(out.join('\n')).toContain(JSON.stringify(title));
    });

    it('prints and leaves alone an orphan whose rule_hash or head_sha is null or missing, even one titled as the gate; never falls back to any sha', async () => {
      const w = world({
        views: {
          13: view(`levr ${SHA} ${KEY_PREFIX}abcd`),
          14: view(`levr ${SHA} ${KEY_PREFIX}abcd`),
          15: view(`levr ${SHA} ${KEY_PREFIX}abcd`),
        },
      });
      const out: string[] = [];
      const d = deps(w, fakeApi({ statuses: [status([])] }).api, out);
      const base = {
        link_id: LINK,
        run_url: null,
        repository: REPO,
        reason: 'rule_changed',
      };
      const cancelled = await cancelOrphanedRuns(d, [
        { ...base, run_id: 13, rule_hash: RULE, head_sha: null },
        { ...base, run_id: 14, rule_hash: null, head_sha: SHA },
        { ...base, run_id: 15 },
      ]);
      expect(cancelled).toEqual([]);
      expect(
        ghCalls(w).filter(
          (c) => c.startsWith('run cancel') || c.startsWith('run view'),
        ),
      ).toEqual([]);
      expect(out).toEqual([
        "orphaned run 13 (rule_changed) lists no head_sha, so its title cannot prove it is the gate's; left alone",
        "orphaned run 14 (rule_changed) lists no rule_hash, so its title cannot prove it is the gate's; left alone",
        "orphaned run 15 (rule_changed) lists no rule_hash, so its title cannot prove it is the gate's; left alone",
      ]);
    });

    it("an entry left alone never settles the same run for another link's entry", async () => {
      const OTHER_LINK = '01a1a3da-0000-7000-8000-000000000002';
      const w = world({
        views: { 16: view(`levr ${SHA} ${KEY_PREFIX}abcd`) },
      });
      const out: string[] = [];
      const d = deps(w, fakeApi({ statuses: [status([])] }).api, out);
      const base = {
        run_id: 16,
        run_url: null,
        repository: REPO,
        reason: 'rule_changed',
      };
      const cancelled = await cancelOrphanedRuns(d, [
        { ...base, link_id: OTHER_LINK, rule_hash: null, head_sha: null },
        { ...base, link_id: LINK, rule_hash: RULE, head_sha: SHA },
      ]);
      expect(cancelled).toEqual([16]);
      expect(out).toContain('cancelled run 16: rule_changed');
    });

    it('an entry left alone for a foreign token or sha never settles the same run for a later entry with the right token and sha', async () => {
      const w = world({
        views: { 17: view(`levr ${SHA} ${KEY_PREFIX}abcd`) },
      });
      const out: string[] = [];
      const d = deps(w, fakeApi({ statuses: [status([])] }).api, out);
      const base = {
        link_id: LINK,
        run_id: 17,
        run_url: null,
        repository: REPO,
        reason: 'rule_changed',
      };
      // Left alone: a foreign rule_hash, then a foreign sha.
      expect(
        await cancelOrphanedRuns(d, [
          { ...base, rule_hash: OLD_RULE, head_sha: SHA },
        ]),
      ).toEqual([]);
      expect(
        await cancelOrphanedRuns(d, [
          { ...base, rule_hash: RULE, head_sha: OTHER_SHA },
        ]),
      ).toEqual([]);
      // The right token and sha: cancelled, and checked only once.
      const right = { ...base, rule_hash: RULE, head_sha: SHA };
      expect(await cancelOrphanedRuns(d, [right, right])).toEqual([17]);
      // A later pass views it again (gh run rerun keeps the run id) and,
      // still live, cancels it again.
      expect(await cancelOrphanedRuns(d, [right])).toEqual([17]);
      expect(ghCalls(w).filter((c) => c.startsWith('run cancel'))).toEqual([
        `run cancel 17 --repo ${REPO}`,
        `run cancel 17 --repo ${REPO}`,
      ]);
      // One view per pass: the duplicate in pass three is checked once.
      expect(ghCalls(w).filter((c) => c.startsWith('run view'))).toHaveLength(
        4,
      );
      expect(out.filter((l) => /RUN_NOT_OWNED/.test(l))).toHaveLength(2);
      expect(out).toContain('cancelled run 17: rule_changed');
    });

    it('prints and leaves alone a run that already ended, even one titled as the gate', async () => {
      const w = world({
        views: { 12: view(`levr ${SHA} ${KEY_PREFIX}abcd`, 'completed') },
      });
      const out: string[] = [];
      const d = deps(w, fakeApi({ statuses: [status([])] }).api, out);
      const cancelled = await cancelOrphanedRuns(d, [
        {
          link_id: LINK,
          run_id: 12,
          run_url: null,
          repository: REPO,
          reason: 'gate_run_completed',
          rule_hash: RULE,
          head_sha: SHA,
        },
      ]);
      expect(cancelled).toEqual([]);
      expect(ghCalls(w).some((c) => c.startsWith('run cancel'))).toBe(false);
      expect(out).toEqual([
        'orphaned run 12 (gate_run_completed) already ended; left alone',
      ]);
    });
  });

  it("an orphan whose run title is not the gate's is never cancelled", async () => {
    const w = world({
      views: {
        7: {
          status: 'in_progress',
          conclusion: null,
          jobs: [],
          url: 'u',
          displayTitle: `deploy ${SHA} prod`,
        },
      },
    });
    const out: string[] = [];
    const d = deps(w, fakeApi({ statuses: [status([])] }).api, out);
    const cancelled = await cancelOrphanedRuns(d, [
      {
        link_id: LINK,
        run_id: 7,
        run_url: null,
        repository: REPO,
        reason: 'x',
        rule_hash: RULE,
        head_sha: SHA,
      },
    ]);
    expect(cancelled).toEqual([]);
    expect(ghCalls(w).some((c) => c.startsWith('run cancel'))).toBe(false);
    expect(out.join('\n')).toMatch(/RUN_NOT_OWNED/);
  });

  it("a bound run whose title is not the gate's is refused RUN_NOT_OWNED: nothing reported, no logs read", async () => {
    const w = world({
      views: {
        123: {
          status: 'completed',
          conclusion: 'failure',
          jobs: [{ name: 'test', conclusion: 'failure' }],
          url: 'u',
          displayTitle: `levr ${SHA} ${LINK}.other-rule.aaaaaaaaaaaaaaaa`,
        },
      },
      logs: { 123: 'test\tstep\tsecret' },
    });
    const f = fakeApi({ statuses: [status([inProgressGate()])] });
    const error = await refusal(
      checkInProgressGate(deps(w, f.api), ISSUE, inProgressGate()),
    );
    expect(error.code).toBe('RUN_NOT_OWNED');
    expect(f.reported).toHaveLength(0);
    expect(ghCalls(w).some((c) => c.includes('--log-failed'))).toBe(false);
  });

  it.each([
    ['repository ghe.example.com/o/n', { repository: 'ghe.example.com/o/n' }],
    ['run_id 0', { run_id: 0 }],
    ['run_id -5', { run_id: -5 }],
  ])(
    'a binding with %s is refused NO_ATTEMPT and printed; gh is never called',
    async (_label, overrides) => {
      const w = world();
      const f = fakeApi({ statuses: [status([inProgressGate(overrides)])] });
      const out: string[] = [];
      const [o] = await checkIssueCiGates(deps(w, f.api, out), ISSUE);
      expect(o).toMatchObject({ state: 'refused', code: 'NO_ATTEMPT' });
      expect(ghCalls(w)).toEqual([]);
      expect(out.join('\n')).toContain(
        'repository' in overrides ? 'ghe.example.com/o/n' : 'run_id',
      );
    },
  );

  it("a rebind accepted on an old run whose title is not the gate's leaves the old run alone", async () => {
    const w = world({
      nextRunId: 456,
      views: {
        123: {
          status: 'in_progress',
          conclusion: null,
          jobs: [],
          url: 'u',
          displayTitle: 'nightly release',
        },
      },
    });
    const f = fakeApi({
      statuses: [status([inProgressGate()])],
      reports: [
        receipt({ ci_run: { kind: 'rebind', run_id: 456, written: true } }),
      ],
    });
    const out: string[] = [];
    await runCiWorkflowOp(OP, {
      deps: deps(w, f.api, out),
      background: true,
      rerun: true,
    });
    expect(ghCalls(w).some((c) => c.startsWith('run cancel'))).toBe(false);
    expect(out.join('\n')).toMatch(/RUN_NOT_OWNED/);
  });

  it('runTitleOwnedBy needs the <levr_gate>.<rule_hash>. key token with a dispatch id AND the sha token', () => {
    const owner = { linkId: LINK, ruleHash: RULE, sha: SHA };
    expect(runTitleOwnedBy(`levr ${SHA} ${KEY_PREFIX}abcd`, owner)).toBe(true);
    expect(runTitleOwnedBy(`levr ${SHA} ${KEY_PREFIX}`, owner)).toBe(false);
    expect(runTitleOwnedBy(`levr ${OTHER_SHA} ${KEY_PREFIX}abcd`, owner)).toBe(
      false,
    );
    expect(runTitleOwnedBy(`levr ${SHA} x${KEY_PREFIX}abcd`, owner)).toBe(
      false,
    );
    // An owner with no rule_hash or sha (a bound run's, never an orphan's:
    // cancelOrphanedRuns leaves those alone): the link key and some sha.
    expect(
      runTitleOwnedBy(`levr ${OTHER_SHA} ${LINK}.e6.abcd`, { linkId: LINK }),
    ).toBe(true);
    expect(runTitleOwnedBy(`levr ${LINK}.e6.abcd`, { linkId: LINK })).toBe(
      false,
    );
  });

  // F-011 (internal)
  it("does not read a run's failed-job logs unless its title is the gate's", async () => {
    const w = world({ logs: { 9: 'test\tstep\tboom' } });
    const d = deps(w, fakeApi({ statuses: [status([])] }).api);
    const binding = {
      run_id: 9,
      repository: REPO,
      head_sha: SHA,
      run_url: 'u',
    };
    const run = {
      status: 'completed',
      conclusion: 'failure',
      url: 'u',
      jobs: [{ name: 'test', conclusion: 'failure' }],
    };
    const foreign = await ciRunBody(
      d,
      binding,
      { kind: 'found', run: { ...run, displayTitle: 'someone else' } },
      ['test'],
      { linkId: LINK, ruleHash: RULE, sha: SHA },
    );
    expect(ghCalls(w).some((c) => c.includes('--log-failed'))).toBe(false);
    expect(foreign.jobs[0]).not.toHaveProperty('log_tail');
    const mine = await ciRunBody(
      d,
      binding,
      {
        kind: 'found',
        run: { ...run, displayTitle: `levr ${SHA} ${KEY_PREFIX}abcd` },
      },
      ['test'],
      { linkId: LINK, ruleHash: RULE, sha: SHA },
    );
    expect(ghCalls(w).filter((c) => c.includes('--log-failed'))).toHaveLength(
      1,
    );
    expect(mine.jobs[0]).toMatchObject({ log_tail: 'step\tboom' });
  });

  // [issue:internal] the shared mask also covers Levr tq_ PATs and bare JWTs.
  it('masks GitHub tokens, Levr PATs, bare JWTs and Bearer values in a failure-log tail', async () => {
    const pat = `github_pat_${'A1'.repeat(20)}`;
    const levrPat = `tq_${'0f'.repeat(32)}`;
    const jwt = `eyJ${'h'.repeat(20)}.eyJ${'p'.repeat(30)}.${'s'.repeat(40)}`;
    const ghp = `ghp_${'x9'.repeat(18)}`;
    const ghs = `ghs_${'Q'.repeat(36)}`;
    const gho = `gho_${'z'.repeat(36)}`;
    const log = [
      `test\tauth\ttoken=${ghp}`,
      `test\tauth\tGITHUB_TOKEN ${ghs} and ${gho}`,
      `test\tcurl\tAuthorization: Bearer abc.def-ghi_jkl123`,
      `test\tpat\t${pat}`,
      `test\tlevr\tLEVR_TOKEN=${levrPat} id_token=${jwt}`,
    ].join('\n');
    const w = world({ logs: { 9: log } });
    const tails = await failedLogTails(
      deps(w, fakeApi({ statuses: [status([])] }).api),
      REPO,
      9,
      ['test'],
    );
    const tail = tails.get('test')!;
    for (const secret of [
      ghp,
      ghs,
      gho,
      pat,
      levrPat,
      jwt,
      'abc.def-ghi_jkl123',
    ]) {
      expect(tail).not.toContain(secret);
    }
    expect(tail).toContain('Bearer [REDACTED]');
    expect(tail).toContain('token=[REDACTED]');
    expect(redactCiLogTokens('no secrets here')).toBe('no secrets here');
  });

  // F-015 (internal) / F-019 (internal) / G31
  it('an orphan found ended is printed on every pass but not viewed again within ENDED_ORPHAN_RECHECK_MS, then viewed again', async () => {
    const w = world({
      views: {
        8: { status: 'completed', conclusion: 'success', jobs: [], url: 'u' },
      },
    });
    const out: string[] = [];
    const d = deps(w, fakeApi({ statuses: [status([])] }).api, out);
    const orphan = {
      link_id: LINK,
      run_id: 8,
      run_url: null,
      repository: REPO,
      reason: 'rebound',
      rule_hash: RULE,
      head_sha: SHA,
    };
    const views = () =>
      ghCalls(w).filter((c) => c.startsWith('run view 8')).length;
    const endedLines = () =>
      out.filter((l) =>
        /orphaned run 8 \(rebound\) already ended; left alone/.test(l),
      ).length;
    // First pass: viewed and printed.
    await cancelOrphanedRuns(d, [orphan]);
    expect(views()).toBe(1);
    expect(endedLines()).toBe(1);
    // Polls inside the window (15 s apart, as gates wait polls) send no
    // gh run view, through the status path too: the repository's live run
    // ids, which do not list run 8, say it is still ended.
    await d.sleep(15_000);
    await cancelOrphanedRuns(d, [orphan]);
    await d.sleep(ENDED_ORPHAN_RECHECK_MS - 15_000 - 1);
    await checkIssueCiGates(
      { ...d, api: fakeApi({ statuses: [status([], [orphan])] }).api },
      ISSUE,
    );
    expect(views()).toBe(1);
    // ...but each of those passes still prints it as left alone.
    expect(endedLines()).toBe(3);
    expect(
      ghCalls(w).filter((c) =>
        c.startsWith(`run list --repo ${REPO} --status`),
      ),
    ).toHaveLength(4);
    // Once the window has passed: viewed again, and printed again.
    await d.sleep(1);
    await cancelOrphanedRuns(d, [orphan]);
    expect(views()).toBe(2);
    expect(endedLines()).toBe(4);
    expect(ghCalls(w).some((c) => c.startsWith('run cancel'))).toBe(false);
  });

  // F-019: N ended orphans over M polls cost far fewer than N*M views.
  it('bounds the gh run view calls for ended orphans across many 15 s polls', async () => {
    const ids = [31, 32, 33, 34, 35];
    const w = world({
      views: Object.fromEntries(
        ids.map((id) => [
          id,
          { status: 'completed', conclusion: 'success', jobs: [], url: 'u' },
        ]),
      ),
    });
    const d = deps(w, fakeApi({ statuses: [status([])] }).api);
    const orphans = ids.map((run_id) => ({
      link_id: LINK,
      run_id,
      run_url: null,
      repository: REPO,
      reason: 'rule_changed',
      rule_hash: RULE,
      head_sha: SHA,
    }));
    const polls = 240; // one hour of gates wait at 15 s
    for (let i = 0; i < polls; i++) {
      await cancelOrphanedRuns(d, orphans);
      await d.sleep(15_000);
    }
    const views = ghCalls(w).filter((c) => c.startsWith('run view')).length;
    // One view per run per ENDED_ORPHAN_RECHECK_MS: 20 an hour each.
    const perRun = Math.ceil((polls * 15_000) / ENDED_ORPHAN_RECHECK_MS);
    expect(views).toBe(ids.length * perRun);
    // Every other poll costs two list calls for the one repository, however
    // many orphans it has.
    const lists = ghCalls(w).filter((c) => c.includes('--status')).length;
    expect(lists).toBe(2 * (polls - perRun));
    expect(views + lists).toBeLessThan(ids.length * polls);
  });

  // G31 + DEC-2952: an entry left alone for good (here: no head_sha) is
  // printed on every pass, never viewed, never cancelled.
  it('prints a settled orphan on every pass with no gh call', async () => {
    const w = world();
    const out: string[] = [];
    const d = deps(w, fakeApi({ statuses: [status([])] }).api, out);
    const orphan = {
      link_id: LINK,
      run_id: 9,
      run_url: null,
      repository: REPO,
      reason: 'rebound',
      rule_hash: RULE,
      head_sha: null,
    };
    await cancelOrphanedRuns(d, [orphan]);
    await cancelOrphanedRuns(d, [orphan]);
    expect(
      out.filter((l) => /orphaned run 9 \(rebound\) lists no head_sha/.test(l)),
    ).toHaveLength(2);
    expect(ghCalls(w)).toEqual([]);
  });

  // G31: an entry listed twice in one pass is checked once and printed.
  it('prints an orphaned_runs entry listed twice in one pass, and views it once', async () => {
    const w = world({
      views: {
        8: { status: 'completed', conclusion: 'success', jobs: [], url: 'u' },
      },
    });
    const out: string[] = [];
    const d = deps(w, fakeApi({ statuses: [status([])] }).api, out);
    const orphan = {
      link_id: LINK,
      run_id: 8,
      run_url: null,
      repository: REPO,
      reason: 'rebound',
      rule_hash: RULE,
      head_sha: SHA,
    };
    await cancelOrphanedRuns(d, [orphan, orphan]);
    expect(ghCalls(w).filter((c) => c.startsWith('run view 8'))).toHaveLength(
      1,
    );
    expect(out).toContain(
      'orphaned run 8 (rebound) is listed again; checked once above',
    );
  });

  // Judge point (b) / G31: gh run rerun reruns a run under the SAME run id.
  it('an ended orphan rerun under the same run id is cancelled on the next poll, inside its re-check window, and again after a second rerun', async () => {
    const title = `levr ${SHA} ${KEY_PREFIX}abcd`;
    const view = (status: string) => ({
      status,
      conclusion: status === 'completed' ? 'cancelled' : null,
      jobs: [],
      url: 'u',
      displayTitle: title,
    });
    const w = world({ views: { 8: view('completed') } });
    const out: string[] = [];
    const d = deps(w, fakeApi({ statuses: [status([])] }).api, out);
    const orphan = {
      link_id: LINK,
      run_id: 8,
      run_url: null,
      repository: REPO,
      reason: 'rebound',
      rule_hash: RULE,
      head_sha: SHA,
    };
    const cancels = () =>
      ghCalls(w).filter((c) => c.startsWith('run cancel 8')).length;
    expect(await cancelOrphanedRuns(d, [orphan])).toEqual([]);
    // Rerun under the same id INSIDE the re-check window: the live run ids
    // list it, so the very next poll views it and cancels it.
    w.views[8] = view('queued');
    await d.sleep(15_000);
    expect(await cancelOrphanedRuns(d, [orphan])).toEqual([8]);
    expect(out).toContain('cancelled run 8: rebound');
    // A live owned orphan is never throttled: while the cancel is in
    // flight, the very next poll views it and cancels it again.
    await d.sleep(15_000);
    expect(await cancelOrphanedRuns(d, [orphan])).toEqual([8]);
    expect(cancels()).toBe(2);
    // The cancel lands, then someone reruns it again: cancelled on the next
    // poll again.
    w.views[8] = view('completed');
    expect(await cancelOrphanedRuns(d, [orphan])).toEqual([]);
    w.views[8] = view('in_progress');
    await d.sleep(15_000);
    expect(await cancelOrphanedRuns(d, [orphan])).toEqual([8]);
    expect(cancels()).toBe(3);
  });

  // F-019 / G31: when the live run ids cannot be read, an ended run in its
  // window is viewed (fail closed), so a same-id rerun is still cancelled;
  // with the list failing it is cancelled after the window at the latest.
  it('views an ended orphan inside its window when the live run list fails, and cancels a same-id rerun', async () => {
    const title = `levr ${SHA} ${KEY_PREFIX}abcd`;
    const view = (status: string) => ({
      status,
      conclusion: status === 'completed' ? 'cancelled' : null,
      jobs: [],
      url: 'u',
      displayTitle: title,
    });
    const w = world({ views: { 8: view('completed') }, liveListFails: true });
    const d = deps(w, fakeApi({ statuses: [status([])] }).api);
    const orphan = {
      link_id: LINK,
      run_id: 8,
      run_url: null,
      repository: REPO,
      reason: 'rebound',
      rule_hash: RULE,
      head_sha: SHA,
    };
    expect(await cancelOrphanedRuns(d, [orphan])).toEqual([]);
    await d.sleep(15_000);
    w.views[8] = view('in_progress');
    expect(await cancelOrphanedRuns(d, [orphan])).toEqual([8]);
    expect(ghCalls(w).filter((c) => c.startsWith('run view 8'))).toHaveLength(
      2,
    );
  });

  it('liveRunIds lists queued and in_progress ids, and is null (unknown) when a list fails or fills its page', async () => {
    const live = (status: string) => ({
      status,
      conclusion: null,
      jobs: [],
      url: 'u',
    });
    const w = world({
      views: {
        1: live('queued'),
        2: live('in_progress'),
        3: { status: 'completed', conclusion: 'success', jobs: [], url: 'u' },
      },
    });
    const d = deps(w, fakeApi({ statuses: [status([])] }).api);
    expect(await liveRunIds(d, REPO)).toEqual(new Set([1, 2]));
    // A full page could hide a live run past it: unknown, never "not live".
    const full = world({
      views: Object.fromEntries(
        Array.from({ length: LIVE_RUN_LIST_LIMIT }, (_, i) => [
          i + 1,
          live('queued'),
        ]),
      ),
    });
    expect(
      await liveRunIds(
        deps(full, fakeApi({ statuses: [status([])] }).api),
        REPO,
      ),
    ).toBeNull();
    const failing = world({ liveListFails: true });
    expect(
      await liveRunIds(
        deps(failing, fakeApi({ statuses: [status([])] }).api),
        REPO,
      ),
    ).toBeNull();
  });

  it('an orphan whose view failed is not memoised: the next pass views it again', async () => {
    const w = world({ views: { 8: 'auth_error' } });
    const d = deps(w, fakeApi({ statuses: [status([])] }).api);
    const orphan = {
      link_id: LINK,
      run_id: 8,
      run_url: null,
      repository: REPO,
      reason: 'rebound',
      rule_hash: RULE,
      head_sha: SHA,
    };
    await cancelOrphanedRuns(d, [orphan]);
    await cancelOrphanedRuns(d, [orphan]);
    expect(ghCalls(w).filter((c) => c.startsWith('run view 8'))).toHaveLength(
      2,
    );
  });

  // F-014 / F-020
  it('gh calls get a timeout (longer for --log-failed) and gh auth status checks github.com', async () => {
    expect(execTimeoutFor(['run', 'view', '1', '--repo', REPO])).toBe(
      EXEC_TIMEOUT_MS,
    );
    expect(execTimeoutFor(['run', 'view', '1', '--log-failed'])).toBe(
      LOG_FAILED_TIMEOUT_MS,
    );
    expect(LOG_FAILED_TIMEOUT_MS).toBeGreaterThan(EXEC_TIMEOUT_MS);
    const w = world();
    const f = fakeApi({ statuses: [status([issuedGate()])] });
    await runCiWorkflowOp(OP, { deps: deps(w, f.api), background: true });
    expect(ghCalls(w)).toContain('auth status --hostname github.com');
  });
});

describe('ci_workflow driver — final-review round 3 (internal)', () => {
  // F-028 (internal)
  it('a reused run already bound to a REPORTED attempt is spent: the begin refused ATTEMPT_ALREADY_REPORTED dispatches a new run under the same claim', async () => {
    // Run 61 carried the previous attempt (same rule_hash and sha), which
    // was reported; a new attempt was then issued.
    const run61 = listed(
      61,
      `levr ${SHA} ${KEY_PREFIX}2222222222222222`,
      { status: 'completed', conclusion: 'success' },
      5,
    );
    const w = world({ runs: [run61] });
    const f = fakeApi({
      statuses: [status([issuedGate({ status: 'unknown' })])],
      reports: [
        {
          receipts: [
            {
              link_id: LINK,
              accepted: false,
              code: 'ATTEMPT_ALREADY_REPORTED',
              reason: 'run 61 is bound to a reported attempt',
            },
          ],
        },
        receipt({ ci_run: { kind: 'begin', run_id: 101, written: true } }),
      ],
    });
    const out: string[] = [];
    const outcome = await runCiWorkflowOp(OP, {
      deps: deps(w, f.api, out),
      background: true,
    });
    expect(f.claims).toHaveLength(1);
    expect(f.reported.map((r) => r.ci_run.run_id)).toEqual([61, 101]);
    expect(f.reported.map((r) => r.claim_token)).toEqual([
      'claim-1',
      'claim-1',
    ]);
    expect(ghCalls(w).filter((c) => c.startsWith('workflow run'))).toHaveLength(
      1,
    );
    // The spent run is not this shell's to cancel.
    expect(ghCalls(w).some((c) => c.startsWith('run cancel'))).toBe(false);
    expect(out.join('\n')).toContain(
      'run 61 is bound to an attempt already reported; dispatching a new run',
    );
    expect(outcome).toMatchObject({ state: 'in_progress', run_id: 101 });
  });

  it('a run this shell dispatched whose begin is refused ATTEMPT_ALREADY_REPORTED is cancelled and never re-dispatched', async () => {
    const w = world();
    const f = fakeApi({
      statuses: [
        status([issuedGate()]),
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
    const outcome = await runCiWorkflowOp(OP, {
      deps: deps(w, f.api),
      background: true,
    });
    expect(ghCalls(w).filter((c) => c.startsWith('workflow run'))).toHaveLength(
      1,
    );
    expect(ghCalls(w).some((c) => c.startsWith('run cancel 101'))).toBe(true);
    expect(outcome).toMatchObject({ state: 'fail' });
  });

  // F-001 (internal) — a gate no longer in_progress, with no verdict and no
  // issued attempt, is what a superseded (rule_changed, gate_run_completed)
  // or expired attempt with nothing recorded looks like. Gate status shows no
  // report, so it is refused, never `recorded` (exit 0).
  it('a tracked gate superseded or expired with nothing recorded (not in_progress, no verdict, no issued attempt) is refused NO_ATTEMPT, never recorded', async () => {
    const w = world();
    const f = fakeApi({
      statuses: [
        status([issuedGate({ status: 'unknown', issued_rule_hash: null })]),
      ],
    });
    const out: string[] = [];
    const outcomes = await checkIssueCiGates(
      deps(w, f.api, out),
      ISSUE,
      new Set([LINK]),
    );
    expect(outcomes).toEqual([
      expect.objectContaining({
        state: 'refused',
        link_id: LINK,
        code: 'NO_ATTEMPT',
      }),
    ]);
    expect(waitExitCode(outcomes)).toBe(1);
    expect(out.join('\n')).toContain('superseded, expired or replaced');
  });

  it('finishedElsewhere never answers recorded from gate status alone', () => {
    expect(
      finishedElsewhere(
        issuedGate({ status: 'unknown', issued_rule_hash: null }),
      ),
    ).toBeNull();
    expect(
      finishedElsewhere(
        issuedGate({ status: 'blocked', issued_rule_hash: null }),
      ),
    ).toBeNull();
    expect(
      finishedElsewhere(
        issuedGate({ status: 'failing', issued_rule_hash: null }),
      ),
    ).toEqual({ state: 'fail', link_id: LINK });
    expect(
      finishedElsewhere(
        issuedGate({ status: 'passing', issued_rule_hash: null }),
      ),
    ).toEqual({ state: 'pass', link_id: LINK });
  });

  it('…but with a new attempt issued and no verdict it stays refused NO_ATTEMPT', async () => {
    const w = world();
    const f = fakeApi({
      statuses: [status([issuedGate({ status: 'unknown' })])],
    });
    const [o] = await checkIssueCiGates(deps(w, f.api), ISSUE, new Set([LINK]));
    expect(o).toMatchObject({ state: 'refused', code: 'NO_ATTEMPT' });
  });

  // F-001 (internal)
  it('a claim loser whose winner left no verdict and no issued attempt (superseded or expired) is refused, never recorded', async () => {
    const w = world();
    const f = fakeApi({
      statuses: [
        status([issuedGate()]),
        status([issuedGate({ status: 'unknown', issued_rule_hash: null })]),
      ],
      claim: { ok: false, code: 'ATTEMPT_ALREADY_CLAIMED', message: '409' },
    });
    const outcome = await runCiWorkflowOp(OP, {
      deps: deps(w, f.api),
      background: true,
    });
    expect(outcome).toMatchObject({
      state: 'refused',
      link_id: LINK,
      code: 'ATTEMPT_ALREADY_CLAIMED',
    });
    expect(outcomeFails(outcome)).toBe(true);
    expect(f.reported).toHaveLength(0);
    expect(ghCalls(w).some((c) => c.startsWith('workflow run'))).toBe(false);
  });

  it('a foreground watch whose gate left in_progress with no verdict (superseded or expired) is refused, never recorded', async () => {
    const w = world();
    const f = fakeApi({
      statuses: [
        status([inProgressGate({ run_id: 555 })]),
        status([issuedGate({ status: 'unknown', issued_rule_hash: null })]),
      ],
    });
    const outcome = await runCiWorkflowOp(OP, { deps: deps(w, f.api) });
    expect(outcome).toMatchObject({
      state: 'refused',
      link_id: LINK,
      code: 'NO_ATTEMPT',
    });
    expect(outcomeFails(outcome)).toBe(true);
  });

  // F-043 (internal)
  it('with a transient budget of 1 (one-shot gates status), a GH_FAILED is refused at once', async () => {
    const w = world({ views: { 123: 'auth_error' } });
    const f = fakeApi({ statuses: [status([inProgressGate()])] });
    const [o] = await checkIssueCiGates(
      deps(w, f.api),
      ISSUE,
      undefined,
      new Map(),
      1,
    );
    expect(o).toMatchObject({ state: 'refused', code: 'GH_FAILED' });
  });
});

describe('ci_workflow driver — final-review round 4 (internal)', () => {
  const done = (conclusion: string) => ({
    status: 'completed',
    conclusion,
    url: `https://github.com/${REPO}/actions/runs/999`,
    jobs: [{ name: 'test', conclusion }],
  });

  // F-043 (internal)
  it("a rerun refused RUN_ID_MISMATCH while the old fail is still recorded follows the winner's live run, never returns the stale fail", async () => {
    const w = world({ nextRunId: 456 });
    const f = fakeApi({
      statuses: [
        status([inProgressGate({}, { status: 'failing' })]),
        status([inProgressGate({ run_id: 999 }, { status: 'failing' })]),
      ],
      reports: [
        {
          receipts: [
            { link_id: LINK, accepted: false, code: 'RUN_ID_MISMATCH' },
          ],
        },
      ],
    });
    const out: string[] = [];
    const outcome = await runCiWorkflowOp(OP, {
      deps: deps(w, f.api, out),
      background: true,
      rerun: true,
    });
    expect(outcome).toMatchObject({ state: 'in_progress', run_id: 999 });
    expect(out).toContain(`${LINK}: following run 999`);
    expect(ghCalls(w).filter((c) => c.startsWith('run cancel'))).toEqual([
      `run cancel 456 --repo ${REPO}`,
    ]);
  });

  it("…and in the foreground it watches the winner's run to its own verdict", async () => {
    const w = world({ nextRunId: 456, views: { 999: done('success') } });
    const f = fakeApi({
      statuses: [
        status([inProgressGate({}, { status: 'failing' })]),
        status([inProgressGate({ run_id: 999 }, { status: 'failing' })]),
      ],
      reports: [
        {
          receipts: [
            { link_id: LINK, accepted: false, code: 'RUN_ID_MISMATCH' },
          ],
        },
        {
          receipts: [
            {
              link_id: LINK,
              accepted: true,
              recorded_status: 'pass',
              ci_run: { kind: 'finalize', run_id: 999, written: true },
            },
          ],
        },
      ],
    });
    const outcome = await runCiWorkflowOp(OP, {
      deps: deps(w, f.api),
      rerun: true,
    });
    expect(f.reported.map((r) => r.ci_run.run_id)).toEqual([456, 999]);
    expect(outcome).toMatchObject({ state: 'pass', run_id: 999 });
  });

  // F-007 (internal) — only ATTEMPT_ALREADY_REPORTED marks a reused run spent.
  it.each([
    ['STALE_RULE', { state: 'superseded', reason: 'rule_changed' }],
    ['RUN_ID_MISMATCH', { state: 'refused', code: 'RUN_ID_MISMATCH' }],
  ] as const)(
    'a reused run whose begin is refused %s is not spent: no new dispatch, no cancel, one report',
    async (code, expected) => {
      const run61 = listed(
        61,
        `levr ${SHA} ${KEY_PREFIX}2222222222222222`,
        { status: 'completed', conclusion: 'success' },
        5,
      );
      const w = world({ runs: [run61] });
      const f = fakeApi({
        statuses: [status([issuedGate({ status: 'unknown' })])],
        reports: [
          {
            receipts: [
              {
                link_id: LINK,
                accepted: false,
                code,
                ...(code === 'STALE_RULE'
                  ? { run_id: 61, superseded_reason: 'rule_changed' }
                  : {}),
              },
            ],
          },
        ],
      });
      const out: string[] = [];
      const outcome = await runCiWorkflowOp(OP, {
        deps: deps(w, f.api, out),
        background: true,
      });
      expect(
        ghCalls(w).filter((c) => c.startsWith('workflow run')),
      ).toHaveLength(0);
      expect(ghCalls(w).some((c) => c.startsWith('run cancel'))).toBe(false);
      expect(f.reported.map((r) => r.ci_run.run_id)).toEqual([61]);
      expect(out.join('\n')).not.toContain('dispatching a new run');
      expect(outcome).toMatchObject({ link_id: LINK, ...expected });
    },
  );

  // F-035 (internal)
  it('--rerun compares the repository case-insensitively: a checkout of Acme/App reruns an attempt bound in acme/app', async () => {
    const w = world({
      nextRunId: 456,
      remotes: { origin: 'https://github.com/Acme/App.git' },
      remoteHeads: { [`${REPO} feat`]: SHA },
    });
    const f = fakeApi({ statuses: [status([inProgressGate()])] });
    const outcome = await runCiWorkflowOp(OP, {
      deps: deps(w, f.api),
      background: true,
      rerun: true,
    });
    expect(ghCalls(w).filter((c) => c.startsWith('workflow run'))).toHaveLength(
      1,
    );
    // Every gh call of the rerun names the repository stored on the attempt,
    // never the checkout's spelling (Acme/App).
    expect(ghCalls(w).some((c) => c.includes('Acme/App'))).toBe(false);
    expect(f.reported[0]).toMatchObject({
      rerun: true,
      previous_run_id: 123,
      ci_run: { run_id: 456, repository: REPO },
    });
    expect(outcome).toMatchObject({ state: 'in_progress', run_id: 456 });
  });

  it('…while a checkout of a truly different repository is still refused REPOSITORY_MISMATCH', async () => {
    const w = world({
      remotes: { origin: 'https://github.com/Acme/Other.git' },
    });
    const f = fakeApi({ statuses: [status([inProgressGate()])] });
    const error = await refusal(
      runCiWorkflowOp(OP, {
        deps: deps(w, f.api),
        background: true,
        rerun: true,
      }),
    );
    expect(error.code).toBe('REPOSITORY_MISMATCH');
  });

  // F-045 (internal)
  it('an op ref written refs/heads/<name> is the branch <name>: pushed-head check, run list and dispatch all use <name>', async () => {
    const w = world({ remoteHeads: { [`${REPO} main`]: SHA } });
    const f = fakeApi({ statuses: [status([issuedGate()])] });
    const outcome = await runCiWorkflowOp(
      { ...OP, ref: 'refs/heads/main' },
      { deps: deps(w, f.api), background: true },
    );
    const gh = ghCalls(w);
    expect(gh).toContain(
      `api repos/${REPO}/git/ref/heads/main --jq .object.sha`,
    );
    expect(gh.some((c) => c.includes('heads/refs/heads'))).toBe(false);
    expect(gh.find((c) => c.startsWith('run list'))).toContain('--branch main');
    expect(gh.find((c) => c.startsWith('workflow run'))).toContain(
      `--repo ${REPO} --ref main`,
    );
    expect(outcome).toMatchObject({ state: 'in_progress' });
  });
});

// PR #4815 review 4699056114 — a claim no run was bound under is handed back
// on every way out (a thrown dispatch, a refused begin, Ctrl-C), never after
// a begin bound a run, and a release never masks the original error.
describe('claim release (POST gate-claims/release)', () => {
  const failDispatch = (d: ReturnType<typeof deps>) => {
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

  it('a dispatch 422 after the claim releases it with its token, and the original error stands', async () => {
    const w = world();
    const f = fakeApi({ statuses: [status([issuedGate()])] });
    const out: string[] = [];
    const error = await refusal(
      runCiWorkflowOp(OP, {
        deps: failDispatch(deps(w, f.api, out)),
        background: true,
      }),
    );
    expect(error.code).toBe('GH_FAILED');
    expect(error.message).toContain('422');
    expect(f.releases).toEqual([
      { link_id: LINK, rule_hash: RULE, claim_token: 'claim-1' },
    ]);
    expect(f.order.indexOf('release')).toBeGreaterThan(
      f.order.indexOf('claim'),
    );
    expect(out.join('\n')).toMatch(
      /released the claim \(the dispatch or begin failed/,
    );
  });

  it('a successful begin never releases the claim', async () => {
    const w = world();
    const f = fakeApi({ statuses: [status([issuedGate()])] });
    const outcome = await runCiWorkflowOp(OP, {
      deps: deps(w, f.api),
      background: true,
    });
    expect(outcome.state).toBe('in_progress');
    expect(f.releases).toHaveLength(0);
  });

  it('a begin refused REPOSITORY_NOT_LINKED releases the claim', async () => {
    const w = world();
    const f = fakeApi({
      statuses: [status([issuedGate()])],
      reports: [
        {
          receipts: [
            {
              link_id: LINK,
              accepted: false,
              code: 'REPOSITORY_NOT_LINKED',
              reason: 'link the repository',
            },
          ],
        },
      ],
    });
    const outcome = await runCiWorkflowOp(OP, {
      deps: deps(w, f.api),
      background: true,
    });
    expect(outcome).toMatchObject({
      state: 'refused',
      code: 'REPOSITORY_NOT_LINKED',
    });
    expect(f.releases).toHaveLength(1);
  });

  it('SIGINT during the dispatch releases the claim, once', async () => {
    const w = world();
    const f = fakeApi({ statuses: [status([issuedGate()])] });
    const d = deps(w, f.api);
    let interrupt: (() => Promise<void>) | null = null;
    let unregistered = false;
    d.onInterrupt = (cleanup) => {
      interrupt = cleanup;
      return () => {
        unregistered = true;
      };
    };
    const exec = d.exec;
    d.exec = async (file, args) => {
      if (file === 'gh' && args[0] === 'workflow' && args[1] === 'run') {
        await interrupt!();
      }
      return exec(file, args);
    };
    await runCiWorkflowOp(OP, { deps: d, background: true });
    expect(f.releases).toEqual([
      { link_id: LINK, rule_hash: RULE, claim_token: 'claim-1' },
    ]);
    expect(unregistered).toBe(true);
  });

  it('SIGINT after the dispatch, before the begin binds, cancels the dispatched run, then releases the claim', async () => {
    const w = world();
    const f = fakeApi({ statuses: [status([issuedGate()])] });
    const d = deps(w, f.api);
    let interrupt: (() => Promise<void>) | null = null;
    d.onInterrupt = (cleanup) => {
      interrupt = cleanup;
      return () => undefined;
    };
    const out: string[] = [];
    d.out = (l) => out.push(l);
    // The begin report is the first thing after the run is located.
    f.api.reportCiRun = async () => {
      await interrupt!();
      throw new Error('interrupted');
    };
    await runCiWorkflowOp(OP, { deps: d, background: true }).catch(
      () => undefined,
    );
    const cancels = w.calls.filter(
      (c) => c.file === 'gh' && c.args[0] === 'run' && c.args[1] === 'cancel',
    );
    expect(cancels.length).toBeGreaterThanOrEqual(1);
    expect(cancels[0]?.args).toContain('101');
    expect(out.join('\n')).toMatch(/interrupted before it was bound/);
    expect(f.releases).toHaveLength(1);
  });

  it('SIGINT whose status read fails leaves the dispatched run running (never cancels an unconfirmed run), then releases the claim', async () => {
    const w = world();
    const f = fakeApi({ statuses: [status([issuedGate()])] });
    const d = deps(w, f.api);
    let interrupt: (() => Promise<void>) | null = null;
    d.onInterrupt = (cleanup) => {
      interrupt = cleanup;
      return () => undefined;
    };
    const out: string[] = [];
    d.out = (l) => out.push(l);
    // The begin may have reached the server; the status read that would
    // say so fails, so whether the run is bound is unknown.
    f.api.reportCiRun = async () => {
      f.api.gateStatus = () => Promise.reject(new Error('status unavailable'));
      await interrupt!();
      throw new Error('interrupted');
    };
    await runCiWorkflowOp(OP, { deps: d, background: true }).catch(
      () => undefined,
    );
    const cancels = w.calls.filter(
      (c) => c.file === 'gh' && c.args[0] === 'run' && c.args[1] === 'cancel',
    );
    expect(cancels).toHaveLength(0);
    expect(out.join('\n')).toMatch(/left run 101 running after the interrupt/);
    expect(out.join('\n')).toMatch(/gh run cancel/);
    expect(f.releases).toHaveLength(1);
  });

  it.each([
    ['404 NO_CLAIM', { ok: false as const, code: 'NO_CLAIM', message: 'm' }],
    [
      '409 ATTEMPT_IN_PROGRESS',
      { ok: false as const, code: 'ATTEMPT_IN_PROGRESS', message: 'm' },
    ],
  ])('a release answered %s is nothing to do', async (_label, answer) => {
    const w = world();
    const f = fakeApi({ statuses: [status([issuedGate()])], release: answer });
    const out: string[] = [];
    const error = await refusal(
      runCiWorkflowOp(OP, {
        deps: failDispatch(deps(w, f.api, out)),
        background: true,
      }),
    );
    expect(error.code).toBe('GH_FAILED');
    expect(f.releases).toHaveLength(1);
    expect(out.join('\n')).not.toMatch(/release/);
  });

  it('a release that fails (409 CLAIM_MISMATCH, or a throw) is printed and never masks the original error', async () => {
    for (const release of [
      { ok: false as const, code: 'CLAIM_MISMATCH', message: 'another token' },
      new Error('socket hang up'),
    ]) {
      const w = world();
      const f = fakeApi({ statuses: [status([issuedGate()])], release });
      const out: string[] = [];
      const error = await refusal(
        runCiWorkflowOp(OP, {
          deps: failDispatch(deps(w, f.api, out)),
          background: true,
        }),
      );
      expect(error.code).toBe('GH_FAILED');
      expect(out.join('\n')).toMatch(/could not release the claim/);
    }
  });
});

// The backend supersedes a live CI attempt on a waiver (`gate_waived`): the
// gate is excused, never failed, and its run is cancelled with a clear line.
describe('a gate waived during its CI run (gate_waived)', () => {
  it('a STALE_RULE gate_waived check-in prints waived, never fails, and cancels the orphaned run with a clear message', async () => {
    const w = world();
    const orphan = {
      link_id: LINK,
      run_id: 123,
      run_url: null,
      repository: REPO,
      reason: 'gate_waived',
      rule_hash: RULE,
      head_sha: SHA,
    };
    const f = fakeApi({
      statuses: [
        status([inProgressGate()]),
        status([issuedGate({ status: 'waived' })], [orphan]),
      ],
      reports: [
        {
          receipts: [
            {
              link_id: LINK,
              accepted: false,
              code: 'STALE_RULE',
              superseded_reason: 'gate_waived',
              run_id: 123,
            },
          ],
        },
      ],
    });
    const out: string[] = [];
    const outcomes = await checkIssueCiGates(
      deps(w, f.api, out),
      ISSUE,
      new Set([LINK]),
    );
    expect(outcomes[0]).toMatchObject({
      state: 'superseded',
      reason: 'gate_waived',
    });
    expect(outcomeFails(outcomes[0]!)).toBe(false);
    expect(waitExitCode(outcomes)).toBe(0);
    expect(ghCalls(w)).toContain(`run cancel 123 --repo ${REPO}`);
    const text = out.join('\n');
    expect(text).toContain(
      'cancelled run 123: the gate was waived; its CI run was cancelled',
    );
    expect(text).toMatch(/waived \(gate_waived\): the gate was waived/);
  });

  it('any other superseded reason still fails', () => {
    expect(
      outcomeFails({
        state: 'superseded',
        link_id: LINK,
        reason: 'rule_changed',
      }),
    ).toBe(true);
  });
});
