import { isGoogleErrorBody } from "./formats-v_VTIIlk.js";
import { client } from "./dist-B7I1oxhj.js";

//#region ../sdk-public/dist/gen/tabular-transfer/functions.js
/** GET /v1/import/sheets-info */
const tabularTransferSheetsInfoV1 = (options) => {
	return (options?.client ?? client).get({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/import/sheets-info",
		...options
	});
};
/** GET /v1/import/{entity}/targets */
const tabularTransferTargetsV1 = (options) => {
	return (options?.client ?? client).get({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/import/{entity}/targets",
		...options
	});
};
/** POST /v1/import/{entity}/preview */
const tabularTransferPreviewV1 = (options) => {
	return (options?.client ?? client).post({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/import/{entity}/preview",
		...options
	});
};
/** POST /v1/import/{entity}/commit */
const tabularTransferCommitV1 = (options) => {
	return (options?.client ?? client).post({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/import/{entity}/commit",
		...options
	});
};
/** POST /v1/export/{entity} */
const tabularTransferExportV1 = (options) => {
	return (options?.client ?? client).post({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/export/{entity}",
		...options
	});
};
/** POST /v1/export/{entity}/stream */
const tabularTransferExportStreamV1 = (options) => {
	return (options?.client ?? client).post({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/export/{entity}/stream",
		...options
	});
};

//#endregion
//#region src/commands/googleError.ts
/** The fixed hint for each code; the connect codes add the connect link. */
const HINTS = {
	GOOGLE_NOT_CONNECTED: "Connect your Google account to Levr in the browser, then run the command again.",
	GOOGLE_RECONNECT_REQUIRED: "Google no longer accepts Levr’s access for your account. Reconnect it in the browser, then run the command again.",
	SHEET_NOT_GRANTED: "Levr can only open spreadsheets you picked or created with Levr. Pick the sheet in the Levr web app (Import → Google Sheets), or share it as \"anyone with the link\" and pass that URL.",
	SHEET_READ_ONLY: "You can view this spreadsheet but not edit it. Export to a new spreadsheet with --sheets-new, or ask its owner for edit access.",
	GOOGLE_NOT_CONFIGURED: "Google Sheets is not configured on this Levr server. Import or export a file instead (csv, xlsx, json, ndjson, jsonl or yaml).",
	GOOGLE_UNAVAILABLE: "Google did not answer. Nothing was changed; try again in a minute."
};
/** The codes a browser (re)connect fixes. */
const CONNECT_CODES = new Set(["GOOGLE_NOT_CONNECTED", "GOOGLE_RECONNECT_REQUIRED"]);
/**
* Print a Google error: the server's message, the fixed hint for its code,
* and for GOOGLE_NOT_CONNECTED / GOOGLE_RECONNECT_REQUIRED the `connect_url`
* plus "Run `levr google connect`". Exits non-zero.
*/
function printGoogleError(body, ctx) {
	ctx.logger.error(`${body.code}: ${body.message}`);
	ctx.logger.info(HINTS[body.code]);
	if (CONNECT_CODES.has(body.code)) {
		if (body.connect_url) ctx.logger.info(`Connect Google: ${body.connect_url}`);
		ctx.logger.info("Run `levr google connect` to open that page.");
	}
	ctx.process.exitCode = 1;
}

//#endregion
//#region src/utils/transfer-api.ts
/** A non-2xx answer from the transfer API. */
var TransferApiError = class extends Error {
	constructor(status, code, message, body) {
		super(message);
		this.status = status;
		this.code = code;
		this.body = body;
		this.name = "TransferApiError";
	}
	/** The Google error this answer carries, if it is one. */
	get google() {
		return isGoogleErrorBody(this.body) ? this.body : null;
	}
	/** A detail field of the body (`estimate`, `last_seq`, `command`, …). */
	detail(key) {
		return this.body !== null && typeof this.body === "object" ? this.body[key] : void 0;
	}
};
function asRecord(value) {
	return value !== null && typeof value === "object" ? value : {};
}
/** Build the error for one failed SDK result. */
function apiErrorOf(status, body) {
	const record = asRecord(body);
	const code = typeof record["error_code"] === "string" ? record["error_code"] : isGoogleErrorBody(body) ? body.code : null;
	const raw = record["message"];
	return new TransferApiError(status, code, typeof raw === "string" ? raw : Array.isArray(raw) ? raw.map(String).join("; ") : typeof body === "string" && body.trim() !== "" ? body.trim().slice(0, 500) : `HTTP ${status}`, body);
}
/** The data of a 2xx result; any other result throws `TransferApiError`. */
function unwrap(result) {
	const status = result.response?.status ?? 0;
	if (result.error !== void 0 || status < 200 || status >= 300) throw apiErrorOf(status, result.error);
	return result.data;
}
async function getTargets(entity) {
	return unwrap(await tabularTransferTargetsV1({ path: { entity } })).fields ?? [];
}
async function getSheetsInfo() {
	return unwrap(await tabularTransferSheetsInfoV1({}));
}
async function previewSheetsImport(entity, body) {
	return unwrap(await tabularTransferPreviewV1({
		path: { entity },
		body,
		requestValidator: void 0
	}));
}
async function commitSheetsImport(entity, body) {
	return unwrap(await tabularTransferCommitV1({
		path: { entity },
		body,
		requestValidator: void 0
	}));
}
/** `POST /v1/export/:entity` with format=sheets: `{ sheet_url, spreadsheet_id }`. */
async function exportToSheets(entity, body) {
	return unwrap(await tabularTransferExportV1({
		path: { entity },
		body,
		requestValidator: void 0
	}));
}

//#endregion
export { TransferApiError, apiErrorOf, commitSheetsImport, exportToSheets, getSheetsInfo, getTargets, previewSheetsImport, printGoogleError, tabularTransferCommitV1, tabularTransferExportStreamV1, tabularTransferExportV1, tabularTransferPreviewV1, tabularTransferSheetsInfoV1, tabularTransferTargetsV1, unwrap };