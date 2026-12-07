import { connect } from "./connect-3uctBr2h.js";
import { appendRuleTag, compareRuleBlock, computeRuleContentHash, formatRuleBlock, formatRuleItemText, formatRuleTag, parseRuleTags, scanListItems, shortRuleHash } from "./dist-TcQWIRxq.js";
import { createRulesApi, createRulesGitAtRoot, headingsOf, sectionName, sectionRange } from "./section-range-C4jSoibt.js";
import * as path$1 from "node:path";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";

//#region src/commands/rules/writeHandler.ts
const WRITABLE_STATUSES = new Set(["active", "proposed"]);
function refuse(message, exitCode = 1) {
	return {
		exitCode,
		stdout: "",
		stderr: `rules write: ${message}; the file was not changed\n`
	};
}
/** At most this many headings are listed when none is close. */
const MAX_LISTED_HEADINGS = 8;
/**
* Why --section matched nothing, for the refusal: the headings that are
* close (a case or punctuation difference, or one name containing the
* other), else the file's headings, then how to add a new one.
*/
function headingHint(text, section) {
	const want = normaliseHeading(sectionName(section));
	const headings = headingsOf(text.split("\n")).map((hd) => hd.text);
	const close = headings.filter((h) => {
		const have = normaliseHeading(h);
		return want !== "" && have !== "" && (have === want || have.includes(want) || want.includes(have));
	});
	const quote = (h) => `"${h}"`;
	const create = "; or pass --create-section to add it";
	if (close.length > 0) return `; did you mean ${close.map(quote).join(" or ")}?${create.replace("; or", " Or")}`;
	if (headings.length === 0) return `; the file has no headings${create}`;
	return `; its headings are ${headings.slice(0, MAX_LISTED_HEADINGS).map(quote).join(", ")}${headings.length > MAX_LISTED_HEADINGS ? ` and ${headings.length - MAX_LISTED_HEADINGS} more` : ""}${create}`;
}
function normaliseHeading(h) {
	return h.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}
