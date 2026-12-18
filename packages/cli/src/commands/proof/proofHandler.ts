/**
 * internal D9 (internal) — `levr proof`: a narrated proof video for an
 * issue, made on this machine and published onto the issue through Levr.
 *
 * Stages, each a subcommand, each reading and writing one working directory
 * (`--dir`, default `.levr/proof`):
 *
 *   start <ISSUE>   open a session (POST /v1/proof/sessions)   session.json
 *                   and draft script.json
 *   approve-script  check the script against the profile cap, bind its hash
 *   voice           narrate the beats that changed, through Levr   beats/
 *   capture         how to record the screen with Levr Browser     capture.*
 *   render          duration gate, then ffmpeg                     proof.mp4
 *   review          open the local MP4
 *   approve         record the hashes of the reviewed files        approval.json
 *   publish         upload and attach (replace, or --add)  publish.json
 *
 * Fail closed everywhere: a script over the cap is refused before any
 * request; a script edited since approval cannot be voiced; a video over the
 * profile's maximum is refused before ffmpeg runs; publish refuses anything
 * not approved, or changed since approval. Every refusal sets exit code 1.
 *
 * Narration goes through Levr's proxy only. Each beat whose text or voice
 * changed is sent to Levr; Levr stores hashes and counts, never the text or
 * the audio. The voiced audio is cached in `beats/` after EACH beat, so a
 * network failure keeps every beat already voiced and a retry sends only the
 * rest.
 *
 * Publish is once per session (internal): the server answers a second
 * publish naming new files with 409 `session_already_published`, so the CLI
 * records the session's uploads and its publication in `publish.json`. A
 * session already published here is refused before anything is uploaded; a
 * retry after a network failure resends the same upload ids (the server
 * answers that idempotently) instead of uploading again. When the server
 * refuses the uploads themselves (404 `asset_not_found`, 409
 * `asset_hash_mismatch` or `asset_changed`), the saved ids are dropped, so
 * no run resends uploads the server asked to replace (internal).
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import open from 'open';
import {
  probeDurationMs,
  renderProofVideo,
} from '@levr/proof-video/renderer';
import type { LocalContext } from '../../context.js';
import { connect } from '../../utils/connect.js';
import {
  approveProofScript,
  openProofSession,
  publishProof,
  resolveIssueId,
  uploadStagedProofFile,
  voiceProofBeat,
  type ProofCaptureMode,
  type ProofProfileName,
  type PublishMode,
} from './proofApi.js';
import { isProofRefusal } from './proofApiError.js';

export const DEFAULT_PROOF_DIR = '.levr/proof';

/** Characters one beat may have (the proxy refuses more). */
export const MAX_BEAT_CHARACTERS = 600;

export const NARRATION_DISCLOSURE =
  'Script text leaves this machine: each beat that changed is sent to Levr for narration. Levr stores hashes and counts, never the text or the audio.';

/** A stage that works on local files only. */
export interface ProofLocalFlags {
  dir?: string;
}

export interface ProofDirFlags extends ProofLocalFlags {
  'workspace-id'?: string;
}

export interface ProofStartFlags extends ProofDirFlags {
  profile?: ProofProfileName;
  language?: string;
  add: boolean;
  /** --tab-capture / --no-tab-capture; neither means the person's preference. */
  'tab-capture'?: boolean;
  'no-tab-capture'?: boolean;
  /** --voice: the narration voice for this recording. */
  voice?: string;
}

export interface ProofVoiceFlags extends ProofDirFlags {
  voice?: string;
}

export interface ProofCaptureFlags {
  dir?: string;
  file?: string;
}

export interface ProofReviewFlags {
  dir?: string;
  open: boolean;
}

export interface ProofPublishFlags extends ProofDirFlags {
  add: boolean;
}

interface SessionState {
  session_id: string;
  issue: string;
  issue_id: string;
  profile: ProofProfileName;
  publish_mode: PublishMode;
  script_cap: number;
  session_cap: number;
  max_seconds: number;
  script_hash: string | null;
  approved_characters: number | null;
  /** internal: absent in a session.json written before D15 (screencast). */
  capture_mode?: ProofCaptureMode;
  voice_id?: string | null;
}

