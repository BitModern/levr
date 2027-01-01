import { CiWorkflowParamsSchema } from "./gate-op-Dq1Xue2z.js";
import { JUDGE_FAMILIES, JUDGE_PRESET_BINARIES, JUDGE_PRESET_IDS, UX_FLOW_JUDGE_KEY, VerificationTechniqueSchema, customJudgeNameRefusal, isJudgePresetId, isVerificationTechnique } from "./verification-technique-Cq-cy8cY.js";
import { z } from "zod";

//#region ../shared/dist/constants/related-type.constants.js
/**
* Related type constants for polymorphic entities (attachments, label assignments, etc.)
*
* These are the normalized short-form related_type values used in the database.
* The old Levr PHP format ('App\\Models\\Test') has been replaced with simple strings ('test').
*/
/**
* Map of entity names to their related_type database values.
* Use RELATED_TYPE_MAP.Test instead of hardcoding 'test'.
*/
const RELATED_TYPE_MAP = {
	Test: "test",
	Step: "step",
	Folder: "folder",
	Plan: "plan",
	Defect: "defect",
	Requirement: "requirement",
	RunResult: "run_result",
	RunResultStep: "run_result_step",
	ImportJob: "import_job",
	Run: "run",
	Issue: "issue",
	Project: "project",
	Initiative: "initiative",
	Cycle: "cycle",
	Staged: "staged",
	DataSet: "data_set",
	RunResultVariant: "run_result_variant",
	ResearchStep: "research_step",
	ProjectUpdate: "project_update",
	AutomationRunResult: "automation_run_result",
	Unlinked: "unlinked"
};
/**
* Array of allowed related type values (for validation/enum)
*/
const RELATED_TYPES = Object.values(RELATED_TYPE_MAP);

//#endregion
//#region ../shared/dist/constants/file-upload.constants.js
/** Maximum file size in bytes (50 MB) */
const MAX_FILE_SIZE = 50 * 1024 * 1024;

//#endregion
//#region ../shared/dist/constants/provider-type.constants.js
/**
* LLM provider type enum + display-name map.
*
* Single source of truth shared between `apps/backender` (provider/profile
* services, seeds) and `apps/client` (profile form dropdowns, synced-profile
* provider-name display). The backender re-exports these from
* `provider-type.enum.ts` for backward compatibility; the client imports them
* from `@levr/shared` directly.
*
* NOTE: `ProviderTypeApiBaseUrl` is intentionally NOT moved here — it is
* backend-only (no client needs default provider base URLs) and stays local to
* `apps/backender/src/provider/provider-type.enum.ts`.
*/
var ProviderType;
(function(ProviderType$1) {
	ProviderType$1[ProviderType$1["OpenAI"] = 1] = "OpenAI";
	ProviderType$1[ProviderType$1["Anthropic"] = 2] = "Anthropic";
	ProviderType$1[ProviderType$1["Groq"] = 3] = "Groq";
	ProviderType$1[ProviderType$1["Gemini"] = 4] = "Gemini";
	ProviderType$1[ProviderType$1["FireworksAI"] = 5] = "FireworksAI";
	ProviderType$1[ProviderType$1["MistralAI"] = 6] = "MistralAI";
	ProviderType$1[ProviderType$1["OpenRouter"] = 7] = "OpenRouter";
})(ProviderType || (ProviderType = {}));
const ProviderTypeNames = {
	[ProviderType.OpenAI]: "OpenAI",
	[ProviderType.Anthropic]: "Anthropic",
	[ProviderType.Groq]: "Groq",
	[ProviderType.Gemini]: "Gemini",
	[ProviderType.FireworksAI]: "FireworksAI",
	[ProviderType.MistralAI]: "MistralAI",
	[ProviderType.OpenRouter]: "OpenRouter"
};

//#endregion
//#region ../shared/dist/constants/browser-capture-kinds.js
/**
* Levr Browser capture kinds (ENG-7189 D1): the one place that says what each
* kind of browser capture is — its stored and wire types, file name, size
* cap, label and viewer. The router's reserve/finalise, the MCP "not saved"
* note, the gateway attach binding and the web client's Captures list all
* read this registry; none of them branches on a tool name.
*
* A capture tool names its kind on its `@levr/browser-protocol` spec
* (`captureKind`, a plain string: the extension never imports this package).
* Backender's `browser-captures.spec.ts` checks both sides list the same
* tools.
*
* Pure data, browser-safe, no imports.
*/
const MIB = 1024 * 1024;
const OCTET_STREAM = "application/octet-stream";
/**
* The slowest uplink a full-size capture upload is given time for: about
* 1.4 Mbit/s, so a 50 MiB recording gets 300 s (ENG-7189 D5, R1-C6).
*/
const CAPTURE_MIN_UPLINK_BITS_PER_SECOND = 14e5;
/** How long `maxBytes` takes at the minimum uplink, in whole seconds (ms). */
function uploadTimeoutFor(maxBytes) {
	return Math.ceil(maxBytes * 8 / CAPTURE_MIN_UPLINK_BITS_PER_SECOND) * 1e3;
}
const CAPTURE_KINDS = Object.freeze({
	screenshot: {
		id: "screenshot",
		labelKey: "browserCaptures.kindScreenshot",
		label: "Screenshot",
		noun: "screenshot",
		tools: ["browser_screenshot", "browser_screenshot_focused_tab"],
		mime: "image/png",
		uploadMime: "image/png",
		ext: "png",
		filenamePrefix: "screenshot",
		maxBytes: 50 * MIB,
		viewer: "image",
		formats: { jpeg: {
			mime: "image/jpeg",
			uploadMime: "image/jpeg",
			ext: "jpg"
		} },
		toolLabels: { browser_screenshot_focused_tab: {
			labelKey: "browserCaptures.kindFocusedTab",
			label: "Screenshot of the focused tab"
		} }
	},
	trace: {
		id: "trace",
		labelKey: "browserCaptures.kindTrace",
		label: "Performance trace",
		noun: "trace",
		tools: ["browser_stop_performance_trace"],
		mime: "application/json",
		uploadMime: OCTET_STREAM,
		ext: "json",
		filenamePrefix: "trace",
		maxBytes: 50 * MIB,
		uploadTimeoutMs: uploadTimeoutFor(50 * MIB),
		viewer: "trace"
	},
	console: {
		id: "console",
		labelKey: "browserCaptures.kindConsole",
		label: "Console log",
		noun: "console log",
		tools: ["browser_save_console_logs"],
		mime: "application/json",
		uploadMime: OCTET_STREAM,
		ext: "json",
		filenamePrefix: "console",
		maxBytes: 5 * MIB,
		viewer: "console"
	},
	har: {
		id: "har",
		labelKey: "browserCaptures.kindHar",
		label: "Network log",
		noun: "network log",
		tools: ["browser_save_har"],
		mime: "application/json",
		uploadMime: OCTET_STREAM,
		ext: "har",
		filenamePrefix: "network",
		maxBytes: 25 * MIB,
		uploadTimeoutMs: uploadTimeoutFor(25 * MIB),
		viewer: "har"
	},
	screencast: {
		id: "screencast",
		labelKey: "browserCaptures.kindRecording",
		label: "Recording",
		noun: "recording",
		tools: ["browser_stop_recording"],
		mime: "video/webm",
		uploadMime: "video/webm",
		ext: "webm",
		filenamePrefix: "recording",
		maxBytes: 50 * MIB,
		uploadTimeoutMs: uploadTimeoutFor(50 * MIB),
		viewer: "video"
	},
	action_trace: {
		id: "action_trace",
		labelKey: "browserCaptures.kindActionTrace",
		label: "Action trace",
		noun: "action trace",
		tools: ["browser_stop_trace"],
		mime: "application/x-ndjson",
		uploadMime: OCTET_STREAM,
		ext: "jsonl",
		filenamePrefix: "trace-actions",
		maxBytes: 25 * MIB,
		uploadTimeoutMs: uploadTimeoutFor(25 * MIB),
		viewer: "action_trace"
	},
	demo_screencast: {
		id: "demo_screencast",
		labelKey: "browserCaptures.kindDemoRecording",
		label: "Demo recording",
		noun: "demo recording",
		tools: [],
		mime: "video/webm",
		uploadMime: "video/webm",
		ext: "webm",
		filenamePrefix: "demo",
		maxBytes: 1024 * MIB,
		uploadTimeoutMs: uploadTimeoutFor(1024 * MIB),
		viewer: "video",
		multipart: true,
		variantOf: "screencast"
	},
	demo_frames: {
		id: "demo_frames",
		labelKey: "browserCaptures.kindDemoFrames",
		label: "Demo frames",
		noun: "demo frame bundle",
		tools: [],
		mime: "application/x-tar",
		uploadMime: OCTET_STREAM,
		ext: "tar",
		filenamePrefix: "demo-frames",
		maxBytes: 1024 * MIB,
		uploadTimeoutMs: uploadTimeoutFor(1024 * MIB),
		viewer: "download",
		multipart: true,
		variantOf: "screencast"
	},
	evidence_frames: {
		id: "evidence_frames",
		labelKey: "browserCaptures.kindEvidenceFrames",
		label: "Recording frames",
		noun: "recording frame bundle",
		tools: [],
		mime: "application/x-tar",
		uploadMime: OCTET_STREAM,
		ext: "tar",
		filenamePrefix: "evidence-frames",
		maxBytes: 64 * MIB,
		uploadTimeoutMs: uploadTimeoutFor(64 * MIB),
		viewer: "download",
		multipart: true,
		variantOf: "screencast"
	}
});
/** Every tool of every kind. */
const CAPTURE_KIND_TOOLS = Object.freeze(Object.values(CAPTURE_KINDS).flatMap((kind) => kind.tools));
/** Every wire Content-Type a capture upload may carry. */
const CAPTURE_UPLOAD_MIMES = Object.freeze([...new Set(Object.values(CAPTURE_KINDS).flatMap((kind) => [kind.uploadMime, ...Object.values(kind.formats ?? {}).map((f) => f.uploadMime)]))]);

//#endregion
//#region ../shared/dist/constants/first-task-nudge.constants.js
/**
* The day-after first-task nudge email's opt-out (ENG-6396, plan ENG-6341
* D13 — user decision 2026-10-12).
*
* The nudge is a one-time getting-started email, not a notification: it is
* sent by DEFAULT and is independent of `notification_preference` (whose
* email channel stays opt-in). A person stops it with
* `user_preference.first_task_nudge_email = false`, from Settings >
* Notifications or the one-click link in the email itself. The server job
* and the web client read the column through `wantsFirstTaskNudge`, and the
* email's link is built from `FIRST_TASK_NUDGE_OPT_OUT_PATH`, which the
* settings page recognises.
*/
/** The settings section that holds the toggle. */
const FIRST_TASK_NUDGE_SETTINGS_SECTION = "notifications";
/** Query parameter the email's opt-out link carries. */
const FIRST_TASK_NUDGE_OPT_OUT_PARAM = "opt-out";
/** The value of `FIRST_TASK_NUDGE_OPT_OUT_PARAM` that turns the nudge off. */
const FIRST_TASK_NUDGE_OPT_OUT_VALUE = "first-task-email";
/**
* Workspace-relative path of the email's one-click opt-out link (append it to
* `<client>/w/<url_key>`). Opening it turns the nudge off for the signed-in
* person and shows the setting, where it can be turned back on.
*/
const FIRST_TASK_NUDGE_OPT_OUT_PATH = `/settings/${FIRST_TASK_NUDGE_SETTINGS_SECTION}?${FIRST_TASK_NUDGE_OPT_OUT_PARAM}=${FIRST_TASK_NUDGE_OPT_OUT_VALUE}`;

//#endregion
//#region ../shared/dist/estimates/estimate-scale.js
/**
* T-shirt stored integer → label. 0 is the allow-zero tier.
*
* The gaps (no 4, 6, 7, …) are the point: these are Fibonacci values, not
* positions. `intToLabel` falls back to the raw number for anything absent, so
* a legacy ordinal that escaped the migration renders as "4" rather than
* silently masquerading as a size.
*/
const TSHIRT_LABEL_BY_INT = {
	0: "-",
	1: "XS",
	2: "S",
	3: "M",
	5: "L",
	8: "XL",
	13: "XXL",
	21: "XXXL"
};
const TSHIRT_INT_BY_LABEL = Object.fromEntries(Object.entries(TSHIRT_LABEL_BY_INT).map(([int, label]) => [label, Number(int)]));

//#endregion
//#region ../shared/dist/cycles/status-fixtures.js
/** Offset applied to fixture numbers so they cannot collide with real cycles. */
const ORDERING_NUMBER_BASE = 8100;
const ORDERING_FIXTURES = [
	{
		key: "renumbered",
		start_date: "2026-05-01",
		end_date: "2026-05-14",
		number: ORDERING_NUMBER_BASE + 5,
		because: "oldest start_date but the HIGHEST number — a back-dated create, a reassigned number, or an import. `number` ordering wrongly puts it first"
	},
	{
		key: "oldest",
		start_date: "2026-06-01",
		end_date: "2026-06-14",
		number: ORDERING_NUMBER_BASE + 1,
		because: "falls outside a window of 3 under the canonical ordering"
	},
	{
		key: "mid",
		start_date: "2026-06-15",
		end_date: "2026-06-28",
		number: ORDERING_NUMBER_BASE + 2,
		because: "the third and last member of the canonical window"
	},
	{
		key: "tied-early",
		start_date: "2026-07-01",
		end_date: "2026-07-14",
		number: ORDERING_NUMBER_BASE + 3,
		because: "shares a start_date with `tied-late`; the LOWER number, so it sorts second of the pair under DESC"
	},
	{
		key: "tied-late",
		start_date: "2026-07-01",
		end_date: "2026-07-14",
		number: ORDERING_NUMBER_BASE + 4,
		because: "shares a start_date with `tied-early`; the HIGHER number, so the tiebreaker must place it first"
	}
];

//#endregion
//#region ../shared/dist/feedback/feedback-ask-decision.js
const MS_PER_DAY = 1440 * 60 * 1e3;

//#endregion
//#region ../shared/dist/runs/automation-retention.js
/** The newest runs of every source are always kept. Not configurable. */
const AUTOMATION_RETENTION_FLOOR = 10;
/**
* The floor again: a lower cap would never take effect.
* @alias
*/
const AUTOMATION_RETENTION_MAX_RUNS_MIN = AUTOMATION_RETENTION_FLOOR;
const AUTOMATION_RETENTION_MAX_RUNS_MAX = 1e4;
/**
* The stored value of the retention setting. Strict: an unknown key is a
* malformed value, not something to carry along silently.
*/
const AutomationRetentionSettingSchema = z.object({
	days: z.union([
		z.literal(30),
		z.literal(90),
		z.literal(180)
	]),
	maxRunsPerSource: z.number().int().min(AUTOMATION_RETENTION_MAX_RUNS_MIN).max(AUTOMATION_RETENTION_MAX_RUNS_MAX)
}).strict();
/**
* 350 runs per source keeps about 30 days of the busiest staging CI source
* (bitmodern5, 2026-11-05 dry run); 100 kept only about 9. Chosen by David
* on ENG-4833: a cap can be lowered later, but raising it never brings back
* runs that were already archived.
*/
const AUTOMATION_RETENTION_DEFAULTS = Object.freeze({
	days: 90,
	maxRunsPerSource: 350
});

//#endregion
//#region ../shared/dist/runs/ci-log-redaction.js
const CI_LOG_TOKEN_PATTERNS = [
	{
		re: /\bghs_[0-9]+_[A-Za-z0-9_.-]{8,}/g,
		replacement: "[REDACTED]"
	},
	{
		re: /\bgh[pousr]_[A-Za-z0-9]{8,}/g,
		replacement: "[REDACTED]"
	},
	{
		re: /\bgithub_pat_[A-Za-z0-9_]{8,}/g,
		replacement: "[REDACTED]"
	},
	{
		re: /\btq_[A-Za-z0-9]{20,}/g,
		replacement: "[REDACTED]"
	},
	{
		re: /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
		replacement: "$1 [REDACTED]"
	}
];
const REDACTED = "[REDACTED]";
/**
* A maximal run of base64url characters and dots: the only text a bare JWT
* can live in. The class has no trailer, so the regex never backtracks.
*/
const DOTTED_RUN = /[A-Za-z0-9_.-]+/g;
/** The shortest header segment (`eyJ` plus 8) and body/signature segment. */
const JWT_HEADER_MIN = 11;
const JWT_SEGMENT_MIN = 8;
/**
* Where a bare JWT header may start in `segment` (a run of base64url
* characters with no dot): the leftmost `eyJ` at the segment's start or right
* after a `-`, the two places where `\b` holds before `e` inside a run. The
* leftmost one has the longest remainder, so it is the only one worth trying.
*/
function jwtHeaderStart(segment) {
	if (segment.startsWith("eyJ")) return 0;
	const at = segment.indexOf("-eyJ");
	return at < 0 ? -1 : at + 1;
}
/**
* Mask bare JWTs (an Actions OIDC token, a Levr OAuth access token) in one
* dotted run: an `eyJ` header of 11 or more characters, then two dot-led
* segments of 8 or more, matching exactly what
* `/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g` did, in
* one pass over the run.
*/
function maskJwtsInRun(run) {
	if (!run.includes("eyJ")) return run;
	const segments = run.split(".");
	const out = [];
	let i = 0;
	while (i < segments.length) {
		const seg = segments[i];
		const start = jwtHeaderStart(seg);
		if (start >= 0 && seg.length - start >= JWT_HEADER_MIN && i + 2 < segments.length && segments[i + 1].length >= JWT_SEGMENT_MIN && segments[i + 2].length >= JWT_SEGMENT_MIN) {
			out.push(seg.slice(0, start) + REDACTED);
			i += 3;
		} else {
			out.push(seg);
			i += 1;
		}
	}
	return out.join(".");
}
/**
* Mask GitHub tokens, Levr `tq_` personal access tokens, `Bearer` values and
* bare JWTs in `text`. Pure and linear in `text`; text with none of them is
* returned unchanged.
*/
function redactCiLogTokens(text) {
	let out = text;
	for (const { re, replacement } of CI_LOG_TOKEN_PATTERNS) out = out.replace(re, replacement);
	return out.replace(DOTTED_RUN, maskJwtsInRun);
}
/**
* [issue:ENG-15931] [issue:ENG-15962] The masked END of `text`, at most
* `keepChars` characters long: the tail a caller stores.
*
* The WHOLE of `text` is masked first and only then cut, so the cut never
* hides a credential from the masker: a token straddling the cut, however
* long (a JWT with a 30,000-character payload included), is matched whole
* and replaced before anything is dropped, and no fragment of it survives.
* The cut counts characters of the MASKED text, so the result is exactly
* `keepChars` long whenever the masked text is at least that long, whatever
* masking did before the cut.
*
* Masking changes length both ways: a long token becomes the 10-character
* `[REDACTED]`, but a short one grows (`Bearer abcdefgh` → `Bearer
* [REDACTED]`). The bound is enforced here, so the result is never longer
* than `keepChars`. A cut may start inside a `[REDACTED]` marker (it then
* starts with the marker's end, never with credential text) and never
* starts on the low half of a surrogate pair.
*
* Cost is linear in `text.length` (`redactCiLogTokens`); the server's only
* caller passes a `log_tail` the schema caps at `CI_LOG_TAIL_MAX_CHARS`.
*
* @throws RangeError when `keepChars` is not a finite number (NaN or
*   ±Infinity), which no caller can mean as a length.
*/
function redactCiLogWindow(text, keepChars) {
	if (!Number.isFinite(keepChars)) throw new RangeError(`redactCiLogWindow: keepChars must be a finite number (got ${String(keepChars)}).`);
	const keep = Math.max(0, Math.floor(keepChars));
	const masked = redactCiLogTokens(text);
	if (masked.length <= keep) return masked;
	const tail = masked.slice(masked.length - keep);
	const first = tail.charCodeAt(0);
	return first >= 56320 && first <= 57343 ? tail.slice(1) : tail;
}

//#endregion
//#region ../shared/dist/runs/gate-command-pattern.js
/** Package managers, fetchers, interpreters, shells, and wrappers. */
const PATTERN_WRAPPER_PROGRAMS = [
	"yarn",
	"npm",
	"pnpm",
	"bun",
	"npx",
	"node",
	"deno",
	"tsx",
	"ts-node",
	"python",
	"python3",
	"ruby",
	"perl",
	"sh",
	"bash",
	"zsh",
	"pwsh",
	"env",
	"sudo",
	"timeout",
	"nice",
	"xargs"
];
/**
* Sub-fetchers and inline-code flags. A wrapper whose first fixed positional
* is one of these, or another wrapper, is too broad unless a later fixed
* positional is a real argument. Inline-code flags refuse even then.
*/
const PATTERN_SUB_FETCHERS = [
	"dlx",
	"exec",
	"x",
	"node",
	"run-script",
	"eval"
];
const PATTERN_INLINE_CODE_FLAGS = [
	"-e",
	"-c",
	"-p",
	"--eval",
	"--print",
	"--input-type"
];
/** git subcommands that do not modify the repository. */
const GIT_READ_ONLY_SUBCOMMANDS = [
	"status",
	"diff",
	"log",
	"show",
	"rev-parse",
	"ls-files",
	"blame",
	"grep",
	"describe",
	"shortlog",
	"name-rev",
	"cat-file",
	"rev-list",
	"version",
	"help",
	"annotate",
	"for-each-ref",
	"merge-base",
	"check-ignore",
	"check-attr",
	"count-objects",
	"var",
	"interpret-trailers"
];
const WRAPPERS = new Set(PATTERN_WRAPPER_PROGRAMS);
const SUB_FETCHERS = new Set(PATTERN_SUB_FETCHERS);
const INLINE_FLAGS = new Set(PATTERN_INLINE_CODE_FLAGS);
const GIT_READ_ONLY = new Set(GIT_READ_ONLY_SUBCOMMANDS);

//#endregion
//#region ../shared/dist/runs/evidence-utilities.js
/**
* Evidence Utilities — shared logic for creating issue_test_evidence records
* when execution results change status.
*
* Used by the backend (tq/run/run-result-variant.service.ts) after rollup
* to automatically record evidence. Can also be used by the client for
* optimistic evidence creation.
*/
/**
* The evidence vocabulary — the TypeScript source of truth (ENG-4257 D1).
*
* Mirrors BOTH per-table Postgres enums (`issue_test_evidence_evidence_type_enum`
* and `issue_automation_test_evidence_evidence_type_enum`), which are extended
* SEPARATELY — per-table enums are the codebase convention and the generator
* mints `{table}_{column}_enum`. The three-way agreement spec in
* `apps/backender/src/tq/evidence/evidence-vocabulary-agreement.spec.ts`
* asserts this tuple set-equals `Object.values` of both generated enums, so a
* value added to the specs without running codegen, or to one enum and not the
* other, fails a test instead of diverging silently.
*
* `superseded` is a RETRACTION, not an observation: a previously recorded
* verdict has been withdrawn (result reset to Retest/Pending, or its run
* deleted). The ledger is append-only and never mutates history — a retraction
* is a newer row that outranks the verdict it withdraws. (The one exception
* is a REWORDING, never a new observation: the ENG-5030 data migration
* retypes `pending` rows written for blocked results to `blocked` in place,
* because appending would stamp a fresh recorded_at and falsely outrank a
* later verdict.)
*
* `override` and `not_applicable` are EXCUSES, not observations either
* (ENG-4187): a human accepted the link's state and authorized completion
* anyway (`override`), or declared that the test cannot apply to this issue
* (`not_applicable`). Both carry a required `reason`, assert nothing about
* execution, and stand until newer evidence supersedes them. They classify to
* the `waived` verdict in link-verification.ts — never to `verified`, so the
* coverage widget does not count a waived link as covered.
*
* `pending` is an OBLIGATION, and the newest member. A run exists for this
* link and has not answered yet. It is what separates "queued, waiting" from
* "never run", which had no separate word before the vocabulary alignment —
* both read `unverified` and the projection could not tell a user which one
* they were looking at.
*
* It is written where every other verdict is written: run creation and a
* retest append a row, and the real verdict supersedes it by recency. The
* projection never queries `run_result` — `verified` and `failing` do not, and
* `pending` earns its place by working the same way.
*
* `blocked` is the other obligation (ENG-5030). The tester could not run the
* test — something external stopped it — so nothing was observed and an
* answer is still owed, exactly as with `pending`; what the word adds is WHY.
* ENG-5027 wrote `pending` for a Blocked result while Blocked had no storage
* type of its own; with the type real, the ledger says the honest thing.
* Classifies to `blocked` in link-verification.ts: blocks Done like
* `pending`, is not coverage, and never asserts a failure.
*/
const EVIDENCE_TYPES = [
	"detection",
	"pass",
	"fail",
	"regression",
	"verification",
	"flaky",
	"superseded",
	"override",
	"not_applicable",
	"pending",
	"skipped",
	"blocked"
];
/**
* [issue:ENG-6034] Which evidence kinds record an EXECUTION. The rest record a
* DECISION: nobody ran anything, so no executor may be attributed to them. A
* waiver (`override`, legacy `not_applicable`) and a retraction
* (`superseded`) are acts about the obligation; `pending` says an answer is
* owed; `skipped` is an abstention that reads as waived.
*
* `issue_test_evidence.executor_type` is NULL for decision rows. Every writer
* reads this one table — the client-write stamp in
* IssueTestEvidenceService.create, the server writer in
* RunResultVariantService, and the client's display helper
* (`evidenceExecutorType`) — so none can disagree about which rows had an
* executor.
*
* A `Record` over the whole union rather than a list of exceptions: adding a
* kind to `EVIDENCE_TYPES` without deciding here is a compile error, instead
* of the new kind silently defaulting to "an execution" and being stamped.
*/
const IS_EXECUTION = {
	detection: true,
	pass: true,
	fail: true,
	regression: true,
	verification: true,
	flaky: true,
	blocked: true,
	superseded: false,
	override: false,
	not_applicable: false,
	pending: false,
	skipped: false
};
const NOT_EXECUTED_EVIDENCE_TYPES = EVIDENCE_TYPES.filter((t) => !IS_EXECUTION[t]);

//#endregion
//#region ../shared/dist/runs/automation-failure.js
/**
* What counts as an automation FAILURE — defined once (ENG-6017, absorbs
* ENG-6141).
*
* An automation result is a failure when its status is `failed`, `errored`,
* `timed_out` or `interrupted`. Run-level surfaces always agreed on that; the
* test-level signals (health fail rate, worst offenders, suite ranking, flip
* rate, recent-results strip, PR comment) read `failed` alone, so a test that
* only errored, timed out or was interrupted looked healthy. Every consumer
* reads this module instead of keeping its own list:
*
* - backender `RED_AUTOMATION_RESULT_STATUS_TYPES` (gen automation-run-result
*   service) is built from `AUTOMATION_FAILURE_STATUS_TYPES`;
* - `AutomationBuilderService.tallyResult` and the rollup `errored_count` arm
*   (`rollup-aggregate.util.ts`) bucket `AUTOMATION_ERRORED_BUCKET_STATUS_TYPES`;
* - `TestHealthService` (transition and readout) and the client suite widget
*   compute the rate through `automationFailRate`;
* - widget-queries `automationFailRateExpr` is the SQL twin of
*   `automationFailRate` (drift-tested in `dialect-portability.test.ts`);
* - the flip-rate scorer, the recent-results strip and the PR comment list
*   filter on `AUTOMATION_FAILURE_STATUS_TYPES`;
* - the client status pill and the run-detail failed filter.
*
* Pure and browser-safe: no imports.
*/
/** Every automation result status that is a failure. */
const AUTOMATION_FAILURE_STATUS_TYPES = [
	"failed",
	"errored",
	"timed_out",
	"interrupted"
];
const FAILURE_SET = new Set(AUTOMATION_FAILURE_STATUS_TYPES);

//#endregion
//#region ../shared/dist/runs/link-verification.js
/** Latest-evidence types that satisfy a verifies/accepts link. */
const PASSING_EVIDENCE_TYPES = ["pass", "verification"];
/**
* The complement of PASSING_EVIDENCE_TYPES over the full vocabulary (ENG-4257
* D2) — DERIVED, never hand-written, so the coverage widget's inverted SQL
* predicate (D5) is built from the same list the classifier below is total
* over and cannot disagree with it. The partition test in
* link-verification.test.ts pins PASSING ∪ NON_PASSING = EVIDENCE_TYPES and
* PASSING ∩ NON_PASSING = ∅.
*/
const NON_PASSING_EVIDENCE_TYPES = EVIDENCE_TYPES.filter((t) => !PASSING_EVIDENCE_TYPES.includes(t));

