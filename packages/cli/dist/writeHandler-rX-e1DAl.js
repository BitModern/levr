import { client } from "./sdk-client-BkgFylWq.js";
import { connect } from "./connect-CL8WooSZ.js";
import { appendRuleTag, compareRuleBlock, computeRuleContentHash, formatRuleBlock, formatRuleItemText, formatRuleTag, parseRuleTags, scanListItems, shortRuleHash } from "./dist-COhZIcSv.js";
import { readFileSync } from "node:fs";
import * as path$1 from "node:path";
import { execFileSync } from "node:child_process";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";

//#region src/commands/rules/rules-api.ts
/** A block holding text filed as a pending version is `edited` to Levr. */
function placementStatusOf(status) {
	return status === "pending" || status === "rejected_version" ? "edited" : status;
}
/** Every backend route this CLI calls, with its method. */
const RULES_ROUTES = {
	ruleByKey: {
		method: "GET",
		url: "/v1/rule/by-key/{key}"
	},
	ruleById: {
		method: "GET",
		url: "/v1/rule/{id}"
	},
	ruleVersion: {
		method: "POST",
		url: "/v1/rules/{id}/versions"
	},
	knownHashes: {
		method: "GET",
		url: "/v1/rules/{id}/known-hashes"
	},
	placementsList: {
		method: "GET",
		url: "/v1/rules/placements"
	},
	placementsReport: {
		method: "POST",
		url: "/v1/rules/placements"
	}
};
/**
* Every rule status, as a record so the compiler checks the list is
* complete: a status added to the shared type fails to compile here.
*/
const RULE_STATUS = {
	proposed: true,
	active: true,
	retired: true,
	rejected: true,
	suspended: true
};
/** Every placement status: the server's (round 4 F-186). */
const PLACEMENT_STATUS = {
	in_sync: true,
	stale_version: true,
	edited: true,
	conflict: true,
	missing: true,
	orphaned: true,
	suspended: true
};
function isRuleStatus(value) {
	return typeof value === "string" && Object.hasOwn(RULE_STATUS, value);
}
function isPlacementStatus(value) {
	return typeof value === "string" && Object.hasOwn(PLACEMENT_STATUS, value);
}
const BEARER = [{
	scheme: "bearer",
	type: "http"
}];
/** An API failure the checker must not swallow. */
var RulesApiError = class extends Error {
	constructor(status, message) {
		super(message);
		this.status = status;
		this.name = "RulesApiError";
	}
};
function describe(status, error) {
	if (error && typeof error === "object") {
		const message = error.message;
		if (typeof message === "string") return `HTTP ${status}: ${message}`;
		if (Array.isArray(message)) return `HTTP ${status}: ${message.join("; ")}`;
	}
	return `HTTP ${status}`;
}
/**
* One rule, checked field by field, or null when the server's answer is not
* shaped like one (round 4 F-042): no field is ever defaulted, so a body
* without its status or version never reads as a rule.
*/
function toRule(raw) {
	if (!raw || typeof raw !== "object") return null;
	const r = raw;
	const nullableString = (v) => v === null || typeof v === "string";
	if (typeof r["id"] !== "string" || !isRuleStatus(r["status"]) || typeof r["version"] !== "number" || !Number.isSafeInteger(r["version"]) || typeof r["title"] !== "string" || typeof r["body"] !== "string" || !nullableString(r["identifier"] ?? null) || !nullableString(r["content_hash"] ?? null)) return null;
	return {
		id: r["id"],
		identifier: r["identifier"] ?? null,
		status: r["status"],
		version: r["version"],
		content_hash: r["content_hash"] ?? null,
		title: r["title"],
		body: r["body"]
	};
}
/**
* One stored placement, checked field by field, or null when the server's
* row is not shaped like one (round 3 F-056).
*/
function toPlacement(raw) {
	if (!raw || typeof raw !== "object") return null;
	const p = raw;
	const nullableString = (v) => v === null || typeof v === "string";
	if (typeof p["rule_id"] !== "string" || typeof p["rule_version"] !== "number" || !Number.isSafeInteger(p["rule_version"]) || typeof p["content_hash"] !== "string" || typeof p["file_path"] !== "string" || !isPlacementStatus(p["status"]) || !nullableString(p["repo_full_name"] ?? null) || !nullableString(p["last_checked_commit"] ?? null)) return null;
	return {
		rule_id: p["rule_id"],
		rule_version: p["rule_version"],
		content_hash: p["content_hash"],
		repo_full_name: p["repo_full_name"] ?? null,
		file_path: p["file_path"],
		status: p["status"],
		last_checked_commit: p["last_checked_commit"] ?? null
	};
}
function isKnownRuleHash(v) {
	if (!v || typeof v !== "object") return false;
	const k = v;
	if (typeof k["hash"] !== "string" || k["hash"] === "") return false;
	if (k["state"] === "accepted") return Number.isInteger(k["version"]);
	return (k["state"] === "pending" || k["state"] === "rejected") && Number.isInteger(k["base_version"]);
}
async function getRule(url, path$2) {
	const result = await client.get({
		url,
		path: path$2,
		security: BEARER
	});
	if (result.ok) {
		const rule = toRule(result.data);
		if (!rule) throw new RulesApiError(result.response.status, "reading a rule failed: the answer is not a rule");
		return rule;
	}
	if (result.response.status === 404) return null;
	throw new RulesApiError(result.response.status, `reading a rule failed: ${describe(result.response.status, result.error)}`);
}
function createRulesApi() {
	return {
		getRuleByKey(key) {
			const n = /^RULE-(\d+)$/i.exec(key.trim())?.[1];
			if (!n) return Promise.resolve(null);
			return getRule(RULES_ROUTES.ruleByKey.url, { key: n });
		},
		getRuleById(id) {
			return getRule(RULES_ROUTES.ruleById.url, { id });
		},
		async listPlacements(query) {
			const result = await client.get({
				url: RULES_ROUTES.placementsList.url,
				query,
				security: BEARER
			});
			if (!result.ok) throw new RulesApiError(result.response.status, `listing placements failed: ${describe(result.response.status, result.error)}`);
			const placements = result.data?.placements;
			if (!Array.isArray(placements)) throw new RulesApiError(result.response.status, "listing placements failed: the answer holds no placements list");
			return placements.map((raw, i) => {
				const placement = toPlacement(raw);
				if (!placement) throw new RulesApiError(result.response.status, `listing placements failed: placement ${i} is not a placement row`);
				return placement;
			});
		},
		async reportPlacements(report) {
			const result = await client.post({
				url: RULES_ROUTES.placementsReport.url,
				body: report,
				headers: { "Content-Type": "application/json" },
				security: BEARER
			});
			if (!result.ok) throw new RulesApiError(result.response.status, `reporting placements failed: ${describe(result.response.status, result.error)}`);
			const unknownKeys = result.data?.unknown_keys;
			if (!Array.isArray(unknownKeys) || !unknownKeys.every((k) => typeof k === "string")) throw new RulesApiError(result.response.status, "reporting placements failed: the answer holds no unknown_keys list");
			return { unknown_keys: unknownKeys };
		},
		async knownHashes(ruleId) {
			const result = await client.get({
				url: RULES_ROUTES.knownHashes.url,
				path: { id: ruleId },
				security: BEARER
			});
			if (!result.ok) {
				if (result.response.status === 404) return null;
				throw new RulesApiError(result.response.status, `reading a rule's known versions failed: ${describe(result.response.status, result.error)}`);
			}
			const hashes = result.data?.hashes;
			if (!Array.isArray(hashes)) throw new RulesApiError(result.response.status, "reading a rule's known versions failed: the answer has no hashes");
			return hashes.filter(isKnownRuleHash);
		},
		async proposeVersion(ruleId, content) {
			const result = await client.post({
				url: RULES_ROUTES.ruleVersion.url,
				path: { id: ruleId },
				body: content,
				headers: { "Content-Type": "application/json" },
				security: BEARER
			});
			if (!result.ok) throw new RulesApiError(result.response.status, `filing a pending version failed: ${describe(result.response.status, result.error)}`);
			const data = result.data ?? {};
			const outcome = data["outcome"];
			const identifier = data["decision_identifier"];
			return {
				outcome: outcome === "filed" || outcome === "open" || outcome === "rejected" ? outcome : null,
				decision_identifier: typeof identifier === "string" ? identifier : null
			};
		}
	};
}

