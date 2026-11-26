import { buildCommand } from '@stricli/core';

import type { LocalContext } from '../../context.js';
import type {
  CiDriverDeps,
  CiGateApi,
  CiGateOutcome,
  CiReceipt,
  GateStatusGate,
} from './ci-workflow.js';

/**
 * `levr gates wait <issue> [--timeout <seconds>]` (internal D3, internal).
 *
 * Polls until every in_progress gate of the issue has a verdict. Each poll
 * reads `GET gate-status` (never verify), files a check-in for each
 * in_progress gate (or its final report once the run completed), prints a
 * gate whose report comes back `STALE_RULE` as superseded, and cancels
 * the issue's `orphaned_runs` that are still running — exactly what
 * `levr gates status` does once.
 *
 * Exit codes:
 *   0  every in_progress gate ended pass, and no required CI gate's recorded
 *      verdict is fail;
 *   1  any required gate ended fail or was refused (a superseded attempt is
 *      refused: the gate needs a new run), or a required CI gate that was not
 *      in_progress at the first read already has a fail recorded (another
 *      shell filed it before this wait started), or has no pass and no run
 *      in_progress (re-issued, never verified, or its begin failed: run
 *      `levr gates run`);
 *   2  timed out with a gate still in_progress.
 * An advisory gate (`required: false`) never fails the exit code, exactly as
 * in `levr gates run` (F-008); one still in_progress at the timeout is 2.
 *
 * Several shells may watch one run and any of them can file the final
 * report. A shell that gets ATTEMPT_ALREADY_REPORTED lost that race: it is
 * NOT a refusal here. It re-reads gate status and exits on the recorded
 * verdict (0 on a pass). A shell that gets RUN_ID_MISMATCH because a rerun
 * moved the attempt — or STALE_RULE with superseded_reason `rebound`, the
 * server's answer for a report on the run a rerun moved off — re-reads gate
 * status and follows the new run. A transient failure (gh, the Levr API,
 * the gate registry) keeps the gate pending; `MAX_TRANSIENT_FAILURES` in a
 * row refuse it.
 * `settleReceipt` below is where both happen; `gates status` uses it too.
 */

/** Default `--timeout`: one hour. */
export const DEFAULT_WAIT_TIMEOUT_SECONDS = 3600;

/** How often `gates wait` polls. */
export const WAIT_POLL_INTERVAL_MS = 15_000;

/** How many times one report follows a moved attempt before giving up. */
const MAX_FOLLOW = 3;

/**
 * Gate statuses that settle a gate as a pass for the exit code: passed, or
 * excused (`waived`, `not_applicable`), which never block Done (G-007).
 */
const PASS_STATUSES: readonly string[] = [
  'passing',
  'waived',
  'not_applicable',
];

/** The verdict `GET gate-status` records for a gate, or null if none yet. */
export function recordedVerdict(
  gate: GateStatusGate | undefined,
): 'pass' | 'fail' | null {
  if (!gate) return null;
  if (PASS_STATUSES.includes(gate.status)) return 'pass';
  if (gate.status === 'failing') return 'fail';
  return null;
}

/**
 * Does this outcome fail the exit code? A pass, a gate still in_progress
 * and a `recorded` report (another shell's, not yet a verdict) do not;
 * fail, superseded and refused do.
 */
export function outcomeFails(outcome: CiGateOutcome): boolean {
  // A waiver superseded the attempt: the gate is excused, not failed.
  if (isWaivedOutcome(outcome)) return false;
  return (
    outcome.state !== 'pass' &&
    outcome.state !== 'in_progress' &&
    outcome.state !== 'recorded'
  );
}

/**
 * The server's `superseded_reason` (a STALE_RULE receipt) and `orphaned_runs`
 * reason when a waiver superseded a live CI attempt.
 */
export const GATE_WAIVED_REASON = 'gate_waived';

/**
 * A waiver superseded the attempt: the gate is excused (a waiver never
 * blocks Done), so it never fails an exit code; its run is cancelled as an
 * orphan.
 */
export function isWaivedOutcome(outcome: CiGateOutcome): boolean {
  return (
    outcome.state === 'superseded' && outcome.reason === GATE_WAIVED_REASON
  );
}

