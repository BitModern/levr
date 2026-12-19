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

//#endregion
//#region ../shared/dist/runs/judge-presets.js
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
		inputMode: "inline"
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
		inputMode: "inline"
	},
	gemini: {
		id: "gemini",
		bin: "gemini",
		promptVia: "arg",
		argv: (via) => via === "arg" ? ["gemini", "-p"] : ["gemini"],
		stdinRedirect: CLOSED_STDIN,
		stderrMode: "2>&1",
		output: "text",
		inputMode: "inline"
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
		inputMode: "file"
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
		inputMode: "inline"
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
export { GATE_KEY_TECHNIQUE, JUDGE_PRESETS, JUDGE_PRESET_BINARIES, JUDGE_PRESET_IDS, VERIFICATION_TECHNIQUES, VerificationTechniqueSchema, customJudgeNameRefusal, isJudgePresetId, isVerificationTechnique };