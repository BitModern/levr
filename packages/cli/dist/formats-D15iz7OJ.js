//#region ../tabular/dist/formats.js
/**
* @levr/tabular/formats — the zero-import leaf entry (ENG-5832, D1).
*
* This file MUST NOT import anything (formats.test.ts reads it as text and
* fails on any import). The client, the CLI, the MCP tools and the server
* all share these values, and the client and the CLI bundle this entry, so
* a single import here would drag a Node or vendor dependency into every
* one of them.
*
* It carries:
* - the tabular format list and file-name detection;
* - the shared Google error contract (R3-13);
* - the four transfer entities (DD18);
* - the browser / MCP transfer limits and the `USE_CLI` hand-off code (DD24,
*   DD25);
* - `buildCliCommand`, the one builder of the `levr import` / `levr export`
*   command line printed by the browser, MCP and the server (DD24).
*/
const TABULAR_FORMATS = [
	"csv",
	"xlsx",
	"json",
	"ndjson",
	"jsonl",
	"yaml",
	"sheets"
];
const TABULAR_FILE_FORMATS = [
	"csv",
	"xlsx",
	"json",
	"ndjson",
	"jsonl",
	"yaml"
];
/** File extensions per file format. The first entry is the canonical one. */
const TABULAR_FILE_EXTENSIONS = {
	csv: [".csv"],
	xlsx: [".xlsx"],
	json: [".json"],
	ndjson: [".ndjson"],
	jsonl: [".jsonl"],
	yaml: [".yaml", ".yml"]
};
const SHEETS_URL = /^https?:\/\/docs\.google\.com\/spreadsheets\/d\//i;
/**
* Detect a format from a file name, a path or a Google Sheets URL.
* Returns null when nothing matches; callers decide the fallback.
*/
function detectFormatFromName(name) {
	const trimmed = name.trim();
	if (SHEETS_URL.test(trimmed)) return "sheets";
	const base = (trimmed.split(/[?#]/, 1)[0] ?? "").split(/[\\/]/).pop() ?? "";
	const dot = base.lastIndexOf(".");
	if (dot < 0) return null;
	const ext = base.slice(dot).toLowerCase();
	for (const format of TABULAR_FILE_FORMATS) if (TABULAR_FILE_EXTENSIONS[format].includes(ext)) return format;
	return null;
}
const GOOGLE_ERROR_CODES = [
	"GOOGLE_NOT_CONFIGURED",
	"GOOGLE_NOT_CONNECTED",
	"GOOGLE_RECONNECT_REQUIRED",
	"GOOGLE_UNAVAILABLE",
	"SHEET_NOT_GRANTED",
	"SHEET_READ_ONLY"
];
function isGoogleErrorBody(value) {
	if (value === null || typeof value !== "object") return false;
	const body = value;
	return typeof body.code === "string" && GOOGLE_ERROR_CODES.includes(body.code) && typeof body.message === "string" && (body.connect_url === void 0 || typeof body.connect_url === "string");
}
const TRANSFER_ENTITIES = [
	"test",
	"issue",
	"run",
	"data_set"
];
const DEFAULT_TRANSFER_LIMITS = Object.freeze({
	import_max_rows: 5e3,
	import_max_bytes: 10485760,
	export_max_rows: 1e3,
	mcp_inline_max_bytes: 262144,
	mcp_inline_max_rows: 1e3
});

//#endregion
export { DEFAULT_TRANSFER_LIMITS, TABULAR_FORMATS, TRANSFER_ENTITIES, detectFormatFromName, isGoogleErrorBody };