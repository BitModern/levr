import { GATE_KEY_TECHNIQUE, JUDGE_GATE_KEYS, JUDGE_REQUIREMENT_IMPLICIT_CONTEXT, JUDGE_REQUIREMENT_NEGATED_FILTER, VERIFICATION_TECHNIQUES, lintJudgeRequirementContext, lintJudgeRequirementNegatedFilter } from "./verification-technique-Cq-cy8cY.js";
import { chmodSync, linkSync, lstatSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { z } from "zod/v4";
import { LineCounter, Pair, YAMLMap, YAMLParseError, isAlias, isMap, isNode, isPair, isScalar, isSeq, parseAllDocuments, parseDocument, stringify, visit } from "yaml";

//#region ../shared/dist/gate-files/schema.js
/** The `$id` of the published JSON Schema, and the editor `$schema` URL. */
const GATE_FILE_SCHEMA_ID = "https://api.levr.one/v1/schemas/gate-file.v1.json";
/** A gate id: stable within one file, addressed by add / edit / remove. */
const GATE_ID_RE = /^[a-z][a-z0-9_-]{0,31}$/;
/** An issue identifier (`ENG-123`) or a UUID. */
const GATE_FILE_ISSUE_RE = /^(?:[A-Za-z][A-Za-z0-9]*-\d+|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/;
/** A plan-local deliverable key (`D3`, or `D7a` after a split). */
const GATE_FILE_DELIVERABLE_RE = /^D\d+[a-z]?$/;
const GateEntrySchema = z.strictObject({
	id: z.string().regex(GATE_ID_RE, "a gate id is lowercase, starts with a letter and has at most 32 characters"),
	name: z.string().min(1),
	description: z.string().optional(),
	technique: z.enum(VERIFICATION_TECHNIQUES),
	type: z.string().min(1),
	params: z.record(z.string(), z.unknown()),
	expected: z.union([z.string(), z.number()]).optional(),
	required: z.boolean().default(true),
	advisory_reason: z.string().min(1).optional()
});
const GateFileSchema = z.strictObject({
	version: z.literal(1),
	issue: z.string().regex(GATE_FILE_ISSUE_RE, "issue is an identifier (ENG-123) or a UUID").optional(),
	deliverable: z.string().regex(GATE_FILE_DELIVERABLE_RE, "deliverable is D<n>").optional(),
	partial: z.boolean().default(false),
	gates: z.array(GateEntrySchema)
}).superRefine((file, ctx) => {
	const seen = /* @__PURE__ */ new Map();
	file.gates.forEach((gate, index) => {
		const first = seen.get(gate.id);
		if (first !== void 0) ctx.addIssue({
			code: "custom",
			path: [
				"gates",
				index,
				"id"
			],
			message: `duplicate gate id '${gate.id}' (first used by gates[${first}])`
		});
		else seen.set(gate.id, index);
	});
});
/** The gate file v1 JSON Schema (input shape: defaults are optional keys). */
function gateFileJsonSchema() {
	const { $schema,...rest } = z.toJSONSchema(GateFileSchema, { io: "input" });
	return {
		$schema,
		$id: GATE_FILE_SCHEMA_ID,
		title: "Levr gate file v1",
		...rest
	};
}

//#endregion
//#region ../shared/dist/gate-files/gate-name-key.js
/**
* Gate test names without the deliverable prefix — plan ENG-5752 D6.
*
* Until D6 every gate test was named `D<n>-G<m>: <gate name>` (or, for an L1
* cluster, `D<n>-<cluster name>`). The deliverable already lives on the
* `gates` link's issue and moves to the gate RUN's name, so the test name
* carries the gate name alone.
*
* Pure domain logic: no framework, no ORM, no I/O.
*
*  - `stripLegacyGateNamePrefix` removes a legacy prefix from an incoming
*    name, so a payload built by an older gate-parser deploys under the new
*    name.
*  - the deploy planner matches a declared name to a gate whose test still
*    carries the prefix (ENG-6070 R25), so the first redeploy of a plan
*    deployed with prefixed names RENAMES its tests (same ids) instead of
*    recreating them.
*  - `gateKeyTextFromName` is the text the name-based gate-type fallback reads
*    (the step `type` is always asked first).
*/
/**
* The gate-id form: `D1-G1: `, `D1-G1-G4: `, `D1-G8+: `, `D1-G5g11b: `,
* `D12a-G3.5: `, and the doubled `D6-D6-G8b: ` an id that already carried its
* deliverable produced. The plan's binding regex (`^D\d+[a-z]?-G[\d+\-]*:\s*`)
* is a subset of this one; it is widened only to the gate-id shapes the old
* gate-parser actually emitted (letters, dots, a second `G`), so every such
* name strips to its gate name.
*/
const GATE_ID_PREFIX = /^D\d+[a-z]?-(?:D\d+[a-z]?-)?G[\w.+\-/]*:\s*/;
/**
* The bare deliverable form: `D1-` (the old cluster names `D1-misc`, and the
* plan's second binding regex). A real gate name of this shape, such as
* `D2-compat check`, is stripped too — the plan accepts that and the spec
* pins it.
*/
const DELIVERABLE_PREFIX = /^D\d+[a-z]?-/;
/**
* The name without a legacy deliverable prefix, or the name unchanged when it
* has none. Never returns an empty string: a name that is ONLY a prefix is
* returned as it was, because a gate with no name is worse than an odd one.
*/
function stripLegacyGateNamePrefix(name) {
	const trimmed = name.trim();
	for (const re of [GATE_ID_PREFIX, DELIVERABLE_PREFIX]) {
		const m = re.exec(trimmed);
		if (!m) continue;
		const rest = trimmed.slice(m[0].length).trim();
		return rest.length > 0 ? rest : name;
	}
	return name;
}
/**
* ENG-6070 R32 — the key two gate names are compared by: the legacy
* deliverable prefix stripped, trimmed, case-insensitive. An issue never has
* two live gates with the same key, and a declared name matches a gate by it.
*/
function gateNameKey(name) {
	return stripLegacyGateNamePrefix(name).trim().toLowerCase();
}

//#endregion
//#region ../shared/dist/gate-files/parse.js
/** 256 KB: far above any real gate file, far below anything abusive. */
const MAX_GATE_FILE_BYTES = 256 * 1024;
/** Alias expansion cap, passed to `toJS` as `maxAliasCount`. */
const MAX_GATE_FILE_ALIASES = 50;
/**
* At most this many diagnostics of one kind (YAML errors, duplicate keys,
* schema issues, extra documents) are located and returned; the rest are
* counted in one closing diagnostic, so hostile input cannot make locating
* errors the expensive part of a refusal.
*/
const MAX_GATE_FILE_ERRORS = 100;
/**
* A key that is a collection (or an alias to one) is named by converting it
* only when its source is at most this long and holds no alias; otherwise it
* is named by its bounded source text and refused (`COMPLEX_KEY`).
*/
const MAX_GATE_FILE_COMPLEX_KEY_CHARS = 256;
/** The only gate file version this parser reads. */
const SUPPORTED_GATE_FILE_VERSION = 1;
/**
* The path segment naming the document's ROOT NODE (`['$']`), as in JSONPath.
* It is distinct from `[]`, which names the document as a whole and is used
* only for refusals raised before any node exists (the size cap).
*/
const GATE_FILE_ROOT = "$";
/**
* The root segment of document `n` of a multi-document stream (`'$2'` for the
* second). Such a stream is always refused, and an error inside document n
* carries a path rooted here: `['$2', 'gates', 0]`. The first document's
* paths are unprefixed, as for a single-document file.
*/
function documentRoot(n) {
	return n <= 1 ? GATE_FILE_ROOT : `${GATE_FILE_ROOT}${n}`;
}
/** Re-root a first-document path at another document's root segment. */
function rebase(path$1, rootSegment) {
	if (rootSegment === GATE_FILE_ROOT) return path$1;
	if (path$1.length === 1 && path$1[0] === GATE_FILE_ROOT) return [rootSegment];
	return [rootSegment, ...path$1];
}
const LOCATORS = /* @__PURE__ */ new WeakMap();
/** The source locator of a file returned by `parseGateFile`, if any. */
function gateFileLocator(file) {
	return LOCATORS.get(file);
}
function byteLength(text) {
	return new TextEncoder().encode(text).length;
}
/** The size cap's refusal: raised before any node exists. */
function sizeCapError(message) {
	return {
		path: [],
		line: 1,
		column: 1,
		message
	};
}
/** An error at the root node (`['$']`), at the start of the input. */
function rootError(message) {
	return {
		path: [GATE_FILE_ROOT],
		line: 1,
		column: 1,
		message
	};
}
function refuse$1(errors) {
	return {
		ok: false,
		errors
	};
}
/**
* Admits at most `MAX_GATE_FILE_ERRORS` diagnostics of one kind. Callers ask
* before locating one, so an omitted diagnostic costs nothing; `close` adds
* one diagnostic counting the omitted ones, at the first of them.
*/
var ErrorBudget = class {
	kind;
	used = 0;
	omitted = 0;
	first;
	constructor(kind) {
		this.kind = kind;
	}
	admit(path$1, offset) {
		if (this.used < MAX_GATE_FILE_ERRORS) {
			this.used += 1;
			return true;
		}
		if (this.omitted === 0) this.first = {
			path: path$1(),
			offset: offset()
		};
		this.omitted += 1;
		return false;
	}
	close(errors, at) {
		if (this.omitted > 0 && this.first) errors.push({
			path: this.first.path,
			...at(this.first.offset),
			message: `${this.omitted} more ${this.kind} not reported: at most ${MAX_GATE_FILE_ERRORS} are (MAX_GATE_FILE_ERRORS); this is where the first omitted one is`
		});
		return errors;
	}
};
/** Parse and validate the shape of a gate file v1. Never throws. */
function parseGateFile(text) {
	const res = parseGateFileInternal(text);
	return res.ok ? res : {
		ok: false,
		errors: res.errors
	};
}
/**
* [issue:ENG-22455] For editing a gate file by id (`levr gates edit` and
* `remove`): the document even when its fields fail the schema (a mistyped
* technique), so the edit can fix the field the errors name. Only a file
* whose YAML is sound qualifies: one document, version 1, no alias or key
* problems. Anything else is refused with its errors, as parseGateFile
* refuses it. The caller re-parses and validates the edited result before
* writing it (the edit helpers do), so an invalid file is never saved.
*/
function parseGateFileForEdit(text) {
	const res = parseGateFileInternal(text);
	if (res.ok) return {
		ok: true,
		doc: res.doc
	};
	if ("editableDoc" in res) return {
		ok: true,
		doc: res.editableDoc
	};
	return {
		ok: false,
		errors: res.errors
	};
}
function parseGateFileInternal(text) {
	try {
		return parseUnsafe(text);
	} catch (err) {
		return refuse$1([rootError(`gate file could not be parsed: ${err instanceof Error ? err.message : String(err)}`)]);
	}
}
function parseUnsafe(text) {
	if (typeof text !== "string") return refuse$1([rootError("gate file input is not text, so it has no readable root")]);
	const size = byteLength(text);
	if (size > MAX_GATE_FILE_BYTES) return refuse$1([sizeCapError(`gate file is ${size} bytes; the limit is ${MAX_GATE_FILE_BYTES} (MAX_GATE_FILE_BYTES)`)]);
	const lineCounter = new LineCounter();
	const options = {
		lineCounter,
		uniqueKeys: false,
		prettyErrors: false,
		keepSourceTokens: true,
		logLevel: "error"
	};
	const at = (offset) => {
		const { line, col } = lineCounter.linePos(offset);
		return {
			line,
			column: col
		};
	};
	const stream = parseAllDocuments(text, options);
	const docs = Array.isArray(stream) ? stream : [];
	const doc = docs[0] ?? parseDocument(text, options);
	for (const d of docs.length ? docs : [doc]) {
		addDuplicateKeyErrors(d);
		recordPropertyStarts(d);
	}
	/**
	* One document's parse errors, each located at the offending node (the
	* entry holding the error, not wherever the scanner noticed it, e.g. the
	* end of the input for an unterminated quote). `rootSegment` is the root
	* of the document's paths: '$' for the first, '$<n>' for document n.
	*/
	const yamlBudget = new ErrorBudget("YAML error(s)");
	const documentErrors = (d, rootSegment) => {
		const out = [];
		let index;
		for (const err of d.errors) {
			if (!yamlBudget.admit(() => [rootSegment], () => err.pos[0])) continue;
			index ??= locatedIndex(d, text);
			const located = nodeAtOffset(index, d, err.pos[0]);
			out.push({
				path: rebase(located.path, rootSegment),
				...at(located.offset ?? err.pos[0]),
				message: `${err.code}: ${firstLine(err.message)}`
			});
		}
		return out;
	};
	if (docs.length > 1) {
		const docBudget = new ErrorBudget("extra document(s)");
		const errors = documentErrors(doc, GATE_FILE_ROOT);
		docs.slice(1).forEach((d, i) => {
			const n = i + 2;
			const segment = documentRoot(n);
			const rootNode = d.contents;
			const start = isNode(rootNode) && rootNode.range ? rootNode.range[0] : d.range?.[0] ?? 0;
			if (docBudget.admit(() => [segment], () => start)) errors.push({
				path: [segment],
				...at(start),
				message: `MULTIPLE_DOCS: document ${n} of ${docs.length}; a gate file is a single YAML document`
			});
			errors.push(...documentErrors(d, segment));
		});
		docBudget.close(errors, at);
		return refuse$1(yamlBudget.close(errors, at));
	}
	if (doc.errors.length > 0) return refuse$1(yamlBudget.close(documentErrors(doc, GATE_FILE_ROOT), at));
	const root = doc.contents;
	if (!isMap(root)) {
		const kind = isSeq(root) ? "a sequence" : root ? "a scalar" : "empty";
		const offset = isNode(root) && root.range ? root.range[0] : 0;
		return refuse$1([{
			path: [GATE_FILE_ROOT],
			...at(offset),
			message: `a gate file is a mapping with version: 1 and gates; the document root is ${kind}`
		}]);
	}
	const versionPair = root.items.find((p) => isScalar(p.key) && p.key.value === "version");
	if (!versionPair) return refuse$1([{
		path: [GATE_FILE_ROOT],
		...at(root.range?.[0] ?? 0),
		message: `gate file: missing required key 'version'; the only supported version is ${SUPPORTED_GATE_FILE_VERSION}`
	}]);
	const versionValue = versionPair.value;
	if (!isScalar(versionValue) || versionValue.value !== SUPPORTED_GATE_FILE_VERSION) {
		const written = isNode(versionValue) && versionValue.range ? text.slice(versionValue.range[0], versionValue.range[1]).trim() : "(empty)";
		return refuse$1([{
			path: ["version"],
			...at(pairSpan(versionPair)?.start ?? root.range?.[0] ?? 0),
			message: `version: unsupported gate file version ${written}; the only supported version is the number ${SUPPORTED_GATE_FILE_VERSION}`
		}]);
	}
	const aliases = aliasesInOrder(doc, text);
	if (aliases.length > MAX_GATE_FILE_ALIASES) {
		const crossing = aliases[MAX_GATE_FILE_ALIASES];
		return refuse$1([{
			path: crossing.path.length ? crossing.path : [GATE_FILE_ROOT],
			...at(crossing.node.range?.[0] ?? root.range?.[0] ?? 0),
			message: `alias count refused: the document has ${aliases.length} aliases; at most ${MAX_GATE_FILE_ALIASES} (MAX_GATE_FILE_ALIASES, the maxAliasCount cap) are allowed`
		}]);
	}
	const collisions = convertedKeyCollisions(doc, text);
	if (collisions.length > 0) {
		const budget = new ErrorBudget("key error(s)");
		const errors = [];
		for (const { path: path$1, offset, key, kind } of collisions) {
			if (!budget.admit(() => path$1, () => offset)) continue;
			errors.push({
				path: path$1,
				...at(offset),
				message: kind === "complex" ? `COMPLEX_KEY: key '${key}' cannot be named: it is a collection longer than ${MAX_GATE_FILE_COMPLEX_KEY_CHARS} characters (MAX_GATE_FILE_COMPLEX_KEY_CHARS), holds an alias, or is an alias to one; a gate file's keys are scalars` : `DUPLICATE_KEY: key '${key}' repeats an earlier key of the same mapping once converted`
			});
		}
		return refuse$1(budget.close(errors, at));
	}
	let plain;
	try {
		plain = doc.toJS({ maxAliasCount: MAX_GATE_FILE_ALIASES });
	} catch (err) {
		const culprit = aliasCrossingCap(doc, text);
		const offset = culprit?.node.range ? culprit.node.range[0] : root.range?.[0] ?? 0;
		return refuse$1([{
			path: culprit?.path.length ? culprit.path : [GATE_FILE_ROOT],
			...at(offset),
			message: culprit ? `alias expansion refused (maxAliasCount ${MAX_GATE_FILE_ALIASES}): ${err instanceof Error ? err.message : String(err)}` : `gate file could not be converted: ${err instanceof Error ? err.message : String(err)}`
		}]);
	}
	const locate = (path$1) => {
		const offset = offsetOfPath(doc, text, path$1);
		return offset === void 0 ? void 0 : at(offset);
	};
	const cycle = firstCycle(plain);
	if (cycle) {
		const where = (cycle.length ? locate(cycle) : void 0) ?? at(isNode(doc.contents) && doc.contents.range ? doc.contents.range[0] : 0);
		return refuse$1([{
			path: cycle.length ? cycle : [GATE_FILE_ROOT],
			...where,
			message: `${cycle.join(".")}: CYCLIC_ALIAS: this alias names a mapping or sequence that contains it; a gate file's values must be finite trees`
		}]);
	}
	const rootPosition = () => at(isNode(doc.contents) && doc.contents.range ? doc.contents.range[0] : 0);
	/**
	* A zod issue at the node it names. A required key that is ABSENT has no
	* node: it is reported at the mapping that lacks it (the root is
	* `[GATE_FILE_ROOT]`), naming the missing key, never at a path that does
	* not exist.
	*/
	const locateIssue = (issuePath, code, zodMessage) => {
		const parentPath = issuePath.slice(0, -1);
		const last = issuePath[issuePath.length - 1];
		const parent = valueAt(plain, parentPath);
		const missing = code !== "unrecognized_keys" && last !== void 0 && parent !== null && typeof parent === "object" && !Array.isArray(parent) && !Object.prototype.hasOwnProperty.call(parent, last);
		const nodePath = missing ? parentPath : issuePath;
		const path$1 = nodePath.length ? nodePath : [GATE_FILE_ROOT];
		const where = (nodePath.length ? locate(nodePath) : rootPosition()) ?? rootPosition();
		const label = nodePath.length ? nodePath.join(".") : "gate file";
		const message = missing ? `missing required key '${String(last)}'` : code === "unrecognized_keys" ? `unknown key '${String(last)}'` : zodMessage;
		return {
			path: path$1,
			...where,
			message: `${label}: ${message}`
		};
	};
	const parsed = GateFileSchema.safeParse(plain);
	if (!parsed.success) {
		const budget = new ErrorBudget("schema issue(s)");
		const rootOffset = () => isNode(doc.contents) && doc.contents.range ? doc.contents.range[0] : 0;
		const errors = [];
		for (const issue of parsed.error.issues) {
			const base = issue.path.filter((p) => typeof p !== "symbol");
			const paths = issue.code === "unrecognized_keys" ? issue.keys.map((k) => [...base, k]) : [base];
			for (const issuePath of paths) {
				if (!budget.admit(() => [GATE_FILE_ROOT], rootOffset)) continue;
				errors.push(locateIssue(issuePath, issue.code, issue.message));
			}
		}
		return {
			ok: false,
			errors: budget.close(errors, at),
			editableDoc: doc
		};
	}
	LOCATORS.set(parsed.data, locate);
	return {
		ok: true,
		file: parsed.data,
		doc
	};
}
/** The plain value at `path`, or undefined when any step is absent. */
function valueAt(value, path$1) {
	let current = value;
	for (const segment of path$1) {
		if (current === null || typeof current !== "object") return void 0;
		current = current[segment];
	}
	return current;
}
function firstLine(message) {
	return message.split("\n")[0] ?? message;
}
/**
* The start offset of the node at `path`. For a missing key it falls back to
* the nearest existing ancestor; a key's own position is used for map entries
* so an unknown key is reported where it is written.
*/
function offsetOfPath(doc, source, path$1) {
	let node = doc.contents;
	let offset = isNode(node) && node.range ? node.range[0] : void 0;
	let barePair;
	for (const segment of path$1) {
		if (barePair) {
			if (keySegment(barePair, doc, source) !== String(segment)) break;
			node = barePair.value;
			barePair = void 0;
			continue;
		}
		if (isMap(node)) {
			const pair = mapKeyIndex(node, doc, source).get(String(segment));
			if (!pair) break;
			const span = pairSpan(pair);
			if (span) offset = span.start;
			node = pair.value;
		} else if (isSeq(node) && typeof segment === "number") {
			const item = node.items[segment];
			if (isPair(item)) {
				const span = pairSpan(item);
				if (span) offset = span.start;
				barePair = item;
				continue;
			}
			if (!isNode(item)) break;
			const itemSpan = nodeSpan(item);
			if (itemSpan) offset = itemSpan.start;
			node = item;
		} else break;
	}
	return offset;
}
/**
* Each mapping's entries by path segment, the first entry winning, built once
* per mapping so locating a path costs one lookup per segment, not a scan
* (and a key naming) per entry.
*/
const MAP_KEY_INDEX = /* @__PURE__ */ new WeakMap();
function mapKeyIndex(map, doc, source) {
	let index = MAP_KEY_INDEX.get(map);
	if (!index) {
		index = /* @__PURE__ */ new Map();
		for (const pair of map.items) {
			const key = keySegment(pair, doc, source);
			if (!index.has(key)) index.set(key, pair);
		}
		MAP_KEY_INDEX.set(map, index);
	}
	return index;
}
/**
* Entries of one mapping whose keys convert to the same JS key, and keys
* that cannot be named by conversion at all, in document order.
*/
function convertedKeyCollisions(doc, source) {
	const out = [];
	const indexes = /* @__PURE__ */ new WeakMap();
	visit(doc, { Map(_key, node, ancestry) {
		let base;
		const pathTo = (key) => {
			base ??= pathFromAncestry(ancestry, node, doc, source, indexes);
			return [...base, key];
		};
		const seen = /* @__PURE__ */ new Set();
		for (const pair of node.items) {
			const key = keySegment(pair, doc, source);
			const offset = pairSpan(pair)?.start ?? node.range?.[0] ?? 0;
			if (!keyIsNameable(pair.key, doc)) out.push({
				path: pathTo(key),
				offset,
				key,
				kind: "complex"
			});
			else if (seen.has(key)) out.push({
				path: pathTo(key),
				offset,
				key,
				kind: "duplicate"
			});
			else seen.add(key);
		}
	} });
	return out;
}
/**
* yaml's `uniqueKeys: true` check in linear time: a key whose scalar value is
* `===` an earlier key's of the same mapping is a DUPLICATE_KEY error at the
* key, with yaml's own code and message. As in yaml, only scalar keys can
* repeat (collections and aliases compare by identity) and NaN never equals
* itself; `convertedKeyCollisions` refuses keys that merely convert alike.
* The errors are merged into `doc.errors` in source order.
*/
function addDuplicateKeyErrors(doc) {
	const found = [];
	visit(doc, { Map(_key, node) {
		const seen = /* @__PURE__ */ new Set();
		for (const pair of node.items) {
			const key = pair.key;
			if (!isScalar(key)) continue;
			const value = key.value;
			if (typeof value === "number" && Number.isNaN(value)) continue;
			if (seen.has(value)) {
				const offset = key.range?.[0] ?? pairSpan(pair)?.start ?? node.range?.[0] ?? 0;
				found.push(new YAMLParseError([offset, offset + 1], "DUPLICATE_KEY", "Map keys must be unique"));
			} else seen.add(value);
		}
	} });
	if (found.length === 0) return;
	const merged = [];
	let j = 0;
	for (const err of doc.errors) {
		while (j < found.length && found[j].pos[0] < err.pos[0]) {
			merged.push(found[j]);
			j += 1;
		}
		merged.push(err);
	}
	merged.push(...found.slice(j));
	doc.errors = merged;
}
/**
* The path of the first value (in document order) that is one of its own
* ancestors, or undefined when `value` is a finite tree. Iterative, and each
* shared (aliased, acyclic) object is walked once, so it is linear in the
* number of distinct objects and cannot overflow the stack.
*/
function firstCycle(value) {
	const isObject = (v) => v !== null && typeof v === "object";
	if (!isObject(value)) return void 0;
	const onPath = /* @__PURE__ */ new Set();
	const done = /* @__PURE__ */ new Set();
	const entriesOf = (node) => Array.isArray(node) ? node.map((v, i) => [i, v]) : Object.entries(node);
	const stack = [{
		node: value,
		path: [],
		entries: entriesOf(value),
		next: 0
	}];
	onPath.add(value);
	while (stack.length > 0) {
		const top = stack[stack.length - 1];
		if (top.next >= top.entries.length) {
			stack.pop();
			onPath.delete(top.node);
			done.add(top.node);
			continue;
		}
		const [key, child] = top.entries[top.next];
		top.next += 1;
		if (!isObject(child) || done.has(child)) continue;
		const path$1 = [...top.path, key];
		if (onPath.has(child)) return path$1;
		onPath.add(child);
		stack.push({
			node: child,
			path: path$1,
			entries: entriesOf(child),
			next: 0
		});
	}
}
function aliasesInOrder(doc, source) {
	const hits = [];
	const indexes = /* @__PURE__ */ new WeakMap();
	visit(doc, { Alias(_key, node, ancestry) {
		hits.push({
			node,
			path: pathFromAncestry(ancestry, node, doc, source, indexes)
		});
	} });
	return hits;
}
/** Does `toJS` throw when only the first `keep` aliases are left in place? */
function throwsWithAliasPrefix(doc, keep) {
	const copy = doc.clone();
	let index = 0;
	visit(copy, { Alias() {
		index += 1;
		return index > keep ? copy.createNode(null) : void 0;
	} });
	try {
		copy.toJS({ maxAliasCount: MAX_GATE_FILE_ALIASES });
		return false;
	} catch {
		return true;
	}
}
/**
* The alias whose resolution makes `toJS` throw: the one that crosses
* `maxAliasCount` (or cannot be resolved). `toJS` resolves aliases in
* document order and each count depends only on earlier aliases, so "the
* first k aliases throw" is monotonic in k; a binary search finds the
* smallest such k, and alias k is the culprit.
*/
function aliasCrossingCap(doc, source) {
	const hits = aliasesInOrder(doc, source);
	if (hits.length === 0 || !throwsWithAliasPrefix(doc, hits.length)) return;
	let low = 1;
	let high = hits.length;
	while (low < high) {
		const mid = Math.floor((low + high) / 2);
		if (throwsWithAliasPrefix(doc, mid)) high = mid;
		else low = mid + 1;
	}
	return hits[low - 1];
}
/** A located node's full path, rebuilt from its parent chain. */
function locatedPath(node) {
	const parts = [];
	for (let n = node; n; n = n.parent) parts.push(n.rel);
	return parts.reverse().flat();
}
/**
* Every map entry and sequence item of the document, with its path, span
* (first property .. value end) and its real parent, in pre-order, so a
* node's descendants are exactly the slice `index + 1 .. last`. Paths are NOT
* unique (repeated keys, keys that convert alike), so nodes are related only
* through `parent`, never by comparing paths. A flow sequence's bare pair is
* the item `[i]` with the entry `[i, key]` as its child. Built once per
* document and shared by every error located in it; a node stores only its
* own segments, so building it never copies whole paths.
*/
function locatedIndex(doc, source) {
	const out = [];
	const add = (rel, span, parent) => {
		if (!span) return void 0;
		const node = {
			rel,
			...span,
			parent,
			depth: parent ? parent.depth + 1 : 0,
			index: out.length,
			last: out.length
		};
		out.push(node);
		return node;
	};
	const close = (node) => {
		if (node) node.last = out.length - 1;
	};
	const walk = (node, parent, rel) => {
		if (isMap(node)) for (const pair of node.items) {
			const segments = [...rel, keySegment(pair, doc, source)];
			const entry = add(segments, pairSpan(pair), parent);
			walk(pair.value, entry ?? parent, entry ? [] : segments);
			close(entry);
		}
		else if (isSeq(node)) node.items.forEach((item, index) => {
			const segments = [...rel, index];
			if (isPair(item)) {
				const span = pairSpan(item);
				const located$1 = add(segments, span, parent);
				const key = keySegment(item, doc, source);
				const entry = add(located$1 ? [key] : [...segments, key], span, located$1 ?? parent);
				walk(item.value, entry ?? located$1 ?? parent, entry ? [] : located$1 ? [key] : [...segments, key]);
				close(entry);
				close(located$1);
				return;
			}
			const located = add(segments, nodeSpan(item), parent);
			walk(item, located ?? parent, located ? [] : segments);
			close(located);
		});
	};
	walk(doc.contents, void 0, []);
	return out;
}
/**
* The node an error at `offset` belongs to. THE GUARANTEE: every post-parse
* error names a node: the containing node, else the entry it trails, else the
* root. In order:
*   1. the deepest entry or item whose span (first property .. value end)
*      CONTAINS the offset, unless the offset trails one of ITS descendants
*      (`- "a" junk` is inside `gates` but after item 0): then that one;
*   2. else the entry or item the offset TRAILS: the one whose value ends
*      nearest before it (a stray token after a value, junk on a later line),
*      the deepest on a tie;
*   3. else, when the offset precedes every entry (or there is none), the
*      root node `[GATE_FILE_ROOT]`.
* Nesting is the real parent chain, never path equality: two entries can
* share a path (`gates: [x]` then a duplicate `gates: []`).
* The location is the chosen node's start (the root's own properties, which
* precede its range, are located at the error itself). Never an empty path.
* `nodes` is the document's `locatedIndex`, built once by the caller.
*/
function nodeAtOffset(nodes, doc, offset) {
	const trailed = (from, to) => {
		let found;
		for (let i = from; i <= to; i++) {
			const n = nodes[i];
			if (n.end > offset) continue;
			if (!found || n.end > found.end || n.end === found.end && n.depth > found.depth) found = n;
		}
		return found;
	};
	let best;
	for (const n of nodes) {
		if (n.start > offset || offset > n.end) continue;
		if (!best || n.depth > best.depth || n.depth === best.depth && n.start > best.start) best = n;
	}
	if (best) best = trailed(best.index + 1, best.last) ?? best;
	else best = trailed(0, nodes.length - 1);
	if (best) return {
		path: locatedPath(best),
		offset: best.start
	};
	const root = doc.contents;
	const rootStart = isNode(root) && root.range ? root.range[0] : void 0;
	return {
		path: [GATE_FILE_ROOT],
		offset: rootStart === void 0 ? void 0 : Math.min(rootStart, offset)
	};
}
function seqIndexOf(seq, child, indexes) {
	let positions = indexes.get(seq);
	if (!positions) {
		positions = /* @__PURE__ */ new Map();
		for (let i = 0; i < seq.items.length; i++) if (!positions.has(seq.items[i])) positions.set(seq.items[i], i);
		indexes.set(seq, positions);
	}
	return positions.get(child) ?? -1;
}
function pathFromAncestry(ancestry, node, doc, source, indexes) {
	const path$1 = [];
	const chain = [...ancestry, node];
	for (let i = 0; i < chain.length - 1; i++) {
		const parent = chain[i];
		const child = chain[i + 1];
		if (isSeq(parent)) {
			const index = seqIndexOf(parent, child, indexes);
			if (index >= 0) path$1.push(index);
		} else if (isPair(parent)) path$1.push(keySegment(parent, doc, source));
	}
	return path$1;
}
/**
* Each alias of a document resolved to its anchored node, in ONE pass: yaml's
* own `Alias.resolve` walks the whole document per call, which naming many
* alias keys would repeat. The rule is yaml's: the last node carrying the
* anchor before the alias, in document order.
*/
const ALIAS_TARGETS = /* @__PURE__ */ new WeakMap();
function aliasTarget(alias, doc) {
	let targets = ALIAS_TARGETS.get(doc);
	if (!targets) {
		const resolved = /* @__PURE__ */ new Map();
		const anchors = /* @__PURE__ */ new Map();
		visit(doc, { Node(_key, node) {
			if (isAlias(node)) resolved.set(node, anchors.get(node.source));
			else if (node.anchor) anchors.set(node.anchor, node);
		} });
		targets = resolved;
		ALIAS_TARGETS.set(doc, targets);
	}
	return targets.get(alias);
}
/**
* The node whose conversion names `key`: the key itself, or an alias's
* scalar target. Undefined when the key cannot be named by conversion within
* the bound: a collection longer than `MAX_GATE_FILE_COMPLEX_KEY_CHARS` or
* holding an alias (whose expansion is unbounded), or an alias to anything
* but a scalar (yaml names such a key by its alias text, not its value).
*/
function nameableKeyNode(key, doc) {
	if (isAlias(key)) {
		const target = aliasTarget(key, doc);
		return isScalar(target) ? target : void 0;
	}
	const node = key;
	if (!isNode(node)) return void 0;
	if (isScalar(node)) return node;
	if (!node.range) return void 0;
	if (node.range[1] - node.range[0] > MAX_GATE_FILE_COMPLEX_KEY_CHARS) return;
	let holdsAlias = false;
	visit(node, { Alias() {
		holdsAlias = true;
		return visit.BREAK;
	} });
	return holdsAlias ? void 0 : node;
}
/**
* Can `key` be named the way `toJS` names it? A missing key (`: v`) and
* every scalar can; see `nameableKeyNode` for collections and aliases.
*/
function keyIsNameable(key, doc) {
	return key === null || key === void 0 || nameableKeyNode(key, doc) !== void 0;
}
/** Key names, per pair; pairs are per-parse objects. */
const KEY_SEGMENTS = /* @__PURE__ */ new WeakMap();
/**
* A map entry's path segment, total over every key kind, and the SAME name
* `toJS` (and therefore a zod issue path) gives it: a string key is itself;
* any other key (bool, number, null, timestamp, alias, a complex `? ` key) is
* named by converting that KEY alone (never the entry's value), so `true` is
* 'true', `~` is '', an alias is its target's value and `? [a, b]` is
* '[ a, b ]'. A key that cannot be converted within the bound (see
* `nameableKeyNode`), or whose conversion fails, is named by its source text
* as written, at most `MAX_GATE_FILE_COMPLEX_KEY_CHARS` characters. Computed
* once per entry.
*/
function keySegment(pair, doc, source) {
	const key = pair.key;
	if (isScalar(key) && typeof key.value === "string") return key.value;
	const cached = KEY_SEGMENTS.get(pair);
	if (cached !== void 0) return cached;
	const name = convertedKeyName(key, doc) ?? writtenKey(key, source);
	KEY_SEGMENTS.set(pair, name);
	return name;
}
function convertedKeyName(key, doc) {
	const node = key === null || key === void 0 ? key : nameableKeyNode(key, doc);
	if (node === void 0 && key !== void 0) return void 0;
	try {
		const single = new YAMLMap(doc.schema);
		single.items = [new Pair(node, null)];
		const plain = single.toJS(doc, { maxAliasCount: MAX_GATE_FILE_ALIASES });
		const [name] = Object.keys(plain);
		return name;
	} catch {
		return;
	}
}
function writtenKey(key, source) {
	if (isNode(key) && key.range) {
		const [from, to] = key.range;
		const end = Math.min(to, from + MAX_GATE_FILE_COMPLEX_KEY_CHARS);
		return source.slice(from, end).trim() + (end < to ? "..." : "");
	}
	return "";
}
/**
* Where a node's source starts once its PROPERTIES (anchors `&a`, tags `!t`)
* are counted, keyed by the node's CST token. yaml's `range[0]` is the start
* of the content only, so an error raised on a property (a second anchor or
* tag) would otherwise fall outside the node and be blamed on its parent.
* Filled from the CST by `recordPropertyStarts`; tokens are per-parse objects.
*/
const PROPERTY_START = /* @__PURE__ */ new WeakMap();
function firstPropertyOffset(tokens) {
	const props = (tokens ?? []).filter((t) => t.type === "anchor" || t.type === "tag");
	return props.length ? Math.min(...props.map((t) => t.offset)) : void 0;
}
/**
* Record the property start of every key, value and item, from the CST of
* every collection: a key's properties are in its item's `start`, a value's
* in `sep` when the item has a key (or `:`), else in `start` (a sequence item).
*/
function recordPropertyStarts(doc) {
	visit(doc, { Node(_key, node) {
		if (!isMap(node) && !isSeq(node)) return;
		const token = node.srcToken;
		if (!token || !Array.isArray(token.items)) return;
		for (const raw of token.items) {
			const hasKeyPart = raw.key != null || (raw.sep?.length ?? 0) > 0;
			if (raw.key) {
				const at = firstPropertyOffset(raw.start);
				if (at !== void 0) PROPERTY_START.set(raw.key, at);
			}
			if (raw.value) {
				const at = firstPropertyOffset(hasKeyPart ? raw.sep : raw.start);
				if (at !== void 0) PROPERTY_START.set(raw.value, at);
			}
		}
	} });
}
/** A node's span: from its first property to the end of its value. */
function nodeSpan(node) {
	if (!isNode(node) || !node.range) return void 0;
	const token = node.srcToken;
	const propStart = token ? PROPERTY_START.get(token) : void 0;
	return {
		start: Math.min(propStart ?? node.range[0], node.range[0]),
		end: node.range[1]
	};
}
/** Where an entry starts (its key, else its value) and its value ends. */
function pairSpan(pair) {
	const key = nodeSpan(pair.key);
	const value = nodeSpan(pair.value);
	const start = key?.start ?? value?.start;
	const end = value?.end ?? key?.end;
	if (start === void 0 || end === void 0) return void 0;
	return {
		start,
		end
	};
}

//#endregion
//#region ../shared/dist/gate-files/issue-placeholders.js
/**
* ENG-20334 (plan ENG-20287 D1.9, review R4 C1/C16) — issue placeholders.
*
* The grammar of `scripts/gates/gate-parser.py` `_resolve_templates`
* (case-insensitive): `{this_issue_uuid}`, `{deliverable_issue_uuid}` and
* `{d<N>[a-z]?_uuid}`. Unlike the Python, which warned and deployed the token
* literally, this resolver never returns a half-resolved set: it resolves
* every token or lists every one it could not.
*
* It is the one resolver for every deploy path (backend `deployByIssue`, the
* CLI's legacy path).
*/
/** One placeholder token (not global: build a `g` copy to scan). */
const ISSUE_PLACEHOLDER_RE = /\{(?:this_issue_uuid|deliverable_issue_uuid|d(\d+[a-z]?)_uuid)\}/i;
/** Only the `{dN_uuid}` form. */
const DELIVERABLE_PLACEHOLDER_RE = /\{d(\d+[a-z]?)_uuid\}/i;
function lookupDeliverable(ctx, key) {
	const map = ctx.deliverables;
	if (!map) return void 0;
	const lower = key.toLowerCase();
	for (const [k, v] of Object.entries(map)) if (String(k).toLowerCase() === lower && v) return v;
}
function resolveString(text, ctx, onMissing) {
	return text.replace(new RegExp(ISSUE_PLACEHOLDER_RE.source, "gi"), (token, n) => {
		const value = n === void 0 ? ctx.self : lookupDeliverable(ctx, n);
		if (!value) {
			onMissing(token);
			return token;
		}
		return value;
	});
}
function resolveValue(value, path$1, ctx, onMissing) {
	if (typeof value === "string") return resolveString(value, ctx, (token) => onMissing(path$1.join("."), token));
	if (Array.isArray(value)) return value.map((item, i) => resolveValue(item, [...path$1, String(i)], ctx, onMissing));
	if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveValue(v, [...path$1, k], ctx, onMissing)]));
	return value;
}
/**
* Resolve every placeholder in every string of every step's `params`
* (nested objects and arrays included). Pure: the input is not mutated.
*/
function resolveIssuePlaceholders(gates, ctx = {}) {
	const unresolved = [];
	const resolved = gates.map((gate, gateIndex) => {
		const steps = gate.data?.steps;
		if (!steps) return gate;
		const gateLabel = gate.name ?? `#${gateIndex}`;
		const nextSteps = steps.map((step) => {
			if (step.params === void 0) return step;
			const params = resolveValue(step.params, [], ctx, (param, token) => unresolved.push({
				gate: gateLabel,
				param,
				token
			}));
			return {
				...step,
				params
			};
		});
		return {
			...gate,
			data: {
				...gate.data,
				steps: nextSteps
			}
		};
	});
	if (unresolved.length > 0) return {
		ok: false,
		unresolved
	};
	return {
		ok: true,
		gates: resolved
	};
}

