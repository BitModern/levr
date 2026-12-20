import "./gate-op-Dq1Xue2z.js";
import "./package-C6vGDyn2.js";
import { client } from "./dist-B7I1oxhj.js";
import { configureClient } from "./sdk-client-BpEpXyWo.js";
import { configuredChangeLines, gateBindingTransferExportConfigV1, gateBindingTransferImportConfigV1 } from "./configured-changes-n1kePgQf.js";
import "./token-refresh-DW_zuWTM.js";
import "./env-uauulv-y.js";
import { resolveToken } from "./resolve-token-BKpg5Cdj.js";
import "./workspace-store-jCQFiXsz.js";
import { resolveWorkspaceFor } from "./resolve-workspace-DVX5k3QR.js";
import "./dist-Cq3RR4n9.js";
import { PayloadError, bindingTierKey, jsonEqual, missingFiles, namedFiles, parsePayload, validatePayload } from "./dist-Dh9SVH3M.js";
import "./verification-technique-DOPuO-wU.js";
import { safeText } from "./safe-text-DpU-OkwH.js";
import * as fs from "node:fs";
import * as path$1 from "node:path";

//#region src/commands/gates/bindingsHandler.ts
function fail(code, cmd, message) {
	return {
		exitCode: code,
		stdout: "",
		stderr: `gates bindings ${cmd}: ${message}\n`
	};
}
/**
* The server's own message for a refusal (Nest puts it in `message`),
* escaped (`safeText`, review ENG-23185) like every server text printed.
*/
function serverMessage(body, status) {
	if (body && typeof body === "object") {
		const m = body.message;
		if (typeof m === "string") return safeText(m);
		if (Array.isArray(m)) return safeText(m.map(String).join("; "));
	}
	if (typeof body === "string" && body.trim()) return safeText(body.trim());
	return `HTTP ${status}`;
}
/** A binding's tier as printed, escaped. */
function tierLabel(b) {
	if (b.repo_key == null) return "workspace-wide";
	return safeText(b.path_prefix ? `${b.repo_key}:${b.path_prefix}` : b.repo_key);
}
/** `export`: the file on stdout, or written to `--out`. */
async function executeBindingsExport(flags, deps) {
	let reply;
	try {
		reply = await deps.exportConfig();
	} catch (err) {
		return fail(1, "export", `request failed: ${err instanceof Error ? err.message : String(err)}`);
	}
	if (reply.status !== 200) return fail(1, "export", serverMessage(reply.body, reply.status));
	const text = `${JSON.stringify(reply.body, null, 2)}\n`;
	if (!flags.out) return {
		exitCode: 0,
		stdout: text,
		stderr: ""
	};
	try {
		deps.writeFile(flags.out, text);
	} catch (err) {
		return fail(2, "export", `cannot write ${flags.out}: ${err instanceof Error ? err.message : String(err)}`);
	}
	const body = reply.body;
	return {
		exitCode: 0,
		stdout: "",
		stderr: `Wrote ${flags.out}: ${body.bindings?.length ?? 0} binding(s), ${body.definitions?.length ?? 0} definition(s).\n`
	};
}
/** `import <file>`: check locally, then apply (or preview with --dry-run). */
async function executeBindingsImport(flags, file, deps) {
	let raw;
	try {
		raw = JSON.parse(deps.readFile(file));
	} catch (err) {
		return fail(2, "import", `cannot read ${file} as JSON: ${err instanceof Error ? err.message : String(err)}`);
	}
	let payload;
	try {
		payload = parsePayload(raw);
		validatePayload(payload);
	} catch (err) {
		if (err instanceof PayloadError) return fail(2, "import", `${file} refused, nothing sent: ${err.message}`);
		throw err;
	}
	const out = [];
	if (flags["repo-root"]) {
		const root = flags["repo-root"];
		const missing = missingFiles(payload, (rel) => deps.exists(root, rel));
		for (const f of namedFiles(payload)) out.push(`${missing.includes(f) ? "MISSING" : "present"}  ${f}`);
		if (missing.length > 0) return {
			exitCode: 1,
			stdout: `${out.join("\n")}\n`,
			stderr: `gates bindings import: ${missing.length} file(s) the lanes name are missing under ${root}; nothing sent\n`
		};
	}
	return stripResult(await sendPayload("import", raw, payload, flags["dry-run"], flags.replace ? { replace: true } : flags["replace-judge"] ? { replaceJudge: true } : void 0, deps, out));
}
/**
* Send a checked payload through the import route and report each row.
* Shared by `import`, `add` and `set` (ENG-22455): one request, one output
* format, one exit-code rule.
*/
async function sendPayload(cmd, raw, payload, dryRun, opts, deps, out = []) {
	let reply;
	try {
		reply = opts ? await deps.importConfig(raw, dryRun, opts) : await deps.importConfig(raw, dryRun);
	} catch (err) {
		return fail(1, cmd, `request failed: ${err instanceof Error ? err.message : String(err)}` + (dryRun ? "" : ` (the ${cmd === "import" ? "import" : "binding"} may or may not have been applied; run it with --dry-run to see)`));
	}
	if (reply.status !== 200) return fail(1, cmd, serverMessage(reply.body, reply.status));
	const result = reply.body;
	if (cmd !== "import") {
		const sent = bindingTierKey(payload.bindings[0]);
		const rows$1 = Array.isArray(result?.bindings) ? result.bindings : [];
		if (rows$1.length !== 1 || bindingTierKey(rows$1[0]) !== sent) return fail(1, cmd, "the server reported no row for the binding; run `levr gates bindings export` to see what is stored");
	}
	for (const d of result.definitions ?? []) out.push(`${safeText(d.action).padEnd(8)} definition ${safeText(d.key)}`);
	const entries = new Map(payload.bindings.map((e) => [bindingTierKey(e), e]));
	for (const b of result.bindings ?? []) {
		const differs$1 = b.action === "differs" ? "  (NOT applied: the stored row differs)" : b.action === "replace" ? "  (the stored binding is replaced)" : "";
		const note = b.note ? `  # ${safeText(b.note)}` : "";
		out.push(`${safeText(b.action).padEnd(8)} ${safeText(b.gate_key)} [${tierLabel(b)}]${differs$1}${note}`);
		const entry = entries.get(bindingTierKey(b));
		if (b.previous && entry) out.push(...replaceSummary(b.previous, {
			enabled: entry.enabled,
			config: entry.config
		}));
	}
	const rows = [...result.definitions ?? [], ...result.bindings ?? []];
	const written = rows.filter((r) => r.applied).length;
	out.push(result.dry_run ? "# Dry run: nothing written. Run again without --dry-run to apply." : `# Applied: ${written} row(s) written.`);
	out.push(...configuredChangeLines(result));
	const differs = rows.filter((r) => r.action === "differs").length;
	return {
		result,
		exitCode: differs > 0 ? 1 : 0,
		stdout: `${out.join("\n")}\n`,
		stderr: differs === 0 ? "" : cmd === "add" ? `gates bindings add: already bound differently; use \`levr gates bindings set\` to replace it.\n` : `gates bindings ${cmd}: ${differs} row(s) differ from what the workspace stores and were not applied; change them in the workspace on purpose, or delete them and import again.\n`
	};
}
function isPlainObject(v) {
	return v !== null && typeof v === "object" && !Array.isArray(v);
}
/**
* The dotted paths of the config values a replace adds, removes or
* changes. Plain objects are walked; anything else (a string, an array, an
* argv leaf's list) is one value at its path.
*/
function configKeyChanges(was, now) {
	const out = {
		added: [],
		removed: [],
		changed: []
	};
	const asObject = (v) => isPlainObject(v) ? v : v === void 0 ? {} : null;
	const walk = (a, b, path$2) => {
		const oa = asObject(a);
		const ob = asObject(b);
		if (oa && ob && (isPlainObject(a) || isPlainObject(b))) {
			for (const k of new Set([...Object.keys(oa), ...Object.keys(ob)])) walk(oa[k], ob[k], path$2 ? `${path$2}.${k}` : k);
			return;
		}
		if (a === void 0 && b !== void 0) out.added.push(path$2);
		else if (a !== void 0 && b === void 0) out.removed.push(path$2);
		else if (!jsonEqual(a, b)) out.changed.push(path$2);
	};
	walk(was, now, "");
	return out;
}
/**
* [issue:ENG-22455] review ENG-23188: what a replace changed, as the
* switch and the config keys, never the config values.
*/
function replaceSummary(was, now) {
	const pad = "           ";
	const lines = was.enabled === now.enabled ? [] : [`${pad}enabled: was ${was.enabled}, now ${now.enabled}`];
	const { added, removed, changed } = configKeyChanges(was.config, now.config);
	if (lines.length === 0 && added.length === 0 && removed.length === 0 && changed.length === 0) return [`${pad}unchanged; recorded as set on purpose, so a later add, import or setup leaves it as it is`];
	const parts = [
		...changed.length > 0 ? [`changed ${changed.join(", ")}`] : [],
		...added.length > 0 ? [`added ${added.join(", ")}`] : [],
		...removed.length > 0 ? [`removed ${removed.join(", ")}`] : []
	];
	lines.push(`${pad}config: ${parts.length > 0 ? safeText(parts.join("; ")) : "unchanged"}`);
	return lines;
}
/**
* Where `JSON.parse` stopped, as " (at position N)", or "" when its message
* names no position. Never any of the text itself.
*/
function jsonErrorPosition(err) {
	const message = err instanceof Error ? err.message : "";
	const at = /\bposition (\d+)/.exec(message);
	return at ? ` (at position ${at[1]})` : "";
}
/**
* [issue:ENG-22455] review ENG-23253: the config text `add` / `set` use: the
* positional JSON, or the file `--config-file` names (`-` is stdin). Both
* at once is a usage error (exit 2, nothing sent), as is a file that cannot
* be read. `read` is the reader (the disk; stdin for `-`).
*/
function configTextFor(cmd, configJson, flags, read) {
	const file = flags["config-file"];
	if (file === void 0) return { text: configJson };
	if (configJson !== void 0) return fail(2, cmd, "give the config once: as the argument or with --config-file, not both; nothing sent");
	try {
		return { text: read(file) };
	} catch (err) {
		return fail(2, cmd, `cannot read the config from ${file === "-" ? "stdin" : safeText(file)} (${err instanceof Error ? safeText(err.message) : "read failed"}); nothing sent`);
	}
}
/**
* [issue:ENG-22455] The one-entry payload `add` / `set` send, checked here
* with the shared parser and validator: a refusal (bad JSON, not an object,
* a flat dotted key, --path-prefix without --repo-key, no config without
* --disable) is exit 2 with nothing sent.
*/
function buildSingleBinding(cmd, gateKey, configJson, flags) {
	const refuse = (message) => fail(2, cmd, `${message.replace(/\.$/, "")}; nothing sent`);
	if (flags["path-prefix"] !== void 0 && flags["repo-key"] === void 0) return refuse("--path-prefix needs --repo-key");
	let config = {};
	if (configJson === void 0) {
		if (!flags.disable) return refuse("give the config as a JSON object (e.g. '{\"cmd\":{\"typecheck\":\"yarn typecheck\"}}'), or --disable to switch the gate off");
	} else {
		try {
			config = JSON.parse(configJson);
		} catch (err) {
			return refuse(`the config is not valid JSON${jsonErrorPosition(err)}; single-quote it in the shell`);
		}
		if (config == null || typeof config !== "object" || Array.isArray(config)) return refuse("the config must be a JSON object");
	}
	const raw = { bindings: [{
		gate_key: gateKey,
		...flags["repo-key"] !== void 0 ? { repo_key: flags["repo-key"] } : {},
		...flags["path-prefix"] !== void 0 ? { path_prefix: flags["path-prefix"] } : {},
		enabled: !flags.disable,
		config
	}] };
	try {
		const payload = parsePayload(raw);
		validatePayload(payload);
		return {
			raw,
			payload
		};
	} catch (err) {
		if (err instanceof PayloadError) return refuse(`refused: ${err.message}`);
		throw err;
	}
}
/**
* [issue:ENG-22455] The test slots (`cmd.test.unit`, `cmd.test.e2e`) whose
* command text has no `{test_file}`. The resolver puts each gate's test file
* where `{test_file}` is; a command without it runs the whole suite for every
* gate, so a gate can pass for the wrong reason. A path-prefix map is checked
* value by value; an argv binding (an object with `argv`) is not command text
* and is skipped.
*/
function testSlotsMissingTestFile(config) {
	const missing = [];
	const test = (config?.cmd)?.test;
	if (test === null || typeof test !== "object") return missing;
	for (const kind of ["unit", "e2e"]) {
		const value = test[kind];
		if ((typeof value === "string" ? [value] : value !== null && typeof value === "object" && !Array.isArray(value) && !("argv" in value) ? Object.values(value).filter((v) => typeof v === "string") : []).some((t) => !t.includes("{test_file}"))) missing.push(`cmd.test.${kind}`);
	}
	return missing;
}
/**
* [issue:ENG-22455] `add <gate_key> [config]` creates one binding (a stored
* row that differs is refused); `set` creates or replaces it. `built` is
* the binding `buildSingleBinding` made, before logging in, so a bad one is
* refused with nothing sent and it is never built twice (review F-014).
*/
async function executeBindingsSet(mode, flags, built, deps) {
	const outcome = await sendPayload(mode, built.raw, built.payload, flags["dry-run"], mode === "set" ? { replace: true } : void 0, deps);
	const row = outcome.result?.bindings[0];
	if (!(outcome.exitCode === 0 && row !== void 0 && (row.applied || outcome.result?.dry_run === true && WRITES.has(row.action)))) return stripResult(outcome);
	const missing = testSlotsMissingTestFile(built.payload.bindings[0]?.config);
	if (missing.length === 0) return stripResult(outcome);
	const warning = missing.map((slot) => `gates bindings ${mode}: warning: ${slot} has no {test_file}, so every gate of this type runs the whole command instead of its own test file. Put {test_file} where the file goes, e.g. "npx vitest run {test_file}".\n`).join("");
	return {
		...stripResult(outcome),
		stderr: outcome.stderr + warning
	};
}
/** The actions that write a binding row. */
const WRITES = new Set([
	"create",
	"update",
	"replace"
]);
/** The outcome alone, without the reply it was read from. */
function stripResult(outcome) {
	const { exitCode, stdout, stderr } = outcome;
	return {
		exitCode,
		stdout,
		stderr
	};
}
/**
* [issue:ENG-22455] The import route's query for a call: only a flag that
* is set is sent, as the string "true". `replace` is what authorises the
* server to overwrite stored bindings, so it is tested on its own.
*/
function importQuery(dryRun, opts) {
	return {
		...dryRun ? { dry_run: "true" } : {},
		...opts?.replaceJudge ? { replace_judge: "true" } : {},
		...opts?.replace ? { replace: "true" } : {}
	};
}
/** The real dependencies: the logged-in backend (the public SDK), the disk. */
async function liveDeps(workspaceFlag) {
	let auth;
	try {
		auth = await resolveToken();
	} catch (err) {
		return fail(1, "auth", err instanceof Error ? err.message : "Authentication failed.");
	}
	configureClient(auth);
	try {
		const ws = await resolveWorkspaceFor(auth, workspaceFlag);
		if (ws) client.setConfig({
			...client.getConfig(),
			workspaceId: ws.workspaceId
		});
	} catch (err) {
		return fail(1, "workspace", err instanceof Error ? err.message : "Workspace resolution failed.");
	}
	const reply = (r) => ({
		status: r.response.status,
		body: r.ok ? r.data : r.error
	});
	return {
		exportConfig: async () => reply(await gateBindingTransferExportConfigV1()),
		importConfig: async (file, dryRun, opts) => {
			const query = importQuery(dryRun, opts);
			return reply(await gateBindingTransferImportConfigV1({
				body: file,
				...Object.keys(query).length > 0 ? { query } : {}
			}));
		},
		readFile: (file) => fs.readFileSync(file, "utf8"),
		writeFile: (file, content) => fs.writeFileSync(file, content),
		exists: (root, rel) => fs.existsSync(path$1.join(root, rel))
	};
}
function emit(ctx, outcome) {
	if (outcome.stdout) ctx.process.stdout.write(outcome.stdout);
	if (outcome.stderr) ctx.process.stderr.write(outcome.stderr);
	ctx.process.exitCode = outcome.exitCode;
}
async function gatesBindingsExportHandler(flags) {
	const deps = await liveDeps(flags["workspace-id"]);
	if ("exitCode" in deps) return emit(this, deps);
	emit(this, await executeBindingsExport(flags, deps));
}
async function gatesBindingsImportHandler(flags, file) {
	let preflight = null;
	try {
		validatePayload(parsePayload(JSON.parse(fs.readFileSync(file, "utf8"))));
	} catch (err) {
		preflight = fail(2, "import", err instanceof PayloadError ? `${file} refused, nothing sent: ${err.message}` : `cannot read ${file} as JSON: ${err instanceof Error ? err.message : String(err)}`);
	}
	if (preflight) return emit(this, preflight);
	const deps = await liveDeps(flags["workspace-id"]);
	if ("exitCode" in deps) return emit(this, deps);
	emit(this, await executeBindingsImport(flags, file, deps));
}
async function bindingsSetHandler(mode, ctx, flags, gateKey, configJson) {
	const config = configTextFor(mode, configJson, flags, (file) => fs.readFileSync(file === "-" ? 0 : file, "utf8"));
	if ("exitCode" in config) return emit(ctx, config);
	const built = buildSingleBinding(mode, gateKey, config.text, flags);
	if ("exitCode" in built) return emit(ctx, built);
	const deps = await liveDeps(flags["workspace-id"]);
	if ("exitCode" in deps) return emit(ctx, deps);
	emit(ctx, await executeBindingsSet(mode, flags, built, deps));
}
/** [issue:ENG-22455] `levr gates bindings add`. */
async function gatesBindingsAddHandler(flags, gateKey, configJson) {
	return bindingsSetHandler("add", this, flags, gateKey, configJson);
}
/** [issue:ENG-22455] `levr gates bindings set`. */
async function gatesBindingsSetHandler(flags, gateKey, configJson) {
	return bindingsSetHandler("set", this, flags, gateKey, configJson);
}

//#endregion
export { gatesBindingsAddHandler, gatesBindingsExportHandler, gatesBindingsImportHandler, gatesBindingsSetHandler };