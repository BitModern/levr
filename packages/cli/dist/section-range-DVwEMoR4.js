import { client } from "./sdk-client-VxrhoBR-.js";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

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
async function getRule(url, path) {
	const result = await client.get({
		url,
		path,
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
		listMarkdown(path) {
			const out = git(cwd, [
				"ls-files",
				"-z",
				"--full-name",
				"--",
				...path ? [path] : ["."]
			]);
			if (out === null) return null;
			return out.split("\0").filter((f) => f.length > 0 && f.toLowerCase().endsWith(".md"));
		},
		changedMarkdown(path) {
			const out = git(cwd, [
				"status",
				"--porcelain=v1",
				"-z",
				"--untracked-files=no",
				"--",
				...path ? [path] : ["."]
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
		remoteBranchCommit(branch) {
			if (!/^[A-Za-z0-9._/-]+$/.test(branch) || branch.startsWith("-")) return null;
			return git(cwd, [
				"rev-parse",
				"--verify",
				"--quiet",
				`refs/remotes/origin/${branch}^{commit}`
			])?.trim() || null;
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
	const inActions = env["GITHUB_ACTIONS"] === "true";
	let defaultBranch = null;
	if (inActions && env["GITHUB_EVENT_PATH"]) try {
		const branch = JSON.parse(readFileSync(env["GITHUB_EVENT_PATH"], "utf-8")).repository?.default_branch;
		if (typeof branch === "string" && branch) defaultBranch = branch;
	} catch {
		defaultBranch = null;
	}
	return {
		ref: inActions && env["GITHUB_REF"] || rulesGit.currentRef(),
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
//#region src/commands/rules/section-range.ts
/**
* The ATX headings of `lines`, outside fenced code: a `# comment` line in a
* fenced shell block is code, not a heading (round 3 F-210). A fence closes
* only on a bare run of its own character at least as long as the opening
* one: a line such as "```ts" inside a fence is code, never its close.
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
		const open = /^ {0,3}(?:(`{3,})[^`]*$|(~{3,}))/.exec(line);
		if (open) {
			fence = open[1] ?? open[2];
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
/** A `--section` value as a heading text: trimmed, any leading `#`s dropped. */
function sectionName(section) {
	return section.trim().replace(/^#+\s*/, "");
}
/**
* The section under `section` (matched case-insensitively, a leading `#` run
* ignored): from its heading to the next heading of the same or a higher
* level (its subsections are part of it), headings in fenced code not
* counted. Null when no heading matches.
*/
function sectionRange(text, section) {
	const want = sectionName(section).toLowerCase();
	if (want === "") return null;
	const lines = text.split("\n");
	const headings = headingsOf(lines);
	const at = headings.findIndex((hd) => hd.text.toLowerCase() === want);
	const heading = headings[at];
	if (!heading) return null;
	const next = headings.slice(at + 1).find((hd) => hd.level <= heading.level);
	const endLine = next ? next.index : lines.length;
	const offsetOf = (line) => lines.slice(0, line).reduce((sum, l) => sum + l.length + 1, 0);
	return {
		heading,
		endLine,
		start: offsetOf(heading.index),
		end: next ? offsetOf(next.index) : text.length
	};
}

//#endregion
export { RULES_ROUTES, createRulesApi, createRulesGitAtRoot, headingsOf, placementStatusOf, publishTarget, resolvePublishRef, sectionName, sectionRange };