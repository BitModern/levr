import "./package-DwXtSx7u.js";
import { client } from "./dist-B7I1oxhj.js";
import "./sdk-client-CpTIq_lF.js";
import { issueFindAllV1 } from "./functions-BOpciQAR.js";
import "./token-refresh-DW_zuWTM.js";
import "./env-uauulv-y.js";
import "./resolve-token-BKpg5Cdj.js";
import "./workspace-store-jCQFiXsz.js";
import "./resolve-workspace-DI7zNM0B.js";
import "./dist-Cq3RR4n9.js";
import { connect } from "./connect-BL5Pp9jP.js";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { rm, stat, writeFile } from "node:fs/promises";
import open$1 from "open";

//#region ../proof-video/dist/adapters/audio/exec.js
/** A failed subprocess: its command, exit code and the tail of stderr. */
var ProcessError = class extends Error {
	command;
	exitCode;
	stderrTail;
	constructor(command, exitCode, stderrTail) {
		super(`${command} failed (exit ${String(exitCode)})${stderrTail ? `: ${stderrTail}` : ""}`);
		this.command = command;
		this.exitCode = exitCode;
		this.stderrTail = stderrTail;
		this.name = "ProcessError";
	}
};
const MAX_BUFFER = 64 * 1024 * 1024;
const execFileRunner = (command, args, options) => new Promise((resolve$1, reject) => {
	execFile(command, [...args], {
		maxBuffer: MAX_BUFFER,
		timeout: options?.timeoutMs ?? 0
	}, (error, stdout, stderr) => {
		if (error) {
			reject(new ProcessError(command, error.code ?? null, String(stderr).trim().slice(-2e3)));
			return;
		}
		resolve$1({
			stdout: String(stdout),
			stderr: String(stderr)
		});
	});
});

//#endregion
//#region ../proof-video/dist/domain/budget.js
/**
* Length profiles and the budget rule (ENG-7788 D1.3-R2, arch R2-1).
*
* PURE DOMAIN: no framework, filesystem or network imports.
*
* `PROFILE_LIMITS` is the ONE table of caps and budgets. The cap is the
* longest a published video of that profile may be; the budget is the cap
* minus a margin of max(5 s, 3 %), and is what a script must fit before it is
* rendered. Nothing else in this package spells a cap or a budget: read it
* from here. help-content keeps its own copy of the caps (it stays plain zod
* with no proof-video import), and D4 checks the two agree.
*/
const PROFILES = [
	"short",
	"standard",
	"deep"
];
const PROFILE_LIMITS = {
	short: {
		capS: 120,
		budgetS: 114
	},
	standard: {
		capS: 240,
		budgetS: 230
	},
	deep: {
		capS: 480,
		budgetS: 465
	}
};
/** The ceiling for any video duration a schema accepts: the largest cap. */
const MAX_CAP_S = Math.max(...PROFILES.map((profile) => PROFILE_LIMITS[profile].capS));

//#endregion
//#region ../proof-video/dist/renderer/encode-plan.js
/** The attachment cap a proof video must fit under. */
const MAX_PROOF_VIDEO_BYTES = 50 * 1024 * 1024;
/** Narration audio bitrate. */
const AUDIO_KBPS = 96;
/** Never encode video below this; under it a screen capture is unreadable. */
const MIN_VIDEO_KBPS = 150;
/** Never above this either: a screen capture gains nothing past it. */
const MAX_VIDEO_KBPS = 4e3;
/** Share of the byte budget left for the container and rate-control overshoot. */
const CONTAINER_MARGIN = .1;
/** The longest video a profile may publish, in ms (the cap, never the budget). */
function profileCapMs(profile) {
	return PROFILE_LIMITS[profile].capS * 1e3;
}
var ProofDurationError = class extends Error {
	durationMs;
	capMs;
	constructor(durationMs, capMs) {
		super(`The video runs ${(durationMs / 1e3).toFixed(1)} s, over the ${capMs / 1e3} s maximum of its profile. Shorten the script or choose a longer profile.`);
		this.durationMs = durationMs;
		this.capMs = capMs;
		this.name = "ProofDurationError";
	}
};
var ProofSizeError = class extends Error {
	constructor(message) {
		super(message);
		this.name = "ProofSizeError";
	}
};
/**
* Passes when `durationMs` is at most the profile's cap. Strict, never
* rounded: one millisecond over fails. A duration that is not a finite,
* positive number fails too.
*/
function assertWithinDuration(profile, durationMs) {
	const capMs = profileCapMs(profile);
	if (!Number.isFinite(durationMs) || durationMs <= 0) throw new ProofDurationError(Number.isFinite(durationMs) ? durationMs : 0, capMs);
	if (durationMs > capMs) throw new ProofDurationError(durationMs, capMs);
}
/**
* The bitrate that fits `durationMs` under `maxBytes`, scaled by `factor`
* (a retry after an overshoot passes less than 1).
*/
function planEncode(durationMs, maxBytes = MAX_PROOF_VIDEO_BYTES, factor = 1) {
	if (!Number.isFinite(durationMs) || durationMs <= 0) throw new RangeError(`duration must be a positive number of ms, got ${String(durationMs)}`);
	if (!Number.isFinite(maxBytes) || maxBytes <= 0) throw new RangeError(`maxBytes must be a positive number, got ${String(maxBytes)}`);
	if (!Number.isFinite(factor) || factor <= 0 || factor > 1) throw new RangeError(`factor must be in (0, 1], got ${String(factor)}`);
	const seconds$1 = durationMs / 1e3;
	const totalKbps = maxBytes * 8 * (1 - CONTAINER_MARGIN) / seconds$1 / 1e3;
	const videoKbps = Math.floor(Math.min(totalKbps - AUDIO_KBPS, MAX_VIDEO_KBPS) * factor);
	if (videoKbps < MIN_VIDEO_KBPS) throw new ProofSizeError(`A ${seconds$1.toFixed(1)} s video cannot fit under ${Math.floor(maxBytes / (1024 * 1024))} MiB at a readable quality.`);
	return {
		videoKbps,
		audioKbps: AUDIO_KBPS,
		maxRateKbps: videoKbps,
		bufSizeKbps: videoKbps * 2
	};
}