/** The server's `superseded_reason` for a run a rerun moved the attempt off. */
const REBOUND_REASON = 'rebound';

/**
 * What a `ci_run` report's receipt means for the gate:
 * - accepted `finalize` (or one carrying `recorded_status`): the verdict the
 *   server recorded; a finalize with no `recorded_status` re-reads gate
 *   status for the verdict instead of guessing a fail;
 * - accepted begin, check-in or rebind: still in_progress;
 * - `STALE_RULE` with superseded_reason `rebound`: a rerun moved the
 *   attempt, so it is handled as `RUN_ID_MISMATCH` (re-read, follow);
 * - any other `STALE_RULE`: superseded, with the run the refusal names (the
 *   caller cancels it through `orphaned_runs`);
 * - `ATTEMPT_ALREADY_REPORTED`: another shell filed the final report first,
 *   so re-read gate status and take the recorded verdict;
 * - `RUN_ID_MISMATCH`: a rerun moved the attempt, so re-read gate status and,
 *   when the gate is in_progress on another run, `follow` that run;
 * - anything else: refused.
 */
export async function settleReceipt(
  api: CiGateApi,
  issueId: string,
  linkId: string,
  receipt: CiReceipt | null,
  run: { run_id: number; run_url: string },
  follow: (gate: GateStatusGate, depth: number) => Promise<CiGateOutcome>,
  depth = 0,
): Promise<CiGateOutcome> {
  if (!receipt) {
    return {
      state: 'refused',
      link_id: linkId,
      code: 'NO_RECEIPT',
      reason: 'the report response carried no receipt for this gate',
    };
  }
  if (receipt.accepted) {
    if (receipt.recorded_status) {
      return {
        state: receipt.recorded_status === 'pass' ? 'pass' : 'fail',
        link_id: linkId,
        run_id: run.run_id,
      };
    }
    if (receipt.ci_run?.kind === 'finalize') {
      // Accepted, but the receipt names no verdict: the verdict recorded on
      // the server is the answer. None yet: still in_progress, and the next
      // poll reads it.
      const status = await api.gateStatus(issueId);
      const verdict = recordedVerdict(
        status.gates.find((g) => g.link_id === linkId),
      );
      if (verdict)
        return { state: verdict, link_id: linkId, run_id: run.run_id };
    }
    return {
      state: 'in_progress',
      link_id: linkId,
      run_id: run.run_id,
      run_url: run.run_url,
    };
  }
  const rebound =
    receipt.code === 'STALE_RULE' &&
    receipt.superseded_reason === REBOUND_REASON;
  if (receipt.code === 'STALE_RULE' && !rebound) {
    return {
      state: 'superseded',
      link_id: linkId,
      run_id: receipt.run_id ?? run.run_id,
      reason: receipt.superseded_reason ?? 'rule_changed',
    };
  }
  if (
    rebound ||
    receipt.code === 'ATTEMPT_ALREADY_REPORTED' ||
    receipt.code === 'RUN_ID_MISMATCH'
  ) {
    // Lost a race (another shell's final report) or the attempt moved (a
    // rerun): the state recorded on the server is the answer, so gate
    // status is ALWAYS re-read, and a recorded verdict is the outcome.
    const status = await api.gateStatus(issueId);
    const gate = status.gates.find((g) => g.link_id === linkId);
    const verdict = recordedVerdict(gate);
    if (verdict) return { state: verdict, link_id: linkId, run_id: run.run_id };
    const live = gate?.in_progress;
    // The attempt moved only when the gate is now in_progress on ANOTHER run
    // (a rerun's rebind, or a new attempt dispatched after the race). Still
    // on this run, or on none, it has not moved.
    const moved =
      live != null &&
      typeof live.run_id === 'number' &&
      live.run_id !== run.run_id;
    if (receipt.code === 'ATTEMPT_ALREADY_REPORTED' && gate && !moved) {
      // The receipt proves THIS attempt's final report was recorded (another
      // shell won the race), but the status is not a verdict yet (a lagging
      // read can still show the gate in_progress on this run). The run was
      // judged: settled for this run, exit 0, never refused and never
      // followed again (DEC-4750, G-007). Gate status alone never reaches
      // here: a not-in_progress gate with no verdict is refused (F-001).
      return {
        state: 'recorded',
        link_id: linkId,
        status: gate.status,
        run_id: run.run_id,
      };
    }
    if (gate && live && moved) {
      // Follow the run the attempt is bound to now. Past MAX_FOLLOW moves in
      // one poll it is reported in_progress, and the next poll follows it.
      if (depth < MAX_FOLLOW) return follow(gate, depth + 1);
      return {
        state: 'in_progress',
        link_id: linkId,
        run_id: live.run_id ?? run.run_id,
        run_url: live.run_url ?? '',
      };
    }
    if (rebound) {
      // Moved off, and the gate is on no other live run: superseded.
      return {
        state: 'superseded',
        link_id: linkId,
        run_id: receipt.run_id ?? run.run_id,
        reason: REBOUND_REASON,
      };
    }
  }
  if (receipt.code === 'ATTEMPT_NOT_RECORDED') {
    // The server could not write the final report; the attempt is still
    // in_progress. Transient, never refused outright (F-019): re-read, take
    // a verdict another shell recorded meanwhile, else answer with the
    // transient code so the caller keeps the gate in_progress and files
    // again, up to MAX_TRANSIENT_FAILURES in a row.
    const status = await api.gateStatus(issueId);
    const verdict = recordedVerdict(
      status.gates.find((g) => g.link_id === linkId),
    );
    if (verdict) return { state: verdict, link_id: linkId, run_id: run.run_id };
  }
  return {
    state: 'refused',
    link_id: linkId,
    code: receipt.code ?? 'REFUSED',
    reason: receipt.reason ?? 'the report was refused',
  };
}

