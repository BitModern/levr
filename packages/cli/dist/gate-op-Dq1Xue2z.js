import { z } from "zod";

//#region ../shared/dist/runs/ci-workflow.js
/**
* A workflow file name in `.github/workflows`: no path, `.yml` or `.yaml`.
* A leading `-` would read as a flag to `gh workflow run`, so it is refused.
*/
const CI_WORKFLOW_NAME_PATTERN = /^[A-Za-z0-9._][A-Za-z0-9._-]*\.ya?ml$/;
/**
* A `workflow_dispatch` input key. GitHub allows letters, digits, `-` and
* `_`, in either case; a leading `-` would read as a flag, so it is refused.
*/
const CI_INPUT_KEY_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_-]*$/;
/**
* A full commit sha. The CLI matches it as a whole token of the run title, so
* an abbreviation is refused.
*/
const CI_SHA_PATTERN = /^[0-9a-f]{40}$/;
/**
* `owner/name`. This value comes back from the server and goes to
* `gh --repo`, so nothing but the two names and one slash is accepted.
*/
const CI_REPOSITORY_PATTERN = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
/**
* A branch or tag name for `gh workflow run --ref`. A leading `-` would read
* as a flag, so it is refused, as is anything outside the ref characters.
*/
const CI_REF_PATTERN = /^(?!-)[A-Za-z0-9._/-]+$/;
/** Input keys the CLI sets on every dispatch, so a binding may not. */
const RESERVED_CI_INPUT_KEYS = ["sha", "levr_gate"];
/**
* Whether `key` names a reserved input. GitHub Actions contexts are
* case-insensitive (`inputs.SHA` reads the same input as `inputs.sha`), so
* `SHA` or `Levr_Gate` would collide with the input the CLI sets and is
* refused too. `-` and `_` are distinct characters to GitHub (`levr-gate` and
* `levr_gate` are two inputs), so they are not folded together.
*/
function isReservedCiInputKey(key) {
	const folded = key.toLowerCase();
	return RESERVED_CI_INPUT_KEYS.includes(folded);
}
/**
* GitHub accepts at most 25 `workflow_dispatch` inputs, and the CLI sets
* `sha` and `levr_gate`. Past this cap every dispatch fails with HTTP 422
* after the claim is taken, so the binding is refused at write instead.
*/
const CI_MAX_BOUND_INPUTS = 23;
/**
* [issue:ENG-15931] The longest `log_tail` a `ci_run` job may carry, in
* characters. The server keeps only 4000 per job, so this is room to spare
* for the CLI's 8 KB byte budget and any reporter, while a report can no
* longer hand the masker megabytes of text.
*/
const CI_LOG_TAIL_MAX_CHARS = 65536;
const WorkflowNameSchema = z.string().regex(CI_WORKFLOW_NAME_PATTERN, "workflow must be a .yml or .yaml file name with no path");
const RequiredJobsSchema = z.array(z.string().min(1)).min(1, "required_jobs needs at least one job").refine((jobs) => new Set(jobs).size === jobs.length, "required_jobs must not repeat a job");
const InputsSchema = z.record(z.string(), z.string()).superRefine((inputs, ctx) => {
	const keys = Object.keys(inputs);
	for (const key of keys) {
		if (!CI_INPUT_KEY_PATTERN.test(key)) ctx.addIssue({
			code: z.ZodIssueCode.custom,
			message: `input key ${JSON.stringify(key)} must match ${CI_INPUT_KEY_PATTERN.source}`,
			path: [key]
		});
		if (isReservedCiInputKey(key)) ctx.addIssue({
			code: z.ZodIssueCode.custom,
			message: `input key ${key} is reserved: the CLI sets it on every dispatch`,
			path: [key]
		});
	}
	if (keys.length > CI_MAX_BOUND_INPUTS) ctx.addIssue({
		code: z.ZodIssueCode.custom,
		message: `at most ${CI_MAX_BOUND_INPUTS} inputs (GitHub allows 25 and the CLI sets sha and levr_gate); got ${keys.length}`
	});
});
/**
* `params.ci_workflow` on a gate binding. `inputs` may be left out, which
* means no inputs beyond the two the CLI sets.
*/
const CiWorkflowParamsSchema = z.object({
	workflow: WorkflowNameSchema,
	required_jobs: RequiredJobsSchema,
	inputs: InputsSchema.default({})
}).strict();
/**
* The op the server renders for a `ci_workflow` gate. The server does not know
* the developer's checkout, so it leaves `ref` and `sha` out and the CLI fills
* them from local git. `levr_gate` is the gates LINK id.
*/
const CiWorkflowOpSchema = z.object({
	op: z.literal("ci_workflow"),
	workflow: WorkflowNameSchema,
	issue_id: z.string().uuid(),
	levr_gate: z.string().uuid(),
	required_jobs: RequiredJobsSchema,
	inputs: InputsSchema,
	ref: z.string().regex(CI_REF_PATTERN, "ref is not a plain git ref").optional(),
	sha: z.string().regex(CI_SHA_PATTERN, "sha must be a full 40-hex commit sha").optional()
}).strict();
/**
* [issue:ENG-9957] True when `url` is the run's own page on github.com
* (`https://github.com/<repository>/actions/runs/<run_id>`, optionally with
* an `/attempts/<n>` suffix). GitHub names are case-insensitive, so the path
* is compared ignoring case. Any other scheme, host, credentials, port, query
* or fragment is refused.
*/
function isCiRunUrlOf(url, repository, runId) {
	let parsed;
	try {
		parsed = new URL(url);
	} catch {
		return false;
	}
	if (parsed.protocol !== "https:" || parsed.hostname !== "github.com" || parsed.port !== "" || parsed.username !== "" || parsed.password !== "" || parsed.search !== "" || parsed.hash !== "") return false;
	const base = `/${repository}/actions/runs/${runId}`.toLowerCase();
	const path = parsed.pathname.toLowerCase();
	if (!path.startsWith(base)) return false;
	const rest = path.slice(base.length);
	return rest === "" || /^\/attempts\/[0-9]+$/.test(rest);
}
/** What the CLI reports about one run, read from `gh run view`. */
const CiRunReportSchema = z.object({
	run_id: z.number().int().positive(),
	repository: z.string().regex(CI_REPOSITORY_PATTERN, "repository must be owner/name"),
	head_sha: z.string().regex(CI_SHA_PATTERN, "head_sha must be a full 40-hex commit sha"),
	run_url: z.string().url(),
	status: z.enum([
		"queued",
		"in_progress",
		"completed"
	]),
	conclusion: z.string().max(100).nullable().optional(),
	jobs: z.array(z.object({
		name: z.string().min(1),
		conclusion: z.string().nullable(),
		log_tail: z.string().max(CI_LOG_TAIL_MAX_CHARS).optional()
	}).strict())
}).strict().superRefine((report, ctx) => {
	if (!isCiRunUrlOf(report.run_url, report.repository, report.run_id)) ctx.addIssue({
		code: z.ZodIssueCode.custom,
		message: "run_url must be https://github.com/<repository>/actions/runs/<run_id>",
		path: ["run_url"]
	});
});