/** A session's recording mode: anything but tabcapture is screencast. */
function captureModeOfSession(mode: unknown): ProofCaptureMode {
  return mode === 'tabcapture' ? 'tabcapture' : 'screencast';
}

interface BeatCacheEntry {
  key: string;
  /**
   * SHA-256 of the beat text the audio speaks (internal). Render refuses an
   * entry whose text hash is not the current approved beat's, so audio voiced
   * for an earlier script never plays under a newer one.
   */
  text_sha256?: string;
  file: string;
  duration_ms: number | null;
}

type BeatCache = Record<string, BeatCacheEntry>;

interface RenderRecord {
  script_hash: string;
  duration_ms: number;
  video: { file: string; sha256: string; bytes: number };
  captions: { file: string; sha256: string };
}

/**
 * What publish has done for this session (internal): the staged uploads of
 * the approved files, saved after EACH upload so a retry reuses them, and
 * when the session was published.
 */
interface PublishState {
  session_id: string;
  video_sha256: string;
  captions_sha256: string;
  video_upload_id: string | null;
  captions_upload_id: string | null;
  published_at: string | null;
}

export const ALREADY_PUBLISHED =
  'This proof session is already published; run `levr proof start` again to publish another video.';

interface ApprovalRecord {
  script_hash: string;
  video_sha256: string;
  captions_sha256: string;
  approved_at: string;
}

/** A refusal: its message is printed and the command exits 1. */
class ProofRefusal extends Error {}

function sha256(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/** Characters as the proxy counts them: code points. */
export function countCharacters(text: string): number {
  return Array.from(text).length;
}

/**
 * The approved-script hash: SHA-256 of the beat texts in order, as a JSON
 * array. Editing, adding, removing or reordering a beat changes it.
 */
export function scriptHash(texts: readonly string[]): string {
  return sha256(JSON.stringify(texts));
}

/**
 * The `--voice` flag as given (internal, F-005): undefined when it was left
 * out, else the id. An empty or blank `--voice ""` is refused here with a
 * clear error, before anything is sent: it is never dropped silently (which
 * would narrate with the saved voice instead of the one asked for).
 */
function explicitVoice(voice: string | undefined): string | undefined {
  if (voice === undefined) return undefined;
  if (voice.trim() === '') {
    throw new ProofRefusal(
      '--voice needs a voice id. Leave --voice out to use the voice chosen at start, your preference or the workspace default.',
    );
  }
  return voice;
}

/**
 * The cache key of a voiced beat: its text and the voice it is voiced with,
 * or, when the server picks the voice, the session it was voiced in.
 */
function beatKey(text: string, voice: string): string {
  return sha256(JSON.stringify([text, voice]));
}

function dirOf(flags: { dir?: string }): string {
  return resolve(flags.dir ?? DEFAULT_PROOF_DIR);
}

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, 'utf8')) as T;
}

/** Written to a temp file and renamed, so a crash never leaves half a file. */
function writeJson(file: string, value: unknown): void {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, file);
}

function loadSession(dir: string): SessionState {
  const file = join(dir, 'session.json');
  if (!existsSync(file)) {
    throw new ProofRefusal(
      `No proof session in ${dir}. Run \`levr proof start <ISSUE>\` first, or pass --dir.`,
    );
  }
  return readJson<SessionState>(file);
}

