import { CI_REF_PATTERN, CI_REPOSITORY_PATTERN, CI_SHA_PATTERN, CiWorkflowOpSchema } from "./gate-op-Dq1Xue2z.js";
import { GATE_WAIVED_REASON, isWaivedOutcome, recordedVerdict, settleReceipt } from "./wait-CHLMbrfZ.js";
import { redactCiLogTokens } from "./dist-CFhhBcbv.js";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";

//#region src/commands/gates/ci-workflow.ts
/** A driver failure. `fail_closed`: nothing was reported as a pass. */
var CiWorkflowError = class extends Error {
	constructor(code, message) {
		super(`${code}: ${message}`);
		this.code = code;
		this.name = "CiWorkflowError";
	}
};
/** How long one `gh` or `git` call may run before it is killed. */
const EXEC_TIMEOUT_MS = 12e4;
/** `gh run view --log-failed` downloads whole job logs: it gets longer. */
const LOG_FAILED_TIMEOUT_MS = 3e5;
/** The timeout for one argv: longer for `--log-failed`, else the default. */
function execTimeoutFor(args) {
	return args.includes("--log-failed") ? LOG_FAILED_TIMEOUT_MS : EXEC_TIMEOUT_MS;
}
/**
* The production executor: `node:child_process` `execFile`, which spawns the
* binary directly with the argv array. A missing binary (ENOENT) is 127. A
* call that outlives `execTimeoutFor(args)` is killed and answers as a
* failure (fail_closed), so a hung `gh` cannot hold a gate forever.
*/
const execFileRunner = (file, args) => new Promise((resolve) => {
	execFile(file, [...args], {
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
		timeout: execTimeoutFor(args),
		killSignal: "SIGTERM",
		env: {
			...process.env,
			GH_HOST: "github.com"
		}
	}, (error, stdout, stderr) => {
		if (!error) {
			resolve({
				code: 0,
				stdout,
				stderr
			});
			return;
		}
		const errno = error.code;
		const killed = error.killed === true;
		resolve({
			code: errno === "ENOENT" ? 127 : typeof error.code === "number" ? error.code : 1,
			stdout: stdout ?? "",
			stderr: killed ? `${file} ${args[0] ?? ""} timed out after ${execTimeoutFor(args) / 1e3}s and was killed. ${stderr ?? ""}` : `${stderr ?? ""}${stderr ? "" : error.message}`
		});
	});
});
/** Exit code after an interrupt: 128 + SIGINT. */
const INTERRUPT_EXIT_CODE = 130;
/**
* The production `onInterrupt`: one SIGINT listener for the claim's window.
* Registering it replaces Node's default exit, so it exits itself
* (`INTERRUPT_EXIT_CODE`) once `cleanup` settles, whatever it did.
*/
function onProcessInterrupt(cleanup) {
	const handler = () => {
		cleanup().finally(() => process.exit(INTERRUPT_EXIT_CODE));
	};
	process.once("SIGINT", handler);
	return () => {
		process.off("SIGINT", handler);
	};
}
/** `dispatch_id`: `randomBytes(8)` as 16 lowercase hex characters. */
function newDispatchId() {
	return randomBytes(8).toString("hex");
}
/** The production dependencies, given the API adapter and a printer. */
function productionDeps(api, out) {
	return {
		exec: execFileRunner,
		api,
		sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
		dispatchId: newDispatchId,
		out,
		now: () => Date.now(),
		onInterrupt: onProcessInterrupt
	};
}
/**
* The reuse policy: a listed run is reused only in one of these states.
* queued and in_progress are still running; completed is reused only with
* conclusion success or failure, the two conclusions that carry a verdict.
* A cancelled, skipped, stale or timed_out run (or any other state) is never
* reused, and a new run is dispatched instead.
*/
const REUSABLE_RUN_STATES = [
	{ status: "queued" },
	{ status: "in_progress" },
	{
		status: "completed",
		conclusion: "success"
	},
	{
		status: "completed",
		conclusion: "failure"
	}
];
/** How often the dispatch poll lists runs. */
const DISPATCH_POLL_INTERVAL_MS = 5e3;
/** How long the dispatch poll looks for the run it just dispatched. */
const DISPATCH_POLL_BUDGET_MS = 6e4;
/** How often a foreground watch views the run. */
const WATCH_POLL_INTERVAL_MS = 15e3;
/** The failure-log tail kept per required job, in bytes. */
const LOG_TAIL_PER_JOB_BYTES = 4e3;
/** The failure-log tails kept for one run in total, in bytes. */
const LOG_TAIL_TOTAL_BYTES = 16e3;
/** The `run list` page: the newest 100 dispatches of the workflow. */
const RUN_LIST_LIMIT = "100";
/** GitHub run states that mean the run is still queued or running. */
const LIVE_RUN_STATES = [
	"queued",
	"in_progress",
	"waiting",
	"pending",
	"requested"
];
async function gh(deps, args) {
	return deps.exec("gh", args);
}
async function git(deps, args) {
	return deps.exec("git", args);
}
function ghFailure(what, r) {
	return new CiWorkflowError("GH_FAILED", `fail_closed: gh ${what} exited ${r.code}: ${(r.stderr || r.stdout).trim().slice(0, 500)}`);
}
/**
* Preflight: `gh` is on PATH and logged in. fail_closed: either missing is a
* refusal that names the fix, and nothing is dispatched or reported.
*/
async function preflightGh(deps) {
	if ((await gh(deps, ["--version"])).code !== 0) throw new CiWorkflowError("GH_MISSING", "fail_closed: the GitHub CLI (gh) is not on PATH. Install it (https://cli.github.com), run `gh auth login`, then re-run. Nothing was dispatched or reported.");
	if ((await gh(deps, [
		"auth",
		"status",
		"--hostname",
		"github.com"
	])).code !== 0) throw new CiWorkflowError("GH_UNAUTHENTICATED", "fail_closed: gh is not logged in. Run `gh auth login`, then re-run. Nothing was dispatched or reported.");
}
/** The `refs/heads/` prefix of an upstream `branch.<name>.merge` value. */
const HEADS_PREFIX = "refs/heads/";
/**
* The remote and ref a new dispatch uses, from the current branch's upstream.
*
* The remote is `branch.<name>.remote` and the ref is `branch.<name>.merge`
* with the `refs/heads/` prefix stripped. A branch with no upstream, or whose
* merge value is not under `refs/heads/`, uses `origin` and the branch name. A `ref` on the op replaces
* the ref, never the remote. A detached HEAD with no `ref` on the op is
* refused.
*/
async function resolveUpstream(deps, opRef) {
	const head = await git(deps, [
		"symbolic-ref",
		"--quiet",
		"--short",
		"HEAD"
	]);
	const branch = head.code === 0 ? head.stdout.trim() : "";
	let remote = "origin";
	let ref = branch;
	if (branch) {
		const r = await git(deps, [
			"config",
			"--get",
			`branch.${branch}.remote`
		]);
		const m = await git(deps, [
			"config",
			"--get",
			`branch.${branch}.merge`
		]);
		const upstreamRemote = r.code === 0 ? r.stdout.trim() : "";
		const merge = m.code === 0 ? m.stdout.trim() : "";
		if (upstreamRemote && merge.startsWith(HEADS_PREFIX) && merge.length > 11) {
			remote = upstreamRemote;
			ref = merge.slice(11);
		}
	}
	if (opRef) ref = opRef.startsWith(HEADS_PREFIX) && opRef.length > 11 ? opRef.slice(11) : opRef;
	if (!ref) throw new CiWorkflowError("DETACHED_HEAD", "fail_closed: HEAD is detached and the op names no ref. Check out the branch the gate should run on, then re-run.");
	return {
		remote,
		ref
	};
}
/**
* `owner/name` from a github.com remote URL (`https://github.com/o/n.git`,
* `git@github.com:o/n.git`, `ssh://git@github.com/o/n`). `null` for any other
* host: `gh --repo owner/name` names a github.com repository, so a remote on
* another host would let the pushed-head check read one repository while
* the dispatch goes to another.
*/
function repositoryFromRemoteUrl(url) {
	const trimmed = url.trim().replace(/\/+$/, "").replace(/\.git$/, "");
	const match = /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|ssh:\/\/(?:[^@/]+@)?github\.com(?::\d+)?\/|(?:[^@/]+@)?github\.com:)([^/:]+)\/([^/:]+)$/.exec(trimmed);
	if (!match) return null;
	const repo = `${match[1]}/${match[2]}`;
	return CI_REPOSITORY_PATTERN.test(repo) ? repo : null;
}
/**
* The remote's URL and the github.com repository it names, read in ONE
* `git remote get-url` call.
*/
async function repositoryOfRemote(deps, remote) {
	const r = await git(deps, [
		"remote",
		"get-url",
		remote
	]);
	const url = r.stdout.trim();
	const repo = r.code === 0 ? repositoryFromRemoteUrl(url) : null;
	if (!repo) throw new CiWorkflowError("GIT_FAILED", `fail_closed: could not read an owner/name github.com repository from remote ${remote}` + (r.code !== 0 ? ` (git exited ${r.code}: ${r.stderr.trim()})` : ""));
	return {
		url,
		repository: repo
	};
}
/** The commit to gate: the op's `sha`, else `git rev-parse HEAD`. */
async function resolveSha(deps, opSha) {
	if (opSha) return opSha;
	const r = await git(deps, ["rev-parse", "HEAD"]);
	const sha = r.stdout.trim();
	if (r.code !== 0 || !CI_SHA_PATTERN.test(sha)) throw new CiWorkflowError("GIT_FAILED", `fail_closed: git rev-parse HEAD did not give a commit sha (exit ${r.code})`);
	return sha;
}
/**
* Refuse unless `sha` is the head of `ref` as GitHub reports it through gh,
* for the same host and repository the dispatch goes to:
* `gh api repos/<owner>/<name>/git/ref/heads/<ref> --jq .object.sha`, with
* `target.repository` (the very `owner/name` passed to `gh workflow run
* --repo`) on github.com (`GH_HOST` is pinned by the executor). Never
* `git ls-remote`: its url.insteadOf rewrites can reach another repository.
* The workflow checks out `inputs.sha`, and a sha that is not the branch
* head is refused. Every failure refuses and dispatches nothing: a 404 (no
* such branch, or the repository is not visible) is SHA_NOT_PUSHED_HEAD, and
* any other gh error is GH_FAILED. Callers run it before Find, and the
* dispatch runs it again immediately before `gh workflow run`; the window
* between that last check and the dispatch is accepted, because the run
* gates `inputs.sha`.
*/
async function ensurePushedHead(deps, target, sha) {
	const { ref, repository } = target;
	if (!CI_REF_PATTERN.test(ref) || ref.split("/").includes("..")) throw new CiWorkflowError("SHA_NOT_PUSHED_HEAD", `fail_closed: ${JSON.stringify(ref)} is not a plain branch name. Nothing was dispatched.`);
	const r = await gh(deps, [
		"api",
		`repos/${repository}/git/ref/heads/${ref}`,
		"--jq",
		".object.sha"
	]);
	if (r.code !== 0) {
		if (isNotFound(r)) throw new CiWorkflowError("SHA_NOT_PUSHED_HEAD", `branch ${ref} was not found on ${repository} (HTTP 404), so ${sha} is not its pushed head. Push it, then re-run. Nothing was dispatched.`);
		throw ghFailure(`api repos/${repository}/git/ref/heads/${ref}`, r);
	}
	const pushed = r.stdout.trim();
	if (pushed !== sha) throw new CiWorkflowError("SHA_NOT_PUSHED_HEAD", `${sha} is not the pushed head of ${ref} on ${repository} (GitHub has ${pushed || "no sha"}). Push it, then re-run. Nothing was dispatched.`);
}
/**
* The whole dispatch target: upstream remote and ref, and the remote's URL
* and repository, resolved ONCE. The pushed-head check and the dispatch both
* use this one target.
*/
async function resolveDispatchTarget(deps, opRef) {
	const { remote, ref } = await resolveUpstream(deps, opRef);
	const { repository } = await repositoryOfRemote(deps, remote);
	return {
		remote,
		ref,
		repository
	};
}
/** The dispatch key prefix every run of this attempt carries. */
function dispatchKeyPrefix(levrGate, ruleHash) {
	return `${levrGate}.${ruleHash}.`;
}
/** The full dispatch key of one dispatch: `<levr_gate>.<rule_hash>.<dispatch_id>`. */
function dispatchKey(levrGate, ruleHash, dispatchId) {
	return `${dispatchKeyPrefix(levrGate, ruleHash)}${dispatchId}`;
}
function titleTokens(run) {
	return run.displayTitle.split(/\s+/).filter(Boolean);
}
/**
* A reuse candidate: `sha` is a whole whitespace-delimited token of the run
* title, and another token begins with `<levr_gate>.<rule_hash>.` — the
* trailing dot keeps gate `g1` from matching a run of `g10`, and a run
* started under an older rule_hash never matches.
*/
function isReuseCandidate(run, sha, levrGate, ruleHash) {
	const tokens = titleTokens(run);
	const prefix = dispatchKeyPrefix(levrGate, ruleHash);
	return tokens.includes(sha) && tokens.some((t) => t.startsWith(prefix));
}
/** True when the run's state is in `REUSABLE_RUN_STATES`. */
function isReusableState(run) {
	return REUSABLE_RUN_STATES.some((s) => s.status === run.status && (s.conclusion === void 0 || s.conclusion === run.conclusion));
}
/**
* A github.com `owner/name` as `--repo` takes it: `CI_REPOSITORY_PATTERN`,
* and neither part is `.` or `..` (the pattern allows dots, and the value
* also goes into a `repos/<owner>/<name>/` API path).
*/
function isRepository(value) {
	return typeof value === "string" && CI_REPOSITORY_PATTERN.test(value) && value.split("/").every((part) => part !== "." && part !== "..");
}
/** A GitHub run id: a positive safe integer. */
function isRunId(value) {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
/**
* The ownership check (F-010): a run is this gate's only when a whole title
* token begins with `<levr_gate>.<rule_hash>.` (just `<levr_gate>.` when the
* rule_hash is not known) and carries a dispatch id after it, and another
* token is the gated sha. A run id stored on an attempt is only a number:
* before `gh run cancel`, a report on it, or reading its logs, its title is
* read with `gh run view --json displayTitle` and checked here.
*/
function runTitleOwnedBy(title, owner) {
	const tokens = title.split(/\s+/).filter(Boolean);
	const prefix = owner.ruleHash ? dispatchKeyPrefix(owner.linkId, owner.ruleHash) : `${owner.linkId}.`;
	const keyed = tokens.some((t) => t.startsWith(prefix) && t.length > prefix.length);
	const shaToken = owner.sha ? tokens.includes(owner.sha) : tokens.some((t) => CI_SHA_PATTERN.test(t));
	return keyed && shaToken;
}
/** The refusal for a run whose title is not this gate's. */
function notOwned(repository, runId, title, owner) {
	return new CiWorkflowError("RUN_NOT_OWNED", `fail_closed: run ${runId} in ${repository} is titled ${JSON.stringify(title)}, which does not carry gate ${owner.linkId}'s dispatch key ${owner.ruleHash ? dispatchKeyPrefix(owner.linkId, owner.ruleHash) : `${owner.linkId}.`}<dispatch_id> and the sha ${owner.sha ?? "(any)"}; nothing was cancelled or reported for it.`);
}
/** List the workflow's dispatched runs on the ref. Never filters by commit. */
async function listRuns(deps, repository, workflow, ref) {
	const r = await gh(deps, [
		"run",
		"list",
		"--repo",
		repository,
		`--workflow=${workflow}`,
		"--branch",
		ref,
		"--event",
		"workflow_dispatch",
		"--limit",
		RUN_LIST_LIMIT,
		"--json",
		"databaseId,displayTitle,status,conclusion,createdAt"
	]);
	if (r.code !== 0) throw ghFailure("run list", r);
	let parsed;
	try {
		parsed = JSON.parse(r.stdout);
	} catch {
		throw new CiWorkflowError("GH_FAILED", "fail_closed: gh run list did not print JSON");
	}
	if (!Array.isArray(parsed)) throw new CiWorkflowError("GH_FAILED", "fail_closed: gh run list did not print a JSON array");
	return parsed.filter((x) => !!x && typeof x.databaseId === "number" && typeof x.displayTitle === "string" && typeof x.status === "string");
}
/**
* The newest reusable run for this sha and dispatch key prefix, or null.
* When run list returns two runs for the same sha and gate, the newest
* (`createdAt`) wins. A run id in `excludeRunIds` (the issue's
* `orphaned_runs`: bound to no attempt any more, and about to be cancelled)
* is never reused.
*/
function pickReusableRun(runs, sha, levrGate, ruleHash, excludeRunIds = /* @__PURE__ */ new Set()) {
	return runs.filter((run) => !excludeRunIds.has(run.databaseId)).filter((run) => isReuseCandidate(run, sha, levrGate, ruleHash)).filter((run) => isReusableState(run)).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0] ?? null;
}
/**
* Dispatch a new run and find it. A fresh `dispatch_id` makes the key
* `<levr_gate>.<rule_hash>.<dispatch_id>`, sent as the `levr_gate` input; the
* run this shell dispatched is the one whose title has a token EQUAL to that
* full key, so a run another shell dispatched for the same attempt is never
* taken. Inputs go with `-f` (raw), so a value starting with `@` is never read
* as a file. The pushed head is checked again right before `gh workflow
* run`, against the same resolved target, to narrow the window in which a
* push could move the ref after the caller's own check. If the run does not appear within `DISPATCH_POLL_BUDGET_MS`,
* nothing is bound or cancelled: the key is printed and this throws.
*/
async function dispatchAndLocate(deps, op, target, sha, ruleHash) {
	const dispatchId = deps.dispatchId();
	const key = dispatchKey(op.levr_gate, ruleHash, dispatchId);
	const args = [
		"workflow",
		"run",
		"--repo",
		target.repository,
		"--ref",
		target.ref,
		"-f",
		`sha=${sha}`,
		"-f",
		`levr_gate=${key}`
	];
	for (const [k, v] of Object.entries(op.inputs)) args.push("-f", `${k}=${v}`);
	args.push("--", op.workflow);
	deps.out(`dispatching ${op.workflow} on ${target.repository}@${target.ref} (sha ${sha}, dispatch_id ${dispatchId})`);
	await ensurePushedHead(deps, target, sha);
	const dispatched = await gh(deps, args);
	if (dispatched.code !== 0) throw ghFailure("workflow run", dispatched);
	const start = deps.now();
	let lastError = null;
	for (;;) {
		try {
			const runs = await listRuns(deps, target.repository, op.workflow, target.ref);
			lastError = null;
			const mine = runs.find((run) => titleTokens(run).includes(key));
			if (mine) return mine;
		} catch (error) {
			if (!(error instanceof CiWorkflowError) || error.code !== "GH_FAILED") {
				deps.out(`listing runs failed; nothing was bound or cancelled. Its dispatch key is ${key}`);
				throw error;
			}
			lastError = error;
			deps.out(`listing runs failed (transient GH_FAILED), still looking for dispatch key ${key}: ${error.message}`);
		}
		if (deps.now() - start >= DISPATCH_POLL_BUDGET_MS) break;
		await deps.sleep(DISPATCH_POLL_INTERVAL_MS);
	}
	deps.out(`the dispatched run did not appear within ${DISPATCH_POLL_BUDGET_MS / 1e3}s; nothing was bound or cancelled. Its dispatch key is ${key}`);
	throw new CiWorkflowError("DISPATCH_NOT_FOUND", `no run titled with dispatch key ${key} appeared in run list` + (lastError ? ` (the last run list failed: ${lastError.message})` : ""));
}
function isNotFound(r) {
	return /HTTP 404|Not Found|could not find any workflow run/i.test(`${r.stderr}\n${r.stdout}`);
}
/**
* View a run in the repository given (the marker's, for a bound run).
*
* An HTTP 404 means GitHub no longer has the run ONLY when the repository
* itself is readable: GitHub answers 404 too for a private repository this
* login cannot see. So a 404 is checked by listing a run of the same
* repository (`gh run list --repo <repository>`);
* when that fails, this is an access failure (`RUN_NOT_ACCESSIBLE`), never a
* missing run. Any other failure (auth, network) throws; nothing is filed.
*/
async function viewRun(deps, repository, runId) {
	const r = await gh(deps, [
		"run",
		"view",
		String(runId),
		"--repo",
		repository,
		"--json",
		"status,conclusion,jobs,url,displayTitle"
	]);
	if (r.code !== 0) {
		if (isNotFound(r)) {
			if ((await gh(deps, [
				"run",
				"list",
				"--repo",
				repository,
				"--limit",
				"1",
				"--json",
				"databaseId"
			])).code === 0) return { kind: "gone" };
			throw new CiWorkflowError("RUN_NOT_ACCESSIBLE", `fail_closed: run ${runId} answered 404 and repository ${repository} is not readable with this gh login; nothing was filed.`);
		}
		throw ghFailure("run view", r);
	}
	let parsed;
	try {
		parsed = JSON.parse(r.stdout);
	} catch {
		throw new CiWorkflowError("GH_FAILED", "fail_closed: gh run view did not print JSON");
	}
	if (typeof parsed.status !== "string" || typeof parsed.url !== "string") throw new CiWorkflowError("GH_FAILED", "fail_closed: gh run view gave no status or url");
	return {
		kind: "found",
		run: {
			status: parsed.status,
			conclusion: parsed.conclusion ?? null,
			url: parsed.url,
			displayTitle: typeof parsed.displayTitle === "string" ? parsed.displayTitle : "",
			jobs: (parsed.jobs ?? []).filter((j) => j && typeof j.name === "string" && j.name.length > 0).map((j) => ({
				name: j.name,
				conclusion: j.conclusion ?? null
			}))
		}
	};
}
/** Keep the last `limit` bytes of `text` as UTF-8, never a split character. */
function tailBytes(text, limit) {
	const bytes = Buffer.from(text, "utf8");
	if (bytes.length <= limit) return text;
	let start = bytes.length - limit;
	while (start < bytes.length && (bytes[start] & 192) === 128) start++;
	return bytes.subarray(start).toString("utf8");
}
/**
* The failure-log tail of each failed required job, from
* `gh run view <id> --log-failed`, whose lines are `<job>\t<step>\t<line>`.
* Bounded to `LOG_TAIL_PER_JOB_BYTES` per required job and
* `LOG_TAIL_TOTAL_BYTES` for the run: jobs take their share in the order of
* `required_jobs` until the total is spent. A log that cannot be read leaves
* the tails out; it never changes what the jobs concluded.
*/
async function failedLogTails(deps, repository, runId, failedRequiredJobs) {
	const tails = /* @__PURE__ */ new Map();
	if (failedRequiredJobs.length === 0) return tails;
	const r = await gh(deps, [
		"run",
		"view",
		String(runId),
		"--repo",
		repository,
		"--log-failed"
	]);
	if (r.code !== 0) return tails;
	const byJob = /* @__PURE__ */ new Map();
	for (const line of r.stdout.split("\n")) {
		const tab = line.indexOf("	");
		if (tab <= 0) continue;
		const job = line.slice(0, tab);
		const list = byJob.get(job) ?? [];
		list.push(line.slice(tab + 1));
		byJob.set(job, list);
	}
	let remaining = LOG_TAIL_TOTAL_BYTES;
	for (const job of failedRequiredJobs) {
		if (remaining <= 0) break;
		const lines = byJob.get(job);
		if (!lines) continue;
		const tail = tailBytes(redactCiLogTokens(lines.join("\n")), Math.min(LOG_TAIL_PER_JOB_BYTES, remaining));
		remaining -= Buffer.byteLength(tail, "utf8");
		tails.set(job, tail);
	}
	return tails;
}
/** GitHub's run status as the report schema takes it. */
function reportStatus(status) {
	if (status === "completed") return "completed";
	if (status === "in_progress") return "in_progress";
	return "queued";
}
const KNOWN_CONCLUSIONS = [
	"success",
	"failure",
	"cancelled",
	"timed_out",
	"stale",
	"skipped",
	"action_required",
	"neutral",
	"startup_failure"
];
/**
* A `ci_run` body from a viewed run. A completed run's failed required jobs
* carry their bounded log tails, read only when the run's title passes the
* ownership check for `owner` (`runTitleOwnedBy`): another run's logs are
* never read. A run GitHub no longer has (`gone`) is a
* completed run with no conclusion and no jobs, which the server reads as
* `no_verdict`, so the attempt cannot block Done forever.
*/
async function ciRunBody(deps, binding, view, requiredJobs, owner) {
	if (view.kind === "gone") return {
		...binding,
		status: "completed",
		jobs: []
	};
	const run = view.run;
	const status = reportStatus(run.status);
	let tails = /* @__PURE__ */ new Map();
	if (status === "completed") {
		const missing = requiredJobs.filter((name) => !run.jobs.some((j) => j.name === name));
		if (missing.length > 0) deps.out(`run ${binding.run_id} completed without required job(s) ${missing.join(", ")}: the server records it as a fail (job_missing)`);
		const failed = requiredJobs.filter((name) => {
			const entries = run.jobs.filter((j) => j.name === name);
			return entries.length > 0 && !entries.every((j) => j.conclusion === "success");
		});
		if (runTitleOwnedBy(run.displayTitle ?? "", owner)) tails = await failedLogTails(deps, binding.repository, binding.run_id, failed);
		else if (failed.length > 0) deps.out(`run ${binding.run_id}: its title ${JSON.stringify(run.displayTitle ?? "")} is not gate ${owner.linkId}'s, so its failed-job logs were not read`);
	}
	const conclusion = status === "completed" && run.conclusion && KNOWN_CONCLUSIONS.includes(run.conclusion) ? run.conclusion : void 0;
	const tailed = /* @__PURE__ */ new Set();
	return {
		...binding,
		run_url: run.url || binding.run_url,
		status,
		...conclusion ? { conclusion } : {},
		jobs: run.jobs.map((job) => {
			const tail = job.conclusion !== "success" && !tailed.has(job.name) ? tails.get(job.name) : void 0;
			if (tail !== void 0) tailed.add(job.name);
			return {
				name: job.name,
				conclusion: job.conclusion,
				...tail !== void 0 ? { log_tail: tail } : {}
			};
		})
	};
}
/** True while a run is still queued or running. */
function isLiveRunState(status) {
	return LIVE_RUN_STATES.includes(status);
}
/**
* The only states in which an orphaned run is cancelled: `queued` and
* `in_progress`, exactly as the orphan contract names them. A run in another
* live state (`waiting`, `pending`, `requested`) is printed and left alone
* for now, and NOT settled, so a later pass cancels it once it is queued or
* in_progress.
*/
const CANCELLABLE_ORPHAN_STATES = ["queued", "in_progress"];
/**
* `gh run cancel <id> --repo <repository>`. True when cancelled; false when
* the cancel failed, whether `gh` exited non-zero or the call itself threw
* (gh not runnable, a timeout). It never throws, so every caller reaches its
* "could not cancel ...; run: gh run cancel ..." line (`cancelCommand`) on
* either kind of failure.
*/
async function cancelRun(deps, repository, runId) {
	try {
		return (await gh(deps, [
			"run",
			"cancel",
			String(runId),
			"--repo",
			repository
		])).code === 0;
	} catch {
		return false;
	}
}
/** The exact command a person runs when a cancel failed. */
function cancelCommand(repository, runId) {
	return `gh run cancel ${runId} --repo ${repository}`;
}
/**
* How long an orphaned run found ENDED is left before it is viewed again
* (F-019): 3 minutes. `gates wait` polls every 15 s and `orphaned_runs`
* holds up to 35 days of runs, so re-viewing every ended run on every poll
* would spend the user's GitHub API quota. 3 minutes keeps that to one
* `gh run view` per ended run per 12 polls while a rerun under the same run
* id (`gh run rerun` keeps the id) is still found live and cancelled within
* minutes, well inside one run's lifetime.
*/
const ENDED_ORPHAN_RECHECK_MS = 3 * 6e4;
/** The page of each `liveRunIds` list: at most this many runs per state. */
const LIVE_RUN_LIST_LIMIT = 200;
/**
* The ids of a repository's runs that are queued or in_progress right now:
* `gh run list --repo <repository> --status queued` and `--status
* in_progress`, two calls whatever the number of orphans. Null when that
* cannot be known — a list failed, did not print a JSON array of runs, or
* filled its page (`LIVE_RUN_LIST_LIMIT`, so a live run could be past it) —
* and the caller then views each run itself (fail closed: unknown is never
* read as "not live").
*/
async function liveRunIds(deps, repository) {
	const ids = /* @__PURE__ */ new Set();
	for (const state of CANCELLABLE_ORPHAN_STATES) {
		let r;
		try {
			r = await gh(deps, [
				"run",
				"list",
				"--repo",
				repository,
				"--status",
				state,
				"--limit",
				String(LIVE_RUN_LIST_LIMIT),
				"--json",
				"databaseId,status"
			]);
		} catch {
			return null;
		}
		if (r.code !== 0) return null;
		let parsed;
		try {
			parsed = JSON.parse(r.stdout);
		} catch {
			return null;
		}
		if (!Array.isArray(parsed) || parsed.length >= LIVE_RUN_LIST_LIMIT) return null;
		for (const run of parsed) {
			const id = run?.databaseId;
			if (!isRunId(id)) return null;
			ids.add(id);
		}
	}
	return ids;
}
/**
* What this PROCESS (one command invocation) remembers about an orphaned
* run (keyed per exact entry, see `orphanKey`):
* - `settled` (with the `line` printed) — a decision no later view can
*   change: the run is gone, or the entry is invalid (no repository, a
*   repository that is not owner/name, a run id that is not a positive
*   integer, no rule_hash or head_sha). It is never viewed again, and its
*   line is printed again on every pass.
* - `ended` (with `checkedAt` and the `line` printed) — the run was viewed,
*   found ended, and that was printed ("already ended; left alone"); every
*   later pass that finds it still ended prints the line again. `gh run rerun` reruns a run
*   under the SAME run id, so an ended run is still checked on every pass,
*   but cheaply (F-019): within `ENDED_ORPHAN_RECHECK_MS` of its last view,
*   a pass reads the repository's queued and in_progress run ids once
*   (`liveRunIds`, two gh calls per repository however many orphans it has)
*   and views the run again only when it is among them, or when that list
*   could not be read. A rerun is so viewed, checked and cancelled on the
*   first pass that sees it live, like any live orphan (judge point b).
*   After the window it is viewed again whatever the list says, and one
*   still ended is printed again and left alone. So every orphan left alone
*   is printed on every pass, and no queued or in_progress owned orphan is
*   ever left uncancelled by the memo.
* A run this process cancelled is not remembered: a later pass that still
* sees it queued or in_progress (the cancel in flight, or a rerun under the
* same id between two polls) cancels it again, since a repeated cancel is
* harmless and a skipped one leaves an orphan running.
* A run whose view or cancel failed, a live run whose title did not prove it
* the gate's, and a live run not yet queued or in_progress are not in it, so
* the next pass views them again and cancels any that now passes the
* ownership check (F-015). Closing the entries server-side is not this
* module's (the server API is out of scope).
*/
const settledOrphanRuns = /* @__PURE__ */ new Map();
/**
* The `settledOrphanRuns` key of one entry:
* `<link_id>:<repository>#<run_id>@<rule_hash>/<head_sha>` (a null or missing
* field is empty). A decision is cached per exact entry.
*/
function orphanKey(orphan) {
	return `${orphan.link_id}:${orphan.repository ?? ""}#${String(orphan.run_id)}@${orphan.rule_hash ?? ""}/${orphan.head_sha ?? ""}`;
}
/**
* Cancel every `orphaned_runs` entry whose run is still queued or in
* progress AND whose title proves it is the gate's, with `gh run cancel <id>
* --repo <its repository>`, and print `cancelled run <id>: <reason>`.
*
* The proof is the token the orphan was DISPATCHED under, never the gate's
* current one: a whole title token beginning `<levr_gate>.<the entry's own
* rule_hash>.` (so a `rule_changed` orphan matches its OLD rule_hash), and
* the entry's own `head_sha` as another whole token (a `rebound` orphan's
* may differ from the live attempt's). See `runTitleOwnedBy`.
*
* Everything else is printed and left alone: an entry whose `rule_hash` or
* `head_sha` is null or missing (never a fallback to any sha), a live run
* whose title does not prove it is the gate's, a run that already ended or
* is gone, and an entry with no repository, a repository that is not
* `owner/name` (`CI_REPOSITORY_PATTERN`) or a run_id that is not a positive
* integer. An entry whose run cannot be viewed is printed and left for the
* next `status`, `wait` or `run`, and so is a live run in a state other than
* `queued` or `in_progress` (`waiting`, `pending`, `requested`). An entry
* listed twice in one pass is checked once and the repeat is printed. Across
* passes `settledOrphanRuns` says which entries are never viewed again (only
* gone runs and invalid entries) and which ended runs, inside
* `ENDED_ORPHAN_RECHECK_MS` of their last view, are checked against the
* repository's live run ids (`liveRunIds`) instead of viewed, and viewed
* again only when listed live or when the list cannot be read. Every other
* entry, and so every orphan last seen live, is viewed on every pass, and
* cancelled whenever that view finds it queued or in_progress and owned.
*/
async function cancelOrphanedRuns(deps, orphanedRuns) {
	const cancelled = [];
	const memo = settledOrphanRuns;
	const settle = (key, line) => {
		deps.out(line);
		memo.set(key, {
			state: "settled",
			line
		});
	};
	const seenThisPass = /* @__PURE__ */ new Set();
	const liveByRepo = /* @__PURE__ */ new Map();
	const liveIn = (repository) => {
		let live = liveByRepo.get(repository);
		if (!live) {
			live = liveRunIds(deps, repository);
			liveByRepo.set(repository, live);
		}
		return live;
	};
	for (const orphan of orphanedRuns) {
		const key = orphanKey(orphan);
		if (seenThisPass.has(key)) {
			deps.out(`orphaned run ${String(orphan.run_id)} (${orphan.reason}) is listed again; checked once above`);
			continue;
		}
		seenThisPass.add(key);
		const known = memo.get(key);
		if (known?.state === "settled") {
			deps.out(known.line);
			continue;
		}
		if (known?.state === "ended" && orphan.repository && deps.now() - known.checkedAt < ENDED_ORPHAN_RECHECK_MS) {
			const live = await liveIn(orphan.repository);
			if (live && !live.has(orphan.run_id)) {
				deps.out(known.line);
				continue;
			}
		}
		if (!orphan.repository) {
			settle(key, `orphaned run ${String(orphan.run_id)} (${orphan.reason}) names no repository; left alone`);
			continue;
		}
		if (!isRepository(orphan.repository) || !isRunId(orphan.run_id)) {
			settle(key, `orphaned run ${JSON.stringify(orphan.run_id)} names repository ${JSON.stringify(orphan.repository)}, which is not an owner/name github.com repository and a positive run id; left alone`);
			continue;
		}
		if (!orphan.rule_hash || !orphan.head_sha) {
			settle(key, `orphaned run ${orphan.run_id} (${orphan.reason}) lists no ${!orphan.rule_hash ? "rule_hash" : "head_sha"}, so its title cannot prove it is the gate's; left alone`);
			continue;
		}
		let view;
		try {
			view = await viewRun(deps, orphan.repository, orphan.run_id);
		} catch (error) {
			deps.out(`orphaned run ${orphan.run_id}: could not view it (${errorText(error)}); the next levr gates status, wait or run tries again`);
			continue;
		}
		if (view.kind === "gone") {
			settle(key, `orphaned run ${orphan.run_id} (${orphan.reason}) is gone; left alone`);
			continue;
		}
		if (!isLiveRunState(view.run.status)) {
			const line = `orphaned run ${orphan.run_id} (${orphan.reason}) already ended; left alone`;
			deps.out(line);
			memo.set(key, {
				state: "ended",
				checkedAt: deps.now(),
				line
			});
			continue;
		}
		memo.delete(key);
		const owner = {
			linkId: orphan.link_id,
			ruleHash: orphan.rule_hash,
			sha: orphan.head_sha
		};
		if (!runTitleOwnedBy(view.run.displayTitle ?? "", owner)) {
			deps.out(notOwned(orphan.repository, orphan.run_id, view.run.displayTitle ?? "", owner).message);
			continue;
		}
		if (!CANCELLABLE_ORPHAN_STATES.includes(view.run.status)) {
			deps.out(`orphaned run ${orphan.run_id} (${orphan.reason}) is ${view.run.status}, not queued or in_progress; left alone, and the next levr gates status, wait or run checks it again`);
			continue;
		}
		if (await cancelRun(deps, orphan.repository, orphan.run_id)) {
			cancelled.push(orphan.run_id);
			deps.out(orphan.reason === GATE_WAIVED_REASON ? `cancelled run ${orphan.run_id}: the gate was waived; its CI run was cancelled` : `cancelled run ${orphan.run_id}: ${orphan.reason}`);
		} else deps.out(`could not cancel orphaned run ${orphan.run_id} (${orphan.reason}); run: ${cancelCommand(orphan.repository, orphan.run_id)}`);
	}
	return cancelled;
}
function errorText(error) {
	return error instanceof Error ? error.message : String(error);
}
/** The receipt for one link in a report response. */
function receiptFor(response, linkId) {
	return response.receipts?.find((r) => r.link_id === linkId) ?? null;
}
/** The op an attempt was issued with, parsed fail_closed. */
function parseCiOp(raw) {
	const parsed = CiWorkflowOpSchema.safeParse(raw);
	if (!parsed.success) throw new CiWorkflowError("INVALID_OP", `fail_closed: not a ci_workflow op: ${parsed.error.issues.map((i) => `${i.path.join(".") || "(op)"} ${i.message}`).join("; ")}`);
	return parsed.data;
}
/** The marker binding of an in_progress gate, fail_closed. */
function bindingOf(gate) {
	const p = gate.in_progress;
	if (!p || !isRunId(p.run_id) || !isRepository(p.repository) || !p.head_sha || !CI_SHA_PATTERN.test(p.head_sha)) throw new CiWorkflowError("NO_ATTEMPT", `fail_closed: gate ${gate.link_id} is in_progress with no complete run binding (run_id ${JSON.stringify(p?.run_id ?? null)}, repository ${JSON.stringify(p?.repository ?? null)}, head_sha ${JSON.stringify(p?.head_sha ?? null)}); nothing was run for it`);
	return {
		run_id: p.run_id,
		repository: p.repository,
		head_sha: p.head_sha,
		run_url: p.run_url ?? "",
		...p.rule_hash ? { rule_hash: p.rule_hash } : {}
	};
}
/**
* Check one in_progress gate once and file its report: a check-in while the
* run is queued or running, the final report once it completed. Every value
* the report echoes (`rule_hash`, `repository`, `head_sha`) is the attempt's
* own, and `gh` is called with the attempt's `repository`. The check-in is
* filed on every call whatever the interval: the server throttles the write,
* not the staleness check, so a redeploy shows here as `STALE_RULE`.
*/
async function checkInProgressGate(deps, issueId, gate, followDepth = 0) {
	const binding = bindingOf(gate);
	const op = gate.in_progress?.op ? parseCiOp(gate.in_progress.op) : null;
	const view = await viewRun(deps, binding.repository, binding.run_id);
	const owner = {
		linkId: gate.link_id,
		ruleHash: binding.rule_hash ?? null,
		sha: binding.head_sha
	};
	if (view.kind === "found" && !runTitleOwnedBy(view.run.displayTitle ?? "", owner)) throw notOwned(binding.repository, binding.run_id, view.run.displayTitle ?? "", owner);
	const body = await ciRunBody(deps, {
		run_id: binding.run_id,
		repository: binding.repository,
		head_sha: binding.head_sha,
		run_url: binding.run_url || `https://github.com/${binding.repository}/actions/runs/${binding.run_id}`
	}, view, op?.required_jobs ?? [], owner);
	const response = await deps.api.reportCiRun(issueId, {
		gate_type: "ci_workflow",
		link_id: gate.link_id,
		...binding.rule_hash ? { rule_hash: binding.rule_hash } : {},
		ci_run: body
	});
	return outcomeOfReceipt(deps, issueId, gate.link_id, receiptFor(response, gate.link_id), binding.run_id, body.run_url, followDepth);
}
/**
* What a receipt means for the gate (`settleReceipt` in wait.ts): a verdict,
* still in_progress, superseded on STALE_RULE, the recorded verdict after an
* ATTEMPT_ALREADY_REPORTED, the new run followed after a RUN_ID_MISMATCH, or
* refused.
*/
function outcomeOfReceipt(deps, issueId, linkId, receipt, runId, runUrl, followDepth = 0) {
	return settleReceipt(deps.api, issueId, linkId, receipt, {
		run_id: runId,
		run_url: runUrl
	}, (gate, depth) => checkInProgressGate(deps, issueId, gate, depth), followDepth);
}
/** Print one gate's outcome. */
function describeOutcome(outcome) {
	switch (outcome.state) {
		case "in_progress": return `${outcome.link_id}: in_progress (run ${outcome.run_id} ${outcome.run_url})`;
		case "pass":
		case "fail": return `${outcome.link_id}: ${outcome.state}${outcome.run_id ? ` (run ${outcome.run_id})` : ""}`;
		case "superseded":
			if (isWaivedOutcome(outcome)) return `${outcome.link_id}: waived (${GATE_WAIVED_REASON}): the gate was waived, so its CI run${outcome.run_id ? ` ${outcome.run_id}` : ""} no longer counts and is cancelled`;
			return `${outcome.link_id}: superseded (${outcome.reason})${outcome.run_id ? `, run ${outcome.run_id}` : ""}`;
		case "refused": return `${outcome.link_id}: refused ${outcome.code}: ${outcome.reason}`;
		case "recorded": return `${outcome.link_id}: recorded${outcome.run_id ? ` (run ${outcome.run_id})` : ""}; gate status ${outcome.status}, which is not a verdict yet`;
	}
}
/**
* Failure codes that say nothing about the gate: a gh hiccup, a Levr API
* error, the server's gate registry not loading. One of them keeps the gate
* pending; `MAX_TRANSIENT_FAILURES` in a row refuses it.
*/
const TRANSIENT_CODES = new Set([
	"GH_FAILED",
	"API_FAILED",
	"GATE_REGISTRY_UNAVAILABLE",
	"ATTEMPT_NOT_RECORDED"
]);
/**
* The outcome of a gate this shell did not finish and that is no longer
* in_progress: its recorded verdict, else null (the caller refuses it).
*
* Never `recorded` (F-001, ENG-13998): gate status carries no evidence that
* THIS attempt was reported. A gate that is not in_progress, has no verdict
* and no issued attempt is just as likely superseded (`rule_changed`,
* `gate_run_completed`) or expired with nothing recorded, and reading that
* as settled would exit 0 on a run nobody judged. Only an
* `ATTEMPT_ALREADY_REPORTED` receipt proves a report (`settleReceipt`), so
* DEC-4750 (a recorded non-verdict exits 0) holds there.
*/
function finishedElsewhere(gate) {
	if (gate.in_progress) return null;
	const verdict = recordedVerdict(gate);
	return verdict ? {
		state: verdict,
		link_id: gate.link_id
	} : null;
}
/** Consecutive transient failures of one gate before it is refused. */
const MAX_TRANSIENT_FAILURES = 5;
/**
* One pass of `levr gates status` / one poll of `levr gates wait`: read
* `GET gate-status` (never verify), check each in_progress gate once and file
* its check-in or final report, print a gate whose report comes back
* `STALE_RULE` as superseded (the receipt decides: a `stale` or
* `stale_unchecked` flag on the read never overrides an accepted check-in),
* then re-read `GET gate-status` and cancel its `orphaned_runs` that are
* still queued or running.
*
* A transient failure (`TRANSIENT_CODES`) keeps the gate in_progress and is
* counted in `transient` (per link, across polls); the
* `maxTransient`-th (default `MAX_TRANSIENT_FAILURES`) in a row refuses it.
* Any other answer resets the count. The one-shot `gates status` passes 1:
* with no later poll to retry, a transient failure is refused at once, so a
* persistent gh or API failure never exits 0 (F-043, ENG-13951).
*
* A tracked gate (`only`) that is no longer in_progress takes its recorded
* verdict; with none it is refused `NO_ATTEMPT`, since gate status cannot
* show that its attempt was reported rather than superseded or expired
* (F-001, ENG-13998).
*/
async function checkIssueCiGates(deps, issueId, only, transient = /* @__PURE__ */ new Map(), maxTransient = MAX_TRANSIENT_FAILURES) {
	const status = await deps.api.gateStatus(issueId);
	const outcomes = [];
	for (const gate of status.gates) {
		if (only && !only.has(gate.link_id)) continue;
		if (!gate.in_progress) {
			if (!only) continue;
			const outcome$1 = finishedElsewhere(gate) ?? {
				state: "refused",
				link_id: gate.link_id,
				code: "NO_ATTEMPT",
				reason: "the gate is not in_progress and has no recorded verdict: its attempt was superseded, expired or replaced by a new issued one"
			};
			deps.out(describeOutcome(outcome$1));
			outcomes.push(outcome$1);
			continue;
		}
		let outcome;
		try {
			outcome = await checkInProgressGate(deps, issueId, gate);
		} catch (error) {
			if (!(error instanceof CiWorkflowError)) throw error;
			outcome = {
				state: "refused",
				link_id: gate.link_id,
				code: error.code,
				reason: error.message
			};
		}
		if (outcome.state === "refused" && TRANSIENT_CODES.has(outcome.code)) {
			const failures = (transient.get(gate.link_id) ?? 0) + 1;
			transient.set(gate.link_id, failures);
			if (failures < maxTransient) {
				deps.out(`${gate.link_id}: transient ${outcome.code} (${failures}/${maxTransient} in a row), still in_progress; the next poll tries again: ${outcome.reason}`);
				outcome = {
					state: "in_progress",
					link_id: gate.link_id,
					run_id: gate.in_progress.run_id ?? 0,
					run_url: gate.in_progress.run_url ?? ""
				};
			}
		} else transient.delete(gate.link_id);
		deps.out(describeOutcome(outcome));
		outcomes.push(outcome);
	}
	await cancelOrphanedRuns(deps, (outcomes.some((o) => o.state === "superseded") ? await deps.api.gateStatus(issueId) : status).orphaned_runs);
	return outcomes;
}
/** `bindRun`'s answer for a reused run already bound to a reported attempt. */
const SPENT_RUN = Symbol("spent run");
/**
* `bindRun`'s answer for a reused run whose VIEWED state no longer meets the
* reuse contract (`isReusableState`): it ended cancelled, skipped, stale or
* timed_out, or is gone, after `gh run list` showed it reusable.
*/
const UNREUSABLE_RUN = Symbol("unreusable run");
/**
* Run one `ci_workflow` op: preflight, claim, dispatch or find, file the
* begin report, then (unless `background`) watch the run and file the final
* report.
*
* - Preflight, all read-only and all BEFORE the claim: `gh` present and
*   logged in; the dispatch target (upstream remote, ref, repository); `sha`
*   (the op's, else HEAD) is the pushed head of the upstream ref, else
*   `SHA_NOT_PUSHED_HEAD`. A refused preflight (a forgotten push) takes no
*   claim, so pushing and re-running works at once (F-001). A claim is
*   only ever taken last, and handed back (`releaseClaim`) on any way out
*   before a begin binds a run, Ctrl-C included.
* - Claim (ClaimGateAttempt, `POST gate-claims`) comes BEFORE anything is
*   dispatched, and only for an ISSUED attempt. A shell that loses the claim
*   (`ATTEMPT_ALREADY_CLAIMED`) dispatches nothing and reads the winner's run
*   from `GET gate-status`.
* - Find (skipped under `--rerun`): the newest run of the workflow on the ref
*   whose title tokens carry the sha and the dispatch key prefix, in a state
*   of `REUSABLE_RUN_STATES`, and not listed in `orphaned_runs`. A
*   cancelled, skipped, stale or timed_out run is never reused: a new run is
*   dispatched.
* - The begin report binds the run (`ci_run`: `run_id`, `repository`,
*   `head_sha` = the gated sha, `run_url`) under the claim token. A begin
*   refused for a run THIS shell dispatched cancels that run, so nothing is
*   left running bound to no attempt; so does a throw from viewing the run,
*   building the body or filing the begin (F-002), after which the error is
*   rethrown. A cancel that fails prints the exact `gh run cancel` command.
* - `--rerun` on an attempt already in_progress goes to `rerunInProgress`.
*   Without it, an attempt in_progress on a run for another commit than the
*   one gated now (`headMovedFrom`) is refused HEAD_MOVED, never followed.
* - Every `orphaned_runs` entry still queued or in_progress is cancelled at
*   the start (`cancelOrphanedRuns`).
*/
async function runCiWorkflowOp(rawOp, ctx) {
	const { deps } = ctx;
	const op = parseCiOp(rawOp);
	const issueId = ctx.issueId ?? op.issue_id;
	const status = await deps.api.gateStatus(issueId);
	await cancelOrphanedRuns(deps, status.orphaned_runs);
	const gate = status.gates.find((g) => g.link_id === op.levr_gate);
	if (gate?.in_progress) {
		if (ctx.rerun) return rerunInProgress(ctx, issueId, gate);
		const moved = await headMovedFrom(deps, gate);
		if (moved) throw headMovedError(issueId, gate, moved);
		deps.out(`${op.levr_gate}: already in_progress on run ${gate.in_progress.run_id ?? "(unknown)"}`);
		return ctx.background ? inProgressOutcome(gate) : watchGate(ctx, issueId, op.levr_gate);
	}
	const ruleHash = ctx.ruleHash ?? gate?.issued_rule_hash ?? null;
	if (!ruleHash || /\s/.test(ruleHash)) throw new CiWorkflowError("NO_ATTEMPT", `fail_closed: gate ${op.levr_gate} has no issued attempt to run; run levr gates run <issue> to issue one.`);
	await preflightGh(deps);
	const target = await resolveDispatchTarget(deps, op.ref);
	const sha = await resolveSha(deps, op.sha);
	await ensurePushedHead(deps, target, sha);
	const claim = await deps.api.claimGateAttempt(issueId, {
		link_id: op.levr_gate,
		rule_hash: ruleHash
	});
	if (!claim.ok) {
		if (claim.code !== "ATTEMPT_ALREADY_CLAIMED") throw new CiWorkflowError("API_FAILED", `fail_closed: gate-claims refused (${claim.code}): ${claim.message}`);
		deps.out(`${op.levr_gate}: another shell holds the claim (ATTEMPT_ALREADY_CLAIMED); dispatching nothing`);
		const winner = (await deps.api.gateStatus(issueId)).gates.find((g) => g.link_id === op.levr_gate);
		if (winner?.in_progress) {
			deps.out(`${op.levr_gate}: following run ${winner.in_progress.run_id ?? "(unknown)"} ${winner.in_progress.run_url ?? ""}`.trimEnd());
			return ctx.background ? inProgressOutcome(winner) : watchGate(ctx, issueId, op.levr_gate);
		}
		const settled = winner && winner.issued_rule_hash == null ? finishedElsewhere(winner) : null;
		if (settled) {
			deps.out(`${op.levr_gate}: the claim winner recorded ${settled.state}`);
			return settled;
		}
		return {
			state: "refused",
			link_id: op.levr_gate,
			code: "ATTEMPT_ALREADY_CLAIMED",
			reason: "another shell holds the claim and has not bound a run yet"
		};
	}
	const claimToken = claim.claim_token;
	let begun = false;
	let released = false;
	let unbound = null;
	let locating = false;
	const release = async (why) => {
		if (begun || released) return;
		released = true;
		await releaseClaim(deps, issueId, {
			link_id: op.levr_gate,
			rule_hash: ruleHash,
			claim_token: claimToken
		}, why);
	};
	const offInterrupt = deps.onInterrupt?.(async () => {
		const orphan = unbound;
		if (!orphan && locating) deps.out(`interrupted while dispatching ${op.workflow} on ${target.ref}: a run may have started that nothing will follow. Check gh run list --repo ${target.repository} --workflow ${op.workflow} and cancel it.`);
		if (orphan && !begun) try {
			let unboundConfirmed = false;
			try {
				unboundConfirmed = (await deps.api.gateStatus(issueId)).gates.find((g) => g.link_id === op.levr_gate)?.in_progress?.run_id !== orphan.run_id;
			} catch (error) {
				deps.out(`left run ${orphan.run_id} running after the interrupt: could not read whether it was bound (${errorText(error)}). If it was not, run: ` + cancelCommand(orphan.repository, orphan.run_id));
			}
			if (unboundConfirmed) {
				const ok = await cancelRun(deps, orphan.repository, orphan.run_id);
				deps.out(ok ? `cancelled run ${orphan.run_id}: interrupted before it was bound` : `could not cancel run ${orphan.run_id} after the interrupt; run: ` + cancelCommand(orphan.repository, orphan.run_id));
			}
		} catch (error) {
			deps.out(`could not cancel run ${orphan.run_id} after the interrupt (${errorText(error)}); run: ` + cancelCommand(orphan.repository, orphan.run_id));
		}
		await release("interrupted");
	});
	let failure = null;
	try {
		deps.out(`${op.levr_gate}: workflow ${op.workflow}, ref ${target.ref}, inputs ${JSON.stringify(op.inputs)}`);
		let run = null;
		if (!ctx.rerun) {
			run = pickReusableRun(await listRuns(deps, target.repository, op.workflow, target.ref), sha, op.levr_gate, ruleHash, new Set(status.orphaned_runs.map((o) => o.run_id)));
			if (run) deps.out(`${op.levr_gate}: reusing run ${run.databaseId}`);
		}
		const bindRun = async (run$1, dispatchedHere) => {
			const binding = {
				run_id: run$1.databaseId,
				repository: target.repository,
				head_sha: sha,
				run_url: `https://github.com/${target.repository}/actions/runs/${run$1.databaseId}`
			};
			if (dispatchedHere) unbound = binding;
			const owner = {
				linkId: op.levr_gate,
				ruleHash,
				sha
			};
			const buildBegin = async () => {
				return ciRunBody(deps, binding, await viewRun(deps, binding.repository, binding.run_id), op.required_jobs, owner);
			};
			const fileBegin = async (body) => {
				return {
					begin: body,
					response: await deps.api.reportCiRun(issueId, {
						gate_type: "ci_workflow",
						link_id: op.levr_gate,
						rule_hash: ruleHash,
						claim_token: claimToken,
						ci_run: body
					})
				};
			};
			let filed;
			if (dispatchedHere) {
				const attempt = await cancelOnThrow(deps, issueId, op.levr_gate, binding, "the begin report", buildBegin, fileBegin);
				if (attempt.kind === "bound") {
					begun = true;
					return ctx.background ? {
						state: "in_progress",
						link_id: op.levr_gate,
						run_id: binding.run_id,
						run_url: binding.run_url
					} : watchGate(ctx, issueId, op.levr_gate);
				}
				filed = attempt.value;
			} else {
				const view = await viewRun(deps, binding.repository, binding.run_id);
				if (view.kind === "gone" || !isReusableState(view.run) || !isReuseCandidate({ displayTitle: view.run.displayTitle ?? "" }, sha, op.levr_gate, ruleHash)) return UNREUSABLE_RUN;
				filed = await fileBegin(await ciRunBody(deps, binding, view, op.required_jobs, owner));
			}
			const { begin, response } = filed;
			const receipt = receiptFor(response, op.levr_gate);
			if (!dispatchedHere && receipt?.accepted === false && receipt.code === "ATTEMPT_ALREADY_REPORTED") return SPENT_RUN;
			if (!receipt?.accepted) {
				if (dispatchedHere) {
					const ok = await cancelRun(deps, binding.repository, binding.run_id);
					deps.out(ok ? `cancelled run ${binding.run_id}: begin refused (${receipt?.code ?? "no receipt"})` : `could not cancel run ${binding.run_id}; run: ${cancelCommand(binding.repository, binding.run_id)}`);
				}
				return outcomeOfReceipt(deps, issueId, op.levr_gate, receipt, binding.run_id, begin.run_url);
			}
			begun = true;
			deps.out(`${op.levr_gate}: in_progress (run ${binding.run_id} ${begin.run_url})`);
			if (begin.status === "completed" || !ctx.background) return watchGate(ctx, issueId, op.levr_gate);
			return {
				state: "in_progress",
				link_id: op.levr_gate,
				run_id: binding.run_id,
				run_url: begin.run_url
			};
		};
		for (;;) {
			const dispatchedHere = run === null;
			if (!run) {
				locating = true;
				run = await dispatchAndLocate(deps, op, target, sha, ruleHash);
				locating = false;
			}
			const outcome = await bindRun(run, dispatchedHere);
			if (outcome === UNREUSABLE_RUN) {
				deps.out(`${op.levr_gate}: run ${run.databaseId} is no longer reusable; dispatching a new run`);
				run = null;
				continue;
			}
			if (outcome !== SPENT_RUN) return outcome;
			deps.out(`${op.levr_gate}: run ${run.databaseId} is bound to an attempt already reported; dispatching a new run`);
			run = null;
		}
	} catch (error) {
		failure = error;
		throw error;
	} finally {
		await release(failure === null ? "no run was bound" : `the dispatch or begin failed: ${errorText(failure)}`);
		offInterrupt?.();
	}
}
/**
* Hand back a claim no run was bound under (`POST gate-claims/release`).
* NO_CLAIM (no claim, or no longer issued) and ATTEMPT_IN_PROGRESS (a begin
* bound a run after all) mean there is nothing to release. Any other answer
* or a throw is printed and swallowed: the claim's lease ends on its own,
* and the caller's own error and exit code stand.
*/
async function releaseClaim(deps, issueId, body, why) {
	const api = deps.api;
	if (!api.releaseGateClaim) {
		deps.out(`${body.link_id}: could not release the claim (no release call); a retry waits for its lease to end`);
		return;
	}
	try {
		const r = await api.releaseGateClaim(issueId, body);
		if (r.ok) deps.out(`${body.link_id}: released the claim (${why})`);
		else if (r.code !== "NO_CLAIM" && r.code !== "ATTEMPT_IN_PROGRESS") deps.out(`${body.link_id}: could not release the claim (${r.code}: ${r.message}); a retry waits for its lease to end`);
	} catch (error) {
		deps.out(`${body.link_id}: could not release the claim (${errorText(error)}); a retry waits for its lease to end`);
	}
}
/**
* Build a report for the run this call dispatched (`binding`), then file it.
*
* - A throw while building (viewing the run, building the body) means the
*   server was never asked: cancel the run, print it, rethrow.
* - A throw while filing may come after the server committed (the answer was
*   lost), so gate status is re-read first (F-009). The gate bound to this
*   run: the server accepted it, so nothing is cancelled and this returns
*   `bound`. Bound to another run, or to none: cancel, print, rethrow. Gate
*   status unreadable too: nothing is cancelled (it may be bound); the exact
*   `gh run cancel` command is printed, and the error rethrown.
*
* A cancel that fails prints the exact `gh run cancel` command.
*/
async function cancelOnThrow(deps, issueId, linkId, binding, what, build, file) {
	let built;
	try {
		built = await build();
	} catch (error) {
		await cancelAfter(deps, binding, what, error);
		throw error;
	}
	try {
		return {
			kind: "filed",
			value: await file(built)
		};
	} catch (error) {
		let boundRunId;
		try {
			boundRunId = (await deps.api.gateStatus(issueId)).gates.find((g) => g.link_id === linkId)?.in_progress?.run_id ?? null;
		} catch {
			deps.out(`${what} failed (${errorText(error)}) and gate status could not be read, so run ${binding.run_id} may be bound and was not cancelled. If it is bound to no attempt, run: ` + cancelCommand(binding.repository, binding.run_id));
			throw error;
		}
		if (boundRunId === binding.run_id) {
			deps.out(`${linkId}: ${what} failed (${errorText(error)}), but the server bound run ${binding.run_id}; it was not cancelled`);
			return { kind: "bound" };
		}
		await cancelAfter(deps, binding, what, error);
		throw error;
	}
}
/** Cancel `binding`'s run after `what` failed, and print what happened. */
async function cancelAfter(deps, binding, what, error) {
	const ok = await cancelRun(deps, binding.repository, binding.run_id);
	deps.out(ok ? `cancelled run ${binding.run_id}: ${what} failed (${errorText(error)})` : `could not cancel run ${binding.run_id} after ${what} failed; run: ` + cancelCommand(binding.repository, binding.run_id));
}
function inProgressOutcome(gate) {
	return {
		state: "in_progress",
		link_id: gate.link_id,
		run_id: gate.in_progress?.run_id ?? 0,
		run_url: gate.in_progress?.run_url ?? ""
	};
}
/**
* Watch one gate until its attempt has a verdict: check it, file the check-in
* or the final report, and repeat every `WATCH_POLL_INTERVAL_MS` while it is
* in_progress, up to `watchTimeoutMs` (default 6 h). Orphaned runs are
* cancelled on every pass.
*/
async function watchGate(ctx, issueId, linkId) {
	const { deps } = ctx;
	const budget = ctx.watchTimeoutMs ?? 360 * 60 * 1e3;
	const start = deps.now();
	const transient = /* @__PURE__ */ new Map();
	for (;;) {
		const [outcome] = await checkIssueCiGates(deps, issueId, new Set([linkId]), transient);
		if (!outcome) return {
			state: "refused",
			link_id: linkId,
			code: "NO_ATTEMPT",
			reason: "the gate is no longer on the issue"
		};
		if (outcome.state !== "in_progress") return outcome;
		if (deps.now() - start >= budget) return outcome;
		await deps.sleep(WATCH_POLL_INTERVAL_MS);
	}
}
/**
* `--rerun` on an attempt already in_progress. Verify hands out no command
* for it, so the op, `repository`, `run_id` and `rule_hash` come from
* `GET gate-status`. In this order:
*
* 1. No claim. Refuse `REPOSITORY_MISMATCH`, dispatching nothing, when the
*    checkout's upstream repository is not the attempt's `repository`. Run
*    the preflight (gh, and the sha is the pushed head).
* 2. Dispatch the new run with a fresh `dispatch_id` and find it by its own
*    full dispatch key.
* 3. File the rebind: `rerun: true`, `previous_run_id` = the bound run, and
*    `ci_run` naming the new run.
* 4. Accepted: only NOW cancel the old run (`gh run cancel <old> --repo
*    <marker repository>`) and print it, so no shell watching the old run
*    sees it cancelled before the attempt moved — and only once its title
*    passes the ownership check (`runTitleOwnedBy`). A failed cancel leaves
*    it in `orphaned_runs` for the next status, wait or run. A throw while
*    viewing the new run, building its body or filing the rebind cancels the
*    NEW run (never the bound one) and rethrows.
* 5. Refused (`ATTEMPT_ALREADY_REPORTED`, `RUN_ID_MISMATCH`, `STALE_RULE`):
*    cancel the run just dispatched at once and print
*    `cancelled run <new>: rerun lost to <code>`, then re-read gate status
*    and follow the winning run when the gate is still in_progress, else
*    exit on the recorded verdict. The live run comes first: a rerun is
*    usually of a failed gate, so its old fail stays recorded while the
*    winner's run is live (F-043, ENG-13996). If that
*    cancel fails, print the exact `gh run cancel` command and fail (exit 1).
*/
async function rerunInProgress(ctx, issueId, gate) {
	const { deps } = ctx;
	const bound = bindingOf(gate);
	const op = parseCiOp(gate.in_progress?.op);
	const ruleHash = bound.rule_hash;
	if (!ruleHash) throw new CiWorkflowError("NO_ATTEMPT", `fail_closed: gate ${gate.link_id} is in_progress with no rule_hash`);
	const moved = await headMovedFrom(deps, gate);
	if (moved) throw headMovedError(issueId, gate, moved);
	const resolved = await resolveDispatchTarget(deps, op.ref);
	if (resolved.repository.toLowerCase() !== bound.repository.toLowerCase()) throw new CiWorkflowError("REPOSITORY_MISMATCH", `this checkout's upstream is ${resolved.repository}, but the attempt's run is in ${bound.repository}. Re-run from a checkout of ${bound.repository}. Nothing was dispatched.`);
	const target = {
		...resolved,
		repository: bound.repository
	};
	await preflightGh(deps);
	await ensurePushedHead(deps, target, bound.head_sha);
	const run = await dispatchAndLocate(deps, op, target, bound.head_sha, ruleHash);
	const binding = {
		run_id: run.databaseId,
		repository: bound.repository,
		head_sha: bound.head_sha,
		run_url: `https://github.com/${bound.repository}/actions/runs/${run.databaseId}`
	};
	const owner = {
		linkId: gate.link_id,
		ruleHash,
		sha: bound.head_sha
	};
	const attempt = await cancelOnThrow(deps, issueId, gate.link_id, binding, "the rebind report", async () => {
		return ciRunBody(deps, binding, await viewRun(deps, binding.repository, binding.run_id), op.required_jobs, owner);
	}, async (built) => {
		return {
			body: built,
			response: await deps.api.reportCiRun(issueId, {
				gate_type: "ci_workflow",
				link_id: gate.link_id,
				rule_hash: ruleHash,
				rerun: true,
				previous_run_id: bound.run_id,
				ci_run: built
			})
		};
	});
	if (attempt.kind === "bound") {
		await cancelReboundRun(deps, bound, owner, binding.run_id);
		if (ctx.background) return {
			state: "in_progress",
			link_id: gate.link_id,
			run_id: binding.run_id,
			run_url: binding.run_url
		};
		return watchGate(ctx, issueId, gate.link_id);
	}
	const { body, response } = attempt.value;
	const receipt = receiptFor(response, gate.link_id);
	if (receipt?.accepted) {
		await cancelReboundRun(deps, bound, owner, binding.run_id);
		deps.out(`${gate.link_id}: in_progress (run ${binding.run_id} ${body.run_url})`);
		if (ctx.background) return {
			state: "in_progress",
			link_id: gate.link_id,
			run_id: binding.run_id,
			run_url: body.run_url
		};
		return watchGate(ctx, issueId, gate.link_id);
	}
	const code = receipt?.code ?? "NO_RECEIPT";
	if (await cancelRun(deps, binding.repository, binding.run_id)) deps.out(`cancelled run ${binding.run_id}: rerun lost to ${code}`);
	else {
		deps.out(`could not cancel run ${binding.run_id} (rerun lost to ${code}); run: ` + cancelCommand(binding.repository, binding.run_id));
		throw new CiWorkflowError("CANCEL_FAILED", `run ${binding.run_id} is bound to no attempt and could not be cancelled`);
	}
	const now = await deps.api.gateStatus(issueId);
	const current = now.gates.find((g) => g.link_id === gate.link_id);
	const staleChecked = current?.in_progress?.stale === true && current.in_progress.stale_unchecked !== true;
	if (current?.in_progress && !staleChecked) {
		deps.out(`${gate.link_id}: following run ${current.in_progress.run_id ?? "(unknown)"}`);
		return ctx.background ? inProgressOutcome(current) : watchGate(ctx, issueId, gate.link_id);
	}
	const verdict = recordedVerdict(current);
	if (verdict) return {
		state: verdict,
		link_id: gate.link_id
	};
	await cancelOrphanedRuns(deps, now.orphaned_runs);
	if (code === "STALE_RULE") return {
		state: "superseded",
		link_id: gate.link_id,
		run_id: receipt?.run_id ?? bound.run_id,
		reason: receipt?.superseded_reason ?? "rule_changed"
	};
	return {
		state: "refused",
		link_id: gate.link_id,
		code,
		reason: receipt?.reason ?? "the rerun was refused"
	};
}
/**
* PR #4815 review 4699056056 — whether `gate`'s in_progress run was
* dispatched for another commit than the one this checkout gates now (the
* op's pinned `sha`, else `git rev-parse HEAD`): a push since the dispatch.
* Null when they are the same. fail_closed: an incomplete run binding is
* NO_ATTEMPT and an unreadable HEAD is GIT_FAILED, never "not moved".
*/
async function headMovedFrom(deps, gate) {
	const bound = bindingOf(gate);
	const head = await resolveSha(deps, (gate.in_progress?.op ? parseCiOp(gate.in_progress.op) : null)?.sha);
	return head === bound.head_sha ? null : {
		bound: bound.head_sha,
		head,
		run_id: bound.run_id
	};
}
/**
* PR #4815 review — `--rerun` on a moved run cancels the old run, then
* dispatches HEAD, which `ensurePushedHead` refuses when HEAD is not the
* pushed head: the CI run would be lost for nothing. This runs the SAME
* check BEFORE anything is cancelled; a refusal (SHA_NOT_PUSHED_HEAD, with
* the push message) leaves the old run alone.
*/
async function assertMovedHeadPushed(deps, gate, moved) {
	const op = gate.in_progress?.op ? parseCiOp(gate.in_progress.op) : null;
	const bound = bindingOf(gate);
	await preflightGh(deps);
	const resolved = await resolveDispatchTarget(deps, op?.ref);
	if (resolved.repository.toLowerCase() !== bound.repository.toLowerCase()) throw new CiWorkflowError("REPOSITORY_MISMATCH", `this checkout's upstream is ${resolved.repository}, but the attempt's run is in ${bound.repository}. Re-run from a checkout of ${bound.repository}. Nothing was dispatched.`);
	await ensurePushedHead(deps, {
		...resolved,
		repository: bound.repository
	}, moved.head);
}
/** The refusal for following or rerunning a run bound to another commit. */
function headMovedError(issueId, gate, moved) {
	return new CiWorkflowError("HEAD_MOVED", `gate ${gate.link_id} is in_progress on run ${moved.run_id} for commit ${moved.bound}, but this checkout is at ${moved.head}, so that run does not test it. Run levr gates run ${issueId} --rerun to cancel run ${moved.run_id} and dispatch a new run for ${moved.head}, or levr gates wait ${issueId} to follow run ${moved.run_id} for ${moved.bound}. Nothing was dispatched.`);
}
/** How long `retireMovedRun` waits for a cancelled run to complete. */
const RETIRE_POLL_BUDGET_MS = 12e4;
/**
* `--rerun` on a gate whose run is bound to another commit than HEAD
* (`headMovedFrom`). The server never moves an attempt to another commit,
* so the run is retired instead, and the caller then re-verifies (which
* issues a fresh attempt) and dispatches HEAD under it:
*
* 1. The run's title must pass the ownership check (`runTitleOwnedBy`),
*    else RUN_NOT_OWNED and nothing is cancelled.
* 2. A run still queued or running is cancelled with `gh run cancel`; a
*    cancel that fails is CANCEL_FAILED with the exact command.
* 3. The gate is checked every `DISPATCH_POLL_INTERVAL_MS` (as `gates
*    status` does: a check-in while the cancel lands, then the final report,
*    which the server records as a fail, `no_verdict`), up to
*    `RETIRE_POLL_BUDGET_MS`. Returns that outcome; `in_progress` when the
*    cancel had not completed in time.
*/
async function retireMovedRun(deps, issueId, gate) {
	const bound = bindingOf(gate);
	const owner = {
		linkId: gate.link_id,
		ruleHash: bound.rule_hash ?? null,
		sha: bound.head_sha
	};
	const view = await viewRun(deps, bound.repository, bound.run_id);
	if (view.kind === "found") {
		if (!runTitleOwnedBy(view.run.displayTitle ?? "", owner)) throw notOwned(bound.repository, bound.run_id, view.run.displayTitle ?? "", owner);
		if (isLiveRunState(view.run.status)) {
			if (!await cancelRun(deps, bound.repository, bound.run_id)) throw new CiWorkflowError("CANCEL_FAILED", `run ${bound.run_id} (commit ${bound.head_sha}) could not be cancelled; run: ${cancelCommand(bound.repository, bound.run_id)}, then re-run`);
			deps.out(`cancelled run ${bound.run_id}: it tests ${bound.head_sha}, not HEAD`);
		}
	}
	const start = deps.now();
	for (;;) {
		const outcome = await checkInProgressGate(deps, issueId, gate);
		if (outcome.state !== "in_progress") return outcome;
		if (deps.now() - start >= RETIRE_POLL_BUDGET_MS) return outcome;
		await deps.sleep(DISPATCH_POLL_INTERVAL_MS);
	}
}
/**
* Cancel the run a rebind moved the attempt off, once its title passes the
* ownership check. A run that cannot be viewed, is gone, already ended, is
* not this gate's, or will not cancel is printed and left (it stays in
* `orphaned_runs`, which the next status, wait or run handles).
*/
async function cancelReboundRun(deps, bound, owner, newRunId) {
	let view;
	try {
		view = await viewRun(deps, bound.repository, bound.run_id);
	} catch (error) {
		deps.out(`could not view run ${bound.run_id} (${errorText(error)}); it stays in orphaned_runs and the next levr gates status, wait or run cancels it`);
		return;
	}
	if (view.kind === "gone" || !isLiveRunState(view.run.status)) return;
	if (!runTitleOwnedBy(view.run.displayTitle ?? "", owner)) {
		deps.out(notOwned(bound.repository, bound.run_id, view.run.displayTitle ?? "", owner).message);
		return;
	}
	if (await cancelRun(deps, bound.repository, bound.run_id)) deps.out(`cancelled run ${bound.run_id}: rebound to run ${newRunId}`);
	else deps.out(`could not cancel run ${bound.run_id}; it stays in orphaned_runs and the next levr gates status, wait or run cancels it`);
}

