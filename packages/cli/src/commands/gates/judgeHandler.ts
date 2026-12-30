/**
 * [issue:internal] D6 — `levr gates judge <issue> --link <uuid> --recording
 * <id>`: the one command a `ux_flow` task tells the agent to run after it
 * walked the flow with recording on.
 *
 * openGateSession → issueGateVerificationUxFlowInputV1 (D5: the prompt, the
 * rendered invocation, the evidence files: the `video`, or the `frames` tar
 * with its members) → download each file by the signed route of the link the
 * server returned, ONLY from the API the CLI is configured with → unpack the
 * frames tar (an in-file ustar reader that checks every member BEFORE
 * anything is written) → run the judge EXACTLY as the server rendered it
 * (argv, no shell, the prompt on stdin or as the last argument, the working
 * directory the evidence folder) → issueGateVerificationReportGateResultsV1
 * with ONE `ux_flow` result: the raw step (exit code, the WHOLE stdout, the
 * stderr tail) and `ux_flow_evidence`, the ids copied from the judge input.
 *
 * Error direction: fail_closed. A refusal (a link, a token, a tar member,
 * a judge not on PATH, a download failure, a judge that does not answer
 * within `JUDGE_TIME_LIMIT_MS`, a stop signal such as Ctrl-C) exits 1 and reports
 * nothing, so the issued attempt stays open. A judge that exits non-zero, or
 * answers with no verdict, is reported as is: the server records nothing
 * (422) and the same command re-judges the same recording. Exit 0 only when
 * the server recorded PASS. The evidence folder (and the private TMPDIR) are
 * removed on every path, and the judge never gets this CLI's credentials.
 */
import {
  spawn,
  spawnSync,
  type ChildProcess,
  type ChildProcessWithoutNullStreams,
} from 'node:child_process';
import { accessSync, constants as fsConstants, statSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join, resolve, sep } from 'node:path';

import {
  issueGateVerificationReportGateResultsV1,
  issueGateVerificationUxFlowInputV1,
} from '@levr-one/sdk';
import {
  ARGV_TRANSPORT_MAX_BYTES,
  CAPTURE_KINDS,
  redactCiLogTokens,
  redactCiLogWindow,
  STREAM_JSON_RESULT_FILTER,
  STREAM_JSON_USER_LINE_SCRIPT,
  UX_FLOW_EVIDENCE_DIR_PLACEHOLDER,
  UX_FLOW_JUDGE_STEP_ID,
} from '@levr/shared';

import { readCredentials } from '../../auth/credentials.js';
import { TransientRefreshError } from '../../auth/token-refresh.js';
import type { LocalContext } from '../../context.js';
import type { StoredCredentials } from '../../types/auth-types.js';
import { getApiUrl } from '../../utils/env.js';
import { openGateSession, resolveIssueRef } from './runHandler.js';

export interface GatesJudgeFlags {
  link: string;
  recording: string;
  'workspace-id'?: string;
  json: boolean;
  'dry-run': boolean;
}

/** What an SDK call resolves to (`{ data, error, response }`). */
export interface SdkOutcome {
  data?: unknown;
  error?: unknown;
  response?: { status: number };
}

export interface UxFlowInputRequest {
  path: { id: string };
  query: { link_id: string; recording_id: string };
}

export interface GateResultsRequest {
  path: { id: string };
  body: { results: UxFlowReportResult[] };
}

/**
 * Seams for tests: both server calls, the session, the API origin, fetch,
 * the temp root and the removal of a folder in it, the environment the judge
 * runs with, the stored login, the node binary that runs the shared
 * stream-json wrap and filter, and the timer of the judge's time limit.
 */
export interface GatesJudgeDeps {
  issueGateVerificationUxFlowInputV1: (
    o: UxFlowInputRequest,
  ) => Promise<SdkOutcome>;
  issueGateVerificationReportGateResultsV1: (
    o: GateResultsRequest,
  ) => Promise<SdkOutcome>;
  openSession: (
    ctx: LocalContext,
    workspaceFlag: string | undefined,
  ) => Promise<{
    workspaceId?: string;
    refreshAuth: () => Promise<void>;
  } | null>;
  resolveIssue: (
    ctx: LocalContext,
    issue: string,
    workspaceId: string | undefined,
  ) => Promise<{ issueId: string } | null>;
  apiUrl: () => string;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  tmpRoot: () => string;
  removeDir: (dir: string) => Promise<void>;
  env: () => NodeJS.ProcessEnv;
  readCredentials: () => StoredCredentials | null;
  nodePath: () => string;
  /** Calls `onLimit` after `ms`, unless the returned function runs first. */
  startLimit: (ms: number, onLimit: () => void) => () => void;
}

/** The production bindings. */
export const gatesJudgeDeps: GatesJudgeDeps = {
  issueGateVerificationUxFlowInputV1: (o) =>
    issueGateVerificationUxFlowInputV1(o),
  issueGateVerificationReportGateResultsV1: (o) =>
    issueGateVerificationReportGateResultsV1(o),
  openSession: (ctx, workspaceFlag) => openGateSession.call(ctx, workspaceFlag),
  resolveIssue: (ctx, issue, workspaceId) =>
    resolveIssueRef.call(ctx, issue, workspaceId),
  apiUrl: () => getApiUrl(),
  fetch: (url, init) => fetch(url, init),
  tmpRoot: () => tmpdir(),
  removeDir: (dir) =>
    rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
  env: () => process.env,
  readCredentials: () => readCredentials(),
  nodePath: () => process.execPath,
  startLimit: (ms, onLimit) => {
    const timer = setTimeout(onLimit, ms);
    return () => clearTimeout(timer);
  },
};

/**
 * How long the judge may take. A recording is at most 5 minutes long and a
 * judge reads all of it, so this is well past a slow answer: it ends a judge
 * that will never answer, such as one waiting for a login.
 */
