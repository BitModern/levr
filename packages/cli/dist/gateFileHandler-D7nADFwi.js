import "./gate-op-Dq1Xue2z.js";
import { issueGateVerificationDeployGatesV1 } from "./dist-B7I1oxhj.js";
import "./dist-ChV3JDIf.js";
import { isVerificationTechnique } from "./verification-technique-wC5Gsr1w.js";
import { safeText } from "./safe-text-DpU-OkwH.js";
import { FileExistsError, GATE_FILE_DELIVERABLE_RE, GATE_FILE_ISSUE_RE, GATE_FILE_SCHEMA_ID, GATE_ID_RE, REQUIRED_TECHNIQUES, addGate, editGate, gateFileJsonSchema, gateFileLocator, gateNameKey, judgePreflight, lintGateWording, lintReachability, parseGateFile, parseGateFileForEdit, parseLegacyGateTables, readPlanTouches, removeGate, renderGateFileMarkdown, resolveIssuePlaceholders, stringifyGateFile, validateGateFile, writeFileAtomic, writeFileExclusive } from "./gate-file-io-BBN6MhW2.js";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { isMap, isScalar } from "yaml";

//#region src/commands/gates/gateFileHandler.ts
/**
* The techniques `--require-techniques` asks for: the Tactician's floor,
* `REQUIRED_TECHNIQUES` in the shared lint (the merged gate-parser.py's set:
* semantic is recommended, not required; state is checked by its own gate).
*/
const REQUIRED_TECHNIQUES$1 = REQUIRED_TECHNIQUES;
function out(ctx, line) {
	ctx.process.stdout.write(`${line}\n`);
}
function err(ctx, line) {
	ctx.process.stderr.write(`${line}\n`);
}
function fail(ctx, line) {
	if (line !== void 0) err(ctx, line);
	ctx.process.exitCode = 1;
}
function errorMessage(error) {
	return error instanceof Error ? error.message : String(error);
}
/** `file:line:col message`, or `file: message` when the position is unknown. */
function cite(file, d) {
	return d.line !== void 0 ? `${file}:${d.line}:${d.column ?? 1} ${d.message}` : `${file}: ${d.message}`;
}
function readText(ctx, file) {
	try {
		return readFileSync(file, "utf8");
	} catch (error) {
		fail(ctx, `${file}: cannot be read (${errorMessage(error)})`);
		return null;
	}
}
/**
* [issue:ENG-22455] For edit and remove: also accepts a file whose YAML is
* sound but whose fields fail the schema (a mistyped technique), so the
* command can fix the field the error names. The edit helpers parse and
* validate the result before anything is written.
*/
function loadGateFileForEdit(ctx, file) {
	const text$1 = readText(ctx, file);
	if (text$1 === null) return null;
	const parsed = parseGateFileForEdit(text$1);
	if (parsed.ok) return { doc: parsed.doc };
	for (const e of parsed.errors) err(ctx, cite(file, e));
	fail(ctx);
	return null;
}
/** Read and parse a gate file; every error is cited and the exit code set. */
function loadGateFile(ctx, file) {
	const text$1 = readText(ctx, file);
	if (text$1 === null) return null;
	const parsed = parseGateFile(text$1);
	if (!parsed.ok) {
		for (const e of parsed.errors) err(ctx, cite(file, e));
		fail(ctx);
		return null;
	}
	return {
		text: text$1,
		file: parsed.file,
		doc: parsed.doc
	};
}
/**
* The checkout a gate's repo-relative paths are read against: the nearest
* directory at or above `start` that holds `.git`, else `start` itself.
*/
function checkoutRoot(start) {
	let dir = path.resolve(start);
	for (;;) {
		if (existsSync(path.join(dir, ".git"))) return dir;
		const parent = path.dirname(dir);
		if (parent === dir) return path.resolve(start);
		dir = parent;
	}
}
/**
* Run `judgePreflight` and `lintGateWording` on one parsed file and print
* every finding: a blocking error, an error the soft fail still reports
* without blocking (until ENG-18752 removes it), or a warning. `where` names
* the finding's place (`file:line:col`, or a plan and deliverable). True when
* any finding blocks.
*/
async function lintFile(ctx, file, where, root, futureInputs, reach) {
	const { nodeJudgeInputResolver } = await import("./plan-bundle-CBt_C0kn.js");
	const findings = [
		...judgePreflight(file, {
			resolveInput: nodeJudgeInputResolver(root),
			...futureInputs ? { futureInputs } : {}
		}),
		...lintGateWording(file),
		...reach ? lintReachability(file, reach) : []
	];
	for (const f of findings) {
		const label = f.severity === "warning" ? "warning" : f.blocking ? "error" : "error (reported, not yet blocking)";
		const check = f.rule.startsWith("judge_requirement_") ? "wording lint" : f.rule.startsWith("judge_") ? "judge preflight" : "gate lint";
		err(ctx, safeText(`${label}: ${where(f)} ${check}: gate '${f.gate}' [${f.rule}] ${f.message}`));
	}
	return findings.some((f) => f.blocking);
}
/** `file:line:col` for a finding in a gate file read from disk. */
function citeFinding(name, file) {
	const locate = gateFileLocator(file);
	return (f) => {
		const at = locate?.(f.path);
		return at ? `${name}:${at.line}:${at.column}` : name;
	};
}
/** Write an edit's result atomically, or cite its errors. */
function writeEdit(ctx, file, result, done) {
	if (!result.ok) {
		for (const e of result.errors) err(ctx, cite(file, e));
		fail(ctx);
		return;
	}
	try {
		writeFileAtomic(file, result.text);
	} catch (error) {
		fail(ctx, `${file}: not written (${errorMessage(error)})`);
		return;
	}
	out(ctx, done);
	ctx.process.exitCode = 0;
}
/** A v1 skeleton. Never replaces an existing file, whatever is passed. */
function initGateFile(flags, file) {
	if (flags.issue !== void 0 && !GATE_FILE_ISSUE_RE.test(flags.issue)) {
		fail(this, `--issue ${flags.issue}: an identifier (ENG-123) or a UUID`);
		return;
	}
	if (flags.deliverable !== void 0 && !GATE_FILE_DELIVERABLE_RE.test(flags.deliverable)) {
		fail(this, `--deliverable ${flags.deliverable}: D<n> (D3, D7a)`);
		return;
	}
	const lines = [`# yaml-language-server: $schema=${GATE_FILE_SCHEMA_ID}`, "version: 1"];
	if (flags.issue !== void 0) lines.push(`issue: ${flags.issue}`);
	if (flags.deliverable !== void 0) lines.push(`deliverable: ${flags.deliverable}`);
	lines.push("gates: []", "");
	try {
		writeFileExclusive(file, lines.join("\n"));
	} catch (error) {
		if (error instanceof FileExistsError) {
			fail(this, `${file} already exists; init never replaces a file (edit it with levr gates add / edit / remove)`);
			return;
		}
		fail(this, `${file}: not written (${errorMessage(error)})`);
		return;
	}
	out(this, `wrote ${file}`);
	this.process.exitCode = 0;
}
/**
* `set-issue`: set or replace the file-level `issue` through the document
* API (comments and key order kept; a new key goes right after `version`),
* re-validate, and write atomically.
*/
function setGateFileIssue(flags, ...files) {
	if (!GATE_FILE_ISSUE_RE.test(flags.issue)) {
		fail(this, `--issue ${flags.issue}: an identifier (ENG-123) or a UUID`);
		return;
	}
	if (files.length === 0) {
		fail(this, "set-issue needs at least one gate file");
		return;
	}
	let failed = false;
	for (const file of files) {
		const loaded = loadGateFile(this, file);
		if (!loaded) {
			failed = true;
			continue;
		}
		const doc = loaded.doc.clone();
		const root = doc.contents;
		if (!isMap(root)) {
			failed = true;
			err(this, `${file}: the gate file root is not a mapping`);
			continue;
		}
		const current = root.get("issue", true);
		if (isScalar(current)) current.value = flags.issue;
		else {
			const pair = doc.createPair("issue", flags.issue);
			const at = root.items.findIndex((p) => isScalar(p.key) && p.key.value === "version");
			root.items.splice(at + 1, 0, pair);
		}
		const text$1 = doc.toString();
		const reparsed = parseGateFile(text$1);
		const errors = reparsed.ok ? validateGateFile(reparsed.file) : reparsed.errors;
		if (errors.length > 0) {
			failed = true;
			for (const e of errors) err(this, cite(file, e));
			continue;
		}
		try {
			writeFileAtomic(file, text$1);
			out(this, `${file}: issue ${flags.issue}`);
		} catch (error) {
			failed = true;
			err(this, `${file}: not written (${errorMessage(error)})`);
		}
	}
	this.process.exitCode = failed ? 1 : 0;
}
/**
* [issue:ENG-22455] The tier the remedy's row is at, or `undefined` when a
* `set` there is not known to be safe. `levr gates bindings set` REPLACES
* the stored row, so it is offered only when the server read that row
* (`binding_state` `none` or `exists`, review ENG-23169) and named its tier
* (`repo_key`, as the row is stored, review ENG-23171). A scope or row the
* server could not read, or a server that does not say, gets
* `levr gates setup` alone: never a `set` that could overwrite an existing
* row with an example config, or fall back to the workspace-wide binding
* (review F-006, ENG-23115).
*/
function remedyTier(remedy) {
	if (remedy.binding_state !== "none" && remedy.binding_state !== "exists") return;
	if (remedy.repo_key === null) return { repo: null };
	if (typeof remedy.repo_key === "string" && remedy.repo_key) return { repo: remedy.repo_key };
}
/**
* [issue:ENG-22455] The `levr gates bindings set` for a remedy: its gate
* key and config, single-quoted for the shell, and the repository its row
* is at (`remedyTier`), escaped for the terminal (`safeText`). The scope
* never carries a path (deploy resolves with none), so neither does the
* command. Null when the server sent no gate key or no config, or the
* row's tier or state is not known: then only `levr gates setup` is
* offered.
*/
function bindingsSetCommand(remedy) {
	const config = remedy.configure?.args?.config;
	if (!remedy.gate_key || config === void 0) return null;
	if (remedy.binding_state !== "none") return null;
	const tier = remedyTier(remedy);
	if (!tier) return null;
	const quote = (v) => `'${v.replace(/'/g, `'\\''`)}'`;
	return safeText(`levr gates bindings set ${remedy.gate_key} ${quote(JSON.stringify(config))}` + (tier.repo ? ` --repo-key ${quote(tier.repo)}` : ""));
}
/**
* [issue:ENG-22455] review ENG-23232: the dotted paths in a remedy config
* that hold a placeholder to fill in (`<command to run>`): the slot names,
* never a value.
*/
function placeholderSlots(config, path$1 = "") {
	if (typeof config === "string") return /<[^<>]+>/.test(config) ? [path$1] : [];
	if (config === null || typeof config !== "object") return [];
	if (Array.isArray(config)) return config.some((v) => placeholderSlots(v).length > 0) ? [path$1] : [];
	return Object.entries(config).flatMap(([k, v]) => placeholderSlots(v, path$1 ? `${path$1}.${k}` : k));
}
/**
* [issue:ENG-22455] review ENG-23232: the fix for a gate whose binding is
* stored (`exists`) but lacks the command: which slots to fill and where
* to see the stored binding, never its config values. Null when the
* row's tier is not known (then `levr gates setup` alone).
*/
function storedRowFix(remedy) {
	if (remedy.binding_state !== "exists" || !remedy.gate_key) return null;
	const tier = remedyTier(remedy);
	if (!tier) return null;
	const slots = placeholderSlots(remedy.configure?.args?.config);
	return safeText(`add ${slots.length > 0 ? slots.join(", ") : "the command it is missing"} to ${tier.repo ? `the ${remedy.gate_key} binding stored for ${tier.repo}` : `the workspace-wide ${remedy.gate_key} binding`} (\`levr gates bindings export\` shows it; \`levr gates bindings set\` replaces it)`);
}
/**
* Where a person learns to bind a gate's command slots: the public docs
* site (`doc.levr.one`, the help-docs deploy), which serves each help
* page at its slug with no `/help` prefix.
*/
const BINDING_HELP_URL = "https://doc.levr.one/gates/gate-workflow#binding-your-toolchain";
/**
* One server message as printed lines: the first after `head: `, each later
* line of a multi-line message (a per-gate list) on its own line, indented.
* Every line is escaped on its own (`safeText`), so a newline is a line
* break, never a literal `\u000a` (PR #5036 review).
*/
function messageLines(head, message) {
	const [first = "", ...rest] = message.split(/\r?\n/);
	return [`${head}: ${safeText(first)}`, ...rest.filter((line) => line.trim() !== "").map((line) => `  ${safeText(line.trim())}`)];
}
/**
* The server's own words for a failed call: `HTTP 409: message`, escaped
* (`safeText`, review ENG-23167).
*/
function refusalLines(error, status) {
	const prefix = status !== void 0 ? `HTTP ${status}` : "request refused";
	if (typeof error === "string") return messageLines(prefix, error);
	if (!error || typeof error !== "object") return [prefix];
	const e = error;
	const code = typeof e.statusCode === "number" ? `HTTP ${e.statusCode}` : prefix;
	const messages = Array.isArray(e.message) ? e.message.map(String) : typeof e.message === "string" ? [e.message] : typeof e.error === "string" ? [e.error] : [];
	return messages.length > 0 ? messages.flatMap((m) => messageLines(code, m)) : [code];
}
/** `refusalLines` as printed: `refused ` before each head line, not before its indented continuation lines. */
function refusedLines(error, status) {
	return refusalLines(error, status).map((line) => line.startsWith("  ") ? line : `refused ${line}`);
}
/** A row's gate name, escaped. */
function rowName(row) {
	return safeText(row.test_name ?? row.name ?? "(unnamed)");
}
/** ` (<deliverable>)` when the row names one, escaped; else nothing. */
function inDeliverable(row) {
	return row.deliverable ? ` (${safeText(row.deliverable)})` : "";
}
/** Any server value as one escaped line: a string as is, else its JSON. */
/** An expectation warning or advisory as one line, never raw JSON. */
function noteLine(note) {
	if (typeof note !== "object" || note === null) return text(note);
	const n = note;
	if (n.message === void 0) return text(note);
	const where = n.test_name ? `${text(n.test_name)}${n.deliverable ? ` (${text(n.deliverable)})` : ""}` : n.deliverable ? text(n.deliverable) : "";
	return `${where ? `${where}: ` : ""}${text(n.message)}${n.code ? ` [${text(n.code)}]` : ""}`;
}
function text(value) {
	return safeText(typeof value === "string" ? value : JSON.stringify(value) ?? "");
}
/** An optional server string, escaped, or `fallback` when absent. */
function textOr(value, fallback) {
	return value === void 0 ? fallback : text(value);
}
/**
* The exit rule on the REST result (review R1 C8, C28): 0 only when no row
* was skipped and `committed` is true for a real deploy, false for a dry
* run. Warnings and unconfigured rows never fail it.
*/
function deployExitCode(result, dryRun) {
	if ((result.skipped_rows ?? []).length > 0) return 1;
	if (typeof result.committed !== "boolean") return 1;
	return result.committed === !dryRun ? 0 : 1;
}
/** The compact result: counts, warnings, refusals, deferred and revoked changes. */
function printResult(ctx, result, dryRun) {
	const head = dryRun ? "dry run (nothing written):" : result.committed === true ? "deployed:" : "not committed:";
	const removed = result.removed_rows ?? [];
	const policies = result.policies_changed ?? [];
	out(ctx, `${head} created ${result.tests_created ?? 0}, updated in place ${result.tests_updated_in_place ?? 0}, unchanged ${result.tests_unchanged ?? 0}, reused ${result.tests_reused ?? 0}, links created ${result.links_created ?? 0}, policy changed ${policies.length}, removed ${removed.length}`);
	const perIssue = Object.entries(result.tests_by_deliverable ?? {});
	if (perIssue.length > 1) for (const [issue, gates] of perIssue) out(ctx, `  ${text(issue)}: ${gates} ${gates === 1 ? "gate" : "gates"}, links created ${result.links_by_deliverable?.[issue] ?? 0}`);
	for (const p of policies) out(ctx, `policy changed ${textOr(p.gate, "(unnamed)")}${inDeliverable(p)}: ${textOr(p.from, "?")} -> ${textOr(p.to, "?")}${p.advisory_reason ? ` (${text(p.advisory_reason)})` : ""}`);
	for (const row of removed) out(ctx, `removed ${rowName(row)}${inDeliverable(row)}`);
	for (const row of result.undeclared_gates ?? []) out(ctx, `undeclared (kept; --sync would remove it) ${rowName(row)}${inDeliverable(row)}`);
	for (const row of result.validation_warnings ?? []) out(ctx, `warning ${rowName(row)}: expected ${textOr(row.expected, "?")}, got ${textOr(row.actual, "?")}`);
	for (const w of result.expectation_warnings ?? []) out(ctx, `warning ${noteLine(w)}`);
	for (const a of result.advisories ?? []) out(ctx, `advice ${noteLine(a)}`);
	for (const k of result.names_kept ?? []) out(ctx, `name kept ${textOr(k.kept_name, "(unnamed)")}${inDeliverable(k)}: declared as ${textOr(k.declared_name, "?")}, but another issue shares its test; pass --rename-reused to rename it everywhere`);
	for (const w of result.integrity_warnings ?? []) out(ctx, `warning ${text(w)}`);
	for (const row of result.unconfigured_rows ?? []) {
		out(ctx, `warning ${rowName(row)}: ${textOr(row.warning, "unconfigured")}`);
		const remedies = row.remedies ?? (row.remedy ? [row.remedy] : []);
		for (const remedy of remedies) {
			const setup = textOr(remedy.cli?.command, "levr gates setup");
			const set = bindingsSetCommand(remedy);
			const templated = remedy.has_placeholders ?? /<[^<>]+>/.test(JSON.stringify(remedy.configure?.args?.config ?? ""));
			const fill = set && templated ? " (replace each <...> placeholder with your own value first)" : "";
			const stored = set ? null : storedRowFix(remedy);
			out(ctx, `  fix: run \`${setup}\` in the repository` + (set ? `, or \`${set}\`${fill}` : stored ? `, or ${stored}` : ""));
		}
		out(ctx, `  help: ${BINDING_HELP_URL}`);
	}
	for (const row of result.disabled_rows ?? []) {
		out(ctx, `warning ${textOr(row.test_name, "(unnamed)")}${inDeliverable(row)}: ${textOr(row.warning, `its type ${textOr(row.gate_type, "?")} is switched off`)}`);
		if (row.remedy?.cli?.hint) out(ctx, `  fix: ${text(row.remedy.cli.hint)}`);
		if (row.remedy?.enable?.hint) out(ctx, `  or: ${text(row.remedy.enable.hint)}`);
	}
	for (const row of result.forks_deferred ?? []) out(ctx, `deferred ${rowName(row)}${inDeliverable(row)}: its issue is Done or Canceled and its test is shared with other issues, so the check change applies on a deploy after the issue reopens`);
	const revoked = result.excuses_revoked ?? 0;
	if (revoked > 0) out(ctx, `waivers revoked ${revoked}: the checks under ${revoked === 1 ? "a waiver or override" : "these waivers or overrides"} changed, so ${revoked === 1 ? "that gate has" : "those gates have"} to pass again`);
	for (const row of result.skipped_rows ?? []) err(ctx, `refused ${rowName(row)}${inDeliverable(row)}: ${textOr(row.reason, "skipped")}${row.detail ? ` ${text(row.detail)}` : ""}`);
}
/**
* One SDK call: a thrown error, an HTTP error or an error body is printed
* (`refusedLines`) with exit code 1 and gives null; else the data and status.
*/
async function sdkCall(ctx, what, call) {
	let res;
	try {
		res = await call();
	} catch (error) {
		fail(ctx, `${what} request failed: ${errorMessage(error)}`);
		return null;
	}
	const status = res.response?.status;
	if (res.error !== void 0 || status !== void 0 && status >= 400) {
		for (const line of refusedLines(res.error, status)) err(ctx, line);
		fail(ctx);
		return null;
	}
	return {
		data: res.data,
		status
	};
}
/**
* Send gate file texts through the authenticated SDK op and apply the exit
* rule. Every failure (a rejected call, an HTTP error, a refusal body, a
* result without `committed`) exits 1. The request body is never printed.
*/
async function sendGateFiles(ctx, texts, opts) {
	const { openGateSession } = await import("./runHandler-BuswZRnx.js");
	if (!await openGateSession.call(ctx, opts.workspaceId)) {
		ctx.process.exitCode = 1;
		return;
	}
	const res = await sdkCall(ctx, "deploy", () => issueGateVerificationDeployGatesV1({ body: {
		gate_file: texts,
		validate: true,
		...opts.sync ? { sync_plan: true } : {},
		...opts.renameReused ? { rename_reused: true } : {},
		...opts.dryRun ? { dry_run: true } : {},
		...opts.changeReason !== void 0 ? { change_reason: opts.changeReason } : {},
		...opts.changeReasonCode !== void 0 ? { change_reason_code: opts.changeReasonCode } : {},
		...opts.changeRef !== void 0 ? { change_ref: opts.changeRef } : {}
	} }));
	if (!res) return;
	const { data, status } = res;
	if (!data || typeof data !== "object" || Array.isArray(data)) {
		fail(ctx, "refused: the server answered without a deploy result");
		return;
	}
	const result = data;
	if (result.error !== void 0) {
		for (const line of refusedLines(data, status)) err(ctx, line);
		fail(ctx);
		return;
	}
	printResult(ctx, result, opts.dryRun);
	const code = deployExitCode(result, opts.dryRun);
	if (code !== 0 && (result.skipped_rows ?? []).length === 0) err(ctx, opts.dryRun ? "error: the dry run came back committed" : "error: the deploy was not committed");
	ctx.process.exitCode = code;
}
/**
* Offline: parse + validate each file, citing `file:line:col message`.
* `--online` then sends every text as a `dry_run: true` deploy (never a
* write) and applies the dry-run exit rule.
*/
async function validateGateFiles(flags, ...files) {
	if (flags.plan !== void 0) {
		if (files.length > 0 || flags.online) {
			fail(this, "--plan checks the plan's own gate tables offline; pass gate files OR --plan, and no --online");
			return;
		}
		await validateLegacyPlan.call(this, flags.plan, flags);
		return;
	}
	if (files.length === 0) {
		fail(this, "validate needs at least one gate file (or --plan)");
		return;
	}
	const minGates = flags["min-gates"];
	if (minGates !== void 0 && (!Number.isFinite(minGates) || minGates < 0)) {
		fail(this, "--min-gates is a non-negative number");
		return;
	}
	const texts = [];
	let failed = false;
	for (const file of files) {
		const loaded = loadGateFile(this, file);
		if (!loaded) {
			failed = true;
			continue;
		}
		const errors = validateGateFile(loaded.file, {
			...minGates !== void 0 ? { minGates } : {},
			...flags["require-techniques"] ? { requireTechniques: REQUIRED_TECHNIQUES$1 } : {}
		});
		if (errors.length > 0) {
			failed = true;
			for (const e of errors) err(this, cite(file, e));
			continue;
		}
		if (loaded.file.gates.length === 0) {
			failed = true;
			err(this, `${file}: has no gates; a gate file checks nothing without one`);
			continue;
		}
		if (await lintFile(this, loaded.file, citeFinding(file, loaded.file), checkoutRoot(path.dirname(file)))) {
			failed = true;
			continue;
		}
		texts.push(loaded.text);
		out(this, `${file}: ok (${loaded.file.gates.length} ${loaded.file.gates.length === 1 ? "gate" : "gates"})`);
	}
	if (failed) {
		fail(this);
		return;
	}
	if (!flags.online) {
		this.process.exitCode = 0;
		return;
	}
	await sendGateFiles(this, texts, {
		dryRun: true,
		sync: false,
		...changeOptions(flags)
	});
}
function requestOptions(flags) {
	return {
		dryRun: flags["dry-run"],
		sync: flags.sync,
		...flags["rename-reused"] ? { renameReused: true } : {},
		...changeOptions(flags)
	};
}
function changeOptions(flags) {
	return {
		...flags["change-reason"] !== void 0 ? { changeReason: flags["change-reason"] } : {},
		...flags["change-reason-code"] !== void 0 ? { changeReasonCode: flags["change-reason-code"] } : {},
		...flags["change-ref"] !== void 0 ? { changeRef: flags["change-ref"] } : {},
		...flags["workspace-id"] ? { workspaceId: flags["workspace-id"] } : {}
	};
}
/** `levr gates deploy`: gate files, or a legacy plan with `--plan`. */
async function gatesDeployHandler(flags, ...files) {
	if (flags.plan !== void 0) {
		if (files.length > 0) {
			fail(this, "--plan deploys the plan's own gate tables; pass gate files OR --plan, not both");
			return;
		}
		await deployLegacyPlan.call(this, flags);
		return;
	}
	if (flags["issue-map"] !== void 0) {
		fail(this, "--issue-map is only read with --plan");
		return;
	}
	await deployGateFiles.call(this, flags, files);
}
/**
* Deploy gate files given on the command line. Each file's text is sent as
* read from disk, unchanged, as one entry of `gate_file`: it is parsed only
* to refuse a malformed file and a `partial: true` file under `--sync`
* (review R1 C7) before any request, never re-serialized.
*/
async function deployGateFiles(flags, files) {
	if (files.length === 0) {
		fail(this, "deploy needs at least one gate file (or --plan)");
		return;
	}
	const texts = [];
	let failed = false;
	for (const file of files) {
		const loaded = loadGateFile(this, file);
		if (!loaded) {
			failed = true;
			continue;
		}
		if (flags.sync && loaded.file.partial) {
			failed = true;
			err(this, `${file} is a partial file (partial: true, written by levr gates pull --partial): it leaves gates out, so --sync would remove them. Deploy it without --sync.`);
			continue;
		}
		if (flags.sync && loaded.file.gates.length === 0 && !flags["remove-all"] && !flags["dry-run"]) {
			failed = true;
			err(this, `${file} has no gates, so --sync would remove every gate on its issue. Pass --remove-all if that is what you mean, or --dry-run to see what it would remove.`);
			continue;
		}
		texts.push(loaded.text);
	}
	if (failed) {
		fail(this);
		return;
	}
	await sendGateFiles(this, texts, requestOptions(flags));
}
/** `D1=ENG-1,D2=ENG-2` to an ordered map; null (errors printed) when malformed. */
function parseIssueMap(ctx, value) {
	const map = /* @__PURE__ */ new Map();
	let ok = true;
	for (const raw of value.split(",")) {
		const entry = raw.trim();
		if (entry === "") continue;
		const eq = entry.indexOf("=");
		const key = eq > 0 ? entry.slice(0, eq).trim() : "";
		const issue = eq > 0 ? entry.slice(eq + 1).trim() : "";
		const deliverable = key.replace(/^d/, "D");
		if (!GATE_FILE_DELIVERABLE_RE.test(deliverable) || !GATE_FILE_ISSUE_RE.test(issue)) {
			err(ctx, `--issue-map: "${entry}" is not D<n>=<issue> (D1=ENG-12)`);
			ok = false;
			continue;
		}
		if (map.has(deliverable)) {
			err(ctx, `--issue-map: ${deliverable} is mapped twice`);
			ok = false;
			continue;
		}
		map.set(deliverable, issue);
	}
	if (ok && map.size === 0) {
		err(ctx, "--issue-map is empty");
		ok = false;
	}
	return ok ? map : null;
}
/** The `{dN_uuid}` key of a deliverable: `D7a` to `7a`. */
function deliverableKey(deliverable) {
	return deliverable.slice(1);
}
/**
* Resolve the issue placeholders of one file's gates. `self` replaces
* `{this_issue_uuid}` / `{deliverable_issue_uuid}`, `deliverables` the
* `{dN_uuid}` tokens. Returns the file with resolved params, or the tokens
* that could not be resolved.
*/
function resolveFilePlaceholders(file, self, deliverables) {
	const resolved = resolveIssuePlaceholders(file.gates.map((g) => ({
		name: g.name,
		data: { steps: [{ params: g.params }] }
	})), {
		self,
		deliverables
	});
	if (!resolved.ok) return {
		ok: false,
		unresolved: resolved.unresolved
	};
	const gates = file.gates.map((g, i) => {
		const params = resolved.gates[i]?.data.steps[0]?.params;
		return {
			...g,
			params: params ?? g.params
		};
	});
	return {
		ok: true,
		file: {
			...file,
			gates
		}
	};
}
/**
* One gate source (D2.4): a plan whose bundle carries gate files is refused.
* False (printed, exit code set) when refused or the bundle is unreadable.
* Review round 3 F-050: `validate --plan` runs it too, so it never passes a
* plan `deploy --plan` refuses.
*/
async function oneGateSource(ctx, planPath) {
	try {
		const { listBundleDeliverables } = await import("./plan-bundle-CBt_C0kn.js");
		const withFiles = listBundleDeliverables(path.dirname(planPath)).filter((d) => d.gateFile !== null);
		if (withFiles.length > 0) {
			fail(ctx, `${planPath} sits in a plan bundle whose deliverables name gate files (x-levr-gates: ${withFiles.map((d) => d.relativePath).join(", ")}); a deliverable has one gate source. Deploy the gate files instead.`);
			return false;
		}
	} catch (error) {
		fail(ctx, `${planPath}: its plan bundle could not be read (${errorMessage(error)})`);
		return false;
	}
	return true;
}
/** Lint every file of a legacy plan; true when any finding blocks. */
async function lintLegacyPlan(ctx, planPath, legacy, markdown) {
	const root = checkoutRoot(path.dirname(planPath));
	const touches = readPlanTouches(markdown);
	const { nodeSymbolMentions } = await import("./plan-bundle-CBt_C0kn.js");
	const symbolMentions = nodeSymbolMentions(root);
	let blocking = false;
	for (const file of legacy.files) {
		const deliverable = file.deliverable ?? "?";
		if (await lintFile(ctx, file, () => `${planPath} ${deliverable}`, root, legacy.futureInputs.get(deliverable), touches.has(deliverable) ? {
			touches: touches.get(deliverable) ?? [],
			symbolMentions
		} : void 0)) blocking = true;
	}
	return blocking;
}
/**
* `validate --plan <legacy plan.md>` (D11.1): the checks `deploy --plan`
* runs before any request (the table reader's refusals, then the judge
* preflight and wording lint), with no deploy and no issue map.
*/
async function validateLegacyPlan(planPath, flags) {
	const minGates = flags["min-gates"];
	if (minGates !== void 0 && (!Number.isFinite(minGates) || minGates < 0)) {
		fail(this, "--min-gates is a non-negative number");
		return;
	}
	const markdown = readText(this, planPath);
	if (markdown === null) return;
	if (!await oneGateSource(this, planPath)) return;
	const legacy = parseLegacyGateTables(markdown);
	for (const e of legacy.errors) err(this, safeText(`${planPath}:${e.line} ${e.message}`));
	for (const w of legacy.warnings) err(this, safeText(`warning: ${planPath}:${w.line} ${w.message}`));
	if (legacy.files.length === 0 && legacy.errors.length === 0) {
		fail(this, `${planPath} has no gate tables under a ## Dn: heading`);
		return;
	}
	let floors = false;
	const floor = (file, message) => {
		floors = true;
		err(this, safeText(`${planPath} ${file.deliverable ?? "?"}: ${message}`));
	};
	for (const file of legacy.files) {
		if (minGates !== void 0 && file.gates.length < minGates) floor(file, `the deliverable has ${file.gates.length} gate(s); at least ${minGates} are required`);
		if (flags["require-techniques"]) {
			for (const technique of REQUIRED_TECHNIQUES$1) if (!file.gates.some((g) => g.technique === technique)) floor(file, `no gate uses the '${technique}' technique`);
		}
	}
	const blocking = await lintLegacyPlan(this, planPath, legacy, markdown);
	if (legacy.errors.length > 0 || blocking || floors) {
		fail(this);
		return;
	}
	out(this, `${planPath}: ok (${legacy.files.length} deliverables, ${legacy.files.reduce((n, f) => n + f.gates.length, 0)} gates)`);
	this.process.exitCode = 0;
}
/**
* `deploy --plan <legacy plan.md> --issue-map D1=ENG-1,...` (D5.11): read the
* plan's markdown gate tables with D2's `parseLegacyGateTables`, set each
* file's issue from the issue map, resolve every issue placeholder to a UUID
* (review R4 C1, C16), render each file to gate file YAML and send the texts.
* Any unmapped deliverable or unresolvable `{dN_uuid}` is refused before any
* request.
*/
async function deployLegacyPlan(flags) {
	const planPath = flags.plan ?? "";
	if (flags["issue-map"] === void 0) {
		fail(this, "--plan needs --issue-map D1=ENG-1,D2=ENG-2,...");
		return;
	}
	const issueMap = parseIssueMap(this, flags["issue-map"]);
	if (!issueMap) {
		fail(this);
		return;
	}
	const base = path.basename(planPath);
	if (base === "index.md" || /^D\d+[a-z]?\.md$/.test(base)) {
		fail(this, `${planPath} is a plan bundle file; deploy a bundle's gate files with levr gates deploy deliverables/*.gates.yaml`);
		return;
	}
	const markdown = readText(this, planPath);
	if (markdown === null) return;
	if (!await oneGateSource(this, planPath)) return;
	const legacy = parseLegacyGateTables(markdown);
	if (legacy.errors.length > 0) {
		for (const e of legacy.errors) err(this, safeText(`${planPath}:${e.line} ${e.message}`));
		fail(this);
		return;
	}
	for (const w of legacy.warnings) err(this, safeText(`warning: ${planPath}:${w.line} ${w.message}`));
	if (legacy.files.length === 0) {
		fail(this, `${planPath} has no gate tables under a ## Dn: heading`);
		return;
	}
	if (await lintLegacyPlan(this, planPath, legacy, markdown)) {
		fail(this);
		return;
	}
	const missing = legacy.files.map((f) => f.deliverable ?? "").filter((d) => !issueMap.has(d));
	if (missing.length > 0) {
		fail(this, `--issue-map has no issue for ${missing.join(", ")} (the plan's gate tables name them)`);
		return;
	}
	const keys = Object.fromEntries([...issueMap.keys()].map((d) => [deliverableKey(d), d]));
	let unresolvable = false;
	for (const file of legacy.files) {
		const check = resolveFilePlaceholders(file, "self", keys);
		if (!check.ok) {
			unresolvable = true;
			for (const u of check.unresolved) err(this, `${file.deliverable ?? "?"} gate '${u.gate}' param ${u.param}: ${u.token} names a deliverable the --issue-map does not map`);
		}
	}
	if (unresolvable) {
		fail(this);
		return;
	}
	const { openGateSession, resolveIssueRef } = await import("./runHandler-BuswZRnx.js");
	const session = await openGateSession.call(this, flags["workspace-id"]);
	if (!session) {
		this.process.exitCode = 1;
		return;
	}
	const uuids = {};
	for (const [deliverable, issue] of issueMap) {
		const resolved = await resolveIssueRef.call(this, issue, session.workspaceId);
		if (!resolved) {
			this.process.exitCode = 1;
			return;
		}
		uuids[deliverableKey(deliverable)] = resolved.issueId;
	}
	const texts = [];
	for (const file of legacy.files) {
		const deliverable = file.deliverable ?? "";
		const resolved = resolveFilePlaceholders(file, uuids[deliverableKey(deliverable)] ?? "", uuids);
		if (!resolved.ok) {
			for (const u of resolved.unresolved) err(this, `${deliverable} gate '${u.gate}' param ${u.param}: ${u.token} is unresolved`);
			fail(this);
			return;
		}
		texts.push(stringifyGateFile({
			...resolved.file,
			issue: issueMap.get(deliverable)
		}));
	}
	out(this, `${planPath}: ${legacy.files.length} deliverables, ${legacy.files.reduce((n, f) => n + f.gates.length, 0)} gates`);
	await sendGateFiles(this, texts, requestOptions(flags));
}
function parseParams(ctx, value) {
	let parsed;
	try {
		parsed = JSON.parse(value);
	} catch (error) {
		fail(ctx, `--params is not JSON (${errorMessage(error)})`);
		return null;
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		fail(ctx, "--params must be a JSON object");
		return null;
	}
	return parsed;
}
function addGateToFile(flags, file) {
	if (!GATE_ID_RE.test(flags.id)) {
		fail(this, `--id ${flags.id}: lowercase, starts with a letter, at most 32 characters`);
		return;
	}
	if (!isVerificationTechnique(flags.technique)) {
		fail(this, `--technique ${flags.technique}: one of presence, pattern, structure, semantic, execution, state`);
		return;
	}
	const params = parseParams(this, flags.params);
	if (!params) return;
	const loaded = loadGateFile(this, file);
	if (!loaded) return;
	const gate = {
		id: flags.id,
		name: flags.name,
		technique: flags.technique,
		type: flags.type,
		params
	};
	if (flags.description !== void 0) gate.description = flags.description;
	if (flags.expected !== void 0) gate.expected = flags.expected;
	if (flags.advisory !== void 0) {
		gate.required = false;
		gate.advisory_reason = flags.advisory;
	}
	writeEdit(this, file, addGate(loaded.doc, gate), `${file}: added ${flags.id}`);
}
function editGateInFile(flags, file, id) {
	const patch = {};
	if (flags.name !== void 0) patch.name = flags.name;
	if (flags.description !== void 0) patch.description = flags.description;
	if (flags.type !== void 0) patch.type = flags.type;
	if (flags.expected !== void 0) patch.expected = flags.expected;
	if (flags.technique !== void 0) {
		if (!isVerificationTechnique(flags.technique)) {
			fail(this, `--technique ${flags.technique}: one of presence, pattern, structure, semantic, execution, state`);
			return;
		}
		patch.technique = flags.technique;
	}
	if (flags.params !== void 0) {
		const params = parseParams(this, flags.params);
		if (!params) return;
		patch.params = params;
	}
	if (flags.advisory !== void 0 && flags.required === true) {
		fail(this, "--advisory and --required contradict each other");
		return;
	}
	if (flags.advisory !== void 0) {
		patch.required = false;
		patch.advisory_reason = flags.advisory;
	} else if (flags.required === true) {
		patch.required = true;
		patch.advisory_reason = void 0;
	}
	if (Object.keys(patch).length === 0) {
		fail(this, "edit: nothing to change (pass --name, --params, ...)");
		return;
	}
	const loaded = loadGateFileForEdit(this, file);
	if (!loaded) return;
	writeEdit(this, file, editGate(loaded.doc, id, patch), `${file}: edited ${id}`);
}
function removeGateFromFile(_flags, file, id) {
	const loaded = loadGateFileForEdit(this, file);
	if (!loaded) return;
	writeEdit(this, file, removeGate(loaded.doc, id), `${file}: removed ${id}`);
}
/**
* An issue's deployed gates as the server exports them (`pull`, `diff`).
* Every failure is printed and sets exit code 1; then null.
*/
async function fetchGateFileExport(ctx, issue, workspaceId) {
	const { issueGateVerificationGateFileV1 } = await import("./dist-BHL7KSyi.js");
	const { openGateSession, resolveIssueRef } = await import("./runHandler-BuswZRnx.js");
	const session = await openGateSession.call(ctx, workspaceId);
	if (!session) {
		ctx.process.exitCode = 1;
		return null;
	}
	const resolved = await resolveIssueRef.call(ctx, issue, session.workspaceId);
	if (!resolved) {
		ctx.process.exitCode = 1;
		return null;
	}
	const res = await sdkCall(ctx, "gate file", () => issueGateVerificationGateFileV1({ path: { id: resolved.issueId } }));
	if (!res) return null;
	const body = res.data ?? {};
	if (typeof body.yaml !== "string" || !Array.isArray(body.unexportable) || !Array.isArray(body.split)) {
		fail(ctx, "refused: the server answered without a gate file export");
		return null;
	}
	return {
		issueId: resolved.issueId,
		yaml: body.yaml,
		unexportable: body.unexportable,
		split: body.split
	};
}
/** `{this_issue_uuid}` / `{deliverable_issue_uuid}` in a file's params as `issueId`. */
function resolveSelf(file, issueId) {
	const swap = (v) => typeof v === "string" ? v.replace(/\{(?:this|deliverable)_issue_uuid\}/gi, issueId) : Array.isArray(v) ? v.map(swap) : v !== null && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x)])) : v;
	return {
		...file,
		gates: file.gates.map((g) => ({
			...g,
			params: swap(g.params)
		}))
	};
}
/** The fields of a gate that `diff` compares, in print order. */
const DIFF_FIELDS = [
	"technique",
	"type",
	"params",
	"expected",
	"required",
	"advisory_reason",
	"description"
];
/** A value as one comparable, printable string (object keys sorted). */
function canonical(value) {
	const sortKeys = (v) => Array.isArray(v) ? v.map(sortKeys) : v !== null && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, sortKeys(x)])) : v;
	return JSON.stringify(sortKeys(value)) ?? "undefined";
}
/** A gate's value for one field; an empty description is no description. */
function diffValue(gate, field) {
	const v = gate[field];
	if (field === "description" && v === "") return "undefined";
	if (field === "expected" && typeof v === "number") return canonical(String(v));
	return canonical(v);
}
/**
* `levr gates diff <file>`: compare a gate file with the gates deployed on
* its issue, gate by gate (matched by name, as the deploy matches them).
* Placeholders for the file's own issue are resolved before comparing.
* Exit 0 when they agree, 1 when they differ or the check could not run.
*/
async function diffGateFile(flags, file) {
	const loaded = loadGateFile(this, file);
	if (!loaded) return;
	if (!loaded.file.issue) {
		fail(this, `${file} has no issue; set one with levr gates set-issue ${file} --issue <ENG-n>`);
		return;
	}
	const fetched = await fetchGateFileExport(this, loaded.file.issue, flags["workspace-id"]);
	if (!fetched) return;
	const served = parseGateFile(fetched.yaml);
	if (!served.ok) {
		fail(this, "refused: the server exported a gate file that does not parse");
		return;
	}
	const local = resolveSelf(loaded.file, fetched.issueId);
	const servedFile = resolveSelf(served.file, fetched.issueId);
	const repeated = (gates) => {
		const count = /* @__PURE__ */ new Map();
		for (const g of gates) count.set(gateNameKey(g.name), (count.get(gateNameKey(g.name)) ?? 0) + 1);
		return new Set([...count].filter(([, n]) => n > 1).map(([k]) => k));
	};
	const dupLocal = repeated(local.gates);
	if (dupLocal.size > 0) {
		for (const g of local.gates.filter((g$1, i, all) => dupLocal.has(gateNameKey(g$1.name)) && all.findIndex((o) => gateNameKey(o.name) === gateNameKey(g$1.name)) === i)) err(this, safeText(`${file}: gate name '${g.name}' is used more than once (names are compared ignoring case); rename one`));
		fail(this, "diff matches gates by name, so it cannot compare a name used twice");
		return;
	}
	const dupServed = repeated(servedFile.gates);
	const lines = [];
	for (const key of dupServed) {
		const named = servedFile.gates.filter((g) => gateNameKey(g.name) === key);
		lines.push(`! ${named[0]?.name ?? key} (${named.length} deployed gates share this name; a deploy is refused with GATE_NAME_DUPLICATE_EXISTING until the file removes the extra one, e.g. deploy --sync)`);
	}
	const deployed = new Map(servedFile.gates.filter((g) => !dupServed.has(gateNameKey(g.name))).map((g) => [gateNameKey(g.name), g]));
	const checks = (g) => canonical([
		g.type,
		g.technique,
		g.params,
		g.expected === void 0 ? null : String(g.expected)
	]);
	const splitNames = new Set(fetched.split.flatMap((s) => (s.gates ?? []).filter((n) => typeof n === "string")).map(gateNameKey));
	const localOnly = local.gates.filter((g) => !deployed.has(gateNameKey(g.name)) && !dupServed.has(gateNameKey(g.name)));
	const deployedOnly = [...deployed.values()].filter((g) => !splitNames.has(gateNameKey(g.name)) && !local.gates.some((l) => gateNameKey(l.name) === gateNameKey(g.name)));
	const renamedFrom = /* @__PURE__ */ new Map();
	const ambiguous = /* @__PURE__ */ new Map();
	for (const gate of localOnly) {
		const candidates = deployedOnly.filter((d) => checks(d) === checks(gate));
		if (candidates.length === 0) continue;
		const contenders = localOnly.filter((l) => candidates.length === 1 && checks(l) === checks(candidates[0]));
		if (candidates.length === 1 && contenders.length === 1) renamedFrom.set(gateNameKey(gate.name), candidates[0]);
		else ambiguous.set(gateNameKey(gate.name), candidates);
	}
	const seen = new Set(dupServed);
	const fieldLines = (gate, there, fields) => fields.filter((f) => diffValue(gate, f) !== diffValue(there, f)).map((f) => `    ${f}: deployed ${diffValue(there, f)}, file ${diffValue(gate, f)}`);
	for (const gate of local.gates) {
		const key = gateNameKey(gate.name);
		if (dupServed.has(key)) continue;
		seen.add(key);
		const old = renamedFrom.get(key);
		if (old) {
			seen.add(gateNameKey(old.name));
			lines.push(`~ ${gate.name} (renamed from ${old.name}; same checks)`);
			lines.push(...fieldLines(gate, old, [
				"required",
				"advisory_reason",
				"description"
			]));
			continue;
		}
		const many = ambiguous.get(key);
		if (many) {
			lines.push(`! ${gate.name} (its checks match ${many.length === 1 ? "a deployed gate another gate in the file also matches" : `${many.length} deployed gates`}: ${many.map((m) => m.name).join(", ")}; the deploy refuses this as ambiguous. Name the one it replaces with rename_from, or keep its old name)`);
			continue;
		}
		const there = deployed.get(key);
		if (!there) {
			lines.push(`+ ${gate.name} (in the file, not deployed)`);
			continue;
		}
		const changed = fieldLines(gate, there, DIFF_FIELDS);
		if (changed.length === 0) continue;
		lines.push(`~ ${gate.name}`);
		lines.push(...changed);
	}
	for (const [key, gate] of deployed) if (!seen.has(key)) lines.push(`- ${gate.name} (deployed, not in the file)`);
	for (const s of fetched.split) lines.push(`! ${s.name ?? "(unnamed)"} (deployed as one clustered test; the export splits it into ${(s.gates ?? []).length} gates, and deploy --sync of the file replaces it)`);
	for (const u of fetched.unexportable) lines.push(`? ${u.name ?? "(unnamed)"} (deployed, cannot be compared${u.reason ? `: ${u.reason}` : ""})`);
	if (lines.length === 0) {
		out(this, `${file}: matches ${loaded.file.issue} (${local.gates.length} ${local.gates.length === 1 ? "gate" : "gates"})`);
		this.process.exitCode = 0;
		return;
	}
	out(this, `${file} differs from ${loaded.file.issue}:`);
	for (const line of lines) out(this, safeText(line));
	this.process.exitCode = 1;
}
/**
* `pull <issue>`: the issue's deployed gates as a gate file. Refuses (exit 1,
* nothing written) when the server lists `unexportable` gates, unless
* `--partial`, which writes the served file only when it carries the
* `partial: true` marker. Never replaces `--out` without `--force`.
*/
async function pullGateFile(flags, issue) {
	const fetched = await fetchGateFileExport(this, issue, flags["workspace-id"]);
	if (!fetched) return;
	const { yaml, unexportable, split } = fetched;
	const body = { yaml };
	if (unexportable.length > 0) {
		for (const u of unexportable) err(this, `${flags.partial ? "omitted" : "unexportable"} ${u.name ?? "(unnamed)"}${u.reason ? `: ${u.reason}` : ""}`);
		if (!flags.partial) {
			fail(this, `${unexportable.length} gate(s) cannot be held by a gate file; nothing was written. Pass --partial to write the rest (marked partial: true, which deploy --sync refuses).`);
			return;
		}
		const parsed = parseGateFile(body.yaml);
		if (!parsed.ok || !parsed.file.partial) {
			fail(this, "refused: the served file leaves gates out but is not marked partial: true; nothing was written");
			return;
		}
	}
	for (const s of split) err(this, safeText(`${s.name ?? "(unnamed)"} → ${(s.gates ?? []).length} gates: still one clustered test on the server. Deploying this file adds the ${(s.gates ?? []).length} gates beside it; deploy --sync also removes the cluster (try --sync --dry-run first).`));
	if (flags.out === void 0) {
		this.process.stdout.write(body.yaml);
		this.process.exitCode = 0;
		return;
	}
	try {
		if (flags.force) writeFileAtomic(flags.out, body.yaml);
		else writeFileExclusive(flags.out, body.yaml);
	} catch (error) {
		if (error instanceof FileExistsError) {
			fail(this, `${flags.out} already exists; pass --force to replace it`);
			return;
		}
		fail(this, `${flags.out}: not written (${errorMessage(error)})`);
		return;
	}
	err(this, `wrote ${flags.out}`);
	this.process.exitCode = 0;
}
function printGateFileSchema(_flags) {
	out(this, JSON.stringify(gateFileJsonSchema(), null, 2));
	this.process.exitCode = 0;
}
function renderGateFile(_flags, file) {
	const loaded = loadGateFile(this, file);
	if (!loaded) return;
	this.process.stdout.write(renderGateFileMarkdown(loaded.file));
	this.process.exitCode = 0;
}

//#endregion
export { addGateToFile, deployGateFiles, diffGateFile, editGateInFile, gatesDeployHandler, initGateFile, printGateFileSchema, pullGateFile, removeGateFromFile, renderGateFile, setGateFileIssue, validateGateFiles };