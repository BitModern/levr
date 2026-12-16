import { detectImportFormatFromName } from "./formats-v_VTIIlk.js";
import "./gate-op-Dq1Xue2z.js";
import "./package-BGGOwpPp.js";
import { client } from "./dist-B7I1oxhj.js";
import { uploadAttachment } from "./sdk-client-CfdrWLrx.js";
import { TransferApiError, apiErrorOf, commitSheetsImport, getTargets, previewSheetsImport, printGoogleError, unwrap } from "./transfer-api-DQUY7u2o.js";
import { resolveTeamId } from "./resolve-team-BBnhLi00.js";
import "./token-refresh-CCeR9BLK.js";
import { getTeamId } from "./env-MrYdY4oJ.js";
import "./resolve-token-Bl6BL_uX.js";
import "./workspace-store-Rhk-YWiA.js";
import "./resolve-workspace-BRX9DVk5.js";
import "./dist-umDil97g.js";
import { connect } from "./connect-BsJCQbq3.js";
import { sleep } from "./sleep-V6NckQiv.js";
import { MappingFileError, mappingFileColumnOverrides, mergeMappingFileValues, mergeValueMaps, parseMappingFile } from "./dist-CLKTcA9n.js";
import "./verification-technique-BdGhHQpT.js";
import { HeaderUnion, normalizeHeaders, setRowCell } from "./headers-BvjA3ZKD.js";
import chalk from "chalk";
import { createReadStream, createWriteStream } from "node:fs";
import { basename, join, posix, win32 } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { mkdtemp, open, readFile, rm, stat, writeFile } from "node:fs/promises";
import { Readable, pipeline } from "node:stream";
import { pipeline as pipeline$1 } from "node:stream/promises";
import { createInterface } from "node:readline/promises";
import { createReadStream as createReadStream$1, createWriteStream as createWriteStream$1, promises as promises$1 } from "fs";
import { Readable as Readable$1, Transform, pipeline as pipeline$2 } from "stream";
import { parse } from "csv-parse";
import streamJson from "stream-json";
import StreamArray from "stream-json/streamers/StreamArray.js";
import streamJsonPick from "stream-json/filters/Pick.js";
import { TextDecoder } from "util";
import { tmpdir as tmpdir$1 } from "os";
import { join as join$1 } from "path";
import { randomBytes as randomBytes$1 } from "crypto";
import { pipeline as pipeline$3 } from "stream/promises";
import { createInflateRaw } from "node:zlib";

//#region ../sdk-public/dist/gen/transfer-session/functions.js
/** POST /v1/import/{entity}/mapping-proposals */
const transferSessionMappingProposalsV1 = (options) => {
	return (options?.client ?? client).post({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/import/{entity}/mapping-proposals",
		...options
	});
};
/** POST /v1/import/{entity}/sessions */
const transferSessionOpenV1 = (options) => {
	return (options?.client ?? client).post({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/import/{entity}/sessions",
		...options
	});
};
/** GET /v1/import/{entity}/sessions/{id} */
const transferSessionStatusV1 = (options) => {
	return (options?.client ?? client).get({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/import/{entity}/sessions/{id}",
		...options
	});
};
/** POST /v1/import/{entity}/sessions/{id}/batches */
const transferSessionApplyBatchV1 = (options) => {
	return (options?.client ?? client).post({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/import/{entity}/sessions/{id}/batches",
		...options
	});
};
/** POST /v1/import/{entity}/sessions/{id}/complete */
const transferSessionCompleteV1 = (options) => {
	return (options?.client ?? client).post({
		security: [{
			scheme: "bearer",
			type: "http"
		}],
		url: "/v1/import/{entity}/sessions/{id}/complete",
		...options
	});
};

//#endregion
//#region ../tabular/dist/sanitize.js
/** A csv cell the writer guarded: one tab, then a trigger character. */
const GUARDED_CSV_CELL = /^\t[=+\-@\t\r]/;
/** The csv reader's inverse of `sanitizeCell` for a quoted cell. */
function unsanitizeCsvCell(value) {
	return GUARDED_CSV_CELL.test(value) ? value.slice(1) : value;
}

//#endregion
//#region ../tabular/dist/read/errors.js
var TabularReadError = class extends Error {
	code;
	/**
	* 1-based ordinal of the data row the failure belongs to (the row that
	* was being read). 0 when the failure happened before any row, e.g. an
	* unreadable path.
	*/
	rowNumber;
	constructor(code, rowNumber = 0, message, options) {
		super(message ?? (rowNumber > 0 ? `${code} at row ${rowNumber}` : code), options);
		this.name = "TabularReadError";
		this.code = code;
		this.rowNumber = rowNumber;
	}
};
function isTabularReadError(value) {
	return value instanceof TabularReadError;
}

//#endregion
//#region ../tabular/dist/read/encoding.js
/** The longest label a caller may send (WHATWG labels are all shorter). */
const MAX_ENCODING_LABEL_LENGTH = 64;
/**
* The encodings the detector chooses between when a file is not UTF-8, in
* tie-break order (the most common first).
*/
const DETECTED_SINGLE_BYTE_ENCODINGS = [
	"windows-1252",
	"macintosh",
	"windows-1251"
];
/**
* The canonical WHATWG name for a label this runtime can decode, or null
* (unknown label, or a legacy encoding missing from a small-ICU build).
*/
function resolveEncodingLabel(label) {
	const trimmed = label.trim();
	if (!trimmed || trimmed.length > MAX_ENCODING_LABEL_LENGTH) return null;
	try {
		return new TextDecoder(trimmed).encoding;
	} catch {
		return null;
	}
}
/** The canonical name for a caller's label; UNSUPPORTED_ENCODING otherwise. */
function requireEncodingLabel(label) {
	const resolved = resolveEncodingLabel(label);
	if (resolved === null) throw new TabularReadError("UNSUPPORTED_ENCODING", 0, `Unknown or unsupported encoding "${label.slice(0, MAX_ENCODING_LABEL_LENGTH)}"; use a label such as utf-8, windows-1252, macintosh or windows-1251.`);
	return resolved;
}
/**
* The warning a caller shows for an unsure detection, else null. One
* sentence naming the encoding used and how to override it.
*/
function encodingWarning(detection) {
	if (detection.confident) return null;
	const others = (detection.candidates ?? []).map((c) => c.encoding).filter((e) => e !== detection.encoding);
	const alternatives = others.length > 0 ? ` (or ${others.join(", ")})` : "";
	return `The file is not UTF-8 and its encoding could not be detected with confidence; it was read as ${detection.encoding}. If characters look wrong, set the encoding option to the file's encoding${alternatives}.`;
}
/** High-byte occurrences the detector scores (enough for any real file). */
const MAX_SAMPLES = 2e4;
/** CR line endings with no LF at all: Excel for Mac's CSV (Macintosh). */
const CR_ONLY_MAC_BONUS = 3;
/** The winner must lead the runner-up by at least this to be confident. */
const CONFIDENT_MARGIN = 2;
/**
* Punctuation and symbols real text uses (bullets, dashes, typographic
* quotes, currency, degree, copyright, ...). Anything else outside letters
* counts against a candidate.
*/
const COMMON_PUNCTUATION = new Set(Array.from("•·–—‘’‚“”„…€£¢«»°©®™§¶†‡±×÷¡¿¹²³¼½¾µ\xA0"));
function scriptOf(ch) {
	if (!/\p{L}/u.test(ch)) return null;
	if (/\p{Script=Latin}/u.test(ch)) return "latin";
	if (/\p{Script=Cyrillic}/u.test(ch)) return "cyrillic";
	if (/\p{Script=Greek}/u.test(ch)) return "greek";
	return "other";
}
const isLower = (ch) => /\p{Ll}/u.test(ch);
const isUpper = (ch) => /\p{Lu}/u.test(ch);
const isNonAsciiLetter = (ch) => ch.length > 0 && ch.charCodeAt(0) > 127 && /\p{L}/u.test(ch);
/** A letter, digit or space: the text a typographic mark sits inside. */
const isTextNeighbour = (ch) => /^[\p{L}\p{N} ]$/u.test(ch);
/**
* How plausible one decoded non-ASCII character is between its neighbours.
* A letter scores when it sits in a word of its own script with ordinary
* casing; a control, replacement or unassigned character scores worst.
*/
function plausibility(c, p, n) {
	if (c === "�" || /[\p{Cc}\p{Cn}\p{Co}]/u.test(c)) return -5;
	const script = scriptOf(c);
	if (script !== null) {
		for (const neighbour of [p, n]) {
			const other = scriptOf(neighbour);
			if (other !== null && other !== script) return -3;
		}
		if (isUpper(c) && isLower(p)) return -2;
		if (isLower(c) && isUpper(n)) return -2;
		if (script === "latin") {
			const runs = [p, n].filter(isNonAsciiLetter).length;
			if (runs === 2) return -1;
			if (runs === 1) return 0;
		}
		return 2;
	}
	if (!COMMON_PUNCTUATION.has(c)) return -1;
	return isTextNeighbour(p) && isTextNeighbour(n) ? 2 : 1;
}
/** Each byte 0x00-0xFF as one character of a single-byte encoding. */
function byteTable(encoding) {
	let decoder;
	try {
		decoder = new TextDecoder(encoding);
	} catch {
		return null;
	}
	const table = [];
	for (let b = 0; b < 256; b++) table.push(decoder.decode(Uint8Array.of(b)));
	return table;
}
let tables = null;
function candidateTables() {
	if (tables === null) {
		tables = /* @__PURE__ */ new Map();
		for (const encoding of DETECTED_SINGLE_BYTE_ENCODINGS) {
			const table = byteTable(encoding);
			if (table) tables.set(encoding, table);
		}
	}
	return tables;
}
/**
* Detects a CSV file's encoding from its bytes in one pass, chunk by chunk,
* holding O(1) of the file: a UTF-8 validity check, the line-ending counts
* and up to MAX_SAMPLES (previous, high, next) byte triples.
*/
var EncodingSniffer = class {
	utf8 = new TextDecoder("utf-8", { fatal: true });
	validUtf8 = true;
	head = [];
	samples = [];
	pending = null;
	prev = -1;
	cr = 0;
	lf = 0;
	push(chunk) {
		if (this.validUtf8) try {
			this.utf8.decode(chunk, { stream: true });
		} catch {
			this.validUtf8 = false;
		}
		for (const byte of chunk) {
			if (this.head.length < 3) this.head.push(byte);
			if (this.pending) {
				this.samples.push([
					this.pending[0],
					this.pending[1],
					byte
				]);
				this.pending = null;
			}
			if (byte >= 128 && this.samples.length < MAX_SAMPLES) this.pending = [this.prev, byte];
			if (byte === 13) this.cr++;
			else if (byte === 10) this.lf++;
			this.prev = byte;
		}
	}
	result() {
		const bom = this.bom();
		if (bom) return {
			encoding: bom,
			source: "bom",
			confident: true
		};
		if (this.validUtf8) try {
			this.utf8.decode();
		} catch {
			this.validUtf8 = false;
		}
		if (this.validUtf8) return {
			encoding: "utf-8",
			source: "utf-8",
			confident: true
		};
		if (this.pending) {
			this.samples.push([
				this.pending[0],
				this.pending[1],
				-1
			]);
			this.pending = null;
		}
		return this.scoreCandidates();
	}
	bom() {
		const [a, b, c] = this.head;
		if (a === 239 && b === 187 && c === 191) return "utf-8";
		if (a === 255 && b === 254) return "utf-16le";
		if (a === 254 && b === 255) return "utf-16be";
		return null;
	}
	scoreCandidates() {
		const crOnly = this.cr > 0 && this.lf === 0;
		const scores = [];
		for (const [encoding, table$1] of candidateTables()) {
			if (encoding === "macintosh" && this.lf > 0) continue;
			const charOf = (byte) => byte < 0 ? "" : table$1[byte];
			let score = 0;
			for (const [p, c, n] of this.samples) score += plausibility(charOf(c), charOf(p), charOf(n));
			if (crOnly && encoding === "macintosh") score += CR_ONLY_MAC_BONUS;
			scores.push({
				encoding,
				score
			});
		}
		if (scores.length === 0) return {
			encoding: "utf-8",
			source: "detected",
			confident: false
		};
		scores.sort((x, y) => y.score - x.score);
		const [best] = scores;
		const table = candidateTables();
		const highBytes = new Set(this.samples.map(([, c]) => c));
		const decodesAlike = (a, b) => {
			const [ta, tb] = [table.get(a), table.get(b)];
			for (const byte of highBytes) if (ta?.[byte] !== tb?.[byte]) return false;
			return true;
		};
		const rival = scores.slice(1).find((c) => !decodesAlike(best.encoding, c.encoding));
		const confident = best.score > 0 && (rival === void 0 || best.score - rival.score >= CONFIDENT_MARGIN);
		return {
			encoding: best.encoding,
			source: "detected",
			confident,
			candidates: scores
		};
	}
};
/**
* A byte stream transcoded to UTF-8 (the bytes csv-parse reads), or null
* when the source is already UTF-8 and passes through untouched.
*/
function utf8Transcoder(encoding) {
	if (encoding === "utf-8") return null;
	const decoder = new TextDecoder(encoding);
	return new Transform({
		transform(chunk, _encoding, callback) {
			callback(null, Buffer.from(decoder.decode(chunk, { stream: true }), "utf8"));
		},
		flush(callback) {
			const tail = decoder.decode();
			callback(null, tail ? Buffer.from(tail, "utf8") : void 0);
		}
	});
}

