import "./gate-op-Dq1Xue2z.js";
import "./package-DbPH78IM.js";
import { client } from "./dist-B7I1oxhj.js";
import "./sdk-client-BgARHjzh.js";
import "./token-refresh-DW_zuWTM.js";
import "./env-uauulv-y.js";
import "./resolve-token-BKpg5Cdj.js";
import "./workspace-store-jCQFiXsz.js";
import "./resolve-workspace-B18oiFki.js";
import "./dist-Cq3RR4n9.js";
import { connect } from "./connect-CixGuAI8.js";
import { appendRuleTag, computeRuleContentHash, formatRuleBlock, formatRuleTag, parseRuleTags, readUntaggedRule, scanListItems, shortRuleHash } from "./dist-CBQ0DhUp.js";
import "./verification-technique-DVEEsiWR.js";
import { RULES_ROUTES, createRulesGitAtRoot, sectionName, sectionRange } from "./section-range-vlJRL2CN.js";
import * as path$1 from "node:path";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, readFile, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";

//#region src/commands/rules/importHandler.ts
/** The server refused a proposal; `duplicate_of` names the rule it repeats. */
var ImportProposalError = class extends Error {
	constructor(status, code, message, duplicate_of = null) {
		super(message);
		this.status = status;
		this.code = code;
		this.duplicate_of = duplicate_of;
		this.name = "ImportProposalError";
	}
};
/** Git could not answer (timeout, buffer overflow, non-zero exit). */
var ImportGitError = class extends Error {
	constructor(message) {
		super(message);
		this.name = "ImportGitError";
	}
};
/** The lessons doc the evidence anchors point into, repo-relative. */
const LESSONS_DOC = "docs/dev/lessons-learned.md";
/** A read failure because the file does not exist (ENOENT), not any other. */
function isMissingFile(error) {
	return typeof error === "object" && error !== null && error.code === "ENOENT";
}
/** A link to a lessons-learned anchor, as D9's grammar reads one. */
const LESSONS_LINK = /\]\(<?(?:\.{1,2}\/)*docs\/dev\/lessons-learned\.md#([A-Za-z0-9][\w-]*)>?\)/g;
const ENG_ID = /\bENG-\d+\b/g;
/**
* A tag with the prefix `appendRuleTag` writes before it: one space on the
* item's last line, or, after a closing fence or a nested list, a newline
* (two after a list) and the item's content indent (ENG-19143).
*/
const ANY_TAG = /(?: |\n\n?[ \t]*)<!-- levr:rule RULE-\d+ v\d+ [0-9a-f]{12}(?: suspended)? -->/g;
/** Whether a path relative to the repository root leaves it. */
function outsideRoot(rel) {
	return rel === ".." || rel.startsWith(`..${path$1.sep}`) || path$1.isAbsolute(rel);
}
function refuse(message, exitCode = 1) {
	return {
		exitCode,
		stdout: "",
		stderr: `rules import: ${message}; the file was not changed\n`,
		report: null
	};
}
function errorText(error) {
	return error instanceof Error ? error.message : String(error);
}
/** The anchors the lessons doc defines, each with its section's ENG ids. */
function lessonsSections(doc) {
	const sections = /* @__PURE__ */ new Map();
	const anchors = [...doc.matchAll(/<a id="([A-Za-z0-9][\w-]*)"><\/a>/g)];
	anchors.forEach((m, i) => {
		const anchor = m[1];
		if (!anchor) return;
		const from = m.index;
		const to = anchors[i + 1]?.index ?? doc.length;
		const ids = [...new Set(doc.slice(from, to).match(ENG_ID) ?? [])];
		sections.set(anchor, ids);
	});
	return sections;
}
/**
* The evidence for one bullet, from the lessons doc or git, or null when it
* has none. Never invented: an anchor the doc does not define is not
* evidence, and neither is a link to anything else.
*/
function resolveEvidence(itemText, title, lessons, introducingCommit) {
	const anchors = [...new Set([...itemText.matchAll(LESSONS_LINK)].map((m) => m[1] ?? ""))].filter((anchor) => lessons.has(anchor));
	if (anchors.length > 0) {
		const items = [];
		const ids = /* @__PURE__ */ new Set();
		for (const anchor of anchors) {
			items.push({
				kind: "doc",
				ref: `${LESSONS_DOC}#${anchor}`,
				note: "the lesson this rule records"
			});
			for (const id of lessons.get(anchor) ?? []) ids.add(id);
		}
		for (const id of ids) items.push({
			kind: "issue",
			ref: id,
			note: `cited by ${LESSONS_DOC}`
		});
		return items;
	}
	const commit = introducingCommit(title);
	if (commit) return [{
		kind: "commit",
		ref: commit,
		note: "the commit that introduced this lesson (git log -S)"
	}];
	return null;
}
/** The rule block one untagged bullet reads as (D9 grammar), or why not. */
function readBullet(text, item) {
	return readUntaggedRule(text.slice(item.start, item.textStart), text.slice(item.textStart, item.end), item.contentIndent);
}
function isRecord(v) {
	return v !== null && typeof v === "object" && !Array.isArray(v);
}
/** `{ any: true }` and nothing else. */
function isAny(v) {
	return isRecord(v) && v["any"] === true && Object.keys(v).length === 1;
}
/**
* Why a stored binding is not the one the import proposes, or null when it
* is: any agent, any path, and the same repository (its name compared
* case-insensitively, its Levr id exactly, absent read as null).
*/
function bindingMismatch(scope, want) {
	if (!isRecord(scope)) return "it has no binding";
	if (!isAny(scope["agent"])) return "it is bound to an agent";
	if (!isAny(scope["paths"])) return "it is bound to paths";
	const repo = scope["repo"];
	if (!isRecord(repo) || typeof repo["value"] !== "string") return `it is not bound to ${want.repo.value}`;
	if (repo["value"].toLowerCase() !== want.repo.value.toLowerCase()) return `it is bound to ${repo["value"]}, not ${want.repo.value}`;
	const id = repo["repository_id"] ?? null;
	if (id !== want.repo.repository_id) return `it is bound to repository id ${typeof id === "string" || id === null ? String(id) : "malformed"}, not ${String(want.repo.repository_id)}`;
	return null;
}
/**
* The adoptable rule a duplicate refusal names (ENG-19142): still live, the
* same content, a convention, and bound as this proposal is. Null when the
* refusal names no duplicate; `refused` says why the named one is not
* adoptable.
*/
async function adoptDuplicate(api, error, proposal, hash) {
	if (error.code !== "RULE_DUPLICATE_PROPOSAL" || !error.duplicate_of) return null;
	const existing = await api.getRuleById(error.duplicate_of.id);
	if (!existing || !existing.identifier || !existing.content_hash) return { refused: "the rule it repeats cannot be read with its key" };
	const name = existing.identifier;
	if (existing.status !== "proposed" && existing.status !== "active") return { refused: `${name} is ${existing.status}` };
	if (shortRuleHash(existing.content_hash) !== shortRuleHash(hash)) return { refused: `${name} holds other content` };
	if (existing.kind !== proposal.kind) return { refused: `${name} is a ${existing.kind}, not a ${proposal.kind}` };
	const mismatch = bindingMismatch(existing.scope, proposal.scope);
	if (mismatch) return { refused: `${name}: ${mismatch}` };
	return { rule: {
		id: existing.id,
		identifier: existing.identifier,
		version: existing.version,
		content_hash: existing.content_hash
	} };
}
function renderReport(report) {
	const lines = [];
	const verb = report.dry_run ? "would propose" : "proposed";
	const count = report.dry_run ? report.would_propose.length : report.proposed.length;
	lines.push(`rules import: ${report.file} "${report.section}": ${verb} ${count}, already tagged ${report.already_tagged.length}, skipped_no_evidence ${report.skipped_no_evidence.length}, failed ${report.failed.length}`);
	for (const p of report.proposed) lines.push(`  ${p.how} line ${p.line}: ${p.key} v${p.version} ${p.hash} "${p.title}" (${p.evidence.map((e) => e.ref).join(", ")})`);
	for (const p of report.would_propose) lines.push(`  would propose line ${p.line}: "${p.title}" (${p.evidence.map((e) => e.ref).join(", ")})`);
	for (const s of report.skipped_no_evidence) lines.push(`  skipped_no_evidence line ${s.line}: "${s.title}"`);
	for (const s of report.skipped_not_a_rule) lines.push(`  skipped (no bold title) line ${s.line}: ${s.text}`);
	for (const f of report.failed) lines.push(`  FAILED line ${f.line}: "${f.title}": ${f.error}`);
	for (const p of report.proposed_untagged) lines.push(`  UNTAGGED line ${p.line}: ${p.key} v${p.version} ${p.hash} "${p.title}" (in Levr, not tagged in the file)`);
	return `${lines.join("\n")}\n`;
}
/**
* The refusal of a file after rules were proposed (ENG-19158): it names the
* RULE-n keys that now exist in Levr with no tag, and says a re-run adopts
* them. The report carries them as `proposed_untagged`, and is printed on
* stdout as on success: JSON under `--json`, rendered otherwise (ENG-19203).
*/
function refuseAfterProposals(message, report, untagged, json) {
	report.proposed_untagged = [...untagged].sort((a, b) => a.line - b.line);
	const base = {
		...refuse(message),
		stdout: json ? `${JSON.stringify(report)}\n` : renderReport(report)
	};
	const keys = report.proposed_untagged.map((b) => b.key).join(", ");
	return {
		...base,
		stderr: `${base.stderr}rules import: ${untagged.length} rule(s) are in Levr but not tagged in the file: ${keys}; re-run the import to adopt and tag them\n`,
		report
	};
}
async function executeImport(flags, deps) {
	const section = flags.section?.trim();
	if (!section || !sectionName(section)) return refuse("--section names the heading to import", 2);
	if (!flags.file.toLowerCase().endsWith(".md")) return refuse(`${flags.file} is not an md file`, 2);
	const root = deps.git.root();
	if (!root) return refuse("not inside a git repository", 2);
	const abs = path$1.resolve(deps.cwd, flags.file);
	const rel = path$1.relative(root, abs);
	if (outsideRoot(rel)) return refuse(`${flags.file} is outside the repository`, 2);
	const resolveReal = deps.realpath ?? realpath;
	try {
		const [realRoot, realFile] = await Promise.all([resolveReal(root), resolveReal(abs)]);
		if (outsideRoot(path$1.relative(realRoot, realFile))) return refuse(`${flags.file} is outside the repository`, 2);
	} catch (error) {
		return refuse(`cannot read ${flags.file}: ${errorText(error)}`);
	}
	const filePath = rel.split(path$1.sep).join("/");
	const repo = flags.repo?.trim() || deps.git.repoFullName();
	if (!repo) return refuse("cannot tell the repository: pass --repo owner/name", 2);
	let text;
	try {
		text = await deps.readFile(abs);
	} catch (error) {
		return refuse(`cannot read ${flags.file}: ${errorText(error)}`);
	}
	const scan = parseRuleTags(text);
	if (scan.malformed.length > 0) {
		const first = scan.malformed[0];
		return refuse(`${flags.file} has ${scan.malformed.length} malformed rule tag(s) (line ${first?.line}: ${first?.reason})`);
	}
	const range = sectionRange(text, section);
	if (!range) return refuse(`${flags.file} has no "${section}" heading`, 2);
	let lessonsDoc;
	try {
		lessonsDoc = await deps.readFile(path$1.join(root, LESSONS_DOC));
	} catch (error) {
		if (!isMissingFile(error)) return refuse(`cannot read ${LESSONS_DOC}: ${errorText(error)}`);
		lessonsDoc = "";
	}
	const lessons = lessonsSections(lessonsDoc);
	const items = scanListItems(text).filter((it) => it.indent === "" && it.start >= range.start && it.end <= range.end);
	const tagged = new Map(scan.blocks.map((b) => [b.item.start, b.key]));
	const report = {
		file: filePath,
		section,
		dry_run: Boolean(flags["dry-run"]),
		proposed: [],
		already_tagged: [],
		skipped_no_evidence: [],
		skipped_not_a_rule: [],
		failed: [],
		proposed_untagged: [],
		would_propose: []
	};
	const renderBlock = deps.renderBlock ?? formatRuleBlock;
	const pending = [];
	for (const item of items) {
		const key = tagged.get(item.start);
		if (key) {
			report.already_tagged.push({
				line: item.line,
				key
			});
			continue;
		}
		const read = readBullet(text, item);
		if ("reason" in read) {
			report.skipped_not_a_rule.push({
				line: item.line,
				text: (text.slice(item.textStart, item.end).split("\n")[0] ?? "").slice(0, 80)
			});
			continue;
		}
		let evidence;
		try {
			evidence = resolveEvidence(text.slice(item.textStart, item.end), read.title, lessons, (needle) => deps.git.introducingCommit(needle, filePath));
		} catch (error) {
			report.failed.push({
				line: item.line,
				title: read.title,
				error: `looking for the commit that introduced it failed: ${errorText(error)}`
			});
			continue;
		}
		if (!evidence) {
			report.skipped_no_evidence.push({
				line: item.line,
				title: read.title
			});
			continue;
		}
		const hash = deps.hash(read.title, read.body);
		const renderedScan = parseRuleTags(`${renderBlock({
			key: "RULE-0",
			version: 1,
			content_hash: hash,
			title: read.title,
			body: read.body
		})}\n`);
		const rendered = renderedScan.blocks[0];
		if (renderedScan.malformed.length > 0 || renderedScan.blocks.length !== 1 || !rendered || rendered.title === null || shortRuleHash(deps.hash(rendered.title, rendered.body ?? "")) !== shortRuleHash(hash)) {
			report.failed.push({
				line: item.line,
				title: read.title,
				error: "its text does not round-trip through the rule block grammar; not proposed, not tagged"
			});
			continue;
		}
		pending.push({
			item,
			...read,
			evidence,
			hash
		});
	}
	if (report.dry_run) {
		report.would_propose = pending.map((p) => ({
			line: p.item.line,
			title: p.title,
			evidence: p.evidence
		}));
		return {
			exitCode: report.failed.length > 0 ? 1 : 0,
			stdout: flags.json ? `${JSON.stringify(report)}\n` : renderReport(report),
			stderr: "",
			report
		};
	}
	let api = null;
	if (pending.length > 0) {
		api = await deps.connect();
		if (!api) return refuse("could not connect to Levr", 2);
	}
	const inserts = [];
	const usedKeys = new Set(scan.blocks.map((b) => b.key));
	for (const p of pending) {
		if (!api) break;
		const { hash } = p;
		const proposal = {
			kind: "convention",
			title: p.title,
			body: p.body,
			scope: {
				agent: { any: true },
				repo: {
					value: repo,
					repository_id: flags["repository-id"]?.trim() || null
				},
				paths: { any: true }
			},
			evidence: p.evidence
		};
		let rule = null;
		let how = "proposed";
		try {
			rule = await api.propose(proposal);
		} catch (error) {
			if (error instanceof ImportProposalError) {
				let adopted;
				try {
					adopted = await adoptDuplicate(api, error, proposal, hash);
				} catch (readError) {
					report.failed.push({
						line: p.item.line,
						title: p.title,
						error: `${error.message}; reading the duplicate failed: ${errorText(readError)}`
					});
					continue;
				}
				if (adopted && "refused" in adopted) {
					report.failed.push({
						line: p.item.line,
						title: p.title,
						error: `${error.message}; not adopted: ${adopted.refused}`
					});
					continue;
				}
				if (adopted) {
					rule = adopted.rule;
					how = "adopted";
				}
			}
			if (!rule) {
				report.failed.push({
					line: p.item.line,
					title: p.title,
					error: errorText(error)
				});
				continue;
			}
		}
		if (shortRuleHash(rule.content_hash) !== shortRuleHash(hash)) {
			report.failed.push({
				line: p.item.line,
				title: p.title,
				error: `${rule.identifier} holds content hash ${shortRuleHash(rule.content_hash)}, the bullet reads ${shortRuleHash(hash)}; not tagged`
			});
			continue;
		}
		if (usedKeys.has(rule.identifier)) {
			report.failed.push({
				line: p.item.line,
				title: p.title,
				error: `${rule.identifier} already tags another bullet in this file; a rule is tagged once, so this bullet is not tagged`
			});
			continue;
		}
		usedKeys.add(rule.identifier);
		const tag = formatRuleTag({
			key: rule.identifier,
			version: rule.version,
			hash: rule.content_hash
		});
		inserts.push({
			item: p.item,
			tag,
			bullet: {
				line: p.item.line,
				title: p.title,
				key: rule.identifier,
				version: rule.version,
				hash: shortRuleHash(rule.content_hash),
				evidence: p.evidence,
				how
			}
		});
	}
	const appendTag = deps.appendTag ?? appendRuleTag;
	let next = text;
	for (const insert of [...inserts].sort((a, b) => b.item.end - a.item.end)) {
		const { item } = insert;
		const own = next.slice(item.textStart, item.end);
		next = next.slice(0, item.textStart) + appendTag(own, insert.tag, " ".repeat(item.contentIndent)) + next.slice(item.end);
	}
	if (inserts.length > 0) {
		const after = parseRuleTags(next);
		const problems = [];
		if (after.malformed.length > 0) problems.push(`${after.malformed.length} malformed tag(s) (line ${after.malformed[0]?.line}: ${after.malformed[0]?.reason})`);
		for (const { bullet } of inserts) {
			const block = after.blocks.find((b) => b.key === bullet.key);
			if (!block || block.title === null || block.tagHash !== bullet.hash || shortRuleHash(deps.hash(block.title, block.body ?? "")) !== bullet.hash) problems.push(`${bullet.key} does not read back as its rule`);
		}
		if (next.replace(ANY_TAG, "") !== text.replace(ANY_TAG, "")) problems.push("the lesson text would change");
		const untagged = inserts.map((i) => i.bullet);
		if (problems.length > 0) return refuseAfterProposals(`the tagged file does not check: ${problems.join("; ")}`, report, untagged, Boolean(flags.json));
		let current;
		try {
			current = await deps.readFile(abs);
		} catch (error) {
			return refuseAfterProposals(`cannot re-read ${flags.file} before writing: ${errorText(error)}`, report, untagged, Boolean(flags.json));
		}
		if (current !== text) return refuseAfterProposals(`${flags.file} changed while the import ran; it was not overwritten`, report, untagged, Boolean(flags.json));
		try {
			await deps.writeFile(abs, next, root);
		} catch (error) {
			return refuseAfterProposals(`writing ${flags.file} failed: ${errorText(error)}`, report, untagged, Boolean(flags.json));
		}
		report.proposed = inserts.map((i) => i.bullet).sort((a, b) => a.line - b.line);
	}
	const failed = report.failed.length > 0;
	return {
		exitCode: failed ? 1 : 0,
		stdout: flags.json ? `${JSON.stringify(report)}\n` : renderReport(report),
		stderr: failed ? `rules import: ${report.failed.length} bullet(s) failed and were left untagged: ${report.failed.map((f) => `line ${f.line}`).join(", ")}\n` : "",
		report
	};
}
/**
* The proposal goes through the `manage_rules` MCP tool (action `propose`),
* sent as one JSON-RPC `tools/call` to the stateless MCP endpoint with the
* CLI's bearer token: the server's propose path. The generated REST create
* (`POST /v1/rule`) refuses client writes to rules (CLIENT_WRITE_DENIED).
*/
const IMPORT_MCP_ROUTE = {
	method: "POST",
	url: "/v1/mcp"
};
/** The MCP tool and action the proposal is sent to. */
const IMPORT_TOOL = {
	name: "manage_rules",
	action: "propose"
};
const BEARER = [{
	scheme: "bearer",
	type: "http"
}];
/** The JSON-RPC answer, from a JSON body or the first SSE `data:` line. */
function readToolCall(raw) {
	let body;
	try {
		const trimmed = raw.trim();
		const json = trimmed.startsWith("{") ? trimmed : trimmed.split("\n").find((line) => line.startsWith("data: "))?.slice(6) ?? "";
		body = JSON.parse(json);
	} catch {
		return null;
	}
	if (!body || typeof body !== "object") return null;
	const envelope = body;
	if (envelope.error) return {
		isError: true,
		text: typeof envelope.error.message === "string" ? envelope.error.message : "the MCP call failed",
		artifact: {}
	};
	const result = envelope.result;
	if (!result) return null;
	const text = result.content?.[0]?.text;
	const artifact = result.structuredContent;
	return {
		isError: result.isError === true,
		text: typeof text === "string" ? text : "",
		artifact: artifact && typeof artifact === "object" ? artifact : {}
	};
}
const RULE_STATUSES = new Set([
	"proposed",
	"active",
	"retired",
	"rejected",
	"suspended"
]);
/**
* One rule with its kind and binding, checked field by field, or null when
* the answer is not shaped like one: no field is ever defaulted.
*/
function toImportRule(raw) {
	if (!isRecord(raw)) return null;
	const nullableString = (v) => v === null || typeof v === "string";
	const id = raw["id"];
	const status = raw["status"];
	const version = raw["version"];
	const title = raw["title"];
	const body = raw["body"];
	const kind = raw["kind"];
	const identifier = raw["identifier"] ?? null;
	const contentHash = raw["content_hash"] ?? null;
	if (typeof id !== "string" || typeof status !== "string" || !RULE_STATUSES.has(status) || typeof version !== "number" || !Number.isSafeInteger(version) || typeof title !== "string" || typeof body !== "string" || typeof kind !== "string" || !nullableString(identifier) || !nullableString(contentHash)) return null;
	return {
		id,
		identifier,
		status,
		version,
		content_hash: contentHash,
		title,
		body,
		kind,
		scope: raw["scope"] ?? null
	};
}
function describeFailure(status, error) {
	if (isRecord(error) && typeof error["message"] === "string") return `HTTP ${status}: ${error["message"]}`;
	return `HTTP ${status}`;
}
function createImportApi(workspaceId) {
	/** GET /v1/rule/{id}: null for a 404, an error for anything else. */
	async function getRuleById(id) {
		const result = await client.get({
			url: RULES_ROUTES.ruleById.url,
			path: { id },
			security: BEARER
		});
		if (result.ok) {
			const rule = toImportRule(result.data);
			if (!rule) throw new ImportProposalError(result.response.status, null, "reading a rule failed: the answer is not a rule");
			return rule;
		}
		if (result.response.status === 404) return null;
		throw new ImportProposalError(result.response.status, null, `reading a rule failed: ${describeFailure(result.response.status, result.error)}`);
	}
	return {
		async propose(proposal) {
			const result = await client.post({
				url: IMPORT_MCP_ROUTE.url,
				body: {
					jsonrpc: "2.0",
					id: 1,
					method: "tools/call",
					params: {
						name: IMPORT_TOOL.name,
						arguments: {
							action: IMPORT_TOOL.action,
							...proposal
						}
					}
				},
				headers: {
					"Content-Type": "application/json",
					Accept: "application/json, text/event-stream",
					...workspaceId ? { "Workspace-Id": workspaceId } : {}
				},
				parseAs: "text",
				security: BEARER
			});
			const status = result.response.status;
			if (!result.ok) throw new ImportProposalError(status, null, `HTTP ${status}: the propose call failed`);
			const call = readToolCall(typeof result.data === "string" ? result.data : "");
			if (!call) throw new ImportProposalError(status, null, "the propose answer is not a tool result");
			if (call.isError || call.artifact["error"] === true) {
				const code = typeof call.artifact["code"] === "string" ? call.artifact["code"] : null;
				const dup = call.artifact["duplicate_of"];
				const duplicateOf = isRecord(dup) && typeof dup["id"] === "string" ? { id: dup["id"] } : null;
				throw new ImportProposalError(status, code, call.text || code || "the proposal was refused", duplicateOf);
			}
			const id = call.artifact["id"];
			if (typeof id !== "string" || id === "") throw new ImportProposalError(status, null, "the propose answer names no rule id");
			const rule = await getRuleById(id);
			if (!rule || !rule.identifier || !rule.content_hash) throw new ImportProposalError(status, null, `rule ${id} was proposed but cannot be read back with its key and content hash`);
			return {
				id: rule.id,
				identifier: rule.identifier,
				version: rule.version,
				content_hash: rule.content_hash
			};
		},
		getRuleById
	};
}
function runGit(cwd, args) {
	try {
		return execFileSync("git", args, {
			cwd,
			encoding: "utf-8",
			stdio: [
				"ignore",
				"pipe",
				"pipe"
			],
			maxBuffer: 64 * 1024 * 1024,
			timeout: 6e4,
			killSignal: "SIGKILL"
		});
	} catch (error) {
		const stderr = isRecord(error) && typeof error["stderr"] === "string" ? error["stderr"].trim() : "";
		throw new ImportGitError(`git ${args[0] ?? ""} failed: ${stderr || errorText(error)}`);
	}
}
function createImportGit(cwd, run = runGit, base = createRulesGitAtRoot(cwd)) {
	/** Runs git, every failure an ImportGitError. */
	function git(root, args) {
		try {
			return run(root, args);
		} catch (error) {
			if (error instanceof ImportGitError) throw error;
			throw new ImportGitError(`git ${args[0] ?? ""} failed: ${errorText(error)}`);
		}
	}
	let shallow = null;
	/** Asked once; an answer other than true or false is a failure. */
	function isShallow(root) {
		if (shallow !== null) return shallow;
		const answer = git(root, ["rev-parse", "--is-shallow-repository"]).trim();
		if (answer !== "true" && answer !== "false") throw new ImportGitError(`git rev-parse --is-shallow-repository answered "${answer.slice(0, 80)}"`);
		shallow = answer === "true";
		return shallow;
	}
	/** Whether git sees no parent of `sha` (a root, or a graft boundary). */
	function parentless(root, sha) {
		const line = git(root, [
			"rev-list",
			"--parents",
			"-n",
			"1",
			sha
		]).trim();
		const [self, ...parents] = line.split(/\s+/);
		if (self !== sha) throw new ImportGitError(`git rev-list answered "${line.slice(0, 80)}" for ${sha.slice(0, 12)}`);
		return parents.length === 0;
	}
	return {
		root: () => base.root(),
		repoFullName: () => base.repoFullName(),
		introducingCommit(needle, file) {
			const root = base.root();
			if (!root || needle.trim() === "") return null;
			const sha = git(root, [
				"log",
				`-S${needle}`,
				"--reverse",
				"--format=%H",
				"--",
				file
			]).split("\n")[0]?.trim() ?? "";
			if (sha === "") return null;
			if (!/^[0-9a-f]{40,64}$/.test(sha)) throw new ImportGitError(`git log answered "${sha.slice(0, 80)}", not a commit`);
			if (parentless(root, sha) && isShallow(root)) throw new ImportGitError(`the repository is a shallow clone and ${sha.slice(0, 12)} is its cutoff: git log -S cannot tell which commit introduced the lesson; run git fetch --unshallow and re-run`);
			return sha;
		}
	};
}
/**
* Replace the file at `p` with `text` atomically, through a symlink to its
* target and keeping its mode (ENG-19244): a CLAUDE.md that links to
* AGENTS.md stays a link, and the target gets the tags. The temporary file
* sits beside the real path, so the rename never crosses a filesystem, and a
* failed or interrupted write leaves the original intact.
*
* A target whose real path is outside `root` is refused (ENG-19291): a link
* out of the repository is never followed to a write. The temporary file has
* a random name and is created exclusively (`wx`, O_EXCL), so a link planted
* at a temporary name is never followed (ENG-19301).
*/
async function writeImportFile(p, text, root) {
	const [real, realRoot] = await Promise.all([realpath(p), realpath(root)]);
	if (outsideRoot(path$1.relative(realRoot, real))) throw new Error(`${p} resolves to ${real}, outside the repository`);
	const mode = (await stat(real)).mode & 4095;
	const tmp = `${real}.levr-${process.pid}-${randomBytes(6).toString("hex")}.tmp`;
	let created = false;
	try {
		await writeFile(tmp, text, {
			encoding: "utf-8",
			mode,
			flag: "wx"
		});
		created = true;
		await chmod(tmp, mode);
		await rename(tmp, real);
	} catch (error) {
		if (created) await unlink(tmp).catch(() => void 0);
		throw error;
	}
}
async function rulesImportHandler(flags) {
	const cwd = this.process.cwd();
	const result = await executeImport(flags, {
		cwd,
		git: createImportGit(cwd),
		readFile: (p) => readFile(p, "utf-8"),
		writeFile: writeImportFile,
		realpath,
		connect: async () => await connect(this, flags["workspace-id"]) ? createImportApi(client.getConfig().workspaceId ?? null) : null,
		hash: computeRuleContentHash
	});
	if (result.stdout) this.process.stdout.write(result.stdout);
	if (result.stderr) this.process.stderr.write(result.stderr);
	this.process.exitCode = result.exitCode;
}

//#endregion
export { rulesImportHandler };