/**
 * Whether a gate-status gate may be a `ci_workflow` gate: its `gate_key` says
 * so, or is absent or `unknown` (an older server), which counts as one, so a
 * recorded fail is never dropped for want of a key (fail closed).
 */
function mayBeCiGate(gate: GateStatusGate): boolean {
  return (
    gate.gate_key === undefined ||
    gate.gate_key === 'unknown' ||
    gate.gate_key === 'ci_workflow'
  );
}

/** One poll: check the tracked gates once (`checkIssueCiGates`). */
export type CheckGates = (
  deps: CiDriverDeps,
  issueId: string,
  only: ReadonlySet<string>,
  transient: Map<string, number>,
) => Promise<CiGateOutcome[]>;

/** Transient codes for a whole poll that threw (see `TRANSIENT_CODES`). */
const POLL_TRANSIENT_CODES: readonly string[] = [
  'GH_FAILED',
  'API_FAILED',
  'GATE_REGISTRY_UNAVAILABLE',
];

/** Consecutive whole polls that may fail transiently before wait gives up. */
const MAX_POLL_FAILURES = 5;

function transientCode(error: unknown): string | null {
  if (!(error instanceof Error) || error.name !== 'CiWorkflowError') {
    return null;
  }
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && POLL_TRANSIENT_CODES.includes(code)
    ? code
    : null;
}

/** The result of `waitForCiGates`. */
export interface WaitResult {
  exitCode: 0 | 1 | 2;
  outcomes: CiGateOutcome[];
}

/**
 * The exit code for the last outcome of every tracked gate: 1 when any
 * required gate ended fail, superseded or refused; else 2 when any is still
 * in_progress; else 0. A gate in `advisory` (`required: false`) never makes
 * it 1, as in `levr gates run` (F-008), but one still in_progress is 2.
 */
export function waitExitCode(
  outcomes: readonly CiGateOutcome[],
  advisory: ReadonlySet<string> = new Set(),
): 0 | 1 | 2 {
  if (outcomes.some((o) => !advisory.has(o.link_id) && outcomeFails(o))) {
    return 1;
  }
  if (outcomes.some((o) => o.state === 'in_progress')) return 2;
  return 0;
}

/**
 * Poll until every gate in_progress at the first read has a verdict, or the
 * timeout passes. Returns the exit code (see the module comment).
 */
