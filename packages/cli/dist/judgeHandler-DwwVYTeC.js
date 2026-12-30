import { issueGateVerificationReportGateResultsV1, issueGateVerificationUxFlowInputV1 } from "./dist-ClMbEvHb.js";
import { TransientRefreshError } from "./token-refresh-BzXeeFba.js";
import { getApiUrl, readCredentials } from "./env-uauulv-y.js";
import { CAPTURE_KINDS, STREAM_JSON_RESULT_FILTER, STREAM_JSON_USER_LINE_SCRIPT, UX_FLOW_EVIDENCE_DIR_PLACEHOLDER, UX_FLOW_JUDGE_STEP_ID, redactCiLogTokens, redactCiLogWindow } from "./dist-4KIbG3Q1.js";
import { ARGV_TRANSPORT_MAX_BYTES } from "./verification-technique-0vd36y6K.js";
import { openGateSession, resolveIssueRef } from "./runHandler-DaQhUSSQ.js";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";

//#region src/commands/gates/judgeHandler.ts
/** The production bindings. */
const gatesJudgeDeps = {
	issueGateVerificationUxFlowInputV1: (o) => issueGateVerificationUxFlowInputV1(o),
	issueGateVerificationReportGateResultsV1: (o) => issueGateVerificationReportGateResultsV1(o),
	openSession: (ctx, workspaceFlag) => openGateSession.call(ctx, workspaceFlag),
	resolveIssue: (ctx, issue, workspaceId) => resolveIssueRef.call(ctx, issue, workspaceId),
	apiUrl: () => getApiUrl(),
	fetch: (url, init) => fetch(url, init),
	tmpRoot: () => tmpdir(),
	removeDir: (dir) => rm(dir, {
		recursive: true,
		force: true,
		maxRetries: 5,
		retryDelay: 100
	}),
	env: () => process.env,
	readCredentials: () => readCredentials(),
	nodePath: () => process.execPath,
	startLimit: (ms, onLimit) => {
		const timer = setTimeout(onLimit, ms);
		return () => clearTimeout(timer);
	}
};
/**
* How long the judge may take. A recording is at most 5 minutes long and a
* judge reads all of it, so this is well past a slow answer: it ends a judge
* that will never answer, such as one waiting for a login.
*/
const JUDGE_TIME_LIMIT_MS = 900 * 1e3;
/**
* How long to wait for a process that was stopped to exit, or for the output
* of one that exited to close (a program it left behind can hold it open).
*/
const EXIT_GRACE_MS = 2e3;
/**
* The signals that end a run early: Ctrl-C, a stop request, and a closed
* terminal, which no longer reaches the judge by itself (it runs in its own
* process group).
*/
const STOP_SIGNALS = [
	"SIGINT",
	"SIGTERM",
	"SIGHUP"
];
/** The credentials this CLI reads from the environment, never the judge's. */
const CLI_CREDENTIAL_VARS = new Set(["LEVR_TOKEN", "ACTIONS_ID_TOKEN_REQUEST_TOKEN"]);
/** How much of the judge's stderr is reported, and shown when it fails. */
const STDERR_TAIL_CHARS = 4e3;
/** How much of a process's stderr is kept while it runs: its end. */
const STDERR_KEEP_BYTES = 64 * 1024;
/** The most a process may print on stdout, as for a gate's own command. */
const STDOUT_MAX_BYTES = 64 * 1024 * 1024;
/** Same-origin redirects a download follows before it gives up. */
const MAX_REDIRECTS = 5;
const FILE_TOKEN_RE = /^\{\{levr_file_(0|[1-9]\d*)\}\}$/;
/** Every `{{levr_…}}` token an invocation names. */
const ANY_LEVR_TOKEN_RE = /\{\{levr_[A-Za-z0-9_]*\}\}/g;
/** A refusal: printed, exit 1, nothing reported. */
var JudgeRefusal = class extends Error {};
function isRecord(v) {
	return v !== null && typeof v === "object" && !Array.isArray(v);
}
function isStringArray(v) {
	return Array.isArray(v) && v.every((s) => typeof s === "string");
}
/** The judge input, checked field by field (fail closed on any surprise). */
function parseJudgeInput(data) {
	const bad = (what) => new JudgeRefusal(`the server's judge input is malformed: ${what}`);
	if (!isRecord(data)) throw bad("not an object");
	const input = data["input"];
	if (input !== "video" && input !== "frames") throw bad("input");
	const inv = data["invocation"];
	if (!isRecord(inv)) throw bad("invocation");
	const argv = inv["argv"];
	if (!isStringArray(argv) || argv.length === 0 || argv[0] === "") throw bad("invocation.argv");
	if (typeof inv["prompt"] !== "string") throw bad("invocation.prompt");
	const via = inv["prompt_via"];
	if (via !== "stdin" && via !== "arg") throw bad("invocation.prompt_via");
	if (typeof inv["output"] !== "string") throw bad("invocation.output");
	const ev = data["evidence"];
	if (!isRecord(ev) || typeof ev["recording_id"] !== "string" || typeof ev["trace_id"] !== "string" || ev["frames_id"] !== null && typeof ev["frames_id"] !== "string") throw bad("evidence");
	const rawFiles = data["files"];
	if (!Array.isArray(rawFiles) || rawFiles.length === 0) throw bad("files");
	const files = rawFiles.map((f, i) => {
		if (!isRecord(f) || typeof f["url"] !== "string") throw bad(`files[${i}]`);
		const file = {
			id: typeof f["id"] === "string" ? f["id"] : `file-${i}`,
			url: f["url"],
			bytes: typeof f["bytes"] === "number" ? f["bytes"] : null
		};
		if (f["kind"] === "screencast") {
			if (typeof f["token"] !== "string") throw bad(`files[${i}].token`);
			return {
				...file,
				kind: "video",
				token: f["token"]
			};
		}
		if (f["kind"] === "evidence_frames") {
			const members = f["members"];
			if (!Array.isArray(members) || members.length === 0) throw bad(`files[${i}].members`);
			return {
				...file,
				kind: "frames",
				members: members.map((m, n) => {
					if (!isRecord(m) || typeof m["token"] !== "string") throw bad(`files[${i}].members[${n}].token`);
					if (typeof m["path_in_tar"] !== "string") throw new JudgeRefusal(`frames member ${m["token"]} has no path_in_tar: refused`);
					return {
						token: m["token"],
						path_in_tar: m["path_in_tar"]
					};
				})
			};
		}
		throw bad(`files[${i}].kind`);
	});
	if (files.some((f) => f.kind !== (input === "video" ? "video" : "frames"))) throw bad(`a file that is not the ${input} input`);
	return {
		input,
		invocation: {
			argv,
			prompt: inv["prompt"],
			prompt_via: via,
			output: inv["output"],
			private_tmpdir: inv["private_tmpdir"] === true
		},
		evidence: {
			recording_id: ev["recording_id"],
			trace_id: ev["trace_id"],
			frames_id: ev["frames_id"]
		},
		files
	};
}
/** Every evidence token, in order: a video's, or each frames member's. */
function evidenceTokens(files) {
	return files.flatMap((f) => f.kind === "video" ? [f.token] : f.members.map((m) => m.token));
}
/**
* A member path the CLI will unpack: relative, under `frames/`, with no
* `.`, `..` or empty segment, no backslash and no NUL.
*/
function isSafeMemberPath(p) {
	if (isAbsolute(p) || p.includes("\\") || p.includes("\0")) return false;
	const parts = p.split("/");
	if (parts.length < 2 || parts[0] !== "frames") return false;
	return parts.every((s) => s !== "" && s !== "." && s !== "..");
}
/**
* D6.2 — the checks made before anything is downloaded: every token is a
* whole `{{levr_file_<n>}}` and supplied once; every frames member path is
* safe and listed once; every evidence token appears in the invocation, and
* the invocation names no token nothing supplies.
*/
function checkTokens(input) {
	const tokens = evidenceTokens(input.files);
	const seen = /* @__PURE__ */ new Set();
	for (const token of tokens) {
		if (!FILE_TOKEN_RE.test(token)) throw new JudgeRefusal(`evidence token ${JSON.stringify(token)} is not of the form {{levr_file_<n>}}: refused`);
		if (seen.has(token)) throw new JudgeRefusal(`evidence token ${token} is supplied twice: refused`);
		seen.add(token);
	}
	const paths = /* @__PURE__ */ new Set();
	for (const f of input.files) {
		if (f.kind !== "frames") continue;
		for (const m of f.members) {
			if (!isSafeMemberPath(m.path_in_tar)) throw new JudgeRefusal(`frames member ${m.token} names ${JSON.stringify(m.path_in_tar)}, outside frames/: refused`);
			if (paths.has(m.path_in_tar)) throw new JudgeRefusal(`two frames members name ${m.path_in_tar}: refused`);
			paths.add(m.path_in_tar);
		}
	}
	const { argv, prompt } = input.invocation;
	const texts = [...argv, prompt];
	for (const token of tokens) if (!texts.some((t) => t.includes(token))) throw new JudgeRefusal(`the invocation never names evidence file ${token}, so the judge could answer without reading it: refused`);
	for (const text of texts) for (const named of text.match(ANY_LEVR_TOKEN_RE) ?? []) if (named !== UX_FLOW_EVIDENCE_DIR_PLACEHOLDER && !seen.has(named)) throw new JudgeRefusal(`the invocation names ${named}, which no evidence file supplies: refused`);
}
function isLocalHost(hostname) {
	return hostname === "localhost" || hostname === "127.0.0.1";
}
/** A link without its query string: a signed one opens the file for anyone. */
function unsigned(url) {
	return url.replace(/[?#].*$/s, "");
}
/**
* The route of a signed file link (`GET /v1/files/<id>/signed`), whatever
* base path the server's own address puts before it (`/api`, or none).
*/
const SIGNED_FILE_ROUTE_RE = /\/v1\/files\/([\w-]+)\/signed$/;
/**
* A URL that may be asked for evidence: https, or http when the API is
* localhost or 127.0.0.1, and no name or password in it.
*/
function parseDownloadUrl(url, apiUrl) {
	let target;
	let api;
	try {
		target = new URL(url);
		api = new URL(apiUrl);
	} catch {
		throw new JudgeRefusal(`download URL ${unsigned(url)} is not a URL: refused`);
	}
	const schemeOk = target.protocol === "https:" || target.protocol === "http:" && isLocalHost(api.hostname);
	const refuse = (why) => new JudgeRefusal(`refusing to download ${target.origin}${target.pathname}: ${why}`);
	const onlyFromApi = `evidence is downloaded only from the API origin ${api.origin}` + (isLocalHost(api.hostname) ? "" : " over https");
	if (!schemeOk || target.username !== "" || target.password !== "") throw refuse(onlyFromApi);
	return {
		target,
		api,
		refuse,
		onlyFromApi
	};
}
/** D6.2 — a URL this CLI asks: only on the API origin it is configured with. */
function checkDownloadUrl(url, apiUrl) {
	const { target, api, refuse, onlyFromApi } = parseDownloadUrl(url, apiUrl);
	if (target.origin !== api.origin) throw refuse(onlyFromApi);
	return target;
}
/**
* D6.2 — where this CLI downloads a file the server handed it a link to: the
* link's signed file route, on the CLI's own API address. The server signs
* links on its own address, which can be another name for the same API
* (https://ai.levr.one/api, whose `/api` is stripped on the way to
* https://api.levr.one), and the signature covers the file and the expiry,
* never the host. So the link's host and base path are never used, and any
* other route, or a link without its signature, is refused.
*/
function ownDownloadUrl(link, apiUrl) {
	const { target, refuse } = parseDownloadUrl(link, apiUrl);
	const id = SIGNED_FILE_ROUTE_RE.exec(target.pathname)?.[1];
	const expires = target.searchParams.get("expires");
	const sig = target.searchParams.get("sig");
	if (!id || !expires || !sig) throw refuse("it is not a signed file link");
	return checkDownloadUrl(`${apiUrl}/v1/files/${id}/signed?${new URLSearchParams({
		expires,
		sig
	}).toString()}`, apiUrl).href;
}
/**
* The size an answer states for its body, or null. A compressed answer
* states the size that travelled, which says nothing about the file's.
*/
function contentLength(res) {
	const stated = res.headers.get("content-length");
	return stated === null || res.headers.has("content-encoding") ? null : Number(stated);
}
/** The body of an answer, refused as soon as it is over `limit` bytes. */
async function readBody(res, limit, path$1) {
	const body = res.body ?? [];
	const chunks = [];
	let size = 0;
	for await (const chunk of body) {
		size += chunk.length;
		if (size > limit) throw new Error(`the download of ${path$1} gave more than ${limit} bytes`);
		chunks.push(chunk);
	}
	return Buffer.concat(chunks);
}
/**
* One file, whole, from the API origin only; a redirect elsewhere is
* refused, and so is an empty file or one that is not the stated size: a
* judge must never answer from a part of the evidence.
*/
async function download(deps, file, apiUrl, signal) {
	let current = checkDownloadUrl(file.url, apiUrl);
	for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
		let res;
		try {
			res = await deps.fetch(current.href, {
				redirect: "manual",
				signal
			});
		} catch (error) {
			throw new Error(`download of ${current.pathname} failed: ${error instanceof Error ? error.message : String(error)}`);
		}
		if (res.status >= 300 && res.status < 400) {
			const location = res.headers.get("location");
			if (!location) throw new Error(`download of ${current.pathname} redirected nowhere`);
			current = checkDownloadUrl(new URL(location, current).href, apiUrl);
			continue;
		}
		if (res.status !== 200) throw new Error(`download of ${current.pathname} failed (HTTP ${res.status})`);
		const expected = file.bytes ?? contentLength(res);
		const { maxBytes } = CAPTURE_KINDS[file.kind === "video" ? "screencast" : "evidence_frames"];
		const body = await readBody(res, Math.min(expected ?? maxBytes, maxBytes), current.pathname);
		if (body.length === 0) throw new Error(`the download of ${current.pathname} is empty`);
		if (expected !== null && body.length !== expected) throw new Error(`the download of ${current.pathname} gave ${body.length} of ${expected} bytes`);
		return body;
	}
	throw new Error(`download of ${current.pathname} redirected more than ${MAX_REDIRECTS} times`);
}
function cString(block, at, width) {
	const field = block.subarray(at, at + width);
	const end = field.indexOf(0);
	return field.subarray(0, end === -1 ? width : end).toString("utf8");
}
function octalField(block, at, width) {
	const text = cString(block, at, width).trim();
	if (!/^[0-7]+$/.test(text)) return NaN;
	return parseInt(text, 8);
}
/**
* A ustar archive's entries. Reads only: nothing is written here. A bad
* checksum, a truncated entry, or a header that can rename a later entry
* (pax `x`/`g`, GNU `L`/`K`) refuses the whole archive.
*/
function readTar(buf) {
	const entries = [];
	let off = 0;
	while (off + 512 <= buf.length) {
		const header = buf.subarray(off, off + 512);
		if (header.every((b) => b === 0)) break;
		let sum = 0;
		for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : header[i];
		if (octalField(header, 148, 8) !== sum) throw new JudgeRefusal("the frames tar has a bad header checksum: refused");
		const size = octalField(header, 124, 12);
		if (!Number.isSafeInteger(size)) throw new JudgeRefusal("the frames tar has a bad entry size: refused");
		const typeByte = header[156];
		const type = typeByte === 0 ? "0" : String.fromCharCode(typeByte);
		if ([
			"x",
			"g",
			"L",
			"K"
		].includes(type)) throw new JudgeRefusal(`the frames tar carries a ${type} header that can rename entries: refused`);
		const name = cString(header, 0, 100);
		const prefix = cString(header, 257, 6) === "ustar" ? cString(header, 345, 155) : "";
		const start = off + 512;
		const end = start + size;
		if (end > buf.length) throw new JudgeRefusal("the frames tar is truncated: refused");
		entries.push({
			name: prefix ? `${prefix}/${name}` : name,
			type,
			data: buf.subarray(start, end)
		});
		off = start + Math.ceil(size / 512) * 512;
	}
	return entries;
}
/**
* D6.2 — unpack the members the server listed, and only them. Every member
* is checked against the archive before the first byte is written: it must
* be in the tar exactly once, as a regular file (never a link), and land
* inside the evidence folder. Returns token → local path, bound by member.
*/
async function unpackFrames(tar, members, dir) {
	const entries = readTar(tar);
	const root = resolve(dir);
	const planned = [];
	for (const m of members) {
		const found = entries.filter((e) => e.name === m.path_in_tar);
		if (found.length === 0) throw new JudgeRefusal(`frames member ${m.path_in_tar} is not in the frames tar: refused`);
		if (found.length > 1) throw new JudgeRefusal(`frames member ${m.path_in_tar} appears twice in the frames tar: refused`);
		const entry = found[0];
		if (entry.type !== "0") throw new JudgeRefusal(`frames member ${m.path_in_tar} is not a regular file in the tar (a link or a folder): refused`);
		if (entry.data.length === 0) throw new JudgeRefusal(`frames member ${m.path_in_tar} is empty: refused`);
		const target = resolve(root, ...m.path_in_tar.split("/"));
		if (!target.startsWith(`${root}${sep}`)) throw new JudgeRefusal(`frames member ${m.path_in_tar} lands outside the evidence folder: refused`);
		planned.push({
			token: m.token,
			target,
			data: entry.data
		});
	}
	const paths = /* @__PURE__ */ new Map();
	for (const p of planned) {
		await mkdir(resolve(p.target, ".."), { recursive: true });
		await writeFile(p.target, p.data, { flag: "wx" });
		paths.set(p.token, p.target);
	}
	return paths;
}
/** Each token replaced literally (never as a pattern) by its value. */
function substitute(text, values) {
	let out = text;
	for (const [token, value] of values) out = out.split(token).join(value);
	return out;
}
function isExecutableFile(path$1) {
	try {
		if (!statSync(path$1).isFile()) return false;
		if (process.platform !== "win32") accessSync(path$1, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}
/** The judge's environment: this one, without the CLI's own credentials. */
function judgeEnv(own) {
	return Object.fromEntries(Object.entries(own).filter(([name]) => !CLI_CREDENTIAL_VARS.has(name.toUpperCase())));
}
/** This CLI's credentials: its variables and the stored login, none empty. */
function ownCredentials(own, stored) {
	return [
		...Object.entries(own).filter(([name]) => CLI_CREDENTIAL_VARS.has(name.toUpperCase())).map(([, value]) => value),
		stored?.access_token,
		stored?.refresh_token
	].filter((v) => typeof v === "string" && v !== "");
}
/**
* What the judge printed, without this CLI's credentials: the judge never
* gets them, but it can read files that hold one.
*/
function withoutOwnCredentials(text, own) {
	return own.reduce((s, value) => s.split(value).join("[REDACTED]"), text);
}
/** The masked end of the judge's stderr. */
function stderrTail(stderr, own) {
	return redactCiLogWindow(withoutOwnCredentials(stderr, own), STDERR_TAIL_CHARS);
}
/**
* The judge's whole stdout, masked as its stderr is. The answer is JSON, so
* the text between two escapes is masked on its own: the `n` of a `\n` would
* otherwise hide the start of a token right after it, and the backslash must
* keep the character it escapes for the answer to parse. After a literal
* backslash that character is a token's own first one, so the text is masked
* once more together with it; the character itself stays.
*/
function maskAnswer(stdout, own) {
	return withoutOwnCredentials(stdout, own).replace(/(\\+(?:u[0-9a-fA-F]{4}|[bfnrt])?|^)([^\\]*)/g, (_match, escape, text) => {
		const last = escape.slice(-1);
		const masked = redactCiLogTokens(last + redactCiLogTokens(text));
		return escape + masked.slice(masked.startsWith(last) ? last.length : 0);
	});
}
/**
* A variable of a COPIED environment. Windows ignores the case of a name
* (`Path`), which only `process.env` itself does for us.
*/
function envValue(env, name) {
	if (process.platform !== "win32") return env[name];
	const key = Object.keys(env).find((k) => k.toUpperCase() === name);
	return key === void 0 ? void 0 : env[key];
}
/**
* The judge program's absolute path: as given when it names a path, else the
* first match on the judge's PATH. A relative one is resolved here, from
* where the command was started, because the judge starts in the evidence
* folder. On Windows a name without an extension of PATHEXT is tried with
* each of them, never as it is (npm installs a script for other shells under
* the bare name), and a judge that is only there as a `.cmd` or `.bat` is
* refused: it cannot run without a shell, and the judge never runs through
* one.
*/
function findProgram(program, env) {
	let exts = [""];
	if (process.platform === "win32") {
		const known = (envValue(env, "PATHEXT") ?? ".EXE;.CMD;.BAT").split(";").filter((ext) => ext !== "");
		const name = program.toUpperCase();
		if (!known.some((ext) => name.endsWith(ext.toUpperCase()))) exts = known;
	}
	const candidates = program.includes("/") || program.includes("\\") ? exts.map((ext) => program + ext) : (envValue(env, "PATH") ?? "").split(delimiter).filter((d) => d !== "").flatMap((d) => exts.map((ext) => join(d, program + ext)));
	const needsShell = (path$1) => process.platform === "win32" && /\.(cmd|bat)$/i.test(path$1);
	const files = candidates.filter(isExecutableFile);
	const found = files.find((path$1) => !needsShell(path$1)) ?? files[0] ?? null;
	if (found && needsShell(found)) throw new JudgeRefusal(`${found} needs a shell to run, and the judge never runs through one: install a native ${program}`);
	return found && resolve(found);
}
/** Whether this command could run that judge program here, by the same rules. */
function canRunJudge(program) {
	try {
		return findProgram(program, process.env) !== null;
	} catch (error) {
		if (error instanceof JudgeRefusal) return false;
		throw error;
	}
}
/** Ends a process and everything it started (its group, on POSIX). */
function killTree(child) {
	if (child.pid === void 0) return;
	if (process.platform === "win32") {
		if (spawnSync(join(envValue(process.env, "SYSTEMROOT") ?? "C:\\Windows", "System32", "taskkill.exe"), [
			"/pid",
			String(child.pid),
			"/T",
			"/F"
		], {
			stdio: "ignore",
			windowsHide: true,
			timeout: EXIT_GRACE_MS,
			killSignal: "SIGKILL"
		}).status !== 0) child.kill("SIGKILL");
		return;
	}
	try {
		process.kill(-child.pid, "SIGKILL");
	} catch {}
}
/**
* One process, argv only (never a shell), its input piped to stdin. At the
* time limit, past `STDOUT_MAX_BYTES`, or when the command is interrupted,
* its whole tree is stopped and the run is refused: what it had printed is
* never read as an answer.
*/
function runProcess(file, args, input, { cwd, env, signal, startLimit }) {
	return new Promise((done, refuse) => {
		signal.throwIfAborted();
		const stdout = [];
		let stdoutBytes = 0;
		let stderr = Buffer.alloc(0);
		let exitCode = null;
		let refusal = null;
		let grace;
		let child;
		try {
			child = spawn(file, [...args], {
				cwd,
				env,
				shell: false,
				detached: process.platform !== "win32",
				stdio: [
					"pipe",
					"pipe",
					"pipe"
				],
				windowsHide: true
			});
		} catch (error) {
			done({
				exitCode: 127,
				stdout: stderr,
				stderr,
				spawnError: error
			});
			return;
		}
		/** Settles the run; a promise settles once, so a later call does nothing. */
		const finish = (code, spawnError) => {
			cancelLimit();
			clearTimeout(grace);
			signal.removeEventListener("abort", onAbort);
			child.stdout.destroy();
			child.stderr.destroy();
			if (refusal) {
				refuse(refusal);
				return;
			}
			done({
				exitCode: code,
				stdout: Buffer.concat(stdout),
				stderr,
				...spawnError ? { spawnError } : {}
			});
		};
		const finishSoon = () => {
			clearTimeout(grace);
			grace = setTimeout(() => {
				killTree(child);
				finish(exitCode ?? 1);
			}, EXIT_GRACE_MS);
		};
		const stop = (why) => {
			refusal = new JudgeRefusal(why);
			killTree(child);
			if (exitCode === null) finishSoon();
			else finish(exitCode);
		};
		const onAbort = () => stop("interrupted");
		signal.addEventListener("abort", onAbort, { once: true });
		const cancelLimit = startLimit(JUDGE_TIME_LIMIT_MS, () => stop(`the judge did not answer within ${JUDGE_TIME_LIMIT_MS / 6e4} minutes and was stopped. Run the judge program once by itself: if it asks for a login or an approval, give it, then run this command again`));
		child.stdout.on("data", (d) => {
			stdoutBytes += d.length;
			if (stdoutBytes > STDOUT_MAX_BYTES) {
				stop("the judge printed more than 64 MB and was stopped");
				return;
			}
			stdout.push(d);
		});
		child.stderr.on("data", (d) => {
			stderr = Buffer.concat([stderr, d]).subarray(-STDERR_KEEP_BYTES);
		});
		child.on("error", (error) => finish(127, error));
		child.on("exit", (code, killedBy) => {
			cancelLimit();
			exitCode = code ?? (killedBy ? 128 : 1);
			if (refusal) finish(exitCode);
			else finishSoon();
		});
		child.on("close", () => {
			if (process.platform !== "win32") killTree(child);
			finish(exitCode ?? 1);
		});
		child.stdin.on("error", () => {});
		child.stdin.end(input);
	});
}
/**
* D6.2 — run the judge as rendered: argv, the prompt on stdin or as the
* last argument, in the evidence folder. A `stream-json` judge's prompt is
* wrapped and its output filtered by the shared scripts, run as `node -e`.
*/
async function runJudge(deps, program, argv, prompt, invocation, options) {
	const node = deps.nodePath();
	const streamJson = invocation.output === "stream-json";
	let stdin = "";
	if (invocation.prompt_via === "stdin") {
		stdin = prompt;
		if (streamJson) {
			const wrapped = await runProcess(node, ["-e", STREAM_JSON_USER_LINE_SCRIPT], prompt, options);
			if (wrapped.exitCode !== 0) throw new JudgeRefusal(`the stream-json prompt wrap failed (exit ${wrapped.exitCode}): ${wrapped.stderr.toString("utf8").slice(-400)}`);
			stdin = wrapped.stdout;
		}
	} else if (Buffer.byteLength(prompt) > ARGV_TRANSPORT_MAX_BYTES) throw new JudgeRefusal(`the judge takes its prompt as one argument, and this one is ${Buffer.byteLength(prompt)} bytes, over the limit of ${ARGV_TRANSPORT_MAX_BYTES}. Record a shorter walk, or choose a UX flow judge that reads its prompt from stdin (codex or claude)`);
	const judged = await runProcess(program, invocation.prompt_via === "arg" ? [...argv.slice(1), prompt] : argv.slice(1), stdin, options);
	if (judged.spawnError) {
		if (judged.spawnError.code === "ENOENT") throw new JudgeRefusal(`${argv[0]} is not installed: install ${argv[0]} or run levr gates setup`);
		throw new JudgeRefusal(`${argv[0]} could not be started: ${judged.spawnError.message}`);
	}
	let stdout = judged.stdout.toString("utf8");
	let stderr = judged.stderr.toString("utf8");
	if (streamJson) {
		const filtered = await runProcess(node, ["-e", STREAM_JSON_RESULT_FILTER], judged.stdout, options);
		stdout = filtered.stdout.toString("utf8");
		stderr += filtered.stderr.toString("utf8");
	}
	return {
		exitCode: judged.exitCode,
		stdout,
		stderr
	};
}
/** A judge command as text: its argv, the prompt named, never pasted. */
function displayCommand({ argv, prompt_via }) {
	return `${argv.join(" ")}${prompt_via === "arg" ? "" : " <"} "<the UX flow prompt>"`;
}
/** The server's own words for a failed call: its message, else its body. */
function serverReason(error) {
	if (typeof error === "string") return error;
	if (isRecord(error)) {
		const m = error["message"];
		if (typeof m === "string") return m;
		if (isStringArray(m)) return m.join("; ");
		if (typeof error["reason"] === "string") return error["reason"];
	}
	return JSON.stringify(error) ?? "request failed";
}
/**
* `levr gates judge <issue> --link <uuid> --recording <id>` — see the file
* header. Exit 0 only when the server recorded PASS for this link.
*/
async function gatesJudgeHandler(flags, issue) {
	const deps = gatesJudgeDeps;
	const out = (s) => this.process.stdout.write(`${s}\n`);
	const fail = (message) => {
		this.logger.error(message);
		this.process.exitCode = 1;
	};
	const session = await deps.openSession(this, flags["workspace-id"]);
	if (!session) {
		this.process.exitCode = 1;
		return;
	}
	const resolved = await deps.resolveIssue(this, issue, session.workspaceId);
	if (!resolved) {
		this.process.exitCode = 1;
		return;
	}
	const issueId = resolved.issueId;
	const fetched = await deps.issueGateVerificationUxFlowInputV1({
		path: { id: issueId },
		query: {
			link_id: flags.link,
			recording_id: flags.recording
		}
	});
	if (fetched.error !== void 0 && fetched.error !== null) {
		const status = fetched.response?.status;
		fail(status === 409 ? serverReason(fetched.error) : `ux-flow-input failed (${String(status ?? "unknown")}): ${serverReason(fetched.error)}`);
		return;
	}
	const apiUrl = deps.apiUrl();
	const ownEnv = deps.env();
	const env = judgeEnv(ownEnv);
	const secrets = ownCredentials(ownEnv, deps.readCredentials());
	let input;
	let program;
	try {
		input = parseJudgeInput(fetched.data);
		checkTokens(input);
		for (const f of input.files) f.url = ownDownloadUrl(f.url, apiUrl);
		const bin = input.invocation.argv[0];
		const found = findProgram(bin, env);
		if (!found) throw new JudgeRefusal(`${bin} is not on PATH: install ${bin} or run levr gates setup`);
		program = found;
	} catch (error) {
		if (!(error instanceof JudgeRefusal)) throw error;
		fail(`${error.message}. Nothing was reported; the check is still open.`);
		return;
	}
	if (flags["dry-run"]) {
		out(JSON.stringify({
			dry_run: true,
			issue,
			link_id: flags.link,
			recording_id: flags.recording,
			input: input.input,
			invocation: {
				...input.invocation,
				prompt: `<the UX flow prompt, ${input.invocation.prompt.length} characters>`
			},
			judge_program: program,
			downloads: input.files.map(({ bytes: _bytes,...f }) => ({
				...f,
				url: unsigned(f.url)
			})),
			report_entry_shape: {
				gate_type: "ux_flow",
				link_id: flags.link,
				steps: [{
					command: displayCommand(input.invocation),
					exit_code: "<n>",
					stdout_tail: "<the whole judge stdout>",
					stderr_tail: `<last ${STDERR_TAIL_CHARS} chars>`,
					step_id: UX_FLOW_JUDGE_STEP_ID
				}],
				ux_flow_evidence: {
					...input.evidence,
					input: input.input
				}
			}
		}, null, 2));
		this.process.exitCode = 0;
		return;
	}
	const root = resolve(deps.tmpRoot());
	let evidenceDir = null;
	let privateTmp = null;
	let run = null;
	let refusal = "";
	const interrupt = new AbortController();
	const onSignal = (signal) => interrupt.abort(signal);
	for (const signal of STOP_SIGNALS) process.on(signal, onSignal);
	const ignore = () => {};
	const outputs = [process.stdout, process.stderr];
	for (const stream of outputs) stream.on("error", ignore);
	try {
		evidenceDir = await mkdtemp(join(root, "levr-ux-flow-"));
		const values = /* @__PURE__ */ new Map();
		for (const f of input.files) {
			let bytes;
			try {
				bytes = await download(deps, f, apiUrl, interrupt.signal);
			} catch (error) {
				if (error instanceof JudgeRefusal) throw error;
				throw new JudgeRefusal(error instanceof Error ? error.message : String(error));
			}
			if (f.kind === "video") {
				const path$1 = join(evidenceDir, "recording.webm");
				await writeFile(path$1, bytes, { flag: "wx" });
				values.set(f.token, path$1);
			} else for (const [token, path$1] of await unpackFrames(bytes, f.members, evidenceDir)) values.set(token, path$1);
		}
		values.set(UX_FLOW_EVIDENCE_DIR_PLACEHOLDER, evidenceDir);
		if (input.invocation.private_tmpdir) {
			privateTmp = await mkdtemp(join(root, "levr-ux-flow-tmp-"));
			env["TMPDIR"] = privateTmp;
		}
		const argv = input.invocation.argv.map((a) => substitute(a, values));
		const prompt = substitute(input.invocation.prompt, values);
		const command = displayCommand({
			...input.invocation,
			argv
		});
		const announce = `Running the judge (${program}): ${command}`;
		if (flags.json) this.process.stderr.write(`${announce}\n`);
		else out(announce);
		run = await runJudge(deps, program, argv, prompt, input.invocation, {
			cwd: evidenceDir,
			env,
			signal: interrupt.signal,
			startLimit: deps.startLimit
		});
	} catch (error) {
		if (!interrupt.signal.aborted) {
			if (!(error instanceof JudgeRefusal)) throw error;
			refusal = error.message;
		}
	} finally {
		for (const dir of [evidenceDir, privateTmp]) {
			if (!dir) continue;
			try {
				await deps.removeDir(dir);
			} catch (error) {
				this.process.stderr.write(`Could not remove the temporary folder ${dir}, which may hold the recording: delete it yourself (${error instanceof Error ? error.message : String(error)}).\n`);
			}
		}
		for (const signal of STOP_SIGNALS) process.off(signal, onSignal);
		for (const stream of outputs) stream.off("error", ignore);
	}
	if (interrupt.signal.aborted) refusal = `Interrupted (${String(interrupt.signal.reason)})`;
	if (refusal !== "" || !run) {
		fail(`${refusal}. Nothing was reported; the check is still open.`);
		return;
	}
	secrets.push(...ownCredentials({}, deps.readCredentials()));
	const stdout = maskAnswer(run.stdout, secrets);
	const stderr = stderrTail(run.stderr, secrets);
	const showStderr = () => {
		if (stderr.trim() === "") return;
		this.process.stderr.write(`The end of the judge's error output:\n${stderr.trimEnd()}\n`);
	};
	const result = {
		gate_type: "ux_flow",
		link_id: flags.link,
		steps: [{
			command: displayCommand(input.invocation),
			exit_code: run.exitCode,
			stdout_tail: stdout,
			stderr_tail: stderr,
			step_id: UX_FLOW_JUDGE_STEP_ID
		}],
		ux_flow_evidence: {
			...input.evidence,
			input: input.input
		}
	};
	if (run.exitCode !== 0) {
		if (!flags.json) out(`The judge exited ${run.exitCode}; reporting its answer as is.`);
		showStderr();
	}
	try {
		await session.refreshAuth();
	} catch (error) {
		if (!(error instanceof TransientRefreshError)) {
			fail(`${error instanceof Error ? error.message : String(error)}\nNothing was reported; the check is still open.`);
			return;
		}
		this.process.stderr.write("The login could not be renewed just now; reporting with the current one.\n");
	}
	const failUnknown = (why) => fail(`gate-results failed: ${why}. The verdict may or may not have been recorded. Check with levr gates status ${issue} before you judge this recording again.`);
	let reported;
	try {
		reported = await deps.issueGateVerificationReportGateResultsV1({
			path: { id: issueId },
			body: { results: [result] }
		});
	} catch (error) {
		failUnknown(error instanceof Error ? error.message : String(error));
		return;
	}
	if (reported.error !== void 0 && reported.error !== null) {
		const status = reported.response?.status;
		if (status === void 0 || status >= 500) {
			failUnknown(status === void 0 ? "no answer from the server" : `HTTP ${status}: ${serverReason(reported.error)}`);
			return;
		}
		if (status === 422 && run.exitCode === 0) showStderr();
		fail(`${status === 422 ? "" : `gate-results failed (${status}): `}${serverReason(reported.error)}\nNothing was recorded: running the same command again re-judges the same recording (the check stays open).`);
		return;
	}
	const receipt = (isRecord(reported.data) ? reported.data["receipts"] ?? [] : []).find((r) => r.link_id === flags.link);
	const recordedPass = receipt?.accepted === true && receipt.recorded_status === "pass";
	this.process.exitCode = recordedPass ? 0 : 1;
	if (flags.json) {
		out(JSON.stringify({
			...isRecord(reported.data) ? reported.data : {},
			judge_answer: stdout
		}, null, 2));
		return;
	}
	if (!receipt) {
		this.logger.error(`The server returned no receipt for link ${flags.link}: nothing is known to be recorded.`);
		return;
	}
	if (receipt.accepted !== true) {
		this.logger.error(`Not recorded${receipt.code ? ` (${receipt.code})` : ""}: ${receipt.reason ?? "no reason given"}`);
		return;
	}
	const verdict = String(receipt.recorded_status ?? "unknown").toUpperCase();
	out(`${issue} [${flags.link}]: verdict ${verdict} recorded (input ${input.input}).`);
	if (receipt.reason) out(receipt.reason);
	out(receipt.ux_flow_retry === true ? "This run's answer, not recorded now (it may differ from the recorded verdict above):" : "Judge's answer:");
	const answer = stdout.replace(/\r?\n$/, "");
	out(answer === "" ? "(the judge printed nothing)" : answer);
	out(`Evidence (${[
		`recording ${input.evidence.recording_id}`,
		`trace ${input.evidence.trace_id}`,
		...input.evidence.frames_id ? [`frames ${input.evidence.frames_id}`] : []
	].join(", ")}) attached to the result` + (receipt.attempt_run_id ? ` in run ${receipt.attempt_run_id}.` : "."));
}

//#endregion
export { canRunJudge, gatesJudgeDeps, gatesJudgeHandler };