function loadScript(dir: string): string[] {
  const file = join(dir, 'script.json');
  if (!existsSync(file)) {
    throw new ProofRefusal(`No script.json in ${dir}.`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new ProofRefusal(
      `script.json is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const beats = (parsed as { beats?: unknown } | null)?.beats;
  if (!Array.isArray(beats) || beats.length === 0) {
    throw new ProofRefusal(
      'script.json needs a non-empty "beats" array of { "text": "..." }.',
    );
  }
  return beats.map((beat: unknown, i) => {
    const text = (beat as { text?: unknown } | null)?.text;
    if (typeof text !== 'string' || text.trim() === '') {
      throw new ProofRefusal(`Beat ${i + 1} has no text.`);
    }
    return text;
  });
}

/** The current script, refused unless it is the approved one. */
function approvedScript(dir: string, session: SessionState): string[] {
  const texts = loadScript(dir);
  if (!session.script_hash) {
    throw new ProofRefusal(
      'The script is not approved. Run `levr proof approve-script` first.',
    );
  }
  if (scriptHash(texts) !== session.script_hash) {
    throw new ProofRefusal(
      'script.json changed since it was approved. Run `levr proof approve-script` again.',
    );
  }
  return texts;
}

function loadCache(dir: string): BeatCache {
  const file = join(dir, 'beats', 'cache.json');
  return existsSync(file) ? readJson<BeatCache>(file) : {};
}

function extensionFor(mimeType: string): string {
  if (mimeType.includes('mpeg') || mimeType.includes('mp3')) return 'mp3';
  if (mimeType.includes('wav')) return 'wav';
  if (mimeType.includes('ogg') || mimeType.includes('opus')) return 'ogg';
  if (mimeType.includes('aac') || mimeType.includes('mp4')) return 'm4a';
  return 'audio';
}

function findCapture(dir: string): string | undefined {
  const name = readdirSync(dir).find((f) =>
    /^capture\.(webm|mp4|mov|mkv)$/i.test(f),
  );
  return name ? join(dir, name) : undefined;
}

function fileSha(file: string): string {
  return sha256(readFileSync(file));
}

/**
 * A file named by one of the JSON records in the working directory, refused
 * unless it is a plain file name that stays inside `base` (internal): a
 * hand-edited cache.json or render.json cannot point a read or a write at
 * `../anything` or an absolute path.
 */
function contained(base: string, name: unknown): string {
  if (
    typeof name !== 'string' ||
    name === '' ||
    name === '.' ||
    name === '..' ||
    name !== basename(name) ||
    name.includes('/') ||
    name.includes('\\')
  ) {
    throw new ProofRefusal(
      `${String(name)} is not a file name inside ${base}. Run that stage again to rewrite its record.`,
    );
  }
  const full = resolve(base, name);
  if (!full.startsWith(resolve(base) + sep)) {
    throw new ProofRefusal(`${name} is outside ${base}.`);
  }
  return full;
}

/** The same file, through symbolic links; null when it does not exist. */
function realOrNull(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Runs one stage: a refusal or any failure is printed and exits 1.
 */
async function stage(
  ctx: LocalContext,
  body: () => Promise<void> | void,
): Promise<void> {
  try {
    await body();
  } catch (err) {
    ctx.logger.error(errorText(err));
    ctx.process.exitCode = 1;
  }
}

async function requireConnection(
  ctx: LocalContext,
  workspaceId: string | undefined,
): Promise<boolean> {
  return connect(ctx, workspaceId);
}

const SCRIPT_TEMPLATE = {
  beats: [
    { text: 'Say what the change is for, in one sentence.' },
    { text: 'Show it working: narrate what the viewer sees.' },
  ],
};

async function start(
  this: LocalContext,
  flags: ProofStartFlags,
  issue: string,
): Promise<void> {
  await stage(this, async () => {
    const voiceId = explicitVoice(flags.voice);
    if (!(await requireConnection(this, flags['workspace-id']))) return;
    const dir = dirOf(flags);
    const issueId = await resolveIssueId(issue);
    if (flags['tab-capture'] && flags['no-tab-capture']) {
      throw new ProofRefusal(
        'Pass --tab-capture or --no-tab-capture, not both.',
      );
    }
    const publishMode: PublishMode = flags.add ? 'add' : 'replace';
    const tabCapture = flags['tab-capture']
      ? true
      : flags['no-tab-capture']
        ? false
        : undefined;
    const view = await openProofSession({
      issue_id: issueId,
      ...(flags.profile ? { profile: flags.profile } : {}),
      ...(flags.language ? { language: flags.language } : {}),
      publish_mode: publishMode,
      // internal: an explicit choice either way; absent, the server applies
      // the person's preference.
      ...(tabCapture === undefined
        ? {}
        : { capture_mode: tabCapture ? 'tabcapture' : 'screencast' }),
      ...(voiceId !== undefined ? { voice_id: voiceId } : {}),
    });
    const captureMode = captureModeOfSession(view.capture_mode);
    mkdirSync(dir, { recursive: true });
    // The directory holds the raw screen recording, the narration and the
    // script: never let a routine `git add .` commit them (internal).
    const ignore = join(dir, '.gitignore');
    if (!existsSync(ignore)) {
      writeFileSync(
        ignore,
        '# levr proof working files: screen recording, narration, video.\n*\n',
      );
    }
    const state: SessionState = {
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
      voice_id: view.voice_id ?? null,
    };
    writeJson(join(dir, 'session.json'), state);
    // A new session starts from a clean slate: nothing rendered or
    // approved under an earlier session can be published under this one.
    for (const stale of ['render.json', 'approval.json', 'publish.json']) {
      rmSync(join(dir, stale), { force: true });
    }
    const scriptFile = join(dir, 'script.json');
    if (!existsSync(scriptFile)) writeJson(scriptFile, SCRIPT_TEMPLATE);
    this.logger.success(
      `Proof session ${view.id} opened for ${issue} (${view.profile}: up to ${view.script_cap} script characters, ${view.max_seconds} s).`,
    );
    this.logger.info(
      view.publish_mode === 'add'
        ? 'Session opened in add mode. `levr proof publish` still replaces the issue’s current proof video unless you pass --add to it as well: run `levr proof publish --add` to keep it.'
        : 'Publishing will replace the issue’s current proof video (pass --add to `levr proof publish` to keep it).',
    );
    this.logger.info(
      captureMode === 'tabcapture'
        ? 'Recording mode: tabcapture (each recording needs a click on Allow tab capture in the Levr side panel).'
        : 'Recording mode: screencast (no click needed).',
    );
    this.logger.info(
      `Write the narration in ${scriptFile}, one beat per step, then run \`levr proof approve-script\`.`,
    );
  });
}