const JUDGE_TIME_LIMIT_MS = 15 * 60 * 1000;
/**
 * How long to wait for a process that was stopped to exit, or for the output
 * of one that exited to close (a program it left behind can hold it open).
 */
const EXIT_GRACE_MS = 2000;
/**
 * The signals that end a run early: Ctrl-C, a stop request, and a closed
 * terminal, which no longer reaches the judge by itself (it runs in its own
 * process group).
 */
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
/** The credentials this CLI reads from the environment, never the judge's. */
const CLI_CREDENTIAL_VARS = new Set([
  'LEVR_TOKEN',
  'ACTIONS_ID_TOKEN_REQUEST_TOKEN',
]);
/** How much of the judge's stderr is reported, and shown when it fails. */
const STDERR_TAIL_CHARS = 4000;
/** How much of a process's stderr is kept while it runs: its end. */
const STDERR_KEEP_BYTES = 64 * 1024;
/** The most a process may print on stdout, as for a gate's own command. */
const STDOUT_MAX_BYTES = 64 * 1024 * 1024;
/** Same-origin redirects a download follows before it gives up. */
const MAX_REDIRECTS = 5;
const FILE_TOKEN_RE = /^\{\{levr_file_(0|[1-9]\d*)\}\}$/;
/** Every `{{levr_…}}` token an invocation names. */
const ANY_LEVR_TOKEN_RE = /\{\{levr_[A-Za-z0-9_]*\}\}/g;

type PromptVia = 'stdin' | 'arg';

interface Invocation {
  argv: string[];
  prompt: string;
  prompt_via: PromptVia;
  output: string;
  private_tmpdir: boolean;
}

interface Member {
  token: string;
  path_in_tar: string;
}

/** `bytes` is the size the server states, null when it states none. */
type EvidenceFile = { id: string; url: string; bytes: number | null } & (
  | { kind: 'video'; token: string }
  | { kind: 'frames'; members: Member[] }
);

interface JudgeInput {
  input: 'video' | 'frames';
  invocation: Invocation;
  evidence: {
    recording_id: string;
    trace_id: string;
    frames_id: string | null;
  };
  files: EvidenceFile[];
}

export interface UxFlowReportResult {
  gate_type: 'ux_flow';
  link_id: string;
  steps: Array<{
    command: string;
    exit_code: number;
    stdout_tail: string;
    stderr_tail: string;
    step_id: string;
  }>;
  ux_flow_evidence: {
    recording_id: string;
    trace_id: string;
    frames_id: string | null;
    input: 'video' | 'frames';
  };
}

/** A refusal: printed, exit 1, nothing reported. */
class JudgeRefusal extends Error {}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((s) => typeof s === 'string');
}

/** The judge input, checked field by field (fail closed on any surprise). */
function parseJudgeInput(data: unknown): JudgeInput {
  const bad = (what: string) =>
    new JudgeRefusal(`the server's judge input is malformed: ${what}`);
  if (!isRecord(data)) throw bad('not an object');
  const input = data['input'];
  if (input !== 'video' && input !== 'frames') throw bad('input');
  const inv = data['invocation'];
  if (!isRecord(inv)) throw bad('invocation');
  const argv = inv['argv'];
  if (!isStringArray(argv) || argv.length === 0 || argv[0] === '') {
    throw bad('invocation.argv');
  }
  if (typeof inv['prompt'] !== 'string') throw bad('invocation.prompt');
  const via = inv['prompt_via'];
  if (via !== 'stdin' && via !== 'arg') throw bad('invocation.prompt_via');
  if (typeof inv['output'] !== 'string') throw bad('invocation.output');
  const ev = data['evidence'];
  if (
    !isRecord(ev) ||
    typeof ev['recording_id'] !== 'string' ||
    typeof ev['trace_id'] !== 'string' ||
    (ev['frames_id'] !== null && typeof ev['frames_id'] !== 'string')
  ) {
    throw bad('evidence');
  }
  const rawFiles = data['files'];
  if (!Array.isArray(rawFiles) || rawFiles.length === 0) throw bad('files');
  const files: EvidenceFile[] = rawFiles.map((f, i) => {
    if (!isRecord(f) || typeof f['url'] !== 'string') {
      throw bad(`files[${i}]`);
    }
    const file = {
      id: typeof f['id'] === 'string' ? f['id'] : `file-${i}`,
      url: f['url'],
      bytes: typeof f['bytes'] === 'number' ? f['bytes'] : null,
    };
    if (f['kind'] === 'screencast') {
      if (typeof f['token'] !== 'string') throw bad(`files[${i}].token`);
      return { ...file, kind: 'video', token: f['token'] };
    }
    if (f['kind'] === 'evidence_frames') {
      const members = f['members'];
      if (!Array.isArray(members) || members.length === 0) {
        throw bad(`files[${i}].members`);
      }
      return {
        ...file,
        kind: 'frames',
        members: members.map((m, n) => {
          if (!isRecord(m) || typeof m['token'] !== 'string') {
            throw bad(`files[${i}].members[${n}].token`);
          }
          if (typeof m['path_in_tar'] !== 'string') {
            throw new JudgeRefusal(
              `frames member ${m['token']} has no path_in_tar: refused`,
            );
          }
          return { token: m['token'], path_in_tar: m['path_in_tar'] };
        }),
      };
    }
    throw bad(`files[${i}].kind`);
  });
  if (files.some((f) => f.kind !== (input === 'video' ? 'video' : 'frames'))) {
    throw bad(`a file that is not the ${input} input`);
  }
  return {
    input,
    invocation: {
      argv,
      prompt: inv['prompt'],
      prompt_via: via,
      output: inv['output'],
      private_tmpdir: inv['private_tmpdir'] === true,
    },
    evidence: {
      recording_id: ev['recording_id'],
      trace_id: ev['trace_id'],
      frames_id: ev['frames_id'],
    },
    files,
  };
}

