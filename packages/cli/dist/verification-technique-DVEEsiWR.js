import { z } from "zod";

//#region ../shared/dist/runs/judge-presets.js
/**
* The judge registry — ENG-8219 (plan ENG-8199 D1).
*
* An L4 semantic gate's verdict is what a judge CLI says. Which CLIs count as
* judges used to live in three hand-kept lists (the verdict parser's regex,
* the command validator's allowlist and technique inference), and they drifted:
* grok was missing from one (ENG-7698), claude from all three. Every one of
* them is now derived from `JUDGE_PRESETS`, so a preset added here is a judge
* everywhere at once.
*
* A workspace may also register a CUSTOM judge. It is recognised by the
* provenance the gate resolver stamps on the step it rendered
* (`judge_provenance` on `RawGateStepResult`), never by joining this list, so
* `isJudgeBinary` takes the registered names as an argument.
*
* Pure data and predicates: no framework, no I/O.
*/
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
* review A-003). agy bakes the effort tier INTO the id and rejects
* `--effort` with a suffixed id, so the pin is `--model <id>` alone. The
* seeded `default_verification_rule.model` (db-core `L4_JUDGE_MODEL`) is read
* from this preset's argv, so the two cannot drift.
*
* ENG-18666: `gemini-3.8-flash-low` left agy's roster when Gemini 4 shipped,
* and every agy-judged gate failed with "model … is not recognized". Hydrogen
* is Gemini 4's fast tier, the successor to Flash; at `-low` it judged a
* 30 KB prompt in ~6s, well inside `l4-judge.sh`'s 22s budget (Neon low took
* ~10s). Re-check against `agy models` when every judge gate fails at once.
*/
const AGY_MODEL = "gemini-4-hydrogen-low";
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
		output: "text"
	},
	claude: {
		id: "claude",
		bin: "claude",
		promptVia: "arg",
		argv: () => [
			"claude",
			"--output-format",
			"text",
			"-p"
		],
		stdinRedirect: CLOSED_STDIN,
		stderrMode: "2>&1",
		output: "text"
	},
	gemini: {
		id: "gemini",
		bin: "gemini",
		promptVia: "arg",
		argv: (via) => via === "arg" ? ["gemini", "-p"] : ["gemini"],
		stdinRedirect: CLOSED_STDIN,
		stderrMode: "2>&1",
		output: "text"
	},
	agy: {
		id: "agy",
		bin: "agy",
		promptVia: "arg",
		argv: () => [
			"agy",
			"--model",
			AGY_MODEL,
			"-p"
		],
		stdinRedirect: CLOSED_STDIN,
		stderrMode: "2>&1",
		output: "text"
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
		output: "json"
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