//#endregion
//#region ../proof-video/dist/renderer/webvtt.js
/**
* ENG-9617 D9 (ENG-15724) — WebVTT captions for a narrated proof video.
*
* PURE: one cue per beat, back to back from 0, each as long as its voiced
* audio. A NaN, negative or infinite duration is refused (it would slip past
* every comparison and write a cue that never ends).
*/
function requireDurationMs(label, value) {
	if (!Number.isFinite(value) || value < 0) throw new RangeError(`${label} must be a finite, non-negative number of milliseconds, got ${String(value)}`);
	return value;
}
/** Back-to-back cues, one per beat. */
function cuesFor(beats) {
	const cues = [];
	let at = 0;
	beats.forEach((beat, i) => {
		const d = Math.round(requireDurationMs(`beat ${i + 1} duration`, beat.durationMs));
		cues.push({
			startMs: at,
			endMs: at + d,
			text: beat.text
		});
		at += d;
	});
	return cues;
}
/** `HH:MM:SS.mmm`, the WebVTT timestamp form. */
function vttTimestamp(ms) {
	const total = Math.round(requireDurationMs("timestamp", ms));
	const h = Math.floor(total / 36e5);
	const m = Math.floor(total % 36e5 / 6e4);
	const s = Math.floor(total % 6e4 / 1e3);
	const milli = total % 1e3;
	const two = (n) => String(n).padStart(2, "0");
	return `${two(h)}:${two(m)}:${two(s)}.${String(milli).padStart(3, "0")}`;
}
/**
* Cue text may not contain a blank line or the `-->` arrow (either would end
* or corrupt the cue); runs of whitespace collapse to one space.
*/
function cueText(text) {
	return text.replace(/-->/g, "->").replace(/\s+/g, " ").trim();
}
/** The WebVTT document for `beats`. Beats with no text get no cue. */
function buildWebVtt(beats) {
	const lines = ["WEBVTT", ""];
	let n = 0;
	for (const cue of cuesFor(beats)) {
		const text = cueText(cue.text);
		if (!text || cue.endMs <= cue.startMs) continue;
		n += 1;
		lines.push(String(n), `${vttTimestamp(cue.startMs)} --> ${vttTimestamp(cue.endMs)}`, text, "");
	}
	return lines.join("\n");
}

