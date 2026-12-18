//#region ../tabular/dist/read/headers.js
/**
* One header normalisation for every format (ENG-5832, D1; fixes ENG-4414).
*
* Every reader runs its header names through `normalizeHeaders`: strip a
* byte-order mark, trim, and make duplicates unique ("Description",
* "Description" → "Description", "Description (2)"). Vendor exports (e.g.
* Testmo) repeat column names; keyed row objects would otherwise keep only
* the LAST duplicate.
*
* For the JSON family and YAML there is no header row: the headers are the
* union of the row keys in order of first appearance (`HeaderUnion`), so a
* key that first shows up on row 2 is a column too (ENG-4414: the old JSON
* path took the first row's keys only).
*/
const BOM = /^\uFEFF/;
function headerText(raw) {
	if (raw === null || raw === void 0) return "";
	if (typeof raw === "string") return raw;
	if (typeof raw === "object") return JSON.stringify(raw);
	return String(raw);
}
function cleanHeader(raw) {
	return headerText(raw).replace(BOM, "").trim();
}
/** Disambiguate duplicates; unique names are left alone. */
function uniquifyHeaders(headers) {
	const taken = /* @__PURE__ */ new Set();
	const seen = /* @__PURE__ */ new Map();
	return headers.map((header) => uniqueName(header, taken, seen));
}
function uniqueName(header, taken, seen) {
	let count = seen.get(header) ?? 0;
	let name = count === 0 ? header : `${header} (${count + 1})`;
	while (taken.has(name)) {
		count++;
		name = `${header} (${count + 1})`;
	}
	seen.set(header, count + 1);
	taken.add(name);
	return name;
}
/**
* Set one cell of a keyed row by DEFINING it (F-223). Header names come from
* the file, and `row['__proto__'] = value` on a plain object swaps the
* row's prototype instead of adding a column: the column vanishes and its
* value's keys read as inherited cells of every other header. Defined, the
* cell is an own property like any other.
*/
function setRowCell(row, header, value) {
	Object.defineProperty(row, header, {
		value,
		enumerable: true,
		writable: true,
		configurable: true
	});
}
/** Strip the BOM, trim, and uniquify a header row. */
function normalizeHeaders(raw) {
	return uniquifyHeaders(raw.map(cleanHeader));
}
/**
* Header union for keyed rows (JSON family, YAML). Feed it each row in
* order; it returns the row re-keyed by normalised header and keeps the
* running union of headers in order of first appearance.
*/
var HeaderUnion = class {
	byRawKey = /* @__PURE__ */ new Map();
	taken = /* @__PURE__ */ new Set();
	seen = /* @__PURE__ */ new Map();
	current = [];
	/** The union so far. A new array whenever it grows; stable otherwise. */
	get headers() {
		return this.current;
	}
	add(record) {
		const row = {};
		let grew = false;
		for (const [rawKey, value] of Object.entries(record)) {
			let header = this.byRawKey.get(rawKey);
			if (header === void 0) {
				header = uniqueName(cleanHeader(rawKey), this.taken, this.seen);
				this.byRawKey.set(rawKey, header);
				if (!grew) {
					this.current = [...this.current];
					grew = true;
				}
				this.current.push(header);
			}
			setRowCell(row, header, value);
		}
		return row;
	}
};

//#endregion
export { HeaderUnion, normalizeHeaders, setRowCell };