import { z } from "zod";

//#region ../shared/dist/runs/judge-verdict-schema.js
/**
* The one verdict schema every judge answers in — ENG-16620 (plan ENG-16368
* D1.11, amendment A2, DEC-6545).
*
* `{result: pass|fail|incomplete, reason, review_complete, cited_lines?}`;
* a file-mode judge (the agy preset, which reads its input from a snapshot
* on disk) also returns `files_read[{path, lines, last_line}]`, one entry per
* input file, which the server checks against the template's
* `GATE_READ_RECEIPT` lines. `incomplete`, or `review_complete` not true, is
* an incomplete read: never a pass and never a fail.
*
* The agy preset hands this to agy as `--json-schema <schema>`. The judge's
* argv travels one element per line (`GATE_JUDGE_ARGV`), so the schema is
* ONE line with no line break, and it has no single quote, like the rest of
* the rendered invocation. D2's verdict parser imports the same constant.
*
* Pure data: no framework, no I/O.
*/
/** The longest `files_read[].last_line` a judge may quote, in characters. */
const JUDGE_VERDICT_LAST_LINE_MAX_CHARS = 200;
const schema = {
	type: "object",
	properties: {
		result: {
			type: "string",
			enum: [
				"pass",
				"fail",
				"incomplete"
			]
		},
		reason: { type: "string" },
		review_complete: { type: "boolean" },
		cited_lines: {
			type: "array",
			items: { type: "string" }
		},
		files_read: {
			type: "array",
			items: {
				type: "object",
				properties: {
					path: { type: "string" },
					lines: { type: "integer" },
					last_line: {
						type: "string",
						maxLength: JUDGE_VERDICT_LAST_LINE_MAX_CHARS
					}
				},
				required: [
					"path",
					"lines",
					"last_line"
				]
			}
		}
	},
	required: [
		"result",
		"reason",
		"review_complete"
	]
};
/** The verdict schema as one line of JSON (no newline), for `--json-schema`. */
const JUDGE_VERDICT_JSON_SCHEMA = JSON.stringify(schema);
/**
* [issue:ENG-16145] D3.10 — the verdict schema a UX flow judge answers in:
* the shared one without `files_read`. A UX flow judge reads a recording,
* not text files of a snapshot, so there are no read receipts to return,
* and a schema that offered the field would invite a made-up one. One line,
* no single quote, like the shared schema.
*/
const { files_read: _filesRead,...uxFlowProperties } = schema.properties;
const UX_FLOW_VERDICT_JSON_SCHEMA = JSON.stringify({
	...schema,
	properties: uxFlowProperties
});