//#endregion
//#region ../shared/dist/runs/gate-pattern.js
/**
* POSIX ERE → JS `RegExp` translation for gate patterns (ENG-7246).
*
* Moved from the CLI's `gates inspect` builtins so the server and the seed
* specs read a pattern with the same parser the CLI runs: a pattern the CLI
* refuses is caught before it ships, not when a gate is verified.
*/
const POSIX_CLASSES = {
	alpha: "A-Za-z",
	digit: "0-9",
	alnum: "A-Za-z0-9",
	upper: "A-Z",
	lower: "a-z",
	space: " \\t\\n\\r\\f\\v",
	blank: " \\t",
	punct: "!-\\/:-@\\[-`{-~",
	xdigit: "0-9A-Fa-f",
	cntrl: "\\x00-\\x1f\\x7f",
	print: "\\x20-\\x7e",
	graph: "\\x21-\\x7e",
	word: "A-Za-z0-9_"
};
/**
* Translate a POSIX ERE (what `grep -E` read) into a JS `RegExp` source.
*
* Bracket classes become their JS ranges. Syntax that `grep` and JS read
* differently, and that has no faithful translation, is refused with a
* reason: GNU word anchors `\<` `\>`, buffer anchors, collating and
* equivalence classes, a backslash inside a bracket expression (literal to
* grep, an escape to JS), and a back-reference to a group that does not
* exist (an octal escape to JS). Refusing is the point: a `not_contains`
* whose pattern silently stopped matching is a false pass.
*/
function translatePosixEre(pattern) {
	let out = "";
	let groups = 0;
	for (let i = 0; i < pattern.length; i++) if (pattern[i] === "\\") i += 1;
	else if (pattern[i] === "(" && pattern[i + 1] !== "?") groups += 1;
	for (let i = 0; i < pattern.length; i++) {
		const ch = pattern[i] ?? "";
		if (ch === "\\") {
			const next = pattern[i + 1];
			if (next === void 0) return { error: "pattern ends with a backslash" };
			if (next === "<" || next === ">") return { error: `\\${next} is a GNU word anchor with no JS equivalent; use \\b` };
			if (next === "`" || next === "'") return { error: `\\${next} is a GNU buffer anchor; use ^ or $` };
			if (/[1-9]/.test(next) && Number(next) > groups) return { error: `back-reference \\${next} names a group the pattern does not have` };
			out += ch + next;
			i += 1;
			continue;
		}
		if (ch !== "[") {
			out += ch;
			continue;
		}
		let j = i + 1;
		let body = "";
		if (pattern[j] === "^") {
			body += "^";
			j += 1;
		}
		if (pattern[j] === "]") {
			body += "\\]";
			j += 1;
		}
		let closed = false;
		while (j < pattern.length) {
			const c = pattern[j] ?? "";
			if (c === "]") {
				closed = true;
				break;
			}
			if (c === "[" && (pattern[j + 1] === ":" || pattern[j + 1] === "=" || pattern[j + 1] === ".")) {
				const kind = pattern[j + 1];
				const end = pattern.indexOf(`${kind}]`, j + 2);
				if (end === -1) return { error: `unterminated [${kind} in a bracket expression` };
				const name = pattern.slice(j + 2, end);
				if (kind !== ":") return { error: `[${kind}${name}${kind}] has no JS equivalent` };
				const range = POSIX_CLASSES[name];
				if (range === void 0) return { error: `unknown class [:${name}:]` };
				body += range;
				j = end + 2;
				continue;
			}
			if (c === "\\") return { error: "a backslash inside [...] is literal to grep and an escape to JS; use a POSIX class or move it outside the brackets" };
			if (c === "[") body += "\\[";
			else body += c;
			j += 1;
		}
		if (!closed) return { error: "unterminated bracket expression" };
		out += `[${body}]`;
		i = j;
	}
	return out;
}