export async function waitForCiGates(
  deps: CiDriverDeps,
  issueId: string,
  options: { timeoutMs: number; check: CheckGates; pollMs?: number },
): Promise<WaitResult> {
  const first = await deps.api.gateStatus(issueId);
  const tracked = new Set(
    first.gates.filter((g) => g.in_progress).map((g) => g.link_id),
  );
  // Advisory gates (`required: false`) never fail the exit code (F-008), as
  // in `levr gates run`; read once, from the first read.
  const advisory = new Set(
    first.gates.filter((g) => g.required === false).map((g) => g.link_id),
  );
  // A required CI gate that already has a fail recorded when the wait starts
  // (another shell filed the final report between `gates run --background`
  // and this wait) is a fail, never a vacuous 0.
  const failedBefore = first.gates
    .filter((g) => !g.in_progress && !advisory.has(g.link_id) && mayBeCiGate(g))
    .flatMap((g): CiGateOutcome[] => {
      if (recordedVerdict(g) === 'fail') {
        deps.out(`${g.link_id}: fail (recorded before this wait started)`);
        return [{ state: 'fail', link_id: g.link_id }];
      }
      // PR #4815 review — a required CI gate that is not in_progress and has
      // no pass is NOT done, so `gates run --background && gates wait &&
      // deploy` must not pass on it: it was re-issued (a newer attempt
      // withdrew its pass, evidence pending ci_run_reissued), never verified,
      // or its begin failed. `unconfigured` is an advisory (internal).
      if (recordedVerdict(g) === null && g.status !== 'unconfigured') {
        deps.out(
          `${g.link_id}: ${g.status}, not passing and no run in_progress; run levr gates run`,
        );
        return [
          {
            state: 'refused',
            link_id: g.link_id,
            code: 'NOT_RUN',
            reason: `the gate is ${g.status}: no passing verdict and no run in progress; run levr gates run`,
          },
        ];
      }
      return [];
    });
  if (tracked.size === 0) {
    deps.out('no gate is in_progress');
    const { cancelOrphans } = await orphanCanceller();
    await cancelOrphans(deps, first.orphaned_runs);
    return {
      exitCode: waitExitCode(failedBefore, advisory),
      outcomes: failedBefore,
    };
  }
  const start = deps.now();
  const last = new Map<string, CiGateOutcome>();
  const transient = new Map<string, number>();
  let pollFailures = 0;
  for (;;) {
    const pending = new Set(
      [...tracked].filter((id) => {
        const o = last.get(id);
        return !o || o.state === 'in_progress';
      }),
    );
    let outcomes: CiGateOutcome[];
    try {
      outcomes = await options.check(deps, issueId, pending, transient);
      pollFailures = 0;
    } catch (error) {
      // A whole poll that failed transiently (gate status unreadable) keeps
      // every gate pending; MAX_POLL_FAILURES in a row end the wait.
      const code = transientCode(error);
      pollFailures++;
      if (!code || pollFailures >= MAX_POLL_FAILURES) throw error;
      deps.out(
        `poll failed: transient ${code} (${pollFailures}/${MAX_POLL_FAILURES} in a row); ` +
          `retrying: ${error instanceof Error ? error.message : String(error)}`,
      );
      outcomes = [...pending].map(
        (id): CiGateOutcome =>
          last.get(id) ?? {
            state: 'in_progress',
            link_id: id,
            run_id: 0,
            run_url: '',
          },
      );
    }
    for (const o of outcomes) last.set(o.link_id, o);
    // A tracked gate this poll did not answer for is no longer on the issue:
    // refused, never left at its last in_progress.
    for (const id of pending) {
      if (!outcomes.some((o) => o.link_id === id)) {
        last.set(id, {
          state: 'refused',
          link_id: id,
          code: 'NO_ATTEMPT',
          reason: 'the gate is no longer on the issue',
        });
      }
    }
    const all = [...tracked].map(
      (id) =>
        last.get(id) ?? {
          state: 'refused' as const,
          link_id: id,
          code: 'NO_ATTEMPT',
          reason: 'the gate is no longer on the issue',
        },
    );
    const stillRunning = all.some((o) => o.state === 'in_progress');
    const result = (): WaitResult => {
      const outcomes = [...failedBefore, ...all];
      return { exitCode: waitExitCode(outcomes, advisory), outcomes };
    };
    if (!stillRunning) return result();
    // The deadline is checked after every poll; the last sleep is cut to
    // end exactly at it, so the final poll happens AT the deadline and a
    // gate still in_progress then is a timeout (exit 2).
    const remaining = options.timeoutMs - (deps.now() - start);
    if (remaining <= 0) {
      deps.out(
        `timeout: ${all.filter((o) => o.state === 'in_progress').length} gate(s) still in_progress`,
      );
      return result();
    }
    await deps.sleep(
      Math.min(options.pollMs ?? WAIT_POLL_INTERVAL_MS, remaining),
    );
  }
}

