import "./gate-op-CwdeSCdh.js";
import { executeInspect } from "./inspect-BWJwwaaR.js";
import { isWaivedOutcome, waitExitCode, waitForCiGates } from "./wait-DmmSuPFg.js";
import "./package-CAXYc0a2.js";
import { client, configureClient } from "./sdk-client-BG1UYFUO.js";
import "./token-refresh-Bag3wO7U.js";
import "./env-6ZPhkPlx.js";
import { resolveToken } from "./resolve-token-BB6cPCPo.js";
import "./workspace-store-BPGBUUHp.js";
import { resolveWorkspaceFor } from "./resolve-workspace-DmvmMPG9.js";
import "./dist-DuoOPwRu.js";
import "./dist-TcQWIRxq.js";
import { CiWorkflowError, assertMovedHeadPushed, cancelOrphanedRuns, checkIssueCiGates, describeOutcome, headMovedError, headMovedFrom, productionDeps, rerunInProgress, retireMovedRun, runCiWorkflowOp } from "./ci-workflow-DqorA7Sl.js";
import { existsSync } from "node:fs";
import { constants as constants$1 } from "node:os";
import { spawnSync } from "node:child_process";

//#region ../sdk-public/dist/gen/issue/functions.js
/** GET /v1/issue */
const issueFindAllV1 = (options) => {
	return (options?.client ?? client).get({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/issue",
		...options
	});
};

//#endregion
//#region ../sdk-public/dist/gen/issue-gate-verification/functions.js
/** GET /v1/issue/{id}/gate-status */
const issueGateVerificationGateStatusV1 = (options) => {
	return (options?.client ?? client).get({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/issue/{id}/gate-status",
		...options
	});
};
/** POST /v1/issue/{id}/verify-gates */
const issueGateVerificationVerifyGatesV1 = (options) => {
	return (options?.client ?? client).post({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/issue/{id}/verify-gates",
		...options
	});
};
/** POST /v1/issue/{id}/gate-results */
const issueGateVerificationReportGateResultsV1 = (options) => {
	return (options?.client ?? client).post({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/issue/{id}/gate-results",
		...options
	});
};
/** POST /v1/issue/{id}/gate-claims */
const issueGateVerificationClaimGateAttemptV1 = (options) => {
	return (options?.client ?? client).post({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/issue/{id}/gate-claims",
		...options
	});
};
/** POST /v1/issue/{id}/gate-claims/release */
const issueGateVerificationReleaseGateClaimV1 = (options) => {
	return (options?.client ?? client).post({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/issue/{id}/gate-claims/release",
		...options
	});
};