//#endregion
//#region ../shared/dist/runs/gate-op.js
const GATE_OP_CONTRACT_VERSION = 1;
const REPO_RELATIVE = "path must be repo-relative and must not contain ..";
/** Repo-relative, no `..` segment, not absolute, not home-relative. */
function isRepoRelative(value) {
	if (value.length === 0 || value.includes("\0")) return false;
	if (value.startsWith("/") || value.startsWith("~") || /^[A-Za-z]:[\\/]/.test(value)) return false;
	return !value.split(/[\\/]/).includes("..");
}
const RepoRelativeCwd = z.string().refine(isRepoRelative, REPO_RELATIVE);
const RepoRelativePath = z.string().refine(isRepoRelative, REPO_RELATIVE);
const SandboxProfileSchema = z.object({
	network_hosts: z.array(z.string()),
	ports: z.array(z.number().int().nonnegative()),
	read_paths: z.array(z.string()),
	write_paths: z.array(z.string()),
	env_allow: z.array(z.string()),
	loopback: z.boolean(),
	unsandboxed_on: z.array(z.enum(["linux", "wsl2"])).optional(),
	unsandboxed_reason: z.string().optional()
});
const InspectPathParams = z.object({
	path: RepoRelativePath,
	glob: z.boolean().optional()
}).strict();
const ContainsParams = z.object({
	path: RepoRelativePath,
	glob: z.boolean().optional(),
	pattern: z.string().optional(),
	keywords: z.array(z.string()).optional(),
	literal: z.boolean().optional()
}).strict().superRefine((params, ctx) => {
	const hasPattern = params.pattern != null && params.pattern.length > 0;
	const hasKeywords = (params.keywords?.length ?? 0) > 0;
	if (!hasPattern && !hasKeywords) ctx.addIssue({
		code: z.ZodIssueCode.custom,
		message: "contains needs a pattern or keywords"
	});
});
const DoneCriteriaParams = z.object({
	path: RepoRelativePath,
	glob: z.boolean().optional(),
	requirements: z.array(z.union([z.string(), z.object({
		pattern: z.string(),
		label: z.string().optional()
	}).strict()])).nonempty()
}).strict();
const JsonHasKeyParams = z.object({
	path: RepoRelativePath,
	glob: z.boolean().optional(),
	key: z.string().min(1),
	object: z.string().min(1).optional()
}).strict();
const SpecColumnsParams = z.object({
	path: RepoRelativePath,
	glob: z.boolean().optional(),
	required_columns: z.union([z.string().min(1), z.array(z.string()).nonempty()])
}).strict();
const ArgvOpSchema = z.object({
	op: z.literal("argv"),
	cwd: RepoRelativeCwd,
	argv: z.array(z.string()).nonempty()
}).strict();
const InspectOpSchema = z.discriminatedUnion("check", [
	z.object({
		op: z.literal("inspect"),
		check: z.literal("exists"),
		params: InspectPathParams
	}).strict(),
	z.object({
		op: z.literal("inspect"),
		check: z.literal("not_exists"),
		params: InspectPathParams
	}).strict(),
	z.object({
		op: z.literal("inspect"),
		check: z.literal("contains"),
		params: ContainsParams
	}).strict(),
	z.object({
		op: z.literal("inspect"),
		check: z.literal("not_contains"),
		params: ContainsParams
	}).strict(),
	z.object({
		op: z.literal("inspect"),
		check: z.literal("done_criteria"),
		params: DoneCriteriaParams
	}).strict(),
	z.object({
		op: z.literal("inspect"),
		check: z.literal("json_has_key"),
		params: JsonHasKeyParams
	}).strict(),
	z.object({
		op: z.literal("inspect"),
		check: z.literal("spec_columns"),
		params: SpecColumnsParams
	}).strict(),
	z.object({
		op: z.literal("inspect"),
		check: z.literal("migration_down_scope"),
		params: InspectPathParams
	}).strict()
]);
const JudgeOpSchema = z.object({
	op: z.literal("judge"),
	path: RepoRelativePath,
	rubric: z.string(),
	output_schema: z.string(),
	judge_prompt: z.string(),
	model: z.string().min(1),
	runner: z.literal("agy"),
	max_input_bytes: z.number().int().positive()
}).strict();
const GateOpSchema = z.union([
	ArgvOpSchema,
	InspectOpSchema,
	JudgeOpSchema,
	CiWorkflowOpSchema
]);
const AuthoringSourceSchema = z.object({
	kind: z.enum(["binding", "definition"]),
	id: z.string().uuid(),
	workspace_id: z.string().uuid()
}).strict();
/**
* fail_closed: both `op` and `legacy_command`, or neither, is refused.
* A legacy carrier also keeps its authored `legacy_template` when the
* converter could not turn the template into argv.
*/
const GateOpEnvelopeSchema = z.object({
	contract_version: z.literal(GATE_OP_CONTRACT_VERSION),
	op: GateOpSchema.optional(),
	legacy_command: z.string().min(1).optional(),
	legacy_template: z.string().optional(),
	link_id: z.string().uuid(),
	step_id: z.string().optional(),
	rule_hash: z.string().optional(),
	expected: z.string(),
	provenance: z.enum([
		"seeded",
		"binding",
		"workspace_template",
		"legacy",
		"replicated"
	]),
	authored_digest: z.string().min(1),
	content_digest: z.string().min(1),
	authoring_source: AuthoringSourceSchema.optional(),
	approval: z.enum([
		"server_approved",
		"confirm",
		"denied"
	]),
	approval_basis: z.enum([
		"kind",
		"default_list",
		"workspace_list"
	]).optional(),
	matched_pattern: z.string().optional(),
	suggested_pattern: z.string().optional(),
	sandbox: z.object({
		mode: z.enum(["on", "off-by-gate"]),
		profile: SandboxProfileSchema
	}).strict(),
	untested: z.boolean().optional(),
	display: z.object({
		posix: z.string(),
		powershell: z.string()
	}).strict()
}).strict().superRefine((value, ctx) => {
	if (value.op !== void 0 === (value.legacy_command !== void 0)) ctx.addIssue({
		code: z.ZodIssueCode.custom,
		message: "fail_closed: envelope must carry exactly one of op and legacy_command"
	});
});

//#endregion
export { CI_REF_PATTERN, CI_REPOSITORY_PATTERN, CI_SHA_PATTERN, CiWorkflowOpSchema, CiWorkflowParamsSchema, GateOpSchema, translatePosixEre };