/**
 * A shell in a browser tab, for recording terminal work with Levr Browser:
 * this machine only (-i), no other site's pages (-O), one viewer (-m 1), and
 * a fresh password per recording (-c), kept in a private file and out of the
 * output (-d 3: ttyd's default log prints it). noclobber: a second start
 * while one runs stops and leaves the first one's file (internal). The
 * client, the agent tool and the help page give the same command;
 * proofHandler.test.ts compares them.
 */
const BROWSER_TERMINAL_COMMAND =
  '(umask 077; set -o noclobber; p=$(openssl rand -hex 16) && echo "$p" > ~/.levr-ttyd) && { ttyd -d 3 -W -O -m 1 -c "levr:$(cat ~/.levr-ttyd)" -i 127.0.0.1 -p 7681 bash; rm -f ~/.levr-ttyd; }';

async function approveScript(
  this: LocalContext,
  flags: ProofDirFlags,
): Promise<void> {
  await stage(this, async () => {
    const dir = dirOf(flags);
    const session = loadSession(dir);
    const texts = loadScript(dir);
    // Every check is local and runs before any request (fail_closed).
    texts.forEach((text, i) => {
      const n = countCharacters(text);
      if (n > MAX_BEAT_CHARACTERS) {
        throw new ProofRefusal(
          `Beat ${i + 1} has ${n} characters; a beat may have at most ${MAX_BEAT_CHARACTERS}. Split it.`,
        );
      }
    });
    const characters = texts.reduce((n, t) => n + countCharacters(t), 0);
    if (characters > session.script_cap) {
      throw new ProofRefusal(
        `The script has ${characters} characters, over the ${session.script_cap}-character cap of the ${session.profile} profile. Shorten it, or start a session with a longer --profile.`,
      );
    }
    if (!(await requireConnection(this, flags['workspace-id']))) return;
    const hash = scriptHash(texts);
    const view = await approveProofScript(session.session_id, {
      script_hash: hash,
      characters,
      profile: session.profile,
    });
    writeJson(join(dir, 'session.json'), {
      ...session,
      script_hash: hash,
      approved_characters: view.approved_characters ?? characters,
    } satisfies SessionState);
    this.logger.success(
      `Script approved: ${texts.length} beats, ${characters} of ${session.script_cap} characters (hash ${hash.slice(0, 12)}).`,
    );
  });
}