//#endregion
//#region ../shared/dist/gate-files/validate.js
/**
* GQ-12, ported verbatim from `gate-parser.py` `validate_forbidden_commands`:
* the same twelve `(pattern, name)` entries with the Python's word
* boundaries. A BLOCKLIST, not an endorsement of anything it accepts.
*/
const FORBIDDEN_COMMANDS = [
	[/\bxargs\b/, "xargs"],
	[/\bsed\b/, "sed"],
	[/\bawk\b/, "awk"],
	[/\bcut\b/, "cut"],
	[/\beval\b/, "eval"],
	[/\bwc\s+-l\b/, "wc -l"],
	[/\bexpr\b/, "expr"],
	[/\bbc\b(?!\w)/, "bc"],
	[/\bsort\b/, "sort"],
	[/\buniq\b/, "uniq"],
	[/\btr\b(?!\w)/, "tr"],
	[/\btest\s+\d+\s+-[lg][te]\b/, "test N -lt/le/gt/ge (use threshold instead)"]
];
/**
* 8 KB: far above any real gate command. A longer command is refused with a
* diagnostic and never scanned.
*/
const MAX_GATE_COMMAND_CHARS = 8 * 1024;
/**
* Deepest nesting of `$(...)`, backticks and `sh -c '...'` bodies the
* pipeline scan descends into. A body nested deeper is not split; any
* `wc -l` in it is then rejected by `nonExemptWcL`'s fail-closed count.
*/
const MAX_SHELL_SCAN_DEPTH = 32;
/**
* The type whose technique the author chooses: a `shell` gate carries its
* command as a param, so it counts as its authored technique (the Python's
* `effective_technique` rule).
*/
const AUTHOR_TECHNIQUE_TYPES = new Set(["shell"]);
/** The literal command a gate runs, or '' when its type builds one at deploy. */
function gateLiteralCommand(gate) {
	const command = gate.params.command;
	return typeof command === "string" ? command.trim() : "";
}
function matchQuote(s, start) {
	const q = s[start];
	let i = start + 1;
	while (i < s.length) {
		if (s[i] === "\\" && q === "\"" && i + 1 < s.length) {
			i += 2;
			continue;
		}
		if (s[i] === q) return i;
		i += 1;
	}
	return -1;
}
/**
* `matchQuote` for every position of `s` at once, precomputed in two linear
* passes: the next `'` after a position, and the next `"` after it that no
* odd run of backslashes escapes (`matchQuote` consumes `\\x` in pairs from
* the run's start, so a `"` is escaped exactly when an odd run precedes it).
*/
function quoteClosers(s) {
	const n = s.length;
	const escaped = new Uint8Array(n);
	let run = 0;
	for (let i = 0; i < n; i++) {
		escaped[i] = run % 2;
		run = s[i] === "\\" ? run + 1 : 0;
	}
	const nextSingle = new Int32Array(n);
	const nextDouble = new Int32Array(n);
	let single = -1;
	let double = -1;
	for (let i = n - 1; i >= 0; i--) {
		nextSingle[i] = single;
		nextDouble[i] = double;
		if (s[i] === "'") single = i;
		else if (s[i] === "\"" && !escaped[i]) double = i;
	}
	return (at) => s[at] === "'" ? nextSingle[at] : nextDouble[at];
}
/**
* `matchParen(s, open)` for any `(` of `s`: the `)` that closes it, skipping
* quoted spans (an unclosed quote is an ordinary character), or -1. Every
* position's answer is memoised: a walk standing at position p (outside any
* nested parenthesis it has skipped) ends where any other such walk standing
* there ends, so each position is walked once across ALL calls and an
* unmatched `$(` repeated through the command costs linear time, not a rescan
* per occurrence. Iterative, so nesting cannot overflow the stack.
*/
function parenMatcher(s) {
	const n = s.length;
	const closeQuote = quoteClosers(s);
	const memo = new Int32Array(n + 1).fill(-2);
	memo[n] = -1;
	return (open) => {
		const stack = [{
			p: open + 1,
			seen: []
		}];
		let delivered;
		for (;;) {
			const frame = stack[stack.length - 1];
			let result;
			if (delivered !== void 0) {
				if (delivered === -1) result = -1;
				else frame.p = delivered + 1;
				delivered = void 0;
			}
			if (result === void 0) {
				const p = frame.p;
				const known = p >= n ? -1 : memo[p];
				if (known !== -2) result = known;
				else {
					const c = s[p];
					frame.seen.push(p);
					if (c === "'" || c === "\"") {
						const j = closeQuote(p);
						frame.p = j !== -1 ? j + 1 : p + 1;
					} else if (c === "(") stack.push({
						p: p + 1,
						seen: []
					});
					else if (c === ")") result = p;
					else frame.p = p + 1;
				}
			}
			if (result === void 0) continue;
			for (const at of frame.seen) memo[at] = result;
			stack.pop();
			if (stack.length === 0) return result;
			delivered = result;
		}
	};
}
const SHELL_C = /(?:^|\s)(?:\S*\/)?(?:bash|sh|zsh|dash)\s+(?:-[A-Za-z]+\s+)*-c\s+/g;
function extractShellC(seg) {
	const bodies = [];
	const out = [];
	let i = 0;
	for (;;) {
		SHELL_C.lastIndex = i;
		const m = SHELL_C.exec(seg);
		if (!m) {
			out.push(seg.slice(i));
			break;
		}
		const q = m.index + m[0].length;
		if (q < seg.length && (seg[q] === "'" || seg[q] === "\"")) {
			const close = matchQuote(seg, q);
			if (close !== -1) {
				bodies.push(seg.slice(q + 1, close));
				out.push(seg.slice(i, q));
				out.push(seg[q] + seg[q]);
				i = close + 1;
				continue;
			}
		}
		out.push(seg.slice(i, q));
		i = q;
	}
	return [out.join(""), bodies];
}
/**
* Split a command into pipelines of segments; quote- and substitution-aware.
* Linear in the command; bodies nested deeper than `MAX_SHELL_SCAN_DEPTH`
* are left unsplit.
*/
function splitPipelines(cmd) {
	const pipelines = [];
	scanInto(cmd, pipelines, 0);
	return pipelines;
}
function scanInto(cmd, out, depth) {
	const current = [];
	const buf = [];
	let quote = null;
	let i = 0;
	const n = cmd.length;
	let matchParen;
	const scanBody = (body) => {
		if (depth < MAX_SHELL_SCAN_DEPTH) scanInto(body, out, depth + 1);
	};
	const endSegment = () => {
		const [seg, bodies] = extractShellC(buf.join(""));
		buf.length = 0;
		for (const body of bodies) scanBody(body);
		current.push(seg);
	};
	const endPipeline = () => {
		endSegment();
		out.push([...current]);
		current.length = 0;
	};
	while (i < n) {
		const ch = cmd[i];
		if (quote !== "'" && ch === "$" && cmd[i + 1] === "(") {
			matchParen ??= parenMatcher(cmd);
			const j = matchParen(i + 1);
			if (j !== -1) {
				scanBody(cmd.slice(i + 2, j));
				buf.push("$()");
				i = j + 1;
				continue;
			}
		}
		if (quote !== "'" && ch === "`") {
			const j = cmd.indexOf("`", i + 1);
			if (j !== -1) {
				scanBody(cmd.slice(i + 1, j));
				buf.push("``");
				i = j + 1;
				continue;
			}
		}
		if (quote) {
			buf.push(ch);
			if (ch === "\\" && quote === "\"" && i + 1 < n) {
				buf.push(cmd[i + 1]);
				i += 2;
				continue;
			}
			if (ch === quote) quote = null;
			i += 1;
			continue;
		}
		if (ch === "'" || ch === "\"") {
			quote = ch;
			buf.push(ch);
			i += 1;
			continue;
		}
		if (ch === "\\" && i + 1 < n) {
			buf.push(ch, cmd[i + 1]);
			i += 2;
			continue;
		}
		const two = cmd.slice(i, i + 2);
		if (two === "&&" || two === "||") {
			endPipeline();
			i += 2;
			continue;
		}
		if (ch === ";" || ch === "\n") {
			endPipeline();
			i += 1;
			continue;
		}
		if (ch === "|") {
			endSegment();
			i += 1;
			continue;
		}
		buf.push(ch);
		i += 1;
	}
	endPipeline();
}
/**
* grep's short options that take an argument: the rest of their cluster, or
* the next word, is that argument (`-eo` is the pattern `o`, not `-e -o`).
*/
const GREP_SHORT_WITH_ARG = new Set([
	"e",
	"f",
	"m",
	"A",
	"B",
	"C",
	"d",
	"D"
]);
/** grep's long options that take an argument as the next word without `=`. */
const GREP_LONG_WITH_ARG = new Set([
	"--regexp",
	"--file",
	"--max-count",
	"--after-context",
	"--before-context",
	"--context",
	"--devices",
	"--directories",
	"--binary-files",
	"--include",
	"--exclude",
	"--exclude-from",
	"--exclude-dir",
	"--label",
	"--group-separator"
]);
/**
* Is this segment a real `grep` invocation carrying -o / --only-matching?
* Only an option counts: an argument of an option (`-e o`, `-eo`, `-e -o`)
* or an operand after `--` does not. Anything unrecognised ends the scan, so
* an unusual spelling is never exempt (fail closed).
*/
function isOnlyMatchingGrep(segment) {
	const words = segment.trim().split(/\s+/).filter(Boolean);
	let i = 0;
	while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=.*$/.test(words[i])) i += 1;
	if (i >= words.length) return false;
	if (words[i].split("/").pop() !== "grep") return false;
	for (i += 1; i < words.length; i++) {
		const w = words[i];
		if (w === "--") return false;
		if (w === "--only-matching") return true;
		if (w.startsWith("--")) {
			if (!w.includes("=") && GREP_LONG_WITH_ARG.has(w)) i += 1;
			continue;
		}
		if (!/^-[A-Za-z]+$/.test(w)) return false;
		for (let c = 1; c < w.length; c++) {
			if (w[c] === "o") return true;
			if (GREP_SHORT_WITH_ARG.has(w[c])) {
				if (c === w.length - 1) i += 1;
				break;
			}
		}
	}
	return false;
}
const WC_L = /\bwc\s+-l\b/g;
function countWcL(s) {
	return (s.match(WC_L) ?? []).length;
}
/** Every `wc -l` in `cmd` NOT fed directly by an only-matching grep. */
function nonExemptWcL(cmd) {
	const offending = [];
	let seen = 0;
	for (const pipeline of splitPipelines(cmd)) pipeline.forEach((seg, idx) => {
		const here = countWcL(seg);
		if (!here) return;
		seen += here;
		const producer = idx > 0 ? pipeline[idx - 1] : void 0;
		if (producer !== void 0 && isOnlyMatchingGrep(producer)) return;
		offending.push(seg.trim());
	});
	const raw = countWcL(cmd);
	if (seen < raw && offending.length === 0) offending.push(`<${raw - seen} occurrence(s) of \`wc -l\` not accounted for by the pipeline scan>`);
	return offending;
}
/** At most this many characters of a command are quoted in a diagnostic. */
const MAX_COMMAND_EXCERPT_CHARS = 200;
/** `cmd`, or its first MAX_COMMAND_EXCERPT_CHARS characters and its length. */
function commandExcerpt(cmd) {
	if (cmd.length <= MAX_COMMAND_EXCERPT_CHARS) return cmd;
	return `${cmd.slice(0, MAX_COMMAND_EXCERPT_CHARS)}\u2026 (${cmd.length} characters)`;
}
/** At most this many non-exempt `wc -l` segments are named in a diagnostic. */
const MAX_LISTED_OFFENDERS = 3;
/** The forbidden-command name `cmd` uses, with detail, or null. */
function forbiddenCommandIn(cmd) {
	for (const [pattern, name] of FORBIDDEN_COMMANDS) {
		if (name === "wc -l") {
			const offending = nonExemptWcL(cmd);
			if (offending.length === 0) continue;
			return {
				name,
				detail: ` The exempt idiom is \`grep -o … | wc -l\`; not exempt here: ${offending.slice(0, MAX_LISTED_OFFENDERS).map((s) => JSON.stringify(commandExcerpt(s))).join("; ")}${offending.length > MAX_LISTED_OFFENDERS ? ` and ${offending.length - MAX_LISTED_OFFENDERS} more` : ""}.`
			};
		}
		if (pattern.test(cmd)) return {
			name,
			detail: ""
		};
	}
	return null;
}
const GREP_INVOCATION = /grep\s+((?:-[a-zA-Z]+\s+)*)(?:["'])(.*?)(?:["'])/g;
const WHITESPACE = /\s/;
const isWhitespace = (c) => c !== void 0 && WHITESPACE.test(c);
const isAsciiLetter = (c) => c !== void 0 && (c >= "a" && c <= "z" || c >= "A" && c <= "Z");
/** The characters regex `.` does not match. */
const isLineTerminator = (c) => c === "\n" || c === "\r" || c === "\u2028" || c === "\u2029";
/**
* GQ-9: does `cmd` match the Python's
* `grep\s+-[a-zA-Z]*c[a-zA-Z]*\s+.*\|\s*grep\s+-[a-zA-Z]*c`? Decided in
* linear time instead of by that backtracking regex: a COUNTING grep (`grep`,
* whitespace, `-` and a letter run holding `c`) followed by whitespace, then
* on the same line (`.*` crosses no line terminator) a `|`, optional
* whitespace and another counting grep.
*/
function hasCountGrepPipedToCountGrep(cmd) {
	const n = cmd.length;
	const countingGreps = [];
	for (let g = cmd.indexOf("grep"); g !== -1; g = cmd.indexOf("grep", g + 4)) {
		let i = g + 4;
		while (isWhitespace(cmd[i])) i += 1;
		if (i === g + 4 || cmd[i] !== "-") continue;
		i += 1;
		let hasC = false;
		while (isAsciiLetter(cmd[i])) {
			if (cmd[i] === "c") hasC = true;
			i += 1;
		}
		if (hasC) countingGreps.push([g, i]);
	}
	const leftEnds = new Uint8Array(n + 1);
	const pipes = new Uint8Array(n + 1);
	for (const [g, flagsEnd] of countingGreps) {
		let end = flagsEnd;
		while (isWhitespace(cmd[end])) end += 1;
		if (end > flagsEnd) leftEnds[end] = 1;
		let b = g - 1;
		while (b >= 0 && isWhitespace(cmd[b])) b -= 1;
		if (b >= 0 && cmd[b] === "|") pipes[b] = 1;
	}
	let open = false;
	for (let p = 0; p < n; p++) {
		if (leftEnds[p]) open = true;
		if (open && pipes[p]) return true;
		if (isLineTerminator(cmd[p])) open = false;
	}
	return false;
}
/** GQ-8 / GQ-9 violations in `cmd` (port of `validate_grep_commands`). */
function grepQualityViolations(cmd) {
	if (!cmd.includes("grep")) return [];
	const out = [];
	for (const m of cmd.matchAll(GREP_INVOCATION)) {
		const flags = m[1] ?? "";
		if ((m[2] ?? "").includes("|") && !/-[a-zA-Z]*E/.test(flags)) {
			out.push("grep pattern contains '|' but missing -E flag (GQ-8 violation). Use grep -Ec instead of grep -c.");
			break;
		}
	}
	if (hasCountGrepPipedToCountGrep(cmd)) out.push("grep -c piped to grep -c (GQ-9 violation). Use && for independent checks, not shell pipe.");
	return out;
}
function stringLeaves(value, path$1, visitLeaf) {
	if (typeof value === "string") visitLeaf(path$1, value);
	else if (Array.isArray(value)) value.forEach((v, i) => stringLeaves(v, [...path$1, String(i)], visitLeaf));
	else if (value !== null && typeof value === "object") for (const [k, v] of Object.entries(value)) stringLeaves(v, [...path$1, k], visitLeaf);
}
/** Offline rules for a parsed gate file. An empty list means it passes. */
function validateGateFile(file, opts = {}) {
	const locate = opts.locate ?? gateFileLocator(file);
	const errors = [];
	const report = (path$1, message) => {
		const where = locate?.(path$1);
		errors.push(where ? {
			path: path$1,
			...where,
			message
		} : {
			path: path$1,
			message
		});
	};
	const firstIndex = /* @__PURE__ */ new Map();
	const firstNameIndex = /* @__PURE__ */ new Map();
	file.gates.forEach((gate, i) => {
		const label = `gate '${gate.id}'`;
		const nameKey = gateNameKey(gate.name);
		const firstName = firstNameIndex.get(nameKey);
		if (firstName !== void 0) report([
			"gates",
			i,
			"name"
		], `${label}: duplicate gate name '${gate.name}' (first used by gates[${firstName}]; names are compared ignoring case)`);
		else firstNameIndex.set(nameKey, i);
		const first = firstIndex.get(gate.id);
		if (first !== void 0) report([
			"gates",
			i,
			"id"
		], `${label}: duplicate gate id (first used by gates[${first}])`);
		else firstIndex.set(gate.id, i);
		if (gate.advisory_reason !== void 0 && gate.required !== false) report([
			"gates",
			i,
			"advisory_reason"
		], `${label}: advisory_reason is only allowed on an advisory gate (required: false)`);
		const registered = Object.prototype.hasOwnProperty.call(GATE_KEY_TECHNIQUE, gate.type) ? GATE_KEY_TECHNIQUE[gate.type] : void 0;
		if (registered && !AUTHOR_TECHNIQUE_TYPES.has(gate.type) && registered !== gate.technique) report([
			"gates",
			i,
			"technique"
		], `${label}: technique '${gate.technique}' disagrees with gate type '${gate.type}', whose technique is '${registered}'`);
		const cmd = gateLiteralCommand(gate);
		if (cmd && !cmd.startsWith("@api:") && cmd.length > MAX_GATE_COMMAND_CHARS) report([
			"gates",
			i,
			"params",
			"command"
		], `${label}: command is ${cmd.length} characters; the limit is ${MAX_GATE_COMMAND_CHARS} (MAX_GATE_COMMAND_CHARS), so it is refused without being scanned`);
		else if (cmd && !cmd.startsWith("@api:")) {
			const forbidden = forbiddenCommandIn(cmd);
			if (forbidden) report([
				"gates",
				i,
				"params",
				"command"
			], `${label}: forbidden command '${forbidden.name}' (GQ-12 violation; a blocklist, so passing it endorses nothing).${forbidden.detail} Command: ${commandExcerpt(cmd)}`);
			for (const violation of grepQualityViolations(cmd)) report([
				"gates",
				i,
				"params",
				"command"
			], `${label}: ${violation} Command: ${commandExcerpt(cmd)}`);
		}
		stringLeaves(gate.params, [], (paramPath, text) => {
			const m = DELIVERABLE_PLACEHOLDER_RE.exec(text);
			if (m) report([
				"gates",
				i,
				"params",
				...paramPath
			], `${label}: param '${paramPath.join(".")}' uses ${m[0]}; a gate file has no deliverable map, so name the other issue by identifier or UUID`);
		});
	});
	if (opts.minGates !== void 0 && file.gates.length < opts.minGates) report(["gates"], `the file has ${file.gates.length} gate(s); at least ${opts.minGates} are required`);
	for (const technique of opts.requireTechniques ?? []) if (!file.gates.some((g) => g.technique === technique)) report(["gates"], `no gate uses the '${technique}' technique`);
	return errors;
}

//#endregion
//#region ../shared/dist/gate-files/lint.js
/**
* The techniques every deliverable must carry (`REQUIRED_TECHNIQUES` in the
* merged gate-parser.py): since ENG-16624 `semantic` is recommended, not
* required, and `state` is checked by its own gate.
*/
const REQUIRED_TECHNIQUES = [
	"presence",
	"pattern",
	"structure",
	"execution"
];
/** A judge input over this many bytes is a warning (`judge_input_large`). */
const JUDGE_INPUT_WARN_BYTES = 128e3;
/** Inline judges (codex, claude) refuse a file over this many bytes. */
const JUDGE_INPUT_INLINE_LIMIT_BYTES = 4e5;
/** gemini and grok take the prompt as an argument; 115,000 leaves room. */
const JUDGE_INPUT_ARGV_WARN_BYTES = 115e3;
const JUDGE_INPUT_NOT_FOUND = "judge_input_not_found";
const JUDGE_REQUIREMENT_TOO_MANY_CLAUSES = "judge_requirement_too_many_clauses";
const JUDGE_REQUIREMENT_ABSENCE_CHECK = "judge_requirement_absence_check";
const JUDGE_REQUIREMENT_MECHANISM = "judge_requirement_mechanism";
const JUDGE_BINDING_MISSING = "judge_binding_missing";
/** B7: "every / all / any / never" ranging over possible inputs. */
const JUDGE_REQUIREMENT_OPEN_QUANTIFIER = "judge_requirement_open_quantifier";
/** B7: `edge_cases` as one string, not a list. */
const JUDGE_REQUIREMENT_EDGE_CASES_NOT_A_LIST = "judge_requirement_edge_cases_not_a_list";
/** B6: a shell gate running a test runner a bound type covers. */
const SHELL_RUNS_TEST_RUNNER = "shell_runs_test_runner";
/** B5: a reachability gate whose consumer no touch of the deliverable can be. */
const SYMBOL_REFERENCED_NO_CONSUMER = "symbol_referenced_no_consumer";
/**
* B5 could not tell whether a consumer exists (the mention search could not
* answer) where it would otherwise have refused: a warning, never blocking,
* so the rule never turns itself off silently (review round 4 L-7).
*/
const SYMBOL_REFERENCED_NOT_CHECKED = "symbol_referenced_not_checked";
/** Wording rules that are an error on a required gate, a warning otherwise. */
const WORDING_FAIL_RULES = new Set([JUDGE_REQUIREMENT_TOO_MANY_CLAUSES, JUDGE_REQUIREMENT_ABSENCE_CHECK]);
/**
* The Python's soft-fail branch (`SOFT_FAIL_MISSING_JUDGE_INPUT`,
* `SOFT_FAIL_REQUIRED_JUDGE_WORDING`): errors that do not block until
* ENG-18752 ships. Deliberately a constant, never a flag or a setting.
*/
const SOFT_FAIL_RULES = new Set([JUDGE_INPUT_NOT_FOUND, ...WORDING_FAIL_RULES]);
/**
* Amendment B7's rules: reported as errors, but not blocking while the plans
* written before them still state `edge_cases` as one string (review H1 of
* the ENG-20344 PR: 19 of the 32 newest plans with gate tables would be
* refused). Make them block once the Tactician writes lists.
*/
const NOT_YET_BLOCKING_RULES = new Set([JUDGE_REQUIREMENT_OPEN_QUANTIFIER, JUDGE_REQUIREMENT_EDGE_CASES_NOT_A_LIST]);
const JUDGE_TYPES = new Set(JUDGE_GATE_KEYS);
/** True for the three judge gate types. */
function isJudgeGate(gate) {
	return JUDGE_TYPES.has(gate.type);
}
function finding(gate, index, param, rule, severity, message) {
	return {
		gate: gate.id,
		rule,
		severity,
		message,
		blocking: severity === "error" && !SOFT_FAIL_RULES.has(rule) && !NOT_YET_BLOCKING_RULES.has(rule),
		path: [
			"gates",
			index,
			"params",
			param
		]
	};
}
/**
* Clause boundaries: a semicolon, a sentence end, a colon before more text,
* a comma before a coordinating conjunction, and a subordinating conjunction
* that adds a condition. A bare "and" / "or" joins list items, so it does
* not count.
*/
const CLAUSE_BOUNDARY = /;|[.!?]\s+(?=\S)|:\s+(?=\S)|,\s*(?:and|but|then|yet|so)\s+|\s+(?:unless|while|whereas)\s+/gi;
/** Review references and asides in parentheses are not clauses. */
const PARENTHETICAL = /\([^()]*\)/g;
/** Clauses in a requirement: one plus each boundary between two statements. */
function countClauses(text) {
	const stripped = text.replace(PARENTHETICAL, "").trim().replace(/[.!?]+$/, "").trim();
	if (!stripped) return 0;
	return 1 + (stripped.match(CLAUSE_BOUNDARY) ?? []).length;
}
const ASK_PREFIX = /^(?:please\s+)?(?:confirm|verify|ensure|check|assert|make\s+sure)s?\s+(?:that\s+)?/i;
const ABSENCE_CLAUSE_SPLIT = /;|[.!?](?:\s+|$)|:\s+/;
const LEAD_CUT = /,|\s+(?:when|whenever|if|unless|that|which|who|whom|whose|where|while|until|because|since|after|before|once|so\s+that|and|or|but)\b/i;
/** Verbs saying what the judged FILE contains or does. */
const CONTENT_VERB = String.raw`(?:contain|include|reference|call|use|import|export|mention|define|log|expose|leak|hardcode|store|read|write|print|emit|depend|rely|require|invoke|access|touch|have|appear|exist)s?`;
const REMOVED = String.raw`(?:removed|deleted|dropped|gone|stripped|eliminated)`;
/** After a passive removal, one of these makes it the code's behaviour. */
const TRIGGER = String.raw`(?:on|upon|at|by|during|every|within|in\s+\d|per|for\s+\d|after|before|when|whenever|once|if|until|while)\b`;
const REMOVAL = new RegExp(String.raw`\b(?:is|are|was|were|has\s+been|have\s+been)\s+` + REMOVED + String.raw`\b`, "i");
const TRIGGER_AFTER = new RegExp(String.raw`^\s+` + TRIGGER, "i");
/** The lead STARTS with one of these: the claim itself is a negative. */
const ABSENCE_AT_START = /^(?:the\s+)?absence\s+of\b|^there\s+(?:is|are|remains?)\s+no\b|^no\s+\w+|^none\s+of\b|^neither\b|^not\s+a\s+single\b|^nothing\b|^zero\s+\w+/i;
/** Anywhere in the lead. */
const ABSENCE_IN_LEAD = new RegExp([
	String.raw`\bfree\s+of\b`,
	String.raw`\b(?:has|have|contains?|includes?)\s+(?:no|zero)\b`,
	String.raw`\blacks?\b`,
	String.raw`\bexcludes?\b`,
	String.raw`\b(?:is|are|remains?)\s+absent\b`,
	String.raw`\b(?:is|are)\s+not\s+(?:present|used|called|referenced|imported|exported|included|defined|invoked|mentioned|reachable)\b`,
	String.raw`\b(?:does|do)\s+not\s+` + CONTENT_VERB + String.raw`\b`,
	String.raw`\b(?:must|should|shall|may|will|can)\s+(?:not|never)\s+` + CONTENT_VERB + String.raw`\b`,
	String.raw`\b(?:cannot|can't|mustn't|shouldn't|won't)\s+` + CONTENT_VERB + String.raw`\b`,
	String.raw`\bno\s+longer\b`,
	String.raw`\bnever\s+\w+s\b`,
	String.raw`\bno\s+(?:instances|occurrences|uses|usages|references|calls|mentions|imports|traces|copies)\s+of\b`,
	String.raw`\bzero\s+(?:instances|occurrences|uses|usages|references|calls|mentions|imports|matches|traces|copies)\b`,
	String.raw`\bno\b(?:\s+\S+){1,6}?\s+(?:remains?|is\s+left|are\s+left)\b`,
	String.raw`\bnothing\b.*\b(?:remains?|is\s+left|is\s+present)\b`,
	String.raw`\bwithout\s+any\b`,
	String.raw`\bnowhere\b`
].join("|"), "i");
/** Only when the judge is explicitly ASKED: "Confirm that X is not exported". */
const ABSENCE_WHEN_ASKED = /\b(?:is|are|was|were)\s+not\b|\b(?:does|do)\s+not\b|\bnever\b/i;
/**
* True when the main claim of any clause asks the judge to confirm that
* something is absent, missing, removed or not done in the judged file.
* Only the lead of a clause counts: the ask prefix is dropped, then it is cut
* at the first comma, subordinating or relative word and "and/or/but".
*/
function isAbsenceCheck(text) {
	for (const clause of text.split(ABSENCE_CLAUSE_SPLIT)) {
		let lead = clause.trim();
		const ask = ASK_PREFIX.exec(lead);
		if (ask) lead = lead.slice(ask[0].length);
		const body = lead;
		lead = (lead.split(LEAD_CUT)[0] ?? "").trim();
		if (!lead) continue;
		const removal = REMOVAL.exec(lead);
		if (removal && !TRIGGER_AFTER.test(body.slice(removal.index + removal[0].length))) return true;
		if (ABSENCE_AT_START.test(lead) || ABSENCE_IN_LEAD.test(lead)) return true;
		if (ask && ABSENCE_WHEN_ASKED.test(lead)) return true;
	}
	return false;
}
/** Wording that names HOW the code works instead of what it does. */
const MECHANISM_PATTERNS = [
	/(?<![\w.])[A-Za-z_][\w.]*\(\)/,
	/\b(?:regex|regexp|regular\s+expression)\b/i,
	/\b(?:uses?|using|via|calls?|invokes?)\s+(?:a|an|the)?\s*(?:loop|map|dict|dictionary|set|class|helper|decorator|subprocess|try\/except|switch)\b/i,
	/\bis\s+implemented\s+(?:with|using|by|as)\b/i
];
/**
* A judge's question: `requirement` (spec_conformance), else `edge_cases`
* (edge_case_coverage, a string or a list joined with ", "), as the Python's
* `requirement_text` reads it. `behavioral_intent` has neither: no lint.
*/
function judgeRequirementText(params) {
	const param = params.requirement !== void 0 && params.requirement !== null ? "requirement" : "edge_cases";
	const value = params[param];
	if (Array.isArray(value)) return {
		param,
		text: value.map(String).join(", ")
	};
	if (value === void 0 || value === null) return {
		param,
		text: ""
	};
	return {
		param,
		text: typeof value === "string" ? value : JSON.stringify(value)
	};
}
function wordingSeverity(rule, required) {
	return WORDING_FAIL_RULES.has(rule) && required ? "error" : "warning";
}
/** Wording findings for one judge question (the Python's `lint_judge_requirement`). */
function lintRequirement(gate, index, param, text) {
	const out = [];
	if (!text.trim()) return out;
	const add = (rule, message) => {
		out.push(finding(gate, index, param, rule, wordingSeverity(rule, gate.required), message));
	};
	const clauses = countClauses(text);
	if (clauses >= 4) add(JUDGE_REQUIREMENT_TOO_MANY_CLAUSES, `the requirement has ${clauses} clauses (four or more): a judge answers one question well; split it into several gates or use an execution gate`);
	if (isAbsenceCheck(text)) add(JUDGE_REQUIREMENT_ABSENCE_CHECK, "the requirement asks the judge to confirm that something is absent: use a file_not_contains gate for an absence, never a semantic code check");
	const context = lintJudgeRequirementContext(text);
	if (context) add(JUDGE_REQUIREMENT_IMPLICIT_CONTEXT, context.message);
	const negated = lintJudgeRequirementNegatedFilter(text);
	if (negated) add(JUDGE_REQUIREMENT_NEGATED_FILTER, negated.message);
	if (MECHANISM_PATTERNS.some((p) => p.test(text))) add(JUDGE_REQUIREMENT_MECHANISM, "the requirement names a mechanism rather than a behaviour: say what the code must do, not how");
	return out;
}
/** The two judge types whose question is a claim over inputs. */
const QUANTIFIED_JUDGE_TYPES = new Set(["edge_case_coverage", "spec_conformance"]);
/** Words that make the quantified set open: "every possible", "any malformed". */
const OPEN_MODIFIER = String.raw`(?:possible|conceivable|arbitrary|malformed|invalid|unexpected|untrusted|unknown|exotic|unusual|random)`;
/** Nouns for the input space itself. Deliberately short: "all values", "every row" are left alone. */
const OPEN_NOUN = String.raw`(?:inputs?|yaml|json|payloads?|documents?|strings?|(?:edge\s+)?cases|combinations|variations|permutations)`;
/** A count or a demonstrative closes the set: "all three presets", "these inputs". */
const CLOSED_WORD = /^(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|these|those|the|listed|named|following)$/i;
/** After the noun, a pointer to an enumerated set closes it. */
const CLOSED_AFTER = /^\s*(?:(?:that\s+are\s+|which\s+are\s+)?(?:listed|named|enumerated|shown)\b|(?:above|below)\b|in\s+(?:this|the)\s+(?:file|list|table|fixture)\b|from\s+the\s+list\b)/i;
const QUANTIFIED = new RegExp(String.raw`\b(every|all|any)\s+((?:[\w-]+\s+){0,2}?)(` + OPEN_MODIFIER + "|" + OPEN_NOUN + String.raw`)\b`, "gi");
const NEVER_ON_OPEN = new RegExp(String.raw`\bnever\s+(?:crash|crashes|throws?|fails?|panics?|hangs?|errors?|breaks?)\b(?:\s+[\w-]+){0,3}?\s+(?:on|for|with|given)\s+(?:any|` + OPEN_MODIFIER + String.raw`)\b`, "i");
/**
* The phrase in `text` that quantifies over an open input space, or null.
*
* Narrow by design; when in doubt it does not flag. It catches:
* - "every / all / any" followed, within two words, by an open modifier
*   ("any malformed …", "all possible …") or an input noun ("any input",
*   "all edge cases", "every YAML"), unless a count or a demonstrative
*   stands between them ("all three inputs", "these inputs") or the noun is
*   followed by a pointer to a list ("inputs listed below", "in this file");
* - "never crashes / throws / fails …" on "any / malformed / invalid …".
*
* "every gate in this file", "all three presets", "each of these six inputs",
* "any of the inputs" and "returns all values" do not match.
*/
function findOpenQuantifier(text) {
	for (const m of text.matchAll(QUANTIFIED)) {
		if ((m[2] ?? "").trim().split(/\s+/).filter(Boolean).some((w) => CLOSED_WORD.test(w))) continue;
		const after = text.slice((m.index ?? 0) + m[0].length);
		const pastNoun = after.replace(/^(?:\s+(?!(?:not|never|except|excluding|other|than|without|beyond|unlike|outside)\b)[\w-]+){0,3}?(?=\s+(?:that\s+are\s+|which\s+are\s+)?(?:listed|named|enumerated|shown|above|below|in\s+(?:this|the)\s+(?:file|list|table|fixture)|from\s+the\s+list)\b)/i, "");
		if (CLOSED_AFTER.test(after) || CLOSED_AFTER.test(pastNoun)) continue;
		return m[0];
	}
	const never = NEVER_ON_OPEN.exec(text);
	if (!never) return null;
	const afterNever = text.slice(never.index + never[0].length);
	const neverPastNoun = afterNever.replace(/^(?:\s+(?!(?:not|never|except|excluding|other|than|without|beyond|unlike|outside)\b)[\w-]+){0,3}?(?=\s+(?:that\s+are\s+|which\s+are\s+)?(?:listed|named|enumerated|shown|above|below|in\s+(?:this|the)\s+(?:file|list|table|fixture)|from\s+the\s+list)\b)/i, "");
	if (CLOSED_AFTER.test(afterNever) || CLOSED_AFTER.test(neverPastNoun)) return null;
	return never[0];
}
/** B7 findings for one edge_case_coverage or spec_conformance gate. */
function lintOpenEnded(gate, index) {
	if (!QUANTIFIED_JUDGE_TYPES.has(gate.type)) return [];
	const out = [];
	const quantifier = (text, param, path$1) => {
		const phrase = findOpenQuantifier(text);
		if (phrase) out.push({
			...finding(gate, index, param, JUDGE_REQUIREMENT_OPEN_QUANTIFIER, gate.required ? "error" : "warning", `"${phrase}" ranges over an open input space: a judge finds a new input each run, so the gate never settles. Name the inputs it must handle as a closed list`),
			path: path$1
		});
	};
	const { requirement, edge_cases: edgeCases } = gate.params;
	if (typeof requirement === "string") quantifier(requirement, "requirement", [
		"gates",
		index,
		"params",
		"requirement"
	]);
	if (Array.isArray(edgeCases)) edgeCases.forEach((item, k) => {
		if (typeof item === "string") quantifier(item, "edge_cases", [
			"gates",
			index,
			"params",
			"edge_cases",
			k
		]);
	});
	else if (edgeCases !== void 0 && edgeCases !== null) {
		const text = typeof edgeCases === "string" ? edgeCases : JSON.stringify(edgeCases);
		if (gate.type === "edge_case_coverage") out.push(finding(gate, index, "edge_cases", JUDGE_REQUIREMENT_EDGE_CASES_NOT_A_LIST, gate.required ? "error" : "warning", "edge_cases is one string: write it as a list with one case per item, so the judge checks a closed set instead of inventing inputs"));
		quantifier(text, "edge_cases", [
			"gates",
			index,
			"params",
			"edge_cases"
		]);
	}
	return out;
}
/** A spec file argument (`a.test.ts`, `b.spec.tsx`, `login.e2e.ts`). */
const SPEC_FILE = /\.(?:test|spec|e2e-spec|e2e)\.[cm]?[jt]sx?$/;
const YARN_TEST_SCRIPTS = new Set([
	"test",
	"test:unit",
	"test:e2e"
]);
const RUNNERS = new Set(["vitest", "jest"]);
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const unquote = (t) => t.replace(/^(['"])(.*)\1$/, "$2");
/** The runner a segment's words invoke, and the words after it; else null. */
function runnerOf(words) {
	let i = 0;
	while (i < words.length && ENV_ASSIGNMENT.test(words[i] ?? "")) i++;
	const head = words[i];
	if (head === void 0) return null;
	if (RUNNERS.has(head) || head.endsWith("/.bin/vitest")) return {
		script: "vitest",
		rest: words.slice(i + 1)
	};
	if (head === "npx") {
		i++;
		while ((words[i] ?? "").startsWith("-")) i++;
		const tool = words[i];
		return tool && RUNNERS.has(tool) ? {
			script: tool,
			rest: words.slice(i + 1)
		} : null;
	}
	if (head !== "yarn") return null;
	i++;
	for (;;) {
		const w = words[i];
		if (w === "workspace") i += 2;
		else if (w === "--cwd") i += 2;
		else if (w === "run") i += 1;
		else break;
	}
	const script = words[i];
	if (!script) return null;
	if (YARN_TEST_SCRIPTS.has(script) || RUNNERS.has(script)) return {
		script,
		rest: words.slice(i + 1)
	};
	return null;
}
/**
* The bound gate type that covers a shell command, when the command runs a
* test runner by hand on a spec file: `yarn [workspace <w>] test`,
* `test:unit` or `test:e2e`, or `vitest` / `jest` (bare, `npx` or `yarn`),
* with an argument that names a `.test` / `.spec` / `.e2e` file. A whole
* suite (no spec argument) and any other script (`test:gates`,
* `test:scripts`) are not matched.
*/
function testRunnerInvocation(command) {
	for (const pipeline of splitPipelines(command)) for (const segment of pipeline) {
		const runner = runnerOf(segment.trim().split(/\s+/).filter(Boolean).map(unquote));
		if (!runner) continue;
		const spec = runner.rest.find((w) => SPEC_FILE.test(w));
		if (!spec) continue;
		return {
			type: runner.script === "test:e2e" || /\be2e\b/.test(spec) ? "e2e_test_pass" : "unit_test_pass",
			spec,
			segment: segment.trim()
		};
	}
	return null;
}
function lintShellRunner(gate, index) {
	if (gate.type !== "shell" || typeof gate.params.command !== "string") return [];
	const hit = testRunnerInvocation(gate.params.command);
	if (!hit) return [];
	const how = hit.type === "unit_test_pass" ? `a unit_test_pass gate with test_file "${hit.spec}" (and workspace), and test_name for a single test where the server offers it` : `an e2e_test_pass gate for "${hit.spec}"`;
	return [finding(gate, index, "command", SHELL_RUNS_TEST_RUNNER, "warning", `this shell gate runs a test runner by hand (\`${hit.segment}\`): use ${how}, so the workspace's bound runner runs it`)];
}
/**
* Wording findings for every judge gate in the file, in gate order, and the
* amendment's B6 and B7 findings with them.
*/
function lintGateWording(file) {
	const out = [];
	file.gates.forEach((gate, index) => {
		out.push(...lintShellRunner(gate, index));
		if (!isJudgeGate(gate)) return;
		const { param, text } = judgeRequirementText(gate.params);
		out.push(...lintRequirement(gate, index, param, text));
		out.push(...lintOpenEnded(gate, index));
	});
	return out;
}
const GLOB_CHAR = /[*?[{]/;
const CODE_FILE = /\.(?:[cm]?[jt]sx?|rs)$/;
const TEST_PATH = /\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)tests\//;
const NON_CODE_DIR = /(?:^|\/)(?:__fixtures__|fixtures|__snapshots__)(?:\/|$)/;
/** The `symbolMentions` scope that is the whole checkout. */
const WHOLE_CHECKOUT = ".";
/** A directory of git hooks: what it holds is shell, never a consumer. */
const HOOK_DIR = /(?:^|\/)(?:\.husky|\.githooks|\.git)(?:\/|$)/;
/**
* Extensionless file names that are never code (review round 4 L-7). A list,
* not "no extension is not code": plans name directories without a trailing
* `/` (`packages/sdk`), and taking one of those for a file would refuse a
* deliverable whose consumer it holds.
*/
const NON_CODE_NAME = /(?:^|\/)(?:Dockerfile|Containerfile|Makefile|GNUmakefile|makefile|Jenkinsfile|Procfile|Gemfile|Rakefile|Brewfile|Vagrantfile|Justfile|justfile|Tiltfile|Earthfile|Caddyfile|LICENSE|LICENCE|COPYING|NOTICE|AUTHORS|CONTRIBUTORS|CODEOWNERS|OWNERS|README|CHANGELOG|VERSION)$/;
const normalizePath = (p) => p.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
/**
* A code file, a glob or a directory: something that might hold a consumer.
* An extensionless touch is a directory (it may hold anything) when it is
* written as one (`src/ui/`) or is not a known non-code file name or a git
* hook (review round 4 L-7: a touched `Dockerfile` or `.husky/pre-push` no
* longer turns the rule off).
*/
function mayHoldCode(raw) {
	const touch = normalizePath(raw);
	if (touch === "" || NON_CODE_DIR.test(touch) || HOOK_DIR.test(touch)) return false;
	if (CODE_FILE.test(touch) || GLOB_CHAR.test(touch)) return true;
	if (/\/\s*$/.test(raw)) return true;
	if (/\.[^/]+$/.test(touch)) return false;
	return !NON_CODE_NAME.test(touch);
}
/** `a/x.test.ts` is a test of `a/x.ts`. */
function isTestOf(test, source) {
	return TEST_PATH.test(test) && test.replace(/\.(?:test|spec)(\.[cm]?[jt]sx?)$/, "$1").replace(/\.[^./]+$/, "") === source.replace(/\.[^./]+$/, "");
}
function reachabilityGate(gate, index, options) {
	const { symbol, scope: rawScope, include_tests: includeTests } = gate.params;
	if (typeof symbol !== "string" || typeof rawScope !== "string") return null;
	const scope = normalizePath(rawScope);
	if (!scope) return null;
	const touches = options.touches.filter(mayHoldCode).map(normalizePath);
	const inScope = (t) => t === scope || t.startsWith(`${scope}/`);
	const sources = touches.filter((t) => inScope(t) && !TEST_PATH.test(t));
	if (sources.length > 1) return null;
	if (sources.some((t) => GLOB_CHAR.test(t) || !CODE_FILE.test(t))) return null;
	const declaring = sources;
	const couldConsume = (t) => !declaring.includes(t) && !declaring.some((d) => isTestOf(t, d)) && (includeTests === true || !TEST_PATH.test(t));
	if (touches.some(couldConsume)) return null;
	if (options.symbolMentions) {
		const found = options.symbolMentions(symbol, WHOLE_CHECKOUT);
		if (found === void 0) return finding(gate, index, "scope", SYMBOL_REFERENCED_NOT_CHECKED, "warning", `reachability not checked: this deliverable touches no code but the file that declares ${symbol} and its tests, and whether other code in the checkout already mentions it could not be told (${options.symbolMentions.unknownReason?.(symbol, WHOLE_CHECKOUT) ?? "the search could not answer"}), so the gate was not refused; if nothing does, it cannot pass here: move it to the deliverable that adds the consumer`);
		if (found.map(normalizePath).some((t) => !NON_CODE_DIR.test(t) && couldConsume(t))) return null;
	}
	return finding(gate, index, "scope", SYMBOL_REFERENCED_NO_CONSUMER, "error", `no reachable consumer: this deliverable touches no code but the file that declares ${symbol}${declaring.length > 0 ? ` (${declaring.join(", ")})` : ""} and its tests, and no other code in the checkout mentions it today, so the gate cannot pass here: ${includeTests === true ? "move the reachability gate to the deliverable that adds the consumer" : "move the reachability gate to the deliverable that adds the consumer, or set include_tests explicitly"}`);
}
/**
* B5: refuse a `symbol_referenced` gate when the deliverable's touches, minus
* the declaring file (its one touched source inside the gate's `scope`) and
* its tests (and minus every other test file unless `include_tests: true`),
* leave nothing that could reference the symbol, and no code in the checkout
* mentions it today. Touches outside `scope` count, because the refs engine
* takes a reference from anywhere (review round 3 F-012). Fixture
* directories are not code. Whenever the rule cannot be sure there is no
* consumer it reports nothing. Runs only when the caller passes the
* deliverable's touches; a gate file alone does not carry them.
*/
function lintReachability(file, options) {
	if (options.touches.length === 0) return [];
	const out = [];
	file.gates.forEach((gate, index) => {
		if (gate.type !== "symbol_referenced") return;
		const f = reachabilityGate(gate, index, options);
		if (f) out.push(f);
	});
	return out;
}
const UNSAFE_ABSOLUTE = /^(?:[/\\]|[A-Za-z]:)/;
function preflightGate(gate, index, options) {
	const out = [];
	const add = (rule, severity, message) => {
		out.push(finding(gate, index, "path", rule, severity, message));
	};
	if (options.judgeBindings && !options.judgeBindings.has(gate.type)) out.push({
		...finding(gate, index, "path", JUDGE_BINDING_MISSING, "warning", `no judge is bound for ${gate.type}, so this gate cannot be judged: bind one with levr gates bindings set ${gate.type}`),
		path: [
			"gates",
			index,
			"type"
		]
	});
	const rawValue = gate.params.path;
	const raw = typeof rawValue === "string" ? rawValue : typeof rawValue === "number" || typeof rawValue === "boolean" ? String(rawValue) : rawValue === void 0 || rawValue === null ? "" : JSON.stringify(rawValue);
	if (!raw) {
		add("judge_input_path_missing", "error", "semantic code check has no `path` param: a judge reads exactly one file");
		return out;
	}
	if (UNSAFE_ABSOLUTE.test(raw) || raw.replace(/\\/g, "/").split("/").includes("..")) {
		add("judge_input_path_unsafe", "error", `\`${raw}\` must be repo-relative and stay inside the checkout`);
		return out;
	}
	if (`/${raw.replace(/\\/g, "/")}`.includes("/gen/")) add("judge_input_generated", "warning", `\`${raw}\` is under /gen/: generated code is overwritten by the generator; judge the hand-written source instead`);
	const matches = options.resolveInput(raw, gate.params.glob);
	if (matches.length === 0) {
		if (options.futureInputs?.has(gate.id)) return out;
		add(JUDGE_INPUT_NOT_FOUND, "error", `judge input not found: \`${raw}\` resolves to no file. If the deliverable creates it, put <!-- verify-post-impl --> after the row's last cell`);
		return out;
	}
	if (matches.length > 1) {
		const shown = matches.slice(0, 5).map((m) => m.path).join(", ");
		add("judge_input_ambiguous", "error", `\`${raw}\` matches ${matches.length} files (${shown}); a judge reads exactly one file`);
		return out;
	}
	const [match] = matches;
	if (!match?.readable) {
		add("judge_input_unreadable", "error", `\`${raw}\` is not a readable file; a judge reads exactly one file`);
		return out;
	}
	const { size } = match;
	if (size > JUDGE_INPUT_INLINE_LIMIT_BYTES) add("judge_input_inline_limit", "warning", `\`${raw}\` is ${size} bytes: inline judges (codex, claude) refuse a file over 400,000 bytes; the agy judge reads it from disk`);
	else if (size > JUDGE_INPUT_WARN_BYTES) add("judge_input_large", "warning", `\`${raw}\` is ${size} bytes, over ${JUDGE_INPUT_WARN_BYTES}: judge a smaller file`);
	if (size > JUDGE_INPUT_ARGV_WARN_BYTES) add("judge_input_argv_limit", "warning", `\`${raw}\` is ${size} bytes: gemini and grok take the prompt as an argument and refuse one over 120,000 bytes`);
	return out;
}
/** Preflight findings for every judge gate in the file, in gate order. */
function judgePreflight(file, options) {
	const out = [];
	file.gates.forEach((gate, index) => {
		if (isJudgeGate(gate)) out.push(...preflightGate(gate, index, options));
	});
	return out;
}

//#endregion
//#region ../shared/dist/gate-files/plan-touches.js
const TOUCHES_HEADING = /^#{2,4}\s+Touches\s*$/i;
const HEADING = /^#{1,6}\s/;
const BACKTICK = /`([^`]+)`/g;
/** Past this many paths from one token, the token is kept as written. */
const MAX_BRACE_EXPANSIONS = 256;
/** Past this many `{` in one token, the token is kept as written. */
const MAX_BRACE_SETS = 16;
/**
* `a/{b,c}.ts` → `a/b.ts`, `a/c.ts` (nested sets too), or `null` past
* MAX_BRACE_EXPANSIONS paths.
*/
function expandBraces(token) {
	if ((token.match(/\{/g) ?? []).length > MAX_BRACE_SETS) return null;
	const out = [];
	const expand = (t) => {
		const open = t.indexOf("{");
		if (open !== -1) {
			let depth = 0;
			for (let i = open; i < t.length; i++) if (t[i] === "{") depth++;
			else if (t[i] === "}" && --depth === 0) {
				const head = t.slice(0, open);
				const tail = t.slice(i + 1);
				let start = open + 1;
				let level = 0;
				for (let j = open + 1; j <= i; j++) if (t[j] === "{") level++;
				else if (t[j] === "}" && j < i) level--;
				else if (j === i || t[j] === "," && level === 0) {
					if (!expand(`${head}${t.slice(start, j)}${tail}`)) return false;
					start = j + 1;
				}
				return true;
			}
		}
		out.push(t);
		return out.length <= MAX_BRACE_EXPANSIONS;
	};
	return expand(token) ? out : null;
}
/** A code file at the checkout's root: `index.ts`, `vite.config.mts`. */
const ROOT_CODE_FILE = /^[\w][\w.-]*\.(?:[cm]?[jt]sx?|rs)$/;
const withoutExtension = (p) => p.replace(/\.[^./]+$/, "");
/** The paths one row's cell names, in order, without duplicates. */
function rowPaths(cell$1) {
	const out = [];
	let group = [];
	for (const m of cell$1.matchAll(BACKTICK)) {
		const token = (m[1] ?? "").trim();
		if (token.includes("/") && !/\s/.test(token) && !/^(?:\.|@|\/)/.test(token)) {
			group = expandBraces(token) ?? [token];
			out.push(...group);
		} else if (ROOT_CODE_FILE.test(token)) {
			group = [...[...new Set(group.map((p) => p.replace(/[^/]*$/, "")))].filter((d) => d !== "").map((d) => `${d}${token}`), token];
			out.push(...group);
		} else if (/^\.[\w.]+$/.test(token) && group.length > 0) out.push(...group.map((p) => `${withoutExtension(p)}${token}`));
		else if (/^\*(\.[\w.]+)$/.test(token) && group.length > 0) {
			const suffix = token.slice(1);
			out.push(...group.map((p) => `${withoutExtension(p)}${suffix}`));
		}
	}
	return [...new Set(out)];
}
/** A cell that marks nothing: empty, or a dash. */
const UNMARKED = /^(?:[-\u2013\u2014\u00b7]|n\/a)?$/i;
/** A table's separator row: `|---|:---:|`. */
const SEPARATOR_CELL = /^:?-{3,}:?$/;
/**
* The `## Touches` table of a plan: deliverable key (`D3`) → the
* repo-relative paths and globs its row names, or (deliverables as columns)
* the paths of every file row that marks its column. Empty when the plan has
* no such table.
*/
function readPlanTouches(markdown) {
	const touches = /* @__PURE__ */ new Map();
	const add = (key, paths) => {
		if (paths.length === 0) return;
		const had = touches.get(key) ?? [];
		touches.set(key, [...new Set([...had, ...paths])]);
	};
	const lines = markdown.split(/\r?\n/);
	const start = lines.findIndex((l) => TOUCHES_HEADING.test(l.trim()));
	if (start === -1) return touches;
	let columns = null;
	for (const line of lines.slice(start + 1)) {
		const text = line.trim();
		if (HEADING.test(text)) break;
		if (!text.startsWith("|")) {
			columns = null;
			continue;
		}
		const cells = text.replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
		if (cells.every((c) => SEPARATOR_CELL.test(c))) continue;
		const key = cells[0] ?? "";
		if (GATE_FILE_DELIVERABLE_RE.test(key)) {
			add(key, rowPaths(cells.slice(1).join("|")));
			continue;
		}
		const header = /* @__PURE__ */ new Map();
		cells.forEach((c, i) => {
			if (i > 0 && GATE_FILE_DELIVERABLE_RE.test(c)) header.set(i, c);
		});
		if (header.size > 0) {
			columns = header;
			continue;
		}
		if (!columns) continue;
		const paths = rowPaths(key);
		for (const [i, deliverable] of columns) if (!UNMARKED.test(cells[i] ?? "")) add(deliverable, paths);
	}
	return touches;
}

//#endregion
//#region ../shared/dist/gate-files/render.js
function cell(text) {
	return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}
/** The gate table: `| # | Gate | Technique | Type | Params | Expected | Required |`. */
function renderGateFileMarkdown(file) {
	const lines = ["| # | Gate | Technique | Type | Params | Expected | Required |", "|---|------|-----------|------|--------|----------|----------|"];
	for (const gate of file.gates) {
		const required = gate.required ? "" : `advisory${gate.advisory_reason ? `: ${gate.advisory_reason}` : ""}`;
		lines.push(`| ${[
			gate.id,
			gate.name,
			gate.technique,
			gate.type,
			JSON.stringify(gate.params),
			gate.expected === void 0 ? "" : String(gate.expected),
			required
		].map(cell).join(" | ")} |`);
	}
	return `${lines.join("\n")}\n`;
}

//#endregion
//#region ../shared/dist/gate-files/serialize.js
/** One gate in schema key order; absent optional keys are left out. */
function orderedEntry(gate) {
	const entry = {
		id: gate.id,
		name: gate.name
	};
	if (gate.description !== void 0) entry["description"] = gate.description;
	entry["technique"] = gate.technique;
	entry["type"] = gate.type;
	entry["params"] = gate.params;
	if (gate.expected !== void 0) entry["expected"] = gate.expected;
	entry["required"] = gate.required;
	if (gate.advisory_reason !== void 0) entry["advisory_reason"] = gate.advisory_reason;
	return entry;
}
/**
* The gate file text: the `# yaml-language-server: $schema=` line, then
* `version`, `issue` and `deliverable` when set, `partial: true` only when
* the file is partial, and the gates in schema key order with `required`
* always explicit. No anchors or aliases. `parseGateFile` reads the result back to an equal file.
*/
function stringifyGateFile(file, options = {}) {
	const body = { version: file.version };
	if (file.issue !== void 0) body["issue"] = file.issue;
	if (file.deliverable !== void 0) body["deliverable"] = file.deliverable;
	if (file.partial) body["partial"] = true;
	body["gates"] = file.gates.map(orderedEntry);
	const yamlOptions = { aliasDuplicateObjects: false };
	if (options.lineWidth !== void 0) yamlOptions.lineWidth = options.lineWidth;
	if (options.singleQuote !== void 0) yamlOptions.singleQuote = options.singleQuote;
	if (options.yaml11Compatible) yamlOptions.compat = "yaml-1.1";
	return `# yaml-language-server: $schema=${GATE_FILE_SCHEMA_ID}\n${stringify(body, yamlOptions)}`;
}

//#endregion
//#region ../shared/dist/gate-files/edit.js
function refuse(message) {
	return {
		ok: false,
		errors: [{
			path: ["gates"],
			message
		}]
	};
}
function finish(doc, opts) {
	const text = doc.toString({ lineWidth: 0 });
	const parsed = parseGateFile(text);
	if (!parsed.ok) return {
		ok: false,
		errors: parsed.errors
	};
	const errors = validateGateFile(parsed.file, opts);
	if (errors.length > 0) return {
		ok: false,
		errors
	};
	return {
		ok: true,
		file: parsed.file,
		doc: parsed.doc,
		text
	};
}
function findGate(doc, id) {
	const gates = doc.get("gates", true);
	if (!isSeq(gates)) return void 0;
	for (let index = 0; index < gates.items.length; index++) {
		const node = gates.items[index];
		if (isMap(node) && node.get("id") === id) return {
			index,
			node
		};
	}
}
/** Every node in `root`'s subtree, `root` included. */
function subtree(root) {
	const nodes = new Set([root]);
	visit(root, (_key, node) => {
		if (isNode(node)) nodes.add(node);
	});
	return nodes;
}
/**
* PR #5036 review: before `touched` is changed or removed, every alias
* OUTSIDE it that points at a node INSIDE it is replaced by a plain copy of
* that node. Then editing a gate's anchored `required: &r true` changes that
* gate only (an alias `*r` on another gate kept the old value), and removing
* a gate whose anchor another gate uses leaves no unresolved alias. The copy
* carries no anchors, so it can never capture a later alias.
*/
function detachAliasesInto(doc, touched) {
	const inside = /* @__PURE__ */ new Set();
	for (const root of touched) for (const n of subtree(root)) inside.add(n);
	const anchored = [...inside].filter((n) => n.anchor);
	if (anchored.length === 0) return;
	const targets = new Set(anchored);
	visit(doc, { Alias(_key, alias) {
		if (inside.has(alias)) return void 0;
		const source = alias.resolve(doc);
		if (!source || !targets.has(source)) return void 0;
		const copy = source.clone();
		copy.anchor = void 0;
		visit(copy, (_k, n) => {
			if (isNode(n)) n.anchor = void 0;
		});
		return copy;
	} });
}
/** Append a gate. A duplicate id or invalid entry is refused. */
function addGate(doc, gate, opts) {
	const next = doc.clone();
	const gates = next.get("gates", true);
	if (!isSeq(gates)) return refuse("the gate file has no gates sequence");
	if (gates.flow) gates.flow = false;
	gates.items.push(next.createNode(gate));
	return finish(next, opts);
}
/** Change fields of the gate with `id`. An unknown id is an error. */
function editGate(doc, id, patch, opts) {
	const next = doc.clone();
	const found = findGate(next, id);
	if (!found) return refuse(`no gate with id '${id}'`);
	detachAliasesInto(next, Object.keys(patch).map((key) => found.node.get(key, true)).filter((n) => isNode(n) && !isAlias(n)));
	for (const [key, value] of Object.entries(patch)) {
		if (value === void 0) {
			found.node.delete(key);
			continue;
		}
		const current = found.node.get(key, true);
		const primitive = typeof value === "string" || typeof value === "number" || typeof value === "boolean";
		if (isScalar(current) && primitive) current.value = value;
		else found.node.set(key, next.createNode(value));
	}
	return finish(next, opts);
}
/** Remove the gate with `id`. An unknown id is an error. */
function removeGate(doc, id, opts) {
	const next = doc.clone();
	const found = findGate(next, id);
	if (!found) return refuse(`no gate with id '${id}'`);
	detachAliasesInto(next, [found.node]);
	next.deleteIn(["gates", found.index]);
	return finish(next, opts);
}

//#endregion
//#region ../shared/dist/gate-files/legacy-tables.js
/**
* A deliverable heading: gate-parser.py splits sections at exactly this
* prefix (its title match may borrow the next line, so the prefix decides).
*/
const DELIVERABLE_HEADING_RE = /^#{2,3} D(\d+[a-z]?):/;
/**
* The gate-table header, matched whole (DEC-7865). Group 1 is the Expected
* column under exactly one of its listed spellings, `Expected`,
* `Expected Result`, `Threshold`, `Pass condition` or `pass_condition`
* (any case, one space or one underscore, never another separator); group 2
* is the optional `Required` column and group 3 the optional `Criterion`
* column after it (ENG-16625). A `Layer` column is the legacy name of
* `Technique`. Cell padding is trimmed; nothing else varies.
*/
const GATE_HEADER_RE = /^\|\s*#\s*\|\s*Gate\s*\|\s*(?:Technique|Layer)\s*\|\s*Type\s*\|\s*Params\s*\|\s*(Expected|Expected Result|Threshold|Pass condition|pass_condition)\s*\|(\s*Required\s*\|)?(\s*Criterion\s*\|)?$/i;
/** The header prefix: a table that has it but no known next column is refused. */
const GATE_HEADER_PREFIX_RE = /^\|\s*#\s*\|\s*Gate\s*\|\s*(?:Technique|Layer)\s*\|\s*Type\s*\|\s*Params\s*\|/i;
/** The pre-ENG-282 raw command table. */
const OLD_FORMAT_HEADER_RE = /^\|\s*#\s*\|\s*Gate\s*\|\s*(?:Technique|Layer)\s*\|\s*(Command|Method)\s*\|\s*(Threshold|Expected)\s*\|/i;
const SEPARATOR_RE = /^\|[\s:|-]+\|$/;
/** A legacy `Layer` cell, translated as `gate-parser.py` does. */
const LEGACY_LAYER_TECHNIQUE = {
	"1": "presence",
	"2": "pattern",
	"3": "structure",
	"4": "semantic",
	"5": "execution"
};
function stripCell(value) {
	return value.trim().replace(/^`+|`+$/g, "").trim();
}
/** A Technique cell, or a legacy Layer cell (L1-L5, l2, 2); undefined when neither. */
function parseTechniqueCell(value) {
	const v = stripCell(value).toLowerCase();
	if (VERIFICATION_TECHNIQUES.includes(v)) return v;
	const m = /^l?([1-5])$/.exec(v);
	return m ? LEGACY_LAYER_TECHNIQUE[m[1]] : void 0;
}
/**
* What a gate counts as: a registered type is its own technique whatever the
* cell says; a `shell` carrier, or a type the table does not know, counts as
* its cell (gate-parser.py `effective_technique`).
*/
function effectiveTechnique(type, authored) {
	if (type !== "shell" && Object.prototype.hasOwnProperty.call(GATE_KEY_TECHNIQUE, type)) return GATE_KEY_TECHNIQUE[type];
	return authored;
}
/**
* The `Required` cell: empty or `required` is required; `advisory: <reason>`
* is advisory with that reason. Anything else, a reasonless `advisory`
* included, is refused: an advisory gate says why it does not block.
*/
function parseRequiredCell(raw) {
	const value = stripCell(raw);
	if (value === "" || value.toLowerCase() === "required") return {
		ok: true,
		required: true
	};
	const reason = /^advisory\s*:\s*([\s\S]*)$/i.exec(value)?.[1]?.trim();
	if (reason) return {
		ok: true,
		required: false,
		advisory_reason: reason
	};
	return {
		ok: false,
		message: `Required column must be empty, 'required' or 'advisory: <reason>', got '${value}'`
	};
}
/** End index (exclusive) of the JSON object starting at `start`, or -1. */
function matchJsonObject(text, start) {
	let depth = 0;
	let inString = false;
	let escaped = false;
	for (let i = start; i < text.length; i += 1) {
		const ch = text[i];
		if (escaped) {
			escaped = false;
			continue;
		}
		if (ch === "\\") {
			escaped = true;
			continue;
		}
		if (ch === "\"") {
			inString = !inString;
			continue;
		}
		if (inString) continue;
		if (ch === "{") depth += 1;
		else if (ch === "}") {
			depth -= 1;
			if (depth === 0) return i + 1;
		}
	}
	return -1;
}
const MAX_ID = 32;
function baseSlug(cell$1) {
	let slug = (cell$1.trim().split(/[\s(]/, 1)[0] ?? "").toLowerCase().replace(/[^a-z0-9_-]/g, "_").replace(/_+/g, "_");
	if (slug !== "" && !/^[a-z]/.test(slug)) slug = `g${slug}`;
	return slug.slice(0, MAX_ID);
}
/**
* The legacy id slug rule (plan D2.2): the cell up to the first space or
* `(`, lower-cased, every character outside `[a-z0-9_-]` replaced by `_`,
* runs of `_` collapsed, cut to 32 characters. A slug already in `taken`
* gets `_2`, `_3`, …, with the base cut first so the result still fits in 32
* characters (a trailing `_` left by the cut is dropped). The chosen slug is
* added to `taken`. Returns '' for a cell with no usable characters.
*/
function slugLegacyGateId(cell$1, taken) {
	const base = baseSlug(cell$1);
	if (base === "") return "";
	let slug = base;
	for (let n = 2; taken.has(slug); n += 1) {
		const suffix = `_${n}`;
		slug = base.slice(0, MAX_ID - suffix.length).replace(/_+$/, "") + suffix;
	}
	taken.add(slug);
	return slug;
}
const FENCE_OPEN_RE = /^([ \t]*)(`{3,}(?=[^`]*$)|~{3,})/;
const FENCE_CLOSE_RE = /^([ \t]*)(`{3,}|~{3,})[ \t]*$/;
const PLAN_STRUCTURE_RE = /^#{2,3} D\d+[a-z]?:|AC-D\d+-\d+|^\s*\|\s*#\s*\|\s*Gate\s*\|/i;
/** The columns leading whitespace spans, a tab advancing to a multiple of 4. */
function indentColumns(indent) {
	let col = 0;
	for (const ch of indent) col = ch === "	" ? col + 4 - col % 4 : col + 1;
	return col;
}
/**
* [issue:ENG-16368] gate-parser.py's `_fenced_lines`, line for line: which
* lines are a code fence or inside one, and the 1-based line of a fence that
* is never closed. Change both together.
*/
function fencedLines(lines) {
	const fenced = [];
	let opener;
	lines.forEach((text, index) => {
		if (!opener) {
			const open = FENCE_OPEN_RE.exec(text);
			if (open) opener = {
				run: open[2] ?? "",
				indent: indentColumns(open[1] ?? ""),
				line: index + 1
			};
			fenced.push(open !== null);
			return;
		}
		fenced.push(true);
		const close = FENCE_CLOSE_RE.exec(text);
		const run = close?.[2] ?? "";
		if (close && indentColumns(close[1] ?? "") <= opener.indent + 3 && run[0] === opener.run[0] && run.length >= opener.run.length) opener = void 0;
	});
	return {
		fenced,
		openedAt: opener?.line
	};
}
/**
* Every gate row of every legacy gate table inside a deliverable section, in
* document order, matching what `gate-parser.py gates` extracts (deliverable,
* gate id, effective technique, type). Rows that cannot be read are reported
* in `errors` with their line and are absent from `rows`.
*/
function readLegacyGateRows(markdown) {
	const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
	const rows = [];
	const errors = [];
	const { fenced, openedAt } = fencedLines(lines);
	if (openedAt !== void 0 && lines.slice(openedAt).some((l) => PLAN_STRUCTURE_RE.test(l))) errors.push({
		line: openedAt,
		deliverable: "",
		message: "a code fence opens here and is never closed, so every deliverable and gate table after it would be read as code; close it"
	});
	const takenIds = /* @__PURE__ */ new Map();
	let deliverable;
	const table = {
		inTable: false,
		hasRequired: false,
		hasCriterion: false
	};
	lines.forEach((raw, index) => {
		const line = index + 1;
		if (fenced[index]) {
			table.inTable = false;
			return;
		}
		const heading = DELIVERABLE_HEADING_RE.exec(raw);
		if (heading) {
			deliverable = `D${heading[1]}`;
			table.inTable = false;
			return;
		}
		if (deliverable === void 0) return;
		const stripped = raw.trim();
		const header = GATE_HEADER_RE.exec(stripped);
		if (header) {
			table.inTable = true;
			table.hasRequired = header[2] !== void 0;
			table.hasCriterion = header[3] !== void 0;
			return;
		}
		if (GATE_HEADER_PREFIX_RE.test(stripped)) {
			table.inTable = false;
			errors.push({
				line,
				deliverable,
				message: `${deliverable} gate table header not recognised: ${stripped}. After Params the header must end with exactly one of Expected, Expected Result, Threshold or Pass condition, then an optional Required, then an optional Criterion, and no other column; otherwise this table's gates would be misread or dropped.`
			});
			return;
		}
		if (OLD_FORMAT_HEADER_RE.test(stripped)) {
			table.inTable = false;
			errors.push({
				line,
				deliverable,
				message: `${deliverable} uses raw command format (pre-ENG-282). Convert gate tables to the declarative Type | Params format.`
			});
			return;
		}
		if (!table.inTable) return;
		if (SEPARATOR_RE.test(stripped)) return;
		if (!stripped.startsWith("|")) {
			table.inTable = false;
			return;
		}
		let taken = takenIds.get(deliverable);
		if (!taken) {
			taken = /* @__PURE__ */ new Set();
			takenIds.set(deliverable, taken);
		}
		const futureInput = FUTURE_INPUT_ROW_END_RE.test(stripped) || FUTURE_INPUT_LAST_CELL_RE.test(stripped);
		const row = stripped.replace(FUTURE_INPUT_ROW_END_RE, "").replace(FUTURE_INPUT_LAST_CELL_RE, "|");
		const outsideName = row.split("|").filter((_, i) => i !== 2);
		if (FUTURE_INPUT_ANYWHERE_RE.test(outsideName.join("|"))) {
			errors.push({
				line,
				deliverable,
				message: `${deliverable} row has <!-- verify-post-impl --> somewhere other than after its last cell (or in its Name, where it declares nothing): ${row}`
			});
			return;
		}
		const result = readRow(row, deliverable, line, table, taken);
		if ("message" in result) errors.push(result);
		else rows.push(futureInput ? {
			...result,
			future_input: true
		} : result);
	});
	return {
		rows,
		errors
	};
}
const FUTURE_INPUT_ROW_END_RE = /\s*<!--\s*verify-post-impl\s*-->\s*$/;
const FUTURE_INPUT_ANYWHERE_RE = /<!--\s*verify-post-impl\s*-->/;
/** The marker as an extra last cell of its own: read as a row-end marker. */
const FUTURE_INPUT_LAST_CELL_RE = /\|\s*<!--\s*verify-post-impl\s*-->\s*\|$/;
/** A `Criterion` cell's ids: comma-separated, each once, in order. */
function parseCriterionCell(raw) {
	return [...new Set(raw.split(",").map(stripCell).filter(Boolean))];
}
function readRow(stripped, deliverable, line, { hasRequired, hasCriterion }, taken) {
	let parts = stripped.split("|");
	if (parts.length > 0 && parts[0]?.trim() === "") parts = parts.slice(1);
	if (parts.length < 6) return {
		line,
		deliverable,
		message: `${deliverable}: Could not parse gate row (expected # | Gate | Technique | Type | Params | Expected): ${stripped}`
	};
	const gateId = (parts[0] ?? "").trim();
	const name = (parts[1] ?? "").trim();
	const techniqueCell = (parts[2] ?? "").trim();
	const type = (parts[3] ?? "").trim();
	const fail = (message) => ({
		line,
		deliverable,
		gate: gateId,
		message: `${deliverable} ${gateId}: ${message}`
	});
	const authored = parseTechniqueCell(techniqueCell);
	if (authored === void 0) return fail(`unknown technique '${techniqueCell}'. Use one of ${VERIFICATION_TECHNIQUES.join(", ")} (a legacy Layer cell L1-L5 is also read).`);
	if (name === "") return fail("the Gate (name) cell is blank");
	if (type === "") return fail("the Type cell is blank");
	const remainder = parts.slice(4).join("|");
	const jsonStart = remainder.indexOf("{");
	let params = {};
	let after;
	if (jsonStart === -1) after = remainder;
	else {
		const jsonEnd = matchJsonObject(remainder, jsonStart);
		if (jsonEnd === -1) return fail(`Unbalanced JSON braces in the Params column. Raw row: ${stripped}`);
		const paramsRaw = remainder.slice(jsonStart, jsonEnd).trim();
		try {
			params = JSON.parse(paramsRaw);
		} catch (e) {
			return fail(`Invalid JSON in the Params column: ${e.message}. Raw value: ${paramsRaw}`);
		}
		if (stripCell(remainder.slice(0, jsonStart)) !== "") return fail(`unexpected text before the Params JSON: ${stripped}`);
		after = remainder.slice(jsonEnd);
	}
	const cells = after.split("|");
	if (stripCell(cells[0] ?? "") !== "") return fail(`unexpected text after the Params JSON: ${stripped}`);
	const expected = stripCell(cells[1] ?? "");
	if (expected === "") return fail("Expected is blank; every gate states what passes");
	const policy = parseRequiredCell(hasRequired ? cells[2] ?? "" : "");
	if (!policy.ok) return fail(policy.message);
	const id = slugLegacyGateId(gateId, taken);
	if (id === "") return fail(`the # cell '${gateId}' has no usable gate id`);
	const row = {
		deliverable,
		gate_id: gateId,
		id,
		name,
		technique: effectiveTechnique(type, authored),
		authored_technique: authored,
		type,
		params,
		expected,
		required: policy.required,
		line
	};
	if (policy.advisory_reason !== void 0) row.advisory_reason = policy.advisory_reason;
	if (hasCriterion) {
		const ids = parseCriterionCell(cells[hasRequired ? 3 : 2] ?? "");
		if (ids.length > 0) row.criterion_ids = ids;
		else row.criterion_blank = true;
	}
	return row;
}
/**
* A legacy plan carries its deliverable map (the plan's own `D<n>` keys,
* resolved by `resolveIssuePlaceholders` with `deliverables` at deploy), so
* the gate-file rule refusing `{dN_uuid}` does not apply to its rows.
*/
function isDeliverablePlaceholderFinding(gate, path$1, message) {
	if (path$1[2] !== "params" || !message.includes("deliverable map")) return false;
	let value = gate.params;
	for (const key of path$1.slice(3)) {
		if (value === null || typeof value !== "object") return false;
		value = value[key];
	}
	if (typeof value !== "string") return false;
	const m = DELIVERABLE_PLACEHOLDER_RE.exec(value);
	return m !== null && message.includes(m[0]);
}
function toEntry(row) {
	const entry = {
		id: row.id,
		name: row.name,
		technique: row.technique,
		type: row.type,
		params: row.params,
		expected: row.expected,
		required: row.required
	};
	if (row.advisory_reason !== void 0) entry.advisory_reason = row.advisory_reason;
	return entry;
}
const ANY_HEADING_RE = /^(#{1,6})\s/;
const AC_LINE_RE = /^\s*(?:[-*+]\s+|\d+\.\s+)?[*`_]*AC-D\d+-\d+[*`_]*\s*(?::|\(removed\)[*_]*\s*$)/;
/**
* [issue:ENG-16368] gate-parser.py's stray-table refusal: in a plan that cites
* criteria, a gate table under a heading that ended its deliverable is
* refused, never given to the deliverable above it. A plan that cites none
* keeps that attribution, with a warning. It reads whole plans only: a
* bundle's Dn.md has its gates under `## Gates`.
*/
function strayTables(markdown) {
	const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
	const { fenced } = fencedLines(lines);
	const stray = [];
	let level;
	let seen = false;
	let citesCriteria = false;
	lines.forEach((raw, index) => {
		if (fenced[index]) return;
		const stripped = raw.trim();
		if (GATE_HEADER_RE.exec(stripped)?.[3] !== void 0 || AC_LINE_RE.test(raw)) citesCriteria = true;
		const heading = ANY_HEADING_RE.exec(raw)?.[1];
		if (DELIVERABLE_HEADING_RE.test(raw)) {
			level = heading?.length;
			seen = true;
			return;
		}
		if (level !== void 0 && heading && heading.length <= level) level = void 0;
		if (seen && level === void 0 && (GATE_HEADER_PREFIX_RE.test(stripped) || OLD_FORMAT_HEADER_RE.test(stripped))) stray.push(index + 1);
	});
	const at = (message) => stray.map((line) => ({
		line,
		message
	}));
	return citesCriteria ? {
		errors: at("a gate table sits outside every deliverable section (a heading of the same or a higher level ended the deliverable above it); move it under its deliverable's `D<n>:` heading"),
		warnings: []
	} : {
		errors: [],
		warnings: at("a gate table sits outside every deliverable section; its gates go to the deliverable above it")
	};
}
/**
* A gate file cannot state criteria, so the server keeps the stored ones: an
* emptied Criterion cell would otherwise change nothing without a word. One
* warning names every such gate, at the first one's line.
*/
function blankCriterionWarnings(rows) {
	const blank = rows.filter((row) => row.criterion_blank);
	if (!blank[0]) return [];
	const gates = blank.map((r) => `${r.deliverable} ${r.gate_id}`).join(", ");
	return [{
		line: blank[0].line,
		message: `the Criterion cell of ${gates} is empty. A gate file cannot clear a gate's acceptance criteria: each keeps the ones already stored. To clear them, deploy with deploy_gates and criterion_ids: [].`
	}];
}
/**
* One `GateFile` per deliverable (`deliverable: D<n>`, ids by the slug rule),
* each run through `GateFileSchema` and `validateGateFile`. A row with any
* finding is reported at its markdown line and left out of its file.
*/
function parseLegacyGateTables(markdown) {
	const { rows, errors } = readLegacyGateRows(markdown);
	const stray = strayTables(markdown);
	errors.push(...stray.errors);
	const warnings = [...stray.warnings, ...blankCriterionWarnings(rows)].sort((a, b) => a.line - b.line);
	const byDeliverable = /* @__PURE__ */ new Map();
	for (const row of rows) {
		const list = byDeliverable.get(row.deliverable) ?? [];
		list.push(row);
		byDeliverable.set(row.deliverable, list);
	}
	const files = [];
	for (const [deliverable, dRows] of byDeliverable) {
		const entries = dRows.map(toEntry);
		const rowError = (index, message) => {
			const row = dRows[index];
			return row ? {
				line: row.line,
				deliverable,
				gate: row.gate_id,
				message: `${deliverable} ${row.gate_id}: ${message}`
			} : {
				line: dRows[0]?.line ?? 1,
				deliverable,
				message: `${deliverable}: ${message}`
			};
		};
		const bad = /* @__PURE__ */ new Set();
		const local = [];
		dRows.forEach((row, index) => {
			if (!row.criterion_ids) return;
			bad.add(index);
			local.push(rowError(index, `cites acceptance criteria (${row.criterion_ids.join(", ")}), which a gate file cannot hold. Deploy these gates with the deploy_gates MCP tool or POST /v1/issue/deploy-gates, with criterion_ids on each gate and criteria_digest_by_issue.`));
		});
		const shaped = GateFileSchema.safeParse({
			version: 1,
			deliverable,
			gates: entries
		});
		if (!shaped.success) for (const issue of shaped.error.issues) {
			const index = issue.path[0] === "gates" && typeof issue.path[1] === "number" ? issue.path[1] : -1;
			if (index >= 0) bad.add(index);
			local.push(rowError(index, `${issue.path.join(".")}: ${issue.message}`));
		}
		else {
			const file = shaped.data;
			const findings = validateGateFile(file, { locate: (path$1) => {
				const row = path$1[0] === "gates" && typeof path$1[1] === "number" ? dRows[path$1[1]] : void 0;
				return row ? {
					line: row.line,
					column: 1
				} : void 0;
			} });
			for (const finding$1 of findings) {
				const index = finding$1.path[0] === "gates" && typeof finding$1.path[1] === "number" ? finding$1.path[1] : -1;
				const entry = index >= 0 ? entries[index] : void 0;
				if (entry && isDeliverablePlaceholderFinding(entry, finding$1.path, finding$1.message)) continue;
				if (index >= 0) bad.add(index);
				local.push(rowError(index, finding$1.message));
			}
		}
		errors.push(...local);
		const kept = entries.filter((_, i) => !bad.has(i));
		if (kept.length === 0) continue;
		const final = GateFileSchema.safeParse({
			version: 1,
			deliverable,
			gates: kept
		});
		if (final.success) files.push(final.data);
		else errors.push(rowError(-1, final.error.message));
	}
	errors.sort((a, b) => a.line - b.line);
	const futureInputs = /* @__PURE__ */ new Map();
	for (const row of rows) {
		if (!row.future_input) continue;
		const ids = futureInputs.get(row.deliverable) ?? /* @__PURE__ */ new Set();
		ids.add(row.id);
		futureInputs.set(row.deliverable, ids);
	}
	return {
		files,
		errors,
		warnings,
		futureInputs
	};
}

//#endregion
//#region src/commands/gates/gate-file-io.ts
const nodeWriteFs = {
	writeFileSync: (file, data, options) => writeFileSync(file, data, {
		encoding: "utf8",
		flag: options.flag,
		...options.mode === void 0 ? {} : { mode: options.mode }
	}),
	renameSync,
	linkSync,
	unlinkSync,
	lstatSync: (file) => {
		const st = lstatSync(file, { throwIfNoEntry: false });
		return st ? {
			mode: st.mode,
			isSymbolicLink: st.isSymbolicLink()
		} : null;
	},
	chmodSync
};
/** The target is a symbolic link; replacing it would drop the link. */
var SymlinkTargetError = class extends Error {
	path;
	constructor(target) {
		super(`${target} is a symbolic link; it was left unchanged`);
		this.name = "SymlinkTargetError";
		this.path = target;
	}
};
/** The target already exists and the write may not replace it. */
var FileExistsError = class extends Error {
	path;
	constructor(target) {
		super(`${target} already exists; it was left unchanged`);
		this.name = "FileExistsError";
		this.path = target;
	}
};
/** A fresh temp path beside `target`: `.<name>.<pid>.<random>.tmp`. */
function tempPathFor(target) {
	const dir = path.dirname(target);
	const base = path.basename(target);
	const suffix = `${process.pid}.${randomBytes(6).toString("hex")}`;
	return path.join(dir, `.${base}.${suffix}.tmp`);
}
function removeQuietly(fs, file) {
	try {
		fs.unlinkSync(file);
	} catch {}
}
/** Write `text` to `target` through a temp file and a rename into place. */
function writeFileAtomic(target, text, fs = nodeWriteFs) {
	const existing = fs.lstatSync(target);
	if (existing?.isSymbolicLink) throw new SymlinkTargetError(target);
	const tmp = tempPathFor(target);
	try {
		if (existing) {
			fs.writeFileSync(tmp, text, {
				flag: "wx",
				mode: 384
			});
			fs.chmodSync(tmp, existing.mode & 4095);
		} else fs.writeFileSync(tmp, text, { flag: "wx" });
		fs.renameSync(tmp, target);
	} catch (err) {
		removeQuietly(fs, tmp);
		throw err;
	}
}
function errorCode(err) {
	return err && typeof err === "object" && "code" in err ? String(err.code) : void 0;
}
/**
* Create `target` with `text`; throws `FileExistsError` (and writes nothing)
* when it exists. The content is complete before the name appears.
*/
function writeFileExclusive(target, text, fs = nodeWriteFs) {
	const tmp = tempPathFor(target);
	try {
		fs.writeFileSync(tmp, text, { flag: "wx" });
	} catch (err) {
		removeQuietly(fs, tmp);
		throw err;
	}
	try {
		fs.linkSync(tmp, target);
	} catch (err) {
		const code = errorCode(err);
		if (code === "EEXIST") {
			removeQuietly(fs, tmp);
			throw new FileExistsError(target);
		}
		if (code !== "EPERM" && code !== "ENOTSUP" && code !== "EXDEV") {
			removeQuietly(fs, tmp);
			throw err;
		}
		removeQuietly(fs, tmp);
		try {
			fs.writeFileSync(target, text, { flag: "wx" });
		} catch (inner) {
			if (errorCode(inner) === "EEXIST") throw new FileExistsError(target);
			removeQuietly(fs, target);
			throw inner;
		}
		return;
	}
	removeQuietly(fs, tmp);
}

//#endregion
export { FileExistsError, GATE_FILE_DELIVERABLE_RE, GATE_FILE_ISSUE_RE, GATE_FILE_SCHEMA_ID, GATE_ID_RE, REQUIRED_TECHNIQUES, addGate, editGate, gateFileJsonSchema, gateFileLocator, gateNameKey, judgePreflight, lintGateWording, lintReachability, parseGateFile, parseGateFileForEdit, parseLegacyGateTables, readPlanTouches, removeGate, renderGateFileMarkdown, resolveIssuePlaceholders, stringifyGateFile, validateGateFile, writeFileAtomic, writeFileExclusive };