//#endregion
//#region ../tabular/dist/read/xml-parser.js
/** The longest start tag read, `<` to `>` (64 KiB). */
const XML_MAX_TAG_LENGTH = 64 * 1024;
/** The most attributes one element may carry. */
const XML_MAX_ATTRIBUTES = 64;
/**
* The deepest element nesting read (the root is depth 1). A Zephyr export
* nests about 8 deep (`project/testCases/testCase/testDataWrapper/
* testDataRow/testDataColumns/testData/value`); its rich text is CDATA, not
* elements. Past this the document is MALFORMED: it also bounds the
* recursion of `richTextOf`, which would otherwise overflow the stack on a
* few hundred KB of nested elements (ENG-21239 F-002).
*/
const XML_MAX_DEPTH = 256;
/**
* The most elements one document may hold, checked as each is opened, so a
* document of tiny elements (`<a/>` repeated: 16M of them in 64 MiB) is
* refused with TOO_LARGE before the tree outgrows the heap (F-023).
*
* Why 4,000,000: the largest XML read is `XML_MAX_BYTES` (64 MiB). Zephyr's
* densest markup is a data-table cell (`<testData index="0"><name>…</name>
* <type>…</type><value>…</value></testData>`, about 29 bytes an element
* even unindented); the real exports measure 35-44 bytes an element. So the
* largest legitimate export holds about 2.3M elements, and 4M (one element
* per 16.8 bytes of a 64 MiB file) leaves room above it while cutting the
* worst case to a quarter.
*/
const XML_MAX_ELEMENTS = 4e6;
function isElement(node) {
	return typeof node === "object" && "name" in node;
}
/** The first child element named `name`. */
function child(el, name) {
	if (!el) return null;
	for (const c of el.children) if (isElement(c) && c.name === name) return c;
	return null;
}
/** Every child element named `name`. */
function children(el, name) {
	if (!el) return [];
	return el.children.filter((c) => isElement(c) && c.name === name);
}
function attr(el, name) {
	return Object.prototype.hasOwnProperty.call(el.attrs, name) ? el.attrs[name] ?? null : null;
}
/** The element's own text (text and CDATA children), trimmed. */
function textOf(el) {
	if (!el) return "";
	return el.children.map((c) => typeof c === "string" ? c : isElement(c) ? "" : c.cdata).join("").trim();
}
/**
* A data value as written, NOT trimmed (F-015: a whitespace-only test-data
* value is data). With CDATA, the CDATA sections plus any text that is not
* only the whitespace a pretty-printer puts around them; else the text.
*/
function valueTextOf(el) {
	if (!el) return "";
	const hasCdata = el.children.some((c) => typeof c !== "string" && !isElement(c));
	return el.children.map((c) => typeof c === "string" ? hasCdata && c.trim() === "" ? "" : c : isElement(c) ? "" : c.cdata).join("");
}
/**
* A rich-text (HTML) element's content, trimmed: CDATA as written (it is
* the vendor's HTML), and any nested element (markup written as XML rather
* than inside CDATA, e.g. `<description>Insert <var>User</var></description>`)
* serialised back as markup, so the importer's HTML→markdown step sees it.
* Text is always text: its `<`, `>`, `&` are re-escaped, so an escaped
* `Type &lt;b&gt;x&lt;/b&gt;` reaches the HTML step as entities, never as
* tags (F-014).
*/
function richTextOf(el) {
	if (!el) return "";
	return serializeChildren(el).trim();
}
/**
* A script that is plain text, not HTML (a Gherkin BDD script): its text
* and CDATA as written, trimmed, so `<placeholder>`s and a doc string's
* literal payload stay as the author typed them. Nested elements make it
* markup, read as `richTextOf` reads it.
*/
function scriptTextOf(el) {
	if (!el) return "";
	return el.children.some(isElement) ? richTextOf(el) : textOf(el);
}
function escapeText(value) {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function serializeChildren(el) {
	return el.children.map((c) => {
		if (typeof c === "string") return escapeText(c);
		if (!isElement(c)) return c.cdata;
		const attrs = Object.entries(c.attrs).map(([k, v]) => ` ${k}="${v.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"`).join("");
		return c.children.length === 0 ? `<${c.name}${attrs}/>` : `<${c.name}${attrs}>${serializeChildren(c)}</${c.name}>`;
	}).join("");
}
function malformed(message) {
	return new TabularReadError("MALFORMED", 0, `The XML file could not be read: ${message}.`);
}
const NAME = /^[A-Za-z_:][\w.:-]*/;
/**
* Parse an XML document into its root element. Throws MALFORMED, or
* TOO_LARGE past `maxElements`.
*/
function parseXml(input, opts = {}) {
	const maxDepth = opts.maxDepth ?? XML_MAX_DEPTH;
	const maxElements = opts.maxElements ?? XML_MAX_ELEMENTS;
	const src = input.charCodeAt(0) === 65279 ? input.slice(1) : input;
	const stack = [];
	let elements = 0;
	let root = null;
	let i = 0;
	const len = src.length;
	const appendText = (value, raw) => {
		const top = stack[stack.length - 1];
		if (!top) {
			if (raw || value.trim().length > 0) throw malformed("text outside the root element");
			return;
		}
		if (raw) {
			top.children.push({ cdata: value });
			return;
		}
		const last = top.children[top.children.length - 1];
		if (typeof last === "string") top.children[top.children.length - 1] = last + value;
		else top.children.push(value);
	};
	while (i < len) {
		const lt = src.indexOf("<", i);
		if (lt < 0) {
			appendText(decodeEntities(src.slice(i)), false);
			break;
		}
		if (lt > i) appendText(decodeEntities(src.slice(i, lt)), false);
		i = lt;
		if (src.startsWith("<?", i)) {
			const end = src.indexOf("?>", i + 2);
			if (end < 0) throw malformed("an unterminated processing instruction");
			i = end + 2;
		} else if (src.startsWith("<!--", i)) {
			const end = src.indexOf("-->", i + 4);
			if (end < 0) throw malformed("an unterminated comment");
			i = end + 3;
		} else if (src.startsWith("<![CDATA[", i)) {
			const end = src.indexOf("]]>", i + 9);
			if (end < 0) throw malformed("an unterminated CDATA section");
			appendText(src.slice(i + 9, end), true);
			i = end + 3;
		} else if (src.startsWith("<!", i)) throw malformed("a DOCTYPE or declaration, which an export never has");
		else if (src.startsWith("</", i)) {
			const end = src.indexOf(">", i + 2);
			if (end < 0) throw malformed("an unterminated closing tag");
			const name = src.slice(i + 2, end).trim();
			const open$1 = stack.pop();
			if (!open$1 || open$1.name !== name) throw malformed(`</${name}> closes ${open$1 ? `<${open$1.name}>` : "nothing"}`);
			if (stack.length === 0) root = open$1;
			i = end + 1;
		} else {
			const limit = Math.min(len, i + XML_MAX_TAG_LENGTH);
			let j = i + 1;
			let quote = null;
			for (; j < limit; j++) {
				const ch = src[j];
				if (quote) {
					if (ch === quote) quote = null;
				} else if (ch === "\"" || ch === "'") quote = ch;
				else if (ch === ">") break;
			}
			if (j >= limit) throw malformed(limit < len ? `a tag over ${XML_MAX_TAG_LENGTH} characters at offset ${i}` : "an unterminated tag");
			let body = src.slice(i + 1, j);
			const selfClosing = body.endsWith("/");
			if (selfClosing) body = body.slice(0, -1);
			const nameMatch = NAME.exec(body);
			if (!nameMatch) throw malformed(`a tag with no name at offset ${i}`);
			if (root) throw malformed("a second root element");
			if (stack.length + 1 > maxDepth) throw malformed(`elements nested deeper than ${maxDepth} levels`);
			elements++;
			if (elements > maxElements) throw new TabularReadError("TOO_LARGE", 0, `The XML file has over ${maxElements} elements; an XML import reads up to ${maxElements}. Export fewer test cases per file, or export as CSV.`);
			const el = {
				name: nameMatch[0],
				attrs: parseAttributes(body, nameMatch[0].length),
				children: []
			};
			const parent = stack[stack.length - 1];
			if (parent) parent.children.push(el);
			if (selfClosing) {
				if (!parent) root = el;
			} else stack.push(el);
			i = j + 1;
		}
	}
	if (stack.length > 0) throw malformed(`<${stack[stack.length - 1].name}> is never closed`);
	if (!root) throw malformed("no root element");
	return root;
}
/** Whitespace, then `name="value"` or `name='value'`, at `lastIndex` only. */
const ATTRIBUTE = /\s+([A-Za-z_:][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
const TRAILING_SPACE = /\s*$/y;
/**
* The attributes of a tag body from `start` (just after the tag name), in
* ONE linear pass: each attribute must begin exactly where the previous one
* ended, so anything that is not `name="value"` fails at once.
*/
function parseAttributes(body, start) {
	const attrs = Object.create(null);
	let count = 0;
	let pos = start;
	while (pos < body.length) {
		ATTRIBUTE.lastIndex = pos;
		const match = ATTRIBUTE.exec(body);
		if (!match) {
			TRAILING_SPACE.lastIndex = pos;
			TRAILING_SPACE.exec(body);
			if (TRAILING_SPACE.lastIndex === body.length) break;
			throw malformed(`an attribute that is not name="value" (${body.slice(pos, pos + 40).trim()})`);
		}
		count++;
		if (count > XML_MAX_ATTRIBUTES) throw malformed(`an element with over ${XML_MAX_ATTRIBUTES} attributes`);
		const name = match[1];
		if (Object.prototype.hasOwnProperty.call(attrs, name)) throw malformed(`a repeated attribute ${name}`);
		attrs[name] = decodeEntities(match[2] ?? match[3] ?? "");
		pos = ATTRIBUTE.lastIndex;
	}
	return attrs;
}
const ENTITIES = {
	lt: "<",
	gt: ">",
	amp: "&",
	quot: "\"",
	apos: "'"
};
/** The five predefined entities and numeric references; others kept as is. */
function decodeEntities(value) {
	return value.replace(/&(#x[0-9a-fA-F]+|#\d+|[A-Za-z]+);/g, (whole, ref) => {
		if (ref.startsWith("#x") || ref.startsWith("#X")) return safeCodePoint(parseInt(ref.slice(2), 16), whole);
		if (ref.startsWith("#")) return safeCodePoint(parseInt(ref.slice(1), 10), whole);
		return (Object.prototype.hasOwnProperty.call(ENTITIES, ref) ? ENTITIES[ref] : void 0) ?? whole;
	});
}
function safeCodePoint(code, fallback) {
	return Number.isInteger(code) && code > 0 && code <= 1114111 ? String.fromCodePoint(code) : fallback;
}

//#endregion
//#region ../tabular/dist/read/source.js
/** Fails before the first row when a path cannot be opened as a file. */
async function assertReadablePath(path$1) {
	try {
		if (!(await promises$1.stat(path$1)).isFile()) throw new TabularReadError("SOURCE_UNREADABLE", 0, `Not a file: ${path$1}`);
		await promises$1.access(path$1);
	} catch (error) {
		if (error instanceof TabularReadError) throw error;
		const code = error.code;
		throw new TabularReadError("SOURCE_UNREADABLE", 0, code === "ENOENT" ? `File not found: ${path$1}` : `Cannot open ${path$1}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
	}
}
/**
* An in-memory or already-open source as a byte stream. A path is opened by
* the reader itself (read-rows.ts `openStream`, with `createReadStream`).
*/
function openNonPathSource(source) {
	if (source instanceof Readable$1) return source;
	if (source instanceof Uint8Array) return Readable$1.from([Buffer.from(source)]);
	throw new TabularReadError("SOURCE_UNREADABLE", 0, "A source must be a Buffer, a Readable or a file path");
}
/** The whole source as text (YAML only; see the module comment). */
async function readSourceText(source) {
	if (typeof source === "string") {
		await assertReadablePath(source);
		return promises$1.readFile(source, "utf8");
	}
	if (source instanceof Uint8Array) return Buffer.from(source).toString("utf8");
	const chunks = [];
	for await (const chunk of openNonPathSource(source)) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
	return Buffer.concat(chunks).toString("utf8");
}
/**
* The source as a file on disk. xlsx needs random access (the zip central
* directory sits at the end), so a Buffer or Readable is spooled to a temp
* file first; a path is used as is.
*/
async function sourceAsFile(source, extension) {
	if (typeof source === "string") {
		await assertReadablePath(source);
		return {
			path: source,
			cleanup: () => Promise.resolve()
		};
	}
	const path$1 = join$1(tmpdir$1(), `tabular-${randomBytes$1(16).toString("hex")}${extension}`);
	const cleanup = async () => {
		await promises$1.rm(path$1, { force: true });
	};
	try {
		await pipeline$3(openNonPathSource(source), createWriteStream$1(path$1));
	} catch (error) {
		await cleanup();
		throw new TabularReadError("SOURCE_UNREADABLE", 0, `Could not read the source: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
	}
	return {
		path: path$1,
		cleanup
	};
}

//#endregion
//#region ../tabular/dist/read/data-set-limits.js
/**
* The bounds on one Levr data set built from an import (ENG-21239 F-015):
* the ONE copy, read by the Zephyr XML reader while it builds a test's data
* table and by the backender's test-case assembler when it turns that table
* into a data set, so the two can never disagree about what fits.
*/
const DATA_SET_TABLE_LIMITS = {
	nameLength: 255,
	columns: 100,
	rows: 1e4,
	columnNameLength: 255
};
/**
* The bounds on EVERY data set of one import together (R3 F-017, F-129):
* a row filled out to every column is `columns` cells, so many sparse
* tables that each pass `DATA_SET_TABLE_LIMITS` must still not fill out
* past these. The Zephyr XML reader and the backender's test-case
* assembler both read them.
*/
const DATA_SET_BATCH_LIMITS = { totalCells: 5e6 };

//#endregion
//#region ../tabular/dist/read/zephyr-xml.js
/** The columns, named as Zephyr's CSV export names them. */
const ZEPHYR_XML_COLUMNS = {
	key: "Key",
	name: "Name",
	status: "Status",
	precondition: "Precondition",
	objective: "Objective",
	folder: "Folder",
	priority: "Priority",
	component: "Component",
	labels: "Labels",
	owner: "Owner",
	estimatedTime: "Estimated Time",
	issues: "Coverage (Issues)",
	pages: "Coverage (Pages)",
	step: "Test Script (Step-by-Step) - Step",
	testData: "Test Script (Step-by-Step) - Test Data",
	expectedResult: "Test Script (Step-by-Step) - Expected Result",
	plainText: "Test Script (Plain Text)",
	bdd: "Test Script (BDD)",
	dataTable: "Test Data Table",
	emptyFolder: "Empty Folder"
};
const C = ZEPHYR_XML_COLUMNS;
/** The fixed columns, in output order (custom fields follow `Labels`). */
const BASE_COLUMNS = [
	C.key,
	C.name,
	C.status,
	C.precondition,
	C.objective,
	C.folder,
	C.priority,
	C.component,
	C.labels,
	C.owner,
	C.estimatedTime,
	C.issues,
	C.pages
];
const SCRIPT_COLUMNS = [
	C.step,
	C.testData,
	C.expectedResult,
	C.plainText,
	C.bdd,
	C.dataTable,
	C.emptyFolder
];
/**
* Bounds on one test case's data table, checked WHILE it is built (before
* any row is filled out to every column): the importer's data set limits
* (`DATA_SET_TABLE_LIMITS`, the one shared copy). `totalCells` bounds the
* filled-out cells of every table in one file together (parameter defaults
* included, R3 F-130). `tableChars` / `totalChars` bound the characters of
* the JSON a table is written as (one table, and every table of the file):
* a filled-out row repeats every column name, so a cell count alone does
* not bound it (R3 F-129).
*/
const ZEPHYR_XML_TABLE_LIMITS = {
	...DATA_SET_TABLE_LIMITS,
	totalCells: DATA_SET_BATCH_LIMITS.totalCells,
	tableChars: 64 * 1024 * 1024,
	totalChars: 128 * 1024 * 1024
};
/**
* Bounds on one folder path (R3 F-126): Levr folders nest at most 100 deep
* (`MAX_FOLDER_CASCADE_DEPTH`), and a path longer than 4,096 characters is
* no folder tree anyone exported. Past either the file is TOO_LARGE.
*/
const ZEPHYR_XML_FOLDER_LIMITS = {
	depth: 100,
	length: 4096
};
/** Whether a parsed root is a Zephyr Scale export (Cloud or Data Center). */
function isZephyrScaleXml(root) {
	return root.name === "project" && (child(root, "projectKey") !== null || child(root, "projectId") !== null) && child(root, "testCases") !== null;
}
/** The Zephyr Scale entry of the `xml` container's vendor readers. */
const ZEPHYR_SCALE_XML_READER = {
	label: "Zephyr Scale test cases",
	matches: isZephyrScaleXml,
	read: zephyrRowStreamOf
};
/**
* The headers and lazily produced rows of a Zephyr Scale export's root
* (`isZephyrScaleXml`). The headers take one cheap pass over the custom
* field NAMES; nothing else is built until the rows are iterated.
*/
function zephyrRowStreamOf(root, opts = {}) {
	const testCases = children(child(root, "testCases"), "testCase");
	const customFields = [];
	const seenCustomFields = /* @__PURE__ */ new Set();
	for (const testCase of testCases) for (const field of customFieldNames(child(testCase, "customFields"))) {
		const column = customFieldColumn(field);
		if (!seenCustomFields.has(column)) {
			seenCustomFields.add(column);
			customFields.push(column);
		}
	}
	return {
		headers: [
			...BASE_COLUMNS,
			...customFields,
			...SCRIPT_COLUMNS
		],
		rows: zephyrRows(root, testCases, opts)
	};
}
/** The rows of a Zephyr Scale export, one test case at a time. */
function* zephyrRows(root, testCases, opts) {
	const L = ZEPHYR_XML_TABLE_LIMITS;
	const totalCells = opts.maxTotalCells ?? L.totalCells;
	const totalChars = opts.maxTotalChars ?? L.totalChars;
	const budget = {
		cells: totalCells,
		totalCells,
		chars: totalChars,
		totalChars,
		tableChars: opts.maxTableChars ?? L.tableChars
	};
	/** Every folder holding a test case, and its ancestors, as a trie. */
	const occupied = new FolderTrie();
	let emitted = 0;
	for (const testCase of testCases) {
		const rowNumber = emitted + 1;
		const key = attr(testCase, "key") ?? textOf(child(testCase, "key"));
		const name = textOf(child(testCase, "name"));
		const folder = normalizeFolder(textOf(child(testCase, "folder")), `test case ${key || "(no key)"}`, rowNumber);
		if (folder) occupied.add(folder);
		const first = {
			[C.key]: key,
			[C.name]: name,
			[C.status]: textOf(child(testCase, "status")),
			[C.precondition]: richTextOf(child(testCase, "precondition")),
			[C.objective]: richTextOf(child(testCase, "objective")),
			[C.folder]: folder,
			[C.priority]: textOf(child(testCase, "priority")),
			[C.component]: textOf(child(testCase, "component")),
			[C.labels]: listOf(child(testCase, "labels"), "label").join(","),
			[C.owner]: textOf(child(testCase, "owner")),
			[C.estimatedTime]: textOf(child(testCase, "estimatedTime")),
			[C.issues]: issueKeys(child(testCase, "issues")).join(", "),
			[C.pages]: listOf(child(testCase, "confluencePageLinks"), "confluencePageLink").join(", ")
		};
		for (const [field, value] of customFieldsOf(child(testCase, "customFields"))) first[customFieldColumn(field)] = value;
		const table = dataTableOf(testCase, key, name, budget, rowNumber);
		if (table) first[C.dataTable] = JSON.stringify(table);
		const script = child(testCase, "testScript");
		const type = (script ? attr(script, "type") : null)?.toLowerCase();
		const out = [];
		if (script && type === "steps") {
			const steps = byIndex(children(child(script, "steps"), "step"));
			if (steps.length === 0) out.push(first);
			steps.forEach((step, i) => {
				const stepCells = {
					[C.step]: richTextOf(child(step, "description")),
					[C.testData]: richTextOf(child(step, "testData")),
					[C.expectedResult]: richTextOf(child(step, "expectedResult"))
				};
				out.push(i === 0 ? {
					...first,
					...stepCells
				} : {
					[C.key]: key,
					...stepCells
				});
			});
		} else if (script && type === "plain") out.push({
			...first,
			[C.plainText]: richTextOf(child(script, "details"))
		});
		else if (script && type === "bdd") out.push({
			...first,
			[C.bdd]: scriptTextOf(child(script, "details"))
		});
		else if (script) {
			const content = richTextOf(child(script, "details")) || richTextOf(script);
			out.push(content ? {
				...first,
				[C.plainText]: content
			} : first);
		} else out.push(first);
		for (const row of out) {
			emitted++;
			yield row;
		}
	}
	const declared = children(child(root, "folders"), "folder").map((f) => normalizeFolder(attr(f, "fullPath") ?? textOf(f), "a folder", 0)).filter((f) => f.length > 0);
	const emptyFolders = [...new Set(declared)].filter((folder) => !occupied.has(folder)).sort();
	for (const folder of emptyFolders) yield { [C.emptyFolder]: folder };
}
/**
* Folder paths and every ancestor of each, in a trie of segments (R3
* F-126): adding or looking up a path is one step per segment, never a
* re-join of its prefixes, so a deep path costs its length, not its square.
*/
var FolderTrie = class {
	root = /* @__PURE__ */ new Map();
	add(path$1) {
		let level = this.root;
		for (const segment of path$1.split("/")) {
			let node = level.get(segment);
			if (!node) {
				node = /* @__PURE__ */ new Map();
				level.set(segment, node);
			}
			level = node;
		}
	}
	has(path$1) {
		let level = this.root;
		for (const segment of path$1.split("/")) {
			level = level.get(segment);
			if (!level) return false;
		}
		return true;
	}
};
/**
* A folder path without a leading or trailing `/`, segments trimmed.
* TOO_LARGE past `ZEPHYR_XML_FOLDER_LIMITS` (R3 F-126), naming `owner`.
*/
function normalizeFolder(path$1, owner, rowNumber) {
	const F = ZEPHYR_XML_FOLDER_LIMITS;
	const segments = path$1.split("/").map((segment) => segment.trim()).filter((segment) => segment.length > 0);
	const tooLarge = (why) => new TabularReadError("TOO_LARGE", rowNumber, `The folder of ${owner} (${truncate(segments.slice(0, 5).join("/"), 80)}…) has ${why}; a folder path takes at most ${F.depth} levels and ${F.length} characters. Shorten that folder path in Zephyr Scale, or leave it out of this export.`);
	if (segments.length > F.depth) return thrown(tooLarge(`${segments.length} levels`));
	const joined = segments.join("/");
	if (joined.length > F.length) return thrown(tooLarge(`${joined.length} characters`));
	return joined;
}
function thrown(error) {
	throw error;
}
function indexOf(el, fallback) {
	const raw = attr(el, "index");
	const n = raw === null ? NaN : Number(raw);
	return Number.isFinite(n) ? n : fallback;
}
/** Elements by their `index` attribute, document order breaking ties. */
function byIndex(els) {
	return els.map((el, position) => ({
		el,
		position
	})).sort((a, b) => indexOf(a.el, a.position) - indexOf(b.el, b.position) || a.position - b.position).map(({ el }) => el);
}
/**
* `<KEY> – <name>`, at most `ZEPHYR_XML_TABLE_LIMITS.nameLength` characters:
* the name is shortened (never the key), so names stay unique per test.
*/
function dataTableName(key, name) {
	const max = ZEPHYR_XML_TABLE_LIMITS.nameLength;
	const full = [key, name].filter((s) => s.length > 0).join(" – ");
	if (full.length <= max) return full;
	if (!key) return truncate(name, max);
	const room = max - key.length - 3;
	return room > 0 ? `${key} – ${truncate(name, room)}` : truncate(key, max);
}
/** At most `max` UTF-16 units, never splitting a surrogate pair. */
function truncate(value, max) {
	let out = "";
	for (const ch of value) {
		if (out.length + ch.length > max) break;
		out += ch;
	}
	return out.trimEnd();
}
function tableTooLarge(key, rowNumber, why) {
	const L = ZEPHYR_XML_TABLE_LIMITS;
	return new TabularReadError("TOO_LARGE", rowNumber, `The test data of test case ${key || "(no key)"} has ${why}; a data set takes at most ${L.rows} rows and ${L.columns} columns, each column name at most ${L.columnNameLength} characters. Shrink that test data in Zephyr Scale, or leave the test case out of this export.`);
}
/** The text of each `<item>` child of a list element. */
function listOf(list, item) {
	return children(list, item).map((el) => textOf(el) || attr(el, "url") || attr(el, "title") || "").filter((value) => value.length > 0);
}
/** The keys of `<issues><issue><key>`. */
function issueKeys(issues) {
	return children(issues, "issue").map((issue) => textOf(child(issue, "key")) || textOf(issue)).filter((key) => key.length > 0);
}
/** The column a custom field is read into. */
function customFieldColumn(field) {
	return `Custom Field (${field})`;
}
/** A custom field's name: its `name` attribute or `<name>` child. */
function customFieldName(field) {
	return (attr(field, "name") ?? textOf(child(field, "name"))).trim();
}
/** The names of `<customFields>`' fields, values left unread. */
function customFieldNames(fields) {
	return children(fields, "customField").map(customFieldName).filter((name) => name.length > 0);
}
/**
* `<customFields><customField name="Browser"><value>Chrome</value>…` →
* [`Browser`, `Chrome,Firefox`]. A field's name is its `name` attribute or
* `<name>` child; its values are its `<value>` children (a multi-choice
* field has several), else its own text.
*/
function customFieldsOf(fields) {
	const out = [];
	for (const field of children(fields, "customField")) {
		const name = customFieldName(field);
		if (!name) continue;
		const values = children(field, "value").map((v) => textOf(v)).filter((v) => v.length > 0);
		out.push([name, values.length > 0 ? values.join(",") : textOf(field)]);
	}
	return out;
}
/** The characters of `value` as a JSON string, quotes included. */
function jsonLength(value) {
	return JSON.stringify(value).length;
}
/**
* A test case's data as a table: each `<testDataRow>` is a row, its
* `<testData>` cells keyed by `<name>` (columns in first-seen order). With
* no row, `<parameters>` give ONE row of their default values. Null when
* the test case has neither.
*
* Fails closed with TOO_LARGE (naming the test case) as soon as the table
* passes `ZEPHYR_XML_TABLE_LIMITS`, BEFORE any row is filled out to every
* column, so a sparse, wide table never expands. The file-wide `budget`
* shrinks as tables are filled out: its cells (parameter defaults count
* too, R3 F-130) and the characters of the JSON each table will be written
* as, projected from the column names every row repeats (R3 F-129).
*/
function dataTableOf(testCase, key, name, budget, rowNumber) {
	const L = ZEPHYR_XML_TABLE_LIMITS;
	const tableName = dataTableName(key, name);
	const columns = [];
	const seen = /* @__PURE__ */ new Set();
	/** Σ over columns of the JSON key `"name":`, and of the `,` between. */
	let keyChars = 0;
	/** What the cells' values add over the `""` of a blank cell. */
	let valueChars = 0;
	const addColumn = (column) => {
		if (seen.has(column)) return;
		if (column.length > L.columnNameLength) throw tableTooLarge(key, rowNumber, `a column name of ${column.length} characters`);
		if (columns.length >= L.columns) throw tableTooLarge(key, rowNumber, `over ${L.columns} columns`);
		seen.add(column);
		columns.push(column);
		keyChars += jsonLength(column) + 2;
	};
	const charge = (rowCount) => {
		const cells = rowCount * columns.length;
		if (cells > budget.cells) throw tableTooLarge(key, rowNumber, `${cells} cells, past the ${budget.totalCells} cells one file's test data may hold in all (${budget.cells} left)`);
		const chars = 32 + jsonLength(tableName) + keyChars + rowCount * (keyChars + 2 * columns.length + 3) + valueChars;
		if (chars > budget.tableChars) throw tableTooLarge(key, rowNumber, `about ${chars} characters written out, past the ${budget.tableChars} one data table may take`);
		if (chars > budget.chars) throw tableTooLarge(key, rowNumber, `about ${chars} characters written out, past the ${budget.totalChars} one file's test data may take in all (${budget.chars} left)`);
		budget.cells -= cells;
		budget.chars -= chars;
	};
	const rows = [];
	for (const dataRow of children(child(testCase, "testDataWrapper"), "testDataRow")) {
		const row = /* @__PURE__ */ new Map();
		for (const cell of byIndex(children(child(dataRow, "testDataColumns"), "testData"))) {
			const column = textOf(child(cell, "name"));
			if (!column) continue;
			addColumn(column);
			const value = valueTextOf(child(cell, "value"));
			const previous = row.get(column);
			if (previous !== void 0) valueChars -= jsonLength(previous) - 2;
			valueChars += jsonLength(value) - 2;
			row.set(column, value);
		}
		if (row.size === 0) continue;
		if (rows.length >= L.rows) throw tableTooLarge(key, rowNumber, `over ${L.rows} rows`);
		rows.push(row);
	}
	if (rows.length > 0) {
		charge(rows.length);
		return {
			name: tableName,
			columns,
			rows: rows.map((row) => Object.fromEntries(columns.map((c) => [c, row.get(c) ?? ""])))
		};
	}
	const defaults = [];
	for (const p of byIndex(children(child(testCase, "parameters"), "parameter"))) {
		const column = textOf(child(p, "name"));
		if (!column || seen.has(column)) continue;
		addColumn(column);
		const value = valueTextOf(child(p, "defaultValue"));
		valueChars += jsonLength(value) - 2;
		defaults.push([column, value]);
	}
	if (columns.length === 0) return null;
	charge(1);
	return {
		name: tableName,
		columns,
		rows: [Object.fromEntries(defaults)]
	};
}

//#endregion
//#region ../tabular/dist/read/xml.js
/** The largest XML file read (the whole document is parsed in memory). */
const XML_MAX_BYTES = 64 * 1024 * 1024;
/** Every supported XML export, tried in order. */
const XML_READERS = [ZEPHYR_SCALE_XML_READER];
/**
* Stream an XML export as header-keyed rows, via its vendor reader. The
* document is read (up to `maxBytes`) and parsed whole, but the rows are
* built one test case at a time as they are pulled (R3 F-070): a caller
* that stops after N rows (`break`, or a throw in its `for await`) never
* builds, fills out or serialises the data tables past them.
*/
async function* streamXmlRows(source, opts = {}) {
	const { headers, rows } = xmlRowStream(await readXmlSourceText(source, opts.maxBytes ?? XML_MAX_BYTES), opts);
	let rowNumber = 0;
	for (const row of rows) {
		rowNumber++;
		yield {
			headers,
			row,
			rowNumber
		};
	}
}
/** The vendor reader's headers and lazily produced rows. */
function xmlRowStream(text, opts) {
	const root = parseXml(text, opts);
	const reader = XML_READERS.find((r) => r.matches(root));
	if (!reader) throw new TabularReadError("UNSUPPORTED_SHAPE", 0, `This XML file isn't a supported export. Supported: ${XML_READERS.map((r) => r.label).join(", ")}.`);
	return reader.read(root, opts);
}
/**
* The whole source as UTF-8 text, refusing it with TOO_LARGE as soon as it
* is known to exceed `maxBytes`: a Buffer by its length, a path by its size
* (and again while it is read, in case it grows), a stream while its chunks
* are counted, before they are joined.
*/
async function readXmlSourceText(source, maxBytes = XML_MAX_BYTES) {
	if (source instanceof Uint8Array) {
		if (source.byteLength > maxBytes) throw xmlTooLarge(maxBytes, source.byteLength);
		return Buffer.from(source).toString("utf8");
	}
	let stream;
	if (typeof source === "string") {
		await assertReadablePath(source);
		const { size } = await promises$1.stat(source);
		if (size > maxBytes) throw xmlTooLarge(maxBytes, size);
		stream = createReadStream$1(source);
	} else stream = openNonPathSource(source);
	const chunks = [];
	let total = 0;
	for await (const chunk of stream) {
		const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
		total += buf.byteLength;
		if (total > maxBytes) throw xmlTooLarge(maxBytes);
		chunks.push(buf);
	}
	return Buffer.concat(chunks, total).toString("utf8");
}
function xmlTooLarge(maxBytes, bytes) {
	const limit = maxBytes % (1024 * 1024) === 0 ? `${maxBytes / (1024 * 1024)} MiB` : `${maxBytes} bytes`;
	return new TabularReadError("TOO_LARGE", 0, `The XML file is ${bytes === void 0 ? `over ${limit}` : `${bytes} bytes`}; an XML import reads files up to ${limit}. Export fewer test cases per file, or export as CSV.`);
}

//#endregion
//#region ../tabular/dist/read/read-rows.js
const { parser: jsonParser } = streamJson;
const { pick } = streamJsonPick;
/** The longest NDJSON / JSONL line a reader accepts (1 MiB). */
const MAX_LINE_BYTES = 1024 * 1024;
/**
* Above this size a YAML source is held whole in memory by `loadAll`; the
* CLI prints a warning suggesting ndjson or csv (DD28).
*/
const YAML_STREAMING_WARN_BYTES = 52428800;
/** Stream a tabular source as header-keyed rows. */
async function* streamTabularRows(source, format, opts = {}) {
	switch (format) {
		case "csv":
			yield* streamCsvRows(source, opts);
			return;
		case "xlsx":
			yield* streamXlsx(source);
			return;
		case "json":
			yield* streamJsonRows(source);
			return;
		case "ndjson":
		case "jsonl":
			yield* streamLineJsonRows(source, lineCap(opts.maxLineBytes));
			return;
		case "yaml":
			yield* streamYamlRows(source);
			return;
		case "xml":
			yield* streamXmlRows(source, opts.xml);
			return;
		default: {
			const unknownFormat = format;
			throw new TabularReadError("UNSUPPORTED_FORMAT", 0, `Cannot read format ${String(unknownFormat)} as a file (Google Sheets are read with readGoogleSheet)`);
		}
	}
}
/**
* One streaming pass: keep the first `limit` rows, count to the end. O(1)
* memory beyond the sample (YAML excepted). Returns rowCount 0 for a source
* with no data rows; the caller decides whether that is an error.
*/
async function readTabularPreview(source, format, opts = {}) {
	const limit = typeof opts.limit === "number" && Number.isFinite(opts.limit) ? Math.max(0, Math.floor(opts.limit)) : 20;
	let headers = [];
	const sampleRows = [];
	let rowCount = 0;
	let encoding;
	for await (const { headers: rowHeaders, row } of streamTabularRows(source, format, {
		...opts,
		onEncoding: (detection) => {
			encoding = detection;
			opts.onEncoding?.(detection);
		}
	})) {
		headers = rowHeaders;
		if (sampleRows.length < limit) sampleRows.push(row);
		opts.onRow?.(row, rowCount);
		rowCount++;
	}
	return {
		headers,
		sampleRows,
		rowCount,
		...encoding ? { encoding } : {}
	};
}
/**
* The source as a byte stream. A file path is checked first (so an
* unreadable path fails before the first row) and then opened with
* `createReadStream`: the file is streamed, never read whole.
*/
async function openStream(source) {
	if (typeof source === "string") {
		await assertReadablePath(source);
		return createReadStream$1(source);
	}
	return openNonPathSource(source);
}
function lineCap(value) {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : MAX_LINE_BYTES;
}
/** pipe() with error propagation: any stage's error ends the last stage. */
function chain(first, ...rest) {
	const streams = [first, ...rest];
	const done = () => void 0;
	return pipeline$2(streams, done);
}
function errorMessage(error) {
	return error instanceof Error ? error.message : String(error);
}
function isPlainRecord(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}
/**
* The CSV source as UTF-8 bytes, and the encoding it was decoded with. An
* explicit encoding streams straight through its decoder. Otherwise the
* bytes are read once to detect it (O(1) memory: EncodingSniffer) and then
* streamed: a Buffer from memory, a path by opening it again, and a
* Readable spooled to a temp file first, since it cannot be read twice.
*/
async function openCsvInput(source, encodingLabel) {
	const noCleanup = () => Promise.resolve();
	const decoded = (bytes, encoding) => {
		const transcoder = utf8Transcoder(encoding);
		return transcoder ? chain(bytes, transcoder) : bytes;
	};
	if (encodingLabel !== void 0) {
		const encoding = requireEncodingLabel(encodingLabel);
		return {
			input: decoded(await openStream(source), encoding),
			detection: {
				encoding,
				source: "option",
				confident: true
			},
			cleanup: noCleanup
		};
	}
	if (typeof source !== "string" && source instanceof Uint8Array) {
		const sniffer = new EncodingSniffer();
		sniffer.push(source);
		const detection = sniffer.result();
		return {
			input: decoded(openNonPathSource(source), detection.encoding),
			detection,
			cleanup: noCleanup
		};
	}
	const file = typeof source === "string" ? {
		path: source,
		cleanup: noCleanup
	} : await sourceAsFile(source, ".csv");
	try {
		if (typeof source === "string") await assertReadablePath(file.path);
		const sniffer = new EncodingSniffer();
		for await (const chunk of createReadStream$1(file.path)) sniffer.push(chunk);
		const detection = sniffer.result();
		return {
			input: decoded(createReadStream$1(file.path), detection.encoding),
			detection,
			cleanup: () => file.cleanup()
		};
	} catch (error) {
		await file.cleanup();
		throw error;
	}
}
/**
* The CSV field delimiter for a caller's option: a comma when unset, else
* exactly one character that is not a quote or a line break.
*/
function csvDelimiter(delimiter$1) {
	if (delimiter$1 === void 0) return ",";
	if (typeof delimiter$1 !== "string" || [...delimiter$1].length !== 1 || delimiter$1 === "\"" || delimiter$1 === "\r" || delimiter$1 === "\n") throw new TabularReadError("UNSUPPORTED_DELIMITER", 0, `Unsupported CSV delimiter ${JSON.stringify(delimiter$1)}: use one character such as ";", "|" or a tab.`);
	return delimiter$1;
}
async function* streamCsvRows(source, opts = {}) {
	const delimiter$1 = csvDelimiter(opts.delimiter);
	const { input, detection, cleanup } = await openCsvInput(source, opts.encoding);
	try {
		opts.onEncoding?.(detection);
		yield* parseCsvRecords(input, delimiter$1);
	} finally {
		await cleanup();
	}
}
async function* parseCsvRecords(input, delimiter$1) {
	const records = chain(input, parse({
		columns: false,
		delimiter: delimiter$1,
		skip_empty_lines: true,
		relax_quotes: true,
		trim: true,
		bom: true,
		cast: (value, context) => context.quoting ? unsanitizeCsvCell(value) : value
	}));
	let headers = null;
	let rowNumber = 0;
	try {
		for await (const record of records) {
			if (headers === null) {
				headers = normalizeHeaders(record);
				continue;
			}
			rowNumber++;
			const row = {};
			headers.forEach((header, i) => setRowCell(row, header, record[i]));
			yield {
				headers,
				row,
				rowNumber
			};
		}
	} catch (error) {
		if (error instanceof TabularReadError) throw error;
		throw new TabularReadError("MALFORMED", rowNumber + 1, `Malformed CSV at row ${rowNumber + 1}: ${errorMessage(error)}`, { cause: error });
	} finally {
		records.destroy();
	}
}
async function* streamXlsx(source) {
	const file = await sourceAsFile(source, ".xlsx");
	try {
		const { streamXlsxRows } = await import("./xlsx-4Ug1mgWm.js");
		let rowNumber = 0;
		try {
			for await (const { headers, row } of streamXlsxRows(file.path)) {
				rowNumber++;
				yield {
					headers,
					row,
					rowNumber
				};
			}
		} catch (error) {
			if (error instanceof TabularReadError) throw error;
			throw new TabularReadError("MALFORMED", rowNumber + 1, `Malformed xlsx at row ${rowNumber + 1}: ${errorMessage(error)}`, { cause: error });
		}
	} finally {
		await file.cleanup();
	}
}
/** The UTF-8 byte order mark. */
const UTF8_BOM = Buffer.from([
	239,
	187,
	191
]);
/**
* Peek the first significant character of a byte stream and hand back a
* stream that still yields every byte (minus a leading BOM).
*
* BOM detection buffers until it has at least the BOM's 3 bytes (or the
* stream ends), so a BOM split across the first chunks (a 1-byte first
* chunk from a socket or a small highWaterMark) is still stripped.
*/
async function peekFirstChar(input) {
	const iterator = input[Symbol.asyncIterator]();
	const buffered = [];
	let first = null;
	let head = Buffer.alloc(0);
	let done = false;
	while (first === null && !done) {
		const next = await iterator.next();
		let chunk;
		if (next.done) {
			done = true;
			chunk = Buffer.alloc(0);
		} else chunk = Buffer.isBuffer(next.value) ? next.value : Buffer.from(String(next.value));
		if (head !== null) {
			head = Buffer.concat([head, chunk]);
			if (head.length < UTF8_BOM.length && !done) continue;
			chunk = head.subarray(0, UTF8_BOM.length).equals(UTF8_BOM) ? head.subarray(UTF8_BOM.length) : head;
			head = null;
		}
		if (chunk.length === 0) continue;
		buffered.push(chunk);
		const match = /\S/.exec(chunk.toString("utf8"));
		if (match) first = match[0];
	}
	async function* replay() {
		yield* buffered;
		for (;;) {
			const next = await iterator.next();
			if (next.done) return;
			yield Buffer.isBuffer(next.value) ? next.value : Buffer.from(String(next.value));
		}
	}
	return {
		first,
		stream: Readable$1.from(replay(), { objectMode: false })
	};
}
/**
* Stream the items of a JSON array — a top-level array, `{ items: [...] }`,
* or the array at `arrayPath` — with stream-json, so a huge array never
* loads whole. Raises `UNSUPPORTED_SHAPE` when there is no such array and
* `MALFORMED` on invalid JSON. Yields raw item values; the caller checks
* their shape.
*/
async function* streamJsonValues(source, opts = {}) {
	const allowItemsWrapper = opts.allowItemsWrapper ?? true;
	const { first, stream } = await peekFirstChar(await openStream(source));
	if (first === null) {
		stream.destroy();
		return;
	}
	let sawItems = false;
	let items;
	if (opts.arrayPath) items = chain(stream, jsonParser(), pick({ filter: opts.arrayPath }), StreamArray.streamArray());
	else if (first === "[") items = chain(stream, jsonParser(), StreamArray.streamArray());
	else if (first === "{" && allowItemsWrapper) items = chain(stream, jsonParser(), pick({
		filter: (stack) => {
			const hit = stack.length === 1 && stack[0] === "items";
			if (hit) sawItems = true;
			return hit;
		},
		once: true
	}), StreamArray.streamArray());
	else {
		stream.destroy();
		throw new TabularReadError("UNSUPPORTED_SHAPE", 1, "JSON import expects a top-level array of objects, or { \"items\": [...] }");
	}
	let index = 0;
	try {
		for await (const data of items) {
			index++;
			yield data.value;
		}
	} catch (error) {
		const message = errorMessage(error);
		if (/should be an array|streamArray/i.test(message)) throw new TabularReadError("UNSUPPORTED_SHAPE", index + 1, "JSON import expects a top-level array of objects, or { \"items\": [...] }", { cause: error });
		throw new TabularReadError("MALFORMED", index + 1, `Malformed JSON at row ${index + 1}: ${message}`, { cause: error });
	} finally {
		items.destroy();
	}
	if (!opts.arrayPath && first === "{" && !sawItems) throw new TabularReadError("UNSUPPORTED_SHAPE", 1, "JSON object has no \"items\" array; expected a top-level array of objects, or { \"items\": [...] }");
}
async function* streamJsonRows(source) {
	const union = new HeaderUnion();
	let rowNumber = 0;
	for await (const value of streamJsonValues(source)) {
		rowNumber++;
		if (!isPlainRecord(value)) throw new TabularReadError("UNSUPPORTED_SHAPE", rowNumber, `JSON import expects a top-level array of objects (one object per row); row ${rowNumber} is not an object`);
		const row = union.add(value);
		yield {
			headers: union.headers,
			row,
			rowNumber
		};
	}
}
/**
* Split a byte stream into lines, never buffering more than `maxBytes` of a
* single line. Strips a trailing CR and a leading BOM.
*/
async function* readLines(input, maxBytes, nextRowNumber) {
	let parts = [];
	let pending = 0;
	let first = true;
	const tooLong = () => new TabularReadError("LINE_TOO_LONG", nextRowNumber(), `Line for row ${nextRowNumber()} exceeds the ${maxBytes}-byte line limit`);
	const flush = (tail) => {
		const line = Buffer.concat([...parts, tail]);
		parts = [];
		pending = 0;
		let text = line.toString("utf8");
		if (first) {
			text = text.replace(/^\uFEFF/, "");
			first = false;
		}
		return text.endsWith("\r") ? text.slice(0, -1) : text;
	};
	try {
		for await (const raw of input) {
			let chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw));
			let newline = chunk.indexOf(10);
			while (newline !== -1) {
				const tail = chunk.subarray(0, newline);
				if (pending + tail.length > maxBytes) throw tooLong();
				yield flush(tail);
				chunk = chunk.subarray(newline + 1);
				newline = chunk.indexOf(10);
			}
			if (chunk.length > 0) {
				pending += chunk.length;
				if (pending > maxBytes) throw tooLong();
				parts.push(chunk);
			}
		}
		if (pending > 0) yield flush(Buffer.alloc(0));
	} finally {
		input.destroy();
	}
}
async function* streamLineJsonRows(source, maxLineBytes) {
	const union = new HeaderUnion();
	let rowNumber = 0;
	const input = await openStream(source);
	for await (const line of readLines(input, maxLineBytes, () => rowNumber + 1)) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		rowNumber++;
		let value;
		try {
			value = JSON.parse(trimmed);
		} catch (error) {
			throw new TabularReadError("MALFORMED", rowNumber, `Malformed JSON on row ${rowNumber}: ${errorMessage(error)}`, { cause: error });
		}
		if (!isPlainRecord(value)) throw new TabularReadError("UNSUPPORTED_SHAPE", rowNumber, `Each line must be a JSON object; row ${rowNumber} is not`);
		const row = union.add(value);
		yield {
			headers: union.headers,
			row,
			rowNumber
		};
	}
}
async function* streamYamlRows(source) {
	const text = await readSourceText(source);
	const { loadAll } = await import("js-yaml");
	let documents;
	try {
		documents = loadAll(text.replace(/^\uFEFF/, "")).filter((doc) => doc !== null && doc !== void 0);
	} catch (error) {
		throw new TabularReadError("MALFORMED", 0, `Malformed YAML: ${errorMessage(error)}`, { cause: error });
	}
	let items;
	if (documents.length === 1 && Array.isArray(documents[0])) items = documents[0];
	else if (documents.every(isPlainRecord)) items = documents;
	else throw new TabularReadError("UNSUPPORTED_SHAPE", 0, "YAML import expects one sequence of mappings, or a stream of mapping documents");
	const badIndex = items.findIndex((item) => !isPlainRecord(item));
	if (badIndex !== -1) throw new TabularReadError("UNSUPPORTED_SHAPE", badIndex + 1, `YAML row ${badIndex + 1} is not a mapping`);
	const union = new HeaderUnion();
	let rowNumber = 0;
	for (const item of items) {
		rowNumber++;
		const row = union.add(item);
		yield {
			headers: union.headers,
			row,
			rowNumber
		};
	}
}

//#endregion
//#region src/utils/zip-bundle.ts
/** The server's per-file attachment cap (50 MB). */
const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;
/**
* Largest central directory read into memory (64 MiB). There is no entry
* count cap beyond the end record's own 16 bits (0xffff means ZIP64, which
* is refused): the export writes one entry per attachment with no count cap,
* so the server's 10 000 would refuse a bundle it wrote (F-310). An export's
* entry header is under 1 KiB (`attachments/<uuid>/<name of at most 200
* characters>`), so 65 534 of them fit; this cap bounds the memory.
*/
const MAX_CENTRAL_DIRECTORY_BYTES = 64 * 1024 * 1024;
/**
* The export's attachment cap (250 MB): the sum of a bundle's attachment
* entries' declared uncompressed sizes (the zip-bomb cap, F-225). Only
* `attachments/…` entries count: the export applies the cap to them alone
* and streams the data file and the manifest uncapped (F-310).
*/
const MAX_BUNDLE_BYTES = 250 * 1024 * 1024;
const BUNDLE_ATTACHMENTS_DIR = "attachments/";
const BUNDLE_MANIFEST_NAME = "manifest.json";
const EOCD_SIGNATURE = 101010256;
const CENTRAL_SIGNATURE = 33639248;
const LOCAL_SIGNATURE = 67324752;
const EOCD_MIN = 22;
const MAX_COMMENT = 65535;
/** Why a bundle was refused. */
var BundleError = class extends Error {
	constructor(code, message) {
		super(message);
		this.code = code;
		this.name = "BundleError";
	}
};
/** An entry path made safe, or a ZIP_SLIP refusal. */
function safeEntryPath(raw) {
	const name = raw.replace(/\\/g, "/");
	if (name.length === 0 || name.includes("\0") || posix.isAbsolute(name) || win32.isAbsolute(raw) || /^[a-zA-Z]:/.test(name)) throw new BundleError("ZIP_SLIP", `The bundle entry "${raw}" has an absolute path; the bundle is refused.`);
	if (name.split("/").some((segment) => segment === "..")) throw new BundleError("ZIP_SLIP", `The bundle entry "${raw}" climbs out of the bundle (..); the bundle is refused.`);
	return posix.normalize(name).replace(/^(\.\/)+/, "");
}
async function readAt(handle, position, length) {
	const buffer = Buffer.alloc(length);
	const { bytesRead } = await handle.read(buffer, 0, length, position);
	if (bytesRead !== length) throw new BundleError("MALFORMED_ZIP", "The bundle is truncated.");
	return buffer;
}
const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 3988292384 ^ c >>> 1 : c >>> 1;
		table[n] = c >>> 0;
	}
	return table;
})();
/**
* Fold `chunk` into a running CRC-32 (IEEE, the ZIP polynomial). Start from
* 0; the result is unsigned. Hand-rolled because `zlib.crc32` needs Node
* 20.15 / 22.2 and the CLI supports Node 18.
*/
function crc32Update(crc, chunk) {
	let c = ~crc >>> 0;
	for (let i = 0; i < chunk.length; i++) c = CRC_TABLE[(c ^ chunk[i]) & 255] ^ c >>> 8;
	return ~c >>> 0;
}
function isJunk(path$1) {
	return path$1.startsWith("__MACOSX/") || posix.basename(path$1) === ".DS_Store";
}
/** List a ZIP's entries from its central directory. */
async function listBundleEntries(zipPath) {
	const handle = await open(zipPath, "r");
	try {
		const { size } = await handle.stat();
		if (size < EOCD_MIN) throw new BundleError("MALFORMED_ZIP", "The file is not a ZIP bundle.");
		const tailLength = Math.min(size, EOCD_MIN + MAX_COMMENT);
		const tail = await readAt(handle, size - tailLength, tailLength);
		let eocd = -1;
		let loose = -1;
		for (let i = tail.length - EOCD_MIN; i >= 0; i--) {
			if (tail.readUInt32LE(i) !== EOCD_SIGNATURE) continue;
			if (tail.readUInt16LE(i + 20) === tail.length - i - EOCD_MIN) {
				eocd = i;
				break;
			}
			if (loose < 0) loose = i;
		}
		if (eocd < 0) eocd = loose;
		if (eocd < 0) throw new BundleError("MALFORMED_ZIP", "The file is not a ZIP bundle.");
		const count = tail.readUInt16LE(eocd + 10);
		const cdSize = tail.readUInt32LE(eocd + 12);
		const cdOffset = tail.readUInt32LE(eocd + 16);
		if (count === 65535 || cdSize === 4294967295 || cdOffset === 4294967295) throw new BundleError("ZIP64_NOT_SUPPORTED", "ZIP64 bundles are not supported.");
		if (cdOffset + cdSize > size) throw new BundleError("MALFORMED_ZIP", "The bundle is truncated.");
		if (cdSize > MAX_CENTRAL_DIRECTORY_BYTES) throw new BundleError("BUNDLE_TOO_LARGE", `The bundle directory is larger than ${MAX_CENTRAL_DIRECTORY_BYTES} bytes.`);
		const cd = await readAt(handle, cdOffset, cdSize);
		const entries = [];
		let declared = 0;
		let p = 0;
		for (let i = 0; i < count; i++) {
			if (p + 46 > cd.length || cd.readUInt32LE(p) !== CENTRAL_SIGNATURE) throw new BundleError("MALFORMED_ZIP", "The bundle directory is corrupt.");
			const flags = cd.readUInt16LE(p + 8);
			const method = cd.readUInt16LE(p + 10);
			const crc = cd.readUInt32LE(p + 16);
			const compressedSize = cd.readUInt32LE(p + 20);
			const uncompressed = cd.readUInt32LE(p + 24);
			const nameLength = cd.readUInt16LE(p + 28);
			const extraLength = cd.readUInt16LE(p + 30);
			const commentLength = cd.readUInt16LE(p + 32);
			const externalAttrs = cd.readUInt32LE(p + 38);
			const localHeaderOffset = cd.readUInt32LE(p + 42);
			const rawName = cd.toString("utf8", p + 46, p + 46 + nameLength);
			p += 46 + nameLength + extraLength + commentLength;
			if ((flags & 1) !== 0) throw new BundleError("ENCRYPTED_ZIP", "Encrypted bundles are not supported.");
			if ((externalAttrs >>> 16 & 61440) === 40960) throw new BundleError("SYMLINK_ENTRY", `The bundle entry "${rawName}" is a symlink; the bundle is refused.`);
			const path$1 = safeEntryPath(rawName);
			if (rawName.endsWith("/") || isJunk(path$1)) continue;
			if (path$1.startsWith(BUNDLE_ATTACHMENTS_DIR)) {
				declared += uncompressed;
				if (declared > MAX_BUNDLE_BYTES) throw new BundleError("BUNDLE_TOO_LARGE", `The bundle's attachments expand to more than ${MAX_BUNDLE_BYTES} bytes.`);
			}
			entries.push({
				path: path$1,
				method,
				compressedSize,
				size: uncompressed,
				crc32: crc,
				localHeaderOffset
			});
		}
		return entries;
	} finally {
		await handle.close();
	}
}
/**
* Open a bundle and find its data file (`<entity>.<ext>`, else the one data
* file), of any import format: `.xml` included (F-017).
*/
async function openBundle(zipPath, entity) {
	const list = await listBundleEntries(zipPath);
	const entries = new Map(list.map((e) => [e.path, e]));
	const attachments = /* @__PURE__ */ new Map();
	const candidates = [];
	let manifest = false;
	for (const entry of list) if (entry.path === BUNDLE_MANIFEST_NAME) manifest = true;
	else if (entry.path.startsWith(BUNDLE_ATTACHMENTS_DIR)) attachments.set(entry.path, entry);
	else {
		const format = detectImportFormatFromName(entry.path);
		if (format && format !== "sheets") candidates.push({
			...entry,
			format
		});
	}
	const named = candidates.filter((c) => posix.basename(c.path).split(".")[0] === entity);
	const pick$1 = named.length === 1 ? named : candidates;
	if (pick$1.length === 0) throw new BundleError("NO_DATA_FILE", `The bundle has no data file (${entity}.csv, .xlsx, .json, .ndjson, .jsonl, .yaml or .xml).`);
	if (pick$1.length > 1) throw new BundleError("AMBIGUOUS_DATA_FILE", `The bundle has ${pick$1.length} data files (${pick$1.map((c) => c.path).join(", ")}); expected one.`);
	return {
		path: zipPath,
		entries,
		dataFile: pick$1[0],
		attachments,
		manifest
	};
}
function sizeMismatch(entry) {
	return new BundleError("ENTRY_SIZE_MISMATCH", `The bundle entry "${entry.path}" does not match the size its header says.`);
}
function crcMismatch(entry) {
	return new BundleError("CRC_MISMATCH", `The bundle entry "${entry.path}" fails its CRC check; the bundle is corrupt.`);
}
async function dataStart(zipPath, entry) {
	const handle = await open(zipPath, "r");
	try {
		const header = await readAt(handle, entry.localHeaderOffset, 30);
		if (header.readUInt32LE(0) !== LOCAL_SIGNATURE) throw new BundleError("MALFORMED_ZIP", `The bundle entry "${entry.path}" is corrupt.`);
		return entry.localHeaderOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
	} finally {
		await handle.close();
	}
}
/**
* The inflated bytes of one entry, as a stream (stored or deflated only).
*
* Every stage's error reaches the returned stream (F-013): the read and the
* inflate are joined with `stream.pipeline`, which destroys the inflater with
* any read error, and the result is consumed by an async generator, so a zlib
* error rejects the consumer's `for await` / `pipeline` instead of being
* emitted on a stream nobody listens to. A zlib or read error is
* `MALFORMED_ZIP`; more or fewer bytes than the header declares is
* `ENTRY_SIZE_MISMATCH`; bytes whose CRC-32 differs from the directory's are
* `CRC_MISMATCH` (F-225), raised after the last chunk, so a consumer must not
* treat the output as good until the stream ends cleanly.
*/
async function entryStream(zipPath, entry) {
	if (entry.method !== 0 && entry.method !== 8) throw new BundleError("UNSUPPORTED_COMPRESSION", `The bundle entry "${entry.path}" uses an unsupported compression method (${entry.method}).`);
	if (entry.compressedSize === 0) {
		if (entry.size !== 0) throw sizeMismatch(entry);
		if (entry.crc32 !== 0) throw crcMismatch(entry);
		return Readable.from([]);
	}
	const start = await dataStart(zipPath, entry);
	const raw = createReadStream(zipPath, {
		start,
		end: start + entry.compressedSize - 1
	});
	const source = entry.method === 0 ? raw : pipeline(raw, createInflateRaw(), () => {});
	async function* bytes() {
		let seen = 0;
		let crc = 0;
		try {
			for await (const chunk of source) {
				const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
				seen += buffer.length;
				if (seen > entry.size) throw sizeMismatch(entry);
				crc = crc32Update(crc, buffer);
				yield buffer;
			}
		} catch (err) {
			if (err instanceof BundleError) throw err;
			throw new BundleError("MALFORMED_ZIP", `The bundle entry "${entry.path}" is corrupt (${err instanceof Error ? err.message : String(err)}).`);
		}
		if (seen !== entry.size) throw sizeMismatch(entry);
		if (crc !== entry.crc32 >>> 0) throw crcMismatch(entry);
	}
	return Readable.from(bytes());
}
/** Inflate one entry to a file (the data file, read by the tabular readers). */
async function extractEntry(zipPath, entry, outPath) {
	await pipeline$1(await entryStream(zipPath, entry), createWriteStream(outPath));
}
/** One entry's bytes (attachments, each at most MAX_ATTACHMENT_BYTES). */
async function readEntry(zipPath, entry) {
	if (entry.size > MAX_ATTACHMENT_BYTES) throw new BundleError("ATTACHMENT_TOO_LARGE", `"${entry.path}" is larger than ${MAX_ATTACHMENT_BYTES} bytes.`);
	const chunks = [];
	for await (const chunk of await entryStream(zipPath, entry)) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
	return Buffer.concat(chunks);
}
/** The comparison key of a filename (the server's `attachmentNameKey`). */
function attachmentNameKey(name) {
	let safe = "";
	for (const ch of name.normalize("NFC")) {
		const code = ch.codePointAt(0) ?? 0;
		if (code < 32 || code === 127 || code === 8232 || code === 8233) continue;
		safe += ch;
	}
	safe = safe.replace(/[\\/]/g, "_").trim();
	if (safe.startsWith(".")) safe = `_${safe.slice(1)}`;
	if (safe.length > 200) {
		const dot = safe.lastIndexOf(".");
		const ext = dot > 0 && safe.length - dot <= 16 ? safe.slice(dot) : "";
		safe = safe.slice(0, 200 - ext.length) + ext;
	}
	return safe || "attachment";
}
/**
* The attachment entry a row's value names: the exact path, else the same
* path under `attachments/`, else (a bare name) the ONE attachment entry
* with that file name. URLs and anything
* unresolvable are null (the server handles URLs and warns on the rest).
*/
function resolveBundleReference(attachments, value) {
	const name = value.trim().replace(/\\/g, "/");
	if (!name || /^https?:\/\//i.test(name) || name.includes(";")) return null;
	if (name.includes("\0") || name.split("/").includes("..")) return null;
	const path$1 = posix.normalize(name).replace(/^(\.\/)+|^\/+/g, "");
	const exact = attachments.get(path$1);
	if (exact) return exact;
	if (path$1.includes("/")) return path$1.startsWith(BUNDLE_ATTACHMENTS_DIR) ? null : attachments.get(`${BUNDLE_ATTACHMENTS_DIR}${path$1}`) ?? null;
	const key = attachmentNameKey(path$1);
	const hits = [...attachments.values()].filter((e) => attachmentNameKey(posix.basename(e.path)) === key);
	return hits.length === 1 ? hits[0] : null;
}

//#endregion
//#region src/utils/bundle-attachments.ts
const ATTACHMENT_FILENAMES_COLUMN = "attachment_filenames";
const ATTACHMENT_STAGED_IDS_COLUMN = "attachment_staged_ids";
function splitCell(cell) {
	if (Array.isArray(cell)) return cell.flatMap((v) => splitCell(v));
	if (typeof cell !== "string") return [];
	return cell.split("|").map((v) => v.trim()).filter((v) => v.length > 0);
}
/**
* The row's references column: `attachment_filenames` exactly, else a
* header that normalises to it (`Attachment Filenames`), else none.
*/
function filenamesColumnOf(row) {
	const keys = Object.keys(row);
	if (keys.includes(ATTACHMENT_FILENAMES_COLUMN)) return ATTACHMENT_FILENAMES_COLUMN;
	return keys.find((h) => h.trim().toLowerCase().replace(/\s+/g, "_") === ATTACHMENT_FILENAMES_COLUMN) ?? null;
}
/** Uploads each bundle file once and rewrites rows to reference the ids. */
var BundleAttachmentUploader = class {
	staged = /* @__PURE__ */ new Map();
	report = {
		uploaded: 0,
		wouldUpload: 0,
		failed: []
	};
	constructor(bundle, filenamesHeader, upload = uploadAttachment, dryRun = false) {
		this.bundle = bundle;
		this.filenamesHeader = filenamesHeader;
		this.upload = upload;
		this.dryRun = dryRun;
	}
	/** The row with its references uploaded and `attachment_staged_ids` set. */
	async prepareRow(row) {
		const header = this.filenamesHeader ?? filenamesColumnOf(row);
		if (header === null) return row;
		const values = splitCell(row[header]);
		if (values.length === 0) return row;
		if (this.dryRun) {
			for (const value of values) {
				const entry = resolveBundleReference(this.bundle.attachments, value);
				if (entry) this.countDryRun(entry);
			}
			return row;
		}
		const uploaded = [];
		const rest = [];
		for (const value of values) {
			const entry = resolveBundleReference(this.bundle.attachments, value);
			const id = entry ? await this.stagedIdOf(entry) : null;
			if (id) uploaded.push({
				value,
				id
			});
			else rest.push(value);
		}
		if (uploaded.length === 0) return row;
		return {
			...row,
			[header]: [...uploaded.map((u) => u.value), ...rest].join("|"),
			[ATTACHMENT_STAGED_IDS_COLUMN]: uploaded.map((u) => u.id).join("|")
		};
	}
	countDryRun(entry) {
		if (this.staged.has(entry.path)) return;
		this.staged.set(entry.path, null);
		if (entry.size > MAX_ATTACHMENT_BYTES) this.report.failed.push({
			path: entry.path,
			reason: `larger than ${MAX_ATTACHMENT_BYTES} bytes`
		});
		else this.report.wouldUpload += 1;
	}
	async stagedIdOf(entry) {
		if (this.staged.has(entry.path)) return this.staged.get(entry.path);
		let id = null;
		if (entry.size > MAX_ATTACHMENT_BYTES) this.report.failed.push({
			path: entry.path,
			reason: `larger than ${MAX_ATTACHMENT_BYTES} bytes`
		});
		else try {
			const bytes = await readEntry(this.bundle.path, entry);
			const outcome = await this.upload({
				related_type: "unlinked",
				file: new File([new Uint8Array(bytes)], posix.basename(entry.path))
			});
			if (outcome.data?.id && outcome.status < 300) {
				id = outcome.data.id;
				this.report.uploaded += 1;
			} else this.report.failed.push({
				path: entry.path,
				reason: `upload refused (HTTP ${outcome.status})`
			});
		} catch (err) {
			this.report.failed.push({
				path: entry.path,
				reason: err instanceof Error ? err.message : String(err)
			});
		}
		this.staged.set(entry.path, id);
		return id;
	}
};

//#endregion
//#region src/utils/import-mapping.ts
/**
* Parse a --map value: "Source Column=target", "Source Column=" (drop),
* or "Source Column=labels:prefix" (import-as-labels).
*/
function parseMapFlag(pair) {
	const separator = pair.indexOf("=");
	if (separator <= 0) throw new Error(`Invalid --map "${pair}" — expected "Source Column=target_field" (or "Source Column=" to drop, or "Source Column=labels:prefix" to import values as prefixed labels).`);
	const column = pair.slice(0, separator).trim();
	const raw = pair.slice(separator + 1).trim();
	if (raw === "") return {
		column,
		target: null
	};
	if (raw.startsWith("labels:")) {
		const labelPrefix = raw.slice(7).trim();
		if (!labelPrefix) throw new Error(`Invalid --map "${pair}" — "labels:" needs a prefix (e.g. "State=labels:state").`);
		return {
			column,
			target: "labels",
			labelPrefix
		};
	}
	return {
		column,
		target: raw
	};
}
/** True when `target` is a field key, or a prefix field's `key:rest` / `key.rest`. */
function isKnownTarget(target, fields) {
	return fields.some((f) => f.key === target || f.prefix === true && (target.startsWith(`${f.key}:`) || target.startsWith(`${f.key}.`)));
}
/** Refuse an override whose target the entity does not have. */
function assertKnownTargets(overrides, fields) {
	if (fields.length === 0) return;
	for (const o of overrides) if (o.target !== null && !isKnownTarget(o.target, fields)) throw new Error(`Invalid --map target "${o.target}". Valid targets: ${fields.map((f) => f.key).join(", ")}.`);
}
/** Apply overrides (--map, --mapping-file) onto the proposed mapping. */
function applyOverrides(mapping, overrides) {
	const result = { ...mapping };
	for (const override of overrides) {
		if (!Object.prototype.hasOwnProperty.call(result, override.column)) throw new Error(`--map column "${override.column}" not found in the file. Columns: ${Object.keys(result).join(", ")}`);
		result[override.column] = override.target;
	}
	return result;
}
/** The label prefixes the overrides carry, by column. */
function labelPrefixesOf(overrides) {
	const out = {};
	for (const o of overrides) if (o.labelPrefix) out[o.column] = o.labelPrefix;
	else delete out[o.column];
	return out;
}
/** Required targets no column covers. */
function missingRequired(mapping, fields) {
	const covered = new Set(Object.values(mapping).filter(Boolean));
	return fields.filter((f) => f.required && !covered.has(f.key)).map((f) => f.key);
}
/**
* Read a --mapping-file: the current `{ mapping, value_map }` object, or the
* run-1 array of `{ column, target }` (column mapping only).
*/
function readSavedMapping(text) {
	const parsed = JSON.parse(text);
	if (Array.isArray(parsed)) return {
		overrides: parsed.map((entry) => {
			const e = entry;
			if (typeof e.column !== "string") throw new Error("Invalid mapping file: every entry needs a column.");
			return {
				column: e.column,
				target: typeof e.target === "string" ? e.target : null,
				...typeof e.labelPrefix === "string" ? { labelPrefix: e.labelPrefix } : {}
			};
		}),
		value_map: null
	};
	if (parsed === null || typeof parsed !== "object") throw new Error("Invalid mapping file: expected a JSON object or array.");
	const saved = parsed;
	const mapping = saved.mapping ?? {};
	const prefixes = saved.label_prefixes ?? {};
	return {
		overrides: Object.entries(mapping).map(([column, target]) => ({
			column,
			target: typeof target === "string" ? target : null,
			...prefixes[column] ? { labelPrefix: prefixes[column] } : {}
		})),
		value_map: saved.value_map && typeof saved.value_map === "object" ? saved.value_map : null
	};
}
/**
* The mapping an import session takes. A test import with `labels:prefix`
* columns is sent in the test adapter's column-list form, which carries the
* prefix; every other mapping is sent as the plain record.
*/
function sessionMapping(entity, mapping, labelPrefixes) {
	if (entity !== "test" || Object.keys(labelPrefixes).length === 0) return { ...mapping };
	return { columns: Object.entries(mapping).map(([originalName, target]) => ({
		originalName,
		targetProperty: target,
		matchType: target ? "manual" : "unmapped",
		confidence: target ? 1 : 0,
		...labelPrefixes[originalName] ? { labelPrefix: labelPrefixes[originalName] } : {}
	})) };
}
/**
* A --value-map file: `{ <field>: { <file value>: <name or id> } }`, e.g.
* `{ "status": { "ok": "Passed" }, "environment": { "stg": "Staging" } }`.
*/
function parseValueMap(text) {
	const parsed = JSON.parse(text);
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid --value-map file: expected { \"<field>\": { \"<file value>\": \"<name or id>\" } }.");
	for (const [field, values] of Object.entries(parsed)) if (values === null || typeof values !== "object" || Array.isArray(values)) throw new Error(`Invalid --value-map file: "${field}" must map file values to names or ids.`);
	return parsed;
}
/** True for a .yaml / .yml path. */
function isYamlPath(path$1) {
	return /\.ya?ml$/i.test(path$1);
}
/**
* The legacy forms `--save-mapping` wrote before the mapping file: the
* run-1 array of `{ column, target }`, or `{ mapping, value_map,
* label_prefixes? }`. Recognised only when none of the mapping file's own
* keys is present, so a typo in a new file is never read as a legacy one.
*/
function isLegacySavedMapping(parsed) {
	if (Array.isArray(parsed)) return true;
	if (parsed === null || typeof parsed !== "object") return false;
	const keys = Object.keys(parsed);
	return keys.includes("mapping") && keys.every((k) => [
		"mapping",
		"value_map",
		"label_prefixes"
	].includes(k));
}
/**
* Parse and validate a --mapping-file. `.yaml` / `.yml` is YAML (the core
* schema: `~` is null, no dates); anything else is JSON. Strict: an unknown
* key anywhere, or an encoding the readers do not know, throws with every
* problem listed.
*/
async function loadMappingFile(path$1, text) {
	let parsed;
	try {
		if (isYamlPath(path$1)) {
			const { load, CORE_SCHEMA } = await import("js-yaml");
			parsed = load(text, {
				schema: CORE_SCHEMA,
				filename: path$1
			});
		} else parsed = JSON.parse(text);
	} catch (err) {
		throw new Error(`Cannot read the mapping file ${path$1}: ${err instanceof Error ? err.message : String(err)}`);
	}
	if (!isYamlPath(path$1) && isLegacySavedMapping(parsed)) {
		const legacy = readSavedMapping(text);
		return {
			overrides: legacy.overrides,
			value_map: legacy.value_map,
			options: {},
			file: null
		};
	}
	let file;
	try {
		file = parseMappingFile(parsed, { resolveEncoding: resolveEncodingLabel });
	} catch (err) {
		if (err instanceof MappingFileError) throw new Error(`${path$1}: ${err.message}`);
		throw err;
	}
	const overrides = mappingFileColumnOverrides(file);
	const parent = file.options?.parent_suite_column;
	if (parent && !overrides.some((o) => o.column === parent)) overrides.push({
		column: parent,
		target: PARENT_FOLDER_TARGET
	});
	return {
		overrides,
		value_map: mergeMappingFileValues(file, null),
		options: file.options ?? {},
		file
	};
}
/** The test import target a `parent_suite_column` maps to. */
const PARENT_FOLDER_TARGET = "folder_parent";
/**
* Drop the mapping-file overrides whose column the file being imported does
* not have (a mapping file is reusable across one tool's exports), naming
* them. --map overrides are never dropped: `applyOverrides` refuses those.
*/
function presentOverrides(mapping, overrides) {
	const present = [];
	const absent = [];
	for (const o of overrides) if (Object.prototype.hasOwnProperty.call(mapping, o.column)) present.push(o);
	else absent.push(o.column);
	return {
		overrides: present,
		absent
	};
}
/**
* The mapping file --save-mapping writes: only what differs from the
* server's proposal (the columns the user or a mapping file changed), the
* value map, and the options in force. Re-importing with it reproduces the
* confirmed mapping.
*/
function buildMappingFile(input) {
	const columns = {};
	for (const [column, target] of Object.entries(input.confirmed)) {
		const prefix = input.labelPrefixes[column];
		const wanted = prefix ? `labels:${prefix}` : target;
		if (prefix || (input.proposal[column] ?? null) !== target) columns[column] = wanted;
	}
	const values = {};
	for (const [field, map] of Object.entries(input.valueMap ?? {})) {
		if (map === null || typeof map !== "object" || Array.isArray(map)) continue;
		const entries = Object.entries(map).filter((e) => typeof e[1] === "string");
		if (entries.length > 0) values[field] = Object.fromEntries(entries);
	}
	return {
		...Object.keys(columns).length > 0 ? { columns } : {},
		...Object.keys(values).length > 0 ? { values } : {},
		...Object.keys(input.options).length > 0 ? { options: input.options } : {}
	};
}
/** The --save-mapping body: YAML for a .yaml / .yml path, else JSON. */
async function serializeMappingFile(file, path$1) {
	if (isYamlPath(path$1)) {
		const { dump } = await import("js-yaml");
		return dump(file, {
			schema: (await import("js-yaml")).CORE_SCHEMA,
			lineWidth: -1
		});
	}
	return `${JSON.stringify(file, null, 2)}\n`;
}

//#endregion
//#region src/utils/session-client.ts
/** Re-sends of one seq after the first attempt. */
const MAX_BATCH_RETRIES = 3;
/**
* Vendor-estimate confirmations per batch (F-063). A server whose estimate
* keeps changing would otherwise be re-sent the same seq forever.
*/
const MAX_VENDOR_RECONFIRMS = 3;
/** The first backoff; each retry doubles it (500 ms, 1 s, 2 s). */
const BATCH_RETRY_BASE_MS = 500;
/** Codes a re-send of the same seq can clear (E3). */
const RETRYABLE_CODES = new Set(["BATCH_IN_PROGRESS", "IMPORT_IN_PROGRESS"]);
/** Codes the vendor-write confirmation answers (R4-16). */
const VENDOR_CODES = new Set(["VENDOR_WRITES_CHANGED", "VENDOR_WRITES_UNCONFIRMED"]);
/** Call one SDK operation; a rejected fetch is a network error (status 0). */
async function call(op) {
	try {
		return await op();
	} catch (err) {
		throw new TransferApiError(0, "NETWORK_ERROR", err instanceof Error ? err.message : String(err), null);
	}
}
async function proposeMapping(entity, headers, sampleRows) {
	return unwrap(await call(() => transferSessionMappingProposalsV1({
		path: { entity },
		body: {
			headers,
			sample_rows: sampleRows.slice(0, 50)
		},
		requestValidator: void 0
	})));
}
async function openSession(entity, body) {
	return unwrap(await call(() => transferSessionOpenV1({
		path: { entity },
		body,
		requestValidator: void 0
	})));
}
async function getSession(entity, sessionId) {
	return unwrap(await call(() => transferSessionStatusV1({ path: {
		entity,
		id: sessionId
	} })));
}
async function completeSession(entity, sessionId) {
	return unwrap(await call(() => transferSessionCompleteV1({
		path: {
			entity,
			id: sessionId
		},
		body: {},
		requestValidator: void 0
	})));
}
/** Network errors, 5xx (except a Google 503) and the in-progress 409s. */
function isRetryable(error) {
	if (error.google) return false;
	if (error.status === 0 || error.status >= 500) return true;
	return error.status === 409 && RETRYABLE_CODES.has(error.code ?? "");
}
/** Two estimates are the same whatever their key order (F-063). */
function sameEstimate(a, b) {
	const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
	for (const key of keys) if ((a[key] ?? 0) !== (b[key] ?? 0)) return false;
	return true;
}
function estimateOf(error) {
	const raw = error.detail("estimate");
	const out = {};
	if (raw !== null && typeof raw === "object") {
		for (const [vendor, n] of Object.entries(raw)) if (typeof n === "number" && Number.isFinite(n)) out[vendor] = n;
	}
	return out;
}
/**
* Apply one batch. Re-sends the SAME seq on a retryable failure (at most
* MAX_BATCH_RETRIES times, backing off 500 ms, 1 s, 2 s) and after a confirmed
* vendor estimate (at most MAX_VENDOR_RECONFIRMS times); throws `TransferApiError` on anything terminal.
*/
async function sendBatch(entity, sessionId, batch, options = {}) {
	const sleep$1 = options.sleep ?? sleep;
	let confirm = batch.confirm_vendor_writes;
	let retries = 0;
	let reconfirms = 0;
	for (;;) {
		const body = {
			seq: batch.seq,
			rows: batch.rows,
			commit: batch.commit,
			...confirm ? { confirm_vendor_writes: confirm } : {},
			...batch.last === true ? { last: true } : {}
		};
		let result;
		try {
			result = await call(() => transferSessionApplyBatchV1({
				path: {
					entity,
					id: sessionId
				},
				body,
				requestValidator: void 0
			}));
			const status = result.response?.status ?? 0;
			if (result.error !== void 0 || status < 200 || status >= 300) throw apiErrorOf(status, result.error);
			return result.data;
		} catch (err) {
			if (!(err instanceof TransferApiError)) throw err;
			if (VENDOR_CODES.has(err.code ?? "") && options.confirmVendorWrites) {
				const estimate = estimateOf(err);
				if (!(confirm !== void 0 && sameEstimate(confirm, estimate)) && reconfirms < MAX_VENDOR_RECONFIRMS && await options.confirmVendorWrites(estimate, err.code ?? "")) {
					reconfirms += 1;
					confirm = estimate;
					continue;
				}
				throw err;
			}
			if (isRetryable(err) && retries < MAX_BATCH_RETRIES) {
				retries += 1;
				options.onRetry?.(retries, err);
				await sleep$1(BATCH_RETRY_BASE_MS * 2 ** (retries - 1));
				continue;
			}
			throw err;
		}
	}
}
/** Codes after which `--resume` cannot help. */
const NOT_RESUMABLE = new Set([
	"SESSION_EXPIRED",
	"RESUME_SOURCE_MISMATCH",
	"SESSION_NOT_FOUND"
]);
/**
* Print a session failure and exit 1. The server's code and message come
* first; a Google body goes through `printGoogleError`; the resume hint is
* printed only when `--resume` can continue the session.
*/
function printSessionError(ctx, error, resume) {
	if (error instanceof TransferApiError && error.google) {
		printGoogleError(error.google, ctx);
		return;
	}
	if (!(error instanceof TransferApiError)) {
		ctx.logger.error(error instanceof Error ? error.message : String(error));
		ctx.process.exitCode = 1;
		return;
	}
	const code = error.code ?? `HTTP_${error.status}`;
	if (code === "SESSION_EXPIRED") {
		ctx.logger.error("SESSION_EXPIRED: the session expired; re-run the import.");
		ctx.process.exitCode = 1;
		return;
	}
	ctx.logger.error(`${code}: ${error.message}`);
	if (VENDOR_CODES.has(code)) {
		const estimate = estimateOf(error);
		ctx.logger.info(`Linked-item writes now estimated: ${formatCounts(estimate)}. Re-run with --confirm-vendor-writes to accept them.`);
	}
	const lastSeq = error.detail("last_seq");
	if (typeof lastSeq === "number") ctx.logger.info(`The server has applied batches up to seq ${lastSeq}.`);
	if (resume && !NOT_RESUMABLE.has(code)) ctx.logger.info(`Session ${resume.sessionId}. Continue it with: ${resume.command} --resume ${resume.sessionId}`);
	ctx.process.exitCode = 1;
}
/** `jira 12, github 3`, or `none`. */
function formatCounts(counts) {
	const parts = Object.entries(counts).filter(([, n]) => n > 0).map(([vendor, n]) => `${vendor} ${n}`);
	return parts.length > 0 ? parts.join(", ") : "none";
}

//#endregion
//#region src/commands/importHandler.ts
/** Rows per batch when --batch-size is not given. */
const DEFAULT_BATCH_SIZE = 500;
/** The server's CLI batch cap: 1,000 rows and 8 MiB (D13). */
const MAX_BATCH_ROWS = 1e3;
/** Bytes of row JSON per batch, under the server's 8 MiB with headroom. */
const MAX_BATCH_BYTES = 7 * 1024 * 1024;
/**
* The byte limit the import enforces: MAX_BATCH_BYTES, except in a test that
* lowers it to exercise the F-016 checks with a small file (a real over-limit
* row takes seconds to parse on a busy CI runner). Restore it after.
*/
const batchByteLimit = { bytes: MAX_BATCH_BYTES };
/** A committed import that finished with rows or attachments left out. */
const EXIT_PARTIAL = 2;
/**
* One row whose JSON alone is over MAX_BATCH_BYTES (F-016): no batch can
* carry it, so the import stops instead of sending a request the server
* refuses. A Zephyr Scale XML test's whole data table is one row.
*/
var RowTooLargeError = class extends Error {};
/** The error for a row no batch can carry, naming its test and the limit. */
function rowTooLargeError(row, rowNumber, bytes) {
	const key = [
		"Key",
		"key",
		"test_key"
	].map((k) => row[k]).find((v) => typeof v === "string" && v.trim() !== "");
	const mib = (n) => `${(n / (1024 * 1024)).toFixed(1)} MiB`;
	return new RowTooLargeError(`ROW_TOO_LARGE: ${key ? `test ${key} (row ${rowNumber})` : `row ${rowNumber}`} is ${mib(bytes)} of data, more than the ${batchByteLimit.bytes / (1024 * 1024)} MiB one import batch can carry, so it cannot be imported. Make its test data table smaller (or split it across tests) in the source, export again, and re-run the import.`);
}
/**
* The message the server gives an XML file for an entity other than tests
* (backender `assertImportFormatFor`), so the CLI refuses it the same way
* before reading the file or asking for a mapping (F-018).
*/
function xmlEntityError(entity, fileName) {
	return /* @__PURE__ */ new Error(`Could not parse xml file "${fileName}": an XML file can be imported only as tests (a Zephyr Scale test case export), not as ${entity.replace(/_/g, " ")}s.`);
}
/** Mapping proposals read this many sample rows. */
const SAMPLE_ROWS = 50;
/** Conflict and ambiguous rows a dry run prints before summarising. */
const MAX_LISTED_ROWS = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDENTIFIER = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]{2,10})?-\d+$/i;
/** --batch-size after a Number.isFinite check, clamped to the server cap. */
function clampBatchSize(raw) {
	if (raw === void 0 || !Number.isFinite(raw)) return DEFAULT_BATCH_SIZE;
	return Math.min(Math.max(Math.trunc(raw), 1), MAX_BATCH_ROWS);
}
/** `--run` as the session's `options.run` object (D11). */
function runOption(value) {
	const v = value.trim();
	if (UUID.test(v)) return { id: v };
	if (IDENTIFIER.test(v)) return { identifier: v.toUpperCase() };
	return { name: v };
}
/** A streaming sha256 of a file (never read whole). */
async function sha256File(path$1) {
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(path$1)) hash.update(chunk);
	return hash.digest("hex");
}
const TOTAL_KEYS = [
	"created",
	"updated",
	"unchanged",
	"conflict",
	"ambiguous",
	"skipped"
];
/** `created 3 / updated 1 / unchanged 0 / conflict 0 / ambiguous 0 / skipped 0`. */
function formatTotals(totals, entity) {
	const parts = TOTAL_KEYS.map((k) => `${k} ${totals[k] ?? 0}`);
	if (entity === "run") parts.push(`tests_created ${totals["tests_created"] ?? 0}`);
	if (entity === "data_set" && (totals["rows_appended"] ?? 0) > 0) parts.push(`rows_appended ${totals["rows_appended"] ?? 0}`);
	if ((totals["folders_created"] ?? 0) > 0) parts.push(`folders_created ${totals["folders_created"] ?? 0}`);
	return parts.join(" / ");
}
/**
* The line a committed bundle import prints about its attachments. Every
* bundle file is uploaded before the server compares rows, and the server
* attaches a file only to a row it writes, never one the entity already
* holds; the rest are swept with the other unused staged files. So the
* count is what was SENT, and when no row was written the line says that
* nothing was attached, instead of reading as 24 new attachments.
*/
function attachmentSummary(uploaded, totals) {
	if (uploaded === 0) return "Attachment files sent: 0.";
	return (totals["created"] ?? 0) + (totals["updated"] ?? 0) + (totals["rows_appended"] ?? 0) + (totals["tests_created"] ?? 0) === 0 ? `Attachment files sent: ${uploaded}. No row changed, so none were attached.` : `Attachment files sent: ${uploaded}. A file an item already has is not attached again.`;
}
/** The mapping targets that tell where a test starts (the server's assembler). */
const TEST_START_TARGETS = [
	"row_type",
	"test_key",
	"test_id",
	"test_name"
];
/**
* Whether each row, read in order, may START a batch (F-005). Mirrors the
* server's test-case assembler: with `row_type` mapped (LONG), a `test` or
* blank row starts a test; with a key mapped (SEMI-LONG), a row whose key is
* set and differs from the last one (a blank key continues the current
* test, as on the server); otherwise a row with a test name. Null for
* entities whose rows each stand alone.
*
* `columns` is the mapping (file column → target): the confirmed one, or on
* --resume the session's (`resumeColumns`). When it is null the columns
* named like the targets are used. When no column maps to any start target
* the detector cannot tell where a test starts, so every row may start a
* batch (F-224): --batch-size is kept and no split warning is printed for a
* split it cannot see. The server's F-005 carry keeps the tests whole.
*/
function testStartDetector(entity, columns) {
	if (entity !== "test") return null;
	let byTarget = null;
	const resolve$1 = (row) => {
		const map = /* @__PURE__ */ new Map();
		if (columns) {
			for (const [column, target] of Object.entries(columns)) if (target && TEST_START_TARGETS.includes(target) && !map.has(target)) map.set(target, column);
		} else for (const key of Object.keys(row)) {
			const target = key.trim().toLowerCase().replace(/\s+/g, "_");
			if (TEST_START_TARGETS.includes(target) && !map.has(target)) map.set(target, key);
		}
		return map;
	};
	const cell = (row, column) => {
		if (column === void 0) return "";
		const value = row[column];
		if (typeof value === "string") return value.trim();
		return typeof value === "number" || typeof value === "boolean" ? String(value) : "";
	};
	let lastKey = "";
	return (row) => {
		byTarget ??= resolve$1(row);
		if (byTarget.size === 0) return true;
		if (byTarget.has("row_type")) {
			const type = cell(row, byTarget.get("row_type")).toLowerCase();
			return type === "test" || type === "";
		}
		if (byTarget.has("test_key") || byTarget.has("test_id")) {
			const key = cell(row, byTarget.get("test_key")) || cell(row, byTarget.get("test_id"));
			const starts = key !== "" && key !== lastKey;
			if (key !== "") lastKey = key;
			return starts;
		}
		return cell(row, byTarget.get("test_name")) !== "";
	};
}
/**
* A session's stored mapping as file column → target: the flat form, or the
* `{ columns: [{ originalName, targetProperty }] }` form (`sessionMapping`).
* Null when it is neither. The result has no prototype, so a column named
* `__proto__` is kept as a column, never routed to the prototype setter
* (F-312).
*/
function columnsOfSessionMapping(raw) {
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
	const record = raw;
	if (Array.isArray(record["columns"])) {
		const out$1 = Object.create(null);
		for (const item of record["columns"]) {
			if (item === null || typeof item !== "object") continue;
			const c = item;
			if (typeof c.originalName !== "string") continue;
			out$1[c.originalName] = typeof c.targetProperty === "string" ? c.targetProperty : null;
		}
		return Object.keys(out$1).length > 0 ? out$1 : null;
	}
	const out = Object.create(null);
	for (const [column, target] of Object.entries(record)) if (typeof target === "string" || target === null) out[column] = target;
	return Object.keys(out).length > 0 ? out : null;
}
/** A shell word: quoted unless it is plainly safe. */
function shellWord(word) {
	return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}
