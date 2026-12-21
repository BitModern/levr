import { accessSync, constants, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { devNull } from "node:os";
import { spawnSync } from "node:child_process";
import { Document, isMap, parseDocument } from "yaml";

//#region ../shared/dist/gate-files/judge-input-node.js
const GLOB_CHARS = /[*?[]/;
function exists(p) {
	try {
		lstatSync(p);
		return true;
	} catch {
		return false;
	}
}
function isDir(p) {
	try {
		return statSync(p).isDirectory();
	} catch {
		return false;
	}
}
/**
* The regular-expression class body Python's `fnmatch.translate` writes for
* `[...]` (CPython 3.12): `body` is the text between the brackets, `!`
* included. Ranges whose ends are inverted are dropped WITH both ends
* (`[z-ab]` is `[b]`); `''` is a class that never matches and `'!'` one
* that matches any character.
*/
function pythonClassBody(body) {
	if (!body.includes("-")) return body.replace(/\\/g, "\\\\");
	const chunks = [];
	let i = 0;
	let k = body.startsWith("!") ? 2 : 1;
	for (;;) {
		k = body.indexOf("-", k);
		if (k < 0) break;
		chunks.push(body.slice(i, k));
		i = k + 1;
		k += 3;
	}
	const chunk = body.slice(i);
	if (chunk) chunks.push(chunk);
	else chunks[chunks.length - 1] += "-";
	for (let c = chunks.length - 1; c > 0; c--) {
		const prev = chunks[c - 1] ?? "";
		const cur = chunks[c] ?? "";
		if (prev !== "" && cur !== "" && prev.slice(-1) > cur.charAt(0)) {
			chunks[c - 1] = prev.slice(0, -1) + cur.slice(1);
			chunks.splice(c, 1);
		}
	}
	return chunks.map((s) => s.replace(/\\/g, "\\\\").replace(/-/g, "\\-")).join("-");
}
/** One character class as a single-character regular expression. */
function classMatcher(body) {
	let stuff = pythonClassBody(body);
	if (stuff === "") return null;
	if (stuff === "!") return /^[^]$/su;
	let negate = "";
	if (stuff.startsWith("!")) {
		negate = "^";
		stuff = stuff.slice(1);
	}
	stuff = stuff.replace(/[[\]^]/g, "\\$&");
	try {
		return new RegExp(`^[${negate}${stuff}]$`, "su");
	} catch {
		return null;
	}
}
/**
* Python's `fnmatch` for one path segment, anchored. Review round 3 F-040:
* matched by a linear scan (one star remembered, as in the classic wildcard
* algorithm; O(pattern × name) at worst), never by a regular expression a
* run of stars could make backtrack without bound.
*/
function fnmatchSegment(pattern) {
	const tokens = [];
	const chars = Array.from(pattern);
	const n = chars.length;
	const nextClose = new Array(n + 1).fill(n);
	for (let k = n - 1; k >= 0; k--) nextClose[k] = chars[k] === "]" ? k : nextClose[k + 1] ?? n;
	let i = 0;
	while (i < n) {
		const c = chars[i++];
		if (c === "*") {
			if (tokens.at(-1)?.kind !== "star") tokens.push({ kind: "star" });
		} else if (c === "?") tokens.push({ kind: "any" });
		else if (c === "[") {
			let j = i;
			if (j < n && chars[j] === "!") j++;
			if (j < n && chars[j] === "]") j++;
			j = nextClose[j] ?? n;
			if (j >= n) tokens.push({
				kind: "char",
				char: "["
			});
			else {
				tokens.push({
					kind: "class",
					re: classMatcher(chars.slice(i, j).join(""))
				});
				i = j + 1;
			}
		} else tokens.push({
			kind: "char",
			char: c
		});
	}
	const one = (t, ch) => t.kind === "any" || t.kind === "char" && t.char === ch || t.kind === "class" && t.re !== null && t.re.test(ch);
	return { test(name) {
		const s = Array.from(name);
		let si = 0;
		let ti = 0;
		let star = -1;
		let resume = 0;
		while (si < s.length) {
			const t = tokens[ti];
			if (t && t.kind === "star") {
				star = ti++;
				resume = si;
			} else if (t && one(t, s[si])) {
				ti++;
				si++;
			} else if (star >= 0) {
				ti = star + 1;
				si = ++resume;
			} else return false;
		}
		while (tokens[ti]?.kind === "star") ti++;
		return ti === tokens.length;
	} };
}
/** Python's `glob.glob(root + '/' + pattern)`, repo-relative and sorted. */
function pythonGlob(root, pattern) {
	const segments = pattern.split("/").filter((s, i) => s !== "" || i === 0);
	let current = [""];
	segments.forEach((segment, index) => {
		const last = index === segments.length - 1;
		const next = [];
		for (const rel of current) {
			const dir = path.join(root, rel);
			if (!GLOB_CHARS.test(segment)) {
				const candidate = rel ? `${rel}/${segment}` : segment;
				const full = path.join(root, candidate);
				if (last ? exists(full) : isDir(full)) next.push(candidate);
				continue;
			}
			if (!isDir(dir)) continue;
			const re = fnmatchSegment(segment);
			let names;
			try {
				names = readdirSync(dir);
			} catch {
				continue;
			}
			for (const name of names) {
				if (name.startsWith(".") && !segment.startsWith(".")) continue;
				if (!re.test(name)) continue;
				next.push(rel ? `${rel}/${name}` : name);
			}
		}
		current = next;
	});
	return [...new Set(current)].filter(Boolean).sort();
}
/**
* Review round 4 L-5: only `..` or a `../` prefix leaves the checkout; a name
* that starts with two dots (`..env.example`) is inside it.
*/
const inside = (realRoot, real) => {
	const rel = path.relative(realRoot, real);
	return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};
function describe(root, realRoot, rel) {
	const full = path.join(root, rel);
	const unreadable = {
		path: rel,
		readable: false,
		size: 0
	};
	try {
		const st = statSync(full);
		if (!st.isFile()) return unreadable;
		if (realRoot === null || !inside(realRoot, realpathSync(full))) return unreadable;
		accessSync(full, constants.R_OK);
		return {
			path: rel,
			readable: true,
			size: st.size
		};
	} catch {
		return unreadable;
	}
}
/** A `JudgeInputResolver` over the checkout at `root`. */
function nodeJudgeInputResolver(root) {
	let realRoot = null;
	try {
		realRoot = realpathSync(root);
	} catch {}
	const info = (rel) => describe(root, realRoot, rel);
	return (raw, glob) => {
		const literal = raw.replace(/\\/g, "/");
		if (glob !== true && exists(path.join(root, literal))) return [info(literal)];
		if (glob === false || !GLOB_CHARS.test(literal)) return [];
		if (glob !== true && literal.includes("[")) {
			const named = pythonGlob(root, literal.replace(/\[/g, "[[]"));
			if (named.length > 0) return named.map(info);
		}
		return pythonGlob(root, literal).map(info);
	};
}

//#endregion
//#region ../shared/dist/gate-files/symbol-mentions-node.js
/** Past this much output (NUL-separated paths) the answer is "unknown". */
const MAX_MENTION_OUTPUT_BYTES = 16 * 1024 * 1024;
/** A search that takes longer than this is "unknown". */
const MENTION_SEARCH_TIMEOUT_MS = 6e4;
/**
* How deep (directories below the checkout) a `package.json` is looked for
* when finding output directories (M-5). Deeper packages keep their
* `dist`/`build` in the search, which only makes the rule report less.
*/
const OUTPUT_DIR_MAX_DEPTH = 4;
/** Never source, at any depth. */
const SKIP_DIRS = [
	"node_modules",
	".git",
	".turbo"
];
/** A package's output, when beside its `package.json` (M-5). */
const OUTPUT_DIRS = ["dist", "build"];
/** `lint.ts`'s CODE_FILE (`.[cm]?[jt]sx?` and `.rs`), one glob each. */
const CODE_EXTENSIONS = [
	"js",
	"jsx",
	"ts",
	"tsx",
	"rs"
].flatMap((ext) => ext === "rs" ? [ext] : [
	ext,
	`c${ext}`,
	`m${ext}`
]);
const CODE_FILE = /\.(?:[cm]?[jt]sx?|rs)$/;
/** A C0 control character or DEL (L-8, M-4). */
const hasControlChar = (text) => Array.from(text).some((c) => {
	const code = c.charCodeAt(0);
	return code < 32 || code === 127;
});
/** `nodeSymbolMentions(root)(symbol, scope)`: repo-relative, sorted. */
function nodeSymbolMentions(root) {
	const answers = /* @__PURE__ */ new Map();
	let outputDirs = null;
	const ask = (symbol, scope) => {
		const name = symbol.split(".").pop() ?? "";
		if (!name) return { unknown: "the symbol has no name to search for" };
		const key = `${scope}\0${name}`;
		let answer = answers.get(key);
		if (!answer) {
			answer = search(root, name, scope, () => outputDirs ??= findOutputDirs(root));
			answers.set(key, answer);
		}
		return answer;
	};
	return Object.assign((symbol, scope) => {
		const answer = ask(symbol, scope);
		return "unknown" in answer ? void 0 : answer.paths;
	}, { unknownReason: (symbol, scope) => {
		const answer = ask(symbol, scope);
		return "unknown" in answer ? answer.unknown : void 0;
	} });
}
const isMissing = (error) => {
	const code = error?.code;
	return code === "ENOENT" || code === "ENOTDIR";
};
/**
* A relative path that leaves its base. Review round 4 L-5: `..env.example`
* is a name inside the checkout, so only `..` itself or a `../` prefix
* escapes, never any name that starts with two dots.
*/
function escapesBase(rel) {
	return rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
}
/**
* Where to search: the scope's REAL path relative to the checkout's real
* path (a link anywhere on the scope path is resolved, review round 2 M-2,
* and git, which never follows a link, then searches the real directory).
*/
function lookUpScope(root, scope) {
	const base = path.resolve(root, scope);
	if (escapesBase(path.relative(path.resolve(root), base))) return {
		kind: "unknown",
		why: `the scope ${scope} is outside the checkout`
	};
	let realRoot;
	try {
		realRoot = realpathSync(root);
	} catch {
		return {
			kind: "unknown",
			why: "the checkout could not be resolved"
		};
	}
	let realBase;
	let isDir$1;
	try {
		realBase = realpathSync(base);
		isDir$1 = statSync(realBase).isDirectory();
	} catch (error) {
		return isMissing(error) ? { kind: "missing" } : {
			kind: "unknown",
			why: `the scope ${scope} could not be resolved`
		};
	}
	const realRel = path.relative(realRoot, realBase);
	if (escapesBase(realRel)) return {
		kind: "unknown",
		why: `the scope ${scope} leads outside the checkout through a link`
	};
	const spec = realRel === "" ? "" : realRel.split(path.sep).join("/");
	return {
		kind: "found",
		realRoot,
		spec,
		isDir: isDir$1
	};
}
/** A literal path as a `glob` pathspec: its wildcards escaped. */
const globLiteral = (p) => p.replace(/[*?[\]\\]/g, "\\$&");
/**
* M-5: `<package>/dist` and `<package>/build`, repo-relative, for every
* directory to OUTPUT_DIR_MAX_DEPTH that holds a `package.json`. A directory
* that cannot be read is passed over (its output stays in the search, which
* only makes the rule report less).
*/
function findOutputDirs(root) {
	const out = [];
	const walk = (rel, depth) => {
		let entries;
		try {
			entries = readdirSync(path.join(root, rel), { withFileTypes: true });
		} catch {
			return;
		}
		if (new Set(entries.map((e) => e.name)).has("package.json")) {
			for (const d of OUTPUT_DIRS) if (entries.some((e) => e.name === d && e.isDirectory())) out.push(rel ? `${rel}/${d}` : d);
		}
		if (depth >= OUTPUT_DIR_MAX_DEPTH) return;
		for (const e of entries) {
			if (!e.isDirectory() || e.name.startsWith(".")) continue;
			if (SKIP_DIRS.includes(e.name) || OUTPUT_DIRS.includes(e.name)) continue;
			walk(rel ? `${rel}/${e.name}` : e.name, depth + 1);
		}
	};
	walk("", 0);
	return out.sort();
}
function search(root, name, scope, outputDirs) {
	if (hasControlChar(name)) return { unknown: "the symbol holds a control character" };
	const where = lookUpScope(root, scope);
	if (where.kind === "missing") return { paths: [] };
	if (where.kind === "unknown") return { unknown: where.why };
	const under = where.spec === "" ? "" : `${globLiteral(where.spec)}/`;
	const include = where.isDir ? CODE_EXTENSIONS.map((ext) => `:(glob)${under}**/*.${ext}`) : CODE_FILE.test(where.spec) ? [`:(literal)${where.spec}`] : [];
	if (include.length === 0) return { paths: [] };
	let result;
	try {
		result = spawnSync("git", [
			"-c",
			"color.ui=never",
			"-c",
			"color.grep=never",
			"-c",
			"core.quotePath=false",
			"-c",
			"grep.fullName=false",
			"grep",
			"--no-index",
			"--no-color",
			"-l",
			"-z",
			"-w",
			"-F",
			"-e",
			name,
			"--",
			...include,
			...SKIP_DIRS.map((d) => `:(exclude,glob)**/${d}/**`),
			...outputDirs().map((d) => `:(exclude,literal)${d}`)
		], {
			cwd: where.realRoot,
			encoding: "utf8",
			maxBuffer: MAX_MENTION_OUTPUT_BYTES,
			timeout: MENTION_SEARCH_TIMEOUT_MS,
			stdio: [
				"ignore",
				"pipe",
				"pipe"
			],
			env: searchEnv(process.env)
		});
	} catch (error) {
		return { unknown: `git could not be run (${String(error)})` };
	}
	if (result.error) return { unknown: `the search failed (${result.error.message})` };
	if (result.signal !== null) return { unknown: `the search was stopped (${result.signal})` };
	const stderr = result.stderr.trim();
	if (stderr !== "") return { unknown: `git reported: ${firstLine(stderr)}` };
	if (result.status === 1) return { paths: [] };
	if (result.status !== 0) return { unknown: `git exited with status ${String(result.status)}` };
	const listed = result.stdout.split("\0").filter((rel) => rel !== "");
	if (listed.some(hasControlChar)) return { unknown: "git output held control characters" };
	const paths = listed.filter((rel) => CODE_FILE.test(rel)).sort();
	if (paths.length === 0) return { unknown: "git reported a match but listed no code file" };
	return { paths };
}
const firstLine = (text) => (text.split("\n")[0] ?? "").slice(0, 200);
/**
* The child's environment: none of git's own variables (a hook's GIT_DIR
* must not redirect the search), and no system or global config (M-4).
*/
function searchEnv(env) {
	const out = {};
	for (const [k, v] of Object.entries(env)) if (!k.startsWith("GIT_")) out[k] = v;
	out.GIT_CONFIG_NOSYSTEM = "1";
	out.GIT_CONFIG_GLOBAL = devNull;
	return out;
}

//#endregion
//#region ../shared/dist/gate-files/plan-bundle.js
/** Thrown for every refusal: ambiguity, a missing target, a path escaping the bundle, bad frontmatter. */
var PlanBundleError = class extends Error {
	constructor(message) {
		super(message);
		this.name = "PlanBundleError";
	}
};
/** The OKF version written into the root `index.md`. */
const OKF_VERSION = "0.3";
/** OKF v0.3 `status` vocabulary; anything else reads as "not stable" and is warned about. */
const OKF_STATUSES = [
	"draft",
	"stable",
	"deprecated"
];
/** Alias expansion cap for frontmatter, as for gate files. */
const MAX_FRONTMATTER_ALIASES = 50;
const FRONTMATTER_RE = /^\uFEFF?---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;
/**
* `D<n>.md` or a split `D<n><letter>.md`: the same grammar as the gate-file
* schema's deliverable id (`GATE_FILE_DELIVERABLE_RE`, `D\d+[a-z]?`), kept
* local so this module does not pull in the schema (F-049).
*/
const DELIVERABLE_FILE_RE = /^D(\d+)([a-z]?)\.md$/;
/** Every name that looks like a deliverable file; one outside the grammar is refused, never skipped. */
function looksLikeDeliverableFile(name) {
	return name.startsWith("D") && name.endsWith(".md");
}
/**
* The conventional overview globs `plan-*.md`, `plan.md`,
* `tactician-plan-*.md`, as `[prefix, suffix]`: a glob with one `*` matches
* exactly the names that start with the prefix and end with the suffix
* without the two overlapping.
*/
const CONVENTIONAL_OVERVIEW_GLOBS = [
	["plan-", ".md"],
	["plan.md", ""],
	["tactician-plan-", ".md"]
];
/**
* Glob-equivalent: true for exactly the names `plan-*.md`, `plan.md` or
* `tactician-plan-*.md` match. `*` matches ANY characters, including none,
* newlines, tabs and unicode, so no regex `.` (which skips newlines) is used.
*/
function isConventionalOverviewName(name) {
	return CONVENTIONAL_OVERVIEW_GLOBS.some(([prefix, suffix]) => suffix === "" ? name === prefix : name.length >= prefix.length + suffix.length && name.startsWith(prefix) && name.endsWith(suffix));
}
const H1_RE = /^#[ \t]+(.+?)[ \t]*#*[ \t]*$/m;
function realDir(dir) {
	let real;
	try {
		real = realpathSync(dir);
	} catch {
		throw new PlanBundleError(`plan bundle directory ${dir} does not exist`);
	}
	if (!statSync(real).isDirectory()) throw new PlanBundleError(`${dir} is not a directory`);
	return real;
}
function isInside(root, target) {
	const rel = path.relative(root, target);
	return rel === "" || !rel.startsWith("..") && !path.isAbsolute(rel);
}
/** Refuse an authored path value that is absolute or climbs with `..`, before anything is read. */
function assertRelativeValue(value, key, file) {
	if (typeof value !== "string" || value.trim() === "") throw new PlanBundleError(`${key} in ${file} must be a non-empty relative path`);
	if (path.isAbsolute(value) || path.win32.isAbsolute(value) || value.split(/[\\/]/).includes("..")) throw new PlanBundleError(`${key} "${value}" in ${file} is refused: it must be relative and inside the bundle`);
	return value;
}
/**
* Resolve `target` on the filesystem and require its realpath to lie under
* `bundleReal`. Returns the real path, or null when nothing exists there. A
* dangling symlink is refused: its target cannot be checked.
*/
function containedRealpath(bundleReal, target, label) {
	let real;
	try {
		real = realpathSync(target);
	} catch {
		let entry;
		try {
			entry = lstatSync(target);
		} catch {
			entry = void 0;
		}
		if (entry?.isSymbolicLink()) throw new PlanBundleError(`${label} is a dangling symlink and is refused`);
		return null;
	}
	if (!isInside(bundleReal, real)) throw new PlanBundleError(`${label} resolves to ${real}, outside the plan bundle ${bundleReal}, and is refused`);
	return real;
}
function readContained(bundleReal, target, label) {
	const real = containedRealpath(bundleReal, target, label);
	if (real === null) throw new PlanBundleError(`${label} does not exist`);
	try {
		return readFileSync(real, "utf8");
	} catch (err) {
		throw new PlanBundleError(`${label} cannot be read: ${err instanceof Error ? err.message : String(err)}`);
	}
}
function toPosix(p) {
	return p.split(path.sep).join("/");
}
function parseMarkdown(text, label) {
	const m = FRONTMATTER_RE.exec(text);
	if (!m) return {
		doc: null,
		data: {},
		body: text
	};
	const body = text.slice(m[0].length);
	const source = m[1] ?? "";
	let doc;
	try {
		doc = parseDocument(source, { uniqueKeys: true });
	} catch (err) {
		throw new PlanBundleError(`frontmatter of ${label} is not valid YAML: ${err instanceof Error ? err.message : String(err)}`);
	}
	if (doc.errors.length > 0) throw new PlanBundleError(`frontmatter of ${label} is not valid YAML: ${doc.errors[0].message}`);
	if (doc.contents === null) return {
		doc,
		data: {},
		body
	};
	if (!isMap(doc.contents)) throw new PlanBundleError(`frontmatter of ${label} must be a mapping`);
	let data;
	try {
		data = doc.toJS({ maxAliasCount: MAX_FRONTMATTER_ALIASES });
	} catch (err) {
		throw new PlanBundleError(`frontmatter of ${label} cannot be read: ${err instanceof Error ? err.message : String(err)}`);
	}
	return {
		doc,
		data,
		body
	};
}
function optionalString(data, key, label) {
	const value = data[key];
	if (value === void 0 || value === null) return void 0;
	if (typeof value !== "string") throw new PlanBundleError(`${key} in ${label} must be a string`);
	return value;
}
/** D6.4: unknown status, or deprecated without superseded_by, is a warning. Nothing is rewritten. */
function statusWarnings(data, label) {
	const warnings = [];
	const status = data.status;
	if (status === void 0 || status === null) return warnings;
	if (typeof status !== "string" || !OKF_STATUSES.includes(status)) {
		const shown = typeof status === "string" ? status : JSON.stringify(status);
		warnings.push(`${label}: status "${shown}" is not one of ${OKF_STATUSES.join(" | ")} and reads as not stable`);
		return warnings;
	}
	const supersededBy = data.superseded_by;
	if (status === "deprecated" && (typeof supersededBy !== "string" || supersededBy.trim() === "")) warnings.push(`${label}: status deprecated without superseded_by`);
	return warnings;
}
function h1(body) {
	const m = H1_RE.exec(body);
	return m ? m[1] : void 0;
}
function topLevelMarkdown(bundleReal) {
	return readdirSync(bundleReal, { withFileTypes: true }).filter((e) => (e.isFile() || e.isSymbolicLink()) && e.name.endsWith(".md")).map((e) => e.name).sort();
}
/**
* Resolve a plan's overview file. A file is used as given. A directory is
* resolved in order, each step tried only when the one before found nothing:
*
* 1. `index.md` frontmatter `x-levr-overview` (a missing target is an error);
* 2. the one top-level concept with `type: plan` (several are an error);
* 3. exactly one `plan-*.md` / `plan.md` / `tactician-plan-*.md` (zero or
*    several are an error naming every candidate).
*/
function resolvePlanOverview(target) {
	const abs = path.resolve(target);
	let stat;
	try {
		stat = statSync(abs);
	} catch {
		throw new PlanBundleError(`${target} does not exist`);
	}
	if (stat.isFile()) return {
		overview: abs,
		bundleDir: path.dirname(abs),
		source: "file"
	};
	const bundleReal = realDir(abs);
	const indexPath = path.join(bundleReal, "index.md");
	if (containedRealpath(bundleReal, indexPath, "index.md") !== null) {
		const { data } = parseMarkdown(readContained(bundleReal, indexPath, "index.md"), "index.md");
		if (data["x-levr-overview"] !== void 0 && data["x-levr-overview"] !== null) {
			const value = assertRelativeValue(data["x-levr-overview"], "x-levr-overview", "index.md");
			const overviewPath = path.join(bundleReal, value);
			const real = containedRealpath(bundleReal, overviewPath, `x-levr-overview "${value}"`);
			if (real === null || !statSync(real).isFile()) throw new PlanBundleError(`x-levr-overview "${value}" in index.md names a file that does not exist`);
			return {
				overview: overviewPath,
				bundleDir: bundleReal,
				source: "x-levr-overview"
			};
		}
	}
	const concepts = topLevelMarkdown(bundleReal).filter((name) => name !== "index.md" && name !== "log.md");
	const typedPlans = [];
	for (const name of concepts) {
		const { data } = parseMarkdown(readContained(bundleReal, path.join(bundleReal, name), name), name);
		if (data.type === "plan") typedPlans.push(name);
	}
	const candidates = concepts.filter(isConventionalOverviewName);
	if (typedPlans.length > 1) {
		const all = [...new Set([...typedPlans, ...candidates])].sort();
		throw new PlanBundleError(`${target} has more than one concept with type: plan (${typedPlans.join(", ")}); every overview candidate: ${all.join(", ")}; set x-levr-overview in index.md`);
	}
	if (typedPlans.length === 1) return {
		overview: path.join(bundleReal, typedPlans[0]),
		bundleDir: bundleReal,
		source: "type-plan"
	};
	if (candidates.length !== 1) {
		const found = candidates.length === 0 ? "none found" : `candidates: ${candidates.join(", ")}`;
		throw new PlanBundleError(`${target} has no single plan overview: no x-levr-overview, no type: plan concept, and ${candidates.length} files match plan-*.md, plan.md or tactician-plan-*.md (${found})`);
	}
	return {
		overview: path.join(bundleReal, candidates[0]),
		bundleDir: bundleReal,
		source: "filename"
	};
}
/**
* Every `deliverables/D<n>.md` and split `D<n><letter>.md`, in natural order
* (D2 < D7 < D7a < D10). Any other `D*.md` name is refused, never skipped, so
* a misnamed deliverable cannot silently drop out of the guard and the index.
*/
function listBundleDeliverables(dir) {
	const bundleReal = realDir(path.resolve(dir));
	const deliverablesDir = path.join(bundleReal, "deliverables");
	const deliverablesReal = containedRealpath(bundleReal, deliverablesDir, "deliverables/");
	if (deliverablesReal === null) return [];
	if (!statSync(deliverablesReal).isDirectory()) throw new PlanBundleError("deliverables is not a directory");
	const entries = [];
	const misnamed = [];
	for (const name of readdirSync(deliverablesReal)) {
		const m = DELIVERABLE_FILE_RE.exec(name);
		if (m) entries.push({
			name,
			number: Number(m[1]),
			split: m[2]
		});
		else if (looksLikeDeliverableFile(name)) misnamed.push(name);
	}
	if (misnamed.length > 0) throw new PlanBundleError(`deliverables/ has ${misnamed.length === 1 ? "a file" : "files"} named like a deliverable but outside D<n>.md / D<n><letter>.md: ${misnamed.sort().join(", ")}; rename or move ${misnamed.length === 1 ? "it" : "them"}`);
	entries.sort((a, b) => a.number - b.number || (a.split < b.split ? -1 : a.split > b.split ? 1 : 0) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
	return entries.map(({ name, number }) => {
		const relativePath = `deliverables/${name}`;
		const file = path.join(deliverablesDir, name);
		const { data, body } = parseMarkdown(readContained(bundleReal, file, relativePath), relativePath);
		const frontmatter = {};
		for (const key of [
			"type",
			"description",
			"status",
			"superseded_by",
			"x-levr-issue",
			"x-levr-gates"
		]) {
			const value = optionalString(data, key, relativePath);
			if (value !== void 0) frontmatter[key] = value;
		}
		let gateFile = null;
		if (data["x-levr-gates"] !== void 0 && data["x-levr-gates"] !== null) {
			const value = assertRelativeValue(data["x-levr-gates"], "x-levr-gates", relativePath);
			const gatesPath = path.join(deliverablesDir, value);
			const real = containedRealpath(bundleReal, gatesPath, `x-levr-gates "${value}" in ${relativePath}`);
			gateFile = {
				path: gatesPath,
				exists: real !== null && statSync(real).isFile()
			};
		}
		const id = name.slice(0, -3);
		return {
			id,
			number,
			file,
			relativePath,
			frontmatter,
			title: h1(body)?.replace(/* @__PURE__ */ new RegExp(`^${id}\\b\\s*[:.\\-\\u2013\\u2014]?\\s*`), "").trim() || void 0,
			gateFile,
			warnings: statusWarnings(data, relativePath)
		};
	});
}
function escapeLinkText(text) {
	return text.replace(/[\\[\]]/g, (c) => `\\${c}`);
}
function oneLine(text) {
	return text.replace(/\s+/g, " ").trim();
}
/** `* [D1: <title>](<href>) - <description>` (OKF section 8). */
function indexEntry(d, href) {
	return `* [${d.title ? `${d.id}: ${escapeLinkText(oneLine(d.title))}` : d.id}](${href})${d.frontmatter.description ? ` - ${oneLine(d.frontmatter.description)}` : ""}`;
}
/**
* Render both generated index files. The root keeps any existing frontmatter
* (OKF MUST) and sets `okf_version: "0.3"`, `description` and
* `x-levr-overview`; each href is relative to the index that holds it.
*/
function renderPlanIndex(dir) {
	const bundleReal = realDir(path.resolve(dir));
	const { overview } = resolvePlanOverview(bundleReal);
	const overviewRel = toPosix(path.relative(bundleReal, overview));
	const overviewParsed = parseMarkdown(readContained(bundleReal, overview, overviewRel), overviewRel);
	const deliverables = listBundleDeliverables(bundleReal);
	const indexPath = path.join(bundleReal, "index.md");
	const existing = containedRealpath(bundleReal, indexPath, "index.md") === null ? null : parseMarkdown(readContained(bundleReal, indexPath, "index.md"), "index.md");
	const existingDescription = existing ? optionalString(existing.data, "description", "index.md") : void 0;
	const overviewDescription = optionalString(overviewParsed.data, "description", overviewRel);
	const description = existingDescription ?? overviewDescription ?? `Plan bundle for ${overviewRel}`;
	const doc = existing?.doc && isMap(existing.doc.contents) ? existing.doc : new Document({});
	for (const [key, value] of [
		["okf_version", OKF_VERSION],
		["description", description],
		["x-levr-overview", overviewRel]
	]) if (doc.has(key)) doc.set(key, value);
	else doc.set(key, doc.createNode(value));
	const title = h1(overviewParsed.body) ?? path.basename(bundleReal);
	const rootEntries = deliverables.map((d) => indexEntry(d, d.relativePath));
	const nestedEntries = deliverables.map((d) => indexEntry(d, `${d.id}.md`));
	return {
		root: [
			"---",
			doc.toString().trimEnd(),
			"---",
			"",
			`# ${title}`,
			"",
			"## Deliverables",
			"",
			...rootEntries.length ? rootEntries : ["(none)"],
			""
		].join("\n"),
		deliverables: [
			"# Deliverables",
			"",
			...nestedEntries.length ? nestedEntries : ["(none)"],
			""
		].join("\n"),
		warnings: [...statusWarnings(overviewParsed.data, overviewRel), ...deliverables.flatMap((d) => d.warnings)]
	};
}

//#endregion
export { MAX_MENTION_OUTPUT_BYTES, MENTION_SEARCH_TIMEOUT_MS, OKF_STATUSES, OKF_VERSION, PlanBundleError, fnmatchSegment, isConventionalOverviewName, listBundleDeliverables, nodeJudgeInputResolver, nodeSymbolMentions, pythonGlob, renderPlanIndex, resolvePlanOverview };