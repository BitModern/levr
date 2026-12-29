import "./dist-Cq3RR4n9.js";
import { GitError, NoMergeBaseError, computeChangeScope, listFiles, runGit, scopePathspecs } from "./change-scope-BL4MGN1X.js";
import * as fs from "node:fs";
import * as path$1 from "node:path";

//#region src/commands/gates/mutationScoreHandler.ts
/** Statuses that count as detected. */
const DETECTED = new Set(["Killed", "Timeout"]);
/** Statuses that count as valid but undetected. */
const UNDETECTED = new Set(["Survived", "NoCoverage"]);
/** Statuses Stryker leaves out of the score. */
const INVALID = new Set([
	"CompileError",
	"RuntimeError",
	"Ignored"
]);
/** Changed files with these extensions are reported when nothing scores them. */
/** A test file by name, for a report that does not list its test files. */
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;
const SOURCE_EXTENSIONS = [
	".ts",
	".tsx",
	".mts",
	".cts",
	".js",
	".jsx",
	".mjs",
	".cjs"
];
var MalformedReportError = class extends Error {};
/**
* An optional report field: absent is `null`, present with the wrong type
* is a malformed report. Never read a wrong-typed field as absent: the
* report would then be scored on less than it says.
*/
function optional(value, is, where, expected) {
	if (value === void 0) return null;
	if (!is(value)) throw new MalformedReportError(`${where} is not ${expected}`);
	return value;
}
const isString = (v) => typeof v === "string";
const isNumber = (v) => typeof v === "number" && Number.isFinite(v);
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function stringArray(value) {
	if (!Array.isArray(value)) return null;
	const items = value;
	return items.every((v) => typeof v === "string") ? items : null;
}
/**
* Parse a mutation-testing-report JSON. Anything the score depends on that
* is missing or of the wrong type throws `MalformedReportError`, as does a
* status that is not final (`Pending`) or not known: a report the command
* cannot read completely is never scored. `testFiles` and `coveredBy` are
* optional (Stryker writes them with perTest coverage analysis).
*/
function parseMutationReport(text) {
	let raw;
	try {
		raw = JSON.parse(text);
	} catch (error) {
		throw new MalformedReportError(`not JSON: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (!isRecord(raw) || !isRecord(raw["files"])) throw new MalformedReportError("no \"files\" object");
	const files = /* @__PURE__ */ new Map();
	for (const [key, entry] of Object.entries(raw["files"])) {
		if (!isRecord(entry)) throw new MalformedReportError(`files["${key}"] is not an object`);
		const source = entry["source"];
		if (typeof source !== "string") throw new MalformedReportError(`files["${key}"].source is not a string`);
		const listed = entry["mutants"];
		if (!Array.isArray(listed)) throw new MalformedReportError(`files["${key}"].mutants is not an array`);
		const mutants = [];
		for (const [i, m] of listed.entries()) {
			if (!isRecord(m) || typeof m["status"] !== "string") throw new MalformedReportError(`files["${key}"].mutants[${i}] has no status`);
			const status = m["status"];
			if (!DETECTED.has(status) && !UNDETECTED.has(status) && !INVALID.has(status)) throw new MalformedReportError(`files["${key}"].mutants[${i}] has status "${status}", not a final Stryker status`);
			const where = `files["${key}"].mutants[${i}]`;
			const line = optional(optional(optional(m["location"], isRecord, `${where}.location`, "an object")?.["start"], isRecord, `${where}.location.start`, "an object")?.["line"], isNumber, `${where}.location.start.line`, "a number");
			const mutatorName = optional(m["mutatorName"], isString, `${where}.mutatorName`, "a string");
			const covered = m["coveredBy"];
			const coveredBy = covered === void 0 ? null : stringArray(covered);
			if (covered !== void 0 && coveredBy === null) throw new MalformedReportError(`files["${key}"].mutants[${i}].coveredBy is not an array of test ids`);
			mutants.push({
				status,
				mutatorName: mutatorName ?? "?",
				line,
				coveredBy
			});
		}
		files.set(key, {
			source,
			mutants
		});
	}
	const testFiles = /* @__PURE__ */ new Map();
	const rawTests = raw["testFiles"];
	if (rawTests !== void 0) {
		if (!isRecord(rawTests)) throw new MalformedReportError("\"testFiles\" is not an object");
		for (const [key, entry] of Object.entries(rawTests)) {
			const tests = isRecord(entry) ? entry["tests"] : void 0;
			if (!isRecord(entry) || !Array.isArray(tests)) throw new MalformedReportError(`testFiles["${key}"].tests is not an array`);
			const testIds = [];
			for (const [i, t] of tests.entries()) {
				if (!isRecord(t) || typeof t["id"] !== "string") throw new MalformedReportError(`testFiles["${key}"].tests[${i}] has no id`);
				testIds.push(t["id"]);
			}
			testFiles.set(key, {
				source: optional(entry["source"], isString, `testFiles["${key}"].source`, "a string"),
				testIds
			});
		}
	}
	return {
		files,
		testFiles
	};
}
/**
* Report keys → repo-root-relative paths. An absolute key is made relative
* to the repository root; a relative one is resolved against `reportRoot`
* (relative to the repository root, e.g. `apps/backender` when Stryker ran
* from that app). A key outside the repository is returned in `outside`.
* Two keys naming the same file (`src/a.ts` and `./src/a.ts`) are returned
* in `duplicates` rather than one silently replacing the other.
*/
function normaliseReportPaths(byKey, repoRoot, reportRoot) {
	const byFile = /* @__PURE__ */ new Map();
	const outside = [];
	const duplicates = [];
	const base = path$1.resolve(repoRoot, reportRoot);
	for (const [key, value] of byKey) {
		const abs = path$1.isAbsolute(key) ? path$1.normalize(key) : path$1.resolve(base, key);
		const rel = path$1.relative(repoRoot, abs);
		if (rel === "" || rel === ".." || rel.startsWith(`..${path$1.sep}`) || path$1.isAbsolute(rel)) {
			outside.push(key);
			continue;
		}
		const repoPath = rel.split(path$1.sep).join("/");
		if (byFile.has(repoPath)) duplicates.push(repoPath);
		byFile.set(repoPath, value);
	}
	return {
		byFile,
		outside,
		duplicates
	};
}
/**
* `--scope` → a predicate on repo-relative paths, with the same pathspecs
* (and the same refusal of a path outside the repository) as the change
* scope: git expands them, so a directory, a file or a glob all work. It
* lists untracked files too, as the change scope does, so a new file that is
* not yet added is in scope. No scope accepts everything.
*/
function scopeFilter(root, cwd, scope, git) {
	const specs = scopePathspecs(root, cwd, scope);
	if (specs.length === 0) return () => true;
	const files = new Set(listFiles(git, root, ["--", ...specs], "all"));
	return (p) => files.has(p);
}
/** Count the mutants of `files` by status. */
function countMutants(files) {
	const r = {
		killed: 0,
		timeout: 0,
		survived: 0,
		noCoverage: 0,
		invalid: 0,
		undetected: []
	};
	for (const { path: p, file } of files) for (const m of file.mutants) {
		if (m.status === "Killed") r.killed++;
		else if (m.status === "Timeout") r.timeout++;
		else if (m.status === "Survived") r.survived++;
		else if (m.status === "NoCoverage") r.noCoverage++;
		else r.invalid++;
		if (UNDETECTED.has(m.status)) r.undetected.push(`${p}:${m.line === null ? "?" : m.line} ${m.mutatorName} (${m.status})`);
	}
	return r;
}
/** Valid mutants: killed, timed out, survived and uncovered. */
function validMutants(r) {
	return r.killed + r.timeout + r.survived + r.noCoverage;
}
/** Stryker's mutation score in percent; null when there is no valid mutant. */
function mutationScore(r) {
	const valid = validMutants(r);
	return valid === 0 ? null : 100 * (r.killed + r.timeout) / valid;
}
/**
* `detected / valid` as a percentage to two decimals, rounded TOWARD the
* verdict: down for a fail and up for a pass, so a printed score never
* contradicts the comparison with `--min` (79.996 below a min of 80 prints
* 79.99, never 80.00). Computed from the integer counts: an exact score such
* as 23/125 = 18.40 has no float error to round the wrong way.
*/
function formatScore(detected, valid, pass) {
	const hundredths = detected * 1e4 / valid;
	const rounded = pass ? Math.ceil(hundredths) : Math.floor(hundredths);
	return `${Math.trunc(rounded / 100)}.${String(rounded % 100).padStart(2, "0")}`;
}
function fail2(message, notes = "") {
	return {
		exitCode: 2,
		stdout: "",
		stderr: `${notes}gates mutation-score: ${message}\n`
	};
}
const RERUN = "run Stryker again so the report describes the current code (a report restored from a cache, or a git checkout, stash or rebase after the run, does this too)";
/** The command body; `execute…` below maps any throw to exit 2. */
function runMutationScore(flags, cwd, scopeOptions) {
	const minText = typeof flags.min === "string" ? flags.min.trim() : "";
	if (minText === "") return fail2("--min is required: this command assumes no threshold");
	const min = Number(minText);
	if (!Number.isFinite(min) || min < 0 || min > 100) return fail2(`--min "${flags.min}" must be a number from 0 to 100`);
	const reportFlag = typeof flags.report === "string" ? flags.report : "";
	if (!reportFlag.trim()) return fail2("--report is required");
	const reportPath = path$1.resolve(cwd, reportFlag);
	if (!fs.existsSync(reportPath)) return fail2(`no mutation report at ${reportFlag}; run Stryker with its json reporter first`);
	try {
		let parsed;
		try {
			parsed = parseMutationReport(fs.readFileSync(reportPath, "utf8"));
		} catch (error) {
			if (error instanceof MalformedReportError) return fail2(`${reportFlag} is not a readable mutation-testing report: ${error.message}`);
			throw error;
		}
		const change = computeChangeScope({
			...scopeOptions,
			cwd,
			base: flags.base
		});
		const git = scopeOptions.git ?? runGit;
		const inScope = scopeFilter(change.root, cwd, flags.scope, git);
		const reportRoot = flags["report-root"] || ".";
		const mutated = normaliseReportPaths(parsed.files, change.root, reportRoot);
		const namedTests = new Map([...parsed.testFiles].filter(([key]) => key !== ""));
		const unnamedTests = parsed.testFiles.get("")?.testIds.length ?? 0;
		const tests = normaliseReportPaths(namedTests, change.root, reportRoot);
		const duplicates = [...mutated.duplicates, ...tests.duplicates];
		if (duplicates.length > 0) return fail2(`${reportFlag} is not a readable mutation-testing report: more than one report key names ${[...new Set(duplicates)].join(", ")}`);
		const outside = [...mutated.outside, ...tests.outside];
		const notes = (outside.length > 0 ? `ignored ${outside.length} report file(s) outside the repository: ${outside.join(", ")}\n` : "") + (unnamedTests > 0 ? `ignored ${unnamedTests} report test(s) with no file name: they cannot be traced to a changed test file\n` : "");
		const reportMtimeMs = fs.statSync(reportPath).mtimeMs;
		const ct = git([
			"log",
			"-1",
			"--format=%ct",
			"HEAD"
		], change.root);
		const headSeconds = Number(ct.stdout.trim());
		if (ct.code !== 0 || !Number.isInteger(headSeconds)) return fail2(`cannot read HEAD's committer time (git log -1 --format=%ct): ${ct.stderr.trim()}`, notes);
		if (reportMtimeMs < headSeconds * 1e3) return fail2(`stale report: ${reportFlag} is older than the code it scores (its mtime is before HEAD's commit); ${RERUN}`, notes);
		const live = change.files.filter((f) => f.status !== "deleted");
		const newer = live.filter((f) => {
			const abs = path$1.join(change.root, f.path);
			return fs.existsSync(abs) && fs.statSync(abs).mtimeMs > reportMtimeMs;
		}).map((f) => f.path);
		if (newer.length > 0) return fail2(`stale report: ${reportFlag} is older than the code it scores: ${newer.length} changed file(s) have a later mtime (${newer.join(", ")}); ${RERUN}`, notes);
		const deletedInReport = change.files.flatMap((f) => f.status === "deleted" ? [f.path] : f.status === "renamed" && f.oldPath ? [f.oldPath] : []).filter((p) => !fs.existsSync(path$1.join(change.root, p))).filter((p) => mutated.byFile.has(p) || tests.byFile.has(p));
		if (deletedInReport.length > 0) return fail2(`stale report: ${reportFlag} still lists ${deletedInReport.length} file(s) the change deleted or renamed (${deletedInReport.join(", ")}); ${RERUN}`, notes);
		const changedTests = live.map((f) => ({
			path: f.path,
			test: tests.byFile.get(f.path)
		})).filter((t) => t.test !== void 0);
		const changedTestIds = new Set(changedTests.flatMap((t) => t.test.testIds));
		const changedPaths = new Set(live.map((f) => f.path));
		const scored = [];
		for (const [p, file] of mutated.byFile) {
			if (!inScope(p)) continue;
			if (changedPaths.has(p)) {
				scored.push({
					path: p,
					file,
					why: "changed"
				});
				continue;
			}
			const covered = file.mutants.filter((m) => m.coveredBy?.some((id) => changedTestIds.has(id)));
			if (covered.length > 0) scored.push({
				path: p,
				file: {
					source: file.source,
					mutants: covered
				},
				why: "covered"
			});
		}
		scored.sort((a, b) => a.path.localeCompare(b.path));
		if (scored.length === 0) {
			const coverage = parsed.testFiles.size === 0 ? " The report has no testFiles, so changed tests cannot be traced to the code they cover: run Stryker with coverageAnalysis \"perTest\"." : "";
			return fail2(`nothing to score: the change touches no file the report mutated, and no test the report traced to one (${live.length} changed file(s), ${mutated.byFile.size} mutated file(s) in the report). Nothing to score is not a pass: check --report-root (now "${reportRoot}") and --scope.${coverage}`, notes);
		}
		const onDisk = (repoPath) => {
			const abs = path$1.join(change.root, repoPath);
			return fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null;
		};
		const sourceDiffers = scored.filter((s) => onDisk(s.path) !== s.file.source).map((s) => `${s.path} (files[path].source)`);
		const testDiffers = changedTests.filter((t) => t.test.source !== null && onDisk(t.path) !== t.test.source).map((t) => `${t.path} (testFiles[path].source)`);
		const differs = [...sourceDiffers, ...testDiffers];
		if (differs.length > 0) return fail2(`stale report: the report's copy differs from the file on disk for ${differs.join(", ")}; ${RERUN}`, notes);
		const isSource = (p) => SOURCE_EXTENSIONS.some((ext) => p.endsWith(ext));
		const unscored = live.map((f) => f.path).filter((p) => inScope(p) && isSource(p) && !mutated.byFile.has(p) && !tests.byFile.has(p) && !(parsed.testFiles.size === 0 && TEST_FILE.test(p)));
		const deleted = change.files.filter((f) => f.status === "deleted" && isSource(f.path)).map((f) => f.path);
		const info = notes + (unscored.length > 0 ? `not in the report, so not scored: ${unscored.join(", ")}\n` : "") + (deleted.length > 0 ? `deleted by the change, so what they covered is not traced: ${deleted.join(", ")}\n` : "");
		const result = countMutants(scored);
		const score = mutationScore(result);
		const where = `against ${change.baseRef} (merge base ${change.mergeBase.slice(0, 12)})`;
		if (score === null) return fail2(`zero valid mutants in the ${scored.length} scored file(s) (${result.invalid} compile-error, runtime-error or ignored); nothing to score`, info);
		const pass = score >= min;
		const changedCount = scored.filter((s) => s.why === "changed").length;
		const detected = result.killed + result.timeout;
		const summary = `mutation score ${formatScore(detected, validMutants(result), pass)}% (min ${min}%): ${detected}/${validMutants(result)} valid mutants detected (killed ${result.killed}, timeout ${result.timeout}, survived ${result.survived}, no coverage ${result.noCoverage}; ${result.invalid} not valid) in ${scored.length} file(s) (${changedCount} changed, ${scored.length - changedCount} covered by a changed test) ${where}`;
		const files = scored.map((s) => `  ${s.path} (${s.why})\n`).join("");
		if (pass) return {
			exitCode: 0,
			stdout: `${info}PASS ${summary}\nscored files:\n${files}`,
			stderr: ""
		};
		return {
			exitCode: 1,
			stdout: `${info}FAIL ${summary}\nscored files:\n${files}undetected mutants:\n` + result.undetected.map((l) => `  ${l}\n`).join(""),
			stderr: ""
		};
	} catch (error) {
		if (error instanceof NoMergeBaseError || error instanceof GitError) return fail2(error.message);
		return fail2(`crashed: ${error instanceof Error ? error.message : String(error)}`);
	}
}
/**
* The whole command minus process I/O, so tests can drive it. Any throw is
* exit 2, never an uncaught error: stricli would exit 1 for it, which reads
* as a verdict.
*/
function executeMutationScore(flags, cwd, scopeOptions = {}) {
	try {
		return runMutationScore(flags, cwd ?? process.cwd(), scopeOptions);
	} catch (error) {
		return fail2(`crashed: ${error instanceof Error ? error.message : String(error)}`);
	}
}
function gatesMutationScoreHandler(flags) {
	const result = executeMutationScore(flags);
	if (result.stdout.length > 0) this.process.stdout.write(result.stdout);
	if (result.stderr.length > 0) this.process.stderr.write(result.stderr);
	this.process.exitCode = result.exitCode;
}

//#endregion
export { gatesMutationScoreHandler };