/** Every evidence token, in order: a video's, or each frames member's. */
function evidenceTokens(files: readonly EvidenceFile[]): string[] {
  return files.flatMap((f) =>
    f.kind === 'video' ? [f.token] : f.members.map((m) => m.token),
  );
}

/**
 * A member path the CLI will unpack: relative, under `frames/`, with no
 * `.`, `..` or empty segment, no backslash and no NUL.
 */
function isSafeMemberPath(p: string): boolean {
  if (isAbsolute(p) || p.includes('\\') || p.includes('\0')) return false;
  const parts = p.split('/');
  if (parts.length < 2 || parts[0] !== 'frames') return false;
  return parts.every((s) => s !== '' && s !== '.' && s !== '..');
}

/**
 * D6.2 — the checks made before anything is downloaded: every token is a
 * whole `{{levr_file_<n>}}` and supplied once; every frames member path is
 * safe and listed once; every evidence token appears in the invocation, and
 * the invocation names no token nothing supplies.
 */
function checkTokens(input: JudgeInput): void {
  const tokens = evidenceTokens(input.files);
  const seen = new Set<string>();
  for (const token of tokens) {
    if (!FILE_TOKEN_RE.test(token)) {
      throw new JudgeRefusal(
        `evidence token ${JSON.stringify(token)} is not of the form {{levr_file_<n>}}: refused`,
      );
    }
    if (seen.has(token)) {
      throw new JudgeRefusal(
        `evidence token ${token} is supplied twice: refused`,
      );
    }
    seen.add(token);
  }
  const paths = new Set<string>();
  for (const f of input.files) {
    if (f.kind !== 'frames') continue;
    for (const m of f.members) {
      if (!isSafeMemberPath(m.path_in_tar)) {
        throw new JudgeRefusal(
          `frames member ${m.token} names ${JSON.stringify(m.path_in_tar)}, outside frames/: refused`,
        );
      }
      if (paths.has(m.path_in_tar)) {
        throw new JudgeRefusal(
          `two frames members name ${m.path_in_tar}: refused`,
        );
      }
      paths.add(m.path_in_tar);
    }
  }
  const { argv, prompt } = input.invocation;
  const texts = [...argv, prompt];
  for (const token of tokens) {
    if (!texts.some((t) => t.includes(token))) {
      throw new JudgeRefusal(
        `the invocation never names evidence file ${token}, so the judge could answer without reading it: refused`,
      );
    }
  }
  for (const text of texts) {
    for (const named of text.match(ANY_LEVR_TOKEN_RE) ?? []) {
      if (named !== UX_FLOW_EVIDENCE_DIR_PLACEHOLDER && !seen.has(named)) {
        throw new JudgeRefusal(
          `the invocation names ${named}, which no evidence file supplies: refused`,
        );
      }
    }
  }
}

function isLocalHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1';
}

