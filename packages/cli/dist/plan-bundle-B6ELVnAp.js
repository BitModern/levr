import { lstatSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { Document, isMap, parseDocument } from "yaml";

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
export { OKF_STATUSES, OKF_VERSION, PlanBundleError, isConventionalOverviewName, listBundleDeliverables, renderPlanIndex, resolvePlanOverview };