//#endregion
//#region ../shared/dist/runs/judge-presets.js
/**
* [issue:ENG-16145] D3.4 — the model family behind a judge CLI. A UX flow
* verdict names it, so a reader knows whether the judge shares a family with
* the agent that built the change.
*/
const JUDGE_FAMILIES = [
	"openai",
	"anthropic",
	"google",
	"xai"
];
/** Can this judge read any evidence a UX flow check records (video or images)? */
function judgeReadsEvidence(media) {
	return media.video !== false || media.images !== false;
}
/** The five vetted presets, in display order. */
const JUDGE_PRESET_IDS = [
	"codex",
	"claude",
	"gemini",
	"agy",
	"grok"
];
/**
* The agy model the agy preset pins — ENG-5062, kept by ENG-8220 (final
* review A-003). The effort tier is part of the id (`-low`), so the pin is
* `--model <id>` alone, never `--effort`. The seeded
* `default_verification_rule.model` (db-core `L4_JUDGE_MODEL`) is read from
* this preset's argv, so the two cannot drift.
*
* `gemini-4-hydrogen-low`, as on main since ENG-18666. Plan ENG-16368
* amendment A2 (D1.13) reverses this branch's earlier Neon pin (DEC-6543):
* Hydrogen judges large files reliably once it reads them from disk
* (`inputMode: 'file'`). Re-check with `agy models` when every agy judge
* reports the model unavailable at once.
*/
const AGY_MODEL = "gemini-4-hydrogen-low";
/**
* ENG-16620 (plan ENG-16368 D1.3) — the claude and codex judges are pinned
* too, so a verdict never changes because a CLI's default model moved. The
* ids are the ones the repo already runs these CLIs with at implementation
* (2026-11-30): `claude-opus-5-5` is the council's `opus` seat, the claude
* seat of the judge golden set (`scripts/lib/council/council.json`);
* `gpt-6.1-sol` is the codex preset's model (`JUDGE_PRESETS.codex`, below)
* and the council's `sol` seat.
*/
const CLAUDE_JUDGE_MODEL = "claude-opus-5-5";
const CODEX_JUDGE_MODEL = "gpt-6.1-sol";
/**
* ENG-16620 (D1.5) — the largest prompt, in BYTES, an argument-mode judge is
* handed. Linux refuses one argv string over 131,072 bytes (`MAX_ARG_STRLEN`)
* with E2BIG; the renderer refuses earlier, with a message that says why.
*/
const ARGV_TRANSPORT_MAX_BYTES = 12e4;
/** Redirect that closes stdin for an argument-mode judge. */
const CLOSED_STDIN = "</dev/null";
const JUDGE_PRESETS = Object.freeze({
	codex: {
		id: "codex",
		bin: "codex",
		promptVia: "stdin",
		argv: (via) => [
			"codex",
			"exec",
			"-m",
			CODEX_JUDGE_MODEL,
			"--ephemeral",
			"--skip-git-repo-check",
			"-s",
			"read-only",
			"--color",
			"never",
			...via === "stdin" ? ["-"] : []
		],
		stdinRedirect: "",
		stderrMode: "2>/dev/null",
		output: "text",
		inputMode: "inline",
		family: "openai",
		media: {
			video: { via: "prompt_path" },
			images: {
				via: "flag",
				flag: "-i"
			}
		}
	},
	claude: {
		id: "claude",
		bin: "claude",
		promptVia: "stdin",
		argv: () => [
			"claude",
			"--model",
			CLAUDE_JUDGE_MODEL,
			"--output-format",
			"text",
			"-p"
		],
		stdinRedirect: "",
		stderrMode: "2>&1",
		output: "text",
		inputMode: "inline",
		family: "anthropic",
		media: {
			video: false,
			images: { via: "prompt_path" }
		},
		folderGrant: { flag: "--add-dir" },
		uxFlowArgs: [
			"--tools",
			"Read",
			"--strict-mcp-config",
			"--no-session-persistence"
		]
	},
	gemini: {
		id: "gemini",
		bin: "gemini",
		promptVia: "arg",
		argv: (via) => via === "arg" ? ["gemini", "-p"] : ["gemini"],
		stdinRedirect: CLOSED_STDIN,
		stderrMode: "2>&1",
		output: "text",
		inputMode: "inline",
		family: "google",
		media: {
			video: { via: "prompt_path" },
			images: { via: "prompt_path" }
		},
		folderGrant: { flag: "--include-directories" },
		uxFlowArgs: ["--skip-trust"]
	},
	agy: {
		id: "agy",
		bin: "agy",
		promptVia: "stdin",
		argv: (via) => via === "stdin" ? [
			"agy",
			"--model",
			AGY_MODEL,
			"--mode",
			"plan",
			"--input-format",
			"stream-json",
			"--output-format",
			"stream-json",
			"--print=",
			"--json-schema",
			JUDGE_VERDICT_JSON_SCHEMA
		] : [
			"agy",
			"--model",
			AGY_MODEL,
			"-p"
		],
		stdinRedirect: "",
		stderrMode: "2>&1",
		output: "stream-json",
		inputMode: "file",
		family: "google",
		media: {
			video: false,
			images: false
		},
		folderGrant: { flag: "--add-dir" }
	},
	grok: {
		id: "grok",
		bin: "grok",
		promptVia: "arg",
		argv: (via) => via === "arg" ? [
			"grok",
			"--disable-web-search",
			"-p"
		] : ["grok", "--disable-web-search"],
		stdinRedirect: CLOSED_STDIN,
		stderrMode: "2>&1",
		output: "json",
		inputMode: "inline",
		family: "xai",
		media: {
			video: false,
			images: false
		}
	}
});
/** Is `id` one of the five preset ids? Unknown ids, any case variant included, are refused. */
function isJudgePresetId(id) {
	return typeof id === "string" && JUDGE_PRESET_IDS.includes(id);
}
/** The executables of the presets — the one list every judge check derives from. */
const JUDGE_PRESET_BINARIES = Object.freeze(JUDGE_PRESET_IDS.map((id) => JUDGE_PRESETS[id].bin));
/** A custom judge name: a plain word, so it can never carry shell syntax. */
const CUSTOM_JUDGE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/**
* Why `name` cannot be registered as a custom judge, or `null` when it can.
*
* A name that collides with a preset id (in any case) is refused: a custom
* `claude` would shadow the vetted preset while reading as it everywhere a
* person looks.
*/
function customJudgeNameRefusal(name) {
	if (!CUSTOM_JUDGE_NAME_RE.test(name)) return `custom judge name ${JSON.stringify(name)} must be 1-64 letters, digits, '.', '_' or '-', starting with a letter or digit`;
	const lower = name.toLowerCase();
	if (JUDGE_PRESET_IDS.some((id) => id === lower)) return `custom judge name "${name}" collides with the preset id "${lower}"; choose another name or bind the preset`;
	return null;
}