//#endregion
//#region ../proof-video/dist/renderer/render.js
/** Longest edge of the output; a larger capture is scaled down. */
const MAX_WIDTH = 1920;
const FPS = 30;
/** One retry after an overshoot, at this share of the first bitrate. */
const RETRY_FACTOR = .75;
/**
* Written to the MP4's `comment` tag, so a downloaded video still says its
* voice is AI: the label beside the player stays in Levr. Every beat of this
* renderer is voiced by AI, so the tag is unconditional.
*/
const AI_VOICE_TAG = "Narration: AI voice";
function seconds(ms) {
	return (ms / 1e3).toFixed(3);
}
/**
* The ffmpeg arguments for one encode, `outMs` long: the video holds its last
* frame and the audio is padded with silence up to it. Exported for the tests.
*/
function ffmpegArgs(input, outMs, plan, outPath) {
	const n = input.beats.length;
	const audioIn = input.beats.flatMap((b) => ["-i", b.audioPath]);
	const normalized = input.beats.map((_, i) => `[${i + 1}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=mono[a${i}]`).join(";");
	const concat = `${input.beats.map((_, i) => `[a${i}]`).join("")}concat=n=${n}:v=0:a=1,apad[a]`;
	const video = `[0:v]scale=w=trunc(min(${MAX_WIDTH}\\,iw)/2)*2:h=-2,tpad=stop_mode=clone:stop_duration=${seconds(outMs)},fps=${FPS},format=yuv420p[v]`;
	return [
		"-y",
		"-hide_banner",
		"-loglevel",
		"error",
		"-i",
		input.capturePath,
		...audioIn,
		"-filter_complex",
		`${video};${normalized};${concat}`,
		"-map",
		"[v]",
		"-map",
		"[a]",
		"-t",
		seconds(outMs),
		"-c:v",
		"libx264",
		"-preset",
		"veryfast",
		"-b:v",
		`${plan.videoKbps}k`,
		"-maxrate",
		`${plan.maxRateKbps}k`,
		"-bufsize",
		`${plan.bufSizeKbps}k`,
		"-c:a",
		"aac",
		"-b:a",
		`${plan.audioKbps}k`,
		"-metadata",
		`comment=${AI_VOICE_TAG}`,
		"-movflags",
		"+faststart",
		outPath
	];
}
/** The duration of a media file in ms, from ffprobe. */
async function probeDurationMs(file, deps = {}) {
	const { stdout } = await (deps.run ?? execFileRunner)(deps.ffprobe ?? "ffprobe", [
		"-v",
		"error",
		"-show_entries",
		"format=duration",
		"-of",
		"default=noprint_wrappers=1:nokey=1",
		file
	]);
	const value = Number(stdout.trim());
	if (stdout.trim() === "" || !Number.isFinite(value) || value <= 0) throw new Error(`ffprobe reported no usable duration for ${file}`);
	return Math.round(value * 1e3);
}
/**
* Renders the proof video. Throws `ProofDurationError` over the profile's
* maximum (before encoding), `ProofSizeError` when it cannot fit the cap.
*/
async function renderProofVideo(input, deps = {}) {
	if (input.beats.length === 0) throw new Error("A proof video needs at least one voiced beat.");
	const totalMs = input.beats.reduce((sum, b) => {
		if (!Number.isFinite(b.durationMs) || b.durationMs <= 0) throw new RangeError(`Every beat needs a positive duration, got ${String(b.durationMs)}`);
		return sum + b.durationMs;
	}, 0);
	assertWithinDuration(input.profile, totalMs);
	const run = deps.run ?? execFileRunner;
	const maxBytes = input.maxBytes ?? MAX_PROOF_VIDEO_BYTES;
	const videoPath = join(input.outDir, "proof.mp4");
	const captionsPath = join(input.outDir, "proof.vtt");
	const firstPlan = planEncode(totalMs, maxBytes, 1);
	const captureMs = await probeDurationMs(input.capturePath, deps);
	assertWithinDuration(input.profile, captureMs);
	const outMs = Math.max(totalMs, captureMs);
	const plannedFirst = outMs === totalMs ? firstPlan : planEncode(outMs, maxBytes, 1);
	await writeFile(captionsPath, buildWebVtt(input.beats), "utf8");
	let bytes = 0;
	for (const factor of [1, RETRY_FACTOR]) {
		const plan = factor === 1 ? plannedFirst : planEncode(outMs, maxBytes, factor);
		await run(deps.ffmpeg ?? "ffmpeg", ffmpegArgs(input, outMs, plan, videoPath));
		bytes = (await stat(videoPath)).size;
		if (bytes <= maxBytes) break;
	}
	if (bytes > maxBytes) throw new ProofSizeError(`The rendered video is ${bytes} bytes, over the ${maxBytes}-byte attachment cap even after a smaller re-encode.`);
	const durationMs = await probeDurationMs(videoPath, deps);
	try {
		assertWithinDuration(input.profile, durationMs);
	} catch (err) {
		await rm(videoPath, { force: true });
		throw err;
	}
	return {
		videoPath,
		captionsPath,
		durationMs,
		bytes
	};
}

//#endregion
//#region src/commands/proof/proofApiError.ts
/**
* ENG-9617 D9 (ENG-15724) — the error every non-2xx proof answer becomes.
*
* Its own module so the handler can tell refusals apart (`status`, and the
* Levr `code` from the body's `error` field, e.g. `session_already_published`)
* without importing the SDK-backed routes.
*/
var ProofApiError = class extends Error {
	constructor(status, message, code = null) {
		super(message);
		this.status = status;
		this.code = code;
		this.name = "ProofApiError";
	}
};
/** True when `err` is a proof answer with this status and Levr code. */
function isProofRefusal(err, status, code) {
	return err instanceof ProofApiError && err.status === status && err.code === code;
}

//#endregion
//#region src/commands/proof/proofApi.ts
const BEARER = [{
	scheme: "bearer",
	type: "http"
}];
/** The server's message from an error body, else the HTTP status. */
function messageOf(status, error) {
	if (error && typeof error === "object") {
		const m = error.message;
		if (typeof m === "string" && m) return m;
		if (Array.isArray(m) && m.length) return m.map(String).join("; ");
	}
	if (typeof error === "string" && error) return error;
	return `HTTP ${status}`;
}
/** The Levr refusal code from an error body (`error`), if there is one. */
function codeOf(error) {
	if (error && typeof error === "object") {
		const c = error.error;
		if (typeof c === "string" && c) return c;
	}
	return null;
}
async function call(url, path$1, body, method = "post") {
	const result = await client[method]({
		url,
		...path$1 ? { path: path$1 } : {},
		...body === void 0 ? {} : { body },
		security: BEARER
	});
	if (!result.ok) {
		const status = result.response.status;
		throw new ProofApiError(status, messageOf(status, result.error), codeOf(result.error));
	}
	return result.data;
}
/** An issue identifier (ENG-42) or UUID → the issue's id. */
async function resolveIssueId(issue) {
	if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(issue)) return issue;
	const found = await issueFindAllV1({ query: {
		"filter.identifier": [`$eq:${issue}`],
		limit: 1
	} });
	const row = found.data?.data?.[0];
	if (found.error || !row) throw new ProofApiError(found.response?.status ?? 404, `Issue ${issue} not found in this workspace.`);
	return row.id;
}
function openProofSession(body) {
	return call("/v1/proof/sessions", void 0, body);
}
function approveProofScript(sessionId, body) {
	return call("/v1/proof/sessions/{id}/approve-script", { id: sessionId }, body);
}
function voiceProofBeat(sessionId, body) {
	return call("/v1/proof/sessions/{id}/beats", { id: sessionId }, body);
}
function publishProof(sessionId, body) {
	return call("/v1/proof/sessions/{id}/publish", { id: sessionId }, body);
}
/**
* Uploads one file as a staged upload bound to the proof session
* (`related_type=staged`, `pending_entity_id` = the session id): publish
* accepts only uploads bound to its own session.
*/
async function uploadStagedProofFile(upload) {
	const form = new FormData();
	form.append("related_type", "staged");
	form.append("pending_entity_id", upload.sessionId);
	form.append("file", new Blob([upload.bytes], { type: upload.mimeType }), upload.fileName);
	return call("/v1/attachment/upload", void 0, form);
}