async function orphanCanceller() {
  const { cancelOrphanedRuns } = await import('./ci-workflow.js');
  return { cancelOrphans: cancelOrphanedRuns };
}

export interface GatesWaitFlags {
  'workspace-id'?: string;
  timeout: number;
  verbose: boolean;
}

/** `levr gates wait` — see the module comment. */
export async function gatesWaitHandler(
  this: LocalContext,
  flags: GatesWaitFlags,
  issue: string,
): Promise<void> {
  if (flags.verbose) this.logger.setVerbose(true);
  const out = (s: string) => this.process.stdout.write(`${s}\n`);
  if (!Number.isFinite(flags.timeout) || flags.timeout <= 0) {
    this.logger.error('--timeout must be a positive number of seconds.');
    this.process.exitCode = 1;
    return;
  }
  const { openGateSession, resolveIssueRef, sdkCiGateApi, gatesRunDeps } =
    await import('./runHandler.js');
  const { checkIssueCiGates, CiWorkflowError } = await import(
    './ci-workflow.js'
  );
  const session = await openGateSession.call(this, flags['workspace-id']);
  if (!session) return;
  const resolved = await resolveIssueRef.call(this, issue, session.workspaceId);
  if (!resolved) return;
  const deps = gatesRunDeps.ciDeps(
    // F-027 — fresh credentials before every call of a long wait.
    sdkCiGateApi(session.refreshAuth),
    out,
  );
  try {
    const result = await waitForCiGates(deps, resolved.issueId, {
      timeoutMs: flags.timeout * 1000,
      check: checkIssueCiGates,
    });
    this.process.exitCode = result.exitCode;
  } catch (error) {
    if (!(error instanceof CiWorkflowError)) throw error;
    this.logger.error(error.message);
    this.process.exitCode = 1;
  }
}

export const gatesWaitCommand = buildCommand({
  docs: {
    brief: 'Wait until every in_progress CI gate of an issue has a verdict',
    fullDescription: `Poll an issue's in_progress ci_workflow gates until each has a verdict.
Every poll reads gate status (never verify), checks each run with gh, files a
check-in or the final report, and cancels runs no attempt is bound to.

Exit code 0 when every in_progress gate ended pass, 1 when any required gate
ended fail or was refused (or a required CI gate already had a fail recorded
when the wait started, or has no pass and no run in_progress: re-issued, never
verified, or its begin failed), 2 when --timeout passed with a gate still in_progress.
An advisory gate (required: false) never exits 1, as in levr gates run.

Examples:
  levr gates wait internal
  levr gates wait internal --timeout 7200`,
  },
  parameters: {
    positional: {
      kind: 'tuple',
      parameters: [
        {
          parse: String,
          brief: 'Issue identifier (internal) or UUID',
          placeholder: 'issue',
          optional: false,
        },
      ] as const,
    },
    flags: {
      'workspace-id': {
        kind: 'parsed',
        parse: String,
        brief: 'Workspace ID (see levr gates run --help)',
        placeholder: 'uuid',
        optional: true,
      },
      timeout: {
        kind: 'parsed',
        parse: Number,
        brief: `Seconds to wait before exiting 2 (default ${DEFAULT_WAIT_TIMEOUT_SECONDS})`,
        placeholder: 'seconds',
        default: String(DEFAULT_WAIT_TIMEOUT_SECONDS),
      },
      verbose: {
        kind: 'boolean',
        default: false,
        brief: 'Show detailed output',
      },
    },
    aliases: { w: 'workspace-id', v: 'verbose' },
  },
  func: gatesWaitHandler,
});