async function voice(
  this: LocalContext,
  flags: ProofVoiceFlags,
): Promise<void> {
  await stage(this, async () => {
    const voiceId = explicitVoice(flags.voice);
    const dir = dirOf(flags);
    const session = loadSession(dir);
    const texts = approvedScript(dir, session);
    const beatsDir = join(dir, 'beats');
    mkdirSync(beatsDir, { recursive: true });
    const cache = loadCache(dir);
    const cacheFile = join(beatsDir, 'cache.json');

    // The cache is keyed on the voice the beat is voiced with: the --voice
    // flag, else the session's own voice (F-008), so a new session with
    // another voice in this directory never reuses the earlier voice's audio.
    // With neither, the server resolves the voice per beat (the person's
    // preference or the workspace default, which may change between
    // sessions), so the key is the session itself (internal): a new
    // session never reuses an earlier session's audio. The request still
    // sends only the flag.
    const cacheVoice =
      voiceId ?? session.voice_id ?? `session:${session.session_id}`;
    const pending = texts
      .map((text, index) => ({
        text,
        index,
        key: beatKey(text, cacheVoice),
      }))
      .filter(({ text, index, key }) => {
        const hit = cache[String(index)];
        return !(
          hit &&
          hit.key === key &&
          hit.text_sha256 === sha256(text) &&
          existsSync(contained(beatsDir, hit.file))
        );
      });
    if (pending.length === 0) {
      this.logger.success('Every beat is already voiced; nothing was sent.');
      return;
    }

    this.process.stdout.write(`${NARRATION_DISCLOSURE}\n`);
    if (!(await requireConnection(this, flags['workspace-id']))) return;

    for (const beat of pending) {
      let voiced;
      try {
        voiced = await voiceProofBeat(session.session_id, {
          script_hash: session.script_hash!,
          beat_index: beat.index,
          text: beat.text,
          ...(voiceId !== undefined ? { voice_id: voiceId } : {}),
        });
      } catch (err) {
        // The beats voiced so far are already on disk and in the cache.
        throw new ProofRefusal(
          `Voicing beat ${beat.index + 1} failed: ${errorText(err)}. The beats already voiced are kept; run \`levr proof voice\` again to send only the rest.`,
        );
      }
      const file = `${beat.index}.${extensionFor(voiced.mime_type)}`;
      writeFileSync(
        join(beatsDir, file),
        Buffer.from(voiced.audio_base64, 'base64'),
      );
      cache[String(beat.index)] = {
        key: beat.key,
        text_sha256: sha256(beat.text),
        file,
        duration_ms: voiced.duration_ms,
      };
      writeJson(cacheFile, cache);
      this.logger.info(
        `Beat ${beat.index + 1} voiced (${voiced.characters_used} of ${voiced.session_cap} session characters used).`,
      );
    }
    this.logger.success(
      `${pending.length} of ${texts.length} beats voiced. Next: \`levr proof capture\`.`,
    );
  });
}

