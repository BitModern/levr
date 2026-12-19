import "./gate-op-Dq1Xue2z.js";
import "./package-D-DmYqP4.js";
import "./dist-B7I1oxhj.js";
import "./sdk-client-DrK0Ebw4.js";
import "./token-refresh-DW_zuWTM.js";
import "./env-uauulv-y.js";
import "./resolve-token-BKpg5Cdj.js";
import "./workspace-store-jCQFiXsz.js";
import "./resolve-workspace-F444ppYc.js";
import "./dist-Cq3RR4n9.js";
import { connect } from "./connect-CJHoHRFF.js";
import { compareRuleBlock, computeRuleContentHash, formatRuleTag, isSafePlacementPath, parseRuleTags, shortRuleHash } from "./dist-qV8rnkbi.js";
import "./verification-technique-DOPuO-wU.js";
import { createRulesApi, createRulesGitAtRoot, placementStatusOf, publishTarget, resolvePublishRef } from "./section-range-vlJRL2CN.js";
import { writeFileAtomic } from "./writeHandler-D8C_Plcn.js";
import * as path$1 from "node:path";
import { readFile } from "node:fs/promises";

//#region src/commands/rules/checkHandler.ts
/**
* Statuses that fail a run without --report. `suspended` is not one: the
* block is correct for a suspended rule, or `levr rules write` fixes it.
*/
const FAILING = new Set([
	"malformed",
	"unknown_key",
	"stale_version",
	"edited",
	"conflict",
	"missing",
	"orphaned"
]);
function formatLine(l) {
	const where = l.line > 0 ? `${l.file}:${l.line}` : l.file;
	const key = l.key ? ` ${l.key}` : "";
	const note = l.note ? `  ${l.note}` : "";
	return `${l.status.padEnd(20)} ${where}${key}${note}`;
}
/** How many rule reads run at once (round 3 F-122). */
const READ_CONCURRENCY = 8;
/** `fn` over `items`, at most `limit` at a time, results in input order. */
async function mapLimit(items, limit, fn) {
	const out = new Array(items.length);
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const i = next;
			next += 1;
			out[i] = await fn(items[i]);
		}
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
	return out;
}
/** A repo-relative path under `scope` (a file or a directory). */
function underScope(file, scope) {
	if (!scope) return true;
	return file === scope || file.startsWith(scope.endsWith("/") ? scope : `${scope}/`);
}
/** The whole command minus process I/O, so tests can drive it. */
async function executeCheck(flags, target, deps) {
	const lines = [];
	const stderr = [];
	const published = [];
	const proposed = [];
	const done = (exitCode) => {
		const failing = lines.some((l) => flags.report ? l.status === "malformed" : FAILING.has(l.status));
		const code = exitCode !== 0 ? exitCode : failing ? 1 : 0;
		const counts = /* @__PURE__ */ new Map();
		for (const l of lines) counts.set(l.status, (counts.get(l.status) ?? 0) + 1);
		const summary = [...counts].map(([s, n]) => `${n} ${s}`).join(", ");
		return {
			exitCode: code,
			lines,
			stdout: exitCode !== 0 && lines.length === 0 && stderr.length > 0 ? "" : lines.map(formatLine).join("\n") + (lines.length ? "\n" : "") + `rules check: ${summary || "no rule tags found"}${flags.publish || flags.propose ? "" : " (read-only)"}\n`,
			stderr: stderr.map((s) => `rules check: ${s}\n`).join(""),
			published,
			proposed
		};
	};
	if (flags.publish && flags["no-remote"]) {
		stderr.push("--publish needs Levr; it cannot be combined with --no-remote");
		return done(2);
	}
	if (flags.propose && flags["no-remote"]) {
		stderr.push("--propose needs Levr; it cannot be combined with --no-remote");
		return done(2);
	}
	let publishTargetRef = null;
	if (flags.publish) {
		const target$1 = publishTarget(resolvePublishRef(deps.env, deps.git));
		if (!target$1.ok) {
			stderr.push(target$1.refusal);
			return done(1);
		}
		publishTargetRef = target$1.ref;
	}
	const root = deps.git.root();
	if (!root) {
		stderr.push("not inside a git repository");
		return done(2);
	}
	let scope = null;
	if (target) {
		const rel = path$1.relative(root, path$1.resolve(deps.cwd, target));
		if (rel === ".." || rel.startsWith(`..${path$1.sep}`) || path$1.isAbsolute(rel)) {
			stderr.push(`${target} is outside the repository`);
			return done(2);
		}
		scope = rel === "" ? null : rel.split(path$1.sep).join("/");
	}
	let publishAt = null;
	if (publishTargetRef !== null) {
		const head = deps.git.headCommit();
		if (!head) {
			stderr.push("cannot read HEAD; --publish records the commit it checked");
			return done(2);
		}
		const ciSha = deps.env["GITHUB_SHA"];
		if (ciSha && ciSha !== head) {
			stderr.push(`GITHUB_SHA ${ciSha.slice(0, 12)} is not the checked-out commit ${head.slice(0, 12)}; --publish records only the commit whose files it read`);
			return done(2);
		}
		const dirty = deps.git.changedMarkdown(scope ?? void 0);
		if (dirty === null) {
			stderr.push("cannot tell whether tracked md files differ from HEAD (git status failed); nothing was checked or reported");
			return done(2);
		}
		if (dirty.length > 0) {
			stderr.push(`--publish needs the tracked md files to match HEAD (${head.slice(0, 12)}); these differ: ${dirty.join(", ")}. Commit or stash them, or run without --publish.`);
			return done(2);
		}
		if (deps.env["GITHUB_ACTIONS"] !== "true") {
			const branch = publishTargetRef.replace(/^refs\/heads\//, "");
			const tip = deps.git.remoteBranchCommit(branch);
			if (!tip) {
				stderr.push(`cannot read origin/${branch}; --publish outside CI records only a commit the remote has`);
				return done(2);
			}
			if (tip !== head && deps.git.isAncestor(head, tip) !== true) {
				stderr.push(`HEAD ${head.slice(0, 12)} is not on origin/${branch}; push it first, or run without --publish`);
				return done(2);
			}
		}
		publishAt = {
			ref: publishTargetRef,
			head
		};
	}
	const found = [];
	const files = deps.git.listMarkdown(scope ?? void 0);
	if (files === null) {
		stderr.push("cannot list tracked files (git ls-files failed); nothing was checked or reported");
		return done(2);
	}
	const unscanned = /* @__PURE__ */ new Set();
	for (const file of files) {
		let text;
		try {
			text = await deps.readFile(path$1.join(root, file));
		} catch (error) {
			unscanned.add(file);
			lines.push({
				status: "malformed",
				file,
				line: 0,
				note: `cannot read: ${error instanceof Error ? error.message : String(error)}`
			});
			continue;
		}
		const scan = parseRuleTags(text);
		if (scan.malformed.length > 0) unscanned.add(file);
		for (const m of scan.malformed) lines.push({
			status: "malformed",
			file,
			line: m.line,
			note: m.reason
		});
		for (const u of scan.untagged) lines.push({
			status: "untagged_candidate",
			file,
			line: u.line,
			note: u.text
		});
		if (scan.blocks.length > 0 && !isSafePlacementPath(file)) {
			unscanned.add(file);
			for (const b of scan.blocks) lines.push({
				status: "malformed",
				file,
				line: b.item.line,
				key: b.key,
				note: "path is not a plain placement path (letters, digits, '.', '_', '-', '/')"
			});
			continue;
		}
		for (const block of scan.blocks) found.push({
			file,
			block
		});
	}
	if (flags["no-remote"]) {
		for (const f of found) lines.push({
			status: "in_sync",
			file: f.file,
			line: f.block.item.line,
			key: f.block.key,
			note: "syntax only (--no-remote)"
		});
		return done(0);
	}
	const api = await deps.connect();
	if (!api) {
		stderr.push("could not connect to Levr (use --no-remote to check tag syntax only)");
		return done(2);
	}
	try {
		const keys = [...new Set(found.map((f) => f.block.key))];
		const fetched = await mapLimit(keys, READ_CONCURRENCY, (key) => api.getRuleByKey(key));
		const rules = new Map(keys.map((key, i) => [key, fetched[i] ?? null]));
		const ruleIds = [...new Set([...rules.values()].filter((r) => r !== null).map((r) => r.id))];
		const knownFetched = await mapLimit(ruleIds, READ_CONCURRENCY, (id) => api.knownHashes(id));
		const knownBy = new Map(ruleIds.map((id, i) => [id, knownFetched[i] ?? null]));
		const compared = [];
		for (const f of found) {
			const rule = rules.get(f.block.key) ?? null;
			if (!rule) {
				lines.push({
					status: "unknown_key",
					file: f.file,
					line: f.block.item.line,
					key: f.block.key
				});
				continue;
			}
			const b = f.block;
			const result = compareRuleBlock({
				tagVersion: b.version,
				tagHash: b.tagHash,
				fileHash: b.title === null || b.body === null ? null : deps.hash(b.title, b.body),
				suspended: b.suspended
			}, {
				...rule,
				known: knownBy.get(rule.id) ?? void 0
			});
			compared.push({
				file: f.file,
				line: b.item.line,
				key: b.key,
				rule,
				block: b,
				propose: result.action === "propose_version" || publishAt === null && flags.propose === true && result.status === "conflict" && rule.status === "active",
				shown: result.status,
				item: {
					key: b.key,
					file_path: f.file,
					status: placementStatusOf(result.status),
					rule_version: b.version,
					content_hash: b.tagHash,
					notice: b.suspended
				}
			});
		}
		const fileVersions = async (targets, skip = /* @__PURE__ */ new Set()) => {
			let failed = false;
			const tagMoves = [];
			const uncommitted = publishAt === null ? deps.git.changedMarkdown() : [];
			for (const { c, line } of targets) {
				if (!c.propose || !c.block || c.block.title === null || c.block.body === null || skip.has(c.key)) continue;
				const dirty = uncommitted === null || uncommitted.includes(c.file);
				const change = dirty ? null : deps.git.lastChange(c.file, c.block.item.line, c.block.item.endLine);
				let answer;
				try {
					answer = await api.proposeVersion(c.rule.id, {
						title: c.block.title,
						body: c.block.body,
						base_version: c.rule.version
					});
				} catch (error) {
					failed = true;
					const message = error instanceof Error ? error.message : String(error);
					line.note = `pending version not filed: ${message}`;
					stderr.push(`${c.key} (${c.file}): ${message}`);
					continue;
				}
				proposed.push(c.key);
				if (publishAt === null && answer.outcome !== "rejected" && knownBy.get(c.rule.id) != null) {
					const filedHash = deps.hash(c.block.title, c.block.body);
					if (shortRuleHash(filedHash) !== shortRuleHash(c.block.tagHash) || c.block.version !== c.rule.version + 1) {
						const tag = formatRuleTag({
							key: c.key,
							version: c.rule.version + 1,
							hash: filedHash
						});
						tagMoves.push({
							c,
							line,
							tag
						});
					}
				}
				const dec = answer.decision_identifier ? ` ${answer.decision_identifier}` : "";
				line.note = answer.outcome === "open" ? `pending version already open${dec}` : answer.outcome === "rejected" ? `this version was already rejected${dec}; reword it to file again` : `pending version filed${dec}${dirty && uncommitted !== null ? " (uncommitted)" : change ? ` (git log: ${change.commit.slice(0, 12)} by ${change.author})` : ""}`;
			}
			const byFile = /* @__PURE__ */ new Map();
			for (const m of tagMoves) byFile.set(m.c.file, [...byFile.get(m.c.file) ?? [], m]);
			for (const [file, moves] of byFile) {
				const abs = path$1.join(root, file);
				try {
					let text = await deps.readFile(abs);
					const ordered = [...moves].sort((a, b) => (b.c.block?.tagStart ?? 0) - (a.c.block?.tagStart ?? 0));
					for (const m of ordered) {
						const b = m.c.block;
						const was = text.slice(b.tagStart, b.tagEnd);
						if (!was.includes(`levr:rule ${b.key} `) || !was.includes(shortRuleHash(b.tagHash))) throw new Error(`${file} changed while it was checked`);
						text = text.slice(0, b.tagStart) + m.tag + text.slice(b.tagEnd);
					}
					await deps.writeFile(abs, text);
					for (const m of moves) m.line.note = `${m.line.note}; tag moved to the filed text`;
				} catch (error) {
					failed = true;
					const message = error instanceof Error ? error.message : String(error);
					stderr.push(`${file}: the tag was not moved: ${message}`);
				}
			}
			return failed;
		};
		if (publishAt === null) {
			const targets = [];
			for (const c of compared) {
				const line = {
					status: c.shown,
					file: c.file,
					line: c.line,
					key: c.key
				};
				lines.push(line);
				targets.push({
					c,
					line
				});
			}
			if (flags.propose) return done(await fileVersions(targets) ? 2 : 0);
			return done(0);
		}
		const { ref, head: commit } = publishAt;
		const repo = deps.env["GITHUB_REPOSITORY"] || deps.git.repoFullName();
		if (!repo) {
			stderr.push("cannot tell the repository (owner/name) to publish placements for");
			return done(2);
		}
		const stored = await api.listPlacements({
			repo_full_name: repo,
			...scope ? { file_path_prefix: scope } : {}
		});
		const storedBy = /* @__PURE__ */ new Map();
		for (const p of stored) storedBy.set(`${p.rule_id}\u0000${p.file_path}`, p);
		const seen = new Set(compared.map((c) => `${c.rule.id}\u0000${c.file}`));
		const missing = stored.filter((p) => underScope(p.file_path, scope) && !unscanned.has(p.file_path) && !seen.has(`${p.rule_id}\u0000${p.file_path}`));
		const byId = /* @__PURE__ */ new Map();
		for (const c of compared) byId.set(c.rule.id, c.rule);
		const ids = [...new Set(missing.map((p) => p.rule_id))].filter((id) => !byId.has(id));
		const byIdFetched = await mapLimit(ids, READ_CONCURRENCY, (id) => api.getRuleById(id));
		ids.forEach((id, i) => byId.set(id, byIdFetched[i] ?? null));
		for (const p of missing) {
			const rule = byId.get(p.rule_id) ?? null;
			if (!rule?.identifier) continue;
			compared.push({
				file: p.file_path,
				line: 0,
				key: rule.identifier,
				rule,
				block: null,
				propose: false,
				shown: compareRuleBlock(null, rule).status,
				item: {
					key: rule.identifier,
					file_path: p.file_path,
					status: placementStatusOf(compareRuleBlock(null, rule).status),
					rule_version: p.rule_version,
					content_hash: shortRuleHash(p.content_hash),
					notice: false
				}
			});
		}
		const descends = /* @__PURE__ */ new Map();
		const isNewer = (from, last) => {
			if (last === from) return false;
			if (!descends.has(last)) descends.set(last, deps.git.isAncestor(from, last));
			return descends.get(last) === true;
		};
		const toPublish = [];
		for (const c of compared) {
			const last = storedBy.get(`${c.rule.id}\u0000${c.file}`)?.last_checked_commit;
			if (last && isNewer(commit, last)) {
				lines.push({
					status: "skipped_older_commit",
					file: c.file,
					line: c.line,
					key: c.key,
					note: `stored ${last.slice(0, 12)} descends from ${commit.slice(0, 12)}`
				});
				continue;
			}
			const line = {
				status: c.shown,
				file: c.file,
				line: c.line,
				key: c.key
			};
			lines.push(line);
			toPublish.push({
				c,
				line
			});
		}
		const unknownToServer = /* @__PURE__ */ new Set();
		if (toPublish.length > 0) {
			const result = await api.reportPlacements({
				ref,
				commit,
				repo_full_name: repo,
				source: deps.env["GITHUB_ACTIONS"] === "true" ? "ci" : "user",
				placements: toPublish.map(({ c }) => c.item)
			});
			for (const key of result.unknown_keys) unknownToServer.add(key);
			published.push(...toPublish.map(({ c }) => c.item).filter((item) => !unknownToServer.has(item.key)));
			for (const key of result.unknown_keys) lines.push({
				status: "unknown_key",
				file: "(server)",
				line: 0,
				key
			});
			if (result.unknown_keys.length > 0) stderr.push(`the server stored no placement for: ${result.unknown_keys.join(", ")}`);
		}
		return done(await fileVersions(toPublish, unknownToServer) || unknownToServer.size > 0 ? 2 : 0);
	} catch (error) {
		stderr.push(error instanceof Error ? error.message : String(error));
		return done(2);
	}
}
async function rulesCheckHandler(flags, target) {
	const cwd = this.process.cwd();
	const result = await executeCheck(flags, target, {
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
export { rulesCheckHandler };