/** A link without its query string: a signed one opens the file for anyone. */
function unsigned(url: string): string {
  return url.replace(/[?#].*$/s, '');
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
function parseDownloadUrl(url: string, apiUrl: string) {
  let target: URL;
  let api: URL;
  try {
    target = new URL(url);
    api = new URL(apiUrl);
  } catch {
    throw new JudgeRefusal(
      `download URL ${unsigned(url)} is not a URL: refused`,
    );
  }
  const schemeOk =
    target.protocol === 'https:' ||
    (target.protocol === 'http:' && isLocalHost(api.hostname));
  const refuse = (why: string) =>
    new JudgeRefusal(
      `refusing to download ${target.origin}${target.pathname}: ${why}`,
    );
  const onlyFromApi =
    `evidence is downloaded only from the API origin ${api.origin}` +
    (isLocalHost(api.hostname) ? '' : ' over https');
  if (!schemeOk || target.username !== '' || target.password !== '') {
    throw refuse(onlyFromApi);
  }
  return { target, api, refuse, onlyFromApi };
}

/** D6.2 — a URL this CLI asks: only on the API origin it is configured with. */
function checkDownloadUrl(url: string, apiUrl: string): URL {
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
function ownDownloadUrl(link: string, apiUrl: string): string {
  const { target, refuse } = parseDownloadUrl(link, apiUrl);
  const id = SIGNED_FILE_ROUTE_RE.exec(target.pathname)?.[1];
  const expires = target.searchParams.get('expires');
  const sig = target.searchParams.get('sig');
  if (!id || !expires || !sig) {
    throw refuse('it is not a signed file link');
  }
  const query = new URLSearchParams({ expires, sig });
  const own = `${apiUrl}/v1/files/${id}/signed?${query.toString()}`;
  return checkDownloadUrl(own, apiUrl).href;
}

/**
 * The size an answer states for its body, or null. A compressed answer
 * states the size that travelled, which says nothing about the file's.
 */
function contentLength(res: Response): number | null {
  const stated = res.headers.get('content-length');
  return stated === null || res.headers.has('content-encoding')
    ? null
    : Number(stated);
}

/** The body of an answer, refused as soon as it is over `limit` bytes. */
async function readBody(
  res: Response,
  limit: number,
  path: string,
): Promise<Buffer> {
  const body = (res.body ?? []) as AsyncIterable<Uint8Array> | Uint8Array[];
  const chunks: Uint8Array[] = [];
  let size = 0;
  // Leaving the loop cancels the rest of the download.
  for await (const chunk of body) {
    size += chunk.length;
    if (size > limit) {
      throw new Error(`the download of ${path} gave more than ${limit} bytes`);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * One file, whole, from the API origin only; a redirect elsewhere is
 * refused, and so is an empty file or one that is not the stated size: a
 * judge must never answer from a part of the evidence.
 */
async function download(
  deps: GatesJudgeDeps,
  file: EvidenceFile,
  apiUrl: string,
  signal: AbortSignal,
): Promise<Buffer> {
  let current = checkDownloadUrl(file.url, apiUrl);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let res: Response;
    try {
      res = await deps.fetch(current.href, { redirect: 'manual', signal });
    } catch (error) {
      throw new Error(
        `download of ${current.pathname} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) {
        throw new Error(`download of ${current.pathname} redirected nowhere`);
      }
      current = checkDownloadUrl(new URL(location, current).href, apiUrl);
      continue;
    }
    if (res.status !== 200) {
      throw new Error(
        `download of ${current.pathname} failed (HTTP ${res.status})`,
      );
    }
    const expected = file.bytes ?? contentLength(res);
    const { maxBytes } =
      CAPTURE_KINDS[file.kind === 'video' ? 'screencast' : 'evidence_frames'];
    const body = await readBody(
      res,
      Math.min(expected ?? maxBytes, maxBytes),
      current.pathname,
    );
    if (body.length === 0) {
      throw new Error(`the download of ${current.pathname} is empty`);
    }
    if (expected !== null && body.length !== expected) {
      throw new Error(
        `the download of ${current.pathname} gave ${body.length} of ${expected} bytes`,
      );
    }
    return body;
  }
  throw new Error(
    `download of ${current.pathname} redirected more than ${MAX_REDIRECTS} times`,
  );
}

interface TarEntry {
  name: string;
  type: string;
  data: Buffer;
}

function cString(block: Buffer, at: number, width: number): string {
  const field = block.subarray(at, at + width);
  const end = field.indexOf(0);
  return field.subarray(0, end === -1 ? width : end).toString('utf8');
}

function octalField(block: Buffer, at: number, width: number): number {
  const text = cString(block, at, width).trim();
  if (!/^[0-7]+$/.test(text)) return Number.NaN;
  return parseInt(text, 8);
}

/**
 * A ustar archive's entries. Reads only: nothing is written here. A bad
 * checksum, a truncated entry, or a header that can rename a later entry
 * (pax `x`/`g`, GNU `L`/`K`) refuses the whole archive.
 */
function readTar(buf: Buffer): TarEntry[] {
  const entries: TarEntry[] = [];
  let off = 0;
  while (off + 512 <= buf.length) {
    const header = buf.subarray(off, off + 512);
    if (header.every((b) => b === 0)) break;
    let sum = 0;
    for (let i = 0; i < 512; i++) {
      sum += i >= 148 && i < 156 ? 0x20 : header[i]!;
    }
    if (octalField(header, 148, 8) !== sum) {
      throw new JudgeRefusal(
        'the frames tar has a bad header checksum: refused',
      );
    }
    const size = octalField(header, 124, 12);
    if (!Number.isSafeInteger(size)) {
      throw new JudgeRefusal('the frames tar has a bad entry size: refused');
    }
    const typeByte = header[156]!;
    const type = typeByte === 0 ? '0' : String.fromCharCode(typeByte);
    if (['x', 'g', 'L', 'K'].includes(type)) {
      throw new JudgeRefusal(
        `the frames tar carries a ${type} header that can rename entries: refused`,
      );
    }
    const name = cString(header, 0, 100);
    const prefix =
      cString(header, 257, 6) === 'ustar' ? cString(header, 345, 155) : '';
    const start = off + 512;
    const end = start + size;
    if (end > buf.length) {
      throw new JudgeRefusal('the frames tar is truncated: refused');
    }
    entries.push({
      name: prefix ? `${prefix}/${name}` : name,
      type,
      data: buf.subarray(start, end),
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
async function unpackFrames(
  tar: Buffer,
  members: readonly Member[],
  dir: string,
): Promise<Map<string, string>> {
  const entries = readTar(tar);
  const root = resolve(dir);
  const planned: Array<{ token: string; target: string; data: Buffer }> = [];
  for (const m of members) {
    const found = entries.filter((e) => e.name === m.path_in_tar);
    if (found.length === 0) {
      throw new JudgeRefusal(
        `frames member ${m.path_in_tar} is not in the frames tar: refused`,
      );
    }
    if (found.length > 1) {
      throw new JudgeRefusal(
        `frames member ${m.path_in_tar} appears twice in the frames tar: refused`,
      );
    }
    const entry = found[0]!;
    if (entry.type !== '0') {
      throw new JudgeRefusal(
        `frames member ${m.path_in_tar} is not a regular file in the tar (a link or a folder): refused`,
      );
    }
    if (entry.data.length === 0) {
      throw new JudgeRefusal(
        `frames member ${m.path_in_tar} is empty: refused`,
      );
    }
    const target = resolve(root, ...m.path_in_tar.split('/'));
    if (!target.startsWith(`${root}${sep}`)) {
      throw new JudgeRefusal(
        `frames member ${m.path_in_tar} lands outside the evidence folder: refused`,
      );
    }
    planned.push({ token: m.token, target, data: entry.data });
  }
  const paths = new Map<string, string>();
  for (const p of planned) {
    await mkdir(resolve(p.target, '..'), { recursive: true });
    await writeFile(p.target, p.data, { flag: 'wx' });
    paths.set(p.token, p.target);
  }
  return paths;
}

/** Each token replaced literally (never as a pattern) by its value. */
function substitute(text: string, values: ReadonlyMap<string, string>): string {
  let out = text;
  for (const [token, value] of values) out = out.split(token).join(value);
  return out;
}

function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    if (process.platform !== 'win32') accessSync(path, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The judge's environment: this one, without the CLI's own credentials. */
function judgeEnv(own: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(own).filter(
      ([name]) => !CLI_CREDENTIAL_VARS.has(name.toUpperCase()),
    ),
  );
}

/** This CLI's credentials: its variables and the stored login, none empty. */
function ownCredentials(
  own: NodeJS.ProcessEnv,
  stored: StoredCredentials | null,
): string[] {
  const values: unknown[] = [
    ...Object.entries(own)
      .filter(([name]) => CLI_CREDENTIAL_VARS.has(name.toUpperCase()))
      .map(([, value]) => value),
    stored?.access_token,
    stored?.refresh_token,
  ];
  return values.filter((v): v is string => typeof v === 'string' && v !== '');
}

/**
 * What the judge printed, without this CLI's credentials: the judge never
 * gets them, but it can read files that hold one.
 */
function withoutOwnCredentials(text: string, own: readonly string[]): string {
  return own.reduce((s, value) => s.split(value).join('[REDACTED]'), text);
}

/** The masked end of the judge's stderr. */
function stderrTail(stderr: string, own: readonly string[]): string {
  return redactCiLogWindow(
    withoutOwnCredentials(stderr, own),
    STDERR_TAIL_CHARS,
  );
}

/**
 * The judge's whole stdout, masked as its stderr is. The answer is JSON, so
 * the text between two escapes is masked on its own: the `n` of a `\n` would
 * otherwise hide the start of a token right after it, and the backslash must
 * keep the character it escapes for the answer to parse. After a literal
 * backslash that character is a token's own first one, so the text is masked
 * once more together with it; the character itself stays.
 */
function maskAnswer(stdout: string, own: readonly string[]): string {
  return withoutOwnCredentials(stdout, own).replace(
    /(\\+(?:u[0-9a-fA-F]{4}|[bfnrt])?|^)([^\\]*)/g,
    (_match, escape: string, text: string) => {
      const last = escape.slice(-1);
      const masked = redactCiLogTokens(last + redactCiLogTokens(text));
      return escape + masked.slice(masked.startsWith(last) ? last.length : 0);
    },
  );
}

/**
 * A variable of a COPIED environment. Windows ignores the case of a name
 * (`Path`), which only `process.env` itself does for us.
 */
function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  if (process.platform !== 'win32') return env[name];
  const key = Object.keys(env).find((k) => k.toUpperCase() === name);
  return key === undefined ? undefined : env[key];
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
function findProgram(program: string, env: NodeJS.ProcessEnv): string | null {
  let exts = [''];
  if (process.platform === 'win32') {
    const known = (envValue(env, 'PATHEXT') ?? '.EXE;.CMD;.BAT')
      .split(';')
      .filter((ext) => ext !== '');
    const name = program.toUpperCase();
    if (!known.some((ext) => name.endsWith(ext.toUpperCase()))) exts = known;
  }
  const candidates =
    program.includes('/') || program.includes('\\')
      ? exts.map((ext) => program + ext)
      : (envValue(env, 'PATH') ?? '')
          .split(delimiter)
          .filter((d) => d !== '')
          .flatMap((d) => exts.map((ext) => join(d, program + ext)));
  const needsShell = (path: string) =>
    process.platform === 'win32' && /\.(cmd|bat)$/i.test(path);
  const files = candidates.filter(isExecutableFile);
  const found = files.find((path) => !needsShell(path)) ?? files[0] ?? null;
  if (found && needsShell(found)) {
    throw new JudgeRefusal(
      `${found} needs a shell to run, and the judge never runs through one: install a native ${program}`,
    );
  }
  return found && resolve(found);
}

/** Whether this command could run that judge program here, by the same rules. */
export function canRunJudge(program: string): boolean {
  try {
    return findProgram(program, process.env) !== null;
  } catch (error) {
    if (error instanceof JudgeRefusal) return false;
    throw error;
  }
}

interface ProcessResult {
  exitCode: number;
  stdout: Buffer;
  stderr: Buffer;
  spawnError?: NodeJS.ErrnoException;
}

interface ProcessOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Aborted on any of `STOP_SIGNALS`. */
  signal: AbortSignal;
  startLimit: GatesJudgeDeps['startLimit'];
}

/** Ends a process and everything it started (its group, on POSIX). */
function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === 'win32') {
    // Windows' own tool by its full path, never whatever PATH finds first.
    const taskkill = join(
      envValue(process.env, 'SYSTEMROOT') ?? 'C:\\Windows',
      'System32',
      'taskkill.exe',
    );
    const killed = spawnSync(
      taskkill,
      ['/pid', String(child.pid), '/T', '/F'],
      {
        stdio: 'ignore',
        windowsHide: true,
        timeout: EXIT_GRACE_MS,
        killSignal: 'SIGKILL',
      },
    );
    // Without the tool, at least the judge itself.
    if (killed.status !== 0) child.kill('SIGKILL');
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    // It already exited.
  }
}

/**
 * One process, argv only (never a shell), its input piped to stdin. At the
 * time limit, past `STDOUT_MAX_BYTES`, or when the command is interrupted,
 * its whole tree is stopped and the run is refused: what it had printed is
 * never read as an answer.
 */
function runProcess(
  file: string,
  args: readonly string[],
  input: Buffer | string,
  { cwd, env, signal, startLimit }: ProcessOptions,
): Promise<ProcessResult> {
  return new Promise((done, refuse) => {
    signal.throwIfAborted();
    const stdout: Buffer[] = [];
    let stdoutBytes = 0;
    let stderr: Buffer = Buffer.alloc(0);
    let exitCode: number | null = null;
    let refusal: JudgeRefusal | null = null;
    let grace: NodeJS.Timeout | undefined;
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(file, [...args], {
        cwd,
        env,
        shell: false,
        // The leader of its own group, so that `killTree` reaches all of it.
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (error) {
      // Some failures to start are thrown, not sent as an 'error' event.
      const spawnError = error as NodeJS.ErrnoException;
      done({ exitCode: 127, stdout: stderr, stderr, spawnError });
      return;
    }
    /** Settles the run; a promise settles once, so a later call does nothing. */
    const finish = (code: number, spawnError?: NodeJS.ErrnoException) => {
      cancelLimit();
      clearTimeout(grace);
      signal.removeEventListener('abort', onAbort);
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
        ...(spawnError ? { spawnError } : {}),
      });
    };
    const finishSoon = () => {
      clearTimeout(grace);
      grace = setTimeout(() => {
        // What still holds the output open was left behind by the process.
        killTree(child);
        finish(exitCode ?? 1);
      }, EXIT_GRACE_MS);
    };
    const stop = (why: string) => {
      refusal = new JudgeRefusal(why);
      killTree(child);
      if (exitCode === null) finishSoon();
      else finish(exitCode);
    };
    const onAbort = () => stop('interrupted');
    signal.addEventListener('abort', onAbort, { once: true });
    const cancelLimit = startLimit(JUDGE_TIME_LIMIT_MS, () =>
      stop(
        `the judge did not answer within ${JUDGE_TIME_LIMIT_MS / 60_000} minutes and was stopped. ` +
          'Run the judge program once by itself: if it asks for a login or an approval, give it, then run this command again',
      ),
    );
    child.stdout.on('data', (d: Buffer) => {
      stdoutBytes += d.length;
      if (stdoutBytes > STDOUT_MAX_BYTES) {
        stop('the judge printed more than 64 MB and was stopped');
        return;
      }
      stdout.push(d);
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr = Buffer.concat([stderr, d]).subarray(-STDERR_KEEP_BYTES);
    });
    child.on('error', (error: NodeJS.ErrnoException) => finish(127, error));
    child.on('exit', (code, killedBy) => {
      cancelLimit();
      exitCode = code ?? (killedBy ? 128 : 1);
      if (refusal) finish(exitCode);
      else finishSoon();
    });
    child.on('close', () => {
      // What it left behind without its output open. Not on Windows, which
      // has no group to name: the id alone may be another program's by now.
      if (process.platform !== 'win32') killTree(child);
      finish(exitCode ?? 1);
    });
    // A judge that never reads its stdin closes the pipe: not our error.
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

interface JudgeRun {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/**
 * D6.2 — run the judge as rendered: argv, the prompt on stdin or as the
 * last argument, in the evidence folder. A `stream-json` judge's prompt is
 * wrapped and its output filtered by the shared scripts, run as `node -e`.
 */
async function runJudge(
  deps: GatesJudgeDeps,
  program: string,
  argv: readonly string[],
  prompt: string,
  invocation: Invocation,
  options: ProcessOptions,
): Promise<JudgeRun> {
  const node = deps.nodePath();
  const streamJson = invocation.output === 'stream-json';
  let stdin: Buffer | string = '';
  if (invocation.prompt_via === 'stdin') {
    stdin = prompt;
    if (streamJson) {
      const wrapped = await runProcess(
        node,
        ['-e', STREAM_JSON_USER_LINE_SCRIPT],
        prompt,
        options,
      );
      if (wrapped.exitCode !== 0) {
        throw new JudgeRefusal(
          `the stream-json prompt wrap failed (exit ${wrapped.exitCode}): ${wrapped.stderr.toString('utf8').slice(-400)}`,
        );
      }
      stdin = wrapped.stdout;
    }
  } else if (Buffer.byteLength(prompt) > ARGV_TRANSPORT_MAX_BYTES) {
    throw new JudgeRefusal(
      `the judge takes its prompt as one argument, and this one is ${Buffer.byteLength(prompt)} bytes, over the limit of ${ARGV_TRANSPORT_MAX_BYTES}. ` +
        'Record a shorter walk, or choose a UX flow judge that reads its prompt from stdin (codex or claude)',
    );
  }
  const args =
    invocation.prompt_via === 'arg'
      ? [...argv.slice(1), prompt]
      : argv.slice(1);
  const judged = await runProcess(program, args, stdin, options);
  if (judged.spawnError) {
    if (judged.spawnError.code === 'ENOENT') {
      throw new JudgeRefusal(
        `${argv[0]} is not installed: install ${argv[0]} or run levr gates setup`,
      );
    }
    throw new JudgeRefusal(
      `${argv[0]} could not be started: ${judged.spawnError.message}`,
    );
  }
  let stdout = judged.stdout.toString('utf8');
  let stderr = judged.stderr.toString('utf8');
  if (streamJson) {
    const filtered = await runProcess(
      node,
      ['-e', STREAM_JSON_RESULT_FILTER],
      judged.stdout,
      options,
    );
    stdout = filtered.stdout.toString('utf8');
    stderr += filtered.stderr.toString('utf8');
  }
  return { exitCode: judged.exitCode, stdout, stderr };
}

/** A judge command as text: its argv, the prompt named, never pasted. */
function displayCommand({
  argv,
  prompt_via,
}: Pick<Invocation, 'argv' | 'prompt_via'>): string {
  const prompt = '"<the UX flow prompt>"';
  return `${argv.join(' ')}${prompt_via === 'arg' ? '' : ' <'} ${prompt}`;
}

/** The server's own words for a failed call: its message, else its body. */
function serverReason(error: unknown): string {
  if (typeof error === 'string') return error;
  if (isRecord(error)) {
    const m = error['message'];
    if (typeof m === 'string') return m;
    if (isStringArray(m)) return m.join('; ');
    if (typeof error['reason'] === 'string') return error['reason'];
  }
  return JSON.stringify(error) ?? 'request failed';
}

interface Receipt {
  link_id?: string;
  accepted?: boolean;
  recorded_status?: string;
  code?: string;
  reason?: string;
  attempt_run_id?: string;
  /** The recording already had this recorded result; nothing was written. */
  ux_flow_retry?: boolean;
}

/**
 * `levr gates judge <issue> --link <uuid> --recording <id>` — see the file
 * header. Exit 0 only when the server recorded PASS for this link.
 */
export async function gatesJudgeHandler(
  this: LocalContext,
  flags: GatesJudgeFlags,
  issue: string,
): Promise<void> {
  const deps = gatesJudgeDeps;
  const out = (s: string) => this.process.stdout.write(`${s}\n`);
  const fail = (message: string): void => {
    this.logger.error(message);
    this.process.exitCode = 1;
  };

  // Without a session or the issue: each call prints why and returns null.
  // The failing exit code is written HERE, on the paths that fail, and never
  // as a default taken back on success: the binary keeps the last non-zero
  // exit code a handler writes (`stickyExitCode`), so "1 until proven
  // otherwise" made a recorded PASS exit 1 in 0.16.0.
  const session = await deps.openSession(this, flags['workspace-id']);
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
    query: { link_id: flags.link, recording_id: flags.recording },
  });
  if (fetched.error !== undefined && fetched.error !== null) {
    const status = fetched.response?.status;
    // A 409 is the server's reason, printed verbatim (walk the flow again,
    // or the judge cannot read this recording).
    fail(
      status === 409
        ? serverReason(fetched.error)
        : `ux-flow-input failed (${String(status ?? 'unknown')}): ${serverReason(fetched.error)}`,
    );
    return;
  }

  const apiUrl = deps.apiUrl();
  const ownEnv = deps.env();
  const env = judgeEnv(ownEnv);
  const secrets = ownCredentials(ownEnv, deps.readCredentials());
  let input: JudgeInput;
  let program: string;
  try {
    input = parseJudgeInput(fetched.data);
    checkTokens(input);
    for (const f of input.files) f.url = ownDownloadUrl(f.url, apiUrl);
    const bin = input.invocation.argv[0]!;
    const found = findProgram(bin, env);
    if (!found) {
      throw new JudgeRefusal(
        `${bin} is not on PATH: install ${bin} or run levr gates setup`,
      );
    }
    program = found;
  } catch (error) {
    if (!(error instanceof JudgeRefusal)) throw error;
    fail(`${error.message}. Nothing was reported; the check is still open.`);
    return;
  }

  if (flags['dry-run']) {
    out(
      JSON.stringify(
        {
          dry_run: true,
          issue,
          link_id: flags.link,
          recording_id: flags.recording,
          input: input.input,
          // The prompt holds the text typed in the walk: not for a log.
          invocation: {
            ...input.invocation,
            prompt: `<the UX flow prompt, ${input.invocation.prompt.length} characters>`,
          },
          judge_program: program,
          downloads: input.files.map(({ bytes: _bytes, ...f }) => ({
            ...f,
            url: unsigned(f.url),
          })),
          report_entry_shape: {
            gate_type: 'ux_flow',
            link_id: flags.link,
            steps: [
              {
                command: displayCommand(input.invocation),
                exit_code: '<n>',
                stdout_tail: '<the whole judge stdout>',
                stderr_tail: `<last ${STDERR_TAIL_CHARS} chars>`,
                step_id: UX_FLOW_JUDGE_STEP_ID,
              },
            ],
            ux_flow_evidence: { ...input.evidence, input: input.input },
          },
        },
        null,
        2,
      ),
    );
    this.process.exitCode = 0;
    return;
  }

  // Absolute: the judge starts in the evidence folder, not here.
  const root = resolve(deps.tmpRoot());
  let evidenceDir: string | null = null;
  let privateTmp: string | null = null;
  let run: JudgeRun | null = null;
  let refusal = '';
  // A stop signal ends the download or the judge, so that the `finally`
  // still removes the recording. Repeats are ignored while it does.
  const interrupt = new AbortController();
  const onSignal = (signal: NodeJS.Signals) => interrupt.abort(signal);
  for (const signal of STOP_SIGNALS) process.on(signal, onSignal);
  // Nor may a failed write end it first: the terminal, or the program this
  // output is piped to, can be gone.
  const ignore = () => {};
  const outputs = [process.stdout, process.stderr];
  for (const stream of outputs) stream.on('error', ignore);
  try {
    evidenceDir = await mkdtemp(join(root, 'levr-ux-flow-'));
    const values = new Map<string, string>();
    for (const f of input.files) {
      let bytes: Buffer;
      try {
        bytes = await download(deps, f, apiUrl, interrupt.signal);
      } catch (error) {
        if (error instanceof JudgeRefusal) throw error;
        throw new JudgeRefusal(
          error instanceof Error ? error.message : String(error),
        );
      }
      if (f.kind === 'video') {
        const path = join(evidenceDir, 'recording.webm');
        await writeFile(path, bytes, { flag: 'wx' });
        values.set(f.token, path);
      } else {
        for (const [token, path] of await unpackFrames(
          bytes,
          f.members,
          evidenceDir,
        )) {
          values.set(token, path);
        }
      }
    }
    values.set(UX_FLOW_EVIDENCE_DIR_PLACEHOLDER, evidenceDir);
    if (input.invocation.private_tmpdir) {
      privateTmp = await mkdtemp(join(root, 'levr-ux-flow-tmp-'));
      env['TMPDIR'] = privateTmp;
    }
    const argv = input.invocation.argv.map((a) => substitute(a, values));
    const prompt = substitute(input.invocation.prompt, values);
    // Never run unseen, as `levr gates run`: on stderr beside the JSON.
    const command = displayCommand({ ...input.invocation, argv });
    const announce = `Running the judge (${program}): ${command}`;
    if (flags.json) this.process.stderr.write(`${announce}\n`);
    else out(announce);
    run = await runJudge(deps, program, argv, prompt, input.invocation, {
      cwd: evidenceDir,
      env,
      signal: interrupt.signal,
      startLimit: deps.startLimit,
    });
  } catch (error) {
    // Said below, once the evidence is gone.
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
        // Never lose a finished verdict to this.
        this.process.stderr.write(
          `Could not remove the temporary folder ${dir}, which may hold the recording: delete it yourself (${error instanceof Error ? error.message : String(error)}).\n`,
        );
      }
    }
    for (const signal of STOP_SIGNALS) process.off(signal, onSignal);
    for (const stream of outputs) stream.off('error', ignore);
  }
  if (interrupt.signal.aborted) {
    refusal = `Interrupted (${String(interrupt.signal.reason)})`;
  }
  if (refusal !== '' || !run) {
    fail(`${refusal}. Nothing was reported; the check is still open.`);
    return;
  }
  // Read again: another levr command may have renewed the login meanwhile.
  secrets.push(...ownCredentials({}, deps.readCredentials()));
  const stdout = maskAnswer(run.stdout, secrets);
  const stderr = stderrTail(run.stderr, secrets);
  const showStderr = () => {
    if (stderr.trim() === '') return;
    this.process.stderr.write(
      `The end of the judge's error output:\n${stderr.trimEnd()}\n`,
    );
  };

  const result: UxFlowReportResult = {
    gate_type: 'ux_flow',
    link_id: flags.link,
    steps: [
      {
        command: displayCommand(input.invocation),
        exit_code: run.exitCode,
        // The WHOLE answer: the server reads the verdict object from it.
        stdout_tail: stdout,
        stderr_tail: stderr,
        step_id: UX_FLOW_JUDGE_STEP_ID,
      },
    ],
    // Copied from the judge input, never derived here.
    ux_flow_evidence: { ...input.evidence, input: input.input },
  };
  if (run.exitCode !== 0) {
    if (!flags.json) {
      out(`The judge exited ${run.exitCode}; reporting its answer as is.`);
    }
    showStderr();
  }

  // The judge can outlast the login this command started with.
  try {
    await session.refreshAuth();
  } catch (error) {
    if (!(error instanceof TransientRefreshError)) {
      fail(
        `${error instanceof Error ? error.message : String(error)}\nNothing was reported; the check is still open.`,
      );
      return;
    }
    // A login is renewed before it runs out, so the one held may still work.
    this.process.stderr.write(
      'The login could not be renewed just now; reporting with the current one.\n',
    );
  }

  // The answer was lost, not refused: the server may have recorded it, and
  // then a second round on this recording is refused.
  const failUnknown = (why: string) =>
    fail(
      `gate-results failed: ${why}. The verdict may or may not have been recorded. ` +
        `Check with levr gates status ${issue} before you judge this recording again.`,
    );
  let reported: SdkOutcome;
  try {
    reported = await deps.issueGateVerificationReportGateResultsV1({
      path: { id: issueId },
      body: { results: [result] },
    });
  } catch (error) {
    failUnknown(error instanceof Error ? error.message : String(error));
    return;
  }
  if (reported.error !== undefined && reported.error !== null) {
    const status = reported.response?.status;
    if (status === undefined || status >= 500) {
      failUnknown(
        status === undefined
          ? 'no answer from the server'
          : `HTTP ${status}: ${serverReason(reported.error)}`,
      );
      return;
    }
    // A judge can exit 0 and still say only here why it gave no verdict.
    if (status === 422 && run.exitCode === 0) showStderr();
    fail(
      `${status === 422 ? '' : `gate-results failed (${status}): `}${serverReason(reported.error)}\n` +
        'Nothing was recorded: running the same command again re-judges the same recording (the check stays open).',
    );
    return;
  }

  const receipts = isRecord(reported.data)
    ? ((reported.data['receipts'] as Receipt[] | undefined) ?? [])
    : [];
  const receipt = receipts.find((r) => r.link_id === flags.link);
  const recordedPass =
    receipt?.accepted === true && receipt.recorded_status === 'pass';
  this.process.exitCode = recordedPass ? 0 : 1;
  if (flags.json) {
    // [issue:internal] D6.4 DEC-9911 — ONE object: the server's response
    // plus the judge's whole answer (the text sent in the report).
    out(
      JSON.stringify(
        {
          ...(isRecord(reported.data) ? reported.data : {}),
          judge_answer: stdout,
        },
        null,
        2,
      ),
    );
    return;
  }
  if (!receipt) {
    this.logger.error(
      `The server returned no receipt for link ${flags.link}: nothing is known to be recorded.`,
    );
    return;
  }
  if (receipt.accepted !== true) {
    this.logger.error(
      `Not recorded${receipt.code ? ` (${receipt.code})` : ''}: ${receipt.reason ?? 'no reason given'}`,
    );
    return;
  }
  const verdict = String(receipt.recorded_status ?? 'unknown').toUpperCase();
  out(
    `${issue} [${flags.link}]: verdict ${verdict} recorded (input ${input.input}).`,
  );
  if (receipt.reason) out(receipt.reason);
  // [issue:internal] D6.4 DEC-9911 — the judge's own answer, every line as
  // it wrote it, tokens masked (REMARK and FAIL lines included): the
  // server's reason carries only the verdict and the family note. For a
  // stream-json judge this is the text after the filter, as in the report.
  out(
    receipt.ux_flow_retry === true
      ? "This run's answer, not recorded now (it may differ from the recorded verdict above):"
      : "Judge's answer:",
  );
  const answer = stdout.replace(/\r?\n$/, '');
  out(answer === '' ? '(the judge printed nothing)' : answer);
  const ids = [
    `recording ${input.evidence.recording_id}`,
    `trace ${input.evidence.trace_id}`,
    ...(input.evidence.frames_id ? [`frames ${input.evidence.frames_id}`] : []),
  ].join(', ');
  out(
    `Evidence (${ids}) attached to the result` +
      (receipt.attempt_run_id ? ` in run ${receipt.attempt_run_id}.` : '.'),
  );
}