//#endregion
//#region src/commands/gates/gate-runner.ts
/**
* ENG-5967 F — run a deliverable's gate `local_commands` and build the
* `report_gate_results` payload from RAW facts.
*
* The contract with the server (`POST /v1/issue/:id/gate-results`, the same
* one the `report_gate_results` MCP tool takes):
*
*  - each `local_commands[]` entry is run EXACTLY as returned, through
*    `/bin/bash -c` (`chooseShell`), from the current directory — no rewriting and no
*    splitting. The server decided what to run; this reports what happened.
*    `levr gates run` prints each command first; there is no local
*    allowlist — the server validates every command it hands out
*    (`validateGateCommand`, review R3-01) and returns one that fails as a
*    verification error;
*  - one result per command, carrying its `link_id`, `gate_type`, `step_id`
*    and `rule_hash`, and ONE raw step: the command, its exit code and the
*    last `GATE_STEP_TAIL_LIMIT` chars of stdout and stderr. A compound
*    command (`cd <ws> && yarn test:unit …`) stays one step: the server
*    judges it per top-level command (review R2-01), so reporting it whole
*    is as strict as the MCP executor's split;
*  - `status` is only the exit code's opinion. The server re-derives every
*    verdict from the steps (a test runner by its exit code and output, an
*    L4 judge by the verdict it stated), which is why the output must be the
*    command's own — a terminal proxy that rewrites it (RTK's `PASS (8)
*    FAIL (0)`) hides the signals the server reads. Spawning the commands
*    from this process means no proxy ever sees them.
*
* The qinetic-mcp executor used to split `&&` chains and rewrite paths for
* the Levr monorepo — the opposite of "exactly as returned" — and was
* retired (ENG-6175). The CLI reports each command whole.
*
* An INSPECT op (ENG-6179) is the one exception to "spawn it": its display
* command is `npx '@levr-one/cli@<spec>' gates inspect '<op json>'`, and
* spawning that would run whatever CLI version npm resolves for the pin,
* which may not have `gates inspect` at all. This CLI has it, so an inspect
* op runs IN PROCESS (`inspectOpOf` → `executeInspect`, through
* `@levr/shared`'s `GateOpSchema`, which the bundle inlines). The step
* still reports the command exactly as issued, with this run's exit code
* and output, so the server judges it the same way.
*/
/** The server's `GATE_STEP_TAIL_LIMIT` (`@levr/shared`), in chars. */
const GATE_STEP_TAIL_LIMIT = 4e3;
/** How long one command may run before it is killed (15 min). */
const GATE_COMMAND_TIMEOUT_MS = 900 * 1e3;
/**
* How long an L4 semantic judge may run (3 min) — ENG-4469.
*
* The L4 templates used to carry their own `timeout 120`, which bounded the
* judge on Linux and broke it on stock macOS (no GNU `timeout`). With the
* wrapper gone, the runner holds the budget, as qinetic-mcp's executor does
* with the same 180s. A hung judge (agy waiting on a prompt that never
* renders) would otherwise hold `levr gates run` for the full 15 minutes.
*/
const GATE_SEMANTIC_TIMEOUT_MS = 180 * 1e3;
/** The kill budget for one command: semantic judges get the shorter one. */
function commandTimeoutMs(command) {
	return command.technique === "semantic" ? GATE_SEMANTIC_TIMEOUT_MS : GATE_COMMAND_TIMEOUT_MS;
}
/** Keep the END of a stream — where runner summaries and verdicts are. */
function tail(value, limit = GATE_STEP_TAIL_LIMIT) {
	const s = value ?? "";
	return s.length <= limit ? s : s.slice(-limit);
}
/**
* No POSIX shell to run gate commands in — ENG-5967 F-020. Thrown by
* `chooseShell`; `levr gates run` turns it into a refusal before anything
* runs or is reported.
*/
var NoPosixShellError = class extends Error {
	constructor(platform) {
		super(platform === "win32" ? "Gate commands are bash, and no `bash` or `sh` was found on PATH. Install Git for Windows (Git Bash — https://git-scm.com/download/win) or run levr inside WSL, then re-run. Nothing was run or reported." : "Gate commands are bash, and neither /bin/bash nor /bin/sh exists on this machine. Install bash, then re-run. Nothing was run or reported.");
		this.name = "NoPosixShellError";
	}
};
/**
* The shell a gate command runs in — ENG-5967 F-020.
*
* Gate commands are written for, and run by the qinetic-mcp executor with,
* `/bin/bash` (`execSync(…, { shell: '/bin/bash' })`), and some use bash-only
* syntax (`${#v}`, arrays, `shopt`, `[[ ]]`). So:
*
*  - POSIX (`process.platform !== 'win32'`): `/bin/bash -c` when it exists,
*    else `/bin/sh -c` (a minimal image without bash; a bash-only command
*    then fails loudly with a syntax error, never silently passes);
*  - Windows: `bash -c` from PATH (Git Bash, WSL), else `sh -c` from PATH.
*
* With NEITHER, `NoPosixShellError` — never `cmd.exe`. cmd has no POSIX
* semantics at all (`&&` aside, quoting, `$(…)`, `test`, pipes into `grep`
* all differ), so a gate "run" there reports failures that say nothing about
* the code; refusing, and naming what to install, is the honest answer.
*
* `has` answers whether a shell is available — an absolute path is checked
* on disk, a bare name by trying to run it. Injectable for tests.
*/
function chooseShell(platform = process.platform, has = shellExists) {
	const file = (platform === "win32" ? ["bash", "sh"] : ["/bin/bash", "/bin/sh"]).find((c) => has(c));
	if (!file) throw new NoPosixShellError(platform);
	return {
		file,
		args: (c) => ["-c", c]
	};
}
function shellExists(shell) {
	if (shell.startsWith("/")) return existsSync(shell);
	return spawnSync(shell, ["-c", "exit 0"], { stdio: "ignore" }).status === 0;
}
/**
* Run one command with the chosen shell (`chooseShell`), synchronously, in
* the current directory. A command that was killed (a signal, our timeout,
* ENOBUFS) or never started reports 128 + the signal number, else 126, and
* says why at the END of stderr, where the reported tail keeps it — never 0
* and never 1. A 1 reads as "grep matched nothing" on the server, and Node
* can report ENOBUFS with a numeric status (ENG-5106 L1 review round 4
* F-010/F-011).
*/
const runInShell = (command, timeoutMs = GATE_COMMAND_TIMEOUT_MS) => {
	const shell = chooseShell();
	const r = spawnSync(shell.file, shell.args(command), {
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
		timeout: timeoutMs
	});
	const stderr = (r.stderr ?? "") + (r.error ? `\n[runner] ${r.error.message}` : "") + (r.signal ? `\n[runner] killed by ${r.signal}` : "");
	const killed = r.error !== void 0 || r.signal !== null;
	const signalNumber = r.signal ? constants$1.signals[r.signal] : void 0;
	return {
		exitCode: killed ? typeof signalNumber === "number" ? 128 + signalNumber : 126 : r.status ?? 126,
		stdout: r.stdout ?? "",
		stderr
	};
};
/** The report entry for one command and what running it produced. */
function toReportResult(command, outcome) {
	const step = {
		command: command.command,
		exit_code: outcome.exitCode,
		stdout_tail: tail(outcome.stdout),
		stderr_tail: tail(outcome.stderr),
		...command.step_id ? { step_id: command.step_id } : {}
	};
	return {
		gate_type: command.gate_type,
		link_id: command.link_id,
		status: outcome.exitCode === 0 ? "pass" : "fail",
		output: tail(`${outcome.stdout}${outcome.stderr}`),
		...command.expected !== void 0 ? { expected: command.expected } : {},
		...command.step_id ? { step_id: command.step_id } : {},
		...command.rule_hash ? { rule_hash: command.rule_hash } : {},
		steps: [step]
	};
}
/**
* The display form the server renders for an inspect op:
* `npx '@levr-one/cli@<spec>' gates inspect '<json>'` (POSIX quoting, where a
* `'` inside is written `'\''`). Also accepts a bare `levr gates inspect`.
*/
const INSPECT_DISPLAY_RE = /^\s*(?:npx(?:\s+--?[A-Za-z][\w-]*)*\s+(?:'@levr-one\/cli(?:@[^']*)?'|@levr-one\/cli(?:@\S*)?)|levr)\s+gates\s+inspect\s+'((?:[^']|'\\'')*)'\s*$/;
/**
* The inspect op JSON a local command carries, or `null` when it is not an
* inspect op. The envelope's `op` is authoritative; the display string is
* parsed only when the envelope is absent (an older server).
*/
function inspectOpOf(command) {
	const op = command.op?.op;
	if (op && typeof op === "object") return op.op === "inspect" ? JSON.stringify(op) : null;
	const match = INSPECT_DISPLAY_RE.exec(command.command);
	if (!match) return null;
	return (match[1] ?? "").replace(/'\\''/g, "'");
}
/**
* The display form the server renders for a `ci_workflow` op (ENG-8389):
* `npx '@levr-one/cli@<spec>' gates ci-run '<json>'`, or a bare
* `levr gates ci-run '<json>'`.
*/
const CI_RUN_DISPLAY_RE = /^\s*(?:npx(?:\s+--?[A-Za-z][\w-]*)*\s+(?:'@levr-one\/cli(?:@[^']*)?'|@levr-one\/cli(?:@\S*)?)|levr)\s+gates\s+ci-run\s+'((?:[^']|'\\'')*)'\s*$/;
/**
* The `ci_workflow` op a local command carries, or `null` when it is not
* one (ENG-8389). The envelope's `op` is authoritative; the display string
* is parsed only when the envelope is absent. A `ci_workflow` op is run by
* the in-process driver (`runCiWorkflowOp`), never spawned: its display
* command would run whatever CLI npm resolves for the pin.
*/
function ciWorkflowOpOf(command) {
	const op = command.op?.op;
	if (op && typeof op === "object") return op.op === "ci_workflow" ? op : null;
	const match = CI_RUN_DISPLAY_RE.exec(command.command);
	if (!match) return null;
	try {
		const parsed = JSON.parse((match[1] ?? "").replace(/'\\''/g, "'"));
		return parsed && typeof parsed === "object" && parsed.op === "ci_workflow" ? parsed : null;
	} catch {
		return null;
	}
}
/**
* Where a command runs: inspect and ci_workflow ops in this process,
* everything else in the shell `chooseShell` picks. Shown by `--dry-run` so
* a reader knows which printed `npx …` lines never spawn anything.
*/
function runsWhere(command) {
	return inspectOpOf(command) === null && ciWorkflowOpOf(command) === null ? "shell" : "in-process";
}
/**
* The server's approval for a command (`server_approved`, `confirm`,
* `denied`) and why, from the op envelope; `undefined` from an older server.
* Display only: nothing here asks for a confirmation yet (that is D10,
* ENG-6183), so a `confirm` command still runs.
*/
function approvalOf(command) {
	const approval = command.op?.["approval"];
	if (typeof approval !== "string") return void 0;
	const basis = command.op?.["approval_basis"];
	return typeof basis === "string" ? {
		approval,
		approval_basis: basis
	} : { approval };
}
/**
* True when at least one command must be spawned in a shell (anything that
* is not an inspect or ci_workflow op), so a missing shell matters.
*/
function needsShell(commands) {
	return commands.some((command) => runsWhere(command) === "shell");
}
/**
* Run every command, in order, and build the `results[]` payload.
* `onBefore` is called BEFORE each command runs (to print it), `onEach`
* after, with its result.
*/
function runLocalCommands(commands, run = runInShell, onEach, onBefore, inspect = executeInspect) {
	const ci = commands.find((command) => ciWorkflowOpOf(command) !== null);
	if (ci) throw new Error(`ci_workflow gate ${ci.link_id} was passed to runLocalCommands; route it to runCiWorkflowOp`);
	return commands.map((command, index) => {
		onBefore?.(command, index);
		const opJson = inspectOpOf(command);
		const result = toReportResult(command, opJson !== null ? inspect(opJson) : run(command.command, commandTimeoutMs(command)));
		onEach?.(command, result);
		return result;
	});
}

//#endregion
//#region src/commands/gates/ci-oidc.ts
/**
* GitHub Actions OIDC for `levr gates run --ci` (ENG-6177).
*
* The workflow needs `permissions: id-token: write` (documented with the
* pin in D13). When the runner env vars are absent, the CLI still declares
* CI and the server records `unverified` — it never invents a token.
*
* `fail_retry`: a report or verify that answers `OIDC_JWKS_UNAVAILABLE`
* (503) is retried twice with backoff, then the command exits non-zero.
* Nothing was recorded for those attempts.
*
* ENG-5987 review H7: the token is minted for ONE workspace
* (`levr:<workspace_id>`, matching the server's `ciOidcAudience`), is
* requested fresh right before each verify and report (an Actions token lives
* minutes, and a long suite outlived the one fetched at start-up), and the
* request is bounded by a timeout so a hung token endpoint cannot hang CI.
* The run's commit (`GITHUB_SHA`) is sent as `commit_sha`, which the server
* now requires before it will stamp `oidc_verified`.
*/
const CI_OIDC_HEADER = "X-Levr-CI-OIDC";
const CI_DECLARED_HEADER = "X-Levr-CI-Declared";
const OIDC_JWKS_UNAVAILABLE = "OIDC_JWKS_UNAVAILABLE";
const RETRY_DELAYS_MS = [250, 750];
const TOKEN_REQUEST_TIMEOUT_MS = 1e4;
const COMMIT_SHA = /^[0-9a-f]{40}$/i;
/** The audience the server expects — `levr:<workspace_id>`. */
function ciOidcAudience(workspaceId) {
	return `levr:${workspaceId}`;
}
/** The commit this Actions run checked out, when the runner says so. */
function ciCommitSha(env = process.env) {
	const sha = env["GITHUB_SHA"]?.trim();
	return sha && COMMIT_SHA.test(sha) ? sha : void 0;
}
function actionsOidcEnvFrom(env = process.env) {
	return {
		ACTIONS_ID_TOKEN_REQUEST_URL: env["ACTIONS_ID_TOKEN_REQUEST_URL"],
		ACTIONS_ID_TOKEN_REQUEST_TOKEN: env["ACTIONS_ID_TOKEN_REQUEST_TOKEN"]
	};
}
/**
* Request an Actions OIDC token for `audience`. Returns null when the runner
* did not expose the env vars, the request failed, or it did not answer
* within `timeoutMs` — the caller still sends the declaration header, and
* the server records `unverified`.
*/
async function requestActionsOidcToken(audience, env = actionsOidcEnvFrom(), fetchImpl = globalThis.fetch, timeoutMs = TOKEN_REQUEST_TIMEOUT_MS) {
	const url = env.ACTIONS_ID_TOKEN_REQUEST_URL;
	const requestToken = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
	if (!url || !requestToken) return null;
	let endpoint;
	try {
		endpoint = new URL(url);
	} catch {
		return null;
	}
	endpoint.searchParams.set("audience", audience);
	try {
		const response = await fetchImpl(endpoint, {
			headers: { Authorization: `bearer ${requestToken}` },
			signal: AbortSignal.timeout(timeoutMs)
		});
		if (!response.ok) return null;
		const body = await response.json();
		return typeof body.value === "string" && body.value.length > 0 ? body.value : null;
	} catch {
		return null;
	}
}
/** Headers for verify and report. Declaration is `1` whenever `--ci` is set. */
function ciRequestHeaders(token) {
	const headers = { [CI_DECLARED_HEADER]: "1" };
	if (token) headers[CI_OIDC_HEADER] = token;
	return headers;
}
function isOidcJwksUnavailable(result) {
	if (result.response?.status !== 503) return false;
	return JSON.stringify(result.error ?? "").includes(OIDC_JWKS_UNAVAILABLE);
}
/**
* Run `fn` and, on `OIDC_JWKS_UNAVAILABLE`, retry twice. Any other result
* is returned as-is. `fail_retry(2)`.
*/
async function withOidcJwksRetry(fn, sleep = delay) {
	let result = await fn();
	for (const wait of RETRY_DELAYS_MS) {
		if (!isOidcJwksUnavailable(result)) return result;
		await sleep(wait);
		result = await fn();
	}
	return result;
}
function delay(ms) {
	return new Promise((resolve) => {
		setTimeout(resolve, ms);
	});
}

//#endregion
//#region src/commands/gates/ci-workflow-api.ts
/** The server's words for a failed call, for an error line. */
function describeApiError(result) {
	const status = result.response?.status;
	const body = result.error;
	const message = typeof body === "string" ? body : typeof body?.message === "string" ? body.message : JSON.stringify(body ?? null);
	return `${status !== void 0 ? `HTTP ${status}: ` : ""}${message}`.slice(0, 300);
}
function errorCode(result) {
	const body = result.error;
	return body && typeof body === "object" && typeof body.code === "string" ? body.code : null;
}
/**
* Run one SDK call. A rejected promise (a network failure: the public SDK
* runtime does not catch fetch rejections, so it arrives as a raw TypeError)
* becomes `API_FAILED`, the transient code every caller already retries
* (ENG-13802 F-006). A `CiWorkflowError` passes through unchanged.
* `beforeCall` (the credential refresh, F-027) runs first; a refresh that
* throws is `API_FAILED` too, so the poll retries it.
*/
async function sdkCall(op, call, beforeCall) {
	try {
		await beforeCall?.();
		return await call();
	} catch (error) {
		if (error instanceof CiWorkflowError) throw error;
		throw new CiWorkflowError("API_FAILED", `fail_closed: ${op} request failed (${(error instanceof Error ? error.message : String(error)).slice(0, 300)})`);
	}
}
/** Build the adapter from the SDK functions. */
function ciGateApiFrom(sdk, options = {}) {
	const { beforeCall } = options;
	const releaseFn = sdk.issueGateVerificationReleaseGateClaimV1;
	return {
		async gateStatus(issueId) {
			const r = await sdkCall("gate-status", () => sdk.issueGateVerificationGateStatusV1({ path: { id: issueId } }), beforeCall);
			if (r.error !== void 0 || !r.data) throw new CiWorkflowError("API_FAILED", `fail_closed: gate-status failed (${describeApiError(r)})`);
			const data = r.data;
			if (!Array.isArray(data.gates)) throw new CiWorkflowError("API_FAILED", "fail_closed: gate-status returned no gates array");
			return {
				...data.issue_id ? { issue_id: data.issue_id } : {},
				gates: data.gates,
				orphaned_runs: Array.isArray(data.orphaned_runs) ? data.orphaned_runs : []
			};
		},
		async claimGateAttempt(issueId, body) {
			const r = await sdkCall("gate-claims", () => sdk.issueGateVerificationClaimGateAttemptV1({
				path: { id: issueId },
				body
			}), beforeCall);
			if (r.error !== void 0) return {
				ok: false,
				code: errorCode(r) ?? `HTTP_${r.response?.status ?? "unknown"}`,
				message: describeApiError(r)
			};
			const token = r.data?.claim_token;
			if (typeof token !== "string" || token.length === 0) return {
				ok: false,
				code: "NO_CLAIM_TOKEN",
				message: "gate-claims returned no claim_token"
			};
			return {
				ok: true,
				claim_token: token
			};
		},
		async reportCiRun(issueId, entry) {
			const r = await sdkCall("gate-results", () => sdk.issueGateVerificationReportGateResultsV1({
				path: { id: issueId },
				body: { results: [entry] }
			}), beforeCall);
			if (r.error !== void 0 || !r.data) throw new CiWorkflowError("API_FAILED", `fail_closed: gate-results failed (${describeApiError(r)})`);
			return r.data;
		},
		...releaseFn ? { async releaseGateClaim(issueId, body) {
			const r = await sdkCall("gate-claims/release", () => releaseFn({
				path: { id: issueId },
				body
			}), beforeCall);
			if (r.error !== void 0) return {
				ok: false,
				code: errorCode(r) ?? `HTTP_${r.response?.status ?? "unknown"}`,
				message: describeApiError(r)
			};
			return { ok: true };
		} } : {}
	};
}

//#endregion
//#region src/commands/gates/runHandler.ts
/** The server's own words for a failed SDK call, for an error line. */
function describeSdkError(error) {
	if (typeof error === "string") return error.length > 200 ? `${error.slice(0, 200)}…` : error;
	if (!error || typeof error !== "object") return "request failed";
	const e = error;
	const message = Array.isArray(e.message) ? e.message.map(String).join("; ") : typeof e.message === "string" ? e.message : typeof e.error === "string" ? e.error : "";
	const text = [typeof e.statusCode === "number" ? `HTTP ${e.statusCode}` : "", message].filter(Boolean).join(": ") || "request failed";
	return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}
/** ENG-6070 review R5 M3 — dead gates are named, with their remedy. */
function printDeadGates(out, dead) {
	for (const d of dead ?? []) out(`  DEAD ${d.test_name ? `"${d.test_name}"` : d.link_id}${d.required === false ? " (advisory)" : ""}: ${d.reason === "test_deleted" ? "its test was deleted" : "the gate was removed"}${d.remedy ? ` — ${d.remedy}` : ""}`);
}
/**
* Gate statuses that are not a failure while a CI run is still going: passed
* (`pass`, or `not_applicable`, an exemption the server's `all_pass` counts
* as passed by leaving it out of the denominator) or `in_progress`.
*/
const SETTLED_UNDER_BACKGROUND = [
	"pass",
	"not_applicable",
	"waived",
	"unconfigured",
	"in_progress"
];
/** Gate statuses that count as settled without --background. */
const SETTLED = [
	"pass",
	"not_applicable",
	"unconfigured",
	"waived"
];
/**
* The per-gate exit-code rule both `exitCodeOf` under --background and a
* dry run use (A-006): 1 with a required dead gate or no listed gate; else 0
* only when every listed gate is `pass` or `not_applicable` — or, under
* --background only, `in_progress`. Any other status (`fail`, `error`,
* `unknown`, …) is 1.
*/
function settledGatesExitCode(summary, options = {}) {
	if ((summary.dead_gates ?? []).some((d) => d.required !== false)) return 1;
	const gates = summary.gates ?? [];
	if (gates.length === 0) return 1;
	const settled = options.background === true ? SETTLED_UNDER_BACKGROUND : SETTLED;
	const advisory = options.advisory ?? /* @__PURE__ */ new Set();
	return gates.every((g) => settled.includes(String(g.status)) || g.link_id !== void 0 && advisory.has(g.link_id)) ? 0 : 1;
}
/**
* ENG-6070 review R5 M3 — exit 0 only on `all_pass` with no REQUIRED dead
* gate (an older server's summary can still count a dead gate's old pass).
*
* ENG-8389 — `in_progress` counts as success ONLY under `--background`. Then
* the exit code is 0 only when no gate failed and every gate that has not
* passed (`pass`, or the exemption `not_applicable` that `all_pass` already
* counts as passed) is in_progress (its CI run still going). Without that flag an
* in_progress summary is never 0: a plain `gates run` waits for the runs.
*/
function exitCodeOf(summary, options = {}) {
	if ((summary.dead_gates ?? []).some((d) => d.required !== false)) return 1;
	if (options.background === true) return settledGatesExitCode(summary, {
		background: true,
		...options.advisory ? { advisory: options.advisory } : {}
	});
	if (summary.status !== "all_pass") return 1;
	return (summary.gates ?? []).some((g) => g.status === "in_progress") ? 1 : 0;
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** How long a plain (foreground) `gates run` waits for its CI runs. */
const FOREGROUND_CI_WAIT_MS = 360 * 60 * 1e3;
/**
* Seams for tests: the shell runner (production: `chooseShell`'s bash), the
* in-process inspect runner (ENG-6180 review C1), the shell resolution
* checked BEFORE anything runs (F-020), and (ENG-8389) the ci_workflow
* driver's `gh`/`git` executor, sleeper and clock.
*/
const gatesRunDeps = {
	run: runInShell,
	inspect: (opJson) => executeInspect(opJson),
	resolveShell: () => chooseShell(),
	ciDeps: productionDeps
};
/**
* ENG-8389 — `GET gate-status`, `POST gate-claims` and `POST gate-results`
* over the public SDK, for the ci_workflow driver.
*/
function sdkCiGateApi(beforeCall) {
	return ciGateApiFrom({
		issueGateVerificationGateStatusV1: (o) => issueGateVerificationGateStatusV1(o),
		issueGateVerificationClaimGateAttemptV1: (o) => issueGateVerificationClaimGateAttemptV1(o),
		issueGateVerificationReportGateResultsV1: (o) => issueGateVerificationReportGateResultsV1(o),
		issueGateVerificationReleaseGateClaimV1: (o) => issueGateVerificationReleaseGateClaimV1(o)
	}, beforeCall ? { beforeCall } : {});
}
/**
* Authenticate, configure the SDK and resolve the workspace: the start of
* every gates command that talks to the server. `afterConfigure` runs right
* after the SDK is configured, before any request. Null (error logged, exit
* code 1) when either fails.
*
* `refreshAuth` (F-027, ENG-13943) re-resolves a stored login before a call:
* `resolveToken` re-reads the credentials file and refreshes the access token
* when it is within 5 minutes of expiry. The new token goes into the same
* `auth` object the SDK's `auth: () => auth.token` callback reads, so the
* workspace and CI headers set on the client stay as they are. A LEVR_TOKEN
* from the environment is never refreshed. Concurrent calls share one
* refresh, so a rotating refresh token is never spent twice.
*/
async function openGateSession(workspaceFlag, afterConfigure) {
	let auth;
	try {
		auth = await resolveToken();
	} catch (err) {
		this.logger.error(err instanceof Error ? err.message : "Authentication failed.");
		this.process.exitCode = 1;
		return null;
	}
	configureClient(auth);
	afterConfigure?.();
	const session = auth;
	let refreshing = null;
	const refreshAuth = () => {
		if (session.source === "env") return Promise.resolve();
		refreshing ??= (async () => {
			try {
				session.token = (await resolveToken()).token;
			} finally {
				refreshing = null;
			}
		})();
		return refreshing;
	};
	try {
		const ws = await resolveWorkspaceFor(auth, workspaceFlag);
		if (!ws) return { refreshAuth };
		client.setConfig({
			...client.getConfig(),
			workspaceId: ws.workspaceId
		});
		return {
			workspaceId: ws.workspaceId,
			refreshAuth
		};
	} catch (err) {
		this.logger.error(err instanceof Error ? err.message : "Workspace resolution failed.");
		this.process.exitCode = 1;
		return null;
	}
}
/**
* An identifier (ENG-50) or a UUID to the issue's UUID and workspace. Null
* (error logged, exit code 1) when it is not found.
*/
async function resolveIssueRef(issue, workspaceId) {
	if (UUID_RE.test(issue)) return {
		issueId: issue,
		...workspaceId ? { workspaceId } : {}
	};
	const found = await issueFindAllV1({ query: {
		"filter.identifier": [`$eq:${issue}`],
		limit: 1
	} });
	const row = found.data?.data?.[0];
	if (found.error || !row) {
		const where = workspaceId ? `workspace ${workspaceId}` : "the token's workspace";
		this.logger.error(found.error ? `Could not look up issue ${issue} in ${where} (${describeSdkError(found.error)}).` : `Issue ${issue} not found in ${where}.`);
		this.process.exitCode = 1;
		return null;
	}
	const ws = workspaceId ?? row.workspace_id;
	return {
		issueId: row.id,
		...ws ? { workspaceId: ws } : {}
	};
}
/**
* `levr gates run <issue>` — ENG-5967 F. Verify the deliverable's gates, run
* each `local_commands` entry exactly as returned, report the raw facts, and
* list any guided gates (which a person or agent performs and reports with
* `report_gate_results` step_results — this command never reports them).
*
* ENG-5967 F-008 — the commands come from the server, so nothing runs unseen:
*  - every command is printed BEFORE it runs (to stderr under `--json`, so
*    the JSON on stdout stays parseable);
*  - `--dry-run` lists the commands and the report entries they would
*    produce, and runs NOTHING.
* There is no local allowlist (user decision 2026-09-25, review R3-01): the
* SERVER validates every local command it renders (`validateGateCommand`)
* and returns one that fails as a verification error, never as a command.
*
* ENG-8389 — `local_commands` are split in two. (Guided gates are not
* local commands and have no op: `manual_tasks` are listed for a person or
* agent to perform, never run by this command, with or without a flag.) Every entry whose op is
* `ci_workflow` is routed to `runCiWorkflowOp` (the GitHub Actions driver,
* in this process); its display string is never executed and it is never
* passed to `runLocalCommands`. The remaining entries (shell and inspect
* ops) go to `runLocalCommands`, run FIRST, to completion, in the
* foreground, and are reported before any CI gate is dispatched — with or
* without `--background`. Then each ci_workflow gate is dispatched or found
* and its begin report filed. Under `--background` the command returns
* there, leaving those gates in_progress; without it, it waits for every
* in_progress gate as `gates wait` does. `--rerun` dispatches a new run for
* every ci_workflow gate, including one already in_progress (which verify
* hands no command for, so it is read from `GET gate-status`).
*
* Exit code: 0 when the server's summary after the report is `all_pass`
* (or, with nothing to run, already all_pass); 1 otherwise, so a CI step can
* gate on it. Under `--background` the exit code is the per-gate rule alone
* (DEC-2953): 0 only when no gate failed and every remaining gate is
* in_progress or passing, whatever the summary status says.
*/
async function gatesRunHandler(flags, issue) {
	if (flags.verbose) this.logger.setVerbose(true);
	const out = (s) => this.process.stdout.write(`${s}\n`);
	const setCiHeaders = (oidc) => {
		const current = client.getConfig();
		client.setConfig({
			...current,
			headers: {
				...current.headers,
				...ciRequestHeaders(oidc)
			}
		});
	};
	const session = await openGateSession.call(this, flags["workspace-id"], () => {
		if (flags.ci) setCiHeaders(null);
	});
	if (!session) return;
	const resolved = await resolveIssueRef.call(this, issue, session.workspaceId);
	if (!resolved) return;
	const issueId = resolved.issueId;
	let workspaceId = resolved.workspaceId;
	const commitSha = flags.ci ? ciCommitSha() : void 0;
	const refreshCiToken = async () => {
		await session.refreshAuth();
		if (!flags.ci) return;
		if (!workspaceId) workspaceId = (await issueFindAllV1({ query: {
			"filter.id": [`$eq:${issueId}`],
			limit: 1
		} })).data?.data?.[0]?.workspace_id;
		setCiHeaders(workspaceId ? await requestActionsOidcToken(ciOidcAudience(workspaceId)) : null);
	};
	const ciBody = commitSha ? { commit_sha: commitSha } : {};
	const verifyBody = flags["dry-run"] === true ? {
		...ciBody,
		intent: "check"
	} : ciBody;
	await refreshCiToken();
	const verified = await withOidcJwksRetry(() => issueGateVerificationVerifyGatesV1({
		path: { id: issueId },
		...commitSha || flags["dry-run"] === true ? { body: verifyBody } : {}
	}));
	if (verified.error) {
		this.logger.error(`verify-gates failed (${String(verified.response?.status ?? "unknown")}): ${JSON.stringify(verified.error)}`);
		this.process.exitCode = 1;
		return;
	}
	const summary = verified.data;
	const allCommands = summary.local_commands ?? [];
	const ciCommands = allCommands.filter((c) => ciWorkflowOpOf(c) !== null);
	const commands = allCommands.filter((c) => ciWorkflowOpOf(c) === null);
	const tasks = summary.manual_tasks ?? [];
	const label = summary.deliverable ?? issue;
	const background = flags.background === true;
	const inProgressAtVerify = (summary.gates ?? []).some((g) => g.status === "in_progress");
	const followInProgress = inProgressAtVerify && (!background || flags.rerun === true);
	const withAdvisory = async (judged, rule) => {
		const code = rule();
		if (code === 0) return code;
		if (rule(new Set((judged.gates ?? []).flatMap((g) => g.link_id ? [g.link_id] : []))) !== 0) return code;
		let advisory$1;
		try {
			const status = await sdkCiGateApi(refreshCiToken).gateStatus(issueId);
			advisory$1 = new Set(status.gates.filter((g) => g.required === false).map((g) => g.link_id));
		} catch (error) {
			if (!(error instanceof CiWorkflowError)) throw error;
			this.logger.error(error.message);
			return code;
		}
		return advisory$1.size === 0 ? code : rule(advisory$1);
	};
	const movedRefusals = [];
	const movedOutcomes = () => movedRefusals.map((r) => ({
		state: "refused",
		...r.link_id ? { link_id: r.link_id } : {},
		code: r.code,
		reason: r.message
	}));
	const movedExitCode = async (judged) => {
		const movedAdvisory = new Set(movedRefusals.flatMap((r) => r.link_id && r.required === false ? [r.link_id] : []));
		if (movedRefusals.some((r) => !r.link_id || r.required !== false)) return 1;
		return withAdvisory(judged, (advisory$1) => settledGatesExitCode(judged, {
			background,
			advisory: new Set([...advisory$1 ?? [], ...movedAdvisory])
		}));
	};
	if (inProgressAtVerify && flags.rerun !== true && !flags["dry-run"]) {
		try {
			const status = await sdkCiGateApi(refreshCiToken).gateStatus(issueId);
			const headDeps = gatesRunDeps.ciDeps(sdkCiGateApi(refreshCiToken), (line$1) => this.process.stderr.write(`${line$1}\n`));
			for (const gate of status.gates) {
				if (!gate.in_progress) continue;
				const moved = await headMovedFrom(headDeps, gate);
				if (moved) {
					const error = headMovedError(issueId, gate, moved);
					movedRefusals.push({
						link_id: gate.link_id,
						required: gate.required !== false,
						code: error.code,
						message: error.message
					});
				}
			}
		} catch (error) {
			if (!(error instanceof CiWorkflowError)) throw error;
			movedRefusals.push({
				code: error.code,
				message: error.message
			});
		}
		if (movedRefusals.length > 0 && commands.length === 0) {
			for (const r of movedRefusals) this.logger.error(r.message);
			const code = await movedExitCode(summary);
			this.process.exitCode = code;
			if (flags.json) out(JSON.stringify({
				verify: summary,
				ci: { outcomes: movedOutcomes() },
				exit_code: code
			}, null, 2));
			else printManualTasks(out, tasks);
			return;
		}
	}
	if (allCommands.length === 0 && (!followInProgress || flags["dry-run"])) {
		if (!flags.json) {
			out(`${label}: no local commands to run (status ${summary.status ?? "unknown"}, ${summary.gates_passing ?? 0}/${summary.gates_total ?? 0} gates passing).`);
			printDeadGates(out, summary.dead_gates);
			printManualTasks(out, tasks);
		} else out(JSON.stringify({ verify: summary }, null, 2));
		this.process.exitCode = background ? await withAdvisory(summary, (advisory$1) => exitCodeOf(summary, {
			background,
			...advisory$1 ? { advisory: advisory$1 } : {}
		})) : exitCodeOf(summary, { background });
		return;
	}
	if (flags["dry-run"]) {
		out(JSON.stringify({
			dry_run: true,
			deliverable: label,
			commands: allCommands.map((c) => ({
				test_name: c.test_name ?? c.gate_type,
				gate_type: c.gate_type,
				link_id: c.link_id,
				command: c.command,
				runs: runsWhere(c),
				...approvalOf(c),
				...c.expected !== void 0 ? { expected: c.expected } : {},
				...c.step_id ? { step_id: c.step_id } : {},
				...c.rule_hash ? { rule_hash: c.rule_hash } : {}
			})),
			report_entry_shape: {
				gate_type: "<gate_type>",
				link_id: "<link_id>",
				status: "pass | fail (exit code 0 or not)",
				output: "<last 4000 chars of stdout+stderr>",
				step_id: "<step_id>",
				rule_hash: "<rule_hash>",
				steps: [{
					command: "<command, exactly as above>",
					exit_code: "<n>",
					stdout_tail: "<last 4000 chars>",
					stderr_tail: "<last 4000 chars>"
				}]
			}
		}, null, 2));
		if (!flags.json) printManualTasks(out, tasks);
		this.process.exitCode = await withAdvisory(summary, (advisory$1) => settledGatesExitCode(summary, {
			background,
			...advisory$1 ? { advisory: advisory$1 } : {}
		}));
		return;
	}
	if (needsShell(commands)) try {
		gatesRunDeps.resolveShell();
	} catch (error) {
		if (!(error instanceof NoPosixShellError)) throw error;
		this.logger.error(error.message);
		this.process.exitCode = 1;
		return;
	}
	const announce = (s) => flags.json ? this.process.stderr.write(`${s}\n`) : out(s);
	let after = summary;
	let localJson = null;
	const runLocal = (list) => runLocalCommands(list, gatesRunDeps.run, (_command, result) => {
		if (flags.json) return;
		out(`  [exit ${result.steps[0].exit_code}]`);
	}, (command, index) => {
		announce(`[${index + 1}/${list.length}] ${command.test_name ?? command.gate_type}: ${command.command}`);
		if (command.judge_program) announce(`[judge] running ${command.judge_program}`);
	}, gatesRunDeps.inspect);
	if (commands.length > 0) {
		const results = runLocal(commands);
		await refreshCiToken();
		const reported = await withOidcJwksRetry(() => issueGateVerificationReportGateResultsV1({
			path: { id: issueId },
			body: {
				results,
				...ciBody
			}
		}));
		if (reported.error) {
			this.logger.error(`gate-results failed (${String(reported.response?.status ?? "unknown")}): ${JSON.stringify(reported.error)}`);
			this.process.exitCode = 1;
			return;
		}
		after = reported.data;
		if (flags.json) if (ciCommands.length === 0 && !followInProgress && movedRefusals.length === 0) out(JSON.stringify({
			results,
			report: after
		}, null, 2));
		else localJson = {
			results,
			report: after
		};
		else {
			out("");
			out(`${after.deliverable ?? label}: ${after.status ?? "unknown"} — ${after.gates_passing ?? 0}/${after.gates_total ?? 0} gates passing`);
			for (const g of after.gates ?? []) {
				if (g.status === "pass") continue;
				out(`  ${String(g.status).toUpperCase()} ${g.test_name ?? g.gate_type}: ${String(g.actual ?? "").slice(0, 300)}`);
			}
			for (const r of after.receipts ?? []) if (!r.accepted) out(`  REJECTED ${r.link_id}: ${r.reason ?? ""}`);
			printDeadGates(out, after.dead_gates ?? summary.dead_gates);
			printManualTasks(out, tasks);
		}
	}
	if (movedRefusals.length > 0) {
		for (const r of movedRefusals) this.logger.error(r.message);
		const movedCode = await movedExitCode({
			...after,
			dead_gates: after.dead_gates ?? summary.dead_gates
		});
		this.process.exitCode = movedCode;
		if (flags.json) out(JSON.stringify({
			...localJson ?? {},
			ci: { outcomes: movedOutcomes() },
			exit_code: movedCode
		}, null, 2));
		return;
	}
	if (ciCommands.length === 0 && !followInProgress) {
		const settled = {
			...after,
			dead_gates: after.dead_gates ?? summary.dead_gates
		};
		this.process.exitCode = background ? await withAdvisory(settled, (advisory$1) => exitCodeOf(settled, {
			background,
			...advisory$1 ? { advisory: advisory$1 } : {}
		})) : exitCodeOf(settled, { background });
		return;
	}
	await refreshCiToken();
	let lastCiReport = null;
	const sdkApi = sdkCiGateApi(refreshCiToken);
	const api = {
		...sdkApi,
		reportCiRun: async (id, entry) => {
			const response = await sdkApi.reportCiRun(id, entry);
			lastCiReport = response;
			return response;
		}
	};
	const deps = gatesRunDeps.ciDeps(api, announce);
	const outcomes = [];
	const failClosed = (linkId, error) => {
		if (!(error instanceof CiWorkflowError)) throw error;
		this.logger.error(error.message);
		outcomes.push({
			state: "refused",
			link_id: linkId,
			code: error.code,
			reason: error.message
		});
	};
	for (const [index, command] of ciCommands.entries()) {
		announce(`[ci ${index + 1}/${ciCommands.length}] ${command.test_name ?? command.gate_type}: ${command.command}`);
		try {
			outcomes.push(await runCiWorkflowOp(ciWorkflowOpOf(command), {
				deps,
				issueId,
				...command.rule_hash ? { ruleHash: command.rule_hash } : {},
				rerun: flags.rerun === true,
				background: true
			}));
		} catch (error) {
			failClosed(command.link_id, error);
		}
	}
	const advisory = /* @__PURE__ */ new Set();
	const unconfiguredLinks = new Set((summary.gates ?? []).flatMap((g) => g.status === "unconfigured" && g.link_id !== void 0 ? [g.link_id] : []));
	const noteAdvisory = (status) => {
		for (const g of status.gates) if (g.required === false) advisory.add(g.link_id);
	};
	const readStatus = async () => {
		try {
			const status = await api.gateStatus(issueId);
			noteAdvisory(status);
			return status;
		} catch (error) {
			if (!(error instanceof CiWorkflowError)) throw error;
			this.logger.error(error.message);
			return null;
		}
	};
	if (flags.rerun === true && inProgressAtVerify) {
		const handled = new Set(ciCommands.map((c) => c.link_id));
		const status = await readStatus();
		if (!status) for (const g of summary.gates ?? []) {
			if (g.status !== "in_progress" || !g.link_id) continue;
			if (handled.has(g.link_id)) continue;
			outcomes.push({
				state: "refused",
				link_id: g.link_id,
				code: "API_FAILED",
				reason: "gate status could not be read to rerun this gate"
			});
		}
		const retired = /* @__PURE__ */ new Map();
		for (const gate of status?.gates ?? []) {
			if (!gate.in_progress || handled.has(gate.link_id)) continue;
			try {
				const moved = await headMovedFrom(deps, gate);
				if (moved) {
					await assertMovedHeadPushed(deps, gate, moved);
					announce(`${gate.link_id}: run ${moved.run_id} tests ${moved.bound}, not HEAD ${moved.head}; retiring it`);
					const ended = await retireMovedRun(deps, issueId, gate);
					announce(describeOutcome(ended));
					if (ended.state === "in_progress" || ended.state === "refused") outcomes.push(ended.state === "refused" ? ended : {
						state: "refused",
						link_id: gate.link_id,
						code: "HEAD_MOVED",
						reason: `run ${moved.run_id} was cancelled but has not completed yet; run levr gates wait ${issue}, then levr gates run ${issue} --rerun`
					});
					else retired.set(gate.link_id, ended);
					continue;
				}
				outcomes.push(await rerunInProgress({
					deps,
					issueId,
					rerun: true,
					background: true
				}, issueId, gate));
			} catch (error) {
				failClosed(gate.link_id, error);
			}
		}
		if (retired.size > 0) {
			await refreshCiToken();
			const again = await withOidcJwksRetry(() => issueGateVerificationVerifyGatesV1({
				path: { id: issueId },
				...commitSha ? { body: ciBody } : {}
			}));
			const againCommands = again.error ? [] : again.data.local_commands ?? [];
			const reissued = againCommands.filter((c) => ciWorkflowOpOf(c) !== null);
			const reissuedLocal = againCommands.filter((c) => ciWorkflowOpOf(c) === null);
			if (reissuedLocal.length > 0) {
				const refuseLocal = (code, reason) => {
					this.logger.error(reason);
					for (const c of reissuedLocal) outcomes.push({
						state: "refused",
						link_id: c.link_id,
						code,
						reason
					});
				};
				let shellOk = true;
				if (needsShell(reissuedLocal)) try {
					gatesRunDeps.resolveShell();
				} catch (error) {
					if (!(error instanceof NoPosixShellError)) throw error;
					shellOk = false;
					refuseLocal("NO_SHELL", error.message);
				}
				if (shellOk) {
					const localResults = runLocal(reissuedLocal);
					await refreshCiToken();
					const localReport = await withOidcJwksRetry(() => issueGateVerificationReportGateResultsV1({
						path: { id: issueId },
						body: {
							results: localResults,
							...ciBody
						}
					}));
					if (localReport.error) refuseLocal("API_FAILED", `gate-results failed (${String(localReport.response?.status ?? "unknown")}): ${JSON.stringify(localReport.error)}`);
					else for (const r of localResults) if (r.status !== "pass" && r.link_id) outcomes.push({
						state: "fail",
						link_id: r.link_id
					});
				}
			}
			for (const command of reissued) {
				const wasRetired = retired.delete(command.link_id);
				try {
					const outcome = await runCiWorkflowOp(ciWorkflowOpOf(command), {
						deps,
						issueId,
						...command.rule_hash ? { ruleHash: command.rule_hash } : {},
						rerun: wasRetired,
						background: true
					});
					for (let i = outcomes.length - 1; i >= 0; i--) if (outcomes[i]?.link_id === command.link_id) outcomes.splice(i, 1);
					outcomes.push(outcome);
				} catch (error) {
					failClosed(command.link_id, error);
				}
			}
			for (const [linkId, ended] of retired) outcomes.push({
				state: "refused",
				link_id: linkId,
				code: again.error ? "API_FAILED" : "NO_ATTEMPT",
				reason: again.error ? `verify-gates failed (${String(again.response?.status ?? "unknown")}) after its old run was retired` : `its old run was retired (${ended.state}) but verify issued no new attempt to dispatch for HEAD`
			});
		}
	}
	try {
		const status = await readStatus();
		if (status) await cancelOrphanedRuns(deps, status.orphaned_runs);
	} catch (error) {
		if (!(error instanceof CiWorkflowError)) throw error;
		this.logger.error(error.message);
	}
	for (const outcome of outcomes) announce(describeOutcome(outcome));
	if (commands.length === 0 && !flags.json) printManualTasks(out, tasks);
	const finish = (exitCode$1, ci = {}) => {
		this.process.exitCode = exitCode$1;
		if (!flags.json) return;
		out(JSON.stringify({
			...localJson ?? {},
			ci: {
				outcomes,
				...ci
			},
			exit_code: exitCode$1
		}, null, 2));
	};
	if (background) {
		const finalSummary = lastCiReport ?? after;
		finish(exitCodeOf(withCiOutcomes({
			...finalSummary,
			dead_gates: finalSummary.dead_gates ?? summary.dead_gates
		}, outcomes, unconfiguredLinks), {
			background: true,
			advisory
		}));
		return;
	}
	let waited;
	try {
		waited = await waitForCiGates(deps, issueId, {
			timeoutMs: FOREGROUND_CI_WAIT_MS,
			check: checkIssueCiGates
		});
	} catch (error) {
		if (!(error instanceof CiWorkflowError)) throw error;
		this.logger.error(error.message);
		finish(1, { error: error.message });
		return;
	}
	const latest = /* @__PURE__ */ new Map();
	for (const o of outcomes) if (o.state !== "in_progress") latest.set(o.link_id, o);
	for (const o of waited.outcomes) latest.set(o.link_id, o);
	if (waitExitCode([...latest.values()].filter((o) => !advisory.has(o.link_id) && !isAdvisoryUnconfiguredOutcome(o, unconfiguredLinks.has(o.link_id) ? "unconfigured" : void 0))) !== 0) {
		finish(1, { wait: waited.outcomes });
		return;
	}
	const final = await readStatus();
	if (!final) {
		finish(1, { wait: waited.outcomes });
		return;
	}
	const { exitCode, line } = foregroundExitOf(final, summary.dead_gates, unconfiguredLinks);
	if (!flags.json) out(`${label}: ${line}`);
	finish(exitCode, {
		wait: waited.outcomes,
		final: line
	});
}
/**
* The one rule for a CI outcome on an unconfigured gate (ENG-8221, DEC-5721):
* unconfigured is advisory, so an outcome on a gate whose PRE-RUN status is
* `unconfigured` is held as unconfigured — `fail`, `refused`, `superseded`
* and `in_progress` alike, not only a refusal. A `pass` or `recorded`
* verdict is the one exception: it is not held as unconfigured but replaces
* the status with `pass` (`withCiOutcomes`), which exits 0 just the same.
* Both the --background path (`withCiOutcomes`) and the foreground wait path
* read it here. A held fail, refused or superseded never fails the exit code
* on either path; a held in_progress is success only under --background — on
* the foreground a gate still in_progress at the final read exits 1 (G28).
*/
function isAdvisoryUnconfiguredOutcome(outcome, gateStatus) {
	return gateStatus === "unconfigured" && outcome.state !== "pass" && outcome.state !== "recorded";
}
/**
* ENG-8389 G28 — the summary with each CI gate's driver outcome as its
* status, so the per-gate rule (`exitCodeOf`) decides the exit code for CI
* gates as for every other: `pass` and `recorded` (judged, DEC-4750) are
* `pass`, `in_progress` stays `in_progress`, and `fail`, `refused` and
* `superseded` are `fail` — except that on a gate that is unconfigured
* (listed `unconfigured` here, or named in `unconfiguredLinks`, the gates the
* PRE-RUN verify summary listed unconfigured — a post-report summary already
* lists such a gate failing, ENG-16239), every outcome but a pass (`fail`,
* `refused`, `superseded`, `in_progress`) is stamped `unconfigured`
* (`isAdvisoryUnconfiguredOutcome`): unconfigured is advisory (ENG-8221) and
* never fails the --background exit code, whatever the CI run did. A pass
* still replaces it with `pass`. A CI gate the summary does not list is
* added under the same unconfigured rule (`unconfiguredLinks`).
*/
function withCiOutcomes(summary, outcomes, unconfiguredLinks = /* @__PURE__ */ new Set()) {
	const statusOf = (o) => o.state === "pass" || o.state === "recorded" ? "pass" : isWaivedOutcome(o) ? "waived" : o.state === "in_progress" ? "in_progress" : "fail";
	const byLink = new Map(outcomes.map((o) => [o.link_id, o]));
	const gates = (summary.gates ?? []).map((g) => {
		const o = g.link_id !== void 0 ? byLink.get(g.link_id) : void 0;
		if (!o) return g;
		if (g.status === "waived") return g;
		if (isAdvisoryUnconfiguredOutcome(o, g.link_id !== void 0 && unconfiguredLinks.has(g.link_id) ? "unconfigured" : g.status)) return {
			...g,
			status: "unconfigured"
		};
		return {
			...g,
			status: statusOf(o)
		};
	});
	for (const [link_id, o] of byLink) if (!gates.some((g) => g.link_id === link_id)) {
		const status = isAdvisoryUnconfiguredOutcome(o, unconfiguredLinks.has(link_id) ? "unconfigured" : void 0) ? "unconfigured" : statusOf(o);
		gates.push({
			link_id,
			gate_type: "ci_workflow",
			status
		});
	}
	return {
		...summary,
		gates
	};
}
/**
* ENG-8389 G28 — the foreground exit code after the CI wait: 0 only when every
* required gate passed (or is waived / not_applicable / unconfigured), no
* required gate is dead, and NO gate, advisory or unconfigured included, is
* still in_progress. Outside --background in_progress is never success for
* the exit code. `unconfiguredLinks` names the gates the PRE-RUN verify
* summary listed unconfigured: the final read lists such a gate failing once
* its CI fail is on the ledger, and it is still advisory (ENG-16239).
*/
function foregroundExitOf(final, deadGates, unconfiguredLinks = /* @__PURE__ */ new Set()) {
	const unsettled = final.gates.filter((g) => g.required !== false && !unconfiguredLinks.has(g.link_id) && ![
		"passing",
		"waived",
		"not_applicable",
		"unconfigured"
	].includes(g.status));
	const inProgress = final.gates.filter((g) => g.in_progress != null || g.status === "in_progress");
	const requiredDead = (deadGates ?? []).some((d) => d.required !== false);
	const line = unsettled.length > 0 ? `${unsettled.length} required gate(s) not passing` : inProgress.length > 0 ? `${inProgress.length} gate(s) still in_progress` : "all_pass";
	return {
		exitCode: unsettled.length === 0 && inProgress.length === 0 && !requiredDead ? 0 : 1,
		line
	};
}
function printManualTasks(out, tasks) {
	if (tasks.length === 0) return;
	out("");
	out(`${tasks.length} guided gate(s) — perform each and report what you OBSERVED with report_gate_results step_results[] (not run by this command):`);
	for (const t of tasks) {
		out(`  - [${t.link_id}] ${t.test_name ?? t.gate_type}: ${t.instruction}`);
		if (t.expected) out(`    expected: ${t.expected}`);
	}
}

//#endregion
export { gatesRunDeps, gatesRunHandler, openGateSession, resolveIssueRef, sdkCiGateApi };