import { normalizeHeaders, setRowCell } from "./headers-Cu7c5UqY.js";
import { createReadStream, promises } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { randomBytes } from "crypto";
import { StringDecoder } from "string_decoder";
import { createInflateRaw } from "zlib";
import JSZip from "jszip";

//#region ../tabular/dist/exceljs.js
async function loadExcelJS() {
	const mod = await import("exceljs");
	return "default" in mod ? mod.default : mod;
}

//#endregion
//#region ../tabular/dist/read/xlsx-address-repair.js
const WORKSHEET_ENTRY = /^xl\/worksheets\/[^/]+\.xml$/;
/**
* Worksheet XML above this size is not repaired in-memory — surfaced as a
* clear error instead of an OOM or a silent truncation. Address-less
* producers observed in the wild are lightweight template writers, so
* real files are far below this.
*/
const MAX_REPAIRABLE_SHEET_BYTES = 128 * 1024 * 1024;
const START_TAG = /<([a-zA-Z][\w:]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
const R_ATTR = /(?:^|\s)r\s*=\s*(?:"([^"]*)"|'([^']*)')/;
function columnLetter(col) {
	let n = col;
	let s = "";
	while (n > 0) {
		const rem = (n - 1) % 26;
		s = String.fromCharCode(65 + rem) + s;
		n = Math.floor((n - 1) / 26);
	}
	return s;
}
function parseCellAddress(ref) {
	const m = /^([A-Z]+)(\d+)$/.exec(ref);
	if (!m) return null;
	let col = 0;
	for (const ch of m[1]) col = col * 26 + (ch.charCodeAt(0) - 64);
	return {
		col,
		row: Number(m[2])
	};
}
/**
* The incremental form of `sheetNeedsAddressRepair`: feed worksheet XML in
* any chunking and it answers as soon as it sees an address-less
* `<row>`/`<c>` inside sheetData, so a well-formed sheet is scanned in
* constant memory and never collected (F-038).
*
* Text is scanned up to the last `>` of what has arrived; the rest is
* carried into the next chunk, so a tag split across chunks is seen whole.
*/
var AddressScanner = class {
	inSheetData = false;
	carry = "";
	tag = new RegExp(START_TAG.source, "g");
	/** True once an address-less row or cell inside sheetData is seen. */
	feed(text) {
		const pending = this.carry + text;
		const cut = pending.lastIndexOf(">");
		if (cut < 0) {
			this.carry = pending.length > MAX_SCAN_CARRY ? pending.slice(-MAX_SCAN_CARRY) : pending;
			return false;
		}
		this.carry = pending.slice(cut + 1);
		return this.scan(pending.slice(0, cut + 1));
	}
	scan(xml) {
		this.tag.lastIndex = 0;
		let m;
		while ((m = this.tag.exec(xml)) !== null) {
			const [, name, attrs] = m;
			if (name === "sheetData") {
				this.inSheetData = true;
				continue;
			}
			if (!this.inSheetData) continue;
			if ((name === "row" || name === "c") && !R_ATTR.test(attrs)) return true;
		}
		return false;
	}
};
/** Longest text the scanner carries between chunks when no tag ends. */
const MAX_SCAN_CARRY = 64 * 1024;
/** True if any `<row>`/`<c>` inside sheetData lacks an `r` attribute. */
function sheetNeedsAddressRepair(xml) {
	return new AddressScanner().feed(xml);
}
/**
* Inject sequential `r` attributes into address-less `<row>`/`<c>` tags.
* Rows count from 1 (or from the last explicitly-addressed row); cells
* count from column A within each row (or from the last explicitly-
* addressed cell). Everything outside sheetData rows/cells is untouched.
*/
function repairSheetXml(sourceXml) {
	const xml = sourceXml.replace(/>\s+</g, "><");
	const out = [];
	let cursor = 0;
	let rowNum = 0;
	let colNum = 0;
	START_TAG.lastIndex = 0;
	let m;
	while ((m = START_TAG.exec(xml)) !== null) {
		const [full, name, attrs, selfClose] = m;
		if (name !== "row" && name !== "c") continue;
		const rMatch = R_ATTR.exec(attrs);
		if (name === "row") {
			colNum = 0;
			if (rMatch) {
				const parsed = Number(rMatch[1] ?? rMatch[2]);
				rowNum = Number.isFinite(parsed) && parsed >= 1 ? parsed : rowNum + 1;
				continue;
			}
			rowNum += 1;
			out.push(xml.slice(cursor, m.index));
			out.push(`<row r="${rowNum}"${attrs}${selfClose}>`);
			cursor = m.index + full.length;
		} else {
			if (rMatch) {
				const addr = parseCellAddress(rMatch[1] ?? rMatch[2] ?? "");
				if (addr) colNum = addr.col;
				continue;
			}
			colNum += 1;
			if (rowNum === 0) continue;
			out.push(xml.slice(cursor, m.index));
			out.push(`<c r="${columnLetter(colNum)}${rowNum}"${attrs}${selfClose}>`);
			cursor = m.index + full.length;
		}
	}
	out.push(xml.slice(cursor));
	return out.join("");
}
const EOCD_SIG = 101010256;
const CENTRAL_HEADER_SIG = 33639248;
/** General-purpose bit 3: sizes live in a trailing data descriptor. */
const DATA_DESCRIPTOR_FLAG = 8;
/**
* True when any entry was written in streaming mode (data descriptors —
* what Java's ZipOutputStream and other streaming writers emit, e.g.
* Zephyr's ATM exporter). exceljs's vendored unzipper walks local
* headers sequentially and dies on those with "invalid signature"
* (exceljs bug #5 for this module); JSZip reads them fine via the
* central directory, so a JSZip rewrite makes the file consumable.
* Flags are read from the central directory (authoritative — the
* trailing descriptor's own signature is optional per APPNOTE 4.3.9.4,
* so scanning for it would miss valid files).
*/
function zipUsesDataDescriptors(buffer) {
	const scanFrom = Math.max(0, buffer.length - 65557);
	let eocd = -1;
	for (let i = buffer.length - 22; i >= scanFrom; i--) if (buffer.readUInt32LE(i) === EOCD_SIG) {
		eocd = i;
		break;
	}
	if (eocd === -1) return false;
	const entryCount = buffer.readUInt16LE(eocd + 10);
	let offset = buffer.readUInt32LE(eocd + 16);
	for (let i = 0; i < entryCount; i++) {
		if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== CENTRAL_HEADER_SIG) return false;
		if (buffer.readUInt16LE(offset + 8) & DATA_DESCRIPTOR_FLAG) return true;
		const nameLen = buffer.readUInt16LE(offset + 28);
		const extraLen = buffer.readUInt16LE(offset + 30);
		const commentLen = buffer.readUInt16LE(offset + 32);
		offset += 46 + nameLen + extraLen + commentLen;
	}
	return false;
}
/**
* Inflate a worksheet entry with a hard byte cap enforced DURING
* decompression (ENG-2604 code review F1 — zip-bomb defense). The naive
* `entry.async('string')` materializes the whole inflated stream first,
* so a crafted DEFLATE bomb inside a small upload (compression can reach
* ~1000:1) could allocate tens of GB in the shared backend process
* before any size check ran. Streaming + pause-on-overflow bounds the
* allocation at the cap regardless of what the zip's headers claim.
*/
function inflateWorksheetCapped(entry, entryName, maxBytes) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		let total = 0;
		let settled = false;
		const stream = entry.nodeStream("nodebuffer");
		stream.on("data", (chunk) => {
			if (settled) return;
			total += chunk.length;
			if (total > maxBytes) {
				settled = true;
				stream.pause();
				stream.destroy?.();
				reject(/* @__PURE__ */ new Error(`Worksheet ${entryName} is too large to repair missing cell addresses (exceeds ${maxBytes} bytes)`));
				return;
			}
			chunks.push(chunk);
		});
		stream.on("error", (err) => {
			if (!settled) {
				settled = true;
				reject(err);
			}
		});
		stream.on("end", () => {
			if (!settled) {
				settled = true;
				resolve(Buffer.concat(chunks).toString("utf8"));
			}
		});
	});
}
const LOCAL_HEADER_SIG = 67324752;
const ZIP64_MARKER_32 = 4294967295;
const ZIP64_MARKER_16 = 65535;
/**
* The zip's central directory, read through a file handle: only the tail
* (EOCD) and the directory itself are read, never the whole file. Null
* when the file is not a plain zip this reader handles (no EOCD, ZIP64,
* an inconsistent directory): the caller then takes the full path.
*/
async function readCentralDirectory(handle, fileSize) {
	const tailSize = Math.min(fileSize, 65557);
	if (tailSize < 22) return null;
	const tail = Buffer.alloc(tailSize);
	await handle.read(tail, 0, tailSize, fileSize - tailSize);
	let eocd = -1;
	for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === EOCD_SIG) {
		eocd = i;
		break;
	}
	if (eocd === -1) return null;
	const entryCount = tail.readUInt16LE(eocd + 10);
	const cdSize = tail.readUInt32LE(eocd + 12);
	const cdOffset = tail.readUInt32LE(eocd + 16);
	if (entryCount === ZIP64_MARKER_16 || cdSize === ZIP64_MARKER_32 || cdOffset === ZIP64_MARKER_32 || cdOffset + cdSize > fileSize) return null;
	const cd = Buffer.alloc(cdSize);
	await handle.read(cd, 0, cdSize, cdOffset);
	const entries = [];
	let offset = 0;
	for (let i = 0; i < entryCount; i++) {
		if (offset + 46 > cd.length || cd.readUInt32LE(offset) !== CENTRAL_HEADER_SIG) return null;
		const nameLen = cd.readUInt16LE(offset + 28);
		const extraLen = cd.readUInt16LE(offset + 30);
		const commentLen = cd.readUInt16LE(offset + 32);
		const compressedSize = cd.readUInt32LE(offset + 20);
		const localHeaderOffset = cd.readUInt32LE(offset + 42);
		if (compressedSize === ZIP64_MARKER_32 || localHeaderOffset === ZIP64_MARKER_32) return null;
		entries.push({
			name: cd.toString("utf8", offset + 46, offset + 46 + nameLen),
			flags: cd.readUInt16LE(offset + 8),
			method: cd.readUInt16LE(offset + 10),
			compressedSize,
			localHeaderOffset
		});
		offset += 46 + nameLen + extraLen + commentLen;
	}
	return entries;
}
/**
* Stream one worksheet entry straight from the file, inflating as it goes,
* and answer whether it needs address repair. Stops at the first
* address-less row or cell. Null when the entry cannot be read this way
* (an unknown compression method, a bad local header).
*/
async function entryNeedsRepair(filePath, handle, entry) {
	if (entry.method !== 0 && entry.method !== 8) return null;
	const local = Buffer.alloc(30);
	await handle.read(local, 0, 30, entry.localHeaderOffset);
	if (local.readUInt32LE(0) !== LOCAL_HEADER_SIG) return null;
	const dataStart = entry.localHeaderOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
	if (entry.compressedSize === 0) return false;
	const raw = createReadStream(filePath, {
		start: dataStart,
		end: dataStart + entry.compressedSize - 1
	});
	const body = entry.method === 8 ? raw.pipe(createInflateRaw()) : raw;
	raw.on("error", (err) => body.destroy(err));
	const scanner = new AddressScanner();
	const decoder = new StringDecoder("utf8");
	try {
		for await (const chunk of body) if (scanner.feed(decoder.write(chunk))) return true;
		return scanner.feed(decoder.end());
	} finally {
		raw.destroy();
		body.destroy();
	}
}
/**
* Decide without loading the workbook (F-038): read the central directory
* through a file handle and stream each worksheet, stopping at the first
* answer. 'fine' means the file is consumable as-is; 'rewrite' that it
* needs the full repair; 'unknown' that this reader could not tell.
*/
async function quickVerdict(filePath, fileSize) {
	const handle = await promises.open(filePath, "r");
	try {
		const entries = await readCentralDirectory(handle, fileSize);
		if (!entries) return "unknown";
		if (entries.some((e) => e.flags & DATA_DESCRIPTOR_FLAG)) return "rewrite";
		for (const entry of entries) {
			if (!WORKSHEET_ENTRY.test(entry.name) || entry.name.endsWith("/")) continue;
			const needs = await entryNeedsRepair(filePath, handle, entry);
			if (needs === null) return "unknown";
			if (needs) return "rewrite";
		}
		return "fine";
	} finally {
		await handle.close();
	}
}
/**
* Files already known to need no repair, by path, size and mtime: the CLI
* reads one file several times (count, mapping sample, batches), and each
* pass would otherwise scan every worksheet again (F-038).
*/
const KNOWN_FINE = /* @__PURE__ */ new Map();
const KNOWN_FINE_MAX = 32;
function rememberFine(path, stat) {
	KNOWN_FINE.delete(path);
	KNOWN_FINE.set(path, {
		size: stat.size,
		mtimeMs: stat.mtimeMs
	});
	if (KNOWN_FINE.size > KNOWN_FINE_MAX) {
		const oldest = KNOWN_FINE.keys().next().value;
		if (oldest !== void 0) KNOWN_FINE.delete(oldest);
	}
}
/**
* Returns a repaired temp copy when the workbook needs it — address-less
* worksheets rewritten with sequential addresses, and/or a streamed
* (data-descriptor) zip normalized to a canonical layout exceljs can
* read — or null when the file is fine as-is (the common case — no
* write happens).
*
* The decision streams (F-038): the common, well-formed file is never
* loaded into memory and no worksheet size cap applies to it. Only a file
* that needs the rewrite is loaded, and only its worksheets are capped.
*/
async function repairAddresslessXlsx(filePath, options = {}) {
	const stat = await promises.stat(filePath);
	const known = KNOWN_FINE.get(filePath);
	if (known && known.size === stat.size && known.mtimeMs === stat.mtimeMs) return null;
	if (await quickVerdict(filePath, stat.size).catch(() => "unknown") === "fine") {
		rememberFine(filePath, stat);
		return null;
	}
	const repaired = await fullRepair(filePath, options.maxRepairableSheetBytes ?? MAX_REPAIRABLE_SHEET_BYTES);
	if (!repaired) rememberFine(filePath, stat);
	return repaired;
}
/** The in-memory rewrite, for a file that needs it (or could not be told). */
async function fullRepair(filePath, maxSheetBytes) {
	const source = await promises.readFile(filePath);
	const needsZipNormalization = zipUsesDataDescriptors(source);
	const zip = await JSZip.loadAsync(source);
	let repairedAny = false;
	for (const entryName of Object.keys(zip.files)) {
		if (!WORKSHEET_ENTRY.test(entryName)) continue;
		const entry = zip.files[entryName];
		if (entry.dir) continue;
		const xml = await inflateWorksheetCapped(entry, entryName, maxSheetBytes);
		if (!sheetNeedsAddressRepair(xml)) continue;
		zip.file(entryName, repairSheetXml(xml));
		repairedAny = true;
	}
	if (!repairedAny && !needsZipNormalization) return null;
	const repairedPath = join(tmpdir(), `xlsx-repair-${randomBytes(16).toString("hex")}.xlsx`);
	const buffer = await zip.generateAsync({
		type: "nodebuffer",
		compression: "DEFLATE"
	});
	await promises.writeFile(repairedPath, buffer);
	return {
		path: repairedPath,
		cleanup: async () => {
			await promises.rm(repairedPath, { force: true });
		}
	};
}