//#endregion
//#region ../shared/dist/runs/gate-command-validation.js
/** Plain file and text inspection — the presence and pattern checks. */
const INSPECTION_BINARIES = [
	"grep",
	"test",
	"[",
	"[[",
	"wc",
	"cat",
	"head",
	"tail",
	"awk",
	"sed",
	"sort",
	"uniq",
	"echo",
	"printf",
	"tr",
	"cut",
	"diff",
	"find",
	"ls",
	"xargs",
	"cd",
	"timeout",
	"rg",
	"tee",
	"shellcheck",
	"actionlint",
	"jq",
	"cmp"
];
/**
* Arguments a binary may never be given — second R4 follow-up. `jq` (1.7.1,
* checked) has no in-place option; `-i` / `--in-place` are refused anyway so
* a jq build or wrapper that grew one (as `yq -i` and `sed -i` have) can
* never rewrite a file from a gate. A short-flag cluster holding `i` counts.
*/
const FORBIDDEN_ARGS = new Map([["jq", /(?:^|\s)(?:-[A-Za-z]*i[A-Za-z]*|--in-place)(?:=|\s|$)/]]);
/**
* A short option anywhere in a cluster, attached value or not: `-r x`,
* `-rx`, `-vr x`. A cluster is read only up to the first letter that takes a
* value (`valueLetters`): in `-cfoo.yml` the `c` takes `foo.yml`, so its `o`
* is part of a path, not a flag.
*/
/**
* A command word as a refusal quotes it: whole when it is short and plain,
* otherwise its first SHOWN_WORD_PREFIX characters and its length. A refusal
* reaches the CLI's stderr, CI logs and the server's 400 body, and a quoted,
* escaped, expanded or long word is where a credential sits
* (`--header "Authorization: Bearer …"`; PR #5036 review).
*/
const SHOWN_WORD_MAX = 24;
const SHOWN_WORD_PREFIX = 12;
function shownWord(word) {
	if (word.length <= SHOWN_WORD_MAX && !/["'\\$\s`]/.test(word)) return word;
	return `${word.slice(0, SHOWN_WORD_PREFIX)}\u2026 (${word.length} characters)`;
}
function shortFlagArg(letter, valueLetters) {
	return /* @__PURE__ */ new RegExp(`(?:^|[\\s<>|;&(])-(?:(?![${valueLetters}])[A-Za-z])*${letter}`);
}
/**
* One argument flag, alone, with an attached `=value`, or run into a shell
* operator (`--report-path>x`): anything but another flag-name character
* ends it.
*/
function flagArg(flag) {
	return /* @__PURE__ */ new RegExp(`(?:^|[\\s<>|;&(])${flag.replace(/-/g, "\\-")}(?![A-Za-z0-9_-])`);
}
/**
* The words the shell would pass, split at whitespace AND at the operators
* that end a word (`--config=auto>/tmp/log` passes `--config=auto`), with
* one layer of surrounding quotes removed. A `#` that starts a word begins a
* comment, and a redirection's target (`>--metrics=off`, `2> x`) is a file,
* so neither is an argument.
*/
function argWords(rest) {
	return rest.replace(/(^|\s)#.*$/s, "").replace(/(?:(?<=^|[\s<>|;&()])\d+)?(?:<<?|>>?)&?\s*[^\s<>|;&()]*/g, " ").split(/[\s<>|;&()]+/).filter((word) => word.length > 0).map((word) => word.replace(/^(['"])(.*)\1$/, "$2"));
}
/**
* [issue:ENG-7618 D3.2] A config semgrep fetches from the network: a URL,
* `auto`, or a registry ruleset (`p/…`, `r/…`, `s/…`). Registry rules are
* downloaded at run time and are under the Semgrep Rules License.
*/
function isRemoteSemgrepConfig(value) {
	return /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith("//") || value === "auto" || /^[prs]\//.test(value);
}
/**
* [issue:ENG-7618 D3.2] `semgrep scan` / `opengrep scan` must name a LOCAL
* rule set and turn telemetry off. Without an explicit `--config` semgrep
* picks one from its own default source (`SEMGREP_RULES`, or the registry
* depending on version) and sends metrics. Every spelling is read: `--config
* X`, `--config=X`, `-c X`, `-cX`, `-c=X`, `-f X`, `-fX` and `-f=X` for the
* config, and
* `--metrics X` / `--metrics=X` for metrics, of which the LAST one counts (so
* a trailing `--metrics=on` undoes an earlier `off`).
*/
/**
* semgrep's short options that take a value: `-c`/`-f` config, `-e`
* pattern, `-l` language, `-o` output, `-j` jobs.
*/
const SEMGREP_VALUE_LETTERS = /[cfeloj]/;
/** semgrep's long options that take the next word as their value. */
const SEMGREP_LONG_VALUE_FLAGS = new Set([
	"--pattern",
	"--lang",
	"--output",
	"--jobs",
	"--include",
	"--exclude",
	"--exclude-rule",
	"--severity",
	"--timeout",
	"--timeout-threshold",
	"--max-memory",
	"--max-target-bytes",
	"--max-chars-per-line",
	"--max-lines-per-finding",
	"--baseline-commit",
	"--project-root",
	"--replacement",
	"--sarif-output",
	"--json-output",
	"--text-output",
	"--emacs-output",
	"--vim-output",
	"--gitlab-sast-output",
	"--gitlab-secrets-output",
	"--junit-xml-output"
]);
function semgrepRequiredArgs(rest) {
	const words = argWords(rest);
	const configs = [];
	let metrics;
	for (let i = 0; i < words.length; i++) {
		const word = words[i] ?? "";
		const next = words[i + 1];
		let m;
		if (word === "--") break;
		if (word === "--config") {
			if (next !== void 0) configs.push(next);
			i++;
		} else if (m = /^--config=(.*)$/.exec(word)) configs.push(m[1] ?? "");
		else if (m = /^-([A-Za-z]+)(=?)(.*)$/.exec(word)) {
			const letters = m[1] ?? "";
			const at = letters.search(SEMGREP_VALUE_LETTERS);
			if (at === -1) continue;
			const attached = letters.slice(at + 1) + (m[2] ?? "") + (m[3] ?? "");
			const value = attached.replace(/^=/, "");
			const isConfig = letters[at] === "c" || letters[at] === "f";
			if (attached.length > 0) {
				if (isConfig) configs.push(value);
			} else if (next !== void 0) {
				if (isConfig) configs.push(next);
				i++;
			}
		} else if (word === "--metrics") {
			metrics = next;
			i++;
		} else if (m = /^--metrics=(.*)$/.exec(word)) metrics = m[1];
		else if (SEMGREP_LONG_VALUE_FLAGS.has(word)) i++;
	}
	const named = configs.filter((value) => value.length > 0);
	if (named.length === 0) return "must name a local rule set with --config <path>";
	const globbed = named.find((value) => /[*?[\]{}]/.test(value));
	if (globbed !== void 0) return `may not use the glob config "${shownWord(globbed)}": name the rule set's path`;
	const remote = named.find(isRemoteSemgrepConfig);
	if (remote !== void 0) return `may not use the remote config "${shownWord(remote)}" (a URL, auto, or a p/ r/ s/ registry ruleset); point --config at a local path`;
	if (metrics !== "off") return `must turn telemetry off with --metrics=off (the last --metrics value counts); found ${metrics === void 0 ? "no --metrics argument" : `--metrics=${shownWord(metrics)}`}`;
	return null;
}
/**
* [issue:ENG-8225] `ast-grep scan` may quote ONE word: the value of
* `--inline-rules` (the `{rule}` YAML, which the renderer always
* single-quotes). Any other quoted, escaped or expanded word could hide a
* flag the rule refuses (`'-U'`), so it is refused, as `refuseUncheckable`
* refuses it for the scanners.
*
* The value itself must be exactly one quoted word (masked to `""` by
* `scanShellCommand`), never an unquoted expansion: bash splits a brace
* expansion (`{'…',-U}`) or a variable (`$X`) AFTER this check, and either
* can produce a separate `-U` (review F-001). A plain unquoted word with no
* expansion is left as it is.
*/
function astGrepRequiredArgs(rest) {
	const words = rest.split(/\s+/).filter(Boolean);
	const uncheckable = (w) => w.includes("\"\"") || w.includes("''") || w.includes("\\") || w.includes("$") || /\{[^{}]*(?:,|\.\.)[^{}]*\}/.test(w) || /[*?[]/.test(w);
	for (let i = 0; i < words.length; i++) {
		const w = words[i];
		if (!uncheckable(w)) continue;
		const inlineValue = words[i - 1] === "--inline-rules" ? w : w.startsWith("--inline-rules=") ? w.slice(15) : null;
		if (inlineValue === "\"\"") continue;
		if (inlineValue !== null) return `--inline-rules must be one quoted word (the rule YAML in quotes), never an expansion; found ${shownWord(w)}`;
		return `may quote, escape or expand only the --inline-rules value; found ${shownWord(w)}`;
	}
	return null;
}
const SEMGREP_RULE = {
	globals: /^/,
	allowed: new Set(["scan"]),
	refuseUncheckable: true,
	forbiddenArgs: [
		{
			pattern: flagArg("--output"),
			name: "--output"
		},
		{
			pattern: shortFlagArg("o", "cfelj"),
			name: "-o"
		},
		{
			pattern: /(?:^|[\s<>|;&(])--[a-z0-9-]+-output(?![A-Za-z0-9_-])/,
			name: "--<format>-output"
		},
		{
			pattern: flagArg("--autofix"),
			name: "--autofix"
		},
		{
			pattern: flagArg("--fix"),
			name: "--fix"
		}
	],
	requiredArgs: semgrepRequiredArgs
};
const SUBCOMMAND_ALLOWLISTS = new Map([
	["git", {
		globals: /^(?:(?:-C\s+\S+|--no-pager|--no-optional-locks)\s+)*/,
		allowed: new Set([
			"diff",
			"diff-tree",
			"diff-index",
			"diff-files",
			"log",
			"shortlog",
			"show",
			"show-ref",
			"status",
			"ls-files",
			"ls-tree",
			"ls-remote",
			"grep",
			"rev-parse",
			"rev-list",
			"merge-base",
			"cat-file",
			"blame",
			"for-each-ref",
			"describe",
			"name-rev",
			"check-ignore",
			"check-attr"
		]),
		forbiddenArgs: [{
			pattern: flagArg("--output"),
			name: "--output (it writes a file)"
		}]
	}],
	["helm", {
		globals: /^/,
		allowed: new Set(["lint", "template"])
	}],
	["gitleaks", {
		globals: /^/,
		allowed: new Set(["dir", "detect"]),
		refuseUncheckable: true,
		forbiddenArgs: [
			{
				pattern: flagArg("--report-path"),
				name: "--report-path"
			},
			{
				pattern: flagArg("--diagnostics"),
				name: "--diagnostics"
			},
			{
				pattern: flagArg("--diagnostics-dir"),
				name: "--diagnostics-dir"
			},
			{
				pattern: shortFlagArg("r", "cibfls"),
				name: "-r"
			}
		]
	}],
	["semgrep", SEMGREP_RULE],
	["opengrep", SEMGREP_RULE],
	["ast-grep", {
		globals: /^/,
		allowed: new Set(["scan"]),
		forbiddenArgs: [
			{
				pattern: flagArg("--update-all"),
				name: "--update-all"
			},
			{
				pattern: flagArg("--update"),
				name: "--update"
			},
			{
				pattern: shortFlagArg("U", "rcjABC"),
				name: "-U"
			},
			{
				pattern: flagArg("--interactive"),
				name: "--interactive"
			},
			{
				pattern: shortFlagArg("i", "rcjABC"),
				name: "-i"
			}
		],
		requiredArgs: astGrepRequiredArgs
	}],
	["trivy", {
		globals: /^/,
		allowed: new Set(["fs", "config"]),
		refuseUncheckable: true,
		forbiddenArgs: [
			{
				pattern: flagArg("--output"),
				name: "--output"
			},
			{
				pattern: shortFlagArg("o", "cfst"),
				name: "-o"
			},
			{
				pattern: flagArg("--download-db-only"),
				name: "--download-db-only"
			},
			{
				pattern: flagArg("--download-java-db-only"),
				name: "--download-java-db-only"
			},
			{
				pattern: flagArg("--server"),
				name: "--server"
			},
			{
				pattern: flagArg("--cache-dir"),
				name: "--cache-dir"
			},
			{
				pattern: flagArg("--module-dir"),
				name: "--module-dir"
			},
			{
				pattern: flagArg("--db-repository"),
				name: "--db-repository"
			},
			{
				pattern: flagArg("--java-db-repository"),
				name: "--java-db-repository"
			},
			{
				pattern: flagArg("--checks-bundle-repository"),
				name: "--checks-bundle-repository"
			},
			{
				pattern: flagArg("--cache-backend"),
				name: "--cache-backend"
			},
			{
				pattern: /(?:^|[\s<>|;&(])--redis-[a-z-]+(?![A-Za-z0-9_-])/,
				name: "--redis-*"
			},
			{
				pattern: flagArg("--rekor-url"),
				name: "--rekor-url"
			},
			{
				pattern: flagArg("--sbom-sources"),
				name: "--sbom-sources"
			},
			{
				pattern: flagArg("server"),
				name: "server"
			}
		]
	}]
]);
/**
* ENG-5106 L1 review round 3 F-003 — the utility `xargs` runs: the first word
* after its options, skipping each option's VALUE (`-n 1`, `-I {}`,
* `--max-args 1`; attached forms `-n1`, `--max-args=1` carry their own).
* A prefix regex let `xargs -n 1 test -n` through as a non-`test` command.
*/
const XARGS_SHORT_WITH_VALUE = new Set([
	"a",
	"d",
	"E",
	"I",
	"L",
	"n",
	"P",
	"s"
]);
const XARGS_LONG_WITH_VALUE = new Set([
	"--arg-file",
	"--delimiter",
	"--max-args",
	"--max-procs",
	"--max-chars",
	"--process-slot-var"
]);
/**
* Review round 4 F-004 / F-009 — what `xargs` may run: read-only utilities.
* Parsing every way to reach `test` (bundled `-rn 1`, quoted `'test'`,
* `timeout 5 test`, `env test`, `sh -c 'test …'`) was a losing game; live
* gates use `grep` alone. Anything else is refused.
*/
const XARGS_UTILITIES = new Set([
	"grep",
	"egrep",
	"fgrep",
	"rg",
	"wc",
	"cat",
	"head",
	"tail",
	"ls",
	"basename",
	"dirname",
	"stat",
	"file",
	"echo",
	"printf",
	"sort",
	"uniq",
	"cut",
	"tr",
	"jq"
]);
/**
* The utility `xargs` runs and that utility's own arguments. Quoted words
* arrive already masked to `""` by `scanShellCommand`, so a quoted utility
* is the empty string here — and is refused like any other.
*/
function xargsUtility(args) {
	const words = args.trim().split(/\s+/).filter(Boolean);
	const at = (k) => k < words.length ? {
		utility: words[k],
		rest: words.slice(k + 1).join(" ")
	} : null;
	for (let k = 0; k < words.length; k++) {
		const w = words[k];
		if (w === "--") return at(k + 1);
		if (w.startsWith("--")) {
			if (!w.includes("=") && XARGS_LONG_WITH_VALUE.has(w)) k++;
			continue;
		}
		if (w.startsWith("-") && w.length > 1) {
			for (let j = 1; j < w.length; j++) if (XARGS_SHORT_WITH_VALUE.has(w[j])) {
				if (j === w.length - 1) k++;
				break;
			}
			continue;
		}
		return at(k);
	}
	return null;
}
const baseName = (word) => word.slice(word.lastIndexOf("/") + 1);
function isTestUtility(word) {
	if (word === null) return false;
	const base = baseName(word);
	return base === "test" || base === "[";
}
/**
* The refusal for a subcommand-restricted binary, or null when this use is
* allowed (or the binary is not restricted).
*/
function subcommandRefusal(token, args) {
	const xargsRuns = token === "xargs" ? xargsUtility(args) : null;
	if (xargsRuns !== null && isTestUtility(xargsRuns.utility)) return "\"xargs test\" passes on empty input, so this check cannot fail (ENG-4761). Redeploy the gate: current templates test the search result with test -n \"$(…)\"";
	if (xargsRuns !== null) {
		const utility = baseName(xargsRuns.utility);
		if (!XARGS_UTILITIES.has(utility)) return `"xargs" may only run a read-only utility (${[...XARGS_UTILITIES].join(", ")}), not ` + (utility === "\"\"" || utility === "" ? "a quoted word" : `"${utility}"`);
		return subcommandRefusal(utility, xargsRuns.rest);
	}
	if (FORBIDDEN_ARGS.get(token)?.test(args)) return `"${token}" may not edit a file in place (-i / --in-place)`;
	const rule = SUBCOMMAND_ALLOWLISTS.get(token);
	if (!rule) return null;
	const rest = args.replace(rule.globals, "");
	const sub = rest.split(/\s+/)[0] ?? "";
	if (!rule.allowed.has(sub)) return `"${token} ${sub || "(no subcommand)"}" is not allowed; ${token} may only run ${[...rule.allowed].join(", ")}`;
	const words = rest.split(/\s+/).filter(Boolean);
	const uncheckable = rule.refuseUncheckable ? words.find((w) => {
		if (w.includes("\"\"") || w.includes("\\") || w.includes("$")) return true;
		if (/\{[^{}]*(?:,|\.\.)[^{}]*\}/.test(w)) return true;
		return /[*?[]/.test(w);
	}) : void 0;
	if (uncheckable !== void 0) return `"${token} ${sub}" may not quote, escape or expand an argument (${uncheckable}): the word the shell runs could not be checked`;
	const refusedArg = rule.forbiddenArgs?.find(({ pattern }) => pattern.test(rest));
	if (refusedArg) return `"${token} ${sub}" may not use ${refusedArg.name}`;
	const missing = rule.requiredArgs?.(rest);
	if (missing) return `"${token} ${sub}" ${missing}`;
	return null;
}
/** Interpreters and shells the seeded templates and L3/L4 gates use. */
const INTERPRETER_BINARIES = [
	"node",
	"python3",
	"python",
	"bash",
	"sh",
	"perl",
	"ruby",
	"php"
];
/**
* Package managers, build tools and test runners a command binding may
* supply — review R4-01. Every toolchain the binding docs and specs name
* (`running-gates.mdx`, `gate-bindings.tool.spec.ts`,
* `gate-type-resolver-command-slots.spec.ts`, the toolchain migration).
*/
const GATE_TOOLCHAIN_BINARIES = [
	"yarn",
	"npx",
	"npm",
	"pnpm",
	"bun",
	"bunx",
	"deno",
	"tsc",
	"tsgo",
	"go",
	"cargo",
	"pytest",
	"uv",
	"poetry",
	"pipenv",
	"hatch",
	"tox",
	"phpunit",
	"pest",
	"composer",
	"bundle",
	"rspec",
	"rake",
	"mvn",
	"gradle",
	"dotnet",
	"swift",
	"mix",
	"make"
];
/**
* Semantic judges (L4), invoked directly or piped into — the binaries of the
* judge presets, never a list of its own (ENG-8219): claude and grok used to
* be refused here while the verdict parser read them as judges. A workspace's
* custom judge is not added: its argv travels in `GATE_JUDGE_ARGV`, which
* this validator never reads.
*/
const GATE_JUDGE_BINARIES = JUDGE_PRESET_BINARIES;
/**
* Every binary a gate command may start a command with, in one list — what a
* refusal message names.
*/
const GATE_COMMAND_BINARIES = [
	...INSPECTION_BINARIES,
	...INTERPRETER_BINARIES,
	...GATE_TOOLCHAIN_BINARIES,
	...GATE_JUDGE_BINARIES
];
const ALLOWED_BINARIES = new Set(GATE_COMMAND_BINARIES);
/**
* Shell builtins a command may be. `exit`/`true`/`false` end real gates
* (`…; exit $?`); `set -e`/`set -o pipefail` and `read` are common in
* multi-line checks; `:` is the no-op. `export` is handled separately (it
* must only assign).
*/
const ALLOWED_BUILTINS = new Set([
	"exit",
	"true",
	"false",
	"set",
	"read",
	":"
]);
/**
* Runners a project installs locally and invokes by path — review R4-01
* (`./vendor/bin/phpunit` on prod ENG-113..115, `node_modules/.bin/vitest`).
*/
const PROJECT_LOCAL_RUNNERS = new Set([
	"phpunit",
	"pest",
	"paratest",
	"phpstan",
	"psalm",
	"rspec",
	"rake",
	"vitest",
	"jest",
	"playwright",
	"mocha",
	"tsc",
	"tsx",
	"eslint",
	"pytest"
]);
/**
* Is `token` a project-local runner (`./vendor/bin/phpunit`,
* `vendor/bin/pest`, `./node_modules/.bin/vitest`, `bin/rspec`) or a build
* wrapper checked into the repo (`./gradlew`, `./mvnw`)?
*/
function isProjectLocalTool(token) {
	if (token === "./gradlew" || token === "./mvnw") return true;
	const m = /^(?:\.\/)?(?:vendor\/bin|node_modules\/\.bin|bin)\/([\w.-]+)$/.exec(token);
	return m !== null && PROJECT_LOCAL_RUNNERS.has(m[1]);
}
/** Binaries `!` may negate — review R4-03. */
const NEGATABLE_BINARIES = new Set([
	"grep",
	"test",
	"[",
	"[["
]);
function isAllowedBinary(token) {
	return ALLOWED_BINARIES.has(token) || ALLOWED_BUILTINS.has(token) || token.endsWith("/grep") || isProjectLocalTool(token);
}
/**
* Words after which the next word is again in command position: compound
* openers and `!`. Review round 4 F-001 added `if`, `while`, `until` and `!`
* (`if case x in x) touch M ;; esac; then …` slipped past without them).
*/
const COMMAND_OPENERS = new Set([
	"then",
	"do",
	"else",
	"elif",
	"if",
	"while",
	"until",
	"{",
	"!"
]);
/**
* Is `s[i]` at the start of a word in COMMAND position — the start of the
* text (`from`), or after `;` `|` `&` `(` `)` a newline, or after an opener
* word that is itself in command position? A loop, not recursion (review
* round 4 F-013: 40 KB of `then ` overflowed the stack).
*/
function isInCommandPosition(s, i, from) {
	let at = i;
	for (;;) {
		let p = at - 1;
		while (p >= from && (s[p] === " " || s[p] === "	")) p--;
		if (p < from) return true;
		if (";|&()\n".includes(s[p])) return true;
		let q = p;
		while (q >= from && /[a-z{!]/.test(s[q])) q--;
		const word = s.slice(q + 1, p + 1);
		if (!(q < from || /[\s;|&()]/.test(s[q])) || !COMMAND_OPENERS.has(word)) return false;
		if (q < from) return true;
		at = q + 1;
	}
}
/**
* Review round 4 (root cause A) — what this scanner does NOT model, it
* REFUSES rather than guesses. Each of these makes bash read the text
* differently from `scanShellCommand`, and every one was reproduced
* running a command the validator never saw:
*
*  - `$'…'` anywhere (ANSI-C quoting: `\'` does not end it);
*  - a heredoc `<<` anywhere (its body is data to bash, commands to us);
*  - inside a `$( … )`, `<( … )` or `>( … )`: a word-start `#` (a comment
*    can hide the `)`), a `${` (`${x/)/y}` ends the substitution early for
*    us), or `case` in command position (its pattern `)`s).
*
* Review round 6 F-001: process substitutions are bodies bash runs exactly
* like `$( )`, so they are read the same way — `grep x <(echo #)` followed
* by a newline and `touch p` ran the `touch` while this looked only at `$(`.
*
* Measured against every live gate step on staging (10,643; 6,217
* accepted today): none uses any of these.
*/
function unmodelledConstruct(t, inSubstitution = false) {
	let quote = null;
	for (let i = 0; i < t.length; i++) {
		const c = t[i];
		if (quote === "'") {
			if (c === "'") quote = null;
			continue;
		}
		if (c === "\\") {
			i++;
			continue;
		}
		if (c === "$" && t[i + 1] === "(") {
			const close = closeOfParen(t, i + 2);
			if (close === -1) return null;
			const inner = unmodelledConstruct(t.slice(i + 2, close - 1), true);
			if (inner) return inner;
			i = close - 1;
			continue;
		}
		if (quote === "\"") {
			if (c === "\"") quote = null;
			else if (inSubstitution && c === "$" && t[i + 1] === "{") return "`${` inside a substitution";
			continue;
		}
		if ((c === "<" || c === ">") && t[i + 1] === "(") {
			const close = closeOfParen(t, i + 2);
			if (close === -1) return null;
			const inner = unmodelledConstruct(t.slice(i + 2, close - 1), true);
			if (inner) return inner;
			i = close - 1;
			continue;
		}
		if (c === "'" || c === "\"") {
			if (c === "'" && t[i - 1] === "$") return "`$'…'` quoting";
			quote = c;
			continue;
		}
		if (c === "<" && t[i + 1] === "<" && t[i + 2] !== "<" && t[i - 1] !== "<") return "a heredoc (`<<`)";
		if (!inSubstitution) continue;
		if (c === "#" && (i === 0 || /[\s;|&(]/.test(t[i - 1]))) return "a `#` comment inside a substitution";
		if (c === "$" && t[i + 1] === "{") return "`${` inside a substitution";
		if (c === "c" && t.startsWith("case", i) && /^(?:\s|$)/.test(t.slice(i + 4, i + 5)) && (i === 0 || /[\s;|&()]/.test(t[i - 1])) && isInCommandPosition(t, i, 0)) return "`case` inside a substitution";
	}
	return null;
}
/**
* Index just past the `)` that closes a `(` whose body starts at `from`, or
* -1. Quote-aware: a `)` inside quotes does not close it.
*
* Exported for `splitRespectingQuotes` (ENG-5106 L1 review F-017): the
* splitter that decides what the executor RUNS must read a substitution
* exactly as this validator does, so there is one copy.
*/
function closeOfParen(s, from) {
	let depth = 1;
	let quote = null;
	const cases = [];
	const wordAt = (i, word) => s.startsWith(word, i) && /^(?:[\s;|&)]|$)/.test(s.slice(i + word.length, i + word.length + 1)) && isInCommandPosition(s, i, from);
	for (let i = from; i < s.length; i++) {
		const c = s[i];
		if (quote === "'") {
			if (c === "'") quote = null;
			continue;
		}
		if (c === "\\") {
			i++;
			continue;
		}
		if (quote === "\"") {
			if (c === "\"") quote = null;
			continue;
		}
		if (c === "'" || c === "\"") quote = c;
		else if (c === "c" && wordAt(i, "case")) {
			cases.push(depth);
			i += 3;
		} else if (c === "e" && wordAt(i, "esac") && cases.at(-1) === depth) {
			cases.pop();
			i += 3;
		} else if (c === "(") depth++;
		else if (c === ")") {
			if (cases.at(-1) === depth) continue;
			if (--depth === 0) return i + 1;
		}
	}
	return -1;
}
/**
* Split a command at every top-level shell separator, and collect every
* substitution the shell would EXECUTE — ENG-5967 F-008, review R4-09.
*
* Single quotes are the one context the shell does not look inside, so a
* `$(` there is literal (the L4 templates' `bash -c '…'` body) and is not
* collected; in double quotes and bare text it runs, and is. A process
* substitution (`<( )`, `>( )`) runs only unquoted. `$(( … ))` is arithmetic,
* not a command: only the substitutions inside it are collected.
*/
function scanShellCommand(s) {
	const segments = [];
	const substitutions = [];
	let backtick = false;
	let unbalanced = false;
	let cur = "";
	let quote = null;
	const cut = (sepAfter) => {
		segments.push({
			text: cur,
			sepAfter
		});
		cur = "";
	};
	for (let i = 0; i < s.length; i++) {
		const c = s[i];
		if (quote === "'") {
			if (c === "'") quote = null;
			continue;
		}
		if (c === "\\") {
			if (quote === null) cur += s.slice(i, i + 2);
			i++;
			continue;
		}
		if (c === "`") {
			backtick = true;
			continue;
		}
		if (c === "$" && s[i + 1] === "(") {
			const arithmetic = s[i + 2] === "(";
			const close = closeOfParen(s, i + 2);
			if (close === -1) {
				unbalanced = true;
				break;
			}
			const body = s.slice(i + 2, close - 1);
			if (arithmetic) {
				const inner = scanShellCommand(body.slice(1, -1));
				substitutions.push(...inner.substitutions);
				backtick ||= inner.backtick;
				unbalanced ||= inner.unbalanced;
			} else substitutions.push(body);
			if (quote === null) cur += "\"\"";
			i = close - 1;
			continue;
		}
		if (quote === "\"") {
			if (c === "\"") quote = null;
			continue;
		}
		if ((c === "<" || c === ">") && s[i + 1] === "(") {
			const close = closeOfParen(s, i + 2);
			if (close === -1) {
				unbalanced = true;
				break;
			}
			substitutions.push(s.slice(i + 2, close - 1));
			cur += "\"\"";
			i = close - 1;
			continue;
		}
		if (c === "'" || c === "\"") {
			quote = c;
			cur += "\"\"";
			continue;
		}
		if (c === ";" || c === "\n") {
			cut(";");
			continue;
		}
		if (c === "|") {
			if (s[i + 1] === "|") {
				i++;
				cut("||");
			} else cut("|");
			continue;
		}
		if (c === "&") {
			const prev = s[i - 1];
			if (prev === ">" || prev === "<" || s[i + 1] === ">") {
				cur += c;
				continue;
			}
			if (s[i + 1] === "&") {
				i++;
				cut("&&");
			} else cut("&");
			continue;
		}
		cur += c;
	}
	if (quote !== null) unbalanced = true;
	cut(null);
	return {
		segments,
		substitutions,
		backtick,
		unbalanced
	};
}
/** Reserved words that OPEN or CONTINUE a compound command before a command. */
const LEADING_RESERVED = /^(?:if|then|elif|else|do|while|until)(?=\s|$)\s*/;
/** Words that CLOSE a compound command; nothing runs from them. */
const CLOSING_WORDS = /^(?:fi|done|esac|\}|\)+)(?=\s|$|\)|;)/;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=\S*(?:\s+|$)/;
/**
* [issue:ENG-7618 review N1] A scanner reads every option it has from an
* environment variable too (`TRIVY_OUTPUT`, `TRIVY_CACHE_DIR`,
* `TRIVY_DB_REPOSITORY`, …), so a gate setting one reaches each option the
* scanner rules refuse without ever typing the flag. A gate command may not
* set any variable in a scanner's namespace, by assignment, `export` or `env`.
*/
const SCANNER_ENV_NAME = /^(?:TRIVY|SEMGREP|GITLEAKS)_/;
const SCANNER_ENV_REFUSAL = "may not set a scanner's environment variables (TRIVY_*, SEMGREP_*, GITLEAKS_*): each reaches an option the scanner rules refuse";
const SCANNER_TOKENS = new Set([
	"trivy",
	"semgrep",
	"opengrep",
	"gitleaks"
]);
/** A scanner's config and ignore files, which a gate must not write. */
const SCANNER_CONFIG_FILE = /(?:^|\/)(?:trivy\.ya?ml|\.trivy[^\s/]*|\.gitleaks[^\s/]*|\.semgrep[^\s/]*)$/;
/**
* [issue:ENG-7618 review round 3] Checks for a command that runs a scanner,
* over the routes that reach a refused option without typing its flag. They
* are DEFENCE IN DEPTH, not the boundary: a command slot is supplied only by
* an Owner or Admin (the gate-impl capability, GateImplPolicyService), and a
* text checker cannot model everything bash can do. What is refused:
* - `set -a` / `set -o allexport`, under which `read` and `printf -v`
*   export what they assign (F1); and `read` / `printf -v` into a scanner
*   variable anywhere (F1);
* - writing a scanner config or ignore file by redirect or `tee`: trivy loads
*   `trivy.yaml` from the working directory unasked (F2);
* - a `--config` / `-c` that is absolute or climbs out with `..` (F2);
* - setting HOME, TMPDIR, XDG_* or a proxy variable, which move trivy's cache
*   and route its downloads (F3).
*/
function scannerCommandRefusal(command) {
	const words = command.split(/[\s;&|()]+/).filter(Boolean);
	if (/(?:^|[\s;&|(])(?:read|printf)\b[^;&|]*?\b(?:TRIVY|SEMGREP|GITLEAKS)_/.test(command)) {
		if (/(?:^|[\s;&|(])read\s(?:[^;&|]*\s)?(?:TRIVY|SEMGREP|GITLEAKS)_\w*/.test(command) || /(?:^|[\s;&|(])printf\s+(?:-\S+\s+)*-v\s*(?:TRIVY|SEMGREP|GITLEAKS)_/.test(command)) return SCANNER_ENV_REFUSAL;
	}
	if (!words.some((w) => SCANNER_TOKENS.has(w))) return null;
	if (/(?:^|[\s;&|(])set\s+(?:-o\s+allexport\b|(?:\S+\s+)*-[A-Za-z]*a[A-Za-z]*(?:\s|$))/.test(command) || /(?:^|[\s;&|(])set\s+(?:\S+\s+)*-o\s+allexport\b/.test(command)) return "may not turn on `set -a` / `set -o allexport` in a command that runs a scanner: what it assigns reaches the scanner as environment variables";
	const redirected = [...command.matchAll(/>{1,2}\|?\s*(['"]?)([^\s;&|<>'"]+)\1/g)].map((m) => m[2]);
	const teed = [...command.matchAll(/(?:^|[\s;&|(])tee\s+((?:-\S+\s+)*)([^\s;&|<>]+)/g)].map((m) => m[2]);
	const written = [...redirected, ...teed].find((t) => SCANNER_CONFIG_FILE.test(t));
	if (written) return `may not write the scanner config file ${written}: a scanner reads it as its options`;
	for (const m of command.matchAll(/(?:^|[\s;&|(])(?:--config(?:=|\s+)|-c\s*=?\s*)(['"]?)([^\s;&|<>'"]+)\1/g)) {
		const value = m[2];
		if (value.startsWith("//") || value.includes("://")) continue;
		if (value.startsWith("/") || value.startsWith("~") || /(?:^|\/)\.\.(?:\/|$)/.test(value)) return `a scanner --config must be a path inside the repository (no leading /, ~ or ..); got ${shownWord(value)}`;
	}
	if (/(?:^|[\s;&|(])(?:export\s+(?:\S+\s+)*|env\s+(?:\S+\s+)*)?(?:HOME|TMPDIR|XDG_[A-Z_]+|(?:HTTPS?|ALL|NO|FTP)_PROXY|(?:https?|all|no|ftp)_proxy)\+?=/.test(command)) return "may not set HOME, TMPDIR, XDG_* or a proxy variable in a command that runs a scanner: they move its cache and route its downloads";
	return null;
}
const ENV_WRAPPER = /^env(?:\s+(?:-i|-0|--ignore-environment|--null|-u\s+\S+|--unset=\S+|[A-Za-z_][A-Za-z0-9_]*=\S*))*\s+(?=\S)/;
const FUNCTION_DEF = /^(?:function\s+)?([A-Za-z_][\w-]*)\s*\(\s*\)\s*/;
/**
* Read one top-level segment: strip the shell grammar in front of its command
* and say which binary it runs (or that it runs nothing).
*/
function readSegment(segment, state) {
	let p = segment.trim();
	let negated = false;
	for (let guard = 0; guard < 64; guard++) {
		if (!p) return { kind: "skip" };
		if (state.inCase) {
			if (/^esac(?=\s|$|;|\))/.test(p)) {
				state.inCase = false;
				p = p.slice(4).trim();
				continue;
			}
			const arm = /^\(?[^\s()]*\)\s*/.exec(p);
			if (arm) {
				p = p.slice(arm[0].length);
				continue;
			}
			if (/^[^\s()]+$/.test(p)) return { kind: "skip" };
		}
		const caseHead = /^case\s+\S+\s+in(?=\s|$)\s*/.exec(p);
		if (caseHead) {
			state.inCase = true;
			p = p.slice(caseHead[0].length);
			continue;
		}
		if (/^for(?=\s|\(\()/.test(p)) return { kind: "skip" };
		if (CLOSING_WORDS.test(p)) return { kind: "skip" };
		const reserved = LEADING_RESERVED.exec(p);
		if (reserved) {
			p = p.slice(reserved[0].length);
			continue;
		}
		if (p.startsWith("{") && (p.length === 1 || /\s/.test(p[1]))) {
			p = p.slice(1).trim();
			continue;
		}
		if (p.startsWith("(") && !p.startsWith("((")) {
			p = p.slice(1).trim();
			continue;
		}
		if (p.startsWith("((")) return { kind: "skip" };
		if (/^!(?=\s|$)/.test(p)) {
			negated = true;
			p = p.slice(1).trim();
			if (!p) return {
				kind: "invalid",
				reason: "a bare `!` negates nothing"
			};
			continue;
		}
		const fn = FUNCTION_DEF.exec(p);
		if (fn) {
			state.functions.add(fn[1]);
			p = p.slice(fn[0].length);
			continue;
		}
		const assignment = ASSIGNMENT.exec(p);
		if (assignment) {
			if (SCANNER_ENV_NAME.test(assignment[0])) return {
				kind: "invalid",
				reason: SCANNER_ENV_REFUSAL
			};
			p = p.slice(assignment[0].length);
			if (!p) return { kind: "skip" };
			continue;
		}
		const env = ENV_WRAPPER.exec(p);
		if (env) {
			if (env[0].split(/\s+/).some((w) => w.includes("=") && SCANNER_ENV_NAME.test(w))) return {
				kind: "invalid",
				reason: SCANNER_ENV_REFUSAL
			};
			p = p.slice(env[0].length);
			continue;
		}
		break;
	}
	if (!p) return { kind: "skip" };
	const token = p.split(/\s+/)[0].replace(/\)+$/, "");
	if (!token) return { kind: "skip" };
	if (token === "export") {
		const args$1 = p.split(/\s+/).slice(1);
		if (!args$1.every((a) => /^[A-Za-z_][A-Za-z0-9_]*(?:=\S*)?$/.test(a))) return {
			kind: "invalid",
			reason: "`export` may only name or assign variables"
		};
		if (args$1.some((a) => SCANNER_ENV_NAME.test(a))) return {
			kind: "invalid",
			reason: SCANNER_ENV_REFUSAL
		};
		return { kind: "skip" };
	}
	const args = p.slice(p.split(/\s+/)[0].length).trim();
	if (token === "timeout") {
		const wrapped = timeoutCommand(args);
		if (wrapped === null) return {
			kind: "invalid",
			reason: "`timeout` must name the command it runs"
		};
		const inner = readSegment(wrapped, state);
		return inner.kind === "command" ? {
			...inner,
			negated
		} : inner;
	}
	return {
		kind: "command",
		token,
		negated,
		args
	};
}
/**
* The command `timeout` runs: what follows its options and its DURATION
* (GNU and BSD `timeout`: `-s SIG`, `-k DUR`, `--signal=SIG`,
* `--kill-after=DUR`, `--preserve-status`, `--foreground`, `-v`), or null
* when there is none.
*/
function timeoutCommand(args) {
	const words = args.split(/\s+/).filter(Boolean);
	let k = 0;
	while (k < words.length) {
		const w = words[k];
		if (w === "--") {
			k++;
			break;
		}
		if (w === "-s" || w === "-k" || w === "--signal" || w === "--kill-after") {
			k += 2;
			continue;
		}
		if (w.startsWith("-")) {
			k++;
			continue;
		}
		break;
	}
	const rest = words.slice(k + 1);
	return rest.length > 0 ? rest.join(" ") : null;
}
/**
* Validates that a gate command is well-constructed. Returns null when it may
* be handed out and run, or the reason it may not.
*/
function validateGateCommand(command, technique) {
	const who = technique ? `${technique} command` : "Gate command";
	const trimmed = command.trim();
	if (trimmed.startsWith("@api:")) return null;
	if (!trimmed) return null;
	const unmodelled = unmodelledConstruct(trimmed);
	if (unmodelled) return `${who} uses ${unmodelled}, which this checker cannot read the way bash does; rewrite it without`;
	const scanned = scanShellCommand(trimmed);
	if (scanned.backtick) return `${who} uses a backtick command substitution; write $( … ) so its command can be checked`;
	if (scanned.unbalanced) return `${who} has an unterminated quote or substitution`;
	const scannerRefusal = scannerCommandRefusal(trimmed);
	if (scannerRefusal) return `${who}: ${scannerRefusal}`;
	const state = {
		inCase: false,
		functions: /* @__PURE__ */ new Set()
	};
	const reads = scanned.segments.map((segment) => segment.text.trim().startsWith("@api:") ? { kind: "skip" } : readSegment(segment.text, state));
	for (let i = 0; i < reads.length; i++) {
		const read = reads[i];
		if (read.kind === "skip") continue;
		if (read.kind === "invalid") return `${who}: ${read.reason}`;
		const { token, negated } = read;
		const refusedUse = subcommandRefusal(token, read.args);
		if (refusedUse !== null) return `${who}: ${refusedUse}`;
		if (!isAllowedBinary(token) && !SUBCOMMAND_ALLOWLISTS.has(token) && !state.functions.has(token)) return `${who} uses disallowed binary "${token}". Allowed: ${GATE_COMMAND_BINARIES.join(", ")}; and with read-only subcommands only: ${[...SUBCOMMAND_ALLOWLISTS.keys()].join(", ")}`;
		if (negated) {
			let last = i;
			while (scanned.segments[last].sepAfter === "|" && last + 1 < reads.length) last++;
			const tail = reads[last];
			const tailToken = tail.kind === "command" ? tail.token : token;
			if (!NEGATABLE_BINARIES.has(tailToken) && !tailToken.endsWith("/grep")) return `${who} negates "${tailToken}" with \`!\`; only grep and test may be negated — a negated test runner or typecheck turns a failure into exit 0`;
		}
	}
	for (const inner of scanned.substitutions) {
		if (!inner.trim()) return `${who} has an empty substitution`;
		const problem = validateGateCommand(inner, technique);
		if (problem) return `${problem} (inside a $( ), <( ) or >( ) substitution)`;
	}
	return null;
}

//#endregion
//#region ../shared/dist/runs/judge-verdict.js
/**
* The line a file-mode run prints, before the receipts, when the judge's
* input snapshot changed while it ran (D2.20, A4 review round 3 C16):
* `GATE_SNAPSHOT_CHANGED sha256=<new>`. The judged input is no longer the
* input that was snapshotted, so the answer is an incomplete read.
*/
const GATE_SNAPSHOT_CHANGED_PREFIX = "GATE_SNAPSHOT_CHANGED";
/**
* ENG-16621 (plan ENG-16368 D2, live agy run on judge-verdict.ts) — the
* characters a PUNCTUATION-ONLY line is made of, besides whitespace: the
* closing (and opening) brackets `{ } [ ] ( )`, `;` and `,`. Nothing else:
* no closing tag, no `end`, no `>`, no quote. A line such as `}`, `)`,
* `];`, `});` or `} ,` is punctuation-only; `end`, `</div>`, `"` and
* `x }` are not.
*
* A file-mode judge reports `last_line`. agy, given a file that ends in a
* lone `}`, repeatedly reported the line above it. The receipt therefore
* also carries the file's LAST CODE LINE — the last non-empty line that is
* not punctuation-only — and the judge's `last_line` may match either one
* (`receiptMismatch`). This is the ONE definition: the template's receipt
* script (`@levr/db-core` `gate-definition.util.ts`) is rendered with
* `JUDGE_PUNCTUATION_ONLY_LINE_PATTERN`, so the two sides cannot drift.
*/
const JUDGE_PUNCTUATION_ONLY_CHARS = "{}[]();,";
/**
* The `RegExp` source of a punctuation-only line: one or more of
* `JUDGE_PUNCTUATION_ONLY_CHARS` or whitespace, and nothing else. It is
* applied to a TRIMMED, non-empty line. No flags.
*/
const JUDGE_PUNCTUATION_ONLY_LINE_PATTERN = `^[\\s${JUDGE_PUNCTUATION_ONLY_CHARS.replace(/[\\\][^-]/g, (c) => `\\${c}`)}]+$`;
const PUNCTUATION_ONLY_LINE_RE = new RegExp(JUDGE_PUNCTUATION_ONLY_LINE_PATTERN);
const SNAPSHOT_CHANGED_RE = /* @__PURE__ */ new RegExp(`^${GATE_SNAPSHOT_CHANGED_PREFIX} sha256=\\S*$`);
const ANSI_RE$1 = new RegExp(`${String.fromCharCode(27)}(?:\\[[0-?]*[ -/]*[@-~]|\\][^${String.fromCharCode(7)}]*${String.fromCharCode(7)})`, "g");
const K$1 = new Uint32Array([
	1116352408,
	1899447441,
	3049323471,
	3921009573,
	961987163,
	1508970993,
	2453635748,
	2870763221,
	3624381080,
	310598401,
	607225278,
	1426881987,
	1925078388,
	2162078206,
	2614888103,
	3248222580,
	3835390401,
	4022224774,
	264347078,
	604807628,
	770255983,
	1249150122,
	1555081692,
	1996064986,
	2554220882,
	2821834349,
	2952996808,
	3210313671,
	3336571891,
	3584528711,
	113926993,
	338241895,
	666307205,
	773529912,
	1294757372,
	1396182291,
	1695183700,
	1986661051,
	2177026350,
	2456956037,
	2730485921,
	2820302411,
	3259730800,
	3345764771,
	3516065817,
	3600352804,
	4094571909,
	275423344,
	430227734,
	506948616,
	659060556,
	883997877,
	958139571,
	1322822218,
	1537002063,
	1747873779,
	1955562222,
	2024104815,
	2227730452,
	2361852424,
	2428436474,
	2756734187,
	3204031479,
	3329325298
]);

//#endregion
//#region ../shared/dist/runs/runner-file-list.js
/**
* Which test files a runner's output shows it ran, and whether that list is
* the whole run or only what survived a cut tail — ENG-14455 (plan ENG-16368
* D4.1).
*
* A gate step reports only the last ~4000 bytes of each stream. With vitest's
* default reporter that tail is mostly the last files' slow-test lines, so a
* green nine-file run can show two per-file result lines. The ENG-2922 F-006
* check (the gate's target must be among the files the runner ran) read those
* two lines as the whole run and failed it. The runner's own summary says how
* many files ran (`Test Files  9 passed (9)`); when it counts more than the
* result lines present, the list is partial and the F-006 failure does not
* hold.
*
* Pure: string in, answer out. No runner is invoked and nothing is read from
* disk.
*/
/** A test file path as runners print it: ends in `.test.ts`, `-spec.js`, … */
const TEST_FILE = String.raw`\S+[.-](?:spec|test)\.[cm]?[tj]sx?`;
/**
* vitest's per-file result line: `✓ src/x.spec.ts (2 tests) 4ms`, a failed
* file as `❯ src/x.spec.ts (3 tests | 1 failed)`. A file of a NAMED vitest
* project carries the project's label first: `✓ |client| app/x.test.ts`.
* `[.-]` before `spec|test` because e2e files are `foo.e2e-spec.ts`.
*/
const VITEST_RESULT_LINE_RE = new RegExp(String.raw`^\s*[✓×✗❯]\s+(?:\|[^|\n]+\|\s+)?(${TEST_FILE})`, "gm");
/**
* Playwright's per-test result line — a worker number and an optional
* project before the file, `:line:col` after it:
* `  ✓  2 [mobile] › tests/e2e/tasks.spec.ts:16:1 › shows the empty state`.
* One line per TEST, so one file can appear on several lines.
*/
const PLAYWRIGHT_RESULT_LINE_RE = new RegExp(String.raw`^\s*[✓✘×✗-]\s+\d+\s+(?:\[[^\]\n]+\]\s+›\s+)?(${TEST_FILE}):\d+`, "gm");
/** jest's per-file result line: `PASS src/x.test.ts` / `FAIL src/x.test.ts (5.1 s)`. */
const JEST_RESULT_LINE_RE = new RegExp(String.raw`^\s*(?:PASS|FAIL)\s+(${TEST_FILE})(?=\s|$)`, "gm");

//#endregion
//#region ../shared/dist/runs/gate-verdict.js
/**
* Wrapper commands that run the command after them — ENG-5967 review R3-03.
* `time yarn test`, `env CI=1 yarn test`, `nice -n 5 yarn test`,
* `exec yarn test`, `timeout 60 yarn test`, `… | xargs yarn test` all RUN
* `yarn test`; matched before stripping, a runner behind one was plain shell
* output and a run that ran nothing passed.
*/
const WRAPPER_PREFIX_RE = /* @__PURE__ */ new RegExp("^(?:" + [
	String.raw`timeout(?:\s+(?:-[sk]\s*\S+|--\S+|-[A-Za-z]+))*(?:\s+\d+(?:\.\d+)?[smhd]?)?`,
	String.raw`time(?:\s+-p)?`,
	String.raw`(?:(?:\/usr)?\/bin\/)?env(?:\s+(?:-i|-u\s*\S+|--ignore-environment|--unset=\S+|-))*`,
	String.raw`command`,
	String.raw`stdbuf(?:\s+-[ioe]\s*\S+)*`,
	String.raw`nice(?:\s+(?:-n\s*-?\d+|-\d+|--adjustment=-?\d+))?`,
	String.raw`exec(?:\s+-[cl]+)*`,
	String.raw`nohup`,
	String.raw`xargs(?:\s+(?:-[ILnPsdE]\s*\S+|--\S+|-[A-Za-z0-9]+))*`
].join("|") + String.raw`)\s+`);
/**
* Any `test*` script counts, not a fixed alternation — `test:behavioral`,
* `test:integration`, `test:cov` and future names must all be authoritative.
* Also covers the workspace-dispatch forms (`yarn workspace <pkg> <script>`,
* `yarn --cwd <dir> <script>`) and the npm/npx equivalents.
*/
const TEST_RUNNER_RE = new RegExp([
	String.raw`^yarn(?:\s+(?:-s|--silent|--verbose|--offline|--frozen-lockfile|--immutable|workspace\s+\S+|--cwd\s+\S+))*\s+(?:run\s+)?(?:test(?::[\w-]+)?\b|vitest\b|jest\b)`,
	String.raw`^yarn\s+workspaces\s+foreach(?:\s+(?:--(?:include|exclude|from|jobs)(?:=\S+|\s+[^-\s]\S*)|-j\s+[^-\s]\S*|-[A-Za-z]+|--[\w-]+(?:=\S+)?))*\s+(?:run\s+)?test(?::[\w-]+)?\b`,
	String.raw`^npm\s+(?:run\s+)?test(?::[\w-]+)?\b`,
	String.raw`^pnpm\s+(?:(?:--filter|-F|--dir|-C)\s+\S+\s+|(?:-r|--recursive)\s+)*(?:run\s+)?test(?::[\w-]+)?\b`,
	String.raw`^pnpm\s+(?:exec\s+|dlx\s+)?(?:vitest|jest|playwright)\b`,
	String.raw`^npx\s+(?:(?:--yes|-y|--no-install|--no|--quiet|-q|-p\s+\S+|--package(?:=|\s+)\S+)\s+)*(?:vitest|jest|playwright)\b`,
	String.raw`^node\s+(?:-\S+\s+)*\S*\b(?:vitest|jest|playwright|mocha|_mocha)\b\S*(?:\s|$)`,
	String.raw`^(?:(?:\.\/)?node_modules\/\.bin\/)?(?:vitest|jest|playwright)(?:\s|$)`,
	String.raw`^(?:php\s+(?:-d\s*\S+\s+)*)?(?:\.\/)?(?:vendor\/bin\/|bin\/)?(?:phpunit|pest|paratest)(?:\s|$)`,
	String.raw`^php\s+artisan\s+test(?:\s|$)`,
	String.raw`^composer\s+(?:run(?:-script)?\s+)?test(?:[:-][\w-]+)?(?:\s|$)`,
	String.raw`^(?:(?:uv|poetry|pipenv|hatch)\s+run\s+)?(?:python[\d.]*\s+-m\s+)?(?:py\.test|pytest)(?:\s|$)`,
	String.raw`^go\s+test(?:\s|$)`,
	String.raw`^cargo\s+(?:\+\S+\s+)?(?:test|nextest)(?:\s|$)`,
	String.raw`^(?:\.\/)?mvnw?(?:\s+\S+)*?\s+(?:test|verify|integration-test)(?:\s|$)`,
	String.raw`^(?:\.\/)?gradlew?(?:\s+\S+)*?\s+(?:\S*:)?(?:test|check)(?:\s|$)`,
	String.raw`^dotnet\s+test(?:\s|$)`,
	String.raw`^(?:bundle\s+exec\s+)?(?:bin\/)?rspec(?:\s|$)`,
	String.raw`^(?:npx\s+(?:(?:--yes|-y|--no-install|--no|-p\s+\S+|--package(?:=|\s+)\S+)\s+)*|yarn\s+(?:run\s+)?|pnpm\s+(?:exec\s+)?|(?:\.\/)?node_modules\/\.bin\/)?mocha(?:\s|$)`,
	String.raw`^(?:(?:\S*\/)?node|(?:(?:npx(?:\s+(?:--yes|-y))*|pnpm(?:\s+exec)?|yarn)\s+)?(?:\S*\/)?tsx)\s+(?:(?:--(?:import|require|loader|experimental-loader|test-reporter|test-reporter-destination|test-name-pattern|test-skip-pattern|test-concurrency|test-timeout|test-shard|test-isolation|test-global-setup|test-coverage-exclude|test-coverage-include|test-coverage-branches|test-coverage-functions|test-coverage-lines|env-file|env-file-if-exists|watch-path|disable-warning|experimental-config-file|tsconfig|conditions|input-type|title)|-r|-C)\s+[^-\s]\S*\s+|-\S+\s+)*?--test(?:\s|$)`,
	String.raw`^(?:(?:uv|poetry|pipenv|hatch)\s+run\s+)?(?:\S*\/)?python[\d.]*\s+(?:-[WX]\s+[^-\s]\S*\s+|-[A-Za-z]+\s+)*-m\s+unittest(?:\s|$)`,
	String.raw`^(?:(?:uv|poetry|pipenv|hatch)\s+run\s+)?(?:(?:\S*\/)?python[\d.]*\s+-m\s+)?coverage\s+run\s+(?:--(?:source|rcfile|include|omit|data-file|context|concurrency)\s+[^-\s]\S*\s+|-\S+\s+)*?-m\s+unittest(?:\s|$)`,
	String.raw`^yarn\s+playwright\s+test(?:\s|$)`
].join("|"));
/**
* The CLIs whose answer IS a gate's verdict. One list feeds both regexes
* below, so a judge recognised on the non-zero branch is also read on exit 0.
* ENG-7698: grok was missing, so a grok `{"result": "pass", …}` whose reason
* said "fail closed" went to the generic shell scan and recorded a fail.
* ENG-8219: derived from `JUDGE_PRESETS`, so no list here can drift from the
* validator's or technique inference's again (claude was missing from all).
*/
const JUDGE_BINARIES = JUDGE_PRESET_BINARIES.map((b) => b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
/**
* Semantic judges, matched anywhere in the segment — L4 templates invoke them
* after a pipe (`echo "..." | agy -p`) or inside a wrapper
* (`timeout 120 bash -c '... | agy ...'`), so an anchored test would miss them.
*/
const SEMANTIC_RUNNER_RE = /* @__PURE__ */ new RegExp(`(?:^|[\\s|;&(])(?:${JUDGE_BINARIES})(?:\\s|$)`);
/**
* A judge INVOKED in command position — `agy …`, `| agy …`, `$(agy …`,
* `timeout 120 agy …`, `bash -c '… $(agy …) …'` — ENG-5967 B.
*
* Narrower than `isSemanticVerdictAuthoritative` on purpose. That one decides
* what a NON-zero exit means, where a false positive only costs a soft-pass
* nobody should have had. This one decides that an EXIT-0 step's verdict is
* the judge's stated answer, overriding the expectation — so `grep gemini
* src/x.ts`, which mentions a judge without running one, must not match.
*
* Review R3-07: decided on the command's STRUCTURE, never on its text. A
* regex over the raw string matched `grep -Fc '$(agy --model' template.ts`
* — single-quoted, so `$(` is literal and nothing runs — and a green
* presence check on a judge template read `SEMANTIC_UNKNOWN`. Every command
* the shell would run (each list command and pipe stage, every `$( … )` /
* backtick body outside single quotes, the script of `bash|sh -c`, behind
* any wrapper) is a candidate; a judge is one whose FIRST word is the binary.
*/
const JUDGE_COMMAND_RE = /* @__PURE__ */ new RegExp(`^(?:${JUDGE_BINARIES})(?:\\s|$)`);
/**
* Strip ANSI escape sequences.
*
* Real runner output is COLOURISED, so the summary reads
* `Test Files  \e[1m\e[32m1 passed\e[39m\e[22m (1)`. Every regex below anchors
* on `Test Files\s+\d+\s+passed`, which does not match across the escape
* sequence — so a genuinely passing suite reported "exited 0 but reported no
* passing tests" and EVERY L5 gate went red. Verdict logic must never see
* escape codes.
*/
const ANSI_RE = /\x1b\[[0-9;]*[a-zA-Z]/g;
function stripAnsi(s) {
	return s.replace(ANSI_RE, "");
}
/**
* Commands that build, install or tear down around a run, by shape — review
* round 3 (CRA F-007). Taken for the run, a `yarn build` that printed `Done
* in 2.1s` stood in for a silent `make test` beside it. Maven and Gradle
* lifecycles (`mvn install`, `gradle build`) run the tests, so they are not
* listed; and a segment a runner rule recognises is never one of these.
*/
const BUILD_OR_TEARDOWN_RE = new RegExp([
	String.raw`^(?:yarn|npm|pnpm|bun)(?:\s+run)?\s+(?:build|install|ci|i|add|lint|format|typecheck|tsc|prepare|compile|codegen|generate)(?::[\w-]+)?(?:\s|$)`,
	String.raw`^(?:yarn|pnpm|bun)$`,
	String.raw`^(?:(?:\S*\/)?python[\d.]*\s+-m\s+)?pip[\d.]*\s+install(?:\s|$)`,
	String.raw`^(?:\S*\/)?tsc(?:\s|$)`,
	String.raw`^cargo\s+(?:\+\S+\s+)?(?:build|check|fetch)(?:\s|$)`,
	String.raw`^go\s+(?:build|mod|generate|vet|install)(?:\s|$)`,
	String.raw`^docker(?:-compose|\s+compose)?(?:\s+-\S+(?:\s+[^-\s]\S*)?)*\s+(?:build|up|down|stop|pull|start|rm|kill|restart)(?:\s|$)`,
	String.raw`^(?:bundle|composer)\s+install(?:\s|$)`,
	String.raw`^dotnet\s+(?:build|restore)(?:\s|$)`
].join("|"));

//#endregion
//#region ../shared/dist/runs/ux-flow-evidence.js
/** The step id of a `ux_flow` report's one step: the judge's raw answer. */
const UX_FLOW_JUDGE_STEP_ID = "ux_flow_judge";
/**
* The resolver of the `ux_flow` gate type (D3.1). A guided gate with this
* resolver is a UX flow walk: one task, judged from a recording by the levr
* CLI's `gates judge`.
*/
const UX_FLOW_RESOLVER = "ux_flow";
/** Which evidence the judge read: the recording itself, or its frames. */
const UX_FLOW_EVIDENCE_INPUTS = ["video", "frames"];
const UxFlowEvidenceSchema = z.object({
	recording_id: z.string().uuid(),
	trace_id: z.string().uuid(),
	frames_id: z.string().uuid().nullable().optional(),
	input: z.enum(UX_FLOW_EVIDENCE_INPUTS)
}).strict().superRefine((evidence, ctx) => {
	const frames = evidence.frames_id ?? null;
	if (evidence.input === "frames" && frames === null) ctx.addIssue({
		code: z.ZodIssueCode.custom,
		path: ["frames_id"],
		message: "frames_id is required when the judge read frames"
	});
});

//#endregion
//#region ../shared/dist/runs/gate-binding-config.js
/**
* The one resolver whose params may carry an array and a map leaf (ENG-8387).
* A gate type derived from the `ci_workflow` template names this resolver
* under its own key (DEC-4745).
*/
const CI_WORKFLOW_RESOLVER = "ci_workflow";
/**
* The binding param defaults each RESOLVER reads, from
* `params.<the binding's gate key>`. A param not listed here would be stored
* and ignored, so it is refused at write.
*/
const BINDING_PARAM_DEFAULTS = {
	ast_pattern: ["language"],
	symbol_referenced: ["language"],
	ci_workflow: [
		"workflow",
		"required_jobs",
		"inputs"
	],
	ux_flow: ["max_video_bytes"]
};
/** The `ux_flow` binding param that overrides the video size limit (D5.4a). */
const UX_FLOW_MAX_VIDEO_BYTES_PARAM = "max_video_bytes";
/**
* [issue:ENG-16145] D5.4a — read a `params.ux_flow.max_video_bytes` value: a
* whole, positive, safe number of bytes written as decimal digits. Returns
* null for anything else (a sign, a fraction, an exponent, `0`, a value past
* `Number.MAX_SAFE_INTEGER`). `Number.isFinite` and `> 0` are checked before
* any caller clamps it (RULE-71); a null is a refusal, never a fallback.
*/
function parseUxFlowMaxVideoBytes(raw) {
	if (typeof raw !== "string") return null;
	const text = raw.trim();
	if (!/^\d+$/.test(text)) return null;
	const bytes = Number(text);
	if (!Number.isFinite(bytes) || !Number.isSafeInteger(bytes) || bytes <= 0) return null;
	return bytes;
}
const CONFIG_ROOTS = new Set([
	"cmd",
	"impl",
	"params",
	"judge"
]);
/**
* The keys a custom judge object may carry; anything else is refused.
* `family` and `media` (ENG-16145 D3.5) are REQUIRED on a `ux_flow` binding
* and optional, but still checked, elsewhere.
*/
const CUSTOM_JUDGE_KEYS = new Set([
	"name",
	"argv",
	"prompt_via",
	"output",
	"family",
	"media"
]);
/** A custom judge's `family`: a preset family, or `unknown`. */
const CUSTOM_JUDGE_FAMILIES = [...JUDGE_FAMILIES, "unknown"];
/** A malformed binding config. `path` names the offending node. */
var GateBindingConfigError = class extends Error {
	path;
	constructor(message, path = null) {
		super(message);
		this.name = "GateBindingConfigError";
		this.path = path;
	}
};
/** An object with an `argv` array is one slot leaf, not a path-prefix map. */
function isArgvLeaf(value) {
	if (value == null || typeof value !== "object" || Array.isArray(value)) return false;
	return Array.isArray(value.argv);
}
/** `{ legacy: command }` is one slot leaf. */
function isLegacyLeaf(value) {
	if (value == null || typeof value !== "object" || Array.isArray(value)) return false;
	return typeof value.legacy === "string";
}
function isPlainObject$1(value) {
	return value != null && typeof value === "object" && !Array.isArray(value);
}
/**
* Throws `GateBindingConfigError` when `config` is not a well-formed gate
* binding config. `null`/`undefined` is "no config" and passes.
*/
function assertWellFormedGateBindingConfig(config, gateKey, resolver) {
	if (config == null) return;
	if (!isPlainObject$1(config)) throw new GateBindingConfigError("config must be a JSON object.");
	for (const root of Object.keys(config)) {
		if (CONFIG_ROOTS.has(root)) continue;
		const dotted = /^(cmd|impl|params|judge)\./.exec(root);
		throw new GateBindingConfigError(dotted ? `config key "${root}" is the flat form; nest it instead ({ "${dotted[1]}": { ... } }). A flat key is never read.` : `config key "${root}" is not a binding root; use cmd, impl, params or judge.`, root);
	}
	for (const slotRoot of ["cmd", "impl"]) {
		const tree = config[slotRoot];
		if (tree === void 0) continue;
		assertSlotTree(tree, slotRoot);
	}
	if (config.params !== void 0) assertParamsRoot(config.params, gateKey, resolver);
	if (config.judge !== void 0) assertJudgeRoot(config.judge, gateKey === UX_FLOW_JUDGE_KEY || resolver === UX_FLOW_RESOLVER);
}
function assertSlotTree(node, pathSoFar) {
	if (typeof node === "string") {
		if (node.trim().length === 0) throw new GateBindingConfigError(`config slot "${pathSoFar}" is a blank string — an empty command is treated as unbound; omit it instead.`, pathSoFar);
		return;
	}
	if (isArgvLeaf(node)) {
		assertArgvLeaf(node, pathSoFar);
		return;
	}
	if (isLegacyLeaf(node)) {
		assertLegacyLeaf(node, pathSoFar);
		return;
	}
	if (isPlainObject$1(node)) {
		for (const [key, child] of Object.entries(node)) {
			if (key === "argv" || key === "cwd") throw new GateBindingConfigError(`config slot "${pathSoFar}.${key}" uses "${key}" as a path-prefix key. Those names are argv-leaf fields; put the command in { cwd, argv }.`, `${pathSoFar}.${key}`);
			assertSlotTree(child, `${pathSoFar}.${key}`);
		}
		return;
	}
	throw new GateBindingConfigError(`config slot "${pathSoFar}" must be a command string, an argv leaf { cwd, argv }, a { legacy } command, or a nested object of them (got ${Array.isArray(node) ? "array" : typeof node}).`, pathSoFar);
}
function assertArgvLeaf(node, pathSoFar) {
	const extra = Object.keys(node).filter((key) => key !== "cwd" && key !== "argv");
	if (extra.length > 0) throw new GateBindingConfigError(`config slot "${pathSoFar}" is an argv leaf with extra keys (${extra.join(", ")}). An argv leaf is only { cwd, argv }.`, pathSoFar);
	if (node.argv.length === 0) throw new GateBindingConfigError(`config slot "${pathSoFar}" has an empty argv — an empty command is treated as unbound; omit it instead.`, pathSoFar);
	if (node.argv.some((element) => typeof element !== "string" || element.length === 0)) throw new GateBindingConfigError(`config slot "${pathSoFar}" argv must be non-empty strings.`, pathSoFar);
	if (node.cwd !== void 0 && (typeof node.cwd !== "string" || node.cwd.length === 0)) throw new GateBindingConfigError(`config slot "${pathSoFar}" cwd must be a non-empty string.`, pathSoFar);
}
function assertLegacyLeaf(node, pathSoFar) {
	const extra = Object.keys(node).filter((key) => key !== "legacy");
	if (extra.length > 0) throw new GateBindingConfigError(`config slot "${pathSoFar}" is a legacy leaf with extra keys (${extra.join(", ")}).`, pathSoFar);
	if (node.legacy.trim().length === 0) throw new GateBindingConfigError(`config slot "${pathSoFar}" is a blank legacy command — an empty command is treated as unbound; omit it instead.`, pathSoFar);
}
/**
* `params.<gate_key>.<param>`: exactly two levels of objects, then a
* non-blank string. No slot maps and no argv leaves — a param default is a
* value the resolver substitutes, never a command.
*/
function assertParamsRoot(node, bindingGateKey, resolver) {
	if (!isPlainObject$1(node)) throw new GateBindingConfigError(`config "params" must be an object of gate keys (got ${Array.isArray(node) ? "array" : typeof node}).`, "params");
	const blockKeys = Object.keys(node);
	if (bindingGateKey === void 0 && blockKeys.length > 1) throw new GateBindingConfigError(`config "params" carries blocks for ${blockKeys.join(", ")}; a binding's params are read only from its own gate key, so it holds one block.`, `params.${blockKeys[1]}`);
	for (const [gateKey, perGate] of Object.entries(node)) {
		const gatePath = `params.${gateKey}`;
		if (bindingGateKey !== void 0 && gateKey !== bindingGateKey) throw new GateBindingConfigError(`config "${gatePath}" is on a "${bindingGateKey}" binding; params for "${gateKey}" are read only from a "${gateKey}" binding.`, gatePath);
		const readable = resolver === void 0 ? BINDING_PARAM_DEFAULTS[gateKey] : resolver ? BINDING_PARAM_DEFAULTS[resolver] : void 0;
		if (!readable) throw new GateBindingConfigError(`config "${gatePath}": "${gateKey}" reads no binding params (resolvers that do: ${Object.keys(BINDING_PARAM_DEFAULTS).join(", ")}).`, gatePath);
		if (!isPlainObject$1(perGate)) throw new GateBindingConfigError(`config "${gatePath}" must be an object of param defaults (got ${Array.isArray(perGate) ? "array" : typeof perGate}).`, gatePath);
		if (resolver === CI_WORKFLOW_RESOLVER) {
			assertCiWorkflowParams(perGate, gatePath);
			continue;
		}
		for (const [param, value] of Object.entries(perGate)) {
			const paramPath = `${gatePath}.${param}`;
			if (!readable.includes(param)) throw new GateBindingConfigError(`config "${paramPath}": "${gateKey}" reads only ${readable.join(", ")} from a binding.`, paramPath);
			if (typeof value !== "string") throw new GateBindingConfigError(`config "${paramPath}" must be a string (got ${Array.isArray(value) ? "array" : value === null ? "null" : typeof value}).`, paramPath);
			if (value.trim().length === 0) throw new GateBindingConfigError(`config "${paramPath}" is a blank string; omit it instead.`, paramPath);
			if (readable === BINDING_PARAM_DEFAULTS[UX_FLOW_RESOLVER] && param === UX_FLOW_MAX_VIDEO_BYTES_PARAM && parseUxFlowMaxVideoBytes(value) === null) throw new GateBindingConfigError(`config "${paramPath}" must be a whole number of bytes greater than 0, written as digits (got ${JSON.stringify(value)}).`, paramPath);
		}
	}
}
/**
* `params.<gate key>` of a `ci_workflow`-resolver binding:
* `{ workflow, required_jobs[], inputs{} }`, checked by
* the same schema the op and the resolver use. The first issue names the
* offending node.
*/
function assertCiWorkflowParams(perGate, gatePath) {
	const parsed = CiWorkflowParamsSchema.safeParse(perGate);
	if (parsed.success) return;
	const issue$2 = parsed.error.issues[0];
	const path = issue$2.path.length > 0 ? `${gatePath}.${issue$2.path.join(".")}` : gatePath;
	throw new GateBindingConfigError(`config "${path}": ${issue$2.message}.`, path);
}
/**
* `config.judge`: a preset id, or a custom judge
* `{ name, argv: string[], prompt_via: "stdin" | "arg", output?: "text" | "json" }`.
*
* There is NO binary allowlist and no check that `argv[0]` exists: the
* backender's environment says nothing about the machine a member runs the
* gate on, and registering a judge is an Owner/Admin write (CASL `gate-impl`),
* the same trust model as a `cmd` slot. What IS refused is an argv that hands
* an interpreter inline code (`isInlineCodeArgv`), a NUL or line break in an
* element (the renderer ships the argv one element per line), and a name that
* would pass for a preset.
*
* [issue:ENG-16145] D3.5 — on a `ux_flow` binding (`uxFlow`) a custom judge
* must also say its model `family` (a preset family or `"unknown"`) and its
* `media` (`{ video, images }`, each `false` or a delivery), because the UX
* flow check hands it evidence files and names its family in the verdict. A
* custom `ux_flow` judge without them is refused here, naming the field
* (fail closed). On any other gate key they are optional, and checked when
* given.
*/
function assertJudgeRoot(node, uxFlow) {
	if (typeof node === "string") {
		if (!isJudgePresetId(node)) throw new GateBindingConfigError(`config "judge" names no preset: ${JSON.stringify(node)}. Use one of ${JUDGE_PRESET_IDS.join(", ")}, or a custom judge { name, argv, prompt_via, output }.`, "judge");
		return;
	}
	if (!isPlainObject$1(node)) throw new GateBindingConfigError(`config "judge" must be a preset id or a custom judge object { name, argv, prompt_via, output } (got ${Array.isArray(node) ? "array" : node === null ? "null" : typeof node}).`, "judge");
	const extra = Object.keys(node).filter((key) => !CUSTOM_JUDGE_KEYS.has(key));
	if (extra.length > 0) throw new GateBindingConfigError(`config "judge" has keys a custom judge does not read (${extra.join(", ")}); a custom judge is only { name, argv, prompt_via, output, family, media }.`, "judge");
	const { name, argv, prompt_via: promptVia, output, family, media } = node;
	if (typeof name !== "string") throw new GateBindingConfigError("config \"judge.name\" must be a string.", "judge.name");
	const nameRefusal = customJudgeNameRefusal(name);
	if (nameRefusal) throw new GateBindingConfigError(`config "judge.name": ${nameRefusal}.`, "judge.name");
	if (!Array.isArray(argv) || argv.length === 0) throw new GateBindingConfigError("config \"judge.argv\" must be a non-empty array of strings: the judge program, then its arguments.", "judge.argv");
	for (const element of argv) {
		if (typeof element !== "string" || element.length === 0) throw new GateBindingConfigError("config \"judge.argv\" elements must be non-empty strings.", "judge.argv");
		if (/[\0\n\r]/.test(element)) throw new GateBindingConfigError(`config "judge.argv" element ${JSON.stringify(element)} contains a NUL or a line break; each element must be one line.`, "judge.argv");
	}
	if (isInlineCodeArgv(argv)) throw new GateBindingConfigError(`config "judge.argv" (${argv.join(" ")}) hands an interpreter inline code, or no script at all. A judge must be a program or a script file: put the code in a file and name it.`, "judge.argv");
	if (promptVia !== "stdin" && promptVia !== "arg") throw new GateBindingConfigError("config \"judge.prompt_via\" must be \"stdin\" or \"arg\".", "judge.prompt_via");
	if (output !== void 0 && output !== "text" && output !== "json") throw new GateBindingConfigError("config \"judge.output\" must be \"text\" or \"json\".", "judge.output");
	if (family === void 0) {
		if (uxFlow) throw new GateBindingConfigError(`config "judge.family" is required on a ux_flow custom judge: one of ${CUSTOM_JUDGE_FAMILIES.join(", ")}.`, "judge.family");
	} else if (typeof family !== "string" || !CUSTOM_JUDGE_FAMILIES.includes(family)) throw new GateBindingConfigError(`config "judge.family" must be one of ${CUSTOM_JUDGE_FAMILIES.join(", ")}.`, "judge.family");
	if (media === void 0) {
		if (uxFlow) throw new GateBindingConfigError("config \"judge.media\" is required on a ux_flow custom judge: { \"video\": …, \"images\": … }, each false, { \"via\": \"flag\", \"flag\": \"<flag>\" } or { \"via\": \"prompt_path\" }.", "judge.media");
	} else assertJudgeMedia(media);
}
/**
* `judge.media`: exactly `{ video, images }`, each `false`, a
* `{ via: "flag", flag }` (the flag is one option word, so it can never carry
* shell syntax or a second argument) or `{ via: "prompt_path" }`.
*/
function assertJudgeMedia(media) {
	if (!isPlainObject$1(media)) throw new GateBindingConfigError("config \"judge.media\" must be an object { video, images }.", "judge.media");
	const keys = Object.keys(media).sort();
	if (keys.length !== 2 || keys[0] !== "images" || keys[1] !== "video") throw new GateBindingConfigError(`config "judge.media" must have exactly the keys video and images (got ${keys.join(", ") || "none"}).`, "judge.media");
	for (const kind of ["video", "images"]) {
		const path = `judge.media.${kind}`;
		const delivery = media[kind];
		if (delivery === false) continue;
		if (!isPlainObject$1(delivery)) throw new GateBindingConfigError(`config "${path}" must be false, { "via": "flag", "flag": "<flag>" } or { "via": "prompt_path" }.`, path);
		const extra = Object.keys(delivery).filter((k) => k !== "via" && !(delivery.via === "flag" && k === "flag"));
		if (extra.length > 0) throw new GateBindingConfigError(`config "${path}" has keys a delivery does not read (${extra.join(", ")}).`, path);
		if (delivery.via === "prompt_path") continue;
		if (delivery.via !== "flag") throw new GateBindingConfigError(`config "${path}.via" must be "flag" or "prompt_path".`, `${path}.via`);
		const flag = delivery.flag;
		if (typeof flag !== "string" || !/^-{1,2}[A-Za-z0-9][A-Za-z0-9_-]*$/.test(flag)) throw new GateBindingConfigError(`config "${path}.flag" must be one option word such as "-i" or "--image".`, `${path}.flag`);
	}
}
/** Shells: inline code is a short-flag cluster containing `c`. */
const SHELLS = new Set([
	"sh",
	"bash",
	"zsh",
	"dash",
	"ksh",
	"fish"
]);
const NODE_LIKE = new Set([
	"node",
	"nodejs",
	"bun"
]);
const POWERSHELL = new Set(["pwsh", "powershell"]);
const OTHER_INTERPRETERS = new Set([
	"deno",
	"perl",
	"ruby",
	"php",
	"lua"
]);
const PYTHON = /^python(\d+(\.\d+)?)?$/;
/** Launchers that run the command after their own options. */
const LAUNCHERS = new Set([
	"env",
	"timeout",
	"nice",
	"nohup",
	"command",
	"exec"
]);
function basenameOf(element) {
	const parts = element.split("/");
	return parts[parts.length - 1] ?? element;
}
function isInterpreter(name) {
	return SHELLS.has(name) || NODE_LIKE.has(name) || POWERSHELL.has(name) || OTHER_INTERPRETERS.has(name) || PYTHON.test(name);
}
/** A short-option element: `-x`, `-abc`, never `--long` or a bare `-`. */
function shortCluster(element) {
	return element.length > 1 && element[0] === "-" && element[1] !== "-" ? element.slice(1) : null;
}
/**
* The letters of a short cluster up to the first option that takes a value
* (its value is attached, so the rest of the cluster is data, not flags).
*/
function flagLetters(cluster, takesValue) {
	let out = "";
	for (const ch of cluster) {
		out += ch;
		if (takesValue.includes(ch)) break;
	}
	return out;
}
/** `env -S` / `--split-string`, separate, attached or clustered. */
function isEnvSplitString(element) {
	if (element === "--split-string" || element.startsWith("--split-string=")) return true;
	const cluster = shortCluster(element);
	if (!cluster) return false;
	return flagLetters(cluster, "uC").includes("S");
}
/**
* Index of the interpreter (or program) after any launcher prefix, or -1
* when the argv is only a launcher. Throws `'split-string'` for `env -S`.
*/
function programIndex(argv) {
	let i = 0;
	while (i < argv.length && LAUNCHERS.has(basenameOf(argv[i]))) {
		const launcher = basenameOf(argv[i]);
		i++;
		if (launcher === "env") while (i < argv.length) {
			const element = argv[i];
			if (isEnvSplitString(element)) return "split-string";
			if (element === "--") {
				i++;
				break;
			}
			if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(element)) {
				i++;
				continue;
			}
			if (!element.startsWith("-")) break;
			i += element === "-u" || element === "-C" ? 2 : 1;
		}
		else if (launcher === "timeout") {
			while (i < argv.length && argv[i].startsWith("-")) {
				const element = argv[i];
				i += element === "-s" || element === "-k" ? 2 : 1;
				if (element === "--") break;
			}
			i++;
		} else if (launcher === "nice") while (i < argv.length && argv[i].startsWith("-")) i += argv[i] === "-n" ? 2 : 1;
		else if (launcher === "command" || launcher === "exec") while (i < argv.length && argv[i].startsWith("-")) i += argv[i] === "-a" ? 2 : 1;
	}
	return i < argv.length ? i : -1;
}
/** Does this interpreter option carry inline code? */
function optionCarriesCode(interpreter, element) {
	const cluster = shortCluster(element);
	if (SHELLS.has(interpreter)) return cluster != null && /^[A-Za-z]+$/.test(cluster) && cluster.includes("c");
	if (PYTHON.test(interpreter)) return cluster != null && flagLetters(cluster, "WXm").includes("c");
	if (interpreter === "perl") return cluster != null && /[eE]/.test(flagLetters(cluster, "IMmxid0CDlF"));
	if (interpreter === "ruby") return cluster != null && flagLetters(cluster, "IrCExFWKT0").includes("e");
	if (NODE_LIKE.has(interpreter)) {
		if (element === "--eval" || element === "--print" || element.startsWith("--eval=") || element.startsWith("--print=")) return true;
		if (cluster == null) return false;
		return /^[ep]/.test(cluster) || /^[a-z]+$/.test(cluster) && /[ep]/.test(cluster);
	}
	if (interpreter === "php") return cluster != null && cluster.startsWith("r");
	if (interpreter === "lua") return cluster != null && cluster.startsWith("e");
	if (POWERSHELL.has(interpreter)) {
		const option = element.replace(/^-{1,2}/, "").toLowerCase();
		if (option.length === 0 || option === element.toLowerCase()) return false;
		return "command".startsWith(option) || "encodedcommand".startsWith(option) || option === "ec";
	}
	return false;
}
/**
* Does `argv` hand an interpreter inline code, or no script at all?
*
* Best-effort, by design (plan ENG-8199 D2, Review R4 C12): it reads ONLY the
* interpreter's own options.
*
* 1. The interpreter is `argv[0]`, or the first element after a launcher
*    prefix (`env` with its options and `VAR=value` assignments, `timeout`
*    with its options and duration, `nice -n N`, `nohup`, `command`, `exec`).
*    An element that is not a known interpreter (`my-judge`, `codex`) has
*    nothing to check.
* 2. Its options are the elements after it that start with `-`, up to the
*    first that does not (the script path) or `--`. The script's own
*    arguments are never read: `python3 judge.py -c config.yaml` is fine.
* 3. Inline code among those options is refused, separate, attached or
*    clustered (`bash -lc`, `python3 -Ic`, `python3 -cimport os`, `perl -we`,
*    `node --eval=…`, `deno eval`, `php -r`, `lua -e`, `pwsh -Command`).
* 4. `env -S` / `--split-string` is refused: one argument becomes a command.
* 5. A bare interpreter (no script operand, or `-` as the script) is refused:
*    with `prompt_via: "stdin"` it would run the prompt, which embeds the
*    judged file, as code.
*
* A runner that takes code without a flag (`awk 'BEGIN{…}'`) gets through,
* and so does an option that takes a value before `-c` (`python3 -X dev -c`
* stops at `dev`). Owner/Admin registration is the real approval.
*/
function isInlineCodeArgv(argv) {
	const index = programIndex(argv);
	if (index === "split-string") return true;
	if (index < 0) return false;
	const interpreter = basenameOf(argv[index]);
	if (!isInterpreter(interpreter)) return false;
	let j = index + 1;
	while (j < argv.length) {
		const element = argv[j];
		if (element === "-") return true;
		if (element === "--") {
			j++;
			break;
		}
		if (!element.startsWith("-")) break;
		if (optionCarriesCode(interpreter, element)) return true;
		j++;
	}
	if (j >= argv.length || argv[j] === "-") return true;
	if (interpreter === "deno" && argv[j] === "eval") return true;
	return false;
}

//#endregion
//#region ../shared/dist/runs/ux-flow-invocation.js
/** The token that stands for the run's evidence folder (D6 substitutes it). */
const UX_FLOW_EVIDENCE_DIR_PLACEHOLDER = "{{levr_evidence_dir}}";

//#endregion
//#region ../shared/dist/runs/judge-stream-json.js
/**
* The stream-json transport of a judge prompt — ENG-16620 (plan ENG-16368 D1).
*
* agy ignores plain piped stdin; it reads stdin only with
* `--input-format stream-json`, one NDJSON message per line, and then needs
* `--output-format stream-json`, which prints one JSON event per line. Before
* this transport agy took the prompt as ONE argv string, and a judged file of
* a few hundred KB hit Linux's 131,072-byte `MAX_ARG_STRLEN` in `exec`
* (ENG-10004), so the 400 KB input bound was not real.
*
* Two small `node` programs do the conversion on the runner:
*
* - `STREAM_JSON_USER_LINE_SCRIPT` reads the whole prompt from stdin and
*   prints ONE line, the user event
*   `{"event":"user","message":{"content":[{"type":"text","text":<prompt>}]}}`.
*   The prompt is data to `JSON.stringify`: quotes, backslashes, newlines and
*   `$()` arrive byte for byte, and nothing in it is ever run.
* - `STREAM_JSON_RESULT_FILTER` reads the judge's whole output and prints ONE
*   line: the LAST line whose `event` field is `result`, projected to
*   `{"event":"result","result":{"status","response","error"}}` (usage and
*   other metadata dropped). It selects the envelope only; it never looks
*   inside `response`, so reading the verdict stays the verdict parser's job.
*   It keeps ONE verdict copy (A2, D1.11): with `--json-schema` agy's result
*   carries the verdict twice, as `structured_output` and as `response`, so
*   the projection keeps `structured_output` when present and drops
*   `response`; otherwise it keeps `response`. Printing both would count the
*   same verdict twice against the answer's byte bound.
*   When the output holds no result event at all (the judge crashed before it
*   could print one), it prints NOTHING on stdout: it selects an envelope and
*   never invents one. The diagnostic, `no result event in the judge output:
*   <the last STREAM_JSON_RAW_TAIL_CHARS characters of the raw output>`, goes
*   to stderr, which the template's `__out=$(…)` does not capture, so it
*   reaches the runner's output unchanged. The invocation still ends
*   `exit $__jrc`, so the judge's own status decides, and an empty answer
*   reads as no verdict (an error, never a pass).
*
* The renderer never splices either program into the rendered `bash -c '…'`
* text (whose contract is "fixed shape, no single quote"): both travel as
* env-prefix assignments, `GATE_JUDGE_STDIN_WRAP` and
* `GATE_JUDGE_RESULT_FILTER`, and run as `node -e "$GATE_JUDGE_STDIN_WRAP"`.
* They are written without a single quote all the same.
*
* Pure data: no framework, no I/O at import.
*/
/**
* Reads stdin to the end (as bytes, decoded once as UTF-8, so a multibyte
* character split across chunks is kept whole) and prints the one user event.
*/
const STREAM_JSON_USER_LINE_SCRIPT = [
	"process.stdout.on(\"error\", () => {});",
	"const chunks = [];",
	"process.stdin.on(\"data\", (d) => chunks.push(d));",
	"process.stdin.on(\"end\", () => {",
	"  const text = Buffer.concat(chunks).toString(\"utf8\");",
	"  const event = { event: \"user\", message: { content: [{ type: \"text\", text }] } };",
	"  process.stdout.write(JSON.stringify(event) + \"\\n\");",
	"});"
].join("\n");
/** How much of a result-less output the filter reports on stderr. */
const STREAM_JSON_RAW_TAIL_CHARS = 2e3;
/**
* Reads the judge's output to the end and prints only the last `result`
* event, projected to status / one verdict copy (`structured_output` when
* present, else `response`) / error. With no result event it prints nothing
* on stdout and the raw tail on stderr. A line that is not a JSON
* object, or whose `event` is not `result`, is skipped.
*/
const STREAM_JSON_RESULT_FILTER = [
	"const chunks = [];",
	"process.stdin.on(\"data\", (d) => chunks.push(d));",
	"process.stdin.on(\"end\", () => {",
	"  const raw = Buffer.concat(chunks).toString(\"utf8\");",
	"  let last = null;",
	"  for (const line of raw.split(\"\\n\")) {",
	"    const t = line.trim();",
	"    if (!t.startsWith(\"{\")) continue;",
	"    let o = null;",
	"    try { o = JSON.parse(t); } catch { continue; }",
	"    if (o !== null && typeof o === \"object\" && o.event === \"result\") last = o;",
	"  }",
	"  if (last === null) {",
	"    const tail = raw.trim().slice(-" + String(STREAM_JSON_RAW_TAIL_CHARS) + ");",
	"    process.stderr.write(\"no result event in the judge output\" + (tail ? \": \" + tail : \"\") + \"\\n\");",
	"    return;",
	"  }",
	"  const r = last.result !== null && typeof last.result === \"object\" ? last.result : {};",
	"  const verdict = r.structured_output !== undefined && r.structured_output !== null ? { structured_output: r.structured_output } : { response: r.response ?? null };",
	"  const out = { event: \"result\", result: { status: r.status ?? null, ...verdict, error: r.error ?? null } };",
	"  process.stdout.write(JSON.stringify(out) + \"\\n\");",
	"});"
].join("\n");

//#endregion
//#region ../shared/dist/runs/binding-command-migration.js
/** An object with an `argv` array is one slot leaf, not a path-prefix map. */
function isArgvSlotValue(value) {
	if (value == null || typeof value !== "object" || Array.isArray(value)) return false;
	return Array.isArray(value.argv);
}
/** `{ legacy: command }` is one slot leaf. */
function isLegacySlotValue(value) {
	if (value == null || typeof value !== "object" || Array.isArray(value)) return false;
	return typeof value.legacy === "string";
}
/** Shell text of a resolved slot, placeholders left unquoted. */
function resolvedSlotText(slot) {
	if (slot.kind === "legacy") return slot.command ?? "";
	const argv = (slot.argv ?? []).join(" ");
	if (!slot.cwd || slot.cwd === ".") return argv;
	return `cd ${slot.cwd} && ${argv}`;
}

//#endregion
//#region ../shared/dist/runs/gate-command-authoring.js
/**
* Write-time validation of a rendered gate command (ENG-6176).
*
* Pure domain: no NestJS and no database. Callers turn a refusal into a
* 400 `GATE_COMMAND_REFUSED` and write nothing.
*
* `fail_closed`: a command the validator refuses is never written, deployed,
* or issued. An unknown placeholder type gets a generic sample and is
* validated. It is never skipped.
*/
const GATE_COMMAND_REFUSED = "GATE_COMMAND_REFUSED";
const PLACEHOLDER = /\{([^{}]+)\}/g;
/**
* One sample per `{placeholder}` in `template`.
*
* Named samples win over the declared type: `{workspace_dir}` is
* `apps/sample` and `{test_file}` is `src/sample.spec.ts`. A declared
* `path` is `src/sample.ts` and a declared `string` is `sample`. Anything
* else, including a placeholder with no declaration, is the generic
* `sample` (`fail_closed`).
*/
function samplePlaceholderValues(template, paramSchema = {}) {
	const values = {};
	for (const match of template.matchAll(PLACEHOLDER)) {
		const name = match[1];
		if (!name || values[name] !== void 0) continue;
		values[name] = sampleFor(name, paramSchema[name]?.type);
	}
	return values;
}
function sampleFor(name, declaredType) {
	if (name === "workspace_dir") return "apps/sample";
	if (name === "test_file") return "src/sample.spec.ts";
	if (declaredType === "path") return "src/sample.ts";
	if (declaredType === "string") return "sample";
	return "sample";
}
function renderGateCommandTemplate(template, values) {
	return template.replace(PLACEHOLDER, (whole, name) => Object.prototype.hasOwnProperty.call(values, name) ? values[name] : whole);
}
/**
* Every command under `config.cmd` and `config.impl`.
*
* A path-prefix map is a command per prefix. An argv leaf is one command:
* its unquoted `cd <cwd> && argv` text, so the allowlist sees the same
* shape a string slot used to store. A `{ legacy }` leaf is that string.
* The slot key is the path (`cmd.typecheck`, or `cmd.test.unit.scripts/`
* for a map). `sandbox_policy` is not a command template.
*/
function commandSlotsInBindingConfig(config) {
	if (config == null || typeof config !== "object" || Array.isArray(config)) return [];
	const record = config;
	const slots = [];
	collectCommandStrings(record.cmd, "cmd", slots);
	collectCommandStrings(record.impl, "impl", slots);
	return slots;
}
/**
* `resolver_template.template`, when the payload sets one.
* Slot key is `resolver_template.template`. Declared param types drive samples.
*/
function commandSlotInResolverTemplate(resolverTemplate) {
	if (resolverTemplate == null || typeof resolverTemplate !== "object" || Array.isArray(resolverTemplate)) return null;
	const record = resolverTemplate;
	if (typeof record.template !== "string") return null;
	const template = record.template.trim();
	if (template.length === 0) return null;
	return {
		slotKey: "resolver_template.template",
		template,
		paramSchema: paramSchemaOf(record.param_schema)
	};
}
/**
* Every command a `resolver_template` carries: its shell `template` and an
* argv `op_template` (ENG-6180 review). The op_template is what the renderer
* issues, so it is validated at write time exactly like the template string,
* as its unquoted `cd <cwd> && argv` text. Slot keys are
* `resolver_template.template` and `resolver_template.op_template`.
*/
function commandSlotsInResolverTemplate(resolverTemplate) {
	const slots = [];
	const templateSlot = commandSlotInResolverTemplate(resolverTemplate);
	if (templateSlot) slots.push(templateSlot);
	if (resolverTemplate == null || typeof resolverTemplate !== "object" || Array.isArray(resolverTemplate)) return slots;
	const record = resolverTemplate;
	const op = record.op_template;
	if (op == null || typeof op !== "object" || Array.isArray(op)) return slots;
	const opRecord = op;
	if (opRecord.op !== "argv") return slots;
	const argv = opRecord.argv;
	if (!Array.isArray(argv) || argv.length === 0 || argv.some((element) => typeof element !== "string" || element.length === 0)) {
		slots.push({
			slotKey: "resolver_template.op_template",
			template: "",
			paramSchema: paramSchemaOf(record.param_schema)
		});
		return slots;
	}
	const cwdRaw = opRecord.cwd;
	const cwd = typeof cwdRaw === "string" && cwdRaw.length > 0 ? cwdRaw : ".";
	slots.push({
		slotKey: "resolver_template.op_template",
		template: resolvedSlotText({
			kind: "argv",
			cwd,
			argv
		}),
		paramSchema: paramSchemaOf(record.param_schema)
	});
	return slots;
}
function collectCommandStrings(value, path, slots) {
	if (typeof value === "string") {
		const template = value.trim();
		if (template.length > 0) slots.push({
			slotKey: path,
			template
		});
		return;
	}
	if (isArgvSlotValue(value)) {
		if (value.argv.length === 0 || value.argv.some((element) => typeof element !== "string")) return;
		const cwdRaw = value.cwd;
		const template = resolvedSlotText({
			kind: "argv",
			cwd: typeof cwdRaw === "string" && cwdRaw.length > 0 ? cwdRaw : ".",
			argv: value.argv
		});
		if (template.trim().length > 0) slots.push({
			slotKey: path,
			template
		});
		return;
	}
	if (isLegacySlotValue(value)) {
		if (value.legacy.trim().length > 0) slots.push({
			slotKey: path,
			template: value.legacy
		});
		return;
	}
	if (value != null && typeof value === "object" && !Array.isArray(value)) for (const [key, child] of Object.entries(value)) collectCommandStrings(child, `${path}.${key}`, slots);
}
function paramSchemaOf(value) {
	if (value == null || typeof value !== "object" || Array.isArray(value)) return;
	const schema = {};
	for (const [key, decl] of Object.entries(value)) if (decl != null && typeof decl === "object" && !Array.isArray(decl)) {
		const type = decl.type;
		schema[key] = { type: typeof type === "string" ? type : void 0 };
	}
	return schema;
}
/**
* Render `template` with real values when they were given, otherwise with
* typed samples, then run `validate`. A refusal's `reason` names the slot and
* the validator's reason, never the rendered command: a binding's command text
* can carry a credential (`Authorization: Bearer …`), and the reason is printed
* by the CLI and returned in 400s. The rendered text stays on `rendered` for a
* caller that has checked it is safe to show.
*/
function validateRenderedSlotCommand(input) {
	const values = input.paramValues ?? samplePlaceholderValues(input.template, input.paramSchema ?? {});
	const rendered = renderGateCommandTemplate(input.template, values);
	const reason = rendered.trim().length === 0 ? "fail_closed: the command is empty" : input.validate(rendered);
	if (reason == null) return {
		ok: true,
		rendered
	};
	return {
		ok: false,
		code: GATE_COMMAND_REFUSED,
		rendered,
		reason: `${GATE_COMMAND_REFUSED}: slot ${input.slotKey}: ${reason}`
	};
}

//#endregion
//#region ../shared/dist/runs/gate-bindings-payload.js
/** A file, binding, config or command the import refuses. */
var PayloadError = class extends Error {
	constructor(message) {
		super(message);
		this.name = "PayloadError";
	}
};
const TOP_KEYS = new Set([
	"description",
	"definitions",
	"bindings"
]);
const BINDING_KEYS = new Set([
	"gate_key",
	"repo_key",
	"path_prefix",
	"enabled",
	"config",
	"note",
	"delete"
]);
const DELETE_ENTRY_KEYS = new Set([
	"gate_key",
	"repo_key",
	"path_prefix",
	"note",
	"delete"
]);
const DEFINITION_KEYS = new Set([
	"key",
	"name",
	"description",
	"technique",
	"category",
	"resolver_template"
]);
const DEFINITION_KEY_RE = /^[a-z0-9_]+$/;
function isPlainObject(value) {
	return value != null && typeof value === "object" && !Array.isArray(value);
}
function optionalTierValue(entry, field, at) {
	const value = entry[field];
	if (value === void 0 || value === null) return null;
	if (typeof value !== "string" || value.trim() === "") throw new PayloadError(`${at}.${field} must be a non-empty string or null`);
	return value;
}
/** The key a binding's tier is matched on. */
function bindingTierKey(b) {
	return JSON.stringify([
		b.gate_key,
		b.repo_key ?? null,
		b.path_prefix ?? null
	]);
}
function parseBinding(entry, at) {
	if (!isPlainObject(entry)) throw new PayloadError(`${at} is not an object`);
	for (const key of Object.keys(entry)) if (!BINDING_KEYS.has(key)) throw new PayloadError(`${at}: unknown field "${key}"`);
	const gateKey = entry.gate_key;
	if (typeof gateKey !== "string" || gateKey.trim() === "") throw new PayloadError(`${at}.gate_key must be a non-empty string`);
	if (entry.note !== void 0 && typeof entry.note !== "string") throw new PayloadError(`${at}.note must be a string`);
	if (entry.delete !== void 0 && typeof entry.delete !== "boolean") throw new PayloadError(`${at}.delete must be a boolean`);
	const tier = {
		gate_key: gateKey,
		repo_key: optionalTierValue(entry, "repo_key", at),
		path_prefix: optionalTierValue(entry, "path_prefix", at)
	};
	const note = entry.note ? { note: entry.note } : {};
	if (entry.delete === true) {
		for (const key of Object.keys(entry)) if (!DELETE_ENTRY_KEYS.has(key)) throw new PayloadError(`${at}: a "delete": true entry names the binding to delete and nothing else; remove "${key}"`);
		return {
			...tier,
			enabled: false,
			config: {},
			...note,
			delete: true
		};
	}
	const config = entry.config ?? {};
	if (!isPlainObject(config)) throw new PayloadError(`${at}.config must be an object`);
	if (entry.enabled !== void 0 && typeof entry.enabled !== "boolean") throw new PayloadError(`${at}.enabled must be a boolean`);
	return {
		...tier,
		enabled: entry.enabled !== false,
		config,
		...note
	};
}
function parseDefinition(entry, at) {
	if (!isPlainObject(entry)) throw new PayloadError(`${at} is not an object`);
	if ("delete" in entry) throw new PayloadError(`${at}: a definition cannot be deleted by import (that removes every gate of the type); delete it on purpose instead`);
	for (const key$1 of Object.keys(entry)) if (!DEFINITION_KEYS.has(key$1)) throw new PayloadError(`${at}: unknown field "${key$1}"`);
	const key = entry.key;
	if (typeof key !== "string" || !DEFINITION_KEY_RE.test(key)) throw new PayloadError(`${at}.key must be lowercase snake_case`);
	if (typeof entry.name !== "string" || entry.name.trim() === "") throw new PayloadError(`${at}.name must be a non-empty string`);
	for (const field of ["description", "category"]) {
		const v = entry[field];
		if (v !== void 0 && v !== null && typeof v !== "string") throw new PayloadError(`${at}.${field} must be a string or null`);
	}
	if (entry.technique !== void 0 && !isVerificationTechnique(entry.technique)) throw new PayloadError(`${at}.technique "${String(entry.technique)}" is not a verification technique`);
	const template = entry.resolver_template;
	if (template !== void 0 && template !== null && !isPlainObject(template)) throw new PayloadError(`${at}.resolver_template must be an object or null`);
	const def = {
		key,
		name: entry.name
	};
	if (entry.description !== void 0) def.description = entry.description;
	if (entry.technique !== void 0) def.technique = entry.technique;
	if (entry.category !== void 0) def.category = entry.category;
	if (template !== void 0) def.resolver_template = template;
	return def;
}
/** Parse and shape-check a gate configuration file. Throws `PayloadError`. */
function parsePayload(raw) {
	if (!isPlainObject(raw) || !Array.isArray(raw.bindings)) throw new PayloadError("the file must be an object with a \"bindings\" array");
	for (const key of Object.keys(raw)) if (!TOP_KEYS.has(key)) throw new PayloadError(`unknown field "${key}"`);
	if (raw.description !== void 0 && typeof raw.description !== "string") throw new PayloadError("\"description\" must be a string");
	if (raw.definitions !== void 0 && !Array.isArray(raw.definitions)) throw new PayloadError("\"definitions\" must be an array");
	const seenTier = /* @__PURE__ */ new Set();
	const bindings = raw.bindings.map((entry, i) => {
		const b = parseBinding(entry, `bindings[${i}]`);
		const tier = bindingTierKey(b);
		if (seenTier.has(tier)) throw new PayloadError(`bindings[${i}]: the tier (gate_key "${b.gate_key}", repo_key ${b.repo_key ?? "null"}, path_prefix ${b.path_prefix ?? "null"}) appears twice`);
		seenTier.add(tier);
		return b;
	});
	const seenKey = /* @__PURE__ */ new Set();
	const definitions = (raw.definitions ?? []).map((entry, i) => {
		const d = parseDefinition(entry, `definitions[${i}]`);
		if (seenKey.has(d.key)) throw new PayloadError(`definitions[${i}]: key "${d.key}" appears twice`);
		seenKey.add(d.key);
		return d;
	});
	return {
		...typeof raw.description === "string" ? { description: raw.description } : {},
		definitions,
		bindings
	};
}
/** Every command a config issues, with the slot path it sits at. */
function commandLeaves(config) {
	const out = [];
	const walk = (node, at, key) => {
		if (typeof node === "string") {
			out.push({
				path: at,
				command: node,
				...key ? { key } : {}
			});
			return;
		}
		if (!isPlainObject(node)) return;
		if (Array.isArray(node.argv)) {
			out.push({
				path: at,
				command: node.argv.map(String).join(" "),
				...key ? { key } : {}
			});
			return;
		}
		if (typeof node.legacy === "string") {
			out.push({
				path: at,
				command: node.legacy,
				...key ? { key } : {}
			});
			return;
		}
		for (const [k, child] of Object.entries(node)) walk(child, `${at}.${k}`, k);
	};
	for (const root of ["cmd", "impl"]) if (config[root] !== void 0) walk(config[root], root);
	return out;
}
/**
* Every check that needs no network or database: each binding config's shape
* and each command slot, rendered with typed samples and run through the
* gate command allowlist exactly as the server checks it at write time; and
* each definition's resolver template commands. Throws `PayloadError` naming
* the entry. Delete entries carry no config and are not checked.
*
* Which `params` a binding may carry depends on its definition's resolver.
* Locally that is known for a definition in the file and for the system gate
* types (the key is the resolver); for any other key the `params` subtree is
* left to the server, which checks every row against the stored definition,
* so a valid file is never refused here. The server passes
* `{ configShape: false }` and runs that per-row check itself.
*/
function validatePayload(payload, opts = {}) {
	const fileResolver = new Map(payload.definitions.map((d) => {
		const r = d.resolver_template?.resolver;
		return [d.key, typeof r === "string" ? r : null];
	}));
	for (const def of payload.definitions) for (const slot of commandSlotsInResolverTemplate(def.resolver_template ?? null)) {
		const result = validateRenderedSlotCommand({
			slotKey: slot.slotKey,
			template: slot.template,
			paramSchema: slot.paramSchema,
			validate: validateGateCommand
		});
		if (!result.ok) throw new PayloadError(`definition ${def.key}: ${result.reason}`);
	}
	for (const binding of payload.bindings) {
		if (binding.delete) continue;
		try {
			if (opts.configShape !== false) {
				const key = binding.gate_key;
				if (fileResolver.has(key)) assertWellFormedGateBindingConfig(binding.config, key, fileResolver.get(key));
				else if (Object.prototype.hasOwnProperty.call(BINDING_PARAM_DEFAULTS, key)) assertWellFormedGateBindingConfig(binding.config, key, key);
				else {
					const { params: _left,...rest } = binding.config;
					assertWellFormedGateBindingConfig(rest, key);
				}
			}
		} catch (e) {
			if (e instanceof GateBindingConfigError) throw new PayloadError(`${binding.gate_key}: ${e.message}`);
			throw e;
		}
		for (const slot of commandSlotsInBindingConfig(binding.config)) {
			const result = validateRenderedSlotCommand({
				slotKey: slot.slotKey,
				template: slot.template,
				paramSchema: slot.paramSchema,
				validate: validateGateCommand
			});
			if (!result.ok) throw new PayloadError(`${binding.gate_key}: ${result.reason}`);
		}
	}
}
/**
* The files a file's lanes name, repository-relative: script paths in a
* command, `tests/<name>.rs` for each `--test <name>`, and path-prefix keys
* that name a file. Placeholders (`{path}`) are not files.
*/
function namedFiles(payload) {
	const files = /* @__PURE__ */ new Set();
	for (const binding of payload.bindings) for (const leaf of commandLeaves(binding.config)) {
		const words = leaf.command.split(/\s+/);
		words.forEach((word, i) => {
			if (word === "--test" && words[i + 1] && !words[i + 1].includes("{")) files.add(`tests/${words[i + 1]}.rs`);
			else if (/^[\w.-]+(?:\/[\w.-]+)+\.[A-Za-z0-9]+$/.test(word) && !word.startsWith("@")) files.add(word);
		});
		if (leaf.key && /\.[A-Za-z0-9]+$/.test(leaf.key) && leaf.key.includes("/")) files.add(leaf.key);
	}
	return [...files].sort();
}
/** `namedFiles` for which `exists(relativePath)` is false. */
function missingFiles(payload, exists) {
	return namedFiles(payload).filter((f) => !exists(f));
}
/** Structural equality over JSON values; key order does not matter. */
function jsonEqual(a, b) {
	if (a === b) return true;
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
		return a.every((v, i) => jsonEqual(v, b[i]));
	}
	if (isPlainObject(a) && isPlainObject(b)) {
		const ka = Object.keys(a).filter((k) => a[k] !== void 0);
		const kb = Object.keys(b).filter((k) => b[k] !== void 0);
		if (ka.length !== kb.length) return false;
		return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && jsonEqual(a[k], b[k]));
	}
	return false;
}

//#endregion
//#region ../shared/dist/runs/gate-expectations.js
/** The branch names a positive grep count may be judged by. */
const POSITIVE_COUNT = [
	"count OP N",
	">= N",
	">= N each",
	"both >= N",
	"PASS"
];
/** The branch names a NEGATIVE grep count may be judged by. */
const NEGATIVE_COUNT = ["zero", "count OP N"];
const expect = (defaultExpected, accepts) => ({
	defaultExpected,
	verdictSource: "expectation",
	...accepts ? { accepts } : {}
});
const RUNNER = {
	defaultExpected: null,
	verdictSource: "runner"
};
const JUDGE = {
	defaultExpected: null,
	verdictSource: "judge"
};
/**
* Every system gate type's expectation contract — ENG-5967 A.
*
* The user-decided defaults (binding): `file_exists` EXISTS, `file_not_exists`
* NOT_EXISTS, `file_contains`/`module_imports` `>= 1`, `file_not_contains`/
* `no_stubs` `0`, `done_criteria_check` `all met`, `shell` `exit 0`. The rest
* follow the same reading of their own templates: a grep count asks `>= 1`
* (or `0` when it is a prohibition), a script whose exit code is its verdict
* asks `exit 0`, and a check that prints one token asks for that token.
*
* `seed_data_count` deliberately has NO default: "there should be exactly N"
* has no N anyone but the author knows, so deploy refuses it without one.
*/
const GATE_TYPE_EXPECTATIONS = {
	file_exists: expect("EXISTS", [
		"EXISTS",
		"exit 0",
		"contains:"
	]),
	entity_generated: expect("EXISTS", [
		"EXISTS",
		"exit 0",
		"contains:"
	]),
	file_not_exists: expect("NOT_EXISTS", [
		"NOT_EXISTS",
		"exit 0",
		"contains:"
	]),
	file_contains: expect(">= 1", POSITIVE_COUNT),
	module_imports: expect(">= 1", POSITIVE_COUNT),
	schema_has_field: expect(">= 1", POSITIVE_COUNT),
	entity_has_column: expect(">= 1", POSITIVE_COUNT),
	service_has_method: expect(">= 1", POSITIVE_COUNT),
	assertion_floor: expect(">= 1", POSITIVE_COUNT),
	seed_data_count: {
		defaultExpected: null,
		verdictSource: "expectation",
		accepts: POSITIVE_COUNT.concat(["zero"])
	},
	file_not_contains: expect("0", NEGATIVE_COUNT),
	no_stubs: expect("0", NEGATIVE_COUNT),
	symbol_removed: expect("0", NEGATIVE_COUNT),
	done_criteria_check: expect("all met", [
		"all met",
		"exit 0",
		"contains:"
	]),
	schema_registered: expect("PASS", ["PASS", "contains:"]),
	shell: expect("exit 0"),
	typecheck: expect("exit 0"),
	lint: expect("exit 0"),
	changed_line_coverage: expect("exit 0"),
	secret_scan: expect("exit 0"),
	security_testing: expect("exit 0"),
	iac_misconfig: expect("exit 0"),
	dependency_audit: expect("exit 0"),
	fails_on_base: expect("exit 0"),
	mutation_score: expect("exit 0"),
	symbol_referenced: expect("exit 0"),
	ast_pattern: expect("exit 0"),
	schema_column_set: expect("exit 0"),
	migration_revert_scope: expect("exit 0"),
	migration_contains: expect("exit 0"),
	unit_test_pass: RUNNER,
	e2e_test_pass: RUNNER,
	ci_workflow: {
		defaultExpected: null,
		verdictSource: "server"
	},
	spec_conformance: JUDGE,
	behavioral_intent: JUDGE,
	edge_case_coverage: JUDGE,
	guided: {
		defaultExpected: null,
		verdictSource: "observation"
	}
};

//#endregion
//#region ../shared/dist/schemas/test-data.zod.js
const GherkinKeywordSchema = z.enum([
	"Given",
	"When",
	"Then",
	"And",
	"But",
	"*"
]);
const DataTableDataSchema = z.object({ rows: z.array(z.array(z.string())).describe("") }).describe("");
/**
* A GUIDED step — plan ENG-4825 D-F / R7.1, R7.2, R7.8.
*
* A gate a human *or an agent* performs: an instruction and what should be
* true afterwards. It is the third step shape, alongside the legacy shell
* (`method`) and the declarative (`type` + `params`) forms.
*
* ## Why `guided` and not `manual`
*
* Seven real manual tests in the corpus already carry `type: 'manual'` on
* their steps. Reusing that marker would retroactively turn them into gates an
* agent is expected to perform and record per-step results for, which is not
* what their authors wrote. A new word costs nothing and cannot collide.
*
* ## Why the field is `step` and not `method`
*
* `method` means "a shell command to run". A guided step is an instruction to
* follow, and calling it `method` would invite every executor that shells out
* on `method` to try. The normaliser must NOT rename it — see
* `test.service.ts`.
*
* ## Ordering matters — this arm goes FIRST in every union
*
* The competitor is the DECLARATIVE arm, which accepts any `type` string and
* has no `step` field: under `.strict()` it rejects, but under `.passthrough()`
* a guided step matching it would keep `step` only by accident of the
* passthrough, and a later `.strict()` consumer would silently drop the
* instruction. First place makes the match deterministic instead.
*/
const GuidedStepItemSchema = z.object({
	id: z.string().uuid().optional(),
	type: z.literal("guided"),
	step: z.string().describe(""),
	expected_result: z.string().optional().describe(""),
	result: z.string().optional().describe(""),
	technique: VerificationTechniqueSchema.optional().describe("")
});
const StepItemSchema = z.object({
	id: z.string().uuid().optional(),
	method: z.string(),
	expected_result: z.string().optional(),
	shared_step_id: z.string().uuid().optional(),
	keyword: GherkinKeywordSchema.optional(),
	data_table: DataTableDataSchema.optional().describe(""),
	technique: VerificationTechniqueSchema.optional().describe("")
});
const PreconditionItemSchema = z.object({
	id: z.string().uuid().optional(),
	condition: z.string(),
	shared_precondition_id: z.string().uuid().optional(),
	keyword: GherkinKeywordSchema.optional(),
	data_table: DataTableDataSchema.optional().describe("")
});
/**
* Strict test data schema for MCP tools.
* Rejects unknown fields so LLMs receive clear schema guidance.
*/
const TestDataSchemaStrict = z.object({
	description: z.string().optional().describe(""),
	shared_precondition_id: z.string().uuid().nullable().optional().describe(""),
	preconditions: z.array(PreconditionItemSchema).optional().describe(""),
	steps: z.array(z.union([GuidedStepItemSchema, StepItemSchema])).optional().describe("")
}).strict().describe("");

//#endregion
//#region ../shared/dist/schemas/review-loop-events.zod.js
/**
* ENG-3822 (D17 of ENG-3320) — wire format for review-loop escape events
* published by `apps/github-app` to the JetStream subject
* `jobs.backender.review_loop.event` (BACKENDER_RX stream) and consumed
* by backender's `ReviewLoopEventConsumer`, which feeds the existing
* `ReviewLoopEscapeService` (D13). Replaces the retired
* `POST /v1/internal/github/review-loop/event` internal HTTP endpoint.
*
* This is the SINGLE source of truth for the payload shape — both sides
* parse/build through these schemas; never hand-roll the type on either
* side (the jira `@levr/jira-shared` payload-schema precedent).
*
* ## What the event carries — and deliberately does NOT (dedupe vs DB)
*
* github-app persists webhook data to the shared DB BEFORE these events
* are published (`webhook.service.ts` awaits the persistence handlers
* first), so the event only carries what the DB does **not** already
* reliably hold at consume time:
*
* - PR `body` / `head_sha` / `merged_at`: NOT carried. Reliably present on
*   `github_pull_request` (upserted by `PullRequestService.upsertFromWebhook`
*   before publish; the publisher gates on the same repo-linked +
*   `pr_sync_enabled` conditions as the upsert). The consumer hydrates them
*   from the DB row.
* - PR changed filenames: CARRIED. Nothing persists them; github-app fetches
*   them (metadata only, never contents) at publish time.
* - `merge_commit_sha`: CARRIED. `github_pull_request` has no such column.
* - push commit `{sha, message}` pairs: CARRIED. `github_commit` persistence
*   is best-effort — capped at 50 commits per push and fail-soft per row
*   (`CommitService.processCommit` returns null on save failure), so the DB
*   is NOT a reliable source for the exact commit set of this push.
*
* The `event` discriminator values intentionally match the
* `REVIEW_LOOP_PUSH_EVENT` / `REVIEW_LOOP_PR_MERGED_EVENT` constants in
* backender's `review-loop-escape.service.ts` (the D13 HTTP contract this
* transport replaces) so the consumer's event→DTO mapping is 1:1.
*/
const REVIEW_LOOP_EVENT_PUSH = "push";
const REVIEW_LOOP_EVENT_PR_MERGED = "pull_request_merged";
/** A pushed commit — message is required for `This reverts commit <sha>` detection. */
const ReviewLoopCommitSchema = z.object({
	sha: z.string().min(1),
	message: z.string()
});
const ReviewLoopPushEventSchema = z.object({
	event: z.literal(REVIEW_LOOP_EVENT_PUSH),
	workspace_id: z.string().uuid(),
	github_repository_id: z.string().uuid(),
	repo_full_name: z.string(),
	ref: z.string(),
	default_branch: z.string().min(1).nullable().optional(),
	commits: z.array(ReviewLoopCommitSchema).min(1),
	producer_id: z.string()
});
const ReviewLoopPrMergedEventSchema = z.object({
	event: z.literal(REVIEW_LOOP_EVENT_PR_MERGED),
	workspace_id: z.string().uuid(),
	github_repository_id: z.string().uuid(),
	repo_full_name: z.string(),
	installation_id: z.number().int(),
	pr_number: z.number().int().positive(),
	merge_commit_sha: z.string().nullable(),
	changed_files: z.array(z.string()),
	changed_files_truncated: z.boolean(),
	producer_id: z.string()
});
/**
* Discriminated union over `event`. An unknown `event` value fails parse —
* the consumer must treat that as an explicit reject (loud log + term),
* never a silent ack (the webhook default-throw rule, transposed).
*/
const ReviewLoopEventSchema = z.discriminatedUnion("event", [ReviewLoopPushEventSchema, ReviewLoopPrMergedEventSchema]);

//#endregion
//#region ../shared/dist/issues/dependencies/blocking-relations.js
/**
* The one fold of the four blocking relation shapes (Plan ENG-12527, D1.1,
* ENG-13042).
*
* `blocks`, `blocked_by`, `depends_on` and `is_dependency_of` all mean "one
* issue cannot finish until another one is". This module is the only place
* that knows which end of each shape is the blocked one and which is the
* blocker, so the next-issue ranker (`buildRankingSnapshot`) and the
* dependency model (`buildDependencyModel`) cannot disagree about what blocks
* what (U1). `depends_on` and `is_dependency_of` are SOFT links (drawn dashed,
* U6); the other two are HARD. Both kinds block.
*
* Pure and browser-safe: no imports.
*/
/**
* Each blocking relation type name and how to read it: `blocked_by` and
* `depends_on` forward, `blocks` and `is_dependency_of` in reverse.
*/
const BLOCKING_RELATION_SHAPES = Object.freeze({
	blocked_by: Object.freeze({
		direction: "forward",
		strength: "hard"
	}),
	depends_on: Object.freeze({
		direction: "forward",
		strength: "soft"
	}),
	blocks: Object.freeze({
		direction: "reverse",
		strength: "hard"
	}),
	is_dependency_of: Object.freeze({
		direction: "reverse",
		strength: "soft"
	})
});
/**
* A Map, not the record above: a lookup by key on a plain object also finds
* `constructor` and `__proto__`, which are not relation types.
*/
const SHAPE_BY_NAME = new Map(Object.entries(BLOCKING_RELATION_SHAPES));

//#endregion
//#region ../shared/dist/issues/next-issue/dependency-neighbourhood.js
/** The blocking relation type names, lowercased, as the server matches them. */
const BLOCKING_NAMES = new Set(Object.keys(BLOCKING_RELATION_SHAPES));

//#endregion
//#region ../shared/dist/issues/next-issue/job-profiles.js
/** States where a deliverable waits for verification (QA's lead tier). */
const VERIFICATION_STATE_NAMES = ["In Review", "Gates Pending"];
/**
* The state named Review that PM's lead tier admits Proposals and Plans from
* (a Plan's own `Review` state). A Proposal's `In Review` is a verification
* name, declared once in VERIFICATION_STATE_NAMES, and is NOT part of this
* tier; Proposals reach PM through the triage clause instead.
*/
const PM_REVIEW_STATE_NAMES = ["Review"];
/** The dev type order. An untyped or unknown type sorts after the last tier. */
const DEV_TYPE_TIERS = [
	["Incident"],
	["Bug", "Security"],
	["Deliverable", "Finding"],
	[
		"Task",
		"Feature",
		"Improvement",
		"Story",
		"Chore"
	],
	["Doc", "Test"]
];
/** Case-insensitive, whitespace-trimmed name match. */
function nameMatches(name, names) {
	if (!name) return false;
	const needle = name.trim().toLowerCase();
	return names.some((candidate) => candidate.toLowerCase() === needle);
}
const DEV_PROFILE = {
	job: "dev",
	typeTiers: DEV_TYPE_TIERS,
	leadTier: null,
	admittedContainerTypes: [],
	affinity: null
};
/** Move `promoted` types into a new first tier, keeping the rest in dev order. */
function promoteTypes(tiers, promoted) {
	const promotedLower = new Set(promoted.map((t) => t.toLowerCase()));
	return [promoted, ...tiers.map((tier) => tier.filter((t) => !promotedLower.has(t.toLowerCase()))).filter((tier) => tier.length > 0)];
}
const QA_VERIFICATION_TIER = {
	name: "verification",
	matches: (issue$2) => nameMatches(issue$2.stateName, VERIFICATION_STATE_NAMES),
	reason: () => "waiting in verification"
};
/**
* PM's lead tier: every triage-type issue (a Decision awaiting an answer is
* one), plus Proposals and Plans in a state named Review
* (PM_REVIEW_STATE_NAMES). A Proposal in Triage matches the first clause; a
* Proposal, Plan or Decision in any other state does not.
*/
const PM_TRIAGE_TIER = {
	name: "triage",
	matches: (issue$2) => issue$2.stateType === "triage" || nameMatches(issue$2.typeName, ["Proposal", "Plan"]) && nameMatches(issue$2.stateName, PM_REVIEW_STATE_NAMES),
	reason: (issue$2) => {
		if (nameMatches(issue$2.typeName, ["Proposal"])) return "proposal awaiting review";
		if (nameMatches(issue$2.typeName, ["Plan"])) return "plan in review";
		if (nameMatches(issue$2.typeName, ["Decision"])) return "decision awaiting an answer";
		return "waiting in triage";
	}
};
const JOB_PROFILES = {
	dev: DEV_PROFILE,
	qa: {
		...DEV_PROFILE,
		job: "qa",
		typeTiers: promoteTypes(DEV_PROFILE.typeTiers, [
			"Bug",
			"Incident",
			"Test",
			"Finding"
		]),
		leadTier: QA_VERIFICATION_TIER
	},
	pm: {
		...DEV_PROFILE,
		job: "pm",
		leadTier: PM_TRIAGE_TIER,
		admittedContainerTypes: [
			"Proposal",
			"Plan",
			"Decision"
		]
	}
};

//#endregion
//#region ../shared/dist/issues/next-issue/rank-next-issues.js
const DUE_SOON_WINDOW_MS = 10080 * 60 * 1e3;

//#endregion
//#region ../shared/dist/issues/next-issue/conformance-fixture.js
/**
* The conformance fixture for the next-issue ranker (Plan ENG-7779, D1 sub-req 7).
*
* Raw `SnapshotRows` plus the EXPECTED full order for each job. The same
* fixture is asserted by the shared unit tests (D1), by the backend adapter's
* conformance spec once the rows are round-tripped through Postgres (D2) and by
* the client mapper (D4): if the two sides ever disagree on the order, this is
* what they disagree against.
*
* The ranker reads what blocks what from the shared dependency model (Plan
* ENG-12527 D9). The expected orders are for the model of these rows taken
* as the whole workspace (`snapshotRowsDependencyInput(rows)`): every issue
* here and nothing else.
*
* The actor is `user-me`, on team `team-1`. The completed issue is ENG-100,
* a child of plan ENG-90; it was blocking ENG-101 (now free) and ENG-102 (still
* blocked by ENG-300). `now` is 2026-10-23T12:00:00Z.
*
* Coverage checklist (one row per bullet, at least):
*  - every dev tier: parked, ownership, momentum (unblocked AND sibling), each
*    state type, each priority value including 0, each deadline bucket, each
*    type tier, recency and identifier tiebreaks
*  - a mirrored relation pair (ENG-129 ⇄ ENG-300) counted once
*  - a blocker with no row (ENG-116 → x-999, absent everywhere: a private
*    issue the caller cannot see): it releases (q-U10, A10, Plan ENG-12527 D9)
*  - a blocker outside the pool (ENG-117 → out-1, an open issue on another
*    team): the fixture's rows hold no row for it, so it releases here too;
*    a device or server that holds out-1 parks ENG-117 behind it, unnamed
*    (the client's `conformance-local-rows.ts` adds out-1 open and out-2
*    closed for that case)
*  - a closed blocker in the pool (ENG-118 → ENG-119, done) and a closed
*    `depends_on` (ENG-130 → ENG-119)
*  - a past snooze (ENG-114) and a future snooze (ENG-113)
*  - an unassigned in_progress issue (ENG-107) treated as to_do
*  - the blocking tier (Plan ENG-9686 D1), on five unassigned backlog Tasks
*    that are otherwise equal (ENG-133..137, so no other pick moves): ENG-134
*    blocks two open pool issues (ENG-127, ENG-300, one of them through a
*    mirrored pair) and ranks first; ENG-135 blocks only out-1, an end
*    outside the pool with no row in the fixture (it counts 1 where out-1 is
*    on the device); ENG-136 blocks only x-999 (no row: a private-team issue
*    the caller cannot see) and ENG-137 only a done issue (ENG-119), all
*    three counting 0 here like ENG-133, which blocks nothing
*  - excluded rows present for every exclusion: finished (ENG-100, ENG-119,
*    ENG-128), containers (ENG-90, ENG-123, ENG-124, ENG-126), someone else's
*    (ENG-120, ENG-121, ENG-127, ENG-300) — the job tests slice the pool down
*    to fewer survivors than `limit` and assert none of these fill the gap
*/
const ME = "user-me";
const OTHER = "user-other";
const TEAM = "team-1";
const S = {
	triage: "st-triage",
	backlog: "st-backlog",
	todo: "st-todo",
	inProgress: "st-in-progress",
	inReview: "st-in-review",
	gatesPending: "st-gates-pending",
	blocked: "st-blocked",
	planReview: "st-plan-review",
	done: "st-done",
	canceled: "st-canceled"
};
const T = {
	incident: "tl-incident",
	bug: "tl-bug",
	security: "tl-security",
	deliverable: "tl-deliverable",
	finding: "tl-finding",
	task: "tl-task",
	feature: "tl-feature",
	doc: "tl-doc",
	test: "tl-test",
	epic: "tl-epic",
	plan: "tl-plan",
	proposal: "tl-proposal",
	decision: "tl-decision"
};
const CYCLE_ACTIVE = "cycle-active";
const CYCLE_UPCOMING = "cycle-upcoming";
const day = (d) => `2026-10-${d}T00:00:00.000Z`;
const issue$1 = (s) => ({
	id: `i-${s.n}`,
	identifier: `ENG-${s.n}`,
	title: s.title ?? `Issue ${s.n}`,
	team_id: TEAM,
	project_id: "project-1",
	parent_id: s.parent ?? null,
	assignee_id: s.assignee,
	priority: s.priority,
	workflow_state_id: s.state,
	type_label_id: s.type,
	due_date: s.due ?? null,
	snoozed_until: s.snoozed ?? null,
	sla_status: s.sla ?? null,
	cycle_id: s.cycle ?? null,
	updated_at: day(s.updated)
});
const rel = (issueN, relation_type, relatedN) => ({
	issue_id: typeof issueN === "number" ? `i-${issueN}` : issueN,
	related_issue_id: typeof relatedN === "number" ? `i-${relatedN}` : relatedN,
	relation_type
});
/** The blocking-tier rows (Plan ENG-9686 D1), by issue number. */
const BLOCKING_TIER_TITLES = {
	133: "Blocks nothing",
	134: "Blocks two open issues",
	135: "Blocks an outside-pool issue",
	136: "Blocks only a hidden issue",
	137: "Blocks only a done issue"
};
const NEXT_ISSUE_CONFORMANCE_FIXTURE = {
	actorId: ME,
	teamIds: [TEAM],
	completedIssueId: "i-100",
	now: "2026-10-23T12:00:00.000Z",
	rows: {
		workflowStates: [
			{
				id: S.triage,
				name: "Triage",
				type: "triage"
			},
			{
				id: S.backlog,
				name: "Backlog",
				type: "backlog"
			},
			{
				id: S.todo,
				name: "To Do",
				type: "to_do"
			},
			{
				id: S.inProgress,
				name: "In Progress",
				type: "in_progress"
			},
			{
				id: S.inReview,
				name: "In Review",
				type: "in_progress"
			},
			{
				id: S.gatesPending,
				name: "Gates Pending",
				type: "in_progress"
			},
			{
				id: S.blocked,
				name: "Blocked",
				type: "in_progress"
			},
			{
				id: S.planReview,
				name: "Review",
				type: "in_progress"
			},
			{
				id: S.done,
				name: "Done",
				type: "done"
			},
			{
				id: S.canceled,
				name: "Canceled",
				type: "canceled"
			}
		],
		typeLabels: [
			{
				id: T.incident,
				name: "Incident"
			},
			{
				id: T.bug,
				name: "Bug"
			},
			{
				id: T.security,
				name: "Security"
			},
			{
				id: T.deliverable,
				name: "Deliverable"
			},
			{
				id: T.finding,
				name: "Finding"
			},
			{
				id: T.task,
				name: "Task"
			},
			{
				id: T.feature,
				name: "Feature"
			},
			{
				id: T.doc,
				name: "Doc"
			},
			{
				id: T.test,
				name: "Test"
			},
			{
				id: T.epic,
				name: "Epic"
			},
			{
				id: T.plan,
				name: "Plan"
			},
			{
				id: T.proposal,
				name: "Proposal"
			},
			{
				id: T.decision,
				name: "Decision"
			}
		],
		cycles: [{
			id: CYCLE_ACTIVE,
			status: "active",
			starts_at: day("20"),
			ends_at: day("26")
		}, {
			id: CYCLE_UPCOMING,
			status: "upcoming",
			starts_at: day("27"),
			ends_at: "2026-11-02T00:00:00.000Z"
		}],
		issues: [
			issue$1({
				n: 90,
				state: S.inProgress,
				priority: 2,
				type: T.plan,
				assignee: ME,
				updated: "23",
				title: "Plan ENG-90"
			}),
			issue$1({
				n: 100,
				state: S.done,
				priority: 3,
				type: T.task,
				assignee: ME,
				updated: "23",
				parent: "i-90",
				title: "Completed"
			}),
			issue$1({
				n: 101,
				state: S.todo,
				priority: 3,
				type: T.task,
				assignee: null,
				updated: "20",
				title: "Unblocked by 100"
			}),
			issue$1({
				n: 102,
				state: S.todo,
				priority: 1,
				type: T.bug,
				assignee: ME,
				updated: "14",
				title: "Still blocked"
			}),
			issue$1({
				n: 103,
				state: S.todo,
				priority: 2,
				type: T.feature,
				assignee: null,
				updated: "20",
				parent: "i-90",
				title: "Sibling"
			}),
			issue$1({
				n: 104,
				state: S.inProgress,
				priority: 3,
				type: T.task,
				assignee: ME,
				updated: "22",
				title: "Mine in progress"
			}),
			issue$1({
				n: 105,
				state: S.todo,
				priority: 1,
				type: T.bug,
				assignee: ME,
				updated: "22",
				title: "Mine urgent"
			}),
			issue$1({
				n: 106,
				state: S.backlog,
				priority: 2,
				type: T.task,
				assignee: ME,
				updated: "12",
				due: day("20"),
				title: "Mine backlog overdue"
			}),
			issue$1({
				n: 107,
				state: S.inProgress,
				priority: 1,
				type: T.task,
				assignee: null,
				updated: "21",
				title: "Unowned in progress"
			}),
			issue$1({
				n: 108,
				state: S.todo,
				priority: 0,
				type: T.task,
				assignee: null,
				updated: "22",
				title: "No priority"
			}),
			issue$1({
				n: 109,
				state: S.todo,
				priority: 4,
				type: T.incident,
				assignee: null,
				updated: "21",
				title: "Low incident"
			}),
			issue$1({
				n: 110,
				state: S.todo,
				priority: 3,
				type: T.bug,
				assignee: null,
				updated: "20",
				cycle: CYCLE_ACTIVE,
				title: "In active cycle"
			}),
			issue$1({
				n: 111,
				state: S.todo,
				priority: 3,
				type: T.doc,
				assignee: null,
				updated: "10",
				title: "Doc"
			}),
			issue$1({
				n: 112,
				state: S.todo,
				priority: 3,
				type: null,
				assignee: null,
				updated: "21",
				title: "Untyped"
			}),
			issue$1({
				n: 113,
				state: S.todo,
				priority: 1,
				type: T.bug,
				assignee: ME,
				updated: "14",
				snoozed: "2026-11-01T00:00:00.000Z",
				title: "Snoozed"
			}),
			issue$1({
				n: 114,
				state: S.todo,
				priority: 3,
				type: T.task,
				assignee: ME,
				updated: "16",
				snoozed: day("01"),
				title: "Snooze expired"
			}),
			issue$1({
				n: 115,
				state: S.blocked,
				priority: 1,
				type: T.bug,
				assignee: ME,
				updated: "19",
				title: "Blocked state"
			}),
			issue$1({
				n: 116,
				state: S.todo,
				priority: 1,
				type: T.bug,
				assignee: ME,
				updated: "14",
				title: "Hidden blocker"
			}),
			issue$1({
				n: 117,
				state: S.todo,
				priority: 1,
				type: T.bug,
				assignee: ME,
				updated: "14",
				title: "Outside-pool blocker"
			}),
			issue$1({
				n: 118,
				state: S.todo,
				priority: 3,
				type: T.task,
				assignee: ME,
				updated: "18",
				title: "Closed blocker"
			}),
			issue$1({
				n: 119,
				state: S.done,
				priority: 3,
				type: T.task,
				assignee: ME,
				updated: "01",
				title: "Done blocker"
			}),
			issue$1({
				n: 120,
				state: S.inReview,
				priority: 2,
				type: T.deliverable,
				assignee: OTHER,
				updated: "21",
				title: "Other in review"
			}),
			issue$1({
				n: 121,
				state: S.gatesPending,
				priority: 3,
				type: T.deliverable,
				assignee: OTHER,
				updated: "21",
				title: "Other gates pending"
			}),
			issue$1({
				n: 122,
				state: S.triage,
				priority: 2,
				type: T.bug,
				assignee: null,
				updated: "21",
				title: "Triage bug"
			}),
			issue$1({
				n: 123,
				state: S.triage,
				priority: 3,
				type: T.proposal,
				assignee: null,
				updated: "20",
				title: "Proposal"
			}),
			issue$1({
				n: 124,
				state: S.planReview,
				priority: 2,
				type: T.plan,
				assignee: OTHER,
				updated: "20",
				title: "Plan in review"
			}),
			issue$1({
				n: 125,
				state: S.triage,
				priority: 0,
				type: T.decision,
				assignee: null,
				updated: "20",
				title: "Decision"
			}),
			issue$1({
				n: 126,
				state: S.todo,
				priority: 1,
				type: T.epic,
				assignee: ME,
				updated: "20",
				title: "Epic"
			}),
			issue$1({
				n: 127,
				state: S.todo,
				priority: 1,
				type: T.task,
				assignee: OTHER,
				updated: "20",
				title: "Other task"
			}),
			issue$1({
				n: 128,
				state: S.canceled,
				priority: 1,
				type: T.bug,
				assignee: ME,
				updated: "01",
				title: "Canceled"
			}),
			issue$1({
				n: 129,
				state: S.todo,
				priority: 3,
				type: T.task,
				assignee: ME,
				updated: "13",
				title: "Mirrored pair"
			}),
			issue$1({
				n: 130,
				state: S.todo,
				priority: 3,
				type: T.test,
				assignee: ME,
				updated: "17",
				title: "Depends on done"
			}),
			issue$1({
				n: 131,
				state: S.todo,
				priority: 2,
				type: T.task,
				assignee: ME,
				updated: "21",
				due: day("27"),
				title: "Due soon"
			}),
			issue$1({
				n: 132,
				state: S.todo,
				priority: 2,
				type: T.task,
				assignee: ME,
				updated: "19",
				sla: "at_risk",
				title: "SLA at risk"
			}),
			...Object.entries(BLOCKING_TIER_TITLES).map(([n, title]) => issue$1({
				n: Number(n),
				state: S.backlog,
				priority: 3,
				type: T.task,
				assignee: null,
				updated: "09",
				title
			})),
			issue$1({
				n: 300,
				state: S.todo,
				priority: 2,
				type: T.task,
				assignee: OTHER,
				updated: "20",
				title: "Open blocker"
			})
		],
		relations: [
			rel(100, "blocks", 101),
			rel(101, "blocked_by", 100),
			rel(100, "blocks", 102),
			rel(102, "blocked_by", 300),
			rel(116, "blocked_by", "x-999"),
			rel(117, "blocked_by", "out-1"),
			rel(118, "blocked_by", 119),
			rel(129, "blocked_by", 300),
			rel(300, "blocks", 129),
			rel(130, "depends_on", 119),
			rel(119, "is_dependency_of", 130),
			rel(104, "relates_to", 105),
			rel(134, "blocks", 127),
			rel(127, "blocked_by", 134),
			rel(300, "blocked_by", 134),
			rel(135, "blocks", "out-1"),
			rel(136, "blocks", "x-999"),
			rel(137, "is_dependency_of", 119)
		]
	},
	expected: {
		dev: [
			"ENG-104",
			"ENG-105",
			"ENG-116",
			"ENG-117",
			"ENG-131",
			"ENG-132",
			"ENG-118",
			"ENG-114",
			"ENG-130",
			"ENG-106",
			"ENG-101",
			"ENG-103",
			"ENG-107",
			"ENG-110",
			"ENG-111",
			"ENG-112",
			"ENG-108",
			"ENG-109",
			"ENG-122",
			"ENG-134",
			"ENG-133",
			"ENG-135",
			"ENG-136",
			"ENG-137",
			"ENG-115",
			"ENG-102",
			"ENG-113",
			"ENG-129"
		],
		qa: [
			"ENG-120",
			"ENG-121",
			"ENG-104",
			"ENG-105",
			"ENG-116",
			"ENG-117",
			"ENG-131",
			"ENG-132",
			"ENG-130",
			"ENG-118",
			"ENG-114",
			"ENG-106",
			"ENG-101",
			"ENG-103",
			"ENG-107",
			"ENG-110",
			"ENG-111",
			"ENG-112",
			"ENG-108",
			"ENG-109",
			"ENG-122",
			"ENG-134",
			"ENG-133",
			"ENG-135",
			"ENG-136",
			"ENG-137",
			"ENG-115",
			"ENG-102",
			"ENG-113",
			"ENG-129"
		],
		pm: [
			"ENG-122",
			"ENG-123",
			"ENG-125",
			"ENG-124",
			"ENG-104",
			"ENG-105",
			"ENG-116",
			"ENG-117",
			"ENG-131",
			"ENG-132",
			"ENG-118",
			"ENG-114",
			"ENG-130",
			"ENG-106",
			"ENG-101",
			"ENG-103",
			"ENG-107",
			"ENG-110",
			"ENG-111",
			"ENG-112",
			"ENG-108",
			"ENG-109",
			"ENG-134",
			"ENG-133",
			"ENG-135",
			"ENG-136",
			"ENG-137",
			"ENG-115",
			"ENG-102",
			"ENG-113",
			"ENG-129"
		]
	},
	expectedWithOutsideBlocker: {
		dev: [
			"ENG-104",
			"ENG-105",
			"ENG-116",
			"ENG-131",
			"ENG-132",
			"ENG-118",
			"ENG-114",
			"ENG-130",
			"ENG-106",
			"ENG-101",
			"ENG-103",
			"ENG-107",
			"ENG-110",
			"ENG-111",
			"ENG-112",
			"ENG-108",
			"ENG-109",
			"ENG-122",
			"ENG-134",
			"ENG-135",
			"ENG-133",
			"ENG-136",
			"ENG-137",
			"ENG-115",
			"ENG-102",
			"ENG-113",
			"ENG-117",
			"ENG-129"
		],
		qa: [
			"ENG-120",
			"ENG-121",
			"ENG-104",
			"ENG-105",
			"ENG-116",
			"ENG-131",
			"ENG-132",
			"ENG-130",
			"ENG-118",
			"ENG-114",
			"ENG-106",
			"ENG-101",
			"ENG-103",
			"ENG-107",
			"ENG-110",
			"ENG-111",
			"ENG-112",
			"ENG-108",
			"ENG-109",
			"ENG-122",
			"ENG-134",
			"ENG-135",
			"ENG-133",
			"ENG-136",
			"ENG-137",
			"ENG-115",
			"ENG-102",
			"ENG-113",
			"ENG-117",
			"ENG-129"
		],
		pm: [
			"ENG-122",
			"ENG-123",
			"ENG-125",
			"ENG-124",
			"ENG-104",
			"ENG-105",
			"ENG-116",
			"ENG-131",
			"ENG-132",
			"ENG-118",
			"ENG-114",
			"ENG-130",
			"ENG-106",
			"ENG-101",
			"ENG-103",
			"ENG-107",
			"ENG-110",
			"ENG-111",
			"ENG-112",
			"ENG-108",
			"ENG-109",
			"ENG-134",
			"ENG-135",
			"ENG-133",
			"ENG-136",
			"ENG-137",
			"ENG-115",
			"ENG-102",
			"ENG-113",
			"ENG-117",
			"ENG-129"
		]
	}
};

//#endregion
//#region ../shared/dist/issues/dependencies/build-dependency-model.js
const NO_WAITS = Object.freeze([]);
const NO_LINKS = Object.freeze([]);
const NO_IDS = Object.freeze([]);
/** An `IssueIdSet` over the model's index table; `has` builds its lookup on first use. */
var IndexedIdSet = class {
	ids;
	indexOf;
	members;
	lookup = null;
	constructor(ids, indexOf, members) {
		this.ids = ids;
		this.indexOf = indexOf;
		this.members = members;
	}
	get size() {
		return this.members.length;
	}
	has(id) {
		const index = this.indexOf.get(id);
		if (index === void 0) return false;
		this.lookup ??= new Set(this.members);
		return this.lookup.has(index);
	}
	*[Symbol.iterator]() {
		for (const index of this.members) yield this.ids[index];
	}
};
const EMPTY_ID_SET = new IndexedIdSet(NO_IDS, /* @__PURE__ */ new Map(), new Int32Array(0));

//#endregion
//#region ../shared/dist/issues/dependencies/dependency-example-fixtures.js
/**
* Made-up rows for the dependency model, with the answers each one must give
* (Plan ENG-12527, D1.6, ENG-13042).
*
* James's three Miro examples and one small case per agreed rule (N1, N2, U3,
* U5, U6, U10, answer 5, the parent loop of audit E2). Exported from the
* package barrel, like `NEXT_ISSUE_CONFORMANCE_FIXTURE`, so the client's hook
* (D2) and layout (D4) tests build on the same rows.
*
* Every id, row and link here is invented. Nothing is copied or derived from a
* real workspace. Ids are short labels (`A`, `B2`); there are no titles.
* Each link is stored the way the device stores it: the row and its mirror
* (ENG-5103).
*
* Pure and browser-safe: types only, no runtime imports.
*/
const PROJECT = "project-examples";
function issue(id, parentId = null, stateType = "to_do", archived = false) {
	return {
		id,
		parentId,
		projectId: PROJECT,
		stateType,
		archived
	};
}
/** `blocker` blocks `blocked`: the `blocks` row and its `blocked_by` mirror. */
function blocks(blocker, blocked) {
	return [{
		issueId: blocker,
		relatedIssueId: blocked,
		relationType: "blocks"
	}, {
		issueId: blocked,
		relatedIssueId: blocker,
		relationType: "blocked_by"
	}];
}
/** `dependant` depends on `dependency` (soft, U6): `depends_on` and its mirror. */
function dependsOn(dependant, dependency) {
	return [{
		issueId: dependant,
		relatedIssueId: dependency,
		relationType: "depends_on"
	}, {
		issueId: dependency,
		relatedIssueId: dependant,
		relationType: "is_dependency_of"
	}];
}
/**
* The issues of james's examples: parents A, B, C and D with their
* sub-issues. Parent A has a second open sub-issue, A2, so finishing A1 alone
* does not finish A (B3 also waits on A).
*/
function jamesIssues() {
	return [
		issue("A"),
		issue("A1", "A"),
		issue("A2", "A"),
		issue("B"),
		issue("B1", "B"),
		issue("B2", "B"),
		issue("B3", "B"),
		issue("B4", "B"),
		issue("B5", "B"),
		issue("C"),
		issue("C1", "C"),
		issue("C2", "C"),
		issue("C3", "C"),
		issue("D"),
		issue("D1", "D"),
		issue("D2", "D")
	];
}
const B_ALL = [
	"B1",
	"B2",
	"B3",
	"B4",
	"B5"
];
const jamesExample1 = {
	title: "james example 1: A1 blocks B1 and Parent B, A blocks B3, B2 blocks C2 and B4, C1 blocks C3, D1 blocks D2",
	input: {
		issues: jamesIssues(),
		links: [
			...blocks("A1", "B1"),
			...blocks("A1", "B"),
			...blocks("A", "B3"),
			...blocks("B2", "C2"),
			...blocks("B2", "B4"),
			...blocks("C1", "C3"),
			...blocks("D1", "D2")
		]
	},
	expected: {
		A: {
			status: "free",
			isUnit: false,
			blockingDirect: B_ALL,
			blockingIndirect: ["C2"],
			unblocks: [
				"B1",
				"B2",
				"B3",
				"B5"
			]
		},
		A1: {
			status: "free",
			isUnit: true,
			blockingDirect: B_ALL,
			blockingIndirect: ["C2"],
			unblocks: [
				"B1",
				"B2",
				"B5"
			]
		},
		A2: {
			blockingDirect: [],
			blockingIndirect: [],
			unblocks: []
		},
		B: {
			status: "waiting",
			isUnit: false,
			blockingDirect: ["C2"],
			blockingIndirect: [],
			unblocks: ["C2"]
		},
		B2: {
			status: "waiting",
			blockingDirect: ["B4", "C2"],
			unblocks: ["C2"]
		},
		B4: {
			status: "waiting",
			unblocks: []
		},
		C: {
			blockingDirect: [],
			blockingIndirect: []
		},
		C2: { status: "waiting" },
		D: {
			blockingDirect: [],
			blockingIndirect: []
		},
		D2: { status: "waiting" }
	}
};
const jamesExample2 = {
	title: "james example 2: as example 1, but A1 blocks B2 instead of Parent B",
	input: {
		issues: jamesIssues(),
		links: [
			...blocks("A1", "B1"),
			...blocks("A1", "B2"),
			...blocks("A", "B3"),
			...blocks("B2", "C2"),
			...blocks("B2", "B4"),
			...blocks("C1", "C3"),
			...blocks("D1", "D2")
		]
	},
	expected: {
		A: {
			blockingDirect: [
				"B1",
				"B2",
				"B3"
			],
			blockingIndirect: ["B4", "C2"]
		},
		A1: {
			blockingDirect: ["B1", "B2"],
			blockingIndirect: ["B4", "C2"],
			unblocks: ["B1", "B2"]
		},
		B: {
			status: "free",
			blockingDirect: ["C2"],
			blockingIndirect: []
		}
	}
};
const jamesExample3 = {
	title: "james example 3: as example 2, but B2 blocks C1 instead of C2 (and C1 blocks C3)",
	input: {
		issues: jamesIssues(),
		links: [
			...blocks("A1", "B1"),
			...blocks("A1", "B2"),
			...blocks("A", "B3"),
			...blocks("B2", "C1"),
			...blocks("B2", "B4"),
			...blocks("C1", "C3"),
			...blocks("D1", "D2")
		]
	},
	expected: {
		A: {
			blockingDirect: [
				"B1",
				"B2",
				"B3"
			],
			blockingIndirect: [
				"B4",
				"C1",
				"C3"
			]
		},
		B: {
			blockingDirect: ["C1"],
			blockingIndirect: ["C3"]
		},
		C: {
			blockingDirect: [],
			blockingIndirect: []
		}
	}
};
const unitWithDoneSubIssues = {
	title: "N1: X blocks P, whose three sub-issues are done, so P is one unit; Y blocks Q, which still has an open sub-issue",
	input: {
		issues: [
			issue("X"),
			issue("P"),
			issue("P1", "P", "done"),
			issue("P2", "P", "done"),
			issue("P3", "P", "canceled"),
			issue("Y"),
			issue("Q"),
			issue("Q1", "Q"),
			issue("Q2", "Q", "done")
		],
		links: [...blocks("X", "P"), ...blocks("Y", "Q")]
	},
	expected: {
		X: {
			blockingDirect: ["P"],
			unblocks: ["P"]
		},
		P: {
			status: "waiting",
			isUnit: true
		},
		Y: {
			blockingDirect: ["Q1"],
			unblocks: ["Q1"]
		},
		Q: {
			status: "waiting",
			isUnit: false
		},
		Q1: {
			status: "waiting",
			isUnit: true
		}
	}
};
const ring = {
	title: "N2: R1 blocks R2 and R2 blocks R1, so they wait on each other",
	input: {
		issues: [issue("R1"), issue("R2")],
		links: [...blocks("R1", "R2"), ...blocks("R2", "R1")]
	},
	expected: {
		R1: {
			status: "waiting",
			blockingDirect: ["R2"],
			blockingIndirect: [],
			unblocks: ["R2"],
			loop: ["R1", "R2"]
		},
		R2: {
			status: "waiting",
			blockingDirect: ["R1"],
			blockingIndirect: [],
			unblocks: ["R1"],
			loop: ["R1", "R2"]
		}
	}
};
const hardAndSoftOnOnePair = {
	title: "U6: H1 blocks H2 and H2 also depends on H1 (one hard link); S2 only depends on S1 (soft)",
	input: {
		issues: [
			issue("H1"),
			issue("H2"),
			issue("S1"),
			issue("S2")
		],
		links: [
			...blocks("H1", "H2"),
			...dependsOn("H2", "H1"),
			...dependsOn("S2", "S1")
		]
	},
	expected: {
		H1: { blockingDirect: ["H2"] },
		H2: { status: "waiting" },
		S1: {
			blockingDirect: ["S2"],
			unblocks: ["S2"]
		},
		S2: { status: "waiting" }
	}
};
const blockerNotAvailable = {
	title: "U3 and q-U10: N1 is blocked only by an issue that is not on the device; N2 also by an open N3",
	input: {
		issues: [
			issue("N1"),
			issue("N2"),
			issue("N3")
		],
		links: [
			...blocks("not-on-device", "N1"),
			...blocks("not-on-device", "N2"),
			...blocks("N3", "N2")
		]
	},
	expected: {
		N1: {
			status: "free",
			waitsOn: []
		},
		N2: {
			status: "waiting",
			waitsOn: ["N3"]
		},
		N3: {
			blockingDirect: ["N2"],
			unblocks: ["N2"]
		}
	}
};
const archivedRows = {
	title: "U10: rows marked archived (one open, one done) block Q1 and Q2, and an archived sub-issue sits under P",
	input: {
		issues: [
			issue("AR1", null, "to_do", true),
			issue("AR2", null, "done", true),
			issue("Q1"),
			issue("Q2"),
			issue("P"),
			issue("AC", "P", "to_do", true)
		],
		links: [...blocks("AR1", "Q1"), ...blocks("AR2", "Q2")]
	},
	expected: {
		Q1: {
			status: "free",
			waitsOn: []
		},
		Q2: {
			status: "free",
			waitsOn: []
		},
		P: { isUnit: true }
	}
};
const ownAncestorLinks = {
	title: "U5: A1 blocks its own parent A, and G blocks its grandchild L: both links are ignored",
	input: {
		issues: [
			issue("A"),
			issue("A1", "A"),
			issue("G"),
			issue("M", "G"),
			issue("L", "M")
		],
		links: [...blocks("A1", "A"), ...blocks("G", "L")]
	},
	expected: {
		A: {
			status: "free",
			blockingDirect: []
		},
		A1: {
			status: "free",
			blockingDirect: [],
			unblocks: []
		},
		G: {
			blockingDirect: [],
			unblocks: []
		},
		L: {
			status: "free",
			ancestorIds: ["M", "G"]
		}
	}
};
const inProgressWaiting = {
	title: "answer 5: W is in progress and blocked by O, so it waits; S and NB (a \"Blocked\" state of type in_progress) are started",
	input: {
		issues: [
			issue("O"),
			issue("W", null, "in_progress"),
			issue("S", null, "in_progress"),
			issue("NB", null, "in_progress"),
			issue("F", null, "backlog")
		],
		links: [...blocks("O", "W")]
	},
	expected: {
		O: {
			status: "free",
			unblocks: ["W"]
		},
		W: {
			status: "waiting",
			inProgress: true
		},
		S: {
			status: "started",
			inProgress: true
		},
		NB: { status: "started" },
		F: {
			status: "free",
			inProgress: false
		}
	}
};
const parentLoop = {
	title: "audit E2: L1 and L2 are each the parent of the other, S is its own parent, C sits under L1, and K blocks L1",
	input: {
		issues: [
			issue("L1", "L2"),
			issue("L2", "L1"),
			issue("S", "S"),
			issue("C", "L1"),
			issue("K")
		],
		links: [...blocks("K", "L1")]
	},
	expected: {
		L1: {
			ancestorIds: [],
			status: "waiting",
			isUnit: false
		},
		L2: {
			ancestorIds: [],
			isUnit: true
		},
		S: {
			ancestorIds: [],
			isUnit: true
		},
		C: {
			ancestorIds: ["L1"],
			status: "waiting"
		},
		K: {
			blockingDirect: ["C"],
			unblocks: ["C"]
		}
	}
};

//#endregion
//#region ../shared/dist/issues/comment-vendor-delete.js
/** Why a copy stays on the vendor: codes only, never vendor text. */
const COMMENT_DELETE_LEFT_REASONS = [
	"not_levr_copy",
	"access_refused",
	"read_not_found",
	"maybe_deleted",
	"redirect",
	"other_issue",
	"proof_failed",
	"restricted",
	"vendor_refused",
	"connection_missing",
	"sync_off",
	"app_account_unresolved",
	"unknown_outcome"
];

//#endregion
//#region ../shared/dist/issues/levr-comment-marker.js
/**
* [issue:ENG-25529] Plan ENG-3433 DD-13 — the hidden note at the end of a Levr
* comment's copy on GitHub: `<!-- levr-comment::<commentId> -->`. GitHub does
* not render it, but shows it in the raw text and the edit box. It names the
* Levr comment the copy belongs to. Pure and browser-safe.
*/
const MARKER = "<!-- levr-comment::([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}) -->";
/** The marker that ends the text; the caller trims trailing whitespace. */
const FINAL_MARKER = new RegExp(`${MARKER}$`, "i");
/** A line that holds only a marker, with text after it. */
const MARKER_LINE = new RegExp(`^${MARKER}[ \\t]*\\r?\\n`, "gim");

//#endregion
//#region ../shared/dist/issues/comment-backlog.js
/**
* Why the scan leaves a copy: the reasons the delete worker leaves one for,
* and those only the backlog has.
*/
const BACKLOG_LEAVE_REASONS = [
	...COMMENT_DELETE_LEFT_REASONS,
	"levr_comment_purged",
	"comment_live",
	"already_recorded",
	"paused",
	"changed",
	"rate_limited",
	"no_answer"
];

//#endregion
//#region ../shared/dist/first-task/first-task-prompt.js
/**
* The framing of a first-task prompt — plan ENG-6341 D4 rev 3.1 (ENG-6763).
*
* The client builds the prompts the user pastes into their coding agent from
* these constants (the first-task card, the own-feature dialog), and the
* backender strips the same framing from the request before choosing a recipe
* and titling the Plan and the task (`extractFirstTaskRequest`). One source,
* so client and server cannot drift.
*
* Pure and browser-safe: no imports.
*/
/** The product name the app's prompts carry (the email words its own brand). */
const FIRST_TASK_PROMPT_BRAND = "Levr";
/**
* The opening of a first-task prompt for a brand: `Use <brand> to hold you to
* this task: `. Review F-061: the nudge email builds its prompt with the
* brand it is sent under, so the backender strips this framing for ANY
* single-word brand, not only the literal "Levr".
*/
function firstTaskPromptPrefix(brandName) {
	return `Use ${brandName} to hold you to this task: `;
}
/** Opens every first-task prompt; an instruction to the agent, never the task. */
const FIRST_TASK_PROMPT_PREFIX = firstTaskPromptPrefix(FIRST_TASK_PROMPT_BRAND);
/**
* The fixed todo-starter task, in the first-task card's words (plan ENG-6341
* D4, the `todo-starter` recipe). Code review F-007 (ENG-7148): ONE source for
* the card the user copies from and the `get_context` example the agent reads.
*/
const FIRST_TASK_TODO_TASK = "build a tiny TypeScript todo app with tests: add, complete, delete; reject empty or whitespace-only titles; completing a todo twice is a no-op.";
/**
* The todo-starter prompt: what the first-task card copies and what
* `get_context` offers an owner's agent as `first_task.example_prompt`.
*/
const FIRST_TASK_TODO_PROMPT = `${FIRST_TASK_PROMPT_PREFIX}in this empty folder, ${FIRST_TASK_TODO_TASK}`;

//#endregion
//#region ../shared/dist/ai-pricing/rate-card.js
const PER_TOKEN = 1 / 1e6;

//#endregion
//#region ../shared/dist/schemas/ai-usage-batch.zod.js
const AI_USAGE_BATCH_VERSION = 1;
const AiUsageBatchEntrySchema = z.object({
	workspace_id: z.string().uuid().nullable(),
	provider: z.string().min(1).max(64),
	model: z.string().min(1).max(128),
	calls: z.number().int().positive().max(1e7),
	input_tokens: z.number().int().nonnegative().max(0xe8d4a51000).nullable(),
	latency_ms: z.number().int().nonnegative().max(0xe8d4a51000)
});
const AiUsageBatchSchema = z.object({
	v: z.literal(AI_USAGE_BATCH_VERSION),
	batch_id: z.string().min(1).max(64),
	flushed_at: z.string().datetime(),
	entries: z.array(AiUsageBatchEntrySchema).min(1).max(5e3)
});

//#endregion
//#region ../shared/dist/transfer/mapping-file.js
/** The longest header or target name a mapping file may name. */
const MAPPING_FILE_MAX_NAME = 255;
/** The most columns / value-map fields / values per field a file may hold. */
const MAPPING_FILE_MAX_ENTRIES = 1e3;
/**
* The longest encoding label (`@levr/tabular/read`
* MAX_ENCODING_LABEL_LENGTH; this package does not depend on it).
*/
const MAPPING_FILE_MAX_ENCODING_LABEL = 64;
/** The units a duration cell may be written in (`options.units`). */
const DURATION_UNITS = [
	"ms",
	"s",
	"min",
	"h"
];
/**
* What an import does with a row whose key already belongs to another
* team's test or issue: `skip` (the default), `share` (tests) or `move`
* (issues). Never a duplicate.
*/
const OTHER_TEAM_ACTIONS = [
	"skip",
	"share",
	"move"
];
/** The target prefix that imports each value of a column as a prefixed label. */
const MAPPING_FILE_LABEL_PREFIX = "labels:";
/** A header or target, kept verbatim (a header may begin with a space). */
const nameSchema = z.string().min(1).max(MAPPING_FILE_MAX_NAME).refine((s) => s.trim().length > 0, { message: "Cannot be blank." });
const columnsSchema = z.record(nameSchema, nameSchema.nullable()).refine((r) => Object.keys(r).length <= MAPPING_FILE_MAX_ENTRIES, { message: `At most ${MAPPING_FILE_MAX_ENTRIES} columns.` }).refine((r) => Object.values(r).every((t) => t === null || !t.startsWith(MAPPING_FILE_LABEL_PREFIX) || t.slice(7).trim().length > 0), { message: "\"labels:\" needs a prefix (e.g. \"labels:component\"), or use \"labels\"." }).describe("");
const valueMapSchema = z.record(nameSchema, z.record(z.string().max(1e3), z.string().max(1e3))).refine((r) => Object.keys(r).length <= MAPPING_FILE_MAX_ENTRIES, { message: `At most ${MAPPING_FILE_MAX_ENTRIES} fields.` }).refine((r) => Object.values(r).every((m) => Object.keys(m).length <= MAPPING_FILE_MAX_ENTRIES), { message: `At most ${MAPPING_FILE_MAX_ENTRIES} values per field.` }).describe("");
/** A short separator: one to eight characters, never only whitespace but a tab. */
const separatorSchema = z.string().min(1).max(8).refine((s) => s === "	" || s.trim().length > 0, { message: "A separator cannot be only spaces." });
const mappingFileOptionsSchema = z.object({
	encoding: z.string().trim().min(1).max(MAPPING_FILE_MAX_ENCODING_LABEL).optional().describe(""),
	delimiter: z.string().length(1).optional().describe(""),
	key_column: nameSchema.optional().describe(""),
	multi_value_separator: separatorSchema.optional().describe(""),
	folder_delimiter: separatorSchema.optional().describe(""),
	parent_suite_column: nameSchema.optional().describe(""),
	new_run_key: z.union([z.string().max(255), z.number()]).nullable().optional().describe(""),
	units: z.record(nameSchema, z.enum(DURATION_UNITS)).optional().describe(""),
	other_team_action: z.enum(OTHER_TEAM_ACTIONS).optional().describe("")
}).strict();
const mappingFileSchema = z.object({
	columns: columnsSchema.optional(),
	values: valueMapSchema.optional(),
	options: mappingFileOptionsSchema.optional()
}).strict().describe("");
/** The option names a mapping file accepts, in documentation order. */
const MAPPING_FILE_OPTION_KEYS = Object.freeze(Object.keys(mappingFileOptionsSchema.shape));
/** Thrown by `parseMappingFile` with every problem, one per line. */
var MappingFileError = class extends Error {
	issues;
	constructor(issues) {
		super(`Invalid mapping file:\n- ${issues.join("\n- ")}`);
		this.name = "MappingFileError";
		this.issues = issues;
	}
};
/** Human-readable problems of a failed parse, `path: message`. */
function mappingFileIssues(error) {
	return error.issues.map((issue$2) => {
		const path = issue$2.path.join(".");
		if (issue$2.code === "unrecognized_keys") {
			const where = path ? ` in ${path}` : "";
			return `Unknown key${issue$2.keys.length > 1 ? "s" : ""}${where}: ${issue$2.keys.join(", ")}.`;
		}
		return path ? `${path}: ${issue$2.message}` : issue$2.message;
	});
}
/**
* Validate an already-parsed mapping file, returning every problem. `null`
* or `undefined` (an empty YAML document) is an empty file.
*/
function checkMappingFile(value, opts = {}) {
	const result = mappingFileSchema.safeParse(value ?? {});
	if (!result.success) return {
		ok: false,
		issues: mappingFileIssues(result.error)
	};
	const encoding = result.data.options?.encoding;
	if (encoding !== void 0 && opts.resolveEncoding) {
		if (opts.resolveEncoding(encoding) === null) return {
			ok: false,
			issues: [`options.encoding: Unknown or unsupported encoding "${encoding}"; use a label such as utf-8, windows-1252, macintosh or windows-1251.`]
		};
	}
	return {
		ok: true,
		file: result.data
	};
}
/**
* Validate an already-parsed mapping file (YAML or JSON → object). Throws
* `MappingFileError` listing every problem.
*/
function parseMappingFile(value, opts = {}) {
	const result = checkMappingFile(value, opts);
	if (!result.ok) throw new MappingFileError(result.issues);
	return result.file;
}
/** The column overrides a mapping file asks for, `labels:` prefixes split off. */
function mappingFileColumnOverrides(file) {
	return Object.entries(file.columns ?? {}).map(([column, target]) => {
		if (target !== null && target.startsWith(MAPPING_FILE_LABEL_PREFIX)) return {
			column,
			target: "labels",
			labelPrefix: target.slice(7).trim()
		};
		return {
			column,
			target
		};
	});
}
/**
* The file's value maps merged under an explicit one (the explicit value map
* wins per field and value), or null when neither has any.
*/
function mergeMappingFileValues(file, explicit) {
	return mergeValueMaps(file?.values, explicit);
}
/**
* A base value map (`{ <field>: { <file value>: <Levr value> } }`) with an
* explicit one laid over it: the explicit map wins per field and value, a
* field only one side has is kept, and a field whose either side is not an
* object takes the explicit side whole. Null when neither has any field.
* The CLI layers `--value-map` over a `--mapping-file` with it (F-405).
*/
function mergeValueMaps(base, explicit) {
	const isMap = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
	const out = {};
	for (const [field, values] of Object.entries(base ?? {})) out[field] = isMap(values) ? { ...values } : values;
	for (const [field, values] of Object.entries(explicit ?? {})) {
		const prior = out[field];
		out[field] = isMap(prior) && isMap(values) ? {
			...prior,
			...values
		} : values;
	}
	return Object.keys(out).length > 0 ? out : null;
}

//#endregion
//#region ../shared/dist/rules/rule-tag.js
/**
* Rule tags in md files (ENG-10232 D9.1). Pure string code: no node builtin,
* so it is safe in the root `@levr/shared` barrel the browser client loads.
*
* A rule block is ONE markdown list item whose tag is a single inline comment
* at the end of the item's last line:
*
*   - **Title** body text. See [#a](docs/dev/lessons-learned.md#a). <!-- levr:rule RULE-12 v3 9f2c1a7e4b10 -->
*
* There is no closing marker and no tag line at column 0, so Prettier keeps
* the list whole. The tag's hash is the first 12 hex characters of the rule's
* `content_hash` (`computeRuleContentHash(title, body)` over normalised
* markdown). A tag may end with the word `suspended` (R3, C2): the suspension
* state lives in the tag, and the block grammar is skipped for such a block.
*/
/** Length of the hash prefix a tag carries. */
const RULE_TAG_HASH_LENGTH = 12;
/** The marker word every rule tag starts with. */
const RULE_TAG_MARKER = "levr:rule";
/** The trailing word that marks a suspended block (R3, C2). */
const RULE_TAG_SUSPENDED = "suspended";
/** The prefix of a full content hash a tag compares (D9.1). */
function shortRuleHash(hash) {
	return typeof hash === "string" ? hash.slice(0, RULE_TAG_HASH_LENGTH).toLowerCase() : "";
}
/** `<!-- levr:rule RULE-n vN <hash12>[ suspended] -->`. */
function formatRuleTag(tag) {
	const suspended = tag.suspended ? ` ${RULE_TAG_SUSPENDED}` : "";
	return `<!-- ${RULE_TAG_MARKER} ${tag.key.toUpperCase()} v${tag.version} ${shortRuleHash(tag.hash)}${suspended} -->`;
}
/**
* A fence line (opening or closing) of fenced code. A backtick fence's info
* string may not contain a backtick (CommonMark): a line such as "```foo```"
* is an inline span, never a fence (ENG-19225, as section-range.ts does).
* Tilde fences are unchanged. Group 1 is the fence run.
*/
const FENCE_LINE = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/;
/** Leading spaces of a line. */
function indentOf(line) {
	return (/^ */.exec(line)?.[0] ?? "").length;
}
function lastLine(text) {
	const lines = text.split("\n");
	return lines[lines.length - 1] ?? "";
}
/**
* The item text (after the list marker, before the tag): `**title** body
* evidence`. Every continuation line is indented by `indent` (the item's
* content indentation), so a multi-paragraph body or fenced code stays inside
* the list item; blank lines stay blank, which CommonMark reads as part of
* the item while the next line is indented. A body that opens with a fence
* starts on its own line, and evidence after a closing fence goes on the next
* line, so the fence lines stay fence lines.
*/
function formatRuleItemText(rule, indent = "  ") {
	const title = `**${rule.title.trim()}**`;
	const body = rule.body.trim();
	const evidence = (rule.evidence ?? "").trim();
	let text = title;
	if (body) text += FENCE_LINE.test(body.split("\n")[0] ?? "") ? `\n${body}` : ` ${body}`;
	if (evidence) if (FENCE_LINE.test(lastLine(text))) text += `\n${evidence}`;
	else text += /^[,.;]/.test(evidence) ? evidence : ` ${evidence}`;
	return text.split("\n").map((line, i) => i === 0 || line.trim() === "" ? line : indent + line).join("\n");
}
/**
* Whether the item text ends in a (nested) list: any continuation line of its
* last paragraph starts with a list marker. CommonMark lets a list interrupt
* a paragraph, so `Steps:\n- one\n- two` ends in a list although its last
* paragraph does not start with a marker (round 3 F-008). The title line
* (index 0) is never a nested marker.
*/
function endsInList(text) {
	const lines = text.split("\n");
	for (let i = lines.length - 1; i >= 1; i -= 1) {
		const line = lines[i];
		if (line.trim() === "") break;
		if (LEADING_MARKER.test(line.trimStart())) return true;
	}
	return false;
}
/**
* The item text with its tag as the last token of the item. On the same
* line, except where trailing text would change what the last line is:
*   - after a closing fence (trailing text breaks the fence), the tag goes
*     alone on the next continuation line;
*   - after a nested list (the tag would join its last bullet), the tag
*     goes alone after a blank line, at the item's content column.
*/
function appendRuleTag(itemText, tag, indent = "  ") {
	if (FENCE_LINE.test(lastLine(itemText).trimStart())) return `${itemText}\n${indent}${tag}`;
	if (endsInList(itemText)) return `${itemText}\n\n${indent}${tag}`;
	return `${itemText} ${tag}`;
}
/**
* One tagged list item for `rule`: always a bullet, also in a section that
* holds no list. For multi-paragraph, fenced and list-ending bodies,
* `parseRuleBlock` of it (and `parseRuleTags` of a file that holds it)
* returns the rule's `title` and `body`, so hashing them gives the rule's
* `content_hash`.
*
* Two bodies cannot round-trip, whatever the formatting (round 3 F-034): a
* body whose own text ends in an inert evidence link (`isEvidenceTarget`),
* which the parser reads as the evidence suffix and never hashes, and a body
* holding a `levr:rule` comment outside code, which reads as a tag. So a
* writer must re-parse its output and compare the parsed block's hash with
* the hash it put in the tag before it writes; `levr rules write` and the
* promotion writer both re-parse.
*/
function formatRuleBlock(rule) {
	const tag = formatRuleTag({
		key: rule.key,
		version: rule.version,
		hash: rule.content_hash
	});
	return `- ${appendRuleTag(formatRuleItemText(rule, "  "), tag, "  ")}`;
}
/**
* A relative link to a lessons-learned anchor: `docs/dev/lessons-learned.md#x`,
* optionally behind `./` or `../` segments. A URL (any scheme or host) ending
* in that path is not one (round 3 F-003).
*/
const LESSONS_TARGET = /^(?:\.{1,2}\/)*docs\/dev\/lessons-learned\.md#([A-Za-z0-9][\w-]*)$/;
const ISSUE_IDENTIFIER = /^[A-Z][A-Z0-9]*-\d+$/;
/**
* The hosts a Levr issue URL may name, exactly (round 3 F-003): the app on
* production, staging and tools, and the bare domains. A host that merely
* contains `levr` (`notlevr.example`, `levr.evil.com`) is not one.
*/
const LEVR_ISSUE_HOSTS = [
	"ai.levr.one",
	"ai.levr.now",
	"ai.levr.tools",
	"levr.one",
	"levr.now"
];
/**
* The issue identifier a Levr issue URL names, or null. The URL must be
* `https://<exact Levr host>/.../<IDENTIFIER>`: no userinfo, no port, no
* query or fragment, and the last path segment an issue identifier.
*/
function levrIssueUrlIdentifier(target) {
	if (!/^https:\/\/[^\s]+$/.test(target)) return null;
	let url;
	try {
		url = new URL(target);
	} catch {
		return null;
	}
	if (url.protocol !== "https:" || url.username || url.password) return null;
	if (url.port || url.search || url.hash) return null;
	if (/^https:\/\/([^/?#]+)/.exec(target)?.[1] !== url.host || !LEVR_ISSUE_HOSTS.includes(url.host)) return null;
	const last = url.pathname.replace(/\/$/, "").split("/").pop() ?? "";
	return ISSUE_IDENTIFIER.test(last) ? last : null;
}
/** What an evidence target names: its anchor or identifier, or null. */
function evidenceTargetName(target) {
	const t = target.trim().replace(/^<|>$/g, "");
	const lessons = LESSONS_TARGET.exec(t);
	if (lessons) return `#${lessons[1]}`;
	if (ISSUE_IDENTIFIER.test(t)) return t;
	return levrIssueUrlIdentifier(t);
}
/**
* An evidence link's label is never hashed, so it may only be inert: a
* pointer that says nothing beyond its target (round 3 F-003). Accepted: `→
* story` / `story`, the anchor (`#x`) or identifier the target names, the
* target itself, or the lessons file's path. A link with any other label is
* body text, so its wording is hashed like the rest of the body.
*/
function isInertEvidenceLabel(label, target) {
	const l = label.trim().replace(/\s+/g, " ");
	const name = evidenceTargetName(target);
	if (name === null) return false;
	const t = target.trim().replace(/^<|>$/g, "");
	return /^(?:→ ?)?story$/.test(l) || l === name || l === t || name.startsWith("#") && l === "docs/dev/lessons-learned.md";
}
/** A markdown link ending exactly at the end of the text. */
const TRAILING_LINK = /\[([^[\]]*)\]\(([^()\s]+)\)$/;
/** A joiner between evidence links, or the lead-in before the first one. */
const TRAILING_JOINER = /(?:,|\band|\bSee|\bsee|→)$/;
/**
* Split the evidence suffix off the text after the title: the maximal
* trailing run of evidence links, each optionally preceded by `See` or `→`,
* joined by `,` or `and`, with an optional final `.`. Returns the body and
* the suffix exactly as written (the suffix empty when there is none).
*/
function splitEvidence(rest) {
	let cut = rest.length;
	let scan = rest.trimEnd();
	if (scan.endsWith(".")) scan = scan.slice(0, -1).trimEnd();
	let found = false;
	for (;;) {
		const link = TRAILING_LINK.exec(scan);
		if (!link || !isInertEvidenceLabel(link[1], link[2])) break;
		found = true;
		scan = scan.slice(0, link.index).trimEnd();
		cut = scan.length;
		for (;;) {
			const joiner = TRAILING_JOINER.exec(scan);
			if (!joiner) break;
			scan = scan.slice(0, joiner.index).trimEnd();
			cut = scan.length;
		}
	}
	if (!found) return {
		body: rest.trim(),
		evidence: ""
	};
	return {
		body: rest.slice(0, cut).trim(),
		evidence: rest.slice(cut).trim()
	};
}
const TAG_FIELDS = /^RULE-(\d+) v(\d+) ([0-9a-f]{12})(?: (suspended))?$/;
/** A list marker at the very start of an item's text. */
const LEADING_MARKER = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+/;
/**
* Validate the inside of a tag comment: `RULE-n vN <12 hex>` and an optional
* `suspended`. Anything else (a bad key, version or hash, an unknown trailing
* word) is malformed.
*/
function parseRuleTagFields(inner) {
	const fields = TAG_FIELDS.exec(inner.trim().replace(/\s+/g, " "));
	if (!fields) return { error: "expected <!-- levr:rule RULE-n vN <12 hex> [suspended] -->: bad key, version or hash, or an unknown trailing word" };
	const version = Number(fields[2]);
	if (!Number.isSafeInteger(version) || version < 1) return { error: `bad version v${fields[2]}` };
	return {
		key: `RULE-${fields[1]}`,
		version,
		hash: fields[3],
		suspended: fields[4] === RULE_TAG_SUSPENDED
	};
}
/** The smallest indentation of the non-blank lines after the first. */
function inferIndent(text) {
	let min = Infinity;
	for (const line of text.split("\n").slice(1)) {
		if (line.trim() === "") continue;
		min = Math.min(min, indentOf(line));
	}
	return Number.isFinite(min) ? min : 0;
}
/** Remove up to `width` leading spaces from every line after the first. */
function dedentContinuation(text, width) {
	if (width <= 0) return text;
	return text.split("\n").map((line, i) => {
		if (i === 0) return line;
		const spaces = indentOf(line);
		return line.slice(Math.min(spaces, width));
	}).join("\n");
}
/**
* Read one list item (D9.1 block grammar). `item` is the item's text: after
* its list marker (a leading marker is accepted and skipped, so
* `parseRuleBlock(formatRuleBlock(rule))` works), through its tag.
* `contentIndent` is the item's content indentation (the marker's width);
* continuation lines lose exactly that much, and without it the width is the
* leading marker's, or else the smallest continuation indentation.
*
*   1. The tag, when the item has one, must be the LAST token of the item:
*      anything after it is malformed. Its fields are validated.
*   2. A tag carrying the `suspended` marker skips the grammar: no bold title
*      is required and no body or hash is read (R3, C2); only a trailing
*      evidence suffix after the notice is kept (round 3 F-033).
*   3. Otherwise: **title** = the content of the leading `**…**` (or
*      `__…__`) span, required (an unmarked item without one is malformed);
*      **body** = the rest, trimmed, minus the evidence suffix; **evidence**
*      = the maximal trailing run of links to evidence targets
*      (`isEvidenceTarget`) with an inert label, kept in the file but never
*      hashed. A trailing link to anything else, or with any other label,
*      stays in the body (R3, C13; round 3 F-003).
*
* So hashing the parsed title and body of `formatRuleBlock(rule)` gives
* `computeRuleContentHash(rule.title, rule.body)`.
*/
function parseRuleBlock(item, contentIndent) {
	const marker = LEADING_MARKER.exec(item);
	let text = marker ? item.slice(marker[0].length) : item;
	const width = contentIndent ?? (marker ? marker[0].length : inferIndent(text));
	text = dedentContinuation(text, width);
	let tag = null;
	const match = findRuleTags(text)[0];
	if (match) {
		if (text.slice(match.index + match.length).trim() !== "") return {
			ok: false,
			reason: "the tag is not the last token of its list item"
		};
		const fields = parseRuleTagFields(match.inner);
		if ("error" in fields) return {
			ok: false,
			reason: fields.error
		};
		tag = fields;
		if (tag.suspended) {
			const kept = splitEvidence(text.slice(0, match.index)).evidence;
			return {
				ok: true,
				suspended: true,
				title: null,
				body: null,
				evidence: kept === "" ? null : kept,
				tag
			};
		}
		text = text.slice(0, match.index);
	}
	text = text.trim();
	const delimiter = text.startsWith("**") ? "**" : text.startsWith("__") ? "__" : null;
	if (!delimiter) return {
		ok: false,
		reason: "a rule block needs a leading bold title"
	};
	const close = text.indexOf(delimiter, 2);
	if (close <= 2) return {
		ok: false,
		reason: "the bold title is not closed"
	};
	const title = text.slice(2, close).trim();
	if (!title) return {
		ok: false,
		reason: "the bold title is empty"
	};
	const { body, evidence } = splitEvidence(text.slice(close + 2));
	return {
		ok: true,
		suspended: false,
		title,
		body,
		evidence,
		tag
	};
}
const ITEM_START = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+|$)/;
const HEADING = /^ {0,3}#{1,6}(\s|$)/;
/** A closing fence for `fence` (same character, at least as long). */
function closesFence(line, fence) {
	return (/* @__PURE__ */ new RegExp(`^\\s*${fence[0] === "`" ? "`" : "~"}{${fence.length},}\\s*$`)).test(line);
}
/**
* Every list item in `text`, outside top-level fenced code (CommonMark's
* reading, as far as rule blocks need it). Items nest: a list marker
* indented to an open item's content column starts a child item, and the
* parent's range grows to cover it. An item runs from its marker line
* through its continuation lines:
*   - a non-blank line right after it (a lazy continuation), unless it is a
*     heading, a fence at the margin or another list marker;
*   - after blank lines, a line indented at least to its content column (a
*     further paragraph of the same item);
*   - fenced code indented to its content column, blank lines included,
*     through its closing fence.
* Trailing blank lines are never part of an item. Items are listed in the
* order their markers appear.
*/
function scanListItems(text) {
	return scanMarkdown(text).items;
}
/**
* The list items of `text` and the offsets its fenced code covers, from ONE
* scan (round 4 F-139): a fence inside an item ends where the item ends (a
* less-indented line), as CommonMark reads it, so a fence left open in one
* item never hides the tags of the items after it. Ranges are in file order.
*/
function scanMarkdown(text) {
	const items = [];
	const fenced = [];
	const lines = text.split("\n");
	let offset = 0;
	let section = 0;
	/** A top-level fence (outside any item), and the offset it opened at. */
	let fence = null;
	let fenceStart = 0;
	/** Open items, outermost first. */
	const stack = [];
	/** A fence inside an item, the depth of the item that owns it, and its start. */
	let itemFence = null;
	let blankRun = false;
	/** Extend the item at `depth` and every ancestor to this line. */
	const extend = (depth, i, lineStart, line) => {
		for (let d = 0; d <= depth; d += 1) {
			const it = stack[d];
			it.endLine = i + 1;
			it.end = lineStart + line.length;
		}
	};
	for (let i = 0; i < lines.length; i += 1) {
		const raw = lines[i];
		const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
		const lineStart = offset;
		offset += raw.length + 1;
		if (fence) {
			if (closesFence(line, fence)) {
				fenced.push([fenceStart, Math.min(offset, text.length)]);
				fence = null;
			}
			continue;
		}
		const indent = indentOf(line);
		if (itemFence) {
			const owner = stack[itemFence.depth];
			if (line.trim() === "") continue;
			if (indent >= owner.contentIndent) {
				if (closesFence(line, itemFence.fence)) {
					fenced.push([itemFence.start, Math.min(offset, text.length)]);
					itemFence = null;
				}
				extend(stack.indexOf(owner), i, lineStart, line);
				continue;
			}
			fenced.push([itemFence.start, lineStart]);
			itemFence = null;
		}
		if (line.trim() === "") {
			if (stack.length > 0) blankRun = true;
			continue;
		}
		const start = ITEM_START.exec(line);
		let depth = stack.length - 1;
		while (depth >= 0 && indent < stack[depth].contentIndent) depth -= 1;
		if (start) {
			stack.length = depth + 1;
			const item = {
				line: i + 1,
				endLine: i + 1,
				start: lineStart,
				end: lineStart + line.length,
				textStart: lineStart + start[0].length,
				indent: start[1],
				marker: start[2],
				contentIndent: start[0].length,
				section
			};
			if (depth >= 0) extend(depth, i, lineStart, line);
			stack.push(item);
			items.push(item);
			blankRun = false;
			continue;
		}
		if (depth >= 0) {
			stack.length = depth + 1;
			const fenceOpen$1 = FENCE_LINE.exec(line.trimStart());
			if (fenceOpen$1) itemFence = {
				fence: fenceOpen$1[1],
				depth,
				start: lineStart
			};
			extend(depth, i, lineStart, line);
			blankRun = false;
			continue;
		}
		if (stack.length > 0 && !blankRun && !HEADING.test(line) && !FENCE_LINE.test(line)) {
			extend(stack.length - 1, i, lineStart, line);
			continue;
		}
		stack.length = 0;
		blankRun = false;
		const fenceOpen = FENCE_LINE.exec(line);
		if (fenceOpen) {
			fence = fenceOpen[1];
			fenceStart = lineStart;
			continue;
		}
		if (HEADING.test(line)) section += 1;
	}
	if (fence !== null) fenced.push([fenceStart, text.length]);
	else if (itemFence) fenced.push([itemFence.start, text.length]);
	return {
		items,
		fenced
	};
}
const TAG = /<!--\s*levr:rule\b([\s\S]*?)-->/g;
/** The offset each line starts at, for `lineAt` (round 3 F-149). */
function lineStarts(text) {
	const starts = [0];
	for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) === 10) starts.push(i + 1);
	return starts;
}
/** The 1-based line holding `offset`: a binary search over `starts`. */
function lineAt(starts, offset) {
	let lo = 0;
	let hi = starts.length - 1;
	while (lo < hi) {
		const mid = lo + hi + 1 >> 1;
		if (starts[mid] <= offset) lo = mid;
		else hi = mid - 1;
	}
	return lo + 1;
}
/** Offsets covered by fenced code blocks (tags there are not tags). */
function fencedRanges(text) {
	const ranges = [];
	const lines = text.split("\n");
	let offset = 0;
	let open = null;
	for (const raw of lines) {
		const start = offset;
		offset += raw.length + 1;
		if (open) {
			if (closesFence(raw.replace(/\r$/, ""), open.fence)) {
				ranges.push([open.start, offset]);
				open = null;
			}
			continue;
		}
		const m = FENCE_LINE.exec(raw.trimStart());
		if (m) open = {
			fence: m[1],
			start
		};
	}
	if (open) ranges.push([open.start, text.length]);
	return ranges;
}
/** A blank line, searched from a set `lastIndex`. */
const BLANK_LINE = /\n[ \t]*\n/g;
/**
* Offsets covered by inline code spans (ENG-15236): a backtick run closed
* by the next run of the same length within the paragraph. A tag quoted in
* a code span, such as a doc showing the tag format, is text, not a tag.
*/
function codeSpanRanges(text, fenced) {
	const ranges = [];
	let f = 0;
	let i = 0;
	let paragraphEnd = -1;
	while (i < text.length) {
		while (f < fenced.length && fenced[f][1] <= i) f += 1;
		const inFence = fenced[f];
		if (inFence && i >= inFence[0]) {
			i = inFence[1];
			continue;
		}
		if (text[i] === "\\") {
			i += 2;
			continue;
		}
		if (text[i] !== "`") {
			i += 1;
			continue;
		}
		let run = 1;
		while (text[i + run] === "`") run += 1;
		if (i >= paragraphEnd) {
			BLANK_LINE.lastIndex = i;
			paragraphEnd = BLANK_LINE.exec(text)?.index ?? text.length;
		}
		let search = i + run;
		let close = -1;
		while (search < paragraphEnd) {
			const at = text.indexOf("`".repeat(run), search);
			if (at === -1 || at >= paragraphEnd) break;
			let after = at + run;
			if (text[after] !== "`" && text[at - 1] !== "`") {
				close = at;
				break;
			}
			while (text[after] === "`") after += 1;
			search = after;
		}
		if (close === -1) {
			i += run;
			continue;
		}
		ranges.push([i, close + run]);
		i = close + run;
	}
	return ranges;
}
/**
* Every rule tag comment in `text` that is a tag, not quoted code. `fenced`
* is the file scan's fenced code (round 4 F-139); without it (one item's
* text) the fences are found here.
*/
function findRuleTags(text, fenced = fencedRanges(text)) {
	const spans = codeSpanRanges(text, fenced);
	const quoted = [...fenced, ...spans];
	const found = [];
	for (const match of text.matchAll(TAG)) {
		const at = match.index;
		if (quoted.some(([s, e]) => at >= s && at < e)) continue;
		found.push({
			index: at,
			length: match[0].length,
			inner: match[1]
		});
	}
	return found;
}
/**
* Find every rule tag in `text` (D9.1). A tag quoted in a code span or in
* fenced code is not a tag, and neither is a `levr:rule` comment outside any
* list item whose inside is not shaped like a tag. Each tag belongs to the
* innermost list item that holds it, so a nested tagged bullet is its own block. A tag is malformed
* when it is not inside a list item, or (through `parseRuleBlock`) when it is
* not the last token of its item, its hash, version or trailing word is bad,
* or, without the suspended marker, its item has no bold title; and when its
* key is used twice in the file.
*/
function parseRuleTags(text) {
	const { items, fenced } = scanMarkdown(text);
	const starts = lineStarts(text);
	const blocks$1 = [];
	const malformed = [];
	const seen = /* @__PURE__ */ new Map();
	const byItem = /* @__PURE__ */ new Map();
	for (const tag of findRuleTags(text, fenced)) {
		const tagEnd = tag.index + tag.length;
		let owner = null;
		for (const it of items) {
			if (it.textStart > tag.index) break;
			if (tagEnd <= it.end) owner = it;
		}
		if (!owner) {
			if ("error" in parseRuleTagFields(tag.inner)) continue;
			malformed.push({
				line: lineAt(starts, tag.index),
				reason: "the tag is not inside a list item"
			});
			continue;
		}
		byItem.set(owner, [...byItem.get(owner) ?? [], tag]);
	}
	const tagged = [...byItem.keys()].sort((x, y) => x.start - y.start);
	for (const item of items) {
		const tags = byItem.get(item);
		if (!tags) continue;
		const first = tags[0];
		const line = lineAt(starts, first.index);
		if (tags.length > 1) {
			malformed.push({
				line,
				reason: "the tag is not the last token of its list item"
			});
			continue;
		}
		const children = tagged.filter((c) => c !== item && c.start > item.start && c.end <= item.end);
		let own = "";
		let cursor = item.textStart;
		const outermost = [];
		for (const child of children) {
			if (child.start < cursor) continue;
			outermost.push(child);
			own += text.slice(cursor, child.start).replace(/\n$/, "");
			cursor = child.end;
		}
		own += text.slice(cursor, item.end);
		const parsed = parseRuleBlock(own, item.contentIndent);
		if (!parsed.ok) {
			malformed.push({
				line,
				reason: parsed.reason
			});
			continue;
		}
		const tag = parsed.tag;
		const firstFields = parseRuleTagFields(first.inner);
		if (tag === null || "error" in firstFields || firstFields.key !== tag.key || firstFields.version !== tag.version || firstFields.hash !== tag.hash || firstFields.suspended !== tag.suspended) {
			malformed.push({
				line,
				reason: "the tag reads as quoted code within its list item"
			});
			continue;
		}
		const { key, version, suspended } = tag;
		const firstLine = seen.get(key);
		if (firstLine !== void 0) {
			malformed.push({
				line,
				reason: `${key} is tagged twice in this file (first at line ${firstLine})`
			});
			continue;
		}
		seen.set(key, line);
		const tagStart = first.index;
		const tagEnd = tagStart + first.length;
		let textEnd = tagStart;
		while (textEnd > item.textStart && /\s/.test(text[textEnd - 1])) textEnd -= 1;
		const { title, body, evidence } = parsed;
		const nestedBlocks = outermost.filter((c) => c.end <= tagStart).map((c) => ({
			start: c.start,
			end: c.end
		}));
		blocks$1.push({
			key,
			version,
			tagHash: tag.hash,
			suspended,
			title,
			body,
			evidence,
			item,
			textStart: item.textStart,
			textEnd,
			nestedBlocks,
			tagStart,
			tagEnd
		});
	}
	const taggedShapes = new Set(blocks$1.map((b) => `${b.item.section}\u0000${b.item.indent}`));
	return {
		blocks: blocks$1,
		malformed,
		untagged: items.filter((it) => !byItem.has(it) && taggedShapes.has(`${it.section}\u0000${it.indent}`)).map((it) => ({
			line: it.line,
			text: text.slice(it.textStart, it.end).split("\n")[0]?.trim() ?? ""
		}))
	};
}

//#endregion
//#region ../shared/dist/rules/three-way.js
/**
* Compare one block against Levr (D9.2). `block` null means a placement
* whose block was not found: `missing`. `conflict` never writes.
*/
function compareRuleBlock(block, levr) {
	if (!block) return {
		status: "missing",
		action: "report"
	};
	switch (levr.status) {
		case "retired":
		case "rejected": return {
			status: "orphaned",
			action: "report"
		};
		case "suspended":
			if (block.suspended) return {
				status: "suspended",
				action: "none"
			};
			if (block.fileHash !== null && shortRuleHash(block.fileHash) !== shortRuleHash(block.tagHash)) return {
				status: "conflict",
				action: "report"
			};
			return {
				status: "suspended",
				action: "rewrite"
			};
		case "active":
		case "proposed": return compareText(block, levr);
		default: {
			const unhandled = levr.status;
			throw new Error(`unknown rule status ${String(unhandled)}`);
		}
	}
}
/** The hash compare of an active or proposed rule's block. */
function compareText(block, levr) {
	const base = shortRuleHash(block.tagHash);
	const current = shortRuleHash(levr.content_hash);
	if (block.suspended) return {
		status: "stale_version",
		action: "rewrite"
	};
	const file = shortRuleHash(block.fileHash);
	const known = levr.known ?? [];
	const knownAs = (hash) => known.find((k) => shortRuleHash(k.hash) === hash);
	const matches = known.filter((k) => shortRuleHash(k.hash) === base);
	const tagKnown = matches.find((k) => k.state === "accepted" && k.version > block.tagVersion) ?? matches.find((k) => k.state !== "accepted" && k.base_version + 1 === block.tagVersion) ?? matches.find((k) => k.state !== "accepted") ?? matches.find((k) => k.state === "accepted");
	if (tagKnown && tagKnown.state !== "accepted" && file === base) return tagKnown.state === "pending" ? {
		status: "pending",
		action: "none"
	} : {
		status: "rejected_version",
		action: "rewrite"
	};
	if (tagKnown && tagKnown.state !== "accepted") {
		if (file === current) return {
			status: "stale_version",
			action: "refresh_tag"
		};
		if (levr.version === tagKnown.base_version) return {
			status: "edited",
			action: levr.status === "active" ? "propose_version" : "report"
		};
		return {
			status: "conflict",
			action: "report"
		};
	}
	if (tagKnown && tagKnown.state === "accepted" && tagKnown.version > block.tagVersion && file === base && base === current) return {
		status: "in_sync",
		action: "none"
	};
	const fileKnown = file === base ? void 0 : knownAs(file);
	if (fileKnown && fileKnown.state === "accepted" && fileKnown.version > block.tagVersion) return file === current ? {
		status: "stale_version",
		action: "refresh_tag"
	} : {
		status: "stale_version",
		action: "rewrite"
	};
	const fileChanged = file !== base;
	const levrTextChanged = current !== base;
	if (!fileChanged) {
		if (levrTextChanged) return {
			status: "stale_version",
			action: "rewrite"
		};
		return levr.version === block.tagVersion ? {
			status: "in_sync",
			action: "none"
		} : {
			status: "stale_version",
			action: "refresh_tag"
		};
	}
	if (file === current) return {
		status: "stale_version",
		action: "refresh_tag"
	};
	if (!levrTextChanged) return {
		status: "edited",
		action: levr.status === "active" ? "propose_version" : "report"
	};
	return {
		status: "conflict",
		action: "report"
	};
}

//#endregion
//#region ../shared/dist/rules/rule-markdown.js
/**
* The markdown normaliser behind the rule content hash (ENG-10232 D8.4, moved
* here by D9, DEC-5110). Pure string code with no node builtin, so the root
* `@levr/shared` barrel (which the browser client loads) and the published
* CLI can hash a rule exactly as Levr does. `text/rule-content-hash.ts`
* imports it from here: there is one normaliser, never two. No Prettier
* dependency, so the CLI bundle does not grow.
*
* A rule's text lives both in Levr (`rule.content_hash`) and in md files
* (the `<!-- levr:rule RULE-n vN <hash> -->` tag). Prettier's markdown printer
* (`yarn format`, lint-staged) rewrites list markers, emphasis markers,
* escapes and line wrapping, so the hash is taken over NORMALISED markdown: a
* formatting-only difference never reads as an edit, never blocks and never
* files a pending version.
*
* Literal text is preserved (R2, C4):
*   - fenced code blocks (``` or ~~~) are copied verbatim, inner whitespace
*     included;
*   - inline code spans are copied verbatim;
*   - a backslash escape resolves to its literal character, which is never
*     then read as markup (`\_` and an intraword `_` hash the same);
*   - emphasis markers are stripped only as paired delimiters, and `_` never
*     intraword, so `user_id` and `userid` hash differently.
*/
const CODE_OPEN = "";
const CODE_CLOSE = "";
const LITERAL_OPEN = "";
const LITERAL_CLOSE = "";
const PLACEHOLDER_CHARS = /[\uE000-\uE003]/g;
const CODE_PLACEHOLDER = /\uE000(\d+)\uE001/g;
const LITERAL_PLACEHOLDER = /\uE002(\d+)\uE003/g;
/** ASCII punctuation: the characters CommonMark lets a backslash escape. */
const ESCAPABLE = /[!-/:-@[-`{-~]/;
const FENCE_OPEN = /^\s*(`{3,}|~{3,})/;
const LIST_MARKER = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/gm;
/** A word character: `_` is never an emphasis delimiter beside one. */
const WORD_CHAR = /[A-Za-z0-9_]/;
const SPACE = /\s/;
/**
* Strip paired emphasis delimiters in ONE left-to-right pass (ENG-14168: the
* regex passes this replaces were quadratic on unclosed runs). A run of `*`
* or `_` can open when the next character is not a space and close when the
* previous one is not; `_` additionally never opens after, or closes before, a
* word character, so `user_id` keeps its underscore. A closer matches the
* nearest open run of the same character, two delimiters at a time when both
* have two (strong), else one, so `***x***` and `**_x_**` strip fully and an
* unmatched delimiter stays as text. Each delimiter is pushed once and
* consumed or popped once: linear in the length of the text.
*/
function stripEmphasis(text) {
	const runs = [];
	const open = {
		"*": [],
		_: []
	};
	let literal = "";
	let i = 0;
	while (i < text.length) {
		const char = text[i];
		if (char !== "*" && char !== "_") {
			literal += char;
			i += 1;
			continue;
		}
		let end = i;
		while (text[end] === char) end += 1;
		if (literal) runs.push({
			text: literal,
			delimiter: false,
			count: 0
		});
		literal = "";
		const before = i > 0 ? text[i - 1] : " ";
		const after = end < text.length ? text[end] : " ";
		let canOpen = !SPACE.test(after);
		let canClose = !SPACE.test(before);
		if (char === "_") {
			canOpen = canOpen && !WORD_CHAR.test(before);
			canClose = canClose && !WORD_CHAR.test(after);
		}
		const run = {
			text: char,
			delimiter: true,
			count: end - i
		};
		const index = runs.push(run) - 1;
		const stack = open[char];
		if (canClose) while (run.count > 0 && stack.length > 0) {
			const opener = runs[stack[stack.length - 1]];
			const use = opener.count >= 2 && run.count >= 2 ? 2 : 1;
			opener.count -= use;
			run.count -= use;
			if (opener.count === 0) stack.pop();
		}
		if (canOpen && run.count > 0) stack.push(index);
		i = end;
	}
	if (literal) runs.push({
		text: literal,
		delimiter: false,
		count: 0
	});
	return runs.map((r) => r.delimiter ? r.text.repeat(r.count) : r.text).join("");
}
/**
* Lift fenced code blocks out of `text`, verbatim, leaving a placeholder on a
* line of its own. An unclosed fence runs to the end of the text, as
* CommonMark reads it.
*/
function liftFences(text, code) {
	const lines = text.split("\n");
	const out = [];
	let i = 0;
	while (i < lines.length) {
		const line = lines[i];
		const open = FENCE_OPEN.exec(line);
		if (!open) {
			out.push(line);
			i += 1;
			continue;
		}
		const fence = open[1];
		const close = /* @__PURE__ */ new RegExp(`^\\s*${fence[0] === "`" ? "`" : "~"}{${fence.length},}\\s*$`);
		const block = [line];
		i += 1;
		while (i < lines.length) {
			const next = lines[i];
			block.push(next);
			i += 1;
			if (close.test(next)) break;
		}
		code.push(block.join("\n"));
		out.push(`${CODE_OPEN}${code.length - 1}${CODE_CLOSE}`);
	}
	return out.join("\n");
}
/**
* Lift inline code spans (verbatim) and backslash escapes (as their literal
* character) out of prose. An escaped backtick never opens a span, and a
* backtick run with no matching closer stays literal text.
*/
function liftSpansAndEscapes(text, code, literals) {
	let out = "";
	let i = 0;
	const unclosed = /* @__PURE__ */ new Set();
	while (i < text.length) {
		const char = text[i];
		if (char === "\\" && i + 1 < text.length && ESCAPABLE.test(text[i + 1])) {
			literals.push(text[i + 1]);
			out += `${LITERAL_OPEN}${literals.length - 1}${LITERAL_CLOSE}`;
			i += 2;
			continue;
		}
		if (char === "`") {
			let run = 1;
			while (text[i + run] === "`") run += 1;
			const ticks = "`".repeat(run);
			let search = i + run;
			let end = -1;
			while (!unclosed.has(run) && search < text.length) {
				const at = text.indexOf(ticks, search);
				if (at === -1) break;
				let after = at + run;
				if (text[after] !== "`") {
					end = at;
					break;
				}
				while (text[after] === "`") after += 1;
				search = after;
			}
			if (end === -1) {
				unclosed.add(run);
				literals.push(ticks);
				out += `${LITERAL_OPEN}${literals.length - 1}${LITERAL_CLOSE}`;
				i += run;
				continue;
			}
			code.push(text.slice(i, end + run));
			out += `${CODE_OPEN}${code.length - 1}${CODE_CLOSE}`;
			i = end + run;
			continue;
		}
		out += char;
		i += 1;
	}
	return out;
}
/**
* Markdown as the rule hash reads it: list markers, paired emphasis markers
* and backslash escapes removed, line wrapping and whitespace runs collapsed
* to single spaces, with code spans and fenced blocks kept byte for byte.
*/
function normaliseRuleMarkdown(markdown) {
	const code = [];
	const literals = [];
	let text = markdown.replace(/\r\n?/g, "\n").replace(PLACEHOLDER_CHARS, "");
	text = liftFences(text, code);
	text = liftSpansAndEscapes(text, code, literals);
	text = text.replace(LIST_MARKER, "");
	text = stripEmphasis(text);
	text = text.replace(LITERAL_PLACEHOLDER, (_m, n) => literals[Number(n)] ?? "");
	text = text.replace(/\s+/g, " ").trim();
	return text.replace(CODE_PLACEHOLDER, (_m, n) => code[Number(n)] ?? "");
}

//#endregion
//#region ../shared/dist/rules/sha256.js
/**
* SHA-256 in pure JavaScript (FIPS 180-4), synchronous, with no node builtin
* and no Web Crypto (which is async). It lets the browser-safe root barrel
* and the published CLI compute `computeRuleContentHash` exactly as the
* server's node-crypto version does (ENG-10232 D9, DEC-5110). Input is a
* string, hashed as its UTF-8 bytes; output is lower-case hex.
*/
const K = new Uint32Array([
	1116352408,
	1899447441,
	3049323471,
	3921009573,
	961987163,
	1508970993,
	2453635748,
	2870763221,
	3624381080,
	310598401,
	607225278,
	1426881987,
	1925078388,
	2162078206,
	2614888103,
	3248222580,
	3835390401,
	4022224774,
	264347078,
	604807628,
	770255983,
	1249150122,
	1555081692,
	1996064986,
	2554220882,
	2821834349,
	2952996808,
	3210313671,
	3336571891,
	3584528711,
	113926993,
	338241895,
	666307205,
	773529912,
	1294757372,
	1396182291,
	1695183700,
	1986661051,
	2177026350,
	2456956037,
	2730485921,
	2820302411,
	3259730800,
	3345764771,
	3516065817,
	3600352804,
	4094571909,
	275423344,
	430227734,
	506948616,
	659060556,
	883997877,
	958139571,
	1322822218,
	1537002063,
	1747873779,
	1955562222,
	2024104815,
	2227730452,
	2361852424,
	2428436474,
	2756734187,
	3204031479,
	3329325298
]);
const INITIAL = [
	1779033703,
	3144134277,
	1013904242,
	2773480762,
	1359893119,
	2600822924,
	528734635,
	1541459225
];
function rotr(x, n) {
	return x >>> n | x << 32 - n;
}
/** SHA-256 of `text`'s UTF-8 bytes, as 64 lower-case hex characters. */
function sha256Hex(text) {
	const bytes = new TextEncoder().encode(text);
	const bitLength = bytes.length * 8;
	const total = Math.ceil((bytes.length + 9) / 64) * 64;
	const data = new Uint8Array(total);
	data.set(bytes);
	data[bytes.length] = 128;
	const view = new DataView(data.buffer);
	view.setUint32(total - 8, Math.floor(bitLength / 4294967296));
	view.setUint32(total - 4, bitLength >>> 0);
	const h = INITIAL.slice();
	const w = new Uint32Array(64);
	for (let offset = 0; offset < total; offset += 64) {
		for (let t = 0; t < 16; t += 1) w[t] = view.getUint32(offset + t * 4);
		for (let t = 16; t < 64; t += 1) {
			const w15 = w[t - 15];
			const w2 = w[t - 2];
			const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ w15 >>> 3;
			const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ w2 >>> 10;
			w[t] = w[t - 16] + s0 + w[t - 7] + s1 >>> 0;
		}
		let [a, b, c, d, e, f, g, hh] = h;
		for (let t = 0; t < 64; t += 1) {
			const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
			const ch = e & f ^ ~e & g;
			const temp1 = hh + S1 + ch + K[t] + w[t] >>> 0;
			const temp2 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + (a & b ^ a & c ^ b & c) >>> 0;
			hh = g;
			g = f;
			f = e;
			e = d + temp1 >>> 0;
			d = c;
			c = b;
			b = a;
			a = temp1 + temp2 >>> 0;
		}
		h[0] = h[0] + a >>> 0;
		h[1] = h[1] + b >>> 0;
		h[2] = h[2] + c >>> 0;
		h[3] = h[3] + d >>> 0;
		h[4] = h[4] + e >>> 0;
		h[5] = h[5] + f >>> 0;
		h[6] = h[6] + g >>> 0;
		h[7] = h[7] + hh >>> 0;
	}
	return h.map((x) => x.toString(16).padStart(8, "0")).join("");
}

//#endregion
//#region ../shared/dist/rules/rule-hash.js
/**
* The rule content hash (ENG-10232 D8.4), crypto-free (D9, DEC-5110): the
* SHA-256 (hex) of a rule's normalised title and body, byte-identical to
* `computeRuleContentHash` in `@levr/shared/text` (node crypto), which the
* server stores as `rule.content_hash`. A rule tag carries its first 12
* characters. Non-string inputs read as empty, so a malformed value never
* throws.
*/
function computeRuleContentHash(title, body) {
	return sha256Hex(`${normaliseRuleMarkdown(typeof title === "string" ? title : "")}\n\n${normaliseRuleMarkdown(typeof body === "string" ? body : "")}`);
}

//#endregion
//#region ../shared/dist/rules/rule-text-hash.js
/**
* ENG-10232 D7 (F-019, F-020, F-029, ENG-19198): one reading of an untagged
* lesson as a rule block, for the server (a CLAUDE.md drift row's text) and
* the CLI (`levr rules import`, a bullet of the file) alike, so the two hash
* a lesson byte for byte the same. Built only on D9's tag writer and parser
* (`appendRuleTag`, `parseRuleTags`), which it never changes.
*/
/**
* The tag an untagged item is read with: D9's grammar reads a block only
* from a tagged item. Its fields never reach the hash (title and body do),
* and RULE-0 names no rule (F-020).
*/
const PROBE_KEY = "RULE-0";
const PROBE_TAG = formatRuleTag({
	key: PROBE_KEY,
	version: 1,
	hash: "000000000000"
});
/**
* The same tag, suspended: put where a text's trailing comment stands, it
* tells whether that position holds a tag (outside code, the last token of
* the item) without the grammar asking for a bold title.
*/
const SUSPENDED_PROBE_TAG = formatRuleTag({
	key: PROBE_KEY,
	version: 1,
	hash: "000000000000",
	suspended: true
});
/**
* Read one untagged list item as a rule block (D9 grammar). `head` is the
* item's start through its marker and spaces (`- `, `  1. `), `own` its text
* after them, its continuation lines indented by `contentIndent` as in the
* file. The item is a rule when the probe parses with nothing malformed and
* the block its probe tag closes is unsuspended, with a bold title;
* otherwise the reason says why not.
*/
function readUntaggedRule(head, own, contentIndent) {
	const scan = parseRuleTags(`${head}${appendRuleTag(own, PROBE_TAG, " ".repeat(contentIndent))}\n`);
	const block = scan.blocks.find((b) => b.key === PROBE_KEY);
	if (scan.malformed.length > 0 || !block || block.title === null) return { reason: scan.malformed[0]?.reason ?? "not a rule block" };
	return {
		title: block.title,
		body: block.body ?? ""
	};
}

//#endregion
//#region ../shared/dist/rules/placement-path.js
/**
* A path from the repository root or from ~/, of plain characters: a stored
* path is later pasted into a command a person runs.
*/
const SAFE_PLACEMENT_PATH = /^(~\/)?[A-Za-z0-9._/-]+$/;
/** A plain path, with no `..` segment. */
function isSafePlacementPath(path) {
	return SAFE_PLACEMENT_PATH.test(path) && !path.split("/").includes("..");
}

//#endregion
//#region ../shared/dist/external-links/comment-sync-switch.js
/** A record, so a setting added to the policy fails to compile until listed. */
const INSTALLATION_INPUTS = {
	link_policy_adopted_at: true,
	linked_sync_paused_at: true,
	on_demand_enabled: true,
	on_demand_direction: true,
	on_demand_sync_comments: true,
	on_demand_sync_labels: true,
	on_demand_include_children: true,
	on_demand_sync_priority: true,
	attachment_policy: true,
	attachment_max_bytes: true
};
const CONFIG_INPUTS = [
	"issue_sync_enabled",
	"sync_direction",
	"sync_comments",
	"deleted_at"
];
/**
* The columns `commentAdmission` reads. `sync_paused_until` is not one: a
* rate-limit pause is not a switch-off, and recovery sends what it held back.
*/
const COMMENT_SYNC_INPUTS = {
	jira_installation: Object.keys(INSTALLATION_INPUTS),
	github_installation: Object.keys(INSTALLATION_INPUTS),
	jira_issue_sync_config: CONFIG_INPUTS,
	github_issue_sync_config: CONFIG_INPUTS
};

//#endregion
//#region ../shared/dist/schemas/page-load-keys.js
/**
* [issue:ENG-20352] Final review r4 F-413 — the `app_reload` keys every
* client sends, including one built before the update flow (a cached SPA
* across a deploy). The server REQUIRES these.
*/
const PAGE_LOAD_APP_RELOAD_REQUIRED_KEYS = [
	"at",
	"database_gone",
	"ago_ms"
];
/**
* [issue:ENG-20352] D5.3: the `app_reload` keys the update flow added: why
* the app reloaded, and which update trigger. The server ACCEPTS them but
* never requires them, so an old client that omits them still passes.
*/
const PAGE_LOAD_APP_RELOAD_OPTIONAL_KEYS = ["reason", "trigger"];
/** The `app_reload` keys THIS client build emits (its reporter test reads it). */
const PAGE_LOAD_APP_RELOAD_KEYS = [...PAGE_LOAD_APP_RELOAD_REQUIRED_KEYS, ...PAGE_LOAD_APP_RELOAD_OPTIONAL_KEYS];
/**
* [issue:ENG-20352] The `app_reload` keys the SERVER accepts: the required
* keys plus the optional ones (final review r4 F-413: the server's
* contract, built from the two lists the server's schema test splits on,
* never from the client's emitted list, so "every client key is accepted"
* is a real check: a key added to the client list alone fails it). No key
* is spelled twice (final review r3 F-307), it is frozen, so no importer can
* widen what the server's schema test compares against, and built through a
* `Set`, so it stays duplicate-free.
*/
const PAGE_LOAD_APP_RELOAD_ACCEPTED_KEYS = Object.freeze([...new Set([...PAGE_LOAD_APP_RELOAD_REQUIRED_KEYS, ...PAGE_LOAD_APP_RELOAD_OPTIONAL_KEYS])]);

//#endregion
//#region ../shared/dist/automation-flaky/classify-retry-pass.js
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, "g");

//#endregion
//#region ../shared/dist/automation-flaky/duration-stats.js
const MIN_DELTA_MS = Object.freeze({
	test: 2e3,
	suite: 1e4
});

//#endregion
//#region ../shared/dist/automation-flaky/source-currency.js
/** The stored value. Strict: an unknown key is malformed. */
const SourceCurrencySettingSchema = z.object({ days: z.number().int().min(1).max(365) }).strict();
const DAY_MS$1 = 1440 * 60 * 1e3;

//#endregion
//#region ../shared/dist/automation-flaky/count-window.js
const DAY_MS = 1440 * 60 * 1e3;

//#endregion
//#region ../shared/dist/schemas/memory-pressure-keys.js
/**
* [issue:ENG-20283] The keys of the client memory-pressure events, declared
* ONCE. The client reporter's test and the backend's strict schemas
* (`events.controller.ts`) both compare against these lists, so a key added
* or renamed on one side fails a test instead of 400ing every event in
* production. A leaf module: no imports.
*/
const MEMORY_SAMPLE_KEYS = [
	"heap_mb",
	"heap_limit_mb",
	"heap_precise",
	"max_heap_mb",
	"route",
	"gate_state",
	"visibility",
	"active_registry_rows",
	"page_age_ms",
	"session_id",
	"client_version",
	"counter_window_ms",
	"live_deltas_60s",
	"live_flushes_60s",
	"max_pending_live_flushes_60s",
	"table_bumps_60s",
	"issue_table_bumps_60s",
	"query_reruns_60s",
	"query_rerun_rows_60s",
	"query_results_changed_60s",
	"deserialize_calls_60s",
	"rows_cloned_60s",
	"top_cloned_entity",
	"top_cloned_entity_rows_60s",
	"live_cloned_arrays",
	"live_cloned_rows",
	"query_rerun_cells_60s",
	"largest_result_rows_60s",
	"top_queries",
	"long_tasks_60s",
	"long_task_ms_60s",
	"max_long_task_ms_60s"
];
/** `sync.memory_watermark`: a sample plus the watermark it crossed. */
const MEMORY_WATERMARK_KEYS = [
	...MEMORY_SAMPLE_KEYS,
	"threshold_mb",
	"heap_growth_mb",
	"sample_interval_ms"
];
/** `sync.memory_last_breath`: the previous load's last sample. */
const MEMORY_LAST_BREATH_KEYS = [
	...MEMORY_SAMPLE_KEYS,
	"age_ms",
	"ms_before_next_load",
	"was_discarded",
	"navigation_type"
];

//#endregion
//#region ../shared/dist/inbox/inbox-attention.js
/**
* [issue:ENG-5387] The closed set of DIRECTED reasons: the event named this
* person. Everything else reached them through a watch, a broadcast, or the
* system, and can wait.
*
* The server's `DIRECTED_REASONS` (`notification-types.ts`) IS this list; the
* audience invariant there rejects any reason in neither the directed nor the
* broadcast half, so a new directed reason is added here, deliberately.
*
* [issue:ENG-7564] `approval`: a join request names the admins who must decide.
* [issue:ENG-8169] `workspace_notice`: a notice to the workspace's owners and
* admins. `reminder` is declared ahead of its producer.
* [issue:ENG-9617] `proof_sent`: a member named this person when sending an
* issue's proof.
*/
const DIRECTED_REASONS = [
	"assign",
	"mention",
	"duplicate",
	"approval",
	"workspace_notice",
	"proof_sent",
	"reminder"
];
/**
* [issue:ENG-8169] Directed reasons that ask nothing of the reader. A workspace
* notice names its owners and admins, so it is directed, but it is only news:
* it is filed under Updates by name, ahead of the directed check.
* [issue:ENG-9617] `proof_sent` likewise: a teammate sharing work done on an
* issue is news about it (category `update`), not a request.
*/
const UPDATES_TAB_REASONS = ["workspace_notice", "proof_sent"];
/**
* The broadcast reason the "Needs attention" tab holds besides the directed
* ones: what the product itself tells the reader (first-run guidance).
*/
const ATTENTION_BROADCAST_REASONS = ["announcement"];
/** [issue:ENG-6864] Categories that need attention whatever their reason. */
const ATTENTION_CATEGORIES = ["decision"];
const INBOX_ATTENTION_RULE = {
	excludedReasons: UPDATES_TAB_REASONS,
	reasons: [...DIRECTED_REASONS, ...ATTENTION_BROADCAST_REASONS],
	categories: ATTENTION_CATEGORIES
};
const EXCLUDED_SET = new Set(INBOX_ATTENTION_RULE.excludedReasons);
const ATTENTION_REASON_SET = new Set(INBOX_ATTENTION_RULE.reasons);
const ATTENTION_CATEGORY_SET = new Set(INBOX_ATTENTION_RULE.categories);

//#endregion
export { CAPTURE_KINDS, MappingFileError, PayloadError, STREAM_JSON_RESULT_FILTER, STREAM_JSON_USER_LINE_SCRIPT, UX_FLOW_EVIDENCE_DIR_PLACEHOLDER, UX_FLOW_JUDGE_STEP_ID, appendRuleTag, bindingTierKey, compareRuleBlock, computeRuleContentHash, formatRuleBlock, formatRuleItemText, formatRuleTag, isSafePlacementPath, jsonEqual, mappingFileColumnOverrides, mergeMappingFileValues, mergeValueMaps, missingFiles, namedFiles, parseMappingFile, parsePayload, parseRuleTags, readUntaggedRule, redactCiLogTokens, redactCiLogWindow, scanListItems, shortRuleHash, stripAnsi, validatePayload };