//#endregion
export { CiWorkflowError, DISPATCH_POLL_BUDGET_MS, DISPATCH_POLL_INTERVAL_MS, ENDED_ORPHAN_RECHECK_MS, EXEC_TIMEOUT_MS, INTERRUPT_EXIT_CODE, LIVE_RUN_LIST_LIMIT, LOG_FAILED_TIMEOUT_MS, LOG_TAIL_PER_JOB_BYTES, LOG_TAIL_TOTAL_BYTES, MAX_TRANSIENT_FAILURES, RETIRE_POLL_BUDGET_MS, REUSABLE_RUN_STATES, TRANSIENT_CODES, WATCH_POLL_INTERVAL_MS, assertMovedHeadPushed, cancelCommand, cancelOrphanedRuns, cancelRun, checkInProgressGate, checkIssueCiGates, ciRunBody, describeOutcome, dispatchKey, dispatchKeyPrefix, ensurePushedHead, errorText, execFileRunner, execTimeoutFor, failedLogTails, finishedElsewhere, headMovedError, headMovedFrom, isLiveRunState, isRepository, isReusableState, isReuseCandidate, isRunId, listRuns, liveRunIds, newDispatchId, onProcessInterrupt, orphanKey, outcomeOfReceipt, parseCiOp, pickReusableRun, preflightGh, productionDeps, receiptFor, releaseClaim, repositoryFromRemoteUrl, repositoryOfRemote, rerunInProgress, resolveDispatchTarget, resolveSha, resolveUpstream, retireMovedRun, runCiWorkflowOp, runTitleOwnedBy, settledOrphanRuns, tailBytes, viewRun };