//#endregion
//#region ../tabular/dist/read/xlsx.js
async function createReader(path, options) {
	const reader = new (await (loadExcelJS())).stream.xlsx.WorkbookReader(path, options);
	reader.model = { sheets: [] };
	return reader;
}
async function loadSharedStrings(path) {
	const reader = await createReader(path, {
		worksheets: "ignore",
		sharedStrings: "emit",
		hyperlinks: "ignore",
		styles: "ignore"
	});
	const seeded = reader;
	seeded.sharedStrings = [];
	seeded.workbookRels = [];
	const table = /* @__PURE__ */ new Map();
	const parseable = reader;
	for await (const event of parseable.parse()) if (event && "index" in event && "text" in event) table.set(Number(event.index), event.text);
	return table;
}
function normalizeCellValue(value, sharedStrings) {
	if (value === null || value === void 0) return "";
	if (typeof value === "number" && Number.isNaN(value)) return "";
	if (value instanceof Date) return value.toISOString();
	if (typeof value === "object") {
		const cell = value;
		if ("sharedString" in cell) {
			const resolved = sharedStrings.get(Number(cell.sharedString));
			return resolved === void 0 ? "" : normalizeCellValue(resolved, sharedStrings);
		}
		if ("richText" in cell && Array.isArray(cell.richText)) return cell.richText.map((part) => part.text ?? "").join("");
		if ("result" in cell) return normalizeCellValue(cell.result, sharedStrings);
		if ("text" in cell) return cell.text;
		if ("error" in cell) return "";
	}
	return value;
}
function rowValues(row) {
	return Array.isArray(row.values) ? row.values : [];
}
/**
* Stream the first worksheet of an xlsx file as header-keyed rows. Repairs
* address-less and streamed-zip workbooks into a temp copy first (see
* xlsx-address-repair.ts) and removes that copy when the generator ends,
* including when the consumer stops early.
*/
async function* streamXlsxRows(path) {
	const repaired = await repairAddresslessXlsx(path);
	const sourcePath = repaired ? repaired.path : path;
	try {
		const sharedStrings = await loadSharedStrings(sourcePath);
		const workbookReader = await createReader(sourcePath, {
			worksheets: "emit",
			sharedStrings: "cache",
			hyperlinks: "ignore",
			styles: "cache"
		});
		let headers = null;
		for await (const worksheetReader of workbookReader) {
			for await (const row of worksheetReader) {
				const values = rowValues(row);
				if (!headers) {
					headers = normalizeHeaders(values.slice(1).map((value) => normalizeCellValue(value, sharedStrings)));
					continue;
				}
				const record = {};
				headers.forEach((header, i) => {
					const cell = normalizeCellValue(values[i + 1], sharedStrings);
					setRowCell(record, header, typeof cell === "string" ? cell.trim() : cell);
				});
				yield {
					headers,
					row: record
				};
			}
			return;
		}
	} finally {
		await repaired?.cleanup();
	}
}

//#endregion
export { streamXlsxRows };