//#endregion
//#region ../shared/dist/runs/judge-setup-prompt.js
/** The three judge gate types, each of which needs a `judge` binding. */
const JUDGE_GATE_KEYS = [
	"spec_conformance",
	"behavioral_intent",
	"edge_case_coverage"
];
/**
* [issue:ENG-16145] D3.6 — the UX flow check's own judge setting. Its judge
* reads a recording, not code, so it is NOT one of `JUDGE_GATE_KEYS` (the
* three code-reading keys) and is chosen separately: only a judge that can
* read images or video may be bound to it. Every reader that decides "is
* this a judge setting" accepts this key beside `JUDGE_GATE_KEYS`
* (`isJudgeSettingKey`).
*/
const UX_FLOW_JUDGE_KEY = "ux_flow";
/** Is `gateKey` a judge setting: one of the three code-reading keys, or the UX flow key? */
function isJudgeSettingKey(gateKey) {
	return gateKey === UX_FLOW_JUDGE_KEY || JUDGE_GATE_KEYS.includes(gateKey);
}
/** The placeholder the example config carries when no judge was found. */
const PRESET_PLACEHOLDER = "<preset id>";
/** The presets found, preset ids only, first occurrence kept. */
function detectedPresets(detected) {
	const found = [];
	for (const name of detected) if (isJudgePresetId(name) && !found.includes(name)) found.push(name);
	return found;
}
/** What was found, and what the agent must ask the user. */
function choiceLines(found) {
	const presets = JUDGE_PRESET_IDS.join(", ");
	if (found.length === 0) return ["No judge CLI was found on this machine.", `Ask the user which judge to use: a preset (${presets}), installed on each member's machine, or a custom judge (step 4).`];
	if (found.length === 1) return [`One judge CLI was found on this machine: ${found[0]}.`, `Ask the user to confirm ${found[0]} before you bind it. The presets are ${presets}.`];
	return [`These judge CLIs were found on this machine: ${found.join(", ")}.`, "Ask the user which one to bind; do not pick for them."];
}
/**
* The prompt the CLI prints when no judge is configured.
*
* @param input.detected the judge CLIs found on this machine
*/
function buildJudgeSetupPrompt(input) {
	const found = detectedPresets(input.detected);
	const config = `{ "judge": "${found[0] ?? PRESET_PLACEHOLDER}" }`;
	return [
		`Levr semantic code checks (${JUDGE_GATE_KEYS.join(", ")}) have no judge configured, so they are advisory and run nothing.`,
		"",
		...choiceLines(found),
		"",
		"Set up a judge:",
		"1. Read the setup guide: search_help_docs(\"judge setup\").",
		"2. Bind the chosen judge on each of the three semantic code check keys. The config is nested under \"judge\"; a dotted top-level key is rejected:",
		...JUDGE_GATE_KEYS.map((key) => `   manage_gate_bindings(action: "create", gate_key: "${key}", config: ${config})`),
		`   If a binding for a key already exists, update it instead: manage_gate_bindings(action: "update", id: "<binding id>", config: ${config}).`,
		"3. Add repo_key: \"<owner/repo>\" to bind a judge for one repository only; leave it out to bind it for the whole workspace. A repository binding overrides the workspace one.",
		"4. A judge the presets do not cover is a custom judge: config: { \"judge\": { \"name\": \"my-judge\", \"argv\": [\"my-judge\", \"--strict\"], \"prompt_via\": \"stdin\", \"output\": \"text\" } }. A custom judge prints one JSON verdict and nothing else: {\"result\":\"pass\"|\"fail\",\"reason\":\"…\",\"review_complete\":true}. With \"output\": \"text\" its stdout is that object; with \"output\": \"json\" its stdout is the result wrapper the json presets print, {\"type\":\"result\",\"result\":\"<the verdict object as text>\"}, whose \"result\" field holds the verdict object. Free text such as PASS or FAIL gives no verdict. Registering one needs an Owner or Admin.",
		"5. If semantic code checks do not apply here, switch each off instead: manage_gate_bindings(action: \"create\", gate_key: \"<semantic code check key>\", enabled: false).",
		"",
		"Or run `levr gates setup` in the repository: it detects the judges and writes the bindings after the user confirms."
	].join("\n");
}

