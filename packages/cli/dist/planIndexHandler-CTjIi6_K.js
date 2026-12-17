import "./verification-technique-BdGhHQpT.js";
import { parseGateFile, writeFileAtomic } from "./gate-file-io-DVX5cL1Q.js";
import { listBundleDeliverables, renderPlanIndex } from "./plan-bundle-B6ELVnAp.js";
import { lstatSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

//#region src/commands/plan/planIndexHandler.ts
function errorMessage(error) {
	return error instanceof Error ? error.message : String(error);
}
function isInside(root, target) {
	const rel = path.relative(root, target);
	return rel === "" || !rel.startsWith("..") && !path.isAbsolute(rel);
}
function exists(p) {
	try {
		lstatSync(p);
		return true;
	} catch {
		return false;
	}
}
/**
* Check one output against the bundle's real root. Returns the output, or
* a refusal message.
*/
function containOutput(bundleReal, rel) {
	const lexical = path.join(bundleReal, ...rel.split("/"));
	const dir = path.dirname(lexical);
	const name = path.basename(lexical);
	let dirReal = null;
	if (exists(dir)) {
		try {
			dirReal = realpathSync(dir);
		} catch {
			return `${path.dirname(rel)}/ is a dangling symlink and is refused`;
		}
		if (!isInside(bundleReal, dirReal)) return `${path.dirname(rel)}/ resolves to ${dirReal}, outside the plan bundle ${bundleReal}; nothing was written`;
		if (!statSync(dirReal).isDirectory()) return `${path.dirname(rel)} is not a directory`;
		const target = path.join(dirReal, name);
		if (exists(target)) {
			let targetReal;
			try {
				targetReal = realpathSync(target);
			} catch {
				return `${rel} is a dangling symlink and is refused`;
			}
			if (!isInside(bundleReal, targetReal)) return `${rel} resolves to ${targetReal}, outside the plan bundle ${bundleReal}; nothing was written`;
			if (!statSync(targetReal).isFile()) return `${rel} is not a regular file`;
		}
	}
	return {
		rel,
		dirReal,
		dir,
		name
	};
}
function readIfPresent(file) {
	try {
		return readFileSync(file, "utf8");
	} catch {
		return null;
	}
}
function planIndex(flags, dir) {
	const out = (s) => this.process.stdout.write(`${s}\n`);
	const err = (s) => this.process.stderr.write(`${s}\n`);
	const fail = (s) => {
		err(`error ${s}`);
		this.process.exitCode = 1;
	};
	let bundleReal;
	try {
		bundleReal = realpathSync(dir);
		if (!statSync(bundleReal).isDirectory()) throw new Error("not a directory");
	} catch (error) {
		fail(`${dir} is not a plan bundle directory (${errorMessage(error)})`);
		return;
	}
	const outputs = [];
	for (const rel of ["index.md", "deliverables/index.md"]) {
		const contained = containOutput(bundleReal, rel);
		if (typeof contained === "string") {
			fail(contained);
			return;
		}
		outputs.push(contained);
	}
	runIndex.call(this, flags, bundleReal, outputs, {
		out,
		err,
		fail
	});
}
function runIndex(flags, bundleReal, outputs, io) {
	let rendered;
	let deliverables;
	try {
		rendered = renderPlanIndex(bundleReal);
		deliverables = listBundleDeliverables(bundleReal);
	} catch (error) {
		io.fail(errorMessage(error));
		return;
	}
	for (const w of rendered.warnings) io.err(`warning ${w}`);
	const texts = [rendered.root, rendered.deliverables];
	if (flags.check) {
		let drift = false;
		outputs.forEach((o, i) => {
			const onDisk = o.dirReal ? readIfPresent(path.join(o.dirReal, o.name)) : null;
			if (onDisk === null) {
				drift = true;
				io.err(`${o.rel} is missing; run levr plan index`);
			} else if (onDisk !== texts[i]) {
				drift = true;
				io.err(`${o.rel} is stale; run levr plan index`);
			}
		});
		for (const d of deliverables) {
			const declared = d.frontmatter["x-levr-issue"];
			if (d.gateFile === null) continue;
			if (!d.gateFile.exists) {
				drift = true;
				io.err(`${d.id}: x-levr-gates in ${d.relativePath} names ${d.gateFile.path}, which does not exist`);
				continue;
			}
			if (declared === void 0) continue;
			const gateText = readIfPresent(d.gateFile.path);
			if (gateText === null) {
				drift = true;
				io.err(`${d.id}: its gate file ${d.gateFile.path} cannot be read`);
				continue;
			}
			const parsed = parseGateFile(gateText);
			if (!parsed.ok) {
				drift = true;
				for (const e of parsed.errors) io.err(`${d.gateFile.path}:${e.line}:${e.column} ${e.message}`);
				continue;
			}
			const fileIssue = parsed.file.issue;
			if (fileIssue === void 0) {
				drift = true;
				io.err(`${d.id}: ${path.basename(d.gateFile.path)} has no issue while ${d.relativePath} declares x-levr-issue ${declared}; run levr gates set-issue`);
			} else if (fileIssue !== declared) {
				drift = true;
				io.err(`${d.id}: x-levr-issue ${declared} in ${d.relativePath} differs from issue ${fileIssue} in ${path.basename(d.gateFile.path)}`);
			}
		}
		if (drift) {
			this.process.exitCode = 1;
			return;
		}
		io.out("plan index is up to date");
		this.process.exitCode = 0;
		return;
	}
	for (const [i, o] of outputs.entries()) {
		const text = texts[i] ?? "";
		let dirReal = o.dirReal;
		try {
			if (dirReal === null) {
				mkdirSync(o.dir);
				dirReal = realpathSync(o.dir);
				if (!isInside(bundleReal, dirReal)) {
					io.fail(`${o.rel}: its directory resolves outside the plan bundle`);
					return;
				}
			}
			const target = path.join(dirReal, o.name);
			if (readIfPresent(target) === text) {
				io.out(`${o.rel} unchanged`);
				continue;
			}
			writeFileAtomic(target, text);
			io.out(`wrote ${o.rel}`);
		} catch (error) {
			io.fail(`${o.rel}: not written (${errorMessage(error)})`);
			return;
		}
	}
	this.process.exitCode = 0;
}

//#endregion
export { planIndex };