/**
* Where a new block goes: after the last top-level item of `section`, or at
* the end. The section runs from its heading to the next heading of the same
* or a higher level (its subsections are part of it), and headings inside
* fenced code are not headings (round 3 F-210).
*/
function insertBlock(text, block, section, createSection = false) {
	if (section) {
		const lines = text.split("\n");
		const name = sectionName(section);
		const range = sectionRange(text, section);
		if (!range) {
			if (!createSection || name === "") return null;
			const trimmed$1 = text.replace(/\n*$/, "");
			const head = `## ${name}\n\n${block}\n`;
			return trimmed$1 ? `${trimmed$1}\n\n${head}` : head;
		}
		const headingIndex = range.heading.index;
		const headingLine = headingIndex + 1;
		const nextHeading = range.endLine + 1;
		const items = scanListItems(text).filter((it) => it.line > headingLine && it.line < nextHeading && it.indent === "");
		const last = items[items.length - 1];
		if (last) return `${text.slice(0, last.end)}\n${block}${text.slice(last.end)}`;
		const headingEnd = lines.slice(0, headingIndex + 1).join("\n").length;
		return `${text.slice(0, headingEnd)}\n\n${block}\n${text.slice(headingEnd)}`;
	}
	const trimmed = text.replace(/\n*$/, "");
	return trimmed ? `${trimmed}\n\n${block}\n` : `${block}\n`;
}
/**
* The fixed one-line notice a suspended rule's item text is replaced by
* (D3.4). The state lives in the tag's `suspended` marker, never in this
* text: the checker skips the grammar for a marked block and never reads it.
*/
function suspensionNotice(key, version) {
	return `Suspended in Levr: ${key} v${version}; do not apply.`;
}
function toFormattable(rule, key, evidence) {
	return {
		key,
		version: rule.version,
		content_hash: rule.content_hash,
		title: rule.title,
		body: rule.body,
		evidence
	};
}
/** The whole command minus process I/O, so tests can drive it. */
async function executeWrite(keyArg, flags, deps) {
	const key = keyArg.trim().toUpperCase();
	if (!/^RULE-\d+$/.test(key)) return refuse(`"${keyArg}" is not a RULE-n key`, 2);
	if (flags.publish) return refuse("--publish records a placement only for committed files; commit the write, then run `levr rules check --publish` on the default branch", 2);
	if (flags["create-section"] && !flags.section?.trim()) return refuse("--create-section needs --section <heading>", 2);
	if (!flags.file.toLowerCase().endsWith(".md")) return refuse(`${flags.file} is not an md file; levr rules check scans only tracked .md files`);
	const abs = path$1.resolve(deps.cwd, flags.file);
	const root = deps.git.root();
	if (!root) return refuse("not inside a git repository", 2);
	const rel = path$1.relative(root, abs);
	if (rel === ".." || rel.startsWith(`..${path$1.sep}`) || path$1.isAbsolute(rel)) return refuse(`${flags.file} is outside the repository`);
	const filePath = rel.split(path$1.sep).join("/");
	let text;
	try {
		text = await deps.readFile(abs);
	} catch (error) {
		return refuse(`cannot read ${flags.file}: ${error instanceof Error ? error.message : String(error)}`);
	}
	const scan = parseRuleTags(text);
	if (scan.malformed.length > 0) {
		const first = scan.malformed[0];
		return refuse(`${flags.file} has ${scan.malformed.length} malformed rule tag(s) (line ${first?.line}: ${first?.reason})`);
	}
	const api = await deps.connect();
	if (!api) return refuse("could not connect to Levr", 2);
	let remote;
	try {
		remote = await api.getRuleByKey(key);
	} catch (error) {
		return refuse(error instanceof Error ? error.message : String(error), 2);
	}
	if (!remote) return refuse(`unknown_key: ${key} is not a rule in this workspace`);
	if (!remote.content_hash) return refuse(`${key} has no content hash in Levr`, 2);
	const rule = {
		...remote,
		content_hash: remote.content_hash
	};
	const block = scan.blocks.find((b) => b.key === key);
	let next;
	let action;
	let placementStatus = "in_sync";
	let placementVersion = rule.version;
	let placementHash = shortRuleHash(rule.content_hash);
	if (block) {
		let known;
		try {
			known = await api.knownHashes(rule.id);
		} catch (error) {
			return refuse(error instanceof Error ? error.message : String(error), 2);
		}
		let result = compareRuleBlock({
			tagVersion: block.version,
			tagHash: block.tagHash,
			fileHash: block.title === null || block.body === null ? null : deps.hash(block.title, block.body),
			suspended: block.suspended
		}, {
			...rule,
			known: known ?? void 0
		});
		const forced = flags.force === true && (result.status === "edited" || result.status === "conflict");
		if (forced) result = {
			status: result.status,
			action: "rewrite"
		};
		const filed = (known ?? []).find((k) => k.state !== "accepted" && shortRuleHash(k.hash) === shortRuleHash(block.tagHash));
		const filedRef = filed && filed.state !== "accepted" && filed.decision_identifier ? ` ${filed.decision_identifier}` : "";
		if (result.action === "none") {
			const why$1 = result.status === "pending" ? `; its text waits for a person as pending version${filedRef}, nothing to write` : "; nothing to write";
			return {
				exitCode: 0,
				stdout: `${result.status} ${flags.file}:${block.item.line} ${key} v${rule.version}${why$1}\n`,
				stderr: ""
			};
		}
		const continuation = " ".repeat(block.item.contentIndent);
		const nested = block.nestedBlocks.map((n) => text.slice(n.start, n.end)).join("\n");
		const withNested = (itemText) => nested ? `${itemText}\n${nested}` : itemText;
		if (result.status === "suspended" && result.action === "rewrite") {
			const tag = formatRuleTag({
				key,
				version: block.version,
				hash: block.tagHash,
				suspended: true
			});
			const notice = suspensionNotice(key, block.version);
			const noticeText = block.evidence ? `${notice} ${block.evidence}` : notice;
			next = `${text.slice(0, block.textStart)}${appendRuleTag(withNested(noticeText), tag, continuation)}${text.slice(block.tagEnd)}`;
			action = "suspended";
			placementStatus = "suspended";
			placementVersion = block.version;
			placementHash = shortRuleHash(block.tagHash);
		} else if (result.action === "refresh_tag") {
			const tag = formatRuleTag({
				key,
				version: rule.version,
				hash: rule.content_hash
			});
			next = text.slice(0, block.tagStart) + tag + text.slice(block.tagEnd);
			action = "tag refreshed";
		} else if (result.action === "rewrite") {
			const itemText = formatRuleItemText(toFormattable(rule, key, block.evidence), continuation);
			const tag = formatRuleTag({
				key,
				version: rule.version,
				hash: rule.content_hash
			});
			next = `${text.slice(0, block.textStart)}${appendRuleTag(withNested(itemText), tag, continuation)}${text.slice(block.tagEnd)}`;
			action = result.status === "rejected_version" ? `reverted to Levr's v${rule.version} (the filed version${filedRef} was rejected${filed && filed.state === "rejected" && filed.reason ? `: ${filed.reason}` : ""})` : forced ? `overwritten with Levr's v${rule.version} (--force)` : "rewritten";
		} else {
			const remedy = result.status === "edited" ? " (run `levr rules check --propose` to file it as a pending version, or pass --force to take Levr's text)" : result.status === "conflict" ? " (both the file and Levr changed: run `levr rules check --propose` to file the file's text against Levr's current version, or pass --force to take Levr's text)" : "";
			return refuse(`${key} at ${flags.file}:${block.item.line} is ${result.status}${remedy}`);
		}
	} else {
		if (!WRITABLE_STATUSES.has(rule.status)) return refuse(`${key} is ${rule.status} in Levr; only an active or proposed rule is written`);
		const inserted = insertBlock(text, formatRuleBlock(toFormattable(rule, key, null)), flags.section, flags["create-section"] === true);
		if (inserted === null) return refuse(`no heading "${flags.section}" in ${flags.file}${headingHint(text, flags.section ?? "")}`);
		next = inserted;
		action = "inserted";
	}
	const reread = parseRuleTags(next);
	const written = reread.blocks.find((b) => b.key === key);
	const kept = new Set(reread.blocks.map((b) => b.key));
	const before = new Set(scan.blocks.map((b) => b.key));
	const lost = scan.blocks.filter((b) => !kept.has(b.key)).map((b) => b.key);
	const added = reread.blocks.map((b) => b.key).filter((k) => k !== key && !before.has(k));
	const wantSuspended = placementStatus === "suspended";
	const mismatch = !written ? `${key} would not parse back` : written.version !== placementVersion || written.suspended !== wantSuspended || written.tagHash !== placementHash ? `${key} would not parse back with the tag just written` : !wantSuspended && (written.title === null || written.body === null || shortRuleHash(deps.hash(written.title, written.body)) !== placementHash) ? `${key} would parse back to text whose hash is not the one in its tag` : null;
	const why = reread.malformed[0]?.reason ?? (lost.length > 0 ? `${lost.join(", ")} would be lost` : added.length > 0 ? `${added.join(", ")} would appear` : mismatch);
	if (why !== null) return refuse(`the rewritten ${flags.file} would not parse cleanly (${why})`, 2);
	try {
		await deps.writeFile(abs, next);
	} catch (error) {
		return refuse(`writing ${flags.file} failed: ${error instanceof Error ? error.message : String(error)}`);
	}
	return {
		exitCode: 0,
		stdout: `${action} ${flags.file} ${key} v${placementVersion}\nplacement to publish from the default branch: ${filePath} ${key} v${placementVersion} ${placementHash} (commit, then run \`levr rules check --publish\` there)
`,
		stderr: ""
	};
}
/**
* Replace `p` with `text` atomically (round 4 F-172): write a temporary file
* beside it and rename it over the original, so a failed or interrupted
* write never leaves the original truncated.
*/
async function writeFileAtomic(p, text) {
	const tmp = `${p}.levr-${process.pid}.tmp`;
	try {
		await writeFile(tmp, text, "utf-8");
		await rename(tmp, p);
	} catch (error) {
		await unlink(tmp).catch(() => void 0);
		throw error;
	}
}
async function rulesWriteHandler(flags, key) {
	const cwd = this.process.cwd();
	const result = await executeWrite(key, flags, {
		cwd,
		env: this.process.env,
		git: createRulesGitAtRoot(cwd),
		readFile: (p) => readFile(p, "utf-8"),
		writeFile: writeFileAtomic,
		connect: async () => await connect(this, flags["workspace-id"]) ? createRulesApi() : null,
		hash: computeRuleContentHash
	});
	if (result.stdout) this.process.stdout.write(result.stdout);
	if (result.stderr) this.process.stderr.write(result.stderr);
	this.process.exitCode = result.exitCode;
}

//#endregion
export { executeWrite, headingHint, rulesWriteHandler, suspensionNotice, writeFileAtomic };