function fail(ctx, message) {
	ctx.logger.error(message);
	ctx.process.exitCode = 1;
}
function isInteractive(flags) {
	return !flags.yes && process.stdin.isTTY === true;
}
async function ask(question) {
	const rl = createInterface({
		input: process.stdin,
		output: process.stdout
	});
	try {
		const answer = (await rl.question(question)).trim().toLowerCase();
		return answer === "y" || answer === "yes";
	} finally {
		rl.close();
	}
}
async function importHandler(flags, file) {
	if (flags.verbose) this.logger.setVerbose(true);
	if (!file && !flags["sheets-url"]) return fail(this, "Provide a file path or --sheets-url.");
	if (file && flags["sheets-url"]) return fail(this, "Provide a file OR --sheets-url, not both.");
	if (flags["sheets-url"] && flags.resume) return fail(this, "--resume continues a file import; --sheets-url has none.");
	if (flags["data-set"] && !UUID.test(flags["data-set"])) return fail(this, `--data-set takes a data set UUID; use --data-set-name "${flags["data-set"]}" to name one.`);
	if (!await connect(this, flags["workspace-id"])) return;
	let scope;
	try {
		scope = await resolveScope(this, flags, file);
	} catch (err) {
		return fail(this, err instanceof Error ? err.message : String(err));
	}
	if (flags["sheets-url"]) return importSheet(this, flags, scope);
	let source;
	try {
		source = await openSource(this, flags, file);
	} catch (err) {
		if (err instanceof BundleError) return fail(this, `${err.code}: ${err.message}`);
		return fail(this, err instanceof Error ? err.message : String(err));
	}
	source.readOptions = csvReadOptions(scope.mappingFile?.options ?? {});
	try {
		await importFile(this, flags, scope, source);
	} finally {
		if (source.tempDir) await rm(source.tempDir, {
			recursive: true,
			force: true
		});
	}
}
/**
* The reader options a mapping file sets for every pass over a CSV: its
* encoding and its field delimiter (`;`, a tab). The readers ignore both for
* the other formats.
*/
function csvReadOptions(options) {
	return {
		...options.encoding ? { encoding: options.encoding } : {},
		...options.delimiter !== void 0 ? { delimiter: options.delimiter } : {}
	};
}
/** The team, data set, run and matching options, as the session takes them. */
async function resolveScope(ctx, flags, file) {
	const entity = flags.entity;
	const options = {};
	const mappingFile = flags["mapping-file"] ? await loadMappingFile(flags["mapping-file"], await readFile(flags["mapping-file"], "utf8")) : null;
	const fileOptions = mappingFile?.options ?? {};
	for (const key of ["encoding", "delimiter"]) if (fileOptions[key] !== void 0 && flags["sheets-url"]) ctx.logger.warning(`options.${key} applies to CSV files only; a Google Sheet ignores it.`);
	const command = [
		"levr",
		"import",
		file ? shellWord(file) : "<file>",
		"--entity",
		entity
	];
	if (flags["workspace-id"]) command.push("--workspace-id", shellWord(flags["workspace-id"]));
	if (flags.format && flags.format !== "sheets") command.push("--format", flags.format);
	if (flags["mapping-file"]) command.push("--mapping-file", shellWord(flags["mapping-file"]));
	for (const m of flags.map ?? []) command.push("--map", shellWord(m));
	if (entity !== "data_set") {
		const team = await resolveTeamId(flags["team-id"], flags["team-key"], getTeamId());
		options.team_id = team.teamId;
		if (team.source === "active-team") ctx.logger.info(`Importing into your active team (${team.teamId}).`);
		else if (team.source === "env") ctx.logger.info(`Importing into LEVR_TEAM_ID (${team.teamId}).`);
		else if (team.source === "only-team") ctx.logger.info("Importing into the only team in this workspace.");
		command.push("--team-id", team.teamId);
	}
	if (flags["data-set"]) options.data_set_id = flags["data-set"];
	if (flags["data-set-name"]) options.data_set_name = flags["data-set-name"];
	const keyColumn = flags["key-column"] ?? fileOptions.key_column;
	if (keyColumn) options.key_column = keyColumn;
	for (const key of [
		"multi_value_separator",
		"folder_delimiter",
		"parent_suite_column"
	]) {
		const value = fileOptions[key];
		if (value !== void 0) options[key] = value;
	}
	if (fileOptions.new_run_key !== void 0) options.new_run_key = fileOptions.new_run_key;
	if (fileOptions.units !== void 0) options.units = fileOptions.units;
	if (fileOptions.other_team_action !== void 0) options.other_team_action = fileOptions.other_team_action;
	if (flags["match-by-title"]) options.match_by_title = true;
	if (flags.run) options.run = runOption(flags.run);
	if (flags.force) options.force = true;
	return {
		options,
		mappingFile,
		command: command.join(" ")
	};
}
/** Open the local file, or the bundle and its data file. */
async function openSource(ctx, flags, file) {
	const size = (await stat(file)).size;
	if (/\.zip$/i.test(file)) {
		const bundle = await openBundle(file, flags.entity);
		if (bundle.dataFile.format === "xml" && flags.entity !== "test") throw xmlEntityError(flags.entity, basename(bundle.dataFile.path));
		if (!bundle.manifest) ctx.logger.warning("BUNDLE_MANIFEST_MISSING: the bundle has no manifest.json, so it may be incomplete. Its rows are read as they are.");
		const tempDir = await mkdtemp(join(tmpdir(), "levr-import-"));
		const readPath = join(tempDir, basename(bundle.dataFile.path));
		try {
			await extractEntry(file, bundle.dataFile, readPath);
		} catch (err) {
			await rm(tempDir, {
				recursive: true,
				force: true
			});
			throw err;
		}
		warnLargeYaml(ctx, bundle.dataFile.format, bundle.dataFile.size);
		return {
			path: file,
			readPath,
			format: bundle.dataFile.format,
			sessionFormat: "zip",
			bundle,
			tempDir,
			readOptions: {}
		};
	}
	const detected = flags.format ?? detectImportFormatFromName(file);
	if (!detected || detected === "sheets") throw new Error(`Cannot tell the format of "${file}"; pass --format (csv, xlsx, json, ndjson, jsonl, yaml or xml).`);
	if (detected === "xml" && flags.entity !== "test") throw xmlEntityError(flags.entity, basename(file));
	warnLargeYaml(ctx, detected, size);
	return {
		path: file,
		readPath: file,
		format: detected,
		sessionFormat: detected,
		bundle: null,
		tempDir: null,
		readOptions: {}
	};
}
/**
* js-yaml's loadAll holds the whole document, so a large .yaml/.yml file is
* read in one piece. Warn, never refuse: it can still succeed with memory.
*/
function warnLargeYaml(ctx, format, bytes) {
	if (format === "yaml" && bytes > YAML_STREAMING_WARN_BYTES) ctx.logger.warning("This yaml file is larger than 50 MB. YAML is read whole into memory; for a file this size, export it as ndjson or csv instead.");
}
/**
* On --resume of a test import, the mapping the start detector reads
* (F-224): the session's stored mapping when the server returns it, else
* the server's proposal for this file's headers and first rows, with
* --mapping-file and --map applied, as when the session was opened. Null (the detector then
* matches header names) for other entities, or when the proposal cannot be
* read: it only steers where batches are cut.
*/
async function resumeColumns(ctx, flags, source, session, mappingFile) {
	if (flags.entity !== "test") return null;
	const stored = columnsOfSessionMapping(session.mapping);
	if (stored) return stored;
	try {
		let headers = [];
		const sampleRows = [];
		for await (const parsed of streamTabularRows(source.readPath, source.format, source.readOptions)) {
			headers = parsed.headers;
			sampleRows.push(parsed.row);
			if (sampleRows.length >= SAMPLE_ROWS) break;
		}
		const proposal = await proposeMapping(flags.entity, headers, sampleRows);
		const fromFile = presentOverrides(proposal.column_mapping, mappingFile?.overrides ?? []).overrides;
		return applyOverrides(proposal.column_mapping, [...fromFile, ...(flags.map ?? []).map(parseMapFlag)]);
	} catch (err) {
		ctx.logger.debug(`Could not re-read the mapping to find where tests start (${err instanceof Error ? err.message : String(err)}); matching columns by name.`);
		return null;
	}
}
/** Read the column mapping the session will use (not on --resume). */
async function confirmMapping(ctx, flags, source, mappingFile) {
	const preview = await readTabularPreview(source.readPath, source.format, {
		limit: SAMPLE_ROWS,
		...source.readOptions
	});
	const encoding = preview.encoding && preview.encoding.encoding !== "utf-8" ? `, ${preview.encoding.encoding}` : "";
	ctx.logger.info(`${basename(source.path)} (${source.format}${encoding}): ${preview.rowCount} data rows, ${preview.headers.length} columns.`);
	const encodingNote = preview.encoding ? encodingWarning(preview.encoding) : null;
	if (encodingNote) ctx.logger.warning(encodingNote);
	const proposal = await proposeMapping(flags.entity, preview.headers, preview.sampleRows);
	let targets = [];
	try {
		targets = await getTargets(flags.entity);
	} catch {}
	const fromFile = presentOverrides(proposal.column_mapping, mappingFile?.overrides ?? []);
	for (const column of fromFile.absent) ctx.logger.info(`Mapping file: "${column}" is not a column of this file; skipped.`);
	const overrides = [...fromFile.overrides, ...(flags.map ?? []).map(parseMapFlag)];
	let valueMap = mappingFile?.value_map ?? null;
	if (flags["value-map"]) valueMap = mergeValueMaps(valueMap, parseValueMap(await readFile(flags["value-map"], "utf8")));
	assertKnownTargets(overrides, targets);
	const mapping = applyOverrides(proposal.column_mapping, overrides);
	const labelPrefixes = labelPrefixesOf(overrides);
	printMapping(ctx, mapping, labelPrefixes);
	printValueProposals(ctx, proposal.value_mapping_proposals, valueMap);
	for (const warning of proposal.warnings) ctx.logger.warning(warning);
	const missing = missingRequired(mapping, targets);
	if (missing.length > 0) ctx.logger.warning(`Required field(s) not mapped: ${missing.join(", ")}. Map them with --map "Source Column=${missing[0]}".`);
	if (isInteractive(flags)) {
		if (!await ask(flags["dry-run"] ? "Run this dry run? [y/N]: " : "Import with this mapping? [y/N]: ")) {
			ctx.logger.info("Aborted — nothing was written.");
			return null;
		}
	}
	if (flags["save-mapping"]) {
		await writeFile(flags["save-mapping"], await serializeMappingFile(buildMappingFile({
			proposal: proposal.column_mapping,
			confirmed: mapping,
			labelPrefixes,
			valueMap,
			options: mappingFile?.options ?? {}
		}), flags["save-mapping"]));
		ctx.logger.info(`Confirmed mapping saved to ${flags["save-mapping"]}`);
	}
	return {
		mapping: sessionMapping(flags.entity, mapping, labelPrefixes),
		columns: mapping,
		valueMap
	};
}
function printMapping(ctx, mapping, labelPrefixes) {
	const columns = Object.keys(mapping);
	const width = Math.max(13, ...columns.map((c) => c.length));
	ctx.logger.info(chalk.bold(`  ${"SOURCE COLUMN".padEnd(width)}  →  TARGET`));
	for (const column of columns) {
		const target = mapping[column];
		const shown = target ? labelPrefixes[column] ? `labels:${labelPrefixes[column]}` : target : chalk.red("— unmapped —");
		ctx.logger.info(`  ${column.padEnd(width)}  →  ${shown}`);
	}
}
function printValueProposals(ctx, proposals, valueMap) {
	for (const [field, list] of Object.entries(proposals)) {
		if (!Array.isArray(list) || list.length === 0) continue;
		const pinned = valueMap?.[field] !== void 0;
		ctx.logger.info(`  ${field} values${pinned ? " (overridden by your value map)" : ""}:`);
		for (const item of list.slice(0, 20)) if (item !== null && typeof item === "object") {
			const p = item;
			const to = typeof p.status === "string" ? p.status : chalk.red("unresolved");
			ctx.logger.info(`    ${String(p.value)} → ${to}`);
		} else ctx.logger.info(`    ${String(item)}`);
	}
}
/** Collects the dry-run report while batches stream. */
var RowReport = class {
	conflicts = [];
	ambiguous = [];
	failed = [];
	add(results) {
		for (const r of results) {
			if (r.action === "conflict") this.conflicts.push(r);
			else if (r.action === "ambiguous") this.ambiguous.push(r);
			if (r.error) this.failed.push(r);
		}
	}
	/** Rows that were not imported: failed, conflicting or ambiguous. */
	get leftOut() {
		return this.failed.length + this.conflicts.length + this.ambiguous.length;
	}
	print(ctx) {
		const list = (title, rows) => {
			if (rows.length === 0) return;
			ctx.logger.info(chalk.bold(`${title} (${rows.length}):`));
			for (const r of rows.slice(0, MAX_LISTED_ROWS)) {
				const detail = [
					...r.changed?.length ? [`changed: ${r.changed.join(", ")}`] : [],
					...r.warnings ?? [],
					...r.error ? [r.error] : []
				].join("; ");
				ctx.logger.info(`  row ${r.row}${r.key ? ` (${r.key})` : ""}: ${detail}`);
			}
			if (rows.length > MAX_LISTED_ROWS) ctx.logger.info(`  … and ${rows.length - MAX_LISTED_ROWS} more`);
		};
		list("Conflicts", this.conflicts);
		list("Ambiguous rows (skipped; candidates named)", this.ambiguous);
		list("Rows that failed", this.failed);
	}
};
/** Stream the rows to one session; returns the last cumulative totals. */
async function streamRows(ctx, flags, source, uploader, opts) {
	const entity = flags.entity;
	let seq = opts.startSeq;
	let skipped = 0;
	let rows = [];
	let bytes = 0;
	let totals = null;
	let splitWarned = false;
	const flush = async (last) => {
		if (rows.length === 0) return;
		const response = await sendBatch(entity, opts.sessionId, {
			seq,
			rows,
			commit: !opts.dryRun,
			...last ? { last: true } : {}
		}, {
			confirmVendorWrites: (estimate) => confirmVendorEstimate(ctx, flags, estimate),
			onRetry: (attempt, err) => ctx.logger.warning(`Batch ${seq} failed (${err.code ?? `HTTP ${err.status}`}); re-sending the same batch (attempt ${attempt + 1}).`)
		});
		totals = response.totals;
		opts.report.add(response.results);
		ctx.logger.info(`batch ${seq}: ${formatTotals(response.totals, entity)}`);
		seq += 1;
		rows = [];
		bytes = 0;
	};
	for await (const parsed of streamTabularRows(source.readPath, source.format, source.readOptions)) {
		const canStart = opts.startsBatch ? opts.startsBatch(parsed.row) : true;
		if (skipped < opts.skipRows) {
			skipped += 1;
			continue;
		}
		const row = uploader ? await uploader.prepareRow(parsed.row) : parsed.row;
		const size = Buffer.byteLength(JSON.stringify(row));
		if (size > batchByteLimit.bytes) throw rowTooLargeError(row, parsed.rowNumber, size);
		const overCap = rows.length >= MAX_BATCH_ROWS || bytes + size > batchByteLimit.bytes;
		if (rows.length > 0 && (overCap || canStart && rows.length >= opts.batchSize)) {
			if (!canStart && !splitWarned) {
				splitWarned = true;
				ctx.logger.warning(`A test is larger than one batch (${MAX_BATCH_ROWS} rows / ${batchByteLimit.bytes / (1024 * 1024)} MiB), so its rows were split across batches; check that test's steps after the import.`);
			}
			await flush(false);
		}
		rows.push(row);
		bytes += size;
	}
	await flush(true);
	if (skipped < opts.skipRows) throw new TransferApiError(0, "RESUME_SOURCE_MISMATCH", `The session applied ${opts.skipRows} rows but the file has ${skipped}.`, null);
	return totals;
}
/**
* Read the file once and refuse it when any row alone is over
* MAX_BATCH_BYTES (F-016). Run for an XML export, whose reader puts a
* test's whole data table in one row; the XML reader holds the document in
* memory anyway (at most 64 MiB), so this pass costs no extra memory.
*/
async function assertRowsFitBatch(source) {
	for await (const parsed of streamTabularRows(source.readPath, source.format, source.readOptions)) {
		const size = Buffer.byteLength(JSON.stringify(parsed.row));
		if (size > batchByteLimit.bytes) throw rowTooLargeError(parsed.row, parsed.rowNumber, size);
	}
}
/** Answer a vendor-write estimate (R1-08, R4-16). */
async function confirmVendorEstimate(ctx, flags, estimate) {
	ctx.logger.info(`Linked-item writes estimated: ${formatCounts(estimate)}.`);
	if (flags["confirm-vendor-writes"]) return true;
	if (isInteractive(flags)) return ask("This import updates linked Jira/GitHub items. Continue? [y/N]: ");
	ctx.logger.error("This import updates linked Jira/GitHub items. Re-run with --confirm-vendor-writes to accept the estimate.");
	return false;
}
async function importFile(ctx, flags, scope, source) {
	const entity = flags.entity;
	const batchSize = clampBatchSize(flags["batch-size"]);
	if (flags["batch-size"] !== void 0 && batchSize !== flags["batch-size"]) ctx.logger.warning(`--batch-size clamped to ${batchSize}.`);
	const resumeCommand = `${scope.command}${flags["dry-run"] ? " --dry-run" : ""}`;
	let sessionId = flags.resume;
	let estimating = false;
	try {
		if (source.format === "xml") await assertRowsFitBatch(source);
		const sourceSha256 = await sha256File(source.path);
		let filenamesColumn = null;
		let columns = null;
		let startSeq = 1;
		let skipRows = 0;
		let dryRun = flags["dry-run"];
		if (flags.resume) {
			const session = await getSession(entity, flags.resume);
			if (session.source_sha256 && session.source_sha256 !== sourceSha256) {
				ctx.logger.error("RESUME_SOURCE_MISMATCH: this file is not the one the session was opened with (its sha256 differs). Re-run the import without --resume.");
				ctx.process.exitCode = 1;
				return;
			}
			startSeq = session.next_seq;
			skipRows = session.rows_applied;
			dryRun = session.dry_run;
			if (dryRun && !flags["dry-run"]) ctx.logger.warning(`Session ${session.session_id} is a DRY RUN: resuming it writes nothing. To import, re-run without --resume.`);
			ctx.logger.info(`Resuming session ${session.session_id} at batch ${session.next_seq}, skipping ${session.rows_applied} rows already applied.`);
			columns = await resumeColumns(ctx, flags, source, session, scope.mappingFile);
		} else {
			const confirmed = await confirmMapping(ctx, flags, source, scope.mappingFile);
			if (!confirmed) return;
			columns = confirmed.columns;
			filenamesColumn = Object.entries(confirmed.columns).find(([, target]) => target === ATTACHMENT_FILENAMES_COLUMN)?.[0] ?? null;
			const base = {
				mapping: confirmed.mapping,
				value_map: confirmed.valueMap,
				options: scope.options,
				dry_run: dryRun,
				format: source.sessionFormat,
				file_name: basename(source.path),
				...flags.source ? { source: flags.source } : {},
				source_sha256: sourceSha256,
				batch_size: batchSize
			};
			if (!dryRun && flags["confirm-vendor-writes"]) {
				estimating = true;
				const dry = await openSession(entity, {
					...base,
					dry_run: true
				});
				ctx.logger.info(`Dry run ${dry.session_id} to estimate linked-item writes…`);
				await streamRows(ctx, flags, source, null, {
					sessionId: dry.session_id,
					dryRun: true,
					startSeq: 1,
					skipRows: 0,
					batchSize,
					report: new RowReport(),
					startsBatch: testStartDetector(entity, columns)
				});
				await completeSession(entity, dry.session_id);
				const status = await getSession(entity, dry.session_id);
				ctx.logger.info(`Linked-item writes estimated: ${formatCounts(status.vendor_writes_used ?? {})}.`);
				base.dry_run_session_id = dry.session_id;
				base.confirm_vendor_writes = true;
			}
			const opened = await openSession(entity, base);
			estimating = false;
			sessionId = opened.session_id;
			ctx.logger.info(`${dryRun ? "Dry-run session" : "Session"} ${opened.session_id} opened (batches of ${batchSize}).`);
		}
		const uploader = source.bundle && entity !== "run" && entity !== "data_set" ? new BundleAttachmentUploader(source.bundle, filenamesColumn, void 0, dryRun) : null;
		const report = new RowReport();
		await streamRows(ctx, flags, source, uploader, {
			sessionId,
			dryRun,
			startSeq,
			skipRows,
			batchSize,
			report,
			startsBatch: testStartDetector(entity, columns)
		});
		const done = await completeSession(entity, sessionId);
		report.print(ctx);
		if (uploader) {
			ctx.logger.info(dryRun ? `Attachments a committed import would upload: ${uploader.report.wouldUpload} (none uploaded on a dry run, so the plan may list them as missing).` : attachmentSummary(uploader.report.uploaded, done.totals));
			for (const f of uploader.report.failed) ctx.logger.warning(`Attachment ${f.path} not uploaded: ${f.reason}`);
		}
		if (dryRun) {
			const status = await getSession(entity, sessionId);
			ctx.logger.success(`Dry run: ${formatTotals(done.totals, entity)}. Nothing was written.`);
			ctx.logger.info(`Linked-item writes this import would make: ${formatCounts(status.vendor_writes_used ?? {})}.`);
		} else {
			ctx.logger.success(`Imported: ${formatTotals(done.totals, entity)}.`);
			if (typeof done.log_url === "string" && done.log_url.length > 0) ctx.logger.info(`Import log: ${done.log_url}`);
			const attachmentsLeftOut = uploader?.report.failed.length ?? 0;
			if (report.leftOut > 0 || attachmentsLeftOut > 0) {
				ctx.logger.warning(`Finished with ${report.leftOut} row(s) not imported and ${attachmentsLeftOut} attachment(s) not uploaded; exit code ${EXIT_PARTIAL}.`);
				ctx.process.exitCode = EXIT_PARTIAL;
			}
		}
	} catch (err) {
		if (err instanceof BundleError) return fail(ctx, `${err.code}: ${err.message}`);
		if (err instanceof RowTooLargeError) {
			fail(ctx, err.message);
			if (sessionId && !estimating) ctx.logger.info(`Session ${sessionId}. Batches before this row may already be imported; fix the file, then re-run the import.`);
			return;
		}
		if (isTabularReadError(err)) {
			ctx.logger.error(`Could not read ${source.format} file: ${err.message}`);
			ctx.process.exitCode = 1;
			if (sessionId && !estimating) ctx.logger.info(`Session ${sessionId}. Fix the file, then re-run the import (the file changed, so --resume cannot continue it).`);
			return;
		}
		if (err instanceof TransferApiError && err.google) {
			printGoogleError(err.google, ctx);
			return;
		}
		printSessionError(ctx, err, sessionId && !estimating ? {
			sessionId,
			command: resumeCommand
		} : void 0);
		if (estimating) ctx.logger.info("This failed during the dry run that estimates linked-item writes; nothing was imported. Re-run the import from the start.");
	}
}
/**
* A preview's vendor estimate (`{ jira: { updates, label_publishes }, …,
* estimated_total }`) as per-vendor totals.
*/
function vendorCountsOf(raw) {
	const out = {};
	if (raw === null || typeof raw !== "object") return out;
	for (const [vendor, value] of Object.entries(raw)) {
		if (vendor === "estimated_total") continue;
		if (typeof value === "number" && Number.isFinite(value)) out[vendor] = value;
		else if (value !== null && typeof value === "object") {
			let sum = 0;
			for (const n of Object.values(value)) if (typeof n === "number" && Number.isFinite(n)) sum += n;
			out[vendor] = sum;
		}
	}
	return out;
}
/** --sheets-url: the server reads the sheet (preview), then commits it. */
async function importSheet(ctx, flags, scope) {
	const entity = flags.entity;
	try {
		const preview = await previewSheetsImport(entity, {
			sheets_url: flags["sheets-url"],
			...scope.options,
			...scope.mappingFile?.file ? { mapping_file: scope.mappingFile.file } : {},
			...flags.format && flags.format !== "sheets" ? {} : { format: "sheets" },
			...flags.source ? { source: flags.source } : {}
		});
		ctx.logger.info(`Sheet: ${preview.row_count} rows — ${formatTotals(preview.totals, entity)} (preview).`);
		for (const w of preview.warnings ?? []) ctx.logger.warning(w);
		if (flags["dry-run"]) {
			ctx.logger.success("Dry run: nothing was written.");
			return;
		}
		if (isInteractive(flags) && !await ask("Import this sheet? [y/N]: ")) {
			ctx.logger.info("Aborted — nothing was written.");
			return;
		}
		const vendor = vendorCountsOf(preview.vendor_writes);
		let confirmWrites = false;
		if (Object.values(vendor).some((n) => n > 0)) {
			confirmWrites = await confirmVendorEstimate(ctx, flags, vendor);
			if (!confirmWrites) {
				ctx.process.exitCode = 1;
				return;
			}
		}
		const totals = (await commitSheetsImport(entity, {
			session_id: preview.session_id,
			...confirmWrites ? { confirm_vendor_writes: true } : {},
			...flags.force ? { force: true } : {}
		}))["totals"] ?? {};
		ctx.logger.success(`Imported: ${formatTotals(totals, entity)}.`);
	} catch (err) {
		if (err instanceof TransferApiError && err.google) {
			printGoogleError(err.google, ctx);
			return;
		}
		printSessionError(ctx, err);
	}
}

//#endregion
export { importHandler, transferSessionApplyBatchV1, transferSessionCompleteV1, transferSessionMappingProposalsV1, transferSessionOpenV1, transferSessionStatusV1 };