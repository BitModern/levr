import "./gate-op-Dq1Xue2z.js";
import "./dist-Cq3RR4n9.js";
import { stripAnsi } from "./dist-qV8rnkbi.js";
import "./verification-technique-DOPuO-wU.js";
import { AUTO_BASE, GitError, NoMergeBaseError, computeChangeScope, matchesAny, runGit } from "./change-scope-BL4MGN1X.js";
import * as fs from "node:fs";
import * as path$1 from "node:path";
import * as os from "node:os";
import { spawn } from "node:child_process";

//#region src/commands/gates/failsOnBaseHandler.ts
/**
* git's per-process variables (`git rev-parse --local-env-vars`, plus
* GIT_NAMESPACE). Run from a git hook, the command inherits GIT_DIR and
* GIT_INDEX_FILE; a test that builds a `git init` sandbox would then work on
* the user's repository instead (RULE-76, scripts/CLAUDE.md, ENG-3313).
*/
const GIT_LOCAL_ENV_VARS = new Set([
	"GIT_ALTERNATE_OBJECT_DIRECTORIES",
	"GIT_CONFIG",
	"GIT_CONFIG_PARAMETERS",
	"GIT_CONFIG_COUNT",
	"GIT_OBJECT_DIRECTORY",
	"GIT_DIR",
	"GIT_WORK_TREE",
	"GIT_IMPLICIT_WORK_TREE",
	"GIT_GRAFT_FILE",
	"GIT_INDEX_FILE",
	"GIT_NO_REPLACE_OBJECTS",
	"GIT_REPLACE_REF_BASE",
	"GIT_PREFIX",
	"GIT_SHALLOW_FILE",
	"GIT_COMMON_DIR",
	"GIT_NAMESPACE"
]);
/**
* The environment of a vitest or turbo child: the inherited one without
* git's per-process variables (and the GIT_CONFIG_KEY_n / _VALUE_n pairs
* GIT_CONFIG_COUNT points at), plus `extra`.
*/
function childEnv(inherited, extra = {}) {
	const env = {};
	for (const [key, value] of Object.entries(inherited)) {
		if (GIT_LOCAL_ENV_VARS.has(key)) continue;
		if (/^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(key)) continue;
		env[key] = value;
	}
	return {
		...env,
		...extra
	};
}
/**
* How long the dependency build and both vitest runs may take together. The
* gate runner kills a command at 15 minutes (`GATE_COMMAND_TIMEOUT_MS`), so
* this ends first, with an exit 2 and the worktree removed, instead of a
* SIGKILL from outside that leaves the worktree for the next run to sweep.
*/
const RUN_BUDGET_MS = 780 * 1e3;
/**
* How long to wait, once the child has exited, for its output pipes to
* close. A process outside its group (a detached server a test started)
* can hold them open forever; past this the result settles without them.
*/
const PIPE_GRACE_MS = 2e3;
/**
* Spawns without a shell, as the leader of its own process group, so a
* timeout or an interrupt kills vitest's or turbo's whole tree rather than
* leaving workers running in a worktree that is about to be removed. It
* settles on 'close', or on 'exit' when the pipes stay open: at once after a
* kill, else after `PIPE_GRACE_MS` (ENG-9741 review round 4 F-025).
*/
const runProcess = (argv, cwd, { timeoutMs, env, signal }) => new Promise((resolve$1) => {
	const [cmd, ...args] = argv;
	let stdout = "";
	let stderr = "";
	let timedOut = false;
	let interrupted = false;
	let settled = false;
	let killed = false;
	let exitCode = null;
	let grace;
	const child = spawn(cmd ?? "", args, {
		cwd,
		env: childEnv(process.env, env),
		detached: true,
		stdio: [
			"ignore",
			"pipe",
			"pipe"
		]
	});
	const killGroup = () => {
		killed = true;
		if (exitCode !== null) settleWithoutPipes();
		if (child.pid === void 0) return;
		try {
			process.kill(-child.pid, "SIGKILL");
		} catch {}
	};
	const timer = setTimeout(() => {
		timedOut = true;
		killGroup();
	}, timeoutMs);
	const onAbort = () => {
		interrupted = true;
		killGroup();
	};
	signal.addEventListener("abort", onAbort, { once: true });
	if (signal.aborted) onAbort();
	child.stdout.setEncoding("utf8").on("data", (d) => {
		stdout += d;
	});
	child.stderr.setEncoding("utf8").on("data", (d) => {
		stderr += d;
	});
	const finish = (result) => {
		if (settled) return;
		settled = true;
		clearTimeout(timer);
		clearTimeout(grace);
		signal.removeEventListener("abort", onAbort);
		resolve$1({
			...result,
			timedOut,
			interrupted
		});
	};
	function settleWithoutPipes() {
		child.stdout.destroy();
		child.stderr.destroy();
		finish({
			code: exitCode ?? 1,
			stdout,
			stderr,
			missing: false
		});
	}
	child.on("exit", (code) => {
		exitCode = code ?? 1;
		if (killed) settleWithoutPipes();
		else grace = setTimeout(settleWithoutPipes, PIPE_GRACE_MS);
	});
	child.on("error", (error) => {
		finish({
			code: 1,
			stdout,
			stderr: stderr || error.message,
			missing: error.code === "ENOENT"
		});
	});
	child.on("close", (code) => {
		finish({
			code: code ?? 1,
			stdout,
			stderr,
			missing: false
		});
	});
});
/** Unit configs, first match wins (backender uses the first). */
const UNIT_CONFIGS = ["vitest.config.unit.ts", "vitest.config.ts"];
/**
* Test-side files the change may update; copied to base with the test. Mocks,
* test helpers and setup files count too: left at base, an old one could fail
* the new test on an assertion the production code never caused (F-012).
* So do in-memory fakes under a `testing/` directory and, per workspace,
* everything under its top-level `test/` or `tests/` (`testSideGlobs`), where
* factories, builders and `setupFiles` live (backender's `test/utils`). A
* nested `src/**\/test/` is not one: it can be a production module
* (backender's `src/tq/test`). Copying too much only makes base more like
* HEAD, never a false pass (round 4 F-037): a production module that sits
* under one of these paths (`src/testing/runtime.ts`) is copied as test-side,
* so base carries HEAD's version of it, which can only turn a real
* reproduction into exit 1, never a broken one into exit 0.
*/
const TEST_SIDE_GLOBS = [
	"**/__snapshots__/**",
	"*.snap",
	"**/fixtures/**",
	"**/__fixtures__/**",
	"**/__mocks__/**",
	"*test-helpers.*",
	"*test-utils.*",
	"vitest.setup.*",
	"vitest-setup-*",
	"**/testing/**"
];
/** TEST_SIDE_GLOBS plus the workspace's own top-level test directories. */
function testSideGlobs(workspaceRel) {
	const prefix = workspaceRel ? `${workspaceRel}/` : "";
	return [
		...TEST_SIDE_GLOBS,
		`${prefix}test/**`,
		`${prefix}tests/**`
	];
}
/** Vitest and vite configs; one above the workspace may be the one it extends. */
const TEST_CONFIG_GLOBS = [
	"vitest.config*",
	"vitest.workspace*",
	"vitest.projects*",
	"vite.config*"
];
/** Files that cannot reach a test's runtime: never a cross-workspace change. */
const INERT_GLOBS = ["*.md", "*.mdx"];
/** The temp-dir prefix of a base worktree; a stale one is swept by name. */
const TMP_PREFIX = "levr-fails-on-base-";
/**
* A base failure counts only when the FIRST line of a failure message is an
* assertion. The forms are Vitest's own (measured on Vitest 4.1): chai
* `expect`, spy matchers, `toThrow` and `node:assert` (`AssertionError`); a
* snapshot mismatch, with or without a snapshot name (`Snapshot mismatched`
* is the property-matcher form); `expect.assertions` / `hasAssertions`; a
* failed `.rejects` / `.resolves`; and an `expect.extend` matcher such as
* jest-dom's, whose message starts with its `expect(…)` hint. All but the
* first are plain `Error`s.
*/
const ASSERTION_FIRST_LINE = [
	/^AssertionError\b/,
	/^Error: Snapshot .* mismatched/,
	/^Error: Snapshot mismatched/,
	/^Error: expected (number of assertions|any number of assertion)/,
	/^Error: promise (resolved|rejected) .* instead of (rejecting|resolving)/,
	/^Error: expect\(/
];
/**
* A matcher that wraps an error the code under test threw keeps it in its
* own assertion-shaped first line: `not.toThrow()` as `… but 'Error: …' was
* thrown`, `.resolves` as `promise rejected "Error: …" instead of resolving`
* (measured on Vitest 4.1). The wrapped error is judged by the same rule as
* an unwrapped one: it counts only when it is itself an assertion, so a
* wrapped `TypeError` (F-006) or `Error: connect ECONNREFUSED …` is a thrown
* error, exit 1, exactly as it is unwrapped (round 4 F-024). `toThrow(Class)`
* and `toThrow('message')` do not name the thrown error and cannot be told
* apart from a real assertion here.
*/
const WRAPPED_ERROR = [/\bto not throw an error but '(.*)' was thrown\b/, /^Error: promise rejected "(.*)" instead of resolving/];
function firstLine(message) {
	return stripAnsi(message).trimStart().split("\n")[0] ?? "";
}
function isAssertionFailure(message) {
	const first = firstLine(message);
	if (!ASSERTION_FIRST_LINE.some((re) => re.test(first))) return false;
	for (const re of WRAPPED_ERROR) {
		const inner = re.exec(first)?.[1];
		if (inner !== void 0) return isAssertionFailure(inner);
	}
	return true;
}
var EnvError = class extends Error {};
function fail2(message) {
	return {
		exitCode: 2,
		stdout: "",
		stderr: `gates fails-on-base: ${message}\n`
	};
}
/** A missing directory or file: absent, not broken (RULE-70). */
function isMissing(error) {
	const code = error.code;
	return code === "ENOENT" || code === "ENOTDIR";
}
/**
* A package.json, or null when there is none. One that cannot be read or
* parsed throws: treating it as absent would drop a workspace and with it
* the cross-workspace check and the build (RULE-70, ENG-9741 review F-022).
*/
function readJson(file) {
	let text;
	try {
		text = fs.readFileSync(file, "utf8");
	} catch (error) {
		if (isMissing(error)) return null;
		throw new EnvError(`unsupported runner: cannot read ${file} (${error.code ?? String(error)})`);
	}
	try {
		return JSON.parse(text);
	} catch {
		throw new EnvError(`unsupported runner: ${file} is not valid JSON`);
	}
}
function rel(root, abs) {
	return path$1.relative(root, abs).split(path$1.sep).join("/");
}
/** True when `abs` is `root` or inside it (a separator, not a prefix match). */
function within(root, abs) {
	return abs === root || abs.startsWith(`${root}${path$1.sep}`);
}
/** `--workspace auto`: the nearest ancestor of the test with a named package.json. */
function findWorkspace(root, testAbs) {
	let dir = path$1.dirname(testAbs);
	while (within(root, dir)) {
		const pkg = readJson(path$1.join(dir, "package.json"));
		if (pkg && typeof pkg.name === "string" && pkg.name.length > 0) return dir;
		if (dir === root) break;
		dir = path$1.dirname(dir);
	}
	throw new EnvError(`unsupported runner: no package.json with a name above ${rel(root, testAbs)}`);
}
/**
* Every workspace in the root package.json `workspaces`: name → directory.
* Supports exact paths and one trailing `/*`; any other pattern is refused,
* because a workspace it would have listed could then hide a dependency.
*/
function listWorkspaces(root) {
	const field = readJson(path$1.join(root, "package.json"))?.workspaces;
	const patterns = Array.isArray(field) ? field : Array.isArray(field?.packages) ? field.packages : [];
	const dirs = [];
	for (const pattern of patterns) {
		if (typeof pattern !== "string") throw new EnvError(`unsupported runner: the workspaces pattern ${JSON.stringify(pattern)} is not a string`);
		const base = pattern.slice(0, -2);
		if (pattern.endsWith("/*") && !base.includes("*")) {
			let entries = [];
			try {
				entries = fs.readdirSync(path$1.join(root, base), { withFileTypes: true });
			} catch (error) {
				if (isMissing(error)) continue;
				throw new EnvError(`unsupported runner: cannot list the workspaces in ${base} (${error.code ?? String(error)})`);
			}
			for (const e of entries) if (e.isDirectory()) dirs.push(path$1.join(root, base, e.name));
		} else if (!pattern.includes("*")) dirs.push(path$1.join(root, pattern));
		else throw new EnvError(`unsupported runner: the workspaces pattern "${pattern}" is not an exact path or one trailing /*`);
	}
	const byName = /* @__PURE__ */ new Map();
	for (const dir of dirs) {
		const pkg = readJson(path$1.join(dir, "package.json"));
		if (pkg && typeof pkg.name === "string") byName.set(pkg.name, dir);
	}
	return byName;
}
const DEP_FIELDS = [
	"dependencies",
	"devDependencies",
	"peerDependencies",
	"optionalDependencies"
];
/**
* The workspace directories `from` reaches through its dependencies,
* directly or transitively (never `from` itself): every dependency named
* like a listed workspace, whatever its range (npm and Yarn classic link a
* sibling by a plain semver range, not `workspace:`). A `workspace:`
* dependency no listed workspace provides is refused: silently skipping it
* would switch off the cross-workspace check and the build.
*/
function reachableWorkspaces(from, workspaces) {
	const seen = /* @__PURE__ */ new Set();
	const queue = [from];
	while (queue.length > 0) {
		const dir = queue.shift();
		const pkg = readJson(path$1.join(dir, "package.json"));
		if (!pkg) throw new EnvError(`unsupported runner: no package.json in the workspace ${dir}`);
		for (const field of DEP_FIELDS) {
			const deps = pkg[field];
			if (!deps || typeof deps !== "object") continue;
			for (const [name, spec] of Object.entries(deps)) {
				if (typeof spec !== "string") continue;
				const target = workspaces.get(name);
				if (!target) {
					if (!spec.startsWith("workspace:")) continue;
					throw new EnvError(`unsupported runner: the workspace: dependency ${name} is not a workspace listed in the root package.json`);
				}
				if (target === from || seen.has(target)) continue;
				seen.add(target);
				queue.push(target);
			}
		}
	}
	return seen;
}
/** A changed file the base run cannot isolate, or null. */
function crossWorkspaceChange(scope, reachable) {
	for (const file of scope.files) for (const p of [file.path, file.oldPath]) {
		if (p === void 0 || matchesAny(p, INERT_GLOBS)) continue;
		for (const dir of reachable) if (p.startsWith(`${rel(scope.root, dir)}/`)) return p;
	}
	return null;
}
/**
* A changed test configuration, or null: the workspace's own `config` (the
* one both sides run with), or any vitest or vite config in the workspace
* directory itself (a `vite.config.ts` the selected config imports or
* merges) or in a directory above it, or any file the config is built from
* (`configDependencies`). Base would run under the old one, so
* the environments of the two sides would differ (ENG-9741 review round 4
* F-003, gate G12).
*/
function testConfigChange(scope, workspaceDir, config, imported = /* @__PURE__ */ new Set()) {
	const workspaceRel = rel(scope.root, workspaceDir);
	const own = workspaceRel ? `${workspaceRel}/${config}` : config;
	for (const file of scope.files) for (const p of [file.path, file.oldPath]) {
		if (p === void 0) continue;
		if (p === own || imported.has(p)) return p;
		if (!matchesAny(p, TEST_CONFIG_GLOBS)) continue;
		const dir = path$1.posix.dirname(p);
		if (dir === (workspaceRel === "" ? "." : workspaceRel) || dir === "." || workspaceRel.startsWith(`${dir}/`)) return p;
	}
	return null;
}
/**
* Asks the workspace's own Vite which files the vitest config is bundled
* from: `loadConfigFromFile(...).dependencies`, the config and every local
* module it imports, however they are written. Run in a child process with
* the workspace as cwd (vite reports the paths relative to it); vitest
* executes the same config anyway. Vite comes from the workspace, else from
* where vitest resolves it.
*/
const CONFIG_DEPENDENCIES_SCRIPT = `
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
const config = process.argv[1];
const here = createRequire(path.join(process.cwd(), 'package.json'));
let vitePath;
try {
  vitePath = here.resolve('vite');
} catch {
  vitePath = createRequire(here.resolve('vitest/package.json')).resolve('vite');
}
const vite = await import(pathToFileURL(vitePath).href);
const loaded = await vite.loadConfigFromFile(
  { command: 'serve', mode: 'test' },
  config,
  process.cwd(),
  'silent',
);
if (!loaded) throw new Error('vite loaded no config from ' + config);
process.stdout.write(
  JSON.stringify(loaded.dependencies.map((d) => path.resolve(process.cwd(), d))),
);
`;
/**
* The repository-relative paths of the files the vitest config is built
* from at HEAD, as Vite itself reports them (ENG-9741 gate G12). A change to
* one changes the configuration the test runs under, so `testConfigChange`
* refuses it. Anything that stops Vite answering is an EnvError (exit 2):
* without the list, no verdict.
*/
async function configDependencies(runner, root, workspaceDir, config, options) {
	const configRel = rel(root, path$1.join(workspaceDir, config));
	const r = await runner([
		process.execPath,
		"--input-type=module",
		"-e",
		CONFIG_DEPENDENCIES_SCRIPT,
		path$1.join(workspaceDir, config)
	], workspaceDir, options);
	if (r.interrupted) throw new EnvError("interrupted while loading the vitest config");
	if (r.missing || r.timedOut || r.code !== 0) throw new EnvError(`could not list the files the vitest config ${configRel} loads (${r.timedOut ? "timed out" : `exit ${r.code}`}); no verdict` + tail(r.stderr));
	let listed;
	try {
		listed = JSON.parse(r.stdout);
	} catch {
		listed = null;
	}
	if (!Array.isArray(listed) || !listed.every((d) => typeof d === "string")) throw new EnvError(`vite listed no dependencies for the vitest config ${configRel}; no verdict`);
	return new Set(listed.filter((d) => within(root, d)).map((d) => rel(root, d)));
}
/** A path as a literal glob: vitest's `--exclude` takes globs. */
function globLiteral(p) {
	return p.replace(/[\\*?[\]{}()!+@|]/g, "\\$&");
}
function processFailure(r, side, vitest) {
	if (r.interrupted) return new EnvError(`interrupted at ${side}`);
	if (r.missing) return new EnvError(`unsupported runner: ${vitest} could not be started`);
	if (r.timedOut) return new EnvError(`the runner timed out at ${side}: the run's time budget ran out`);
	return null;
}
async function runSide(side, runner, vitest, workspaceDir, config, testAbs, listOut, jsonOut, remaining, signal) {
	const env = { CI: "true" };
	const listed = await runner([
		vitest,
		"list",
		"--config",
		config,
		"--filesOnly",
		`--json=${listOut}`,
		testAbs
	], workspaceDir, {
		timeoutMs: remaining(),
		env,
		signal
	});
	const listFailure = processFailure(listed, side, vitest);
	if (listFailure) throw listFailure;
	if (listed.code !== 0) throw new EnvError(`vitest list failed at ${side} (exit ${listed.code})` + tail(listed.stdout + listed.stderr));
	let entries = null;
	try {
		entries = JSON.parse(fs.readFileSync(listOut, "utf8"));
	} catch {
		entries = null;
	}
	if (!Array.isArray(entries)) throw new EnvError(`vitest list wrote no file list at ${side}` + tail(listed.stdout + listed.stderr));
	const matched = [...new Set(entries.flatMap((e) => typeof e?.file === "string" && e.file.length > 0 ? [path$1.resolve(workspaceDir, e.file)] : []))];
	if (!matched.includes(testAbs)) throw new EnvError(`vitest does not collect ${testAbs} with ${config} at ${side}`);
	const excludes = matched.filter((f) => f !== testAbs).flatMap((f) => ["--exclude", globLiteral(f)]);
	const r = await runner([
		vitest,
		"run",
		"--config",
		config,
		"--reporter=default",
		"--reporter=json",
		`--outputFile.json=${jsonOut}`,
		...excludes,
		testAbs
	], workspaceDir, {
		timeoutMs: remaining(),
		env,
		signal
	});
	const runFailure = processFailure(r, side, vitest);
	if (runFailure) throw runFailure;
	let report = null;
	try {
		report = JSON.parse(fs.readFileSync(jsonOut, "utf8"));
	} catch {
		report = null;
	}
	if (!report) throw new EnvError(`the runner crashed before collecting at ${side} (exit ${r.code}, no JSON report)` + tail(r.stdout + r.stderr));
	const suites = report.testResults ?? [];
	const named = suites.filter((s) => path$1.resolve(workspaceDir, s.name ?? "") === testAbs);
	if (named.length === 0) throw new EnvError(`vitest did not run ${testAbs} at ${side}` + tail(r.stdout + r.stderr));
	const others = suites.length - named.length;
	if (others > 0) throw new EnvError(`vitest ran ${others} file(s) besides ${testAbs} at ${side}; no verdict`);
	const suiteError = named.map((s) => (s.message ?? "").trim()).find((m) => m.length > 0) ?? null;
	const results = named.flatMap((s) => s.assertionResults ?? []);
	const passedNames = new Set(results.filter((a) => a.status === "passed").map((a) => a.fullName ?? "(unnamed test)"));
	const passed = results.filter((a) => a.status === "passed").length;
	const failures = results.filter((a) => a.status === "failed").map((a) => {
		const message = a.failureMessages?.[0] ?? "";
		return {
			name: a.fullName ?? "(unnamed test)",
			firstLine: firstLine(message),
			assertion: isAssertionFailure(message)
		};
	});
	const namedPass = !suiteError && passed > 0 && failures.length === 0;
	return {
		pass: namedPass && r.code === 0,
		reason: !namedPass ? `${failures.length} test(s) failed` : `vitest exited ${r.code} with every test of the file passing`,
		collected: passed + failures.length,
		suiteError,
		failures,
		passedNames
	};
}
function tail(output) {
	const lines = output.trim().split("\n").slice(-15).join("\n");
	return lines ? `:\n${lines}` : "";
}
function pidAlive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error.code === "EPERM";
	}
}
function lexists(p) {
	try {
		fs.lstatSync(p);
		return true;
	} catch {
		return false;
	}
}
/**
* Refuses a test-side path whose existing parent resolves outside the base
* tree: a directory symlink committed at the merge base (`__fixtures__` ->
* an absolute path) would otherwise have the copy overwrite, or the removal
* delete, files outside the temporary worktree (ENG-9741 review F-049).
*/
function assertInsideTree(tree, file) {
	const target = path$1.join(tree, file);
	let dir = path$1.dirname(target);
	while (!lexists(dir) && within(tree, dir) && dir !== tree) dir = path$1.dirname(dir);
	let real;
	try {
		real = fs.realpathSync(dir);
	} catch {
		real = null;
	}
	if (!real || !within(tree, real)) throw new EnvError(`test-side path escapes the base worktree: ${file}`);
	return target;
}
function realpathOrSelf(p) {
	try {
		return fs.realpathSync(p);
	} catch {
		return p;
	}
}
/**
* Remove one base worktree this command made, and only its registration.
* Never a repository-wide `git worktree prune`: that also silently drops the
* entry of any other worktree whose directory is unreachable right now (an
* unmounted drive or /mnt path) (ENG-9741 review F-034). When `git worktree
* remove` fails, the tree is deleted by hand, with the admin entry whose
* `gitdir` names it, and the failure is reported.
*/
function removeWorktree(git, root, tree, warn) {
	const removed = git([
		"worktree",
		"remove",
		"--force",
		tree
	], root);
	if (removed.code === 0) return;
	let adminDir = null;
	try {
		const dotGit = fs.readFileSync(path$1.join(tree, ".git"), "utf8");
		adminDir = /^gitdir: (.+)$/m.exec(dotGit)?.[1]?.trim() ?? null;
	} catch {
		adminDir = null;
	}
	const treeExisted = fs.existsSync(tree);
	fs.rmSync(tree, {
		recursive: true,
		force: true
	});
	adminDir ??= adminEntryFor(git, root, tree);
	if (!treeExisted && adminDir === null) return;
	if (adminDir && path$1.basename(path$1.dirname(adminDir)) === "worktrees") {
		let back;
		try {
			back = fs.readFileSync(path$1.join(adminDir, "gitdir"), "utf8");
		} catch {
			back = null;
		}
		if (back !== null && path$1.resolve(back.trim()) === path$1.resolve(tree, ".git")) fs.rmSync(adminDir, {
			recursive: true,
			force: true
		});
	}
	warn(`gates fails-on-base: warning: git worktree remove ${tree} failed (exit ${removed.code}): ${removed.stderr.trim()}; removed it by hand\n`);
}
/**
* The admin entry (`<common-dir>/worktrees/<id>`) whose `gitdir` names
* `tree`, or null. Found by its back-pointer, so a registration whose tree
* directory never got a `.git` file (an add that failed half-way) is found
* too.
*/
function adminEntryFor(git, root, tree) {
	const common = git(["rev-parse", "--git-common-dir"], root);
	if (common.code !== 0) return null;
	const dir = path$1.join(path$1.resolve(root, common.stdout.trim()), "worktrees");
	let ids;
	try {
		ids = fs.readdirSync(dir);
	} catch {
		return null;
	}
	const want = path$1.resolve(tree, ".git");
	for (const id of ids) try {
		const back = fs.readFileSync(path$1.join(dir, id, "gitdir"), "utf8");
		if (path$1.resolve(back.trim()) === want) return path$1.join(dir, id);
	} catch {}
	return null;
}
/**
* Remove base worktrees left by runs that were killed before their `finally`
* (a gate timeout's SIGKILL). Only a tree this command could have made is
* swept: a `base` directly inside a `levr-fails-on-base-` dir of
* `os.tmpdir()`, whose `owner.pid` names a dead process. A live owner, an
* owner we may not signal, and a missing or unreadable `owner.pid` (every run
* writes it before `worktree add`, so its absence means the tree is not ours)
* all keep the tree.
*/
function sweepStaleWorktrees(git, root, warn) {
	const list = git([
		"worktree",
		"list",
		"--porcelain"
	], root);
	if (list.code !== 0) return;
	const tmpRoot = realpathOrSelf(os.tmpdir());
	for (const line of list.stdout.split("\n")) {
		if (!line.startsWith("worktree ")) continue;
		const tree = line.slice(9);
		const owner = path$1.dirname(tree);
		if (path$1.basename(tree) !== "base" || !path$1.basename(owner).startsWith(TMP_PREFIX) || realpathOrSelf(path$1.dirname(owner)) !== tmpRoot) continue;
		if (!fs.existsSync(owner)) {
			cleanupStep(warn, `remove the stale base worktree ${tree}`, () => {
				removeWorktree(git, root, tree, warn);
			});
			continue;
		}
		let pidText;
		try {
			pidText = fs.readFileSync(path$1.join(owner, "owner.pid"), "utf8").trim();
		} catch {
			continue;
		}
		if (!/^[1-9][0-9]*$/.test(pidText)) continue;
		if (pidAlive(Number(pidText))) continue;
		cleanupStep(warn, `remove the stale base worktree ${tree}`, () => {
			removeWorktree(git, root, tree, warn);
		});
		cleanupStep(warn, `remove ${owner}`, () => {
			fs.rmSync(owner, {
				recursive: true,
				force: true
			});
		});
	}
}
async function runFailsOnBase(flags, cwd, deps, signal) {
	const git = deps.git ?? runGit;
	const build = deps.build ?? runProcess;
	const test = deps.test ?? runProcess;
	const configLoader = deps.configLoader ?? runProcess;
	const warn = deps.warn ?? ((message) => {
		process.stderr.write(message);
	});
	const deadline = Date.now() + (deps.budgetMs ?? RUN_BUDGET_MS);
	/** What is left of the budget; at least 1 s, so a spawn always starts. */
	const remaining = () => Math.max(1e3, deadline - Date.now());
	if ((deps.platform ?? process.platform) === "win32") return fail2("unsupported platform: Windows (the base worktree needs directory symlinks and a POSIX .bin/vitest)");
	const testFlag = (flags.test ?? "").trim();
	if (!testFlag) return fail2("--test is required");
	const top = git(["rev-parse", "--show-toplevel"], cwd);
	if (top.code !== 0) return fail2(`not a git repository: ${top.stderr.trim()}`);
	const root = path$1.resolve(top.stdout.trim());
	const testAbs = path$1.resolve(cwd, testFlag);
	if (!within(root, testAbs)) return fail2(`${testFlag} is outside the repository ${root}`);
	if (!fs.existsSync(testAbs) || !fs.statSync(testAbs).isFile()) return fail2(`test file not found at HEAD: ${testFlag}`);
	const workspaceFlag = (flags.workspace ?? "").trim();
	const workspaceDir = !workspaceFlag || workspaceFlag === AUTO_BASE ? findWorkspace(root, testAbs) : path$1.resolve(cwd, workspaceFlag);
	if (!within(root, workspaceDir)) return fail2(`--workspace ${workspaceFlag} is outside the repository`);
	const pkg = readJson(path$1.join(workspaceDir, "package.json"));
	if (!pkg || typeof pkg.name !== "string" || !pkg.name) return fail2(`unsupported runner: no package.json with a name in ${rel(root, workspaceDir) || "."}`);
	if (!within(workspaceDir, testAbs)) return fail2(`${testFlag} is not inside the workspace ${rel(root, workspaceDir)}`);
	const config = UNIT_CONFIGS.find((c) => fs.existsSync(path$1.join(workspaceDir, c)));
	if (!config) return fail2(`unsupported runner: ${rel(root, workspaceDir)} has no ${UNIT_CONFIGS.join(" or ")}`);
	const vitest = [path$1.join(workspaceDir, "node_modules", ".bin", "vitest"), path$1.join(root, "node_modules", ".bin", "vitest")].find((p) => fs.existsSync(p));
	if (!vitest) return fail2("unsupported runner: no local vitest binary");
	const scope = computeChangeScope({
		...deps.scopeOptions,
		cwd: root,
		base: flags.base,
		git
	});
	const reachable = reachableWorkspaces(workspaceDir, listWorkspaces(root));
	const spanning = crossWorkspaceChange(scope, reachable);
	if (spanning) return fail2(`change spans workspaces; base not isolable: ${spanning} is in a workspace ${pkg.name} depends on`);
	const configChange = testConfigChange(scope, workspaceDir, config, await configDependencies(configLoader, root, workspaceDir, config, {
		timeoutMs: remaining(),
		signal
	}));
	if (configChange) return fail2(`the change updates the test configuration ${configChange}; base would run the test under the old one, no verdict`);
	if (reachable.size > 0) {
		const turbo = path$1.join(root, "node_modules", ".bin", "turbo");
		if (!fs.existsSync(turbo)) return fail2(`unsupported runner: no turbo at the repository root to build the workspace: dependencies of ${pkg.name}`);
		const built = await build([
			turbo,
			"run",
			"build",
			`--filter=${pkg.name}^...`
		], root, {
			timeoutMs: remaining(),
			signal
		});
		if (built.interrupted) return fail2("interrupted while building");
		if (built.timedOut || built.code !== 0) return fail2(`building the dependencies of ${pkg.name} ${built.timedOut ? "timed out" : `failed (exit ${built.code})`}` + tail(built.stdout + built.stderr));
	}
	sweepStaleWorktrees(git, root, warn);
	const workspaceRel = rel(root, workspaceDir);
	const made = fs.mkdtempSync(path$1.join(os.tmpdir(), TMP_PREFIX));
	let tmp = made;
	let baseTree = path$1.join(made, "base");
	let worktreeAttempted = false;
	try {
		tmp = fs.realpathSync(made);
		baseTree = path$1.join(tmp, "base");
		fs.writeFileSync(path$1.join(tmp, "owner.pid"), String(process.pid));
		const noHooks = path$1.join(tmp, "no-hooks");
		fs.mkdirSync(noHooks);
		worktreeAttempted = true;
		const add = git([
			"-c",
			`core.hooksPath=${noHooks}`,
			"worktree",
			"add",
			"--detach",
			baseTree,
			scope.mergeBase
		], root);
		if (add.code !== 0) throw new EnvError(`git worktree add failed (exit ${add.code}): ${add.stderr.trim()}`);
		const chain = [];
		for (let dir = workspaceDir; within(root, dir); dir = path$1.dirname(dir)) {
			chain.push(dir);
			if (dir === root) break;
		}
		for (const dir of [...chain.reverse(), ...reachable]) {
			const source = path$1.join(dir, "node_modules");
			const target = path$1.join(baseTree, rel(root, dir), "node_modules");
			if (fs.existsSync(source) && !fs.existsSync(target)) {
				fs.mkdirSync(path$1.dirname(target), { recursive: true });
				fs.symlinkSync(source, target, "dir");
			}
		}
		const copies = new Set([rel(root, testAbs)]);
		const removals = /* @__PURE__ */ new Set();
		const testSide = testSideGlobs(workspaceRel);
		for (const file of scope.files) {
			if (file.oldPath && matchesAny(file.oldPath, testSide)) removals.add(file.oldPath);
			if (!matchesAny(file.path, testSide)) continue;
			if (file.status === "deleted") removals.add(file.path);
			else copies.add(file.path);
		}
		for (const file of removals) if (!copies.has(file)) fs.rmSync(assertInsideTree(baseTree, file), { force: true });
		for (const file of copies) {
			const target = assertInsideTree(baseTree, file);
			fs.mkdirSync(path$1.dirname(target), { recursive: true });
			if (lexists(target) && fs.lstatSync(target).isSymbolicLink()) fs.rmSync(target);
			fs.copyFileSync(path$1.join(root, file), target);
		}
		const base = await runSide("base", test, vitest, path$1.join(baseTree, workspaceRel), config, path$1.join(baseTree, rel(root, testAbs)), path$1.join(tmp, "base-list.json"), path$1.join(tmp, "base.json"), remaining, signal);
		const head = await runSide("HEAD", test, vitest, workspaceDir, config, testAbs, path$1.join(tmp, "head-list.json"), path$1.join(tmp, "head.json"), remaining, signal);
		return judge(testFlag, scope.mergeBase, base, head);
	} finally {
		if (worktreeAttempted) cleanupStep(warn, `remove the base worktree ${baseTree}`, () => {
			removeWorktree(git, root, baseTree, warn);
		});
		cleanupStep(warn, `remove ${made}`, () => {
			fs.rmSync(made, {
				recursive: true,
				force: true
			});
		});
	}
}
/**
* Run one cleanup step; a failure is reported, never thrown. Reporting it
* cannot throw either (a broken stderr or `warn`), so the next step always
* runs.
*/
function cleanupStep(warn, what, step) {
	try {
		step();
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		try {
			warn(`gates fails-on-base: warning: could not ${what}: ${message}\n`);
		} catch {}
	}
}
function judge(testFlag, mergeBase, base, head) {
	const at = `at the merge base ${mergeBase.slice(0, 12)}`;
	for (const [side, who, r] of [[
		"the merge base",
		"base",
		base
	], [
		"HEAD",
		"HEAD",
		head
	]]) {
		if (r.suiteError) return fail2(`${who} could not run the test (new imports or fixtures in the change?): a collection or import error at ${side}: ${r.suiteError.split("\n")[0]}`);
		if (r.collected === 0) return fail2(`${who} could not run the test (new imports or fixtures in the change?): no tests ran at ${side}`);
	}
	if (!head.pass && head.failures.length === 0) return fail2(`the runner failed at HEAD outside any test (${head.reason}); no verdict`);
	if (!head.pass) return {
		exitCode: 1,
		stdout: `FAIL ${testFlag} fails at HEAD: ${head.reason}\n`,
		stderr: ""
	};
	if (base.pass) return {
		exitCode: 1,
		stdout: `FAIL ${testFlag} passes ${at}: the test does not discriminate\n`,
		stderr: ""
	};
	if (base.failures.length === 0) return fail2(`the runner failed ${at} outside any test (${base.reason}); no verdict`);
	const baseAssertions = base.failures.filter((f) => f.assertion);
	if (baseAssertions.length === 0) return {
		exitCode: 1,
		stdout: `FAIL ${testFlag} fails ${at} only with thrown errors, not assertions; base failure is not an assertion; the test does not show missing behaviour:\n` + base.failures.map((f) => `  ${f.name}: ${f.firstLine}`).join("\n") + "\n",
		stderr: ""
	};
	const assertions = baseAssertions.filter((f) => head.passedNames.has(f.name));
	if (assertions.length === 0) return {
		exitCode: 1,
		stdout: `FAIL ${testFlag}: no test that fails ${at} on an assertion passes at HEAD (skipped, todo or renamed there):\n` + baseAssertions.map((f) => `  ${f.name}: ${f.firstLine}`).join("\n") + "\n",
		stderr: ""
	};
	return {
		exitCode: 0,
		stdout: `PASS ${testFlag} fails ${at} on ${assertions.length} assertion(s) and passes at HEAD:\n` + assertions.map((f) => `  ${f.name}: ${f.firstLine}`).join("\n") + "\n",
		stderr: ""
	};
}
/**
* The whole command minus process I/O, so tests can drive it. Any throw is
* exit 2, never an uncaught error: stricli would exit 1 for it, which reads
* as a verdict. SIGINT and SIGTERM are caught while it runs: they kill the
* running child's process group, and the worktree is removed before the
* command exits 2. A second one while that is still under way is not
* swallowed: the listeners are removed and the signal re-raised, so its
* default action ends the process (ENG-9741 review round 4 F-025).
*/
async function executeFailsOnBase(flags, cwd, deps = {}) {
	const abort = new AbortController();
	const onSignal = (sig) => {
		if (abort.signal.aborted) {
			process.off("SIGINT", onSignal);
			process.off("SIGTERM", onSignal);
			process.kill(process.pid, sig);
			return;
		}
		abort.abort(sig);
	};
	process.on("SIGINT", onSignal);
	process.on("SIGTERM", onSignal);
	try {
		return await runFailsOnBase(flags, cwd ?? process.cwd(), deps, abort.signal);
	} catch (error) {
		if (error instanceof EnvError || error instanceof NoMergeBaseError || error instanceof GitError) return fail2(error.message);
		return fail2(`crashed: ${error instanceof Error ? error.message : String(error)}`);
	} finally {
		process.off("SIGINT", onSignal);
		process.off("SIGTERM", onSignal);
	}
}
async function gatesFailsOnBaseHandler(flags) {
	const result = await executeFailsOnBase(flags, void 0, { warn: (message) => {
		this.process.stderr.write(message);
	} });
	if (result.stdout.length > 0) this.process.stdout.write(result.stdout);
	if (result.stderr.length > 0) this.process.stderr.write(result.stderr);
	this.process.exitCode = result.exitCode;
}

//#endregion
export { gatesFailsOnBaseHandler };