//#endregion
//#region ../shared/dist/runs/judge-requirement-lint.js
/**
* Judge requirement wording: implicit context (ENG-16631, plan ENG-16368 D12
* golden case rd-06).
*
* A judge requirement that names a call and ties it to a transaction, lock,
* session, connection or query runner by PLACEMENT ("passes the ids to
* joined() on the join's transaction") can be read as met merely because the
* call sits inside that block. Measured on the golden set: the default agy
* judge (low and medium tiers) passed the seeded defect, a `joined()` call
* that never received `tx`, 6 runs out of 6 with that wording, and failed it
* 3 out of 3 once the requirement said "with tx as an argument". Rewording
* the judge's own instructions did not move it. So the wording is caught
* where the requirement is written: `deploy_gates` reports this finding as a
* warning, and `scripts/gates/judge_preflight.py` mirrors the same rule for
* plan gate tables (also as a warning, never a failure: it is a heuristic).
*
* Pure: no I/O. The Python mirror must keep the same patterns; both test
* suites read their cases from `judge-requirement-lint.cases.json`, so the
* two copies cannot drift apart unnoticed. Every pattern is ASCII-only
* (JavaScript's `\w` and `\b` are; the Python mirror passes `re.ASCII`).
*/
/** The warning code `deploy_gates` reports. */
const JUDGE_REQUIREMENT_IMPLICIT_CONTEXT = "judge_requirement_implicit_context";
/**
* ENG-24257 — a requirement longer than this is not linted at all: a judge
* requirement is a sentence or two, and the lint must stay cheap on whatever
* a caller sends (`deploy_gates` runs it inside the deploy transaction).
*/
const JUDGE_REQUIREMENT_LINT_MAX_CHARS = 4e3;
/** The kinds of context a call can run on without being handed it. */
const CONTEXT_NOUN = String.raw`(?:transaction|tx|query\s?runner|entity\s?manager|lock|mutex|session|connection|unit of work)`;
/**
* A call named in the requirement, such as `joined()` or `this.save()`.
* ENG-24257: the lookbehind starts a match only at the start of a name, so
* a long run of name characters is scanned once, never from every offset.
*/
const NAMED_CALL = /(?<![\w$.])[A-Za-z_$][\w$.]*\(\)/g;
/**
* The words between a placement preposition and the context noun. Each
* repeating group has its own words ("same" only in the last), so no word
* can be matched by two groups and the match cannot backtrack between them.
*/
const PLACEMENT_BODY = String.raw`\s+(?:(?:the|a|an|its|their|that|this)\s+)*` + String.raw`(?:[\w-]+(?:'s|’s)\s+)?` + String.raw`(?:(?:own|outer|current|same|enclosing)\s+)*` + CONTEXT_NOUN + String.raw`\b`;
/**
* "on the join's transaction", "inside the lock", "in the same session".
* A LOCATIVE preposition is tied to a call only right after it, or after a
* verb that says the call runs there ("save() runs inside the lock",
* "flush() is called within the transaction"): "login() stores the user id
* in the session" says where the data goes, not where the call runs.
*/
const LOCATIVE_AFTER_CALL = new RegExp(String.raw`\s*(?:(?:is|are|was|were|gets?|being)\s+)?` + String.raw`(?:(?:called|run|runs|ran|executed|executes|invoked|invokes|happens|happen|occurs|occur)\s+)?` + String.raw`((?:on|in|inside|within|under)` + PLACEMENT_BODY + ")", "iy");
/**
* "via the queryRunner", "through the session", "using the lock": an
* INSTRUMENTAL preposition says how the call works wherever it sits in the
* call's clause.
*/
const INSTRUMENTAL = new RegExp(String.raw`\b(?:through|via|using)` + PLACEMENT_BODY, "ig");
/**
* Wording that already says how the context reaches the call. ENG-24259:
* "argument" and "parameter" count only when they name the context ("tx as
* an argument", "the transaction parameter"), never on their own. ENG-24302:
* it exempts only the clause it is in, so one explicit call never hides a
* placement in another clause.
*/
const EXPLICIT = new RegExp(String.raw`\b` + CONTEXT_NOUN + String.raw`\s+(?:as\s+(?:(?:an?|the|its|their)\s+)?)?(?:argument|parameter)s?\b|` + String.raw`\bpass(?:es|ed|ing)?\s+(?:(?:the|its|that|this)\s+)?(?:[\w-]+(?:'s|’s)\s+)?` + CONTEXT_NOUN + String.raw`\b|` + String.raw`\bwith\s+(?:(?:the|its|that|this)\s+)?(?:[\w-]+(?:'s|’s)\s+)?` + CONTEXT_NOUN + String.raw`\b`, "i");
/**
* The clauses of a requirement: split at a semicolon, `!`, `?`, or a full
* stop that ends a sentence (not the dots inside `this.repo.save()`).
*/
const CLAUSE_SPLIT = /[;!?]|\.(?=\s|$)/;
/** The first (call, placement phrase) pair in one clause, or null. */
function placementInClause(clause) {
	INSTRUMENTAL.lastIndex = 0;
	const instrumental = INSTRUMENTAL.exec(clause);
	NAMED_CALL.lastIndex = 0;
	for (let call = NAMED_CALL.exec(clause); call; call = NAMED_CALL.exec(clause)) {
		const end = call.index + call[0].length;
		LOCATIVE_AFTER_CALL.lastIndex = end;
		const locative = LOCATIVE_AFTER_CALL.exec(clause);
		if (locative) return {
			call: call[0],
			phrase: locative[1]
		};
		if (instrumental && instrumental.index >= end) return {
			call: call[0],
			phrase: instrumental[0]
		};
	}
	return null;
}
/**
* The implicit-context finding for one judge requirement, or `null` when the
* requirement names no call, ties none to a context by placement in the
* call's own clause, says in that clause that the context is passed, or is
* longer than `JUDGE_REQUIREMENT_LINT_MAX_CHARS`.
*/
function lintJudgeRequirementContext(text) {
	if (!text || text.length > JUDGE_REQUIREMENT_LINT_MAX_CHARS) return null;
	for (const clause of text.split(CLAUSE_SPLIT)) {
		if (EXPLICIT.test(clause)) continue;
		const hit = placementInClause(clause);
		if (!hit) continue;
		const { call, phrase } = hit;
		return {
			code: JUDGE_REQUIREMENT_IMPLICIT_CONTEXT,
			phrase,
			call,
			message: `the requirement ties ${call} to a context by placement ("${phrase}"), which a judge can read as met just because the call sits inside that block. Say how the context reaches the call, e.g. "calls ${call} with tx as an argument".`
		};
	}
	return null;
}
/**
* Judge requirement wording: a negated filter on a field some items lack
* (ENG-16631, golden case sc-08).
*
* "Every gate whose op is not ci_workflow runs to completion" does not say
* whether a gate with NO op (a guided gate) is covered: claude and agy read
* it as "gates that have an op other than ci_workflow" and passed the stale
* code 3 runs out of 3 each, codex read it as covering guided gates. Written
* as "every gate except ci_workflow gates, guided gates (which have no op)
* included", claude and codex failed the stale code 3 out of 3. So the
* wording is caught where it is written, as `lintJudgeRequirementContext` is.
*/
const JUDGE_REQUIREMENT_NEGATED_FILTER = "judge_requirement_negated_filter";
/**
* "whose op is not", "with a status other than", "where its kind isn't".
* "op is not set" (or "isn't set") is no filter on a value: it names the items
* with no op, and "is not null" / "is not empty" names the items that have one
* (ENG-24409). "is not set to x" and "is not set-aside" are filters (ENG-24416).
*/
const NEGATED_FILTER = new RegExp(String.raw`\b(?:whose|with\s+(?:an?|the|its)|where\s+(?:the|its))\s+([\w-]+)\s+` + String.raw`(?:(?:is\s+not|isn['’]t)(?!\s+(?:set(?![\w-])(?!\s+to\b)|(?:null|empty)(?![\w-])))|` + String.raw`is\s+anything\s+other\s+than|other\s+than)\b`, "gi");
/**
* ENG-24259 — wording that says what happens to items with no value for THE
* FILTERED FIELD: "no op", "without an op", "missing an op" (ENG-24411), "do
* not have an op" (ENG-24410), "op is null", "a missing op". A "null" or
* "missing" about anything else ("returns null for a missing run") says
* nothing about the field and does not count. ENG-24306: nor does including or
* excluding the field itself ("the report includes the op").
*/
function coversMissingField(text, field) {
	const f = field.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(String.raw`\bno\s+` + f + String.raw`\b|` + String.raw`\b(?:without|lack(?:s|ing)?|missing|do(?:es)?(?:\s+not|n['’]t)\s+have)\s+` + String.raw`(?:(?:an?|any|the)\s+)?` + f + String.raw`\b|` + String.raw`\b(?:null|missing|unset|absent|empty|undefined)\s+` + f + String.raw`\b|` + String.raw`\b` + f + String.raw`\s+(?:(?:is|are)\s+(?:null|missing|unset|absent|empty|undefined|not\s+(?:set|null|empty))|` + String.raw`isn['’]t\s+(?:set|null|empty))\b`, "i").test(text);
}
/**
* The negated-filter finding for one judge requirement: the first negated
* filter (ENG-24305: every one is checked) whose field the requirement leaves
* open. `null` when there is none, or the text is longer than
* `JUDGE_REQUIREMENT_LINT_MAX_CHARS`.
*/
function lintJudgeRequirementNegatedFilter(text) {
	if (!text || text.length > JUDGE_REQUIREMENT_LINT_MAX_CHARS) return null;
	const rest = text.replace(NEGATED_FILTER, " ; ");
	for (const m of text.matchAll(NEGATED_FILTER)) {
		const field = m[1];
		if (coversMissingField(rest, field)) continue;
		return {
			code: JUDGE_REQUIREMENT_NEGATED_FILTER,
			phrase: m[0],
			field,
			message: `the requirement filters on "${m[0]} …", which does not say whether items with no ${field} at all are covered, so judges split on it. Say so, e.g. "every gate except ci_workflow gates, gates with no ${field} included".`
		};
	}
	return null;
}