//#endregion
//#region src/commands/proof/proofHandler.ts
const DEFAULT_PROOF_DIR = ".levr/proof";
/** Characters one beat may have (the proxy refuses more). */
const MAX_BEAT_CHARACTERS = 600;
const NARRATION_DISCLOSURE = "Script text leaves this machine: each beat that changed is sent to Levr for narration. Levr stores hashes and counts, never the text or the audio.";
/** A session's recording mode: anything but tabcapture is screencast. */
function captureModeOfSession(mode) {
	return mode === "tabcapture" ? "tabcapture" : "screencast";
}
const ALREADY_PUBLISHED = "This proof session is already published; run `levr proof start` again to publish another video.";
/** A refusal: its message is printed and the command exits 1. */
var ProofRefusal = class extends Error {};
function sha256(data) {
	return createHash("sha256").update(data).digest("hex");
}
/** Characters as the proxy counts them: code points. */
function countCharacters(text) {
	return Array.from(text).length;
}
/**
* The approved-script hash: SHA-256 of the beat texts in order, as a JSON
* array. Editing, adding, removing or reordering a beat changes it.
*/
function scriptHash(texts) {
	return sha256(JSON.stringify(texts));
}
/**
* The `--voice` flag as given (ENG-20635, F-005): undefined when it was left
* out, else the id. An empty or blank `--voice ""` is refused here with a
* clear error, before anything is sent: it is never dropped silently (which
* would narrate with the saved voice instead of the one asked for).
*/
function explicitVoice(voice$1) {
	if (voice$1 === void 0) return void 0;
	if (voice$1.trim() === "") throw new ProofRefusal("--voice needs a voice id. Leave --voice out to use the voice chosen at start, your preference or the workspace default.");
	return voice$1;
}
/**
* The cache key of a voiced beat: its text and the voice it is voiced with,
* or, when the server picks the voice, the session it was voiced in.
*/
function beatKey(text, voice$1) {
	return sha256(JSON.stringify([text, voice$1]));
}
function dirOf(flags) {
	return resolve(flags.dir ?? DEFAULT_PROOF_DIR);
}
function readJson(file) {
	return JSON.parse(readFileSync(file, "utf8"));
}
/** Written to a temp file and renamed, so a crash never leaves half a file. */
function writeJson(file, value) {
	const tmp = `${file}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
	renameSync(tmp, file);
}
function loadSession(dir) {
	const file = join(dir, "session.json");
	if (!existsSync(file)) throw new ProofRefusal(`No proof session in ${dir}. Run \`levr proof start <ISSUE>\` first, or pass --dir.`);
	return readJson(file);
}
function loadScript(dir) {
	const file = join(dir, "script.json");
	if (!existsSync(file)) throw new ProofRefusal(`No script.json in ${dir}.`);
	let parsed;
	try {
		parsed = JSON.parse(readFileSync(file, "utf8"));
	} catch (err) {
		throw new ProofRefusal(`script.json is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
	}
	const beats = parsed?.beats;
	if (!Array.isArray(beats) || beats.length === 0) throw new ProofRefusal("script.json needs a non-empty \"beats\" array of { \"text\": \"...\" }.");
	return beats.map((beat, i) => {
		const text = beat?.text;
		if (typeof text !== "string" || text.trim() === "") throw new ProofRefusal(`Beat ${i + 1} has no text.`);
		return text;
	});
}
/** The current script, refused unless it is the approved one. */
function approvedScript(dir, session) {
	const texts = loadScript(dir);
	if (!session.script_hash) throw new ProofRefusal("The script is not approved. Run `levr proof approve-script` first.");
	if (scriptHash(texts) !== session.script_hash) throw new ProofRefusal("script.json changed since it was approved. Run `levr proof approve-script` again.");
	return texts;
}
function loadCache(dir) {
	const file = join(dir, "beats", "cache.json");
	return existsSync(file) ? readJson(file) : {};
}
function extensionFor(mimeType) {
	if (mimeType.includes("mpeg") || mimeType.includes("mp3")) return "mp3";
	if (mimeType.includes("wav")) return "wav";
	if (mimeType.includes("ogg") || mimeType.includes("opus")) return "ogg";
	if (mimeType.includes("aac") || mimeType.includes("mp4")) return "m4a";
	return "audio";
}
function findCapture(dir) {
	const name = readdirSync(dir).find((f) => /^capture\.(webm|mp4|mov|mkv)$/i.test(f));
	return name ? join(dir, name) : void 0;
}
function fileSha(file) {
	return sha256(readFileSync(file));
}
/**
* A file named by one of the JSON records in the working directory, refused
* unless it is a plain file name that stays inside `base` (ENG-19999): a
* hand-edited cache.json or render.json cannot point a read or a write at
* `../anything` or an absolute path.
*/
function contained(base, name) {
	if (typeof name !== "string" || name === "" || name === "." || name === ".." || name !== basename(name) || name.includes("/") || name.includes("\\")) throw new ProofRefusal(`${String(name)} is not a file name inside ${base}. Run that stage again to rewrite its record.`);
	const full = resolve(base, name);
	if (!full.startsWith(resolve(base) + sep)) throw new ProofRefusal(`${name} is outside ${base}.`);
	return full;
}
/** The same file, through symbolic links; null when it does not exist. */
function realOrNull(path$1) {
	try {
		return realpathSync(path$1);
	} catch {
		return null;
	}
}
function errorText(err) {
	return err instanceof Error ? err.message : String(err);
}
/**
* Runs one stage: a refusal or any failure is printed and exits 1.
*/
async function stage(ctx, body) {
	try {
		await body();
	} catch (err) {
		ctx.logger.error(errorText(err));
		ctx.process.exitCode = 1;
	}
}
async function requireConnection(ctx, workspaceId) {
	return connect(ctx, workspaceId);
}
const SCRIPT_TEMPLATE = { beats: [{ text: "Say what the change is for, in one sentence." }, { text: "Show it working: narrate what the viewer sees." }] };
async function start(flags, issue) {
	await stage(this, async () => {
		const voiceId = explicitVoice(flags.voice);
		if (!await requireConnection(this, flags["workspace-id"])) return;
		const dir = dirOf(flags);
		const issueId = await resolveIssueId(issue);
		if (flags["tab-capture"] && flags["no-tab-capture"]) throw new ProofRefusal("Pass --tab-capture or --no-tab-capture, not both.");
		const publishMode = flags.add ? "add" : "replace";
		const tabCapture = flags["tab-capture"] ? true : flags["no-tab-capture"] ? false : void 0;
		const view = await openProofSession({
			issue_id: issueId,
			...flags.profile ? { profile: flags.profile } : {},
			...flags.language ? { language: flags.language } : {},
			publish_mode: publishMode,
			...tabCapture === void 0 ? {} : { capture_mode: tabCapture ? "tabcapture" : "screencast" },
			...voiceId !== void 0 ? { voice_id: voiceId } : {}
		});
		const captureMode = captureModeOfSession(view.capture_mode);
		mkdirSync(dir, { recursive: true });
		const ignore = join(dir, ".gitignore");
		if (!existsSync(ignore)) writeFileSync(ignore, "# levr proof working files: screen recording, narration, video.\n*\n");
		const state = {
			session_id: view.id,
			issue,
			issue_id: view.issue_id,
			profile: view.profile,
			publish_mode: view.publish_mode,
			script_cap: view.script_cap,
			session_cap: view.session_cap,
			max_seconds: view.max_seconds,
			script_hash: null,
			approved_characters: null,
			capture_mode: captureMode,
			voice_id: view.voice_id ?? null
		};
		writeJson(join(dir, "session.json"), state);
		for (const stale of [
			"render.json",
			"approval.json",
			"publish.json"
		]) rmSync(join(dir, stale), { force: true });
		const scriptFile = join(dir, "script.json");
		if (!existsSync(scriptFile)) writeJson(scriptFile, SCRIPT_TEMPLATE);
		this.logger.success(`Proof session ${view.id} opened for ${issue} (${view.profile}: up to ${view.script_cap} script characters, ${view.max_seconds} s).`);
		this.logger.info(view.publish_mode === "add" ? "Session opened in add mode. `levr proof publish` still replaces the issue’s current proof video unless you pass --add to it as well: run `levr proof publish --add` to keep it." : "Publishing will replace the issue’s current proof video (pass --add to `levr proof publish` to keep it).");
		this.logger.info(captureMode === "tabcapture" ? "Recording mode: tabcapture (each recording needs a click on Allow tab capture in the Levr side panel)." : "Recording mode: screencast (no click needed).");
		this.logger.info(`Write the narration in ${scriptFile}, one beat per step, then run \`levr proof approve-script\`.`);
	});
}
/**
* A shell in a browser tab, for recording terminal work with Levr Browser:
* this machine only (-i), no other site's pages (-O), one viewer (-m 1), and
* a fresh password per recording (-c), kept in a private file and out of the
* output (-d 3: ttyd's default log prints it). noclobber: a second start
* while one runs stops and leaves the first one's file (ENG-24812). The
* client, the agent tool and the help page give the same command;
* proofHandler.test.ts compares them.
*/
const BROWSER_TERMINAL_COMMAND = "(umask 077; set -o noclobber; p=$(openssl rand -hex 16) && echo \"$p\" > ~/.levr-ttyd) && { ttyd -d 3 -W -O -m 1 -c \"levr:$(cat ~/.levr-ttyd)\" -i 127.0.0.1 -p 7681 bash; rm -f ~/.levr-ttyd; }";
async function approveScript(flags) {
	await stage(this, async () => {
		const dir = dirOf(flags);
		const session = loadSession(dir);
		const texts = loadScript(dir);
		texts.forEach((text, i) => {
			const n = countCharacters(text);
			if (n > MAX_BEAT_CHARACTERS) throw new ProofRefusal(`Beat ${i + 1} has ${n} characters; a beat may have at most ${MAX_BEAT_CHARACTERS}. Split it.`);
		});
		const characters = texts.reduce((n, t) => n + countCharacters(t), 0);
		if (characters > session.script_cap) throw new ProofRefusal(`The script has ${characters} characters, over the ${session.script_cap}-character cap of the ${session.profile} profile. Shorten it, or start a session with a longer --profile.`);
		if (!await requireConnection(this, flags["workspace-id"])) return;
		const hash = scriptHash(texts);
		const view = await approveProofScript(session.session_id, {
			script_hash: hash,
			characters,
			profile: session.profile
		});
		writeJson(join(dir, "session.json"), {
			...session,
			script_hash: hash,
			approved_characters: view.approved_characters ?? characters
		});
		this.logger.success(`Script approved: ${texts.length} beats, ${characters} of ${session.script_cap} characters (hash ${hash.slice(0, 12)}).`);
	});
}
async function voice(flags) {
	await stage(this, async () => {
		const voiceId = explicitVoice(flags.voice);
		const dir = dirOf(flags);
		const session = loadSession(dir);
		const texts = approvedScript(dir, session);
		const beatsDir = join(dir, "beats");
		mkdirSync(beatsDir, { recursive: true });
		const cache = loadCache(dir);
		const cacheFile = join(beatsDir, "cache.json");
		const cacheVoice = voiceId ?? session.voice_id ?? `session:${session.session_id}`;
		const pending = texts.map((text, index) => ({
			text,
			index,
			key: beatKey(text, cacheVoice)
		})).filter(({ text, index, key }) => {
			const hit = cache[String(index)];
			return !(hit && hit.key === key && hit.text_sha256 === sha256(text) && existsSync(contained(beatsDir, hit.file)));
		});
		if (pending.length === 0) {
			this.logger.success("Every beat is already voiced; nothing was sent.");
			return;
		}
		this.process.stdout.write(`${NARRATION_DISCLOSURE}\n`);
		if (!await requireConnection(this, flags["workspace-id"])) return;
		for (const beat of pending) {
			let voiced;
			try {
				voiced = await voiceProofBeat(session.session_id, {
					script_hash: session.script_hash,
					beat_index: beat.index,
					text: beat.text,
					...voiceId !== void 0 ? { voice_id: voiceId } : {}
				});
			} catch (err) {
				throw new ProofRefusal(`Voicing beat ${beat.index + 1} failed: ${errorText(err)}. The beats already voiced are kept; run \`levr proof voice\` again to send only the rest.`);
			}
			const file = `${beat.index}.${extensionFor(voiced.mime_type)}`;
			writeFileSync(join(beatsDir, file), Buffer.from(voiced.audio_base64, "base64"));
			cache[String(beat.index)] = {
				key: beat.key,
				text_sha256: sha256(beat.text),
				file,
				duration_ms: voiced.duration_ms
			};
			writeJson(cacheFile, cache);
			this.logger.info(`Beat ${beat.index + 1} voiced (${voiced.characters_used} of ${voiced.session_cap} session characters used).`);
		}
		this.logger.success(`${pending.length} of ${texts.length} beats voiced. Next: \`levr proof capture\`.`);
	});
}
async function capture(flags) {
	await stage(this, () => {
		const dir = dirOf(flags);
		const session = loadSession(dir);
		if (flags.file) {
			const source = resolve(flags.file);
			const ext = /\.(webm|mp4|mov|mkv)$/i.exec(source)?.[1]?.toLowerCase();
			if (!ext || !existsSync(source)) throw new ProofRefusal(`${flags.file} is not a .webm, .mp4, .mov or .mkv file.`);
			const existing = findCapture(dir);
			const target = join(dir, `capture.${ext}`);
			if (existing && realOrNull(existing) === realOrNull(source)) {
				this.logger.success(`${existing} is already the capture.`);
				return;
			}
			const tmp = `${target}.tmp`;
			try {
				writeFileSync(tmp, readFileSync(source));
				renameSync(tmp, target);
			} catch (err) {
				rmSync(tmp, { force: true });
				throw err;
			}
			if (existing && existing !== target) rmSync(existing, { force: true });
			this.logger.success(`Capture saved as ${target}.`);
			return;
		}
		const lines = [
			"Record the screen with Levr Browser while you walk through the change:",
			...captureModeOfSession(session.capture_mode) === "tabcapture" ? ["  1. In your AI client, call browser_start_recording with mode: 'tabcapture' on the tab that shows the feature,", "     then click Allow tab capture in the Levr side panel within 2 minutes."] : ["  1. In your AI client, call browser_start_recording with mode: 'screencast' on the tab that shows the feature."],
			"  2. Perform each beat of script.json in order, at the pace you would narrate it.",
			"  3. Call browser_stop_recording and save the recording.",
			`  4. Run \`levr proof capture --file <recording>\` to put it in ${dir}.`,
			"If the change runs only in a terminal, record a terminal opened in the browser:",
			`  - Install ttyd (macOS: brew install ttyd), then run \`${BROWSER_TERMINAL_COMMAND}\` in the project folder.`,
			"  - Open http://127.0.0.1:7681 with browser_navigate. The person signs in as levr with the password in ~/.levr-ttyd.",
			"    Agents: never read or print that file.",
			"  - Record that tab as above. Stop ttyd (Ctrl-C) as soon as the recording ends.",
			"Record the real thing: do not build the video from drawn frames or pasted output.",
			"If Levr Browser is not connected, ask the person to connect it first: https://doc.levr.one/levr-browser/overview",
			"The narration is laid over the recording; the last frame holds if the narration runs longer."
		];
		this.process.stdout.write(`${lines.join("\n")}\n`);
	});
}
async function render(flags) {
	await stage(this, async () => {
		const dir = dirOf(flags);
		const session = loadSession(dir);
		const texts = approvedScript(dir, session);
		const cache = loadCache(dir);
		const beatsDir = join(dir, "beats");
		const beats = [];
		for (const [index, text] of texts.entries()) {
			const hit = cache[String(index)];
			if (!hit || !existsSync(contained(beatsDir, hit.file))) throw new ProofRefusal(`Beat ${index + 1} is not voiced. Run \`levr proof voice\` first.`);
			if (hit.text_sha256 !== sha256(text)) throw new ProofRefusal(`Beat ${index + 1} changed since it was voiced. Run \`levr proof voice\` to narrate it again.`);
			const audioPath = contained(beatsDir, hit.file);
			const durationMs = hit.duration_ms ?? await probeDurationMs(audioPath);
			beats.push({
				audioPath,
				durationMs,
				text
			});
		}
		const capturePath = findCapture(dir);
		if (!capturePath) throw new ProofRefusal("No screen capture. Run `levr proof capture` for how to record one.");
		const totalMs = beats.reduce((n, b) => n + b.durationMs, 0);
		const maxMs = session.max_seconds * 1e3;
		if (!Number.isFinite(totalMs) || totalMs > maxMs) throw new ProofRefusal(`The narration runs ${(totalMs / 1e3).toFixed(1)} s, over the ${session.max_seconds} s maximum of the ${session.profile} profile. Shorten the script.`);
		const captureMs = await probeDurationMs(capturePath);
		if (!Number.isFinite(captureMs) || captureMs > maxMs) throw new ProofRefusal(`The capture runs ${(captureMs / 1e3).toFixed(1)} s, over the ${session.max_seconds} s maximum of the ${session.profile} profile. Record a shorter capture.`);
		rmSync(join(dir, "approval.json"), { force: true });
		rmSync(join(dir, "render.json"), { force: true });
		const out = await renderProofVideo({
			capturePath,
			beats,
			outDir: dir,
			profile: session.profile
		});
		if (!Number.isFinite(out.durationMs) || out.durationMs > maxMs) {
			rmSync(out.videoPath, { force: true });
			throw new ProofRefusal(`The rendered video runs ${(out.durationMs / 1e3).toFixed(1)} s, over the ${session.max_seconds} s maximum of the ${session.profile} profile. It was not kept.`);
		}
		const record = {
			script_hash: session.script_hash,
			duration_ms: out.durationMs,
			video: {
				file: basename(out.videoPath),
				sha256: fileSha(out.videoPath),
				bytes: statSync(out.videoPath).size
			},
			captions: {
				file: basename(out.captionsPath),
				sha256: fileSha(out.captionsPath)
			}
		};
		writeJson(join(dir, "render.json"), record);
		this.logger.success(`Rendered ${out.videoPath} (${(out.durationMs / 1e3).toFixed(1)} s, ${record.video.bytes} bytes). Next: \`levr proof review\`.`);
	});
}
/**
* True when publish refused the uploads themselves and a fresh upload of the
* same approved files can succeed: gone (404 `asset_not_found`), or refused
* with "Upload it again" (409 `asset_hash_mismatch`, 409 `asset_changed`).
*/
function mustReupload(err) {
	return isProofRefusal(err, 404, "asset_not_found") || isProofRefusal(err, 409, "asset_hash_mismatch") || isProofRefusal(err, 409, "asset_changed");
}
/** This session's publish state, or null (none yet, or another session's). */
function loadPublishState(file, sessionId) {
	if (!existsSync(file)) return null;
	const state = readJson(file);
	return state.session_id === sessionId ? state : null;
}
function loadRender(dir) {
	const file = join(dir, "render.json");
	if (!existsSync(file)) throw new ProofRefusal("Nothing rendered. Run `levr proof render` first.");
	return readJson(file);
}
async function review(flags) {
	await stage(this, async () => {
		const dir = dirOf(flags);
		loadSession(dir);
		const record = loadRender(dir);
		const video = contained(dir, record.video.file);
		if (!existsSync(video)) throw new ProofRefusal(`${video} is missing. Run \`levr proof render\`.`);
		this.process.stdout.write(`${video}\n${(record.duration_ms / 1e3).toFixed(1)} s, ${record.video.bytes} bytes, captions ${contained(dir, record.captions.file)}\n`);
		if (flags.open) await open$1(video);
		this.logger.info("When it is right, run `levr proof approve`; otherwise edit, re-approve the script, voice and render again.");
	});
}
async function approve(flags) {
	await stage(this, () => {
		const dir = dirOf(flags);
		const session = loadSession(dir);
		approvedScript(dir, session);
		const record = loadRender(dir);
		if (record.script_hash !== session.script_hash) throw new ProofRefusal("The render is of an earlier script. Run `levr proof render` again.");
		const videoSha = fileSha(contained(dir, record.video.file));
		const captionsSha = fileSha(contained(dir, record.captions.file));
		if (videoSha !== record.video.sha256 || captionsSha !== record.captions.sha256) throw new ProofRefusal("The rendered files changed after rendering. Run `levr proof render` again.");
		const approval = {
			script_hash: record.script_hash,
			video_sha256: videoSha,
			captions_sha256: captionsSha,
			approved_at: (/* @__PURE__ */ new Date()).toISOString()
		};
		writeJson(join(dir, "approval.json"), approval);
		this.logger.success("Video approved. Next: `levr proof publish` (replaces the current proof video; --add keeps it).");
	});
}
async function publish(flags) {
	await stage(this, async () => {
		const dir = dirOf(flags);
		const session = loadSession(dir);
		const approvalFile = join(dir, "approval.json");
		if (!existsSync(approvalFile)) throw new ProofRefusal("The video is not approved. Run `levr proof review`, then `levr proof approve`, before publishing.");
		const approval = readJson(approvalFile);
		const record = loadRender(dir);
		const videoPath = contained(dir, record.video.file);
		const captionsPath = contained(dir, record.captions.file);
		const video = readFileSync(videoPath);
		const captions = readFileSync(captionsPath);
		const videoSha = sha256(video);
		const captionsSha = sha256(captions);
		if (approval.script_hash !== session.script_hash || approval.video_sha256 !== videoSha || approval.captions_sha256 !== captionsSha) throw new ProofRefusal("The files changed after approval. Run `levr proof review` and `levr proof approve` again.");
		const mode = flags.add ? "add" : "replace";
		if (mode === "replace" && session.publish_mode === "add") this.logger.warning("This session was started with --add, but publish replaces unless --add is passed here too.");
		const stateFile = join(dir, "publish.json");
		const saved = loadPublishState(stateFile, session.session_id);
		if (saved?.published_at) throw new ProofRefusal(ALREADY_PUBLISHED);
		if (!await requireConnection(this, flags["workspace-id"])) return;
		const state = saved && saved.video_sha256 === videoSha && saved.captions_sha256 === captionsSha ? saved : {
			session_id: session.session_id,
			video_sha256: videoSha,
			captions_sha256: captionsSha,
			video_upload_id: null,
			captions_upload_id: null,
			published_at: null
		};
		const reused = state.video_upload_id !== null;
		const uploadAll = async () => {
			if (!state.video_upload_id) {
				state.video_upload_id = (await uploadStagedProofFile({
					sessionId: session.session_id,
					fileName: `${session.issue}-proof.mp4`,
					mimeType: "video/mp4",
					bytes: video
				})).id;
				writeJson(stateFile, state);
			}
			if (!state.captions_upload_id) {
				state.captions_upload_id = (await uploadStagedProofFile({
					sessionId: session.session_id,
					fileName: `${session.issue}-proof.vtt`,
					mimeType: "text/vtt",
					bytes: captions
				})).id;
				writeJson(stateFile, state);
			}
		};
		const send = () => publishProof(session.session_id, {
			mode,
			script_hash: approval.script_hash,
			duration_ms: record.duration_ms,
			assets: [{
				upload_id: state.video_upload_id,
				sha256: videoSha
			}, {
				upload_id: state.captions_upload_id,
				sha256: captionsSha
			}]
		});
		const forgetUploads = () => {
			state.video_upload_id = null;
			state.captions_upload_id = null;
			writeJson(stateFile, state);
		};
		let result;
		try {
			await uploadAll();
			try {
				result = await send();
			} catch (err) {
				if (!reused || !mustReupload(err)) throw err;
				forgetUploads();
				await uploadAll();
				result = await send();
			}
		} catch (err) {
			if (mustReupload(err)) forgetUploads();
			if (isProofRefusal(err, 409, "session_already_published")) {
				state.published_at = state.published_at ?? (/* @__PURE__ */ new Date()).toISOString();
				writeJson(stateFile, state);
				throw new ProofRefusal(ALREADY_PUBLISHED);
			}
			throw err;
		}
		state.published_at = (/* @__PURE__ */ new Date()).toISOString();
		writeJson(stateFile, state);
		this.logger.success(`Published to ${session.issue}: ${result.attachments.length} file(s) attached as proof (${result.mode}).`);
		if (result.replaced.length > 0) this.logger.info(`${result.replaced.length} earlier proof video(s) were removed from the issue.`);
		this.logger.info(`${dir} still holds the screen recording, narration and video; delete it when you no longer need them.`);
	});
}
/** The `levr proof` stages, one handler each. */
const proofHandler = {
	start,
	approveScript,
	voice,
	capture,
	render,
	review,
	approve,
	publish
};

//#endregion
export { proofHandler };