async function capture(
  this: LocalContext,
  flags: ProofCaptureFlags,
): Promise<void> {
  await stage(this, () => {
    const dir = dirOf(flags);
    const session = loadSession(dir);
    if (flags.file) {
      const source = resolve(flags.file);
      const ext = /\.(webm|mp4|mov|mkv)$/i.exec(source)?.[1]?.toLowerCase();
      if (!ext || !existsSync(source)) {
        throw new ProofRefusal(
          `${flags.file} is not a .webm, .mp4, .mov or .mkv file.`,
        );
      }
      const existing = findCapture(dir);
      const target = join(dir, `capture.${ext}`);
      // The current capture named as the source: nothing to do, and above
      // all nothing to delete (internal).
      if (existing && realOrNull(existing) === realOrNull(source)) {
        this.logger.success(`${existing} is already the capture.`);
        return;
      }
      // Install the new capture completely before the old one goes: a read
      // or write failure leaves the previous capture untouched.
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
    // internal: the session's recording mode decides the start call.
    const mode = captureModeOfSession(session.capture_mode);
    const startStep =
      mode === 'tabcapture'
        ? [
            "  1. In your AI client, call browser_start_recording with mode: 'tabcapture' on the tab that shows the feature,",
            '     then click Allow tab capture in the Levr side panel within 2 minutes.',
          ]
        : [
            "  1. In your AI client, call browser_start_recording with mode: 'screencast' on the tab that shows the feature.",
          ];
    const lines = [
      'Record the screen with Levr Browser while you walk through the change:',
      ...startStep,
      '  2. Perform each beat of script.json in order, at the pace you would narrate it.',
      '  3. Call browser_stop_recording and save the recording.',
      `  4. Run \`levr proof capture --file <recording>\` to put it in ${dir}.`,
      'If the change runs only in a terminal, record a terminal opened in the browser:',
      `  - Install ttyd (macOS: brew install ttyd), then run \`${BROWSER_TERMINAL_COMMAND}\` in the project folder.`,
      '  - Open http://127.0.0.1:7681 with browser_navigate. The person signs in as levr with the password in ~/.levr-ttyd.',
      '    Agents: never read or print that file.',
      '  - Record that tab as above. Stop ttyd (Ctrl-C) as soon as the recording ends.',
      'Record the real thing: do not build the video from drawn frames or pasted output.',
      'If Levr Browser is not connected, ask the person to connect it first: https://doc.levr.one/levr-browser/overview',
      'The narration is laid over the recording; the last frame holds if the narration runs longer.',
    ];
    this.process.stdout.write(`${lines.join('\n')}\n`);
  });
}

async function render(
  this: LocalContext,
  flags: ProofLocalFlags,
): Promise<void> {
  await stage(this, async () => {
    const dir = dirOf(flags);
    const session = loadSession(dir);
    const texts = approvedScript(dir, session);
    const cache = loadCache(dir);
    const beatsDir = join(dir, 'beats');
    const beats = [];
    for (const [index, text] of texts.entries()) {
      const hit = cache[String(index)];
      if (!hit || !existsSync(contained(beatsDir, hit.file))) {
        throw new ProofRefusal(
          `Beat ${index + 1} is not voiced. Run \`levr proof voice\` first.`,
        );
      }
      // The audio must speak the approved text of this beat (internal).
      if (hit.text_sha256 !== sha256(text)) {
        throw new ProofRefusal(
          `Beat ${index + 1} changed since it was voiced. Run \`levr proof voice\` to narrate it again.`,
        );
      }
      const audioPath = contained(beatsDir, hit.file);
      const durationMs = hit.duration_ms ?? (await probeDurationMs(audioPath));
      beats.push({ audioPath, durationMs, text });
    }
    const capturePath = findCapture(dir);
    if (!capturePath) {
      throw new ProofRefusal(
        'No screen capture. Run `levr proof capture` for how to record one.',
      );
    }
    // The duration gate, before ffmpeg runs.
    const totalMs = beats.reduce((n, b) => n + b.durationMs, 0);
    const maxMs = session.max_seconds * 1000;
    if (!Number.isFinite(totalMs) || totalMs > maxMs) {
      throw new ProofRefusal(
        `The narration runs ${(totalMs / 1000).toFixed(1)} s, over the ${session.max_seconds} s maximum of the ${session.profile} profile. Shorten the script.`,
      );
    }
    // The capture too: a recording longer than the profile's maximum would
    // be cut off mid-walkthrough, so it is refused rather than truncated.
    const captureMs = await probeDurationMs(capturePath);
    if (!Number.isFinite(captureMs) || captureMs > maxMs) {
      throw new ProofRefusal(
        `The capture runs ${(captureMs / 1000).toFixed(1)} s, over the ${session.max_seconds} s maximum of the ${session.profile} profile. Record a shorter capture.`,
      );
    }
    // Anything approved before belongs to the previous render.
    rmSync(join(dir, 'approval.json'), { force: true });
    rmSync(join(dir, 'render.json'), { force: true });
    const out = await renderProofVideo({
      capturePath,
      beats,
      outDir: dir,
      profile: session.profile,
    });
    // And the rendered file itself, as probed: never record a video over the
    // maximum, whatever the renderer did.
    if (!Number.isFinite(out.durationMs) || out.durationMs > maxMs) {
      rmSync(out.videoPath, { force: true });
      throw new ProofRefusal(
        `The rendered video runs ${(out.durationMs / 1000).toFixed(1)} s, over the ${session.max_seconds} s maximum of the ${session.profile} profile. It was not kept.`,
      );
    }
    const record: RenderRecord = {
      script_hash: session.script_hash!,
      duration_ms: out.durationMs,
      video: {
        file: basename(out.videoPath),
        sha256: fileSha(out.videoPath),
        bytes: statSync(out.videoPath).size,
      },
      captions: {
        file: basename(out.captionsPath),
        sha256: fileSha(out.captionsPath),
      },
    };
    writeJson(join(dir, 'render.json'), record);
    this.logger.success(
      `Rendered ${out.videoPath} (${(out.durationMs / 1000).toFixed(1)} s, ${record.video.bytes} bytes). Next: \`levr proof review\`.`,
    );
  });
}

/**
 * True when publish refused the uploads themselves and a fresh upload of the
 * same approved files can succeed: gone (404 `asset_not_found`), or refused
 * with "Upload it again" (409 `asset_hash_mismatch`, 409 `asset_changed`).
 */
function mustReupload(err: unknown): boolean {
  return (
    isProofRefusal(err, 404, 'asset_not_found') ||
    isProofRefusal(err, 409, 'asset_hash_mismatch') ||
    isProofRefusal(err, 409, 'asset_changed')
  );
}

/** This session's publish state, or null (none yet, or another session's). */
function loadPublishState(
  file: string,
  sessionId: string,
): PublishState | null {
  if (!existsSync(file)) return null;
  const state = readJson<PublishState>(file);
  return state.session_id === sessionId ? state : null;
}

function loadRender(dir: string): RenderRecord {
  const file = join(dir, 'render.json');
  if (!existsSync(file)) {
    throw new ProofRefusal('Nothing rendered. Run `levr proof render` first.');
  }
  return readJson<RenderRecord>(file);
}

async function review(
  this: LocalContext,
  flags: ProofReviewFlags,
): Promise<void> {
  await stage(this, async () => {
    const dir = dirOf(flags);
    loadSession(dir);
    const record = loadRender(dir);
    const video = contained(dir, record.video.file);
    if (!existsSync(video)) {
      throw new ProofRefusal(`${video} is missing. Run \`levr proof render\`.`);
    }
    this.process.stdout.write(
      `${video}\n${(record.duration_ms / 1000).toFixed(1)} s, ${record.video.bytes} bytes, captions ${contained(dir, record.captions.file)}\n`,
    );
    if (flags.open) await open(video);
    this.logger.info(
      'When it is right, run `levr proof approve`; otherwise edit, re-approve the script, voice and render again.',
    );
  });
}

async function approve(
  this: LocalContext,
  flags: ProofLocalFlags,
): Promise<void> {
  await stage(this, () => {
    const dir = dirOf(flags);
    const session = loadSession(dir);
    approvedScript(dir, session);
    const record = loadRender(dir);
    if (record.script_hash !== session.script_hash) {
      throw new ProofRefusal(
        'The render is of an earlier script. Run `levr proof render` again.',
      );
    }
    const videoSha = fileSha(contained(dir, record.video.file));
    const captionsSha = fileSha(contained(dir, record.captions.file));
    if (
      videoSha !== record.video.sha256 ||
      captionsSha !== record.captions.sha256
    ) {
      throw new ProofRefusal(
        'The rendered files changed after rendering. Run `levr proof render` again.',
      );
    }
    const approval: ApprovalRecord = {
      script_hash: record.script_hash,
      video_sha256: videoSha,
      captions_sha256: captionsSha,
      approved_at: new Date().toISOString(),
    };
    writeJson(join(dir, 'approval.json'), approval);
    this.logger.success(
      'Video approved. Next: `levr proof publish` (replaces the current proof video; --add keeps it).',
    );
  });
}

async function publish(
  this: LocalContext,
  flags: ProofPublishFlags,
): Promise<void> {
  await stage(this, async () => {
    const dir = dirOf(flags);
    const session = loadSession(dir);
    const approvalFile = join(dir, 'approval.json');
    if (!existsSync(approvalFile)) {
      throw new ProofRefusal(
        'The video is not approved. Run `levr proof review`, then `levr proof approve`, before publishing.',
      );
    }
    const approval = readJson<ApprovalRecord>(approvalFile);
    const record = loadRender(dir);
    const videoPath = contained(dir, record.video.file);
    const captionsPath = contained(dir, record.captions.file);
    const video = readFileSync(videoPath);
    const captions = readFileSync(captionsPath);
    const videoSha = sha256(video);
    const captionsSha = sha256(captions);
    if (
      approval.script_hash !== session.script_hash ||
      approval.video_sha256 !== videoSha ||
      approval.captions_sha256 !== captionsSha
    ) {
      throw new ProofRefusal(
        'The files changed after approval. Run `levr proof review` and `levr proof approve` again.',
      );
    }
    const mode: PublishMode = flags.add ? 'add' : 'replace';
    if (mode === 'replace' && session.publish_mode === 'add') {
      this.logger.warning(
        'This session was started with --add, but publish replaces unless --add is passed here too.',
      );
    }
    const stateFile = join(dir, 'publish.json');
    const saved = loadPublishState(stateFile, session.session_id);
    // Once per session, checked before anything is uploaded (internal).
    if (saved?.published_at) throw new ProofRefusal(ALREADY_PUBLISHED);
    if (!(await requireConnection(this, flags['workspace-id']))) return;
    // A retry of the same approved files reuses their uploads; anything
    // else starts again from fresh uploads.
    const state: PublishState =
      saved &&
      saved.video_sha256 === videoSha &&
      saved.captions_sha256 === captionsSha
        ? saved
        : {
            session_id: session.session_id,
            video_sha256: videoSha,
            captions_sha256: captionsSha,
            video_upload_id: null,
            captions_upload_id: null,
            published_at: null,
          };
    const reused = state.video_upload_id !== null;
    const uploadAll = async (): Promise<void> => {
      if (!state.video_upload_id) {
        state.video_upload_id = (
          await uploadStagedProofFile({
            sessionId: session.session_id,
            fileName: `${session.issue}-proof.mp4`,
            mimeType: 'video/mp4',
            bytes: video,
          })
        ).id;
        writeJson(stateFile, state);
      }
      if (!state.captions_upload_id) {
        state.captions_upload_id = (
          await uploadStagedProofFile({
            sessionId: session.session_id,
            fileName: `${session.issue}-proof.vtt`,
            mimeType: 'text/vtt',
            bytes: captions,
          })
        ).id;
        writeJson(stateFile, state);
      }
    };
    const send = () =>
      publishProof(session.session_id, {
        mode,
        script_hash: approval.script_hash,
        duration_ms: record.duration_ms,
        assets: [
          { upload_id: state.video_upload_id!, sha256: videoSha },
          { upload_id: state.captions_upload_id!, sha256: captionsSha },
        ],
      });
    // internal: the server refused these uploads and asked for new ones.
    const forgetUploads = (): void => {
      state.video_upload_id = null;
      state.captions_upload_id = null;
      writeJson(stateFile, state);
    };
    let result: Awaited<ReturnType<typeof publishProof>>;
    try {
      await uploadAll();
      try {
        result = await send();
      } catch (err) {
        // Reused uploads the server no longer holds (cleaned up after a long
        // wait) or refuses as changed: upload once more and publish those.
        if (!reused || !mustReupload(err)) throw err;
        forgetUploads();
        await uploadAll();
        result = await send();
      }
    } catch (err) {
      // Never resend uploads the server refused: the next run uploads anew
      // rather than repeating the same refusal (internal).
      if (mustReupload(err)) forgetUploads();
      if (isProofRefusal(err, 409, 'session_already_published')) {
        // Never a success: these files were not attached. Remember it, so
        // the next attempt is refused before uploading.
        state.published_at = state.published_at ?? new Date().toISOString();
        writeJson(stateFile, state);
        throw new ProofRefusal(ALREADY_PUBLISHED);
      }
      throw err;
    }
    state.published_at = new Date().toISOString();
    writeJson(stateFile, state);
    this.logger.success(
      `Published to ${session.issue}: ${result.attachments.length} file(s) attached as proof (${result.mode}).`,
    );
    if (result.replaced.length > 0) {
      this.logger.info(
        `${result.replaced.length} earlier proof video(s) were removed from the issue.`,
      );
    }
    // The working files include the raw screen recording (internal).
    this.logger.info(
      `${dir} still holds the screen recording, narration and video; delete it when you no longer need them.`,
    );
  });
}

/** The `levr proof` stages, one handler each. */
export const proofHandler = {
  start,
  approveScript,
  voice,
  capture,
  render,
  review,
  approve,
  publish,
};