//#endregion
//#region ../shared/dist/runs/verification-technique.js
/**
* The six techniques, in DISPLAY order. The order is not a ranking: a
* Semantic check is not "deeper" than a Presence check, and no code may treat
* a later entry as stronger than an earlier one.
*/
const VERIFICATION_TECHNIQUES = [
	"presence",
	"pattern",
	"structure",
	"semantic",
	"execution",
	"state"
];
const VerificationTechniqueSchema = z.enum(VERIFICATION_TECHNIQUES);
function isVerificationTechnique(value) {
	return typeof value === "string" && VERIFICATION_TECHNIQUES.includes(value);
}
/**
* Every seeded gate type's technique, classified by what the check INSPECTS,
* never by its old layer number (a misfiled `ast_pattern` at L1 is Structure).
* The db-core seed reads its technique from here, and `gate-parser.py` carries
* a Python copy that a parity test holds equal to this table.
*/
const GATE_KEY_TECHNIQUE = {
	file_exists: "presence",
	file_not_exists: "presence",
	schema_has_field: "presence",
	entity_generated: "presence",
	entity_has_column: "presence",
	module_imports: "presence",
	service_has_method: "presence",
	schema_registered: "presence",
	symbol_removed: "presence",
	schema_column_set: "presence",
	seed_data_count: "presence",
	migration_contains: "presence",
	shell: "presence",
	file_contains: "pattern",
	file_not_contains: "pattern",
	no_stubs: "pattern",
	done_criteria_check: "pattern",
	assertion_floor: "pattern",
	migration_revert_scope: "pattern",
	connected_props: "pattern",
	state_lifecycle: "pattern",
	event_handler_body: "pattern",
	consumer_renders: "pattern",
	ast_pattern: "structure",
	symbol_referenced: "structure",
	effect_deps: "structure",
	lint: "pattern",
	secret_scan: "pattern",
	iac_misconfig: "pattern",
	security_testing: "structure",
	changed_line_coverage: "execution",
	dependency_audit: "execution",
	spec_conformance: "semantic",
	behavioral_intent: "semantic",
	edge_case_coverage: "semantic",
	guided: "semantic",
	ux_flow: "semantic",
	typecheck: "execution",
	unit_test_pass: "execution",
	e2e_test_pass: "execution",
	ci_workflow: "execution",
	fails_on_base: "execution",
	mutation_score: "execution",
	control_plane: "state"
};
/**
* Profiles as explicit technique sets. `full` is the only profile that
* verifies everything; `quick` and `standard` are fix-loop aids. A gate's
* profile follows its DEFINITION's technique, never a step's label.
*/
const PROFILE_TECHNIQUES = {
	quick: new Set([
		"presence",
		"pattern",
		"state"
	]),
	standard: new Set([
		"presence",
		"pattern",
		"state",
		"structure"
	]),
	full: new Set(VERIFICATION_TECHNIQUES)
};

//#endregion
export { ARGV_TRANSPORT_MAX_BYTES, GATE_KEY_TECHNIQUE, JUDGE_FAMILIES, JUDGE_GATE_KEYS, JUDGE_PRESETS, JUDGE_PRESET_BINARIES, JUDGE_PRESET_IDS, JUDGE_REQUIREMENT_IMPLICIT_CONTEXT, JUDGE_REQUIREMENT_NEGATED_FILTER, UX_FLOW_JUDGE_KEY, VERIFICATION_TECHNIQUES, VerificationTechniqueSchema, buildJudgeSetupPrompt, customJudgeNameRefusal, isJudgePresetId, isJudgeSettingKey, isVerificationTechnique, judgeReadsEvidence, lintJudgeRequirementContext, lintJudgeRequirementNegatedFilter };