//#endregion
//#region src/commands/rules/rules-git.ts
/**
* How long one git read may take (round 4 F-171): a slow or stuck git (a
* held index lock, a long `log -L` walk) fails soft instead of hanging the
* CLI until the CI job times out.
*/
const GIT_TIMEOUT_MS = 6e4;
/** `lastChange` is decorative (a note on a line): it gets a shorter one. */
const LAST_CHANGE_TIMEOUT_MS = 1e4;
function git(cwd, args, timeoutMs = GIT_TIMEOUT_MS) {
	try {
		return execFileSync("git", args, {
			cwd,
			encoding: "utf-8",
			stdio: [
				"ignore",
				"pipe",
				"ignore"
			],
			maxBuffer: 64 * 1024 * 1024,
			timeout: timeoutMs,
			killSignal: "SIGKILL"
		});
	} catch {
		return null;
	}
}
/** A full or abbreviated hex commit name (SHA-1 or SHA-256). */
function isCommitSha(value) {
	return /^[0-9a-f]{7,64}$/i.test(value);
}
/** owner/name from an origin URL (https, ssh or scp-like). */
function parseRepoFullName(url) {
	const match = /[/:]([^/:]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url.trim());
	return match ? `${match[1]}/${match[2]}` : null;
}
function createRulesGit(cwd) {
	return {
		root() {
			return git(cwd, ["rev-parse", "--show-toplevel"])?.trim() || null;
		},
		listMarkdown(path$2) {
			const out = git(cwd, [
				"ls-files",
				"-z",
				"--full-name",
				"--",
				...path$2 ? [path$2] : ["."]
			]);
			if (out === null) return null;
			return out.split("\0").filter((f) => f.length > 0 && f.toLowerCase().endsWith(".md"));
		},
		changedMarkdown(path$2) {
			const out = git(cwd, [
				"status",
				"--porcelain=v1",
				"-z",
				"--untracked-files=no",
				"--",
				...path$2 ? [path$2] : ["."]
			]);
			if (out === null) return null;
			const entries = out.split("\0");
			const changed = [];
			for (let i = 0; i < entries.length; i++) {
				const entry = entries[i];
				if (entry.length < 4) continue;
				const xy = entry.slice(0, 2);
				const paths = [entry.slice(3)];
				if (/[RC]/.test(xy)) paths.push(entries[++i] ?? "");
				for (const f of paths) if (f.toLowerCase().endsWith(".md")) changed.push(f);
			}
			return changed;
		},
		headCommit() {
			return git(cwd, ["rev-parse", "HEAD"])?.trim() || null;
		},
		currentRef() {
			return git(cwd, [
				"symbolic-ref",
				"-q",
				"HEAD"
			])?.trim() || null;
		},
		defaultBranch() {
			const ref = git(cwd, [
				"symbolic-ref",
				"-q",
				"refs/remotes/origin/HEAD"
			])?.trim();
			return ref ? ref.replace(/^refs\/remotes\/origin\//, "") : null;
		},
		isAncestor(ancestor, descendant) {
			if (!isCommitSha(ancestor) || !isCommitSha(descendant)) return null;
			for (const sha of [ancestor, descendant]) if (git(cwd, [
				"cat-file",
				"-e",
				`${sha}^{commit}`
			]) === null) return null;
			try {
				execFileSync("git", [
					"merge-base",
					"--is-ancestor",
					"--",
					ancestor,
					descendant
				], {
					cwd,
					stdio: "ignore",
					timeout: GIT_TIMEOUT_MS,
					killSignal: "SIGKILL"
				});
				return true;
			} catch (error) {
				return error.status === 1 ? false : null;
			}
		},
		lastChange(file, startLine, endLine) {
			const line = git(cwd, [
				"log",
				"-1",
				"--format=%H%x09%an <%ae>",
				"-s",
				`-L${startLine},${endLine}:${file}`
			], LAST_CHANGE_TIMEOUT_MS)?.split("\n").find((l) => l.includes("	"));
			if (!line) return null;
			const [commit, author] = line.split("	");
			return commit && author ? {
				commit,
				author
			} : null;
		},
		repoFullName() {
			const url = git(cwd, [
				"remote",
				"get-url",
				"origin"
			]);
			return url ? parseRepoFullName(url) : null;
		}
	};
}
/**
* A RulesGit whose commands all run at the repository root (ENG-15233), so
* pathspecs and the paths it returns are root-relative wherever the command
* was started. Outside a repository it runs in `cwd`, and its reads fail.
*/
function createRulesGitAtRoot(cwd) {
	return createRulesGit(createRulesGit(cwd).root() ?? cwd);
}
/**
* The checked-out ref and the repository's default branch (D9.3). In CI,
* `GITHUB_REF` and the event payload's `repository.default_branch`; locally,
* `git symbolic-ref HEAD` and `refs/remotes/origin/HEAD`.
*/
function resolvePublishRef(env, rulesGit) {
	let defaultBranch = null;
	if (env["GITHUB_EVENT_PATH"]) try {
		const branch = JSON.parse(readFileSync(env["GITHUB_EVENT_PATH"], "utf-8")).repository?.default_branch;
		if (typeof branch === "string" && branch) defaultBranch = branch;
	} catch {
		defaultBranch = null;
	}
	return {
		ref: env["GITHUB_REF"] || rulesGit.currentRef(),
		defaultBranch: defaultBranch ?? rulesGit.defaultBranch()
	};
}
const PUBLISH_DEFAULT_BRANCH_ONLY = "PUBLISH_DEFAULT_BRANCH_ONLY";
/**
* Whether `--publish` may run here (D9.3). Fails closed: an unknown ref or
* default branch refuses. When it may, `ref` is the checked ref itself, so a
* caller publishes exactly the value this guard checked, typed as a string
* (round 3 F-106, F-172).
*/
function publishTarget(where) {
	if (where.ref && where.defaultBranch && where.ref === `refs/heads/${where.defaultBranch}`) return {
		ok: true,
		ref: where.ref
	};
	return {
		ok: false,
		refusal: refusalMessage(where)
	};
}
function refusalMessage(where) {
	return `${PUBLISH_DEFAULT_BRANCH_ONLY}: --publish writes to Levr only from the default branch (checked out: ${where.ref ?? "unknown"}, default: ${where.defaultBranch ? `refs/heads/${where.defaultBranch}` : "unknown"}). Run without --publish to compare and report.`;
}

//#endregion
//#region src/commands/rules/writeHandler.ts
const WRITABLE_STATUSES = new Set(["active", "proposed"]);
function refuse(message, exitCode = 1) {
	return {
		exitCode,
		stdout: "",
		stderr: `rules write: ${message}; the file was not changed\n`
	};
}
/**
* The ATX headings of `lines`, outside fenced code: a `# comment` line in a
* fenced shell block is code, not a heading (round 3 F-210).
*/
function headingsOf(lines) {
	const headings = [];
	let fence = null;
	lines.forEach((raw, index) => {
		const line = raw.replace(/\r$/, "");
		if (fence) {
			if ((/* @__PURE__ */ new RegExp(`^ {0,3}${fence[0] === "`" ? "`" : "~"}{${fence.length},}\\s*$`)).test(line)) fence = null;
			return;
		}
		const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
		if (open) {
			fence = open[1];
			return;
		}
		const heading = /^ {0,3}(#{1,6})(?:\s+(.*?))?\s*$/.exec(line);
		if (heading) headings.push({
			index,
			level: heading[1].length,
			text: (heading[2] ?? "").replace(/\s+#+$/, "").trim()
		});
	});
	return headings;
}
/** At most this many headings are listed when none is close. */
const MAX_LISTED_HEADINGS = 8;
/**
* Why --section matched nothing, for the refusal: the headings that are
* close (a case or punctuation difference, or one name containing the
* other), else the file's headings, then how to add a new one.
*/
function headingHint(text, section) {
	const want = normaliseHeading(section.replace(/^#+\s*/, ""));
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
		const name = section.trim().replace(/^#+\s*/, "");
		const want = name.toLowerCase();
		const headings = headingsOf(lines);
		const at = headings.findIndex((hd) => hd.text.toLowerCase() === want);
		const heading = headings[at];
		if (!heading) {
			if (!createSection || name === "") return null;
			const trimmed$1 = text.replace(/\n*$/, "");
			const head = `## ${name}\n\n${block}\n`;
			return trimmed$1 ? `${trimmed$1}\n\n${head}` : head;
		}
		const headingIndex = heading.index;
		const headingLine = headingIndex + 1;
		const after = headings.slice(at + 1).find((hd) => hd.level <= heading.level);
		const nextHeading = after ? after.index + 1 : lines.length + 1;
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
export { createRulesApi, createRulesGitAtRoot, executeWrite, headingHint, placementStatusOf, publishTarget, resolvePublishRef, rulesWriteHandler, suspensionNotice, writeFileAtomic };