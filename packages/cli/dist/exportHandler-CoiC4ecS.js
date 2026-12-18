import { detectFormatFromName } from "./formats-v_VTIIlk.js";
import "./package-DbPH78IM.js";
import "./dist-B7I1oxhj.js";
import "./sdk-client-BgARHjzh.js";
import { TransferApiError, apiErrorOf, exportToSheets, printGoogleError, tabularTransferExportStreamV1 } from "./transfer-api-ClwMqhHB.js";
import { resolveTeamId } from "./resolve-team-CTvMmYew.js";
import "./token-refresh-DW_zuWTM.js";
import "./env-uauulv-y.js";
import "./resolve-token-BKpg5Cdj.js";
import "./workspace-store-jCQFiXsz.js";
import "./resolve-workspace-B18oiFki.js";
import "./dist-Cq3RR4n9.js";
import { connect } from "./connect-CixGuAI8.js";
import { createWriteStream } from "node:fs";
import { rename, unlink } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline as pipeline$1 } from "node:stream/promises";

//#region src/commands/exportHandler.ts
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDENTIFIER = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]{2,10})?-\d+$/i;
const SHEET_ID = /\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/;
/** A usage error: printed and exit 1, before any request. */
var UsageError = class extends Error {};
/** The `ids` list of --ids. */
function parseIds(raw) {
	if (raw === void 0) return [];
	return raw.split(",").map((s) => s.trim()).filter((s) => s.length > 0);
}
/** --filter as an object; anything else is a usage error. */
function parseFilter(raw) {
	if (raw === void 0) return {};
	let parsed;
	try {
		parsed = JSON.parse(raw);
	} catch {
		throw new UsageError(`--filter is not valid JSON: ${raw}`);
	}
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new UsageError("--filter must be a JSON object of field: value.");
	return parsed;
}
/** Add one shortcut field to the filter, refusing a contradiction. */
function addFilter(filter, field, value, flag) {
	if (filter[field] !== void 0 && filter[field] !== value) throw new UsageError(`${flag} sets ${field}, which --filter already sets to ${JSON.stringify(filter[field])}.`);
	filter[field] = value;
}
function onlyFor(entity, allowed, flag) {
	if (!allowed.includes(entity)) throw new UsageError(`${flag} applies to ${allowed.join(" and ")} exports, not ${entity}.`);
}
/**
* The output format: --sheets-* ⇒ sheets; --format; the --out extension;
* else csv. A `.zip` --out is a bundle of a csv data file (see
* `resolveAttachments`).
*/
function resolveFormat(flags) {
	if (flags["sheets-new"] || flags["sheets-url"] || flags["sheets-title"]) return "sheets";
	if (flags.format) return flags.format;
	if (flags.out && flags.out !== "-") {
		const detected = detectFormatFromName(flags.out);
		if (detected && detected !== "sheets") return detected;
	}
	return "csv";
}
/** A file --out (not stdout) that names a .zip. */
function zipOut(out) {
	return out !== void 0 && out !== "-" && /\.zip$/i.test(out);
}
/**
* The attachment mode, kept consistent with --out (F-059): a `.zip` --out is
* an attachment bundle (tests and issues only), and a bundle is written only
* to a `.zip`. Without this, `--out tests.zip` wrote a plain csv into a .zip
* and `--attachments bundle --out tests.csv` wrote zip bytes into a .csv.
*/
function resolveAttachments(flags) {
	const out = flags.out;
	if (zipOut(out)) {
		if (flags.entity !== "test" && flags.entity !== "issue") throw new UsageError(`A .zip export is an attachment bundle, which only tests and issues have; name --out with the data format (e.g. ${flags.entity}.csv).`);
		if (flags["no-attachments"] || flags.attachments === "urls") throw new UsageError("A .zip --out is an attachment bundle; drop --no-attachments / --attachments urls, or name --out with the data format (e.g. tests.csv).");
		return "bundle";
	}
	if (flags.attachments === "bundle" && out !== void 0 && out !== "-") throw new UsageError(`--attachments bundle writes a .zip; name --out with .zip (not ${out}).`);
	return flags.attachments;
}
/** The default file name when --out is not given. */
function defaultOut(entity, format, bundle) {
	return `${entity}-export.${bundle ? "zip" : format}`;
}
/** Build the export request body from the flags (no network but team keys). */
async function buildExportRequest(flags, format) {
	const entity = flags.entity;
	const ids = parseIds(flags.ids);
	const filter = parseFilter(flags.filter);
	if (flags["team-id"] || flags["team-key"]) {
		onlyFor(entity, [
			"test",
			"issue",
			"run"
		], "--team-key/--team-id");
		addFilter(filter, "team_id", (await resolveTeamId(flags["team-id"], flags["team-key"])).teamId, "--team-key");
	}
	if (flags.project) {
		onlyFor(entity, ["issue", "run"], "--project");
		if (!UUID.test(flags.project)) throw new UsageError("--project takes a project UUID.");
		addFilter(filter, "project_id", flags.project, "--project");
	}
	if (flags.run) {
		onlyFor(entity, ["run"], "--run");
		const run = flags.run.trim();
		if (UUID.test(run)) ids.push(run);
		else if (IDENTIFIER.test(run)) addFilter(filter, "identifier", run.toUpperCase(), "--run");
		else throw new UsageError("--run takes a run UUID or identifier (TR-n).");
	}
	if (flags["data-set"]) {
		onlyFor(entity, ["data_set"], "--data-set");
		if (!UUID.test(flags["data-set"])) throw new UsageError("--data-set takes a data set UUID.");
		addFilter(filter, "data_set_id", flags["data-set"], "--data-set");
	}
	const hasFilter = Object.keys(filter).length > 0 || flags.filter !== void 0;
	if (ids.length > 0 && hasFilter) throw new UsageError("Select with ids (--ids, a run UUID) or a filter (--filter and the shortcuts), not both.");
	if (flags["no-attachments"] && flags.attachments) throw new UsageError("--no-attachments and --attachments contradict.");
	if (format === "sheets" && flags.attachments === "bundle") throw new UsageError("--attachments bundle writes a .zip; a Google Sheets export cannot carry one. Use --attachments urls, or export to a .zip with --out.");
	const attachments = format === "sheets" ? flags.attachments : resolveAttachments(flags);
	if (flags["include-descendants"]) onlyFor(entity, ["issue"], "--include-descendants");
	const body = {
		format,
		...ids.length > 0 ? { ids } : {},
		...hasFilter ? { filter } : {},
		...flags["include-descendants"] ? { include_descendants: true } : {},
		...attachments ? { attachments } : {},
		...flags["no-attachments"] ? { include_attachments: false } : {}
	};
	if (format === "sheets") {
		if (flags["sheets-new"] && flags["sheets-url"]) throw new UsageError("Use --sheets-new or --sheets-url, not both.");
		if (flags["sheets-url"]) body.sheets_target = {
			mode: "existing",
			spreadsheet_id: SHEET_ID.exec(flags["sheets-url"])?.[1] ?? flags["sheets-url"]
		};
		else body.sheets_target = {
			mode: "new",
			...flags["sheets-title"] ? { title: flags["sheets-title"] } : {}
		};
	}
	return body;
}
/** Print a refused request: a Google body, else the server's code and message. */
function printApiError(ctx, err) {
	if (err.google) printGoogleError(err.google, ctx);
	else {
		ctx.logger.error(`${err.code ?? `HTTP ${err.status}`}: ${err.message}`);
		const command = err.detail("command");
		if (typeof command === "string") ctx.logger.info(`Run instead: ${command}`);
	}
	ctx.process.exitCode = 1;
}
async function exportHandler(flags) {
	if (flags.verbose) this.logger.setVerbose(true);
	const entity = flags.entity;
	const format = resolveFormat(flags);
	const toStdout = flags.out === "-";
	if (format === "sheets" && flags.out) {
		this.logger.error("--out writes a file; a Google Sheets export has none.");
		this.process.exitCode = 1;
		return;
	}
	if (!await connect(this, flags["workspace-id"])) return;
	let body;
	try {
		body = await buildExportRequest(flags, format);
	} catch (err) {
		this.logger.error(err instanceof Error ? err.message : String(err));
		this.process.exitCode = 1;
		return;
	}
	if (format === "sheets") {
		try {
			const written = await exportToSheets(entity, body);
			this.logger.success(`Exported to Google Sheets: ${written.sheet_url}`);
		} catch (err) {
			if (err instanceof TransferApiError) printApiError(this, err);
			else {
				this.logger.error(err instanceof Error ? err.message : String(err));
				this.process.exitCode = 1;
			}
		}
		return;
	}
	let web;
	try {
		const result = await tabularTransferExportStreamV1({
			path: { entity },
			body,
			parseAs: "stream",
			requestValidator: void 0
		});
		const status = result.response?.status ?? 0;
		if (result.error !== void 0 || status < 200 || status >= 300) throw apiErrorOf(status, result.error);
		if (!result.data) throw new TransferApiError(status, null, "The export answered with no body.", null);
		web = result.data;
	} catch (err) {
		if (err instanceof TransferApiError) printApiError(this, err);
		else {
			this.logger.error(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
			this.process.exitCode = 1;
		}
		return;
	}
	if (toStdout) {
		try {
			await pipeline$1(Readable.fromWeb(web), this.process.stdout, { end: false });
		} catch (err) {
			await web.cancel().catch(() => void 0);
			this.logger.error(`export failed partway: ${err instanceof Error ? err.message : String(err)}`);
			this.process.exitCode = 1;
		}
		return;
	}
	const out = flags.out ?? defaultOut(entity, format, body.attachments === "bundle");
	const partial = `${out}.partial`;
	let bytes = 0;
	try {
		const source = Readable.fromWeb(web);
		const sink = createWriteStream(partial);
		await pipeline$1(source, sink);
		bytes = sink.bytesWritten;
		await rename(partial, out);
	} catch (err) {
		await web.cancel().catch(() => void 0);
		await unlink(partial).catch(() => void 0);
		this.logger.error(`export failed partway: ${err instanceof Error ? err.message : String(err)}. Nothing was written to ${out}; re-run the export.`);
		this.process.exitCode = 1;
		return;
	}
	this.logger.success(`Exported ${entity} data to ${out} (${bytes} bytes).`);
}

//#endregion
export { exportHandler };