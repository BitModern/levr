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
/**
* ENG-21242: formats that can be IMPORTED but never exported. A Zephyr Scale
* XML export (`'xml'`) is read into the same rows as its CSV export, so the
* import pipeline treats it like any file format; it has no writer.
*/
const TABULAR_IMPORT_ONLY_FORMATS = ["xml"];
/**
* Every format an import accepts (`format` of a preview, a session, the MCP
* tool and `levr import`): the formats plus the import-only ones.
*/
const TABULAR_IMPORT_FORMATS = [...TABULAR_FORMATS, ...TABULAR_IMPORT_ONLY_FORMATS];
/**
* File extensions per IMPORT file format: every file format, plus the
* import-only ones (`xml: ['.xml']`). The first entry is the canonical one,
* e.g. for a default file name such as `tests.xml`.
*/
const TABULAR_IMPORT_FILE_EXTENSIONS_BY_FORMAT = {
	...TABULAR_FILE_EXTENSIONS,
	xml: [".xml"]
};
/** Every extension a file import accepts, for an upload's `accept`. */
const TABULAR_IMPORT_FILE_EXTENSIONS = Object.values(TABULAR_IMPORT_FILE_EXTENSIONS_BY_FORMAT).flat();
const SHEETS_URL = /^https?:\/\/docs\.google\.com\/spreadsheets\/d\//i;
/**
* Detect a format from a file name, a path or a Google Sheets URL.
* Returns null when nothing matches; callers decide the fallback.
*/
function detectFormatFromName(name) {
	if (SHEETS_URL.test(name.trim())) return "sheets";
	const ext = extensionOf(name);
	if (ext === null) return null;
	for (const format of TABULAR_FILE_FORMATS) if (TABULAR_FILE_EXTENSIONS[format].includes(ext)) return format;
	return null;
}
/**
* ENG-21242: like `detectFormatFromName`, and also the import-only formats
* (`.xml`). For a file IMPORT only: an export never names one.
*/
function detectImportFormatFromName(name) {
	const found = detectFormatFromName(name);
	if (found) return found;
	const ext = extensionOf(name);
	if (ext === null) return null;
	for (const format of TABULAR_IMPORT_ONLY_FORMATS) if (TABULAR_IMPORT_FILE_EXTENSIONS_BY_FORMAT[format].includes(ext)) return format;
	return null;
}
/**
* The lower-cased extension (with its dot) of a file name, a path or a URL:
* any query string or fragment dropped, then the last path segment's.
*/
function extensionOf(name) {
	const base = (name.trim().split(/[?#]/, 1)[0] ?? "").split(/[\\/]/).pop() ?? "";
	const dot = base.lastIndexOf(".");
	return dot < 0 ? null : base.slice(dot).toLowerCase();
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
export { DEFAULT_TRANSFER_LIMITS, TABULAR_FORMATS, TABULAR_IMPORT_FORMATS, TRANSFER_ENTITIES, detectFormatFromName, detectImportFormatFromName, isGoogleErrorBody };