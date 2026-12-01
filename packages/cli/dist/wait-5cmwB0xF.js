import { buildCommand } from "@stricli/core";

//#region src/commands/gates/wait.ts
/**
* `levr gates wait <issue> [--timeout <seconds>]` (ENG-8218 D3, ENG-8389).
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
const DEFAULT_WAIT_TIMEOUT_SECONDS = 3600;
/** How often `gates wait` polls. */
const WAIT_POLL_INTERVAL_MS = 15e3;
/** How many times one report follows a moved attempt before giving up. */
const MAX_FOLLOW = 3;
/**
* Gate statuses that settle a gate as a pass for the exit code: passed, or
* excused (`waived`, `not_applicable`), which never block Done (G-007).
*/
const PASS_STATUSES = [
	"passing",
	"waived",
	"not_applicable"
];
/** The verdict `GET gate-status` records for a gate, or null if none yet. */
function recordedVerdict(gate) {
	if (!gate) return null;
	if (PASS_STATUSES.includes(gate.status)) return "pass";
	if (gate.status === "failing") return "fail";
	return null;
}
/**
* Does this outcome fail the exit code? A pass, a gate still in_progress
* and a `recorded` report (another shell's, not yet a verdict) do not;
* fail, superseded and refused do.
*/
function outcomeFails(outcome) {
	if (isWaivedOutcome(outcome)) return false;
	return outcome.state !== "pass" && outcome.state !== "in_progress" && outcome.state !== "recorded";
}
/**
* The server's `superseded_reason` (a STALE_RULE receipt) and `orphaned_runs`
* reason when a waiver superseded a live CI attempt.
*/
const GATE_WAIVED_REASON = "gate_waived";
/**
* A waiver superseded the attempt: the gate is excused (a waiver never
* blocks Done), so it never fails an exit code; its run is cancelled as an
* orphan.
*/
function isWaivedOutcome(outcome) {
	return outcome.state === "superseded" && outcome.reason === GATE_WAIVED_REASON;
}
/** The server's `superseded_reason` for a run a rerun moved the attempt off. */
const REBOUND_REASON = "rebound";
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
async function settleReceipt(api, issueId, linkId, receipt, run$1, follow, depth = 0) {
	if (!receipt) return {
		state: "refused",
		link_id: linkId,
		code: "NO_RECEIPT",
		reason: "the report response carried no receipt for this gate"
	};
	if (receipt.accepted) {
		if (receipt.recorded_status) return {
			state: receipt.recorded_status === "pass" ? "pass" : "fail",
			link_id: linkId,
			run_id: run$1.run_id
		};
		if (receipt.ci_run?.kind === "finalize") {
			const verdict = recordedVerdict((await api.gateStatus(issueId)).gates.find((g) => g.link_id === linkId));
			if (verdict) return {
				state: verdict,
				link_id: linkId,
				run_id: run$1.run_id
			};
		}
		return {
			state: "in_progress",
			link_id: linkId,
			run_id: run$1.run_id,
			run_url: run$1.run_url
		};
	}
	const rebound = receipt.code === "STALE_RULE" && receipt.superseded_reason === REBOUND_REASON;
	if (receipt.code === "STALE_RULE" && !rebound) return {
		state: "superseded",
		link_id: linkId,
		run_id: receipt.run_id ?? run$1.run_id,
		reason: receipt.superseded_reason ?? "rule_changed"
	};
	if (rebound || receipt.code === "ATTEMPT_ALREADY_REPORTED" || receipt.code === "RUN_ID_MISMATCH") {
		const gate = (await api.gateStatus(issueId)).gates.find((g) => g.link_id === linkId);
		const verdict = recordedVerdict(gate);
		if (verdict) return {
			state: verdict,
			link_id: linkId,
			run_id: run$1.run_id
		};
		const live = gate?.in_progress;
		const moved = live != null && typeof live.run_id === "number" && live.run_id !== run$1.run_id;
		if (receipt.code === "ATTEMPT_ALREADY_REPORTED" && gate && !moved) return {
			state: "recorded",
			link_id: linkId,
			status: gate.status,
			run_id: run$1.run_id
		};
		if (gate && live && moved) {
			if (depth < MAX_FOLLOW) return follow(gate, depth + 1);
			return {
				state: "in_progress",
				link_id: linkId,
				run_id: live.run_id ?? run$1.run_id,
				run_url: live.run_url ?? ""
			};
		}
		if (rebound) return {
			state: "superseded",
			link_id: linkId,
			run_id: receipt.run_id ?? run$1.run_id,
			reason: REBOUND_REASON
		};
	}
	if (receipt.code === "ATTEMPT_NOT_RECORDED") {
		const verdict = recordedVerdict((await api.gateStatus(issueId)).gates.find((g) => g.link_id === linkId));
		if (verdict) return {
			state: verdict,
			link_id: linkId,
			run_id: run$1.run_id
		};
	}
	return {
		state: "refused",
		link_id: linkId,
		code: receipt.code ?? "REFUSED",
		reason: receipt.reason ?? "the report was refused"
	};
}
/**
* Whether a gate-status gate may be a `ci_workflow` gate: its `gate_key` says
* so, or is absent or `unknown` (an older server), which counts as one, so a
* recorded fail is never dropped for want of a key (fail closed).
*/
function mayBeCiGate(gate) {
	return gate.gate_key === void 0 || gate.gate_key === "unknown" || gate.gate_key === "ci_workflow";
}
/** Transient codes for a whole poll that threw (see `TRANSIENT_CODES`). */
const POLL_TRANSIENT_CODES = [
	"GH_FAILED",
	"API_FAILED",
	"GATE_REGISTRY_UNAVAILABLE"
];
/** Consecutive whole polls that may fail transiently before wait gives up. */
const MAX_POLL_FAILURES = 5;
function transientCode(error) {
	if (!(error instanceof Error) || error.name !== "CiWorkflowError") return null;
	const code = error.code;
	return typeof code === "string" && POLL_TRANSIENT_CODES.includes(code) ? code : null;
}
/**
* The exit code for the last outcome of every tracked gate: 1 when any
* required gate ended fail, superseded or refused; else 2 when any is still
* in_progress; else 0. A gate in `advisory` (`required: false`) never makes
* it 1, as in `levr gates run` (F-008), but one still in_progress is 2.
*/
function waitExitCode(outcomes, advisory = /* @__PURE__ */ new Set()) {
	if (outcomes.some((o) => !advisory.has(o.link_id) && outcomeFails(o))) return 1;
	if (outcomes.some((o) => o.state === "in_progress")) return 2;
	return 0;
}
/**
* Poll until every gate in_progress at the first read has a verdict, or the
* timeout passes. Returns the exit code (see the module comment).
*/
async function waitForCiGates(deps, issueId, options) {
	const first = await deps.api.gateStatus(issueId);
	const tracked = new Set(first.gates.filter((g) => g.in_progress).map((g) => g.link_id));
	const advisory = new Set(first.gates.filter((g) => g.required === false).map((g) => g.link_id));
	const failedBefore = first.gates.filter((g) => !g.in_progress && !advisory.has(g.link_id) && mayBeCiGate(g)).flatMap((g) => {
		if (recordedVerdict(g) === "fail") {
			deps.out(`${g.link_id}: fail (recorded before this wait started)`);
			return [{
				state: "fail",
				link_id: g.link_id
			}];
		}
		if (recordedVerdict(g) === null && g.status !== "unconfigured") {
			deps.out(`${g.link_id}: ${g.status}, not passing and no run in_progress; run levr gates run`);
			return [{
				state: "refused",
				link_id: g.link_id,
				code: "NOT_RUN",
				reason: `the gate is ${g.status}: no passing verdict and no run in progress; run levr gates run`
			}];
		}
		return [];
	});
	if (tracked.size === 0) {
		deps.out("no gate is in_progress");
		const { cancelOrphans } = await orphanCanceller();
		await cancelOrphans(deps, first.orphaned_runs);
		return {
			exitCode: waitExitCode(failedBefore, advisory),
			outcomes: failedBefore
		};
	}
	const start = deps.now();
	const last = /* @__PURE__ */ new Map();
	const transient = /* @__PURE__ */ new Map();
	let pollFailures = 0;
	for (;;) {
		const pending = new Set([...tracked].filter((id) => {
			const o = last.get(id);
			return !o || o.state === "in_progress";
		}));
		let outcomes;
		try {
			outcomes = await options.check(deps, issueId, pending, transient);
			pollFailures = 0;
		} catch (error) {
			const code = transientCode(error);
			pollFailures++;
			if (!code || pollFailures >= MAX_POLL_FAILURES) throw error;
			deps.out(`poll failed: transient ${code} (${pollFailures}/${MAX_POLL_FAILURES} in a row); retrying: ${error instanceof Error ? error.message : String(error)}`);
			outcomes = [...pending].map((id) => last.get(id) ?? {
				state: "in_progress",
				link_id: id,
				run_id: 0,
				run_url: ""
			});
		}
		for (const o of outcomes) last.set(o.link_id, o);
		for (const id of pending) if (!outcomes.some((o) => o.link_id === id)) last.set(id, {
			state: "refused",
			link_id: id,
			code: "NO_ATTEMPT",
			reason: "the gate is no longer on the issue"
		});
		const all = [...tracked].map((id) => last.get(id) ?? {
			state: "refused",
			link_id: id,
			code: "NO_ATTEMPT",
			reason: "the gate is no longer on the issue"
		});
		const stillRunning = all.some((o) => o.state === "in_progress");
		const result = () => {
			const outcomes$1 = [...failedBefore, ...all];
			return {
				exitCode: waitExitCode(outcomes$1, advisory),
				outcomes: outcomes$1
			};
		};
		if (!stillRunning) return result();
		const remaining = options.timeoutMs - (deps.now() - start);
		if (remaining <= 0) {
			deps.out(`timeout: ${all.filter((o) => o.state === "in_progress").length} gate(s) still in_progress`);
			return result();
		}
		await deps.sleep(Math.min(options.pollMs ?? WAIT_POLL_INTERVAL_MS, remaining));
	}
}
async function orphanCanceller() {
	const { cancelOrphanedRuns } = await import("./ci-workflow-6nI_NrDN.js");
	return { cancelOrphans: cancelOrphanedRuns };
}
/** `levr gates wait` — see the module comment. */
async function gatesWaitHandler(flags, issue) {
	if (flags.verbose) this.logger.setVerbose(true);
	const out = (s) => this.process.stdout.write(`${s}\n`);
	if (!Number.isFinite(flags.timeout) || flags.timeout <= 0) {
		this.logger.error("--timeout must be a positive number of seconds.");
		this.process.exitCode = 1;
		return;
	}
	const { openGateSession, resolveIssueRef, sdkCiGateApi, gatesRunDeps } = await import("./runHandler-BuAjwlbV.js");
	const { checkIssueCiGates, CiWorkflowError } = await import("./ci-workflow-6nI_NrDN.js");
	const session = await openGateSession.call(this, flags["workspace-id"]);
	if (!session) return;
	const resolved = await resolveIssueRef.call(this, issue, session.workspaceId);
	if (!resolved) return;
	const deps = gatesRunDeps.ciDeps(sdkCiGateApi(session.refreshAuth), out);
	try {
		const result = await waitForCiGates(deps, resolved.issueId, {
			timeoutMs: flags.timeout * 1e3,
			check: checkIssueCiGates
		});
		this.process.exitCode = result.exitCode;
	} catch (error) {
		if (!(error instanceof CiWorkflowError)) throw error;
		this.logger.error(error.message);
		this.process.exitCode = 1;
	}
}
const gatesWaitCommand = buildCommand({
	docs: {
		brief: "Wait until every in_progress CI gate of an issue has a verdict",
		fullDescription: `Poll an issue's in_progress ci_workflow gates until each has a verdict.
Every poll reads gate status (never verify), checks each run with gh, files a
check-in or the final report, and cancels runs no attempt is bound to.

Exit code 0 when every in_progress gate ended pass, 1 when any required gate
ended fail or was refused (or a required CI gate already had a fail recorded
when the wait started, or has no pass and no run in_progress: re-issued, never
verified, or its begin failed), 2 when --timeout passed with a gate still in_progress.
An advisory gate (required: false) never exits 1, as in levr gates run.

Examples:
  levr gates wait ENG-50
  levr gates wait ENG-50 --timeout 7200`
	},
	parameters: {
		positional: {
			kind: "tuple",
			parameters: [{
				parse: String,
				brief: "Issue identifier (ENG-50) or UUID",
				placeholder: "issue",
				optional: false
			}]
		},
		flags: {
			"workspace-id": {
				kind: "parsed",
				parse: String,
				brief: "Workspace ID (see levr gates run --help)",
				placeholder: "uuid",
				optional: true
			},
			timeout: {
				kind: "parsed",
				parse: Number,
				brief: `Seconds to wait before exiting 2 (default ${DEFAULT_WAIT_TIMEOUT_SECONDS})`,
				placeholder: "seconds",
				default: String(DEFAULT_WAIT_TIMEOUT_SECONDS)
			},
			verbose: {
				kind: "boolean",
				default: false,
				brief: "Show detailed output"
			}
		},
		aliases: {
			w: "workspace-id",
			v: "verbose"
		}
	},
	func: gatesWaitHandler
});

//#endregion
export { DEFAULT_WAIT_TIMEOUT_SECONDS, GATE_WAIVED_REASON, WAIT_POLL_INTERVAL_MS, gatesWaitCommand, gatesWaitHandler, isWaivedOutcome, outcomeFails, recordedVerdict, settleReceipt, waitExitCode, waitForCiGates };