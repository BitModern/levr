/**
 * [issue:internal] D6 — `levr gates judge`: fetch the judge input, download
 * the evidence from the API origin only, run the judge exactly as the server
 * rendered it, and report one ux_flow result with the evidence ids.
 *
 * Every test runs against in-memory fakes: a fake server (records each
 * report), a fake fetch (records each URL asked for) and a fake judge, a
 * small node script written to the test's own folder that records what it
 * received (argv, stdin, cwd, TMPDIR, the files it was pointed at).
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';

import { ARGV_TRANSPORT_MAX_BYTES, parseJudgeVerdict } from '@levr/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { refreshToken } from '../../auth/token-refresh.js';
import type { LocalContext } from '../../context.js';
import { stickyExitCode } from '../../utils/sticky-exit-code.js';
import {
  gatesJudgeDeps,
  gatesJudgeHandler,
  type GatesJudgeDeps,
  type GatesJudgeFlags,
} from './judgeHandler.js';

const API = 'https://api.levr.one';
const ISSUE_ID = '01a28920-27f8-78d3-9eba-604f1566eaa2';
const LINK = '01a28920-0000-7000-8000-00000000aaaa';
const NODE = process.execPath;
const VERDICT =
  '{"result":"pass","reason":"the new name shows in the header","review_complete":true}';
const FAMILY_NOTE =
  'The judge (google) is not the model family that walked the flow (anthropic).';

interface Outcome {
  data?: unknown;
  error?: unknown;
  response?: { status: number };
}

interface ReportBody {
  results: Array<{
    gate_type: string;
    link_id: string;
    steps: Array<{
      command: string;
      exit_code: number;
      stdout_tail: string;
      stderr_tail: string;
      step_id?: string;
    }>;
    ux_flow_evidence: Record<string, unknown>;
  }>;
}

interface JudgeRecord {
  args: string[];
  cwd: string;
  cwdEntries: string[];
  stdin: string;
  tmpdir: string | null;
  tmpEntries: string[] | null;
  /** The names of the variables it was started with, never their values. */
  envNames: string[];
  files: Record<string, string>;
}

let testDir: string;
let tmpRoot: string;
let fetched: string[];
let reports: Array<{ path: { id: string }; body: ReportBody }>;
let inputCalls: unknown[];
/** How often the login was renewed. */
let refreshes: number;
/** Every time limit the handler set. Tests end one by hand: no clock. */
let limits: Array<{ ms: number; onLimit: () => void; cancelled: boolean }>;
const saved: GatesJudgeDeps = { ...gatesJudgeDeps };

const session = {
  workspaceId: 'ws-1',
  refreshAuth: () => {
    refreshes++;
    return Promise.resolve();
  },
};

const baseFlags: GatesJudgeFlags = {
  link: LINK,
  recording: 'rec-1',
  json: false,
  'dry-run': false,
};

/**
 * A `process` that ends as the real binary does: `src/bin/cli.ts` keeps the
 * last non-zero exit code a handler wrote, whatever is written after it. So
 * reading `exitCode` here gives that failing code when there was one, and the
 * last value written otherwise. A plain object let the handler write 1 first
 * and 0 on a pass, which the published 0.16.0 turned into exit 1.
 */
function binaryProcess(out: string[], err: string[]) {
  const sticky = stickyExitCode({
    stdout: { write: (s: string) => out.push(s) },
    stderr: { write: (s: string) => err.push(s) },
    exitCode: undefined as number | undefined,
  });
  return new Proxy(sticky.process, {
    get(target, prop, receiver) {
      if (prop === 'exitCode') return sticky.failed() ?? target.exitCode;
      return Reflect.get(target, prop, receiver) as unknown;
    },
  });
}

function context() {
  const out: string[] = [];
  const err: string[] = [];
  const ctx = {
    process: binaryProcess(out, err),
    logger: {
      setVerbose: () => {},
      error: (m: string) => err.push(`${m}\n`),
      info: (m: string) => out.push(`${m}\n`),
      warn: (m: string) => err.push(`${m}\n`),
      debug: () => {},
    },
  } as unknown as LocalContext & { process: { exitCode?: number } };
  return { ctx, out, err };
}

/** A fake judge: records what it got, prints `stdout`, exits `exit`. */
function writeJudge(
  name: string,
  opts: { stdout?: string; stderr?: string; exit?: number } = {},
): { script: string; record: string } {
  const script = join(testDir, `${name}.cjs`);
  const record = join(testDir, `${name}.record.json`);
  const source = [
    "const fs = require('fs');",
    'const chunks = [];',
    "process.stdin.on('data', (d) => chunks.push(d));",
    "process.stdin.on('end', () => {",
    '  const args = process.argv.slice(2);',
    '  const files = {};',
    '  for (const a of args) {',
    "    try { if (fs.statSync(a).isFile()) files[a] = fs.readFileSync(a, 'utf8'); } catch {}",
    '  }',
    '  const tmp = process.env.TMPDIR ?? null;',
    '  let tmpEntries = null;',
    '  try { tmpEntries = fs.readdirSync(tmp); } catch {}',
    `  fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({`,
    "    args, cwd: process.cwd(), cwdEntries: fs.readdirSync('.'),",
    "    stdin: Buffer.concat(chunks).toString('utf8'), tmpdir: tmp, tmpEntries, files,",
    '    envNames: Object.keys(process.env),',
    '  }));',
    `  process.stdout.write(${JSON.stringify(opts.stdout ?? `${VERDICT}\n`)});`,
    `  process.stderr.write(${JSON.stringify(opts.stderr ?? '')});`,
    `  process.exitCode = ${String(opts.exit ?? 0)};`,
    '});',
  ].join('\n');
  writeFileSync(script, source);
  return { script, record };
}

function readRecord(record: string): JudgeRecord {
  return JSON.parse(readFileSync(record, 'utf8')) as JudgeRecord;
}

function videoInput(
  invocation: Record<string, unknown>,
  url = `${API}/v1/files/rec-1/signed?expires=1&sig=abc`,
): Record<string, unknown> {
  const prompt =
    (invocation['prompt'] as string | undefined) ?? 'Judge this UX flow.';
  return {
    input: 'video',
    prompt,
    invocation: {
      prompt,
      prompt_via: 'stdin',
      placeholders: ['{{levr_file_0}}'],
      output: 'json',
      private_tmpdir: false,
      ...invocation,
    },
    duration_ms: 10400,
    evidence: { recording_id: 'rec-1', trace_id: 'trace-1', frames_id: null },
    files: [
      {
        id: 'rec-1',
        kind: 'screencast',
        bytes: 9,
        url,
        token: '{{levr_file_0}}',
      },
    ],
    judge_family: 'google',
  };
}

function framesInput(
  invocation: Record<string, unknown>,
  members: Array<{ token: string; path_in_tar: string }>,
): Record<string, unknown> {
  const prompt = 'Judge these frames.';
  return {
    input: 'frames',
    prompt,
    invocation: {
      prompt,
      prompt_via: 'stdin',
      placeholders: members.map((m) => m.token),
      output: 'json',
      private_tmpdir: false,
      ...invocation,
    },
    duration_ms: 10400,
    evidence: {
      recording_id: 'rec-1',
      trace_id: 'trace-1',
      frames_id: 'frames-1',
    },
    files: [
      {
        id: 'frames-1',
        kind: 'evidence_frames',
        // The server does not state the size of a frames archive.
        bytes: null,
        url: `${API}/v1/files/frames-1/signed?expires=1&sig=def`,
        members,
      },
    ],
    judge_family: 'google',
  };
}

/** Writes the checksum of a ustar header, as it stands now. */
function sealHeader(h: Buffer): void {
  h.fill(0x20, 148, 156);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
}

/** A ustar archive, written here so the reader is tested against bytes. */
function tarOf(
  entries: Array<{ name: string; data?: string; type?: string }>,
): Buffer {
  const blocks: Buffer[] = [];
  for (const e of entries) {
    const data = Buffer.from(e.data ?? '');
    const h = Buffer.alloc(512);
    h.write(e.name, 0, 100, 'utf8');
    h.write('0000644\0', 100);
    h.write('0000000\0', 108);
    h.write('0000000\0', 116);
    h.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124);
    h.write('00000000000\0', 136);
    h.write(e.type ?? '0', 156);
    h.write('ustar\0', 257);
    h.write('00', 263);
    sealHeader(h);
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

type Route = Response | (() => Response);

function useFetch(routes: Record<string, Route>): void {
  gatesJudgeDeps.fetch = (url: string) => {
    fetched.push(url);
    const route = routes[url];
    if (!route) return Promise.resolve(new Response('nope', { status: 404 }));
    return Promise.resolve(typeof route === 'function' ? route() : route);
  };
}

const passReceipt = {
  link_id: LINK,
  accepted: true,
  recorded_status: 'pass',
  reason: `UX flow judge: PASS. ${FAMILY_NOTE}`,
  attempt_run_id: 'run-7',
};

/** The server: hands out `input`, answers each report with `answer`. */
function useServer(
  input: Outcome,
  answer: (body: ReportBody) => Outcome = () => ({
    data: { receipts: [passReceipt] },
    response: { status: 201 },
  }),
): void {
  gatesJudgeDeps.issueGateVerificationUxFlowInputV1 = (o) => {
    inputCalls.push(o);
    return Promise.resolve(input);
  };
  gatesJudgeDeps.issueGateVerificationReportGateResultsV1 = (o) => {
    const call = o as { path: { id: string }; body: ReportBody };
    reports.push(call);
    return Promise.resolve(answer(call.body));
  };
}

/** As D5.9: a non-zero judge exit or no verdict records nothing (422). */
function serverJudging(body: ReportBody): Outcome {
  const step = body.results[0]!.steps[0]!;
  const read = parseJudgeVerdict(step.stdout_tail, { fileMode: false });
  if (step.exit_code !== 0 || !('result' in read)) {
    return {
      error: {
        statusCode: 422,
        code: 'UX_FLOW_JUDGE_ERROR',
        message:
          'UX_FLOW_JUDGE_ERROR: the judge gave no verdict. Nothing was recorded; the check is still open.',
      },
      response: { status: 422 },
    };
  }
  return { data: { receipts: [passReceipt] }, response: { status: 201 } };
}

async function judge(flags: Partial<GatesJudgeFlags> = {}) {
  const c = context();
  await gatesJudgeHandler.call(c.ctx, { ...baseFlags, ...flags }, 'internal');
  return c;
}

const VIDEO = Buffer.from('WEBMBYTES');
const VIDEO_URL = `${API}/v1/files/rec-1/signed?expires=1&sig=abc`;

/** The server hands out one video for a judge that takes it as `--video`. */
function useVideoJudge(
  script: string,
  answer?: (body: ReportBody) => Outcome,
  program = NODE,
): void {
  useServer(
    {
      data: videoInput({
        argv: [program, script, '--video', '{{levr_file_0}}'],
      }),
    },
    answer,
  );
}

/** Nothing ran, nothing was reported, nothing is left on disk. */
function expectRefusedBeforeJudging(record: string, label?: string): void {
  expect(reports, label).toEqual([]);
  expect(existsSync(record), label).toBe(false);
  expect(readdirSync(tmpRoot), label).toEqual([]);
}

/** Puts `script` on disk as a program of its own, run by this node. */
function installProgram(path: string, script: string): void {
  writeFileSync(path, `#!${NODE}\n${readFileSync(script, 'utf8')}`);
  chmodSync(path, 0o755);
}

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const pidIn = (file: string): number => Number(readFileSync(file, 'utf8'));

/**
 * A judge that starts a helper and then does not answer. Both end by
 * themselves after a while, so a failing test leaves nothing running.
 */
function writeHangingJudge(): {
  script: string;
  judgePid: string;
  pid: string;
} {
  const script = join(testDir, 'hanging.cjs');
  const judgePid = join(testDir, 'judge.pid');
  const pid = join(testDir, 'helper.pid');
  writeFileSync(
    script,
    [
      "const fs = require('fs');",
      "const { spawn } = require('child_process');",
      "const helper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 6000)'], { stdio: 'inherit' });",
      `fs.writeFileSync(${JSON.stringify(judgePid)}, String(process.pid));`,
      `fs.writeFileSync(${JSON.stringify(`${pid}.tmp`)}, String(helper.pid));`,
      `fs.renameSync(${JSON.stringify(`${pid}.tmp`)}, ${JSON.stringify(pid)});`,
      `setTimeout(() => { process.stdout.write(${JSON.stringify(VERDICT)}); process.exit(0); }, 5000);`,
    ].join('\n'),
  );
  return { script, judgePid, pid };
}

/** Starts a hanging judge and returns once it and its helper run. */
async function startHangingJudge(program = NODE) {
  const hanging = writeHangingJudge();
  useVideoJudge(hanging.script, undefined, program);
  const pending = judge();
  await vi.waitFor(() => expect(existsSync(hanging.pid)).toBe(true), {
    timeout: 4000,
    interval: 20,
  });
  return { pending, pids: [pidIn(hanging.judgePid), pidIn(hanging.pid)] };
}

/** A killed process can take a moment to go on a loaded machine. */
async function expectAllGone(pids: number[]): Promise<void> {
  await vi.waitFor(() => expect(pids.filter(isAlive)).toEqual([]), {
    timeout: 2000,
    interval: 20,
  });
}

/** Runs `body` as if on Windows. */
async function onWindows(body: () => Promise<void>): Promise<void> {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
  try {
    await body();
  } finally {
    Object.defineProperty(process, 'platform', platform);
  }
}

/**
 * A judge that answers and exits while its helper runs on, and holds the
 * judge's output open unless `stdio` is `ignore`.
 */
function writeJudgeLeavingHelper(
  detached: boolean,
  stdio: 'inherit' | 'ignore' = 'inherit',
) {
  const script = join(testDir, 'leaves-helper.cjs');
  const judgePid = join(testDir, 'left-by.pid');
  const helperPid = join(testDir, 'left.pid');
  writeFileSync(
    script,
    [
      `const helper = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 8000)'], { detached: ${detached}, stdio: '${stdio}' });`,
      `require('fs').writeFileSync(${JSON.stringify(judgePid)}, String(process.pid));`,
      `require('fs').writeFileSync(${JSON.stringify(helperPid)}, String(helper.pid));`,
      'helper.unref();',
      `process.stdout.write(${JSON.stringify(`${VERDICT}\n`)});`,
    ].join('\n'),
  );
  return { script, judgePid, helperPid };
}

/** Ends a process a test left running. */
function endPid(file: string): void {
  if (existsSync(file) && isAlive(pidIn(file))) {
    process.kill(pidIn(file), 'SIGKILL');
  }
}

beforeEach(() => {
  testDir = realpathSync(mkdtempSync(join(tmpdir(), 'levr-judge-test-')));
  tmpRoot = join(testDir, 'tmp');
  mkdirSync(tmpRoot);
  fetched = [];
  reports = [];
  inputCalls = [];
  limits = [];
  refreshes = 0;
  gatesJudgeDeps.openSession = () => Promise.resolve(session);
  gatesJudgeDeps.resolveIssue = () => Promise.resolve({ issueId: ISSUE_ID });
  gatesJudgeDeps.apiUrl = () => API;
  gatesJudgeDeps.tmpRoot = () => tmpRoot;
  gatesJudgeDeps.env = () => ({ ...process.env });
  // Never the login of whoever runs the tests.
  gatesJudgeDeps.readCredentials = () => null;
  gatesJudgeDeps.nodePath = () => NODE;
  gatesJudgeDeps.startLimit = (ms, onLimit) => {
    const limit = { ms, onLimit, cancelled: false };
    limits.push(limit);
    return () => {
      limit.cancelled = true;
    };
  };
  useFetch({
    [`${API}/v1/files/rec-1/signed?expires=1&sig=abc`]: () =>
      new Response(VIDEO),
  });
});

afterEach(() => {
  Object.assign(gatesJudgeDeps, saved);
  rmSync(testDir, { recursive: true, force: true });
});

describe('internal D6 — levr gates judge', () => {
  it('reports the evidence ids with the raw judge output', async () => {
    const j = writeJudge('judge', { stdout: `${VERDICT}\n`, stderr: 'warn\n' });
    useServer({
      data: framesInput(
        {
          argv: [
            NODE,
            j.script,
            '-i',
            '{{levr_file_0}}',
            '-i',
            '{{levr_file_1}}',
          ],
        },
        [
          { token: '{{levr_file_0}}', path_in_tar: 'frames/0.jpg' },
          { token: '{{levr_file_1}}', path_in_tar: 'frames/1.jpg' },
        ],
      ),
    });
    useFetch({
      [`${API}/v1/files/frames-1/signed?expires=1&sig=def`]: () =>
        new Response(
          tarOf([
            { name: 'frames/0.jpg', data: 'F0' },
            { name: 'frames/1.jpg', data: 'F1' },
            { name: 'frames.jsonl', data: '{}' },
          ]),
        ),
    });
    const { ctx, out } = await judge();

    expect(inputCalls).toEqual([
      {
        path: { id: ISSUE_ID },
        query: { link_id: LINK, recording_id: 'rec-1' },
      },
    ]);
    expect(reports).toHaveLength(1);
    expect(reports[0]!.path).toEqual({ id: ISSUE_ID });
    expect(reports[0]!.body.results).toEqual([
      {
        gate_type: 'ux_flow',
        link_id: LINK,
        steps: [
          {
            command: expect.any(String) as string,
            exit_code: 0,
            stdout_tail: `${VERDICT}\n`,
            stderr_tail: 'warn\n',
            step_id: 'ux_flow_judge',
          },
        ],
        ux_flow_evidence: {
          recording_id: 'rec-1',
          trace_id: 'trace-1',
          frames_id: 'frames-1',
          input: 'frames',
        },
      },
    ]);
    // The frames tar was downloaded once.
    expect(fetched).toEqual([
      `${API}/v1/files/frames-1/signed?expires=1&sig=def`,
    ]);
    const text = out.join('');
    expect(text).toContain('PASS');
    expect(text).toContain(FAMILY_NOTE);
    expect(text).toContain('run-7');
    expect(text).toContain('trace-1');
    expect(text).toContain('frames-1');
    expect(ctx.process.exitCode).toBe(0);
  });

  it('--json prints the report response', async () => {
    const j = writeJudge('judge');
    useServer({
      data: videoInput({
        argv: [NODE, j.script, '--video', '{{levr_file_0}}'],
      }),
    });
    const { ctx, out } = await judge({ json: true });
    // DEC-9911 / DEC-9953: the response plus the judge's whole answer.
    expect(JSON.parse(out.join(''))).toEqual({
      receipts: [passReceipt],
      judge_answer: `${VERDICT}\n`,
    });
    expect(ctx.process.exitCode).toBe(0);
  });

  it('passes the prompt on stdin with the downloaded recording in place of its token', async () => {
    const j = writeJudge('judge');
    useServer({
      data: videoInput({
        argv: [NODE, j.script, '--video', '{{levr_file_0}}'],
        prompt: 'Judge this flow.\n\nEvidence files:\n- {{levr_file_0}}',
      }),
    });
    const { ctx } = await judge();
    const rec = readRecord(j.record);
    const video = rec.args[1]!;
    expect(rec.args).toEqual(['--video', video]);
    expect(video).not.toContain('{{');
    expect(rec.files[video]).toBe('WEBMBYTES');
    expect(rec.stdin).toBe(`Judge this flow.\n\nEvidence files:\n- ${video}`);
    expect(ctx.process.exitCode).toBe(0);
  });

  it('runs the judge with the evidence folder as its working directory', async () => {
    const j = writeJudge('judge');
    useServer({
      data: videoInput({
        argv: [
          NODE,
          j.script,
          '--include-directories',
          '{{levr_evidence_dir}}',
          '--video',
          '{{levr_file_0}}',
        ],
      }),
    });
    const { ctx } = await judge();
    const rec = readRecord(j.record);
    const video = rec.args[3]!;
    // The folder is removed by now, so compare paths (tmpRoot is a realpath).
    expect(rec.cwd).not.toBe(realpathSync(process.cwd()));
    // The working directory is the folder the evidence was downloaded to,
    // and the folder-grant token names that same folder.
    expect(rec.cwd).toBe(dirname(video));
    expect(rec.args[1]).toBe(rec.cwd);
    expect(rec.cwdEntries).toContain(basename(video));
    expect(rec.cwd.startsWith(tmpRoot)).toBe(true);
    expect(ctx.process.exitCode).toBe(0);
  });

  it('trace text reaches the judge as literal argv', async () => {
    const pwned = join(testDir, 'pwned-1');
    const pwned2 = join(testDir, 'pwned-2');
    const pwned3 = join(testDir, 'pwned-3');
    const prompt = `Action list:\n1. typed "$(touch ${pwned})"; touch ${pwned2}\n2. clicked \`touch ${pwned3}\``;
    const j = writeJudge('judge');
    useServer({
      data: videoInput({
        argv: [
          NODE,
          j.script,
          `--note=$(touch ${pwned3});`,
          '--video',
          '{{levr_file_0}}',
        ],
        prompt,
        prompt_via: 'arg',
      }),
    });
    const { ctx } = await judge();
    const rec = readRecord(j.record);
    expect(rec.args[0]).toBe(`--note=$(touch ${pwned3});`);
    expect(rec.args[rec.args.length - 1]).toBe(prompt);
    expect(rec.stdin).toBe('');
    expect(existsSync(pwned)).toBe(false);
    expect(existsSync(pwned2)).toBe(false);
    expect(existsSync(pwned3)).toBe(false);
    expect(ctx.process.exitCode).toBe(0);
  });

  it('binds each frame token to its tar member', async () => {
    const j = writeJudge('judge');
    // The members are listed out of file-name order AND out of tar order:
    // binding by either would hand token 0 the wrong frame.
    useServer({
      data: framesInput(
        {
          argv: [
            NODE,
            j.script,
            '-i',
            '{{levr_file_0}}',
            '-i',
            '{{levr_file_1}}',
          ],
        },
        [
          { token: '{{levr_file_0}}', path_in_tar: 'frames/7.jpg' },
          { token: '{{levr_file_1}}', path_in_tar: 'frames/3.jpg' },
        ],
      ),
    });
    useFetch({
      [`${API}/v1/files/frames-1/signed?expires=1&sig=def`]: () =>
        new Response(
          tarOf([
            { name: 'frames/3.jpg', data: 'THREE' },
            { name: 'frames/7.jpg', data: 'SEVEN' },
          ]),
        ),
    });
    const { ctx } = await judge();
    const rec = readRecord(j.record);
    expect(rec.args[0]).toBe('-i');
    expect(rec.args[1]!.endsWith(join('frames', '7.jpg'))).toBe(true);
    expect(rec.files[rec.args[1]!]).toBe('SEVEN');
    expect(rec.args[3]!.endsWith(join('frames', '3.jpg'))).toBe(true);
    expect(rec.files[rec.args[3]!]).toBe('THREE');
    expect(ctx.process.exitCode).toBe(0);
  });

  it('refuses an invocation that does not name every evidence file', async () => {
    const j = writeJudge('judge');
    // A video whose token appears nowhere: the judge would answer from text.
    useServer({
      data: videoInput({ argv: [NODE, j.script], prompt: 'Judge this.' }),
    });
    const video = await judge();
    expect(video.ctx.process.exitCode).toBe(1);
    expect(video.err.join('')).toContain('{{levr_file_0}}');

    // Frames: one member's token is missing from the invocation.
    useServer({
      data: framesInput({ argv: [NODE, j.script, '-i', '{{levr_file_0}}'] }, [
        { token: '{{levr_file_0}}', path_in_tar: 'frames/0.jpg' },
        { token: '{{levr_file_1}}', path_in_tar: 'frames/1.jpg' },
      ]),
    });
    const frames = await judge();
    expect(frames.ctx.process.exitCode).toBe(1);
    expect(frames.err.join('')).toContain('{{levr_file_1}}');

    expect(reports).toEqual([]);
    expect(existsSync(j.record)).toBe(false);
    expect(fetched).toEqual([]);

    // The same video with its token named runs and reports.
    useServer({
      data: videoInput({
        argv: [NODE, j.script, '--video', '{{levr_file_0}}'],
      }),
    });
    const ok = await judge();
    expect(ok.ctx.process.exitCode).toBe(0);
    expect(reports).toHaveLength(1);
  });

  it('refuses unknown placeholders and bad tar members before running the judge', async () => {
    const j = writeJudge('judge');
    const framesUrl = `${API}/v1/files/frames-1/signed?expires=1&sig=def`;
    const tar = tarOf([
      { name: 'frames/0.jpg', data: 'F0' },
      { name: 'frames/1.jpg', data: 'F1' },
      { name: 'other/1.jpg', data: 'O1' },
    ]);
    useFetch({ [framesUrl]: () => new Response(tar) });
    const argv2 = [
      NODE,
      j.script,
      '-i',
      '{{levr_file_0}}',
      '-i',
      '{{levr_file_1}}',
    ];
    const cases: Array<[string, Record<string, unknown>, string]> = [
      [
        'a token nothing supplies',
        videoInput({
          argv: [
            NODE,
            j.script,
            '--video',
            '{{levr_file_0}}',
            '--x',
            '{{levr_file_99}}',
          ],
        }),
        '{{levr_file_99}}',
      ],
      [
        'a member missing from the tar',
        framesInput({ argv: argv2 }, [
          { token: '{{levr_file_0}}', path_in_tar: 'frames/0.jpg' },
          { token: '{{levr_file_1}}', path_in_tar: 'frames/9.jpg' },
        ]),
        'frames/9.jpg',
      ],
      [
        'two members naming the same path',
        framesInput({ argv: argv2 }, [
          { token: '{{levr_file_0}}', path_in_tar: 'frames/0.jpg' },
          { token: '{{levr_file_1}}', path_in_tar: 'frames/0.jpg' },
        ]),
        'frames/0.jpg',
      ],
      [
        'a member outside frames/',
        framesInput({ argv: argv2 }, [
          { token: '{{levr_file_0}}', path_in_tar: 'frames/0.jpg' },
          { token: '{{levr_file_1}}', path_in_tar: 'other/1.jpg' },
        ]),
        'other/1.jpg',
      ],
    ];
    for (const [label, input, named] of cases) {
      useServer({ data: input });
      const { ctx, err } = await judge();
      expect(ctx.process.exitCode, label).toBe(1);
      expect(err.join(''), label).toContain(named);
      expect(reports, label).toEqual([]);
      expect(existsSync(j.record), label).toBe(false);
      expect(readdirSync(tmpRoot), label).toEqual([]);
    }
  });

  it('refuses a damaged or deceptive frames archive before running the judge', async () => {
    const j = writeJudge('judge');
    const frame = { name: 'frames/0.jpg', data: 'F0' };
    useServer({
      data: framesInput({ argv: [NODE, j.script, '-i', '{{levr_file_0}}'] }, [
        { token: '{{levr_file_0}}', path_in_tar: 'frames/0.jpg' },
      ]),
    });
    const judgeTar = (tar: Buffer) => {
      useFetch({
        [`${API}/v1/files/frames-1/signed?expires=1&sig=def`]: () =>
          new Response(tar),
      });
      return judge();
    };

    // Each archive differs from a good one by the one defect named, so only
    // the check for that defect can refuse it.
    const changedAfterSealing = tarOf([frame]);
    changedAfterSealing.write('0000777', 100);
    const badSize = tarOf([frame]);
    badSize.write('not a size\0', 124);
    sealHeader(badSize.subarray(0, 512));
    const renamed = (type: string) =>
      tarOf([{ name: 'header', type, data: 'path=other.jpg' }, frame]);
    const cases: Array<[string, Buffer, string]> = [
      [
        'bytes that are no archive',
        Buffer.alloc(2048, 'no tar here '),
        'bad header checksum',
      ],
      [
        'a header changed after its checksum',
        changedAfterSealing,
        'bad header checksum',
      ],
      ['a size that is no number', badSize, 'bad entry size'],
      [
        'an archive cut inside an entry',
        tarOf([frame]).subarray(0, 513),
        'the frames tar is truncated',
      ],
      ...['x', 'g', 'L', 'K'].map((type): [string, Buffer, string] => [
        `a ${type} header before the frame`,
        renamed(type),
        `carries a ${type} header that can rename entries`,
      ]),
      [
        'the same frame twice',
        tarOf([frame, { ...frame, data: 'F1' }]),
        'frames/0.jpg appears twice',
      ],
      [
        'a frame with nothing in it',
        tarOf([{ name: 'frames/0.jpg' }]),
        'frames/0.jpg is empty',
      ],
    ];
    for (const [label, tar, reason] of cases) {
      const { ctx, err } = await judgeTar(tar);
      expect(err.join(''), label).toContain(reason);
      expect(ctx.process.exitCode, label).toBe(1);
      expect(reports, label).toEqual([]);
      expect(existsSync(j.record), label).toBe(false);
      expect(readdirSync(tmpRoot), label).toEqual([]);
    }

    // The same frame in an intact archive is judged.
    const ok = await judgeTar(tarOf([frame]));
    expect(ok.ctx.process.exitCode).toBe(0);
    expect(Object.values(readRecord(j.record).files)).toEqual(['F0']);
  });

  it('refuses a frames entry outside the temp folder', async () => {
    const j = writeJudge('judge');
    const abs = join(testDir, 'abs-target.jpg');
    const framesUrl = `${API}/v1/files/frames-1/signed?expires=1&sig=def`;
    const cases: Array<[string, string, string]> = [
      ['a parent path', '../x.jpg', '../x.jpg'],
      ['an absolute path', abs, abs],
      ['a path through ..', 'frames/../../x.jpg', 'frames/../../x.jpg'],
    ];
    for (const [label, member, entry] of cases) {
      useFetch({
        [framesUrl]: () => new Response(tarOf([{ name: entry, data: 'EVIL' }])),
      });
      useServer({
        data: framesInput({ argv: [NODE, j.script, '-i', '{{levr_file_0}}'] }, [
          { token: '{{levr_file_0}}', path_in_tar: member },
        ]),
      });
      const { ctx } = await judge();
      expect(ctx.process.exitCode, label).toBe(1);
      expect(reports, label).toEqual([]);
      expect(existsSync(j.record), label).toBe(false);
      expect(existsSync(abs), label).toBe(false);
      expect(existsSync(join(testDir, 'x.jpg')), label).toBe(false);
      expect(existsSync(join(tmpRoot, 'x.jpg')), label).toBe(false);
    }

    // A link in the tar is refused, even under frames/.
    useFetch({
      [framesUrl]: () =>
        new Response(tarOf([{ name: 'frames/0.jpg', type: '2', data: '' }])),
    });
    useServer({
      data: framesInput({ argv: [NODE, j.script, '-i', '{{levr_file_0}}'] }, [
        { token: '{{levr_file_0}}', path_in_tar: 'frames/0.jpg' },
      ]),
    });
    const link = await judge();
    expect(link.ctx.process.exitCode).toBe(1);
    expect(reports).toEqual([]);
    expect(existsSync(j.record)).toBe(false);

    // The same member as a regular file is unpacked and judged.
    useFetch({
      [framesUrl]: () =>
        new Response(tarOf([{ name: 'frames/0.jpg', data: 'GOOD' }])),
    });
    const ok = await judge();
    expect(ok.ctx.process.exitCode).toBe(0);
    expect(Object.values(readRecord(j.record).files)).toEqual(['GOOD']);
  });

  it('refuses a download URL on another origin', async () => {
    const j = writeJudge('judge');
    const argv = [NODE, j.script, '--video', '{{levr_file_0}}'];
    const apiLink = `${API}/v1/files/rec-1/signed?expires=1&sig=abc`;
    const signedPath = '/v1/files/rec-1/signed?expires=1&sig=abc';
    const redirectTo = (location: string): Record<string, Route> => ({
      [apiLink]: () =>
        new Response(null, { status: 302, headers: { location } }),
    });
    // The API would answer: only the refusal stops these.
    const served = { [apiLink]: () => new Response(VIDEO) };
    const cases: Array<[string, string, Record<string, Route>]> = [
      [
        'userinfo before another host',
        `https://api.levr.one@evil.test${signedPath}`,
        served,
      ],
      [
        'a name and password for the API itself',
        `https://me:pw@api.levr.one${signedPath}`,
        served,
      ],
      ['an http downgrade', `http://api.levr.one${signedPath}`, served],
      [
        'an http link on the app address',
        `http://ai.levr.one/api${signedPath}`,
        served,
      ],
      // The host of the server's own link does not matter; a redirect's does,
      // even to the signed route.
      [
        'a redirect to another origin',
        apiLink,
        redirectTo(`https://evil.test${signedPath}`),
      ],
      [
        'a redirect to a look-alike host',
        apiLink,
        redirectTo(`https://api.levr.one.evil.test${signedPath}`),
      ],
      [
        'a redirect to http',
        apiLink,
        redirectTo(`http://api.levr.one${signedPath}`),
      ],
      [
        'a redirect with a name and password',
        apiLink,
        redirectTo(`https://me:pw@api.levr.one${signedPath}`),
      ],
    ];
    for (const [label, url, routes] of cases) {
      fetched = [];
      useFetch(routes);
      useServer({ data: videoInput({ argv }, url) });
      const { ctx, err } = await judge();
      expect(ctx.process.exitCode, label).toBe(1);
      expect(err.join(''), label).toContain(
        'evidence is downloaded only from the API origin https://api.levr.one',
      );
      expect(reports, label).toEqual([]);
      expect(existsSync(j.record), label).toBe(false);
      // A refused link asks nothing; a refused redirect only the first URL.
      expect(fetched, label).toEqual(url === apiLink ? [apiLink] : []);
    }

    // A redirect that stays on the API origin is followed.
    const moved = `${API}/v1/files/rec-1/moved?sig=abc`;
    useFetch({
      [apiLink]: () =>
        new Response(null, { status: 302, headers: { location: moved } }),
      [moved]: () => new Response(VIDEO),
    });
    useServer({ data: videoInput({ argv }, apiLink) });
    const ok = await judge();
    expect(ok.ctx.process.exitCode).toBe(0);
    expect(reports).toHaveLength(1);
  });

  // The server signs links on its own address, which is not the CLI's: in
  // production https://ai.levr.one/api, where the CLI talks to
  // https://api.levr.one. Both reach the same routes (the first without its
  // /api), and the signature covers the file and the expiry, not the host.
  it.each([
    {
      input: 'video',
      path: '/v1/files/rec-1/signed?expires=1790000000&sig=aB-_9',
      body: () => VIDEO,
      seen: 'WEBMBYTES',
      data: (argv: string[]) =>
        videoInput({ argv: [...argv, '--video', '{{levr_file_0}}'] }),
    },
    {
      input: 'frames',
      path: '/v1/files/frames-1/signed?expires=1790000000&sig=cD-_8',
      body: () => tarOf([{ name: 'frames/0.jpg', data: 'F0' }]),
      seen: 'F0',
      data: (argv: string[]) =>
        framesInput({ argv: [...argv, '-i', '{{levr_file_0}}'] }, [
          { token: '{{levr_file_0}}', path_in_tar: 'frames/0.jpg' },
        ]),
    },
  ])(
    'downloads a $input link signed on the app address from its own API address',
    async ({ path, body, seen, data }) => {
      const j = writeJudge('judge');
      // [the CLI's API address, the address the server signs on]
      const addresses: Array<[string, string]> = [
        ['https://api.levr.one', 'https://ai.levr.one/api'],
        ['https://api.levr.now', 'https://ai.levr.now/api'],
        ['https://ai.levr.one/api', 'https://api.levr.one'],
        ['https://ai.levr.one/api', 'https://ai.levr.one/api'],
        // Whatever host the link names, only the CLI's own API is asked.
        ['https://api.levr.one', 'https://elsewhere.test'],
      ];
      for (const [api, server] of addresses) {
        const label = `${server} for ${api}`;
        fetched = [];
        reports = [];
        gatesJudgeDeps.apiUrl = () => api;
        useFetch({ [api + path]: () => new Response(body()) });
        const answer = data([NODE, j.script]);
        (answer['files'] as Array<Record<string, unknown>>)[0]!['url'] =
          server + path;
        useServer({ data: answer });
        const { ctx, err } = await judge();
        expect(err.join(''), label).toBe('');
        expect(ctx.process.exitCode, label).toBe(0);
        expect(fetched, label).toEqual([api + path]);
        expect(reports, label).toHaveLength(1);
        expect(Object.values(readRecord(j.record).files), label).toEqual([
          seen,
        ]);
      }
    },
  );

  it('asks only with the expiry and the signature of the link', async () => {
    const j = writeJudge('judge');
    useFetch({ [VIDEO_URL]: () => new Response(VIDEO) });
    useServer({
      data: videoInput(
        { argv: [NODE, j.script, '--video', '{{levr_file_0}}'] },
        `${VIDEO_URL}&sig=other&download=1`,
      ),
    });
    const { ctx } = await judge();
    expect(ctx.process.exitCode).toBe(0);
    expect(fetched).toEqual([VIDEO_URL]);
  });

  it('refuses a link that is not a signed file link, and names it', async () => {
    const j = writeJudge('judge');
    const argv = [NODE, j.script, '--video', '{{levr_file_0}}'];
    const query = '?expires=1&sig=abc';
    for (const host of ['https://api.levr.one', 'https://evil.test/api']) {
      for (const [path, search] of [
        ['/v1/files/rec-1', query],
        ['/v1/files/rec-1/content', query],
        ['/v1/files/rec-1/signed/more', query],
        ['/v1/files/signed', query],
        ['/v1/files/a%2Fb/signed', query],
        ['/v1/files/rec-1/signed/../../../users/me', query],
        ['/v2/files/rec-1/signed', query],
        ['/v1/users/me', query],
        ['/', query],
        // The route, but without its signature or its expiry.
        ['/v1/files/rec-1/signed', ''],
        ['/v1/files/rec-1/signed', '?expires=1'],
        ['/v1/files/rec-1/signed', '?sig=abc'],
      ] as const) {
        const link = host + path + search;
        fetched = [];
        // It would answer, if it were asked.
        gatesJudgeDeps.fetch = (url) => {
          fetched.push(url);
          return Promise.resolve(new Response(VIDEO));
        };
        useServer({ data: videoInput({ argv }, link) });
        const { ctx, err } = await judge();
        const said = err.join('');
        expect(ctx.process.exitCode, link).toBe(1);
        expect(said, link).toContain(
          `refusing to download ${new URL(link).origin}${new URL(link).pathname}`,
        );
        expect(said, link).toContain('not a signed file link');
        expect(said, link).not.toContain('sig=');
        expect(fetched, link).toEqual([]);
        expectRefusedBeforeJudging(j.record, link);
      }
    }
  });

  it('sends no login with a download', async () => {
    const j = writeJudge('judge');
    useVideoJudge(j.script);
    gatesJudgeDeps.env = () => ({ ...process.env, LEVR_TOKEN: 'levr_secret' });
    const sent: RequestInit[] = [];
    gatesJudgeDeps.fetch = (_url, init) => {
      sent.push(init);
      return Promise.resolve(new Response(VIDEO));
    };
    const { ctx } = await judge();
    expect(ctx.process.exitCode).toBe(0);
    expect(sent.map((init) => Object.keys(init).sort())).toEqual([
      ['redirect', 'signal'],
    ]);
  });

  it('allows http only for a localhost API', async () => {
    const j = writeJudge('judge');
    const argv = [NODE, j.script, '--video', '{{levr_file_0}}'];
    for (const api of ['http://localhost:8280', 'http://127.0.0.1:8280']) {
      reports = [];
      const link = `${api}/v1/files/rec-1/signed?expires=1&sig=abc`;
      gatesJudgeDeps.apiUrl = () => api;
      useFetch({ [link]: () => new Response(VIDEO) });
      useServer({ data: videoInput({ argv }, link) });
      const { ctx } = await judge();
      expect(ctx.process.exitCode, api).toBe(0);
      expect(reports, api).toHaveLength(1);
    }

    rmSync(j.record);
    for (const api of [API, 'http://api.levr.one']) {
      reports = [];
      fetched = [];
      const link =
        'http://api.levr.one/v1/files/rec-1/signed?expires=1&sig=abc';
      gatesJudgeDeps.apiUrl = () => api;
      useFetch({ [link]: () => new Response(VIDEO) });
      useServer({ data: videoInput({ argv }, link) });
      const { ctx } = await judge();
      expect(ctx.process.exitCode, api).toBe(1);
      expect(reports, api).toEqual([]);
      expect(fetched, api).toEqual([]);
      expect(existsSync(j.record), api).toBe(false);
    }
  });

  it('exits 1 and reports nothing when the judge program is not on PATH', async () => {
    const bin = join(testDir, 'bin');
    mkdirSync(bin);
    gatesJudgeDeps.env = () => ({ ...process.env, PATH: bin });
    useServer({
      data: videoInput({
        argv: ['levr-test-judge', '--video', '{{levr_file_0}}'],
      }),
    });
    const missing = await judge();
    expect(missing.ctx.process.exitCode).toBe(1);
    expect(missing.err.join('')).toContain(
      'install levr-test-judge or run levr gates setup',
    );
    expect(reports).toEqual([]);
    expect(fetched).toEqual([]);

    // Installed on that PATH, the same judge runs and is reported.
    const j = writeJudge('installed');
    const program = join(bin, 'levr-test-judge');
    writeFileSync(program, `#!${NODE}\n${readFileSync(j.script, 'utf8')}`);
    chmodSync(program, 0o755);
    const found = await judge();
    expect(found.ctx.process.exitCode).toBe(0);
    expect(reports).toHaveLength(1);
    expect(readRecord(j.record).args[0]).toBe('--video');
  });

  it('prints the 409 reason from the server verbatim', async () => {
    const reason =
      'this recording started before the check was issued - walk the flow again';
    useServer({
      error: {
        statusCode: 409,
        code: 'UX_FLOW_EVIDENCE_REFUSED',
        message: reason,
      },
      response: { status: 409 },
    });
    const { ctx, err } = await judge();
    expect(ctx.process.exitCode).toBe(1);
    expect(err.join('').split('\n')).toContain(reason);
    expect(reports).toEqual([]);
    expect(fetched).toEqual([]);
  });

  it('dry run prints the plan and reports nothing', async () => {
    const j = writeJudge('judge');
    useServer({
      data: videoInput({
        argv: [NODE, j.script, '--video', '{{levr_file_0}}'],
      }),
    });
    const { ctx, out } = await judge({ 'dry-run': true });
    const plan = JSON.parse(out.join('')) as {
      dry_run: boolean;
      input: string;
      invocation: { argv: string[] };
      downloads: Array<{ url: string }>;
    };
    expect(plan.dry_run).toBe(true);
    expect(plan.input).toBe('video');
    expect(plan.invocation.argv).toEqual([
      NODE,
      j.script,
      '--video',
      '{{levr_file_0}}',
    ]);
    // Where it would download from, without the signature: a signed link
    // opens the recording for whoever reads the log.
    expect(plan.downloads.map((d) => d.url)).toEqual([
      `${API}/v1/files/rec-1/signed`,
    ]);
    expect(out.join('')).not.toContain('sig=');
    expect(fetched).toEqual([]);
    expect(reports).toEqual([]);
    expect(existsSync(j.record)).toBe(false);
    expect(readdirSync(tmpRoot)).toEqual([]);
    expect(ctx.process.exitCode).toBe(0);
  });

  it('a dry run leaves out the prompt, which holds the text typed in the walk', async () => {
    const prompt = 'Action list:\n1. typed "Jane Doe" in Name';
    useServer({
      data: videoInput({ argv: [NODE, '--video', '{{levr_file_0}}'], prompt }),
    });
    const { ctx, out } = await judge({ 'dry-run': true });
    expect(ctx.process.exitCode).toBe(0);
    expect(out.join('')).not.toContain('Jane Doe');
    const plan = JSON.parse(out.join('')) as {
      invocation: Record<string, unknown>;
    };
    // Its size is still said, and how the judge gets it.
    expect(plan.invocation['prompt']).toContain(`${prompt.length} characters`);
    expect(plan.invocation['prompt_via']).toBe('stdin');
  });

  it('runs a stream-json judge through the shared wrap and filter with a private temp folder', async () => {
    const response =
      '{"result":"pass","reason":"renamed","review_complete":true}';
    const j = writeJudge('agy', {
      stdout: [
        '{"event":"init","session":"s1"}',
        'not json',
        JSON.stringify({
          event: 'result',
          result: { status: 'success', response, usage: { tokens: 9 } },
        }),
        '',
      ].join('\n'),
    });
    const prompt = 'Judge "this" flow: $(no) \\ done';
    useServer({
      data: videoInput({
        argv: [NODE, j.script, '--video', '{{levr_file_0}}'],
        prompt,
        output: 'stream-json',
        private_tmpdir: true,
      }),
    });
    const { ctx } = await judge();
    const rec = readRecord(j.record);
    // The prompt reached the judge as ONE stream-json user line.
    expect(rec.stdin).toBe(
      `${JSON.stringify({ event: 'user', message: { content: [{ type: 'text', text: prompt }] } })}\n`,
    );
    // Its output was projected to the one result event.
    expect(reports[0]!.body.results[0]!.steps[0]!.stdout_tail).toBe(
      `${JSON.stringify({ event: 'result', result: { status: 'success', response, error: null } })}\n`,
    );
    // TMPDIR was a fresh, empty folder that is not the evidence folder.
    expect(rec.tmpdir).not.toBeNull();
    expect(rec.tmpdir).not.toBe(rec.cwd);
    expect(rec.tmpEntries).toEqual([]);
    // Both folders are gone afterwards.
    expect(existsSync(rec.tmpdir!)).toBe(false);
    expect(existsSync(rec.cwd)).toBe(false);
    expect(readdirSync(tmpRoot)).toEqual([]);
    expect(ctx.process.exitCode).toBe(0);
  });

  it('sends the whole judge answer, not a tail', async () => {
    const answer = `{"result":"pass","reason":"START ${'y'.repeat(30_000)} END","review_complete":true}\n`;
    const noise = `${'e'.repeat(10_000)}LAST`;
    const j = writeJudge('judge', { stdout: answer, stderr: noise });
    useServer({
      data: videoInput({
        argv: [NODE, j.script, '--video', '{{levr_file_0}}'],
      }),
    });
    await judge();
    const step = reports[0]!.body.results[0]!.steps[0]!;
    expect(step.stdout_tail).toBe(answer);
    // stderr is a tail: its end is kept.
    expect(step.stderr_tail.length).toBeLessThan(noise.length);
    expect(step.stderr_tail.endsWith('LAST')).toBe(true);
  });

  it('non-zero exit is reported as an error', async () => {
    const failing = writeJudge('failing', {
      stdout: 'Error: 429 Too Many Requests\n',
      exit: 3,
    });
    useServer(
      {
        data: videoInput({
          argv: [NODE, failing.script, '--video', '{{levr_file_0}}'],
        }),
      },
      serverJudging,
    );
    const first = await judge();
    expect(reports).toHaveLength(1);
    const step = reports[0]!.body.results[0]!.steps[0]!;
    expect(step.exit_code).toBe(3);
    expect(step.stdout_tail).toBe('Error: 429 Too Many Requests\n');
    expect(first.ctx.process.exitCode).toBe(1);
    const said = first.err.join('');
    expect(said).toContain('the check is still open');
    expect(said).toContain(
      'running the same command again re-judges the same recording',
    );

    // The same recording, judged again with a verdict: recorded.
    const good = writeJudge('good');
    useServer(
      {
        data: videoInput({
          argv: [NODE, good.script, '--video', '{{levr_file_0}}'],
        }),
      },
      serverJudging,
    );
    const second = await judge();
    expect(reports).toHaveLength(2);
    expect(reports[1]!.body.results[0]!.steps[0]!.exit_code).toBe(0);
    expect(second.ctx.process.exitCode).toBe(0);
  });

  it('exit 0 only when the server recorded PASS', async () => {
    const j = writeJudge('judge');
    const input = {
      data: videoInput({
        argv: [NODE, j.script, '--video', '{{levr_file_0}}'],
      }),
    };
    useServer(input);
    expect((await judge()).ctx.process.exitCode).toBe(0);

    useServer(input, () => ({
      data: {
        receipts: [
          {
            ...passReceipt,
            recorded_status: 'fail',
            reason: `UX flow judge: FAIL. ${FAMILY_NOTE}`,
          },
        ],
      },
      response: { status: 201 },
    }));
    const failed = await judge();
    expect(failed.ctx.process.exitCode).toBe(1);
    expect(failed.out.join('')).toContain('FAIL');

    useServer(input, () => ({
      data: {
        receipts: [
          {
            link_id: LINK,
            accepted: false,
            code: 'UX_FLOW_EVIDENCE_REFUSED',
            reason: 'the recording was already attached to another result',
          },
        ],
      },
      response: { status: 201 },
    }));
    const refused = await judge();
    expect(refused.ctx.process.exitCode).toBe(1);
    expect(refused.err.join('')).toContain(
      'the recording was already attached to another result',
    );

    // A receipt for another link is no verdict for this one.
    useServer(input, () => ({
      data: { receipts: [{ ...passReceipt, link_id: 'another-link' }] },
      response: { status: 201 },
    }));
    expect((await judge()).ctx.process.exitCode).toBe(1);
  });

  it('temp dir removed on the error path', async () => {
    const j = writeJudge('judge');
    const argv = [NODE, j.script, '--video', '{{levr_file_0}}'];
    // A download failure: nothing reported, the attempt stays open.
    useFetch({
      [`${API}/v1/files/rec-1/signed?expires=1&sig=abc`]: () =>
        new Response('gone', { status: 500 }),
    });
    useServer({ data: videoInput({ argv }) });
    const download = await judge();
    expect(download.ctx.process.exitCode).toBe(1);
    expect(reports).toEqual([]);
    expect(existsSync(j.record)).toBe(false);
    expect(readdirSync(tmpRoot)).toEqual([]);

    // A judge error the server records nothing for.
    useFetch({
      [`${API}/v1/files/rec-1/signed?expires=1&sig=abc`]: () =>
        new Response(VIDEO),
    });
    const failing = writeJudge('failing', { stdout: 'boom\n', exit: 2 });
    useServer(
      {
        data: videoInput({
          argv: [NODE, failing.script, '--video', '{{levr_file_0}}'],
        }),
      },
      serverJudging,
    );
    const judged = await judge();
    expect(judged.ctx.process.exitCode).toBe(1);
    expect(existsSync(readRecord(failing.record).cwd)).toBe(false);
    expect(readdirSync(tmpRoot)).toEqual([]);

    // A failed report request.
    useServer({ data: videoInput({ argv }) }, () => {
      throw new Error('socket hang up');
    });
    const thrown = await judge();
    expect(thrown.ctx.process.exitCode).toBe(1);
    expect(readdirSync(tmpRoot)).toEqual([]);

    // And the success path.
    useServer({ data: videoInput({ argv }) });
    const ok = await judge();
    expect(ok.ctx.process.exitCode).toBe(0);
    expect(existsSync(readRecord(j.record).cwd)).toBe(false);
    expect(readdirSync(tmpRoot)).toEqual([]);
  });

  it('gives the judge no Levr or CI credential, and everything else', async () => {
    const env = {
      ...process.env,
      LEVR_TOKEN: 'levr-secret',
      levr_token: 'levr-secret-as-windows-may-spell-it',
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'actions-secret',
      OPENAI_API_KEY: 'the-judge-needs-its-own-key',
      LEVR_URL: API,
    };
    gatesJudgeDeps.env = () => env;
    const j = writeJudge('judge');
    useVideoJudge(j.script);
    const { ctx } = await judge();
    expect(ctx.process.exitCode).toBe(0);
    const { envNames } = readRecord(j.record);
    expect(envNames).not.toContain('LEVR_TOKEN');
    expect(envNames).not.toContain('levr_token');
    expect(envNames).not.toContain('ACTIONS_ID_TOKEN_REQUEST_TOKEN');
    expect(envNames).toEqual(
      expect.arrayContaining(['OPENAI_API_KEY', 'LEVR_URL', 'PATH']),
    );
    // The command's own environment keeps them: the report still needs one.
    expect(env.LEVR_TOKEN).toBe('levr-secret');
  });

  it('stops a judge that does not answer in time, with everything it started, and reports nothing', async () => {
    const { pending, pids } = await startHangingJudge();
    const limit = limits.at(-1);
    limit?.onLimit();
    const { ctx, err } = await pending;
    expect(reports).toEqual([]);
    expect(ctx.process.exitCode).toBe(1);
    const said = err.join('');
    expect(said).toContain('did not answer within 15 minutes');
    expect(said).toContain('Nothing was reported; the check is still open.');
    // A judge reads a recording of up to 5 minutes: the limit is well past it.
    expect(limit?.ms).toBe(15 * 60 * 1000);
    await expectAllGone(pids);
    expect(readdirSync(tmpRoot)).toEqual([]);
  }, 15_000);

  it('the real time limit runs out, and can be cancelled', () => {
    vi.useFakeTimers();
    try {
      const onLimit = vi.fn();
      saved.startLimit(1000, onLimit);
      const cancelled = vi.fn();
      saved.startLimit(1000, cancelled)();
      vi.advanceTimersByTime(999);
      expect(onLimit).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(onLimit).toHaveBeenCalledTimes(1);
      expect(cancelled).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  /** A stand-in for Windows' taskkill, and a node with an extension. */
  function installWindows(taskkill: string[]): string {
    const windows = join(testDir, 'Windows');
    mkdirSync(join(windows, 'System32'), { recursive: true });
    const script = join(testDir, 'taskkill.cjs');
    writeFileSync(script, taskkill.join('\n'));
    installProgram(join(windows, 'System32', 'taskkill.exe'), script);
    vi.stubEnv('SystemRoot', windows);
    const node = join(testDir, 'node.exe');
    symlinkSync(NODE, node);
    return node;
  }

  it('on Windows stops the judge tree with taskkill', async () => {
    const calls = join(testDir, 'taskkill.json');
    const node = installWindows([
      'const args = process.argv.slice(2);',
      `require('fs').writeFileSync(${JSON.stringify(calls)}, JSON.stringify(args));`,
      "process.kill(Number(args[args.indexOf('/pid') + 1]), 'SIGKILL');",
    ]);
    try {
      await onWindows(async () => {
        const { pending, pids } = await startHangingJudge(node);
        limits.at(-1)?.onLimit();
        const { ctx } = await pending;
        expect(ctx.process.exitCode).toBe(1);
        expect(reports).toEqual([]);
        expect(JSON.parse(readFileSync(calls, 'utf8'))).toEqual([
          '/pid',
          String(pids[0]),
          '/T',
          '/F',
        ]);
      });
    } finally {
      vi.unstubAllEnvs();
    }
  }, 15_000);

  it('on Windows still stops the judge when taskkill fails', async () => {
    const node = installWindows(['process.exit(1);']);
    try {
      await onWindows(async () => {
        const { pending, pids } = await startHangingJudge(node);
        limits.at(-1)?.onLimit();
        await pending;
        expect(reports).toEqual([]);
        await expectAllGone([pids[0]!]);
      });
    } finally {
      endPid(join(testDir, 'helper.pid'));
      vi.unstubAllEnvs();
    }
  }, 15_000);

  it('reports the answer of a judge that exits while a helper it left behind holds its output open', async () => {
    const left = writeJudgeLeavingHelper(true);
    useVideoJudge(left.script, serverJudging);
    try {
      const { ctx } = await judge();
      expect(isAlive(pidIn(left.helperPid))).toBe(true);
      expect(ctx.process.exitCode).toBe(0);
      expect(reports[0]!.body.results[0]!.steps[0]!.stdout_tail).toBe(
        `${VERDICT}\n`,
      );
    } finally {
      endPid(left.helperPid);
    }
  }, 15_000);

  it('stops a helper of its own group that the judge left behind', async () => {
    const left = writeJudgeLeavingHelper(false);
    useVideoJudge(left.script, serverJudging);
    try {
      const { ctx } = await judge();
      expect(ctx.process.exitCode).toBe(0);
      await expectAllGone([pidIn(left.helperPid)]);
    } finally {
      endPid(left.helperPid);
    }
  }, 15_000);

  it('stops a helper left behind that holds none of the judge output open', async () => {
    const left = writeJudgeLeavingHelper(false, 'ignore');
    useVideoJudge(left.script, serverJudging);
    try {
      const { ctx } = await judge();
      expect(ctx.process.exitCode).toBe(0);
      expect(reports[0]!.body.results[0]!.steps[0]!.stdout_tail).toBe(
        `${VERDICT}\n`,
      );
      await expectAllGone([pidIn(left.helperPid)]);
    } finally {
      endPid(left.helperPid);
    }
  }, 15_000);

  it('on Windows runs no taskkill after a judge that ended by itself', async () => {
    const calls = join(testDir, 'taskkill.called');
    const node = installWindows([
      `require('fs').writeFileSync(${JSON.stringify(calls)}, '');`,
    ]);
    const j = writeJudge('judge');
    useVideoJudge(j.script, undefined, node);
    try {
      await onWindows(async () => {
        expect((await judge()).ctx.process.exitCode).toBe(0);
      });
      // The id of a process that is gone can already be another program's.
      expect(existsSync(calls)).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  }, 15_000);

  it('the time limit no longer applies once the judge has exited', async () => {
    const left = writeJudgeLeavingHelper(false);
    useVideoJudge(left.script, serverJudging);
    try {
      const pending = judge();
      await vi.waitFor(
        () => {
          expect(existsSync(left.helperPid)).toBe(true);
          expect(isAlive(pidIn(left.judgePid))).toBe(false);
        },
        { timeout: 4000, interval: 20 },
      );
      expect(reports).toEqual([]);
      const limit = limits.at(-1)!;
      if (!limit.cancelled) limit.onLimit();
      const { ctx } = await pending;
      expect(ctx.process.exitCode).toBe(0);
      expect(reports).toHaveLength(1);
    } finally {
      endPid(left.helperPid);
    }
  }, 15_000);

  it('a judge killed by a signal after its verdict is no pass', async () => {
    const script = join(testDir, 'killed.cjs');
    writeFileSync(
      script,
      `process.stdout.write(${JSON.stringify(`${VERDICT}\n`)}, () => process.kill(process.pid, 'SIGKILL'));`,
    );
    useVideoJudge(script, serverJudging);
    const { ctx } = await judge();
    const step = reports[0]!.body.results[0]!.steps[0]!;
    expect(step.stdout_tail).toBe(`${VERDICT}\n`);
    expect(step.exit_code).toBe(128);
    expect(ctx.process.exitCode).toBe(1);
  });

  it('stops and refuses a judge that prints without end', async () => {
    const script = join(testDir, 'flood.cjs');
    // 80 MB of blank lines, then a verdict that would pass.
    writeFileSync(
      script,
      [
        'const blank = Buffer.alloc(1 << 20, 10);',
        'let left = 80;',
        'const next = () => {',
        '  if (left-- > 0) process.stdout.write(blank, next);',
        `  else process.stdout.write(${JSON.stringify(VERDICT)});`,
        '};',
        'next();',
      ].join('\n'),
    );
    useVideoJudge(script);
    const { ctx, err } = await judge();
    // Only the count: a failure must not print the 80 MB.
    expect(reports.length).toBe(0);
    expect(ctx.process.exitCode).toBe(1);
    expect(err.join('')).toContain('printed more than 64 MB');
    expect(readdirSync(tmpRoot)).toEqual([]);
  }, 30_000);

  it('shows the end of the error output of a judge that fails, without the Levr token', async () => {
    gatesJudgeDeps.env = () => ({ ...process.env, LEVR_TOKEN: 'my-secret' });
    const stderr = `START${'e'.repeat(1 << 20)} token my-secret, tq_${'a1'.repeat(32)}\nnot a trusted folder\n`;
    const failing = writeJudge('failing', { stdout: '', stderr, exit: 55 });
    for (const json of [false, true]) {
      reports = [];
      useVideoJudge(failing.script, serverJudging);
      const { err } = await judge({ json });
      const said = err.join('');
      expect(said).toContain('not a trusted folder');
      expect(said).not.toContain('START');
      expect(said.length).toBeLessThan(6000);
      const reported = reports[0]!.body.results[0]!.steps[0]!.stderr_tail;
      expect(reported).toContain('not a trusted folder');
      for (const text of [said, reported]) {
        expect(text).not.toContain('my-secret');
        expect(text).not.toContain('a1a1');
      }
    }
    // An empty token hides nothing.
    gatesJudgeDeps.env = () => ({ ...process.env, LEVR_TOKEN: '' });
    useVideoJudge(failing.script, serverJudging);
    expect((await judge()).err.join('')).toContain('not a trusted folder');
    // The error output of a judge that answered stays out of the way.
    const good = writeJudge('good', { stderr: 'just a warning\n' });
    useVideoJudge(good.script);
    expect((await judge()).err.join('')).toBe('');
  });

  it('masks tokens in the judge answer and still reports its verdict', async () => {
    gatesJudgeDeps.env = () => ({ ...process.env, LEVR_TOKEN: 'my-secret' });
    const pat = `tq_${'a1'.repeat(32)}`;
    const jwt = 'eyJhbGciOiJI.eyJzdWIiOiIx.c2lnbmF0dXJl';
    // Each token follows a character that JSON writes as an escape.
    const verdict = JSON.stringify({
      result: 'pass',
      reason: `own my-secret\n${pat}\t${jwt} "ghp_abcdEFGH1234"\nBearer abcdefgh1234 end\\`,
      review_complete: true,
    });
    const event = JSON.stringify({
      event: 'result',
      result: { status: 'SUCCESS', response: verdict },
    });
    const cases = [
      { output: 'json', stdout: `${verdict}\n` },
      { output: 'stream-json', stdout: `${event}\n` },
    ];
    for (const { output, stdout } of cases) {
      const j = writeJudge('judge', { stdout });
      for (const json of [false, true]) {
        reports = [];
        useServer(
          {
            data: videoInput({
              argv: [NODE, j.script, '--video', '{{levr_file_0}}'],
              output,
            }),
          },
          serverJudging,
        );
        const { ctx, out, err } = await judge({ json });
        expect(ctx.process.exitCode, output).toBe(0);
        const reported = reports[0]!.body.results[0]!.steps[0]!.stdout_tail;
        expect(parseJudgeVerdict(reported, { fileMode: false })).toEqual({
          result: 'pass',
          reason:
            'own [REDACTED]\n[REDACTED]\t[REDACTED] "[REDACTED]"\nBearer [REDACTED] end\\',
        });
        for (const text of [reported, out.join(''), err.join('')]) {
          for (const secret of ['my-secret', 'a1a1', 'eyJ', 'ghp_', 'abcd']) {
            expect(text, output).not.toContain(secret);
          }
        }
        expect(out.join('')).toContain('[REDACTED]');
      }
    }
  });

  it('masks a token right after a literal backslash', async () => {
    const pat = `tq_${'a1'.repeat(32)}`;
    const reason = `C:\\${pat} D:\\bearer abcdefgh1234 E:\n${pat} F:\t${pat.slice(1)}`;
    // The character after a backslash is kept: inside another JSON, a real
    // tab (F) and a literal backslash (C) are written the same way.
    const masked =
      'C:\\t[REDACTED] D:\\bearer [REDACTED] E:\n[REDACTED] F:\t[REDACTED]';
    const verdict = JSON.stringify({
      result: 'pass',
      reason,
      review_complete: true,
    });
    // The answer itself, and one written as text inside another JSON.
    for (const stdout of [verdict, JSON.stringify({ response: verdict })]) {
      reports = [];
      const j = writeJudge('judge', { stdout });
      useVideoJudge(j.script);
      const { out } = await judge({ json: true });
      const reported = reports[0]!.body.results[0]!.steps[0]!.stdout_tail;
      for (const text of [reported, out.join('')]) {
        expect(text).not.toContain('a1a1');
        expect(text).not.toContain('abcdefgh');
      }
      const answer = JSON.parse(reported) as { response?: string };
      expect(
        parseJudgeVerdict(answer.response ?? reported, { fileMode: false }),
      ).toEqual({ result: 'pass', reason: masked });
    }
  });

  it('masks the stored login in what the judge printed', async () => {
    const login = (access: string, refresh: string) => ({
      version: 1 as const,
      api_url: API,
      access_token: access,
      refresh_token: refresh,
      expires_at: '2026-01-01T00:00:00.000Z',
      user: { id: 'u-1', email: 'a@example.com', workspace_id: 'ws-1' },
    });
    const before = login('opaque-access-1', '0a'.repeat(40));
    const after = login('opaque-access-2', '0b'.repeat(40));
    const secrets = [before, after].flatMap((l) => [
      l.access_token,
      l.refresh_token,
    ]);
    const j = writeJudge('judge', {
      stdout: JSON.stringify({
        result: 'pass',
        reason: `read ${secrets.join(' ')}`,
        review_complete: true,
      }),
      stderr: `read ${secrets.join(' ')}\n`,
      exit: 3,
    });
    // Another levr command renews the login while the judge runs.
    gatesJudgeDeps.readCredentials = () =>
      existsSync(j.record) ? after : before;
    for (const json of [false, true]) {
      reports = [];
      rmSync(j.record, { force: true });
      useVideoJudge(j.script);
      const { out, err } = await judge({ json });
      const step = reports[0]!.body.results[0]!.steps[0]!;
      for (const text of [
        step.stdout_tail,
        step.stderr_tail,
        out.join(''),
        err.join(''),
      ]) {
        expect(secrets.filter((s) => text.includes(s))).toHaveLength(0);
      }
      expect(step.stderr_tail).toContain('read [REDACTED]');
      expect(
        parseJudgeVerdict(step.stdout_tail, { fileMode: false }),
      ).toMatchObject({ result: 'pass' });
    }
    // A login file with no usable value hides nothing.
    gatesJudgeDeps.readCredentials = () => login('', '');
    const plain = writeJudge('plain', { stdout: VERDICT });
    reports = [];
    useVideoJudge(plain.script);
    await judge();
    expect(reports[0]!.body.results[0]!.steps[0]!.stdout_tail).toBe(VERDICT);
  });

  it('shows the error output of a judge that exits 0 with no verdict', async () => {
    const silent = writeJudge('silent', { stdout: '', stderr: 'log in first' });
    for (const json of [false, true]) {
      useVideoJudge(silent.script, serverJudging);
      const { ctx, err } = await judge({ json });
      expect(ctx.process.exitCode).toBe(1);
      expect(err.join('')).toContain(
        "The end of the judge's error output:\nlog in first\n",
      );
    }
    // A judge that failed has said it already: once is enough.
    const failing = writeJudge('failing', { stderr: 'log in first', exit: 2 });
    useVideoJudge(failing.script, serverJudging);
    expect((await judge()).err.join('').split('log in first')).toHaveLength(2);
    // Refused for another reason: the judge has nothing to do with it.
    useVideoJudge(silent.script, () => ({
      error: { message: 'Forbidden' },
      response: { status: 403 },
    }));
    expect((await judge()).err.join('')).not.toContain('log in first');
  });

  it('prints the judge command before the judge starts', async () => {
    const j = writeJudge('judge');
    for (const json of [false, true]) {
      useVideoJudge(j.script);
      const c = context();
      const printed = json ? c.err : c.out;
      let before = '';
      gatesJudgeDeps.startLimit = () => {
        // The limit is set as the judge starts.
        before = printed.join('');
        return () => {};
      };
      await gatesJudgeHandler.call(c.ctx, { ...baseFlags, json }, 'internal');
      const { cwd } = readRecord(j.record);
      expect(before).toContain(
        `${NODE} ${j.script} --video ${join(cwd, 'recording.webm')} < "<the UX flow prompt>"`,
      );
      expect(before).not.toContain('sig=');
      expect(c.ctx.process.exitCode).toBe(0);
      if (json)
        expect(() => JSON.parse(c.out.join('')) as unknown).not.toThrow();
    }
  });

  it('renews the login after the judge and before the report', async () => {
    const j = writeJudge('judge');
    const seen: Array<[number, boolean]> = [];
    useVideoJudge(j.script, () => {
      seen.push([refreshes, existsSync(j.record)]);
      return { data: { receipts: [passReceipt] }, response: { status: 201 } };
    });
    let judged = false;
    gatesJudgeDeps.openSession = () =>
      Promise.resolve({
        ...session,
        refreshAuth: () => {
          judged = existsSync(j.record);
          return session.refreshAuth();
        },
      });
    expect((await judge()).ctx.process.exitCode).toBe(0);
    expect(judged).toBe(true);
    expect(seen).toEqual([[1, true]]);
  });

  it.each([
    [
      'still reports the answer when another user logged in meanwhile',
      'The stored login is now for another user or server.',
    ],
    [
      'still reports the answer when the renewal was refused',
      "Run 'levr auth login' to re-authenticate.",
    ],
  ])('%s', async (_title, reason) => {
    const j = writeJudge('judge');
    useVideoJudge(j.script);
    gatesJudgeDeps.openSession = () =>
      Promise.resolve({
        ...session,
        refreshAuth: () => Promise.reject(new Error(reason)),
      });
    const { ctx, out, err } = await judge();
    expect(ctx.process.exitCode).toBe(0);
    expect(reports).toHaveLength(1);
    expect(out.join('')).toContain('verdict PASS recorded');
    expect(err.join('')).toContain('login was not renewed');
    expect(err.join('')).toContain(reason);
  });

  it('exits 1 and says how to log in when the login it goes on with is refused too', async () => {
    const j = writeJudge('judge');
    useVideoJudge(j.script, () => ({
      error: { message: 'Unauthorized' },
      response: { status: 401 },
    }));
    gatesJudgeDeps.openSession = () =>
      Promise.resolve({
        ...session,
        refreshAuth: () =>
          Promise.reject(
            new Error("Run 'levr auth login' to re-authenticate."),
          ),
      });
    const { ctx, err } = await judge();
    expect(ctx.process.exitCode).toBe(1);
    expect(reports).toHaveLength(1);
    expect(err.join('')).toContain("Run 'levr auth login'");
    expect(err.join('')).toContain('gate-results failed (401): Unauthorized');
    expect(err.join('')).toContain('Nothing was recorded');
  });

  it('still reports the answer when the login could not be renewed just now', async () => {
    const j = writeJudge('judge');
    vi.stubGlobal('fetch', () =>
      Promise.resolve(new Response('Bad Gateway', { status: 502 })),
    );
    // The real refresh, 5 minutes before the login it holds runs out.
    gatesJudgeDeps.openSession = () =>
      Promise.resolve({
        ...session,
        refreshAuth: async () => {
          await refreshToken({
            access_token: 'a',
            refresh_token: 'r',
            expires_at: new Date(0).toISOString(),
            api_url: API,
            version: 1,
            user: { id: 'u', email: 'a@b.test', workspace_id: 'ws-1' },
          });
        },
      });
    try {
      useVideoJudge(j.script);
      const { ctx, out, err } = await judge();
      expect(ctx.process.exitCode).toBe(0);
      expect(reports).toHaveLength(1);
      expect(out.join('')).toContain('verdict PASS recorded');
      expect(err.join('')).toContain('login was not renewed');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('says why only after the evidence is removed', async () => {
    const left: string[][] = [];
    const run = async (end: () => void) => {
      const hanging = writeHangingJudge();
      rmSync(hanging.pid, { force: true });
      useVideoJudge(hanging.script);
      const c = context();
      c.ctx.logger.error = () => {
        left.push(readdirSync(tmpRoot));
      };
      const pending = gatesJudgeHandler.call(c.ctx, baseFlags, 'internal');
      await vi.waitFor(() => expect(existsSync(hanging.pid)).toBe(true), {
        timeout: 4000,
        interval: 20,
      });
      end();
      await pending;
    };
    await run(() => process.emit('SIGHUP', 'SIGHUP'));
    await run(() => limits.at(-1)?.onLimit());
    expect(left).toEqual([[], []]);
  }, 15_000);

  it('a closed terminal does not end the run before the evidence is removed', async () => {
    const j = writeJudge('judge');
    useVideoJudge(j.script);
    const listeners = () =>
      [process.stdout, process.stderr].map((s) => s.listenerCount('error'));
    const before = listeners();
    gatesJudgeDeps.fetch = () => {
      // As a failed write does; with nobody listening this throws.
      process.stdout.emit('error', new Error('write EPIPE'));
      process.stderr.emit('error', new Error('write EIO'));
      return Promise.resolve(new Response(VIDEO));
    };
    const { ctx } = await judge();
    expect(ctx.process.exitCode).toBe(0);
    expect(readdirSync(tmpRoot)).toEqual([]);
    expect(listeners()).toEqual(before);
  });

  it.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)(
    'on %s stops the judge, removes the evidence and reports nothing',
    async (signal) => {
      const listeners = process.listenerCount(signal);
      const { pending, pids } = await startHangingJudge();
      process.emit(signal, signal);
      // npx passes the terminal's Ctrl-C on, so it can arrive twice.
      process.emit(signal, signal);
      const { ctx, err } = await pending;
      expect(reports).toEqual([]);
      expect(ctx.process.exitCode).toBe(1);
      expect(err.join('')).toContain(
        `Interrupted (${signal}). Nothing was reported; the check is still open.`,
      );
      await expectAllGone(pids);
      expect(readdirSync(tmpRoot)).toEqual([]);
      expect(process.listenerCount(signal)).toBe(listeners);
    },
    15_000,
  );

  it('a signal during the download ends it before the judge starts', async () => {
    const j = writeJudge('judge');
    useVideoJudge(j.script);
    gatesJudgeDeps.fetch = (_url, init) =>
      new Promise((done, failed) => {
        init.signal?.addEventListener('abort', () =>
          failed(new Error('This operation was aborted')),
        );
        process.emit('SIGTERM', 'SIGTERM');
        if (!init.signal) done(new Response(VIDEO));
      });
    const { ctx, err } = await judge();
    expectRefusedBeforeJudging(j.record);
    expect(ctx.process.exitCode).toBe(1);
    expect(err.join('')).toContain('Interrupted (SIGTERM)');
  });

  it('a signal between the download and the judge starts no judge', async () => {
    const j = writeJudge('judge');
    useVideoJudge(j.script);
    // The whole file arrived; the signal comes before anything else runs.
    gatesJudgeDeps.fetch = () => {
      let sent = false;
      const body = new ReadableStream<Uint8Array>({
        pull(stream) {
          if (!sent) {
            sent = true;
            stream.enqueue(VIDEO);
            return;
          }
          process.emit('SIGINT', 'SIGINT');
          stream.close();
        },
      });
      return Promise.resolve(new Response(body));
    };
    const { ctx } = await judge();
    expectRefusedBeforeJudging(j.record);
    expect(ctx.process.exitCode).toBe(1);
  });

  it('a signal while the evidence is removed reports nothing', async () => {
    const j = writeJudge('judge');
    useVideoJudge(j.script);
    gatesJudgeDeps.removeDir = async (dir) => {
      process.emit('SIGINT', 'SIGINT');
      await saved.removeDir(dir);
    };
    const { ctx } = await judge();
    expect(reports).toEqual([]);
    expect(ctx.process.exitCode).toBe(1);
    expect(readdirSync(tmpRoot)).toEqual([]);
  });

  it('leaves no signal handler or timer behind after a run that worked', async () => {
    const listeners = () =>
      ['SIGINT', 'SIGTERM', 'SIGHUP'].map((s) => process.listenerCount(s));
    const before = listeners();
    const during: number[] = [];
    const j = writeJudge('judge');
    useVideoJudge(j.script);
    gatesJudgeDeps.fetch = () => {
      during.push(process.listenerCount('SIGINT'));
      return Promise.resolve(new Response(VIDEO));
    };
    const { ctx } = await judge();
    expect(ctx.process.exitCode).toBe(0);
    expect(during).toEqual([before[0]! + 1]);
    expect(listeners()).toEqual(before);
    // A timer left running would keep the command from ending.
    expect(limits.map((l) => l.cancelled)).toEqual([true]);
  });

  it('runs a judge given by a relative path from where the command was started', async () => {
    const bin = join(testDir, 'tools');
    mkdirSync(bin);
    const j = writeJudge('judge');
    installProgram(join(bin, 'my-judge'), j.script);
    const cases: Array<[string, string, string]> = [
      ['a relative program', './tools/my-judge', '/nowhere'],
      ['a relative PATH entry', 'my-judge', 'tools'],
    ];
    const here = process.cwd();
    process.chdir(testDir);
    try {
      for (const [label, program, path] of cases) {
        gatesJudgeDeps.env = () => ({ ...process.env, PATH: path });
        useServer({
          data: videoInput({ argv: [program, '--video', '{{levr_file_0}}'] }),
        });
        const { ctx, err } = await judge();
        expect(err.join(''), label).toBe('');
        expect(ctx.process.exitCode, label).toBe(0);
        // It still works in the evidence folder.
        expect(readRecord(j.record).cwd.startsWith(tmpRoot), label).toBe(true);
        rmSync(j.record);
      }
    } finally {
      process.chdir(here);
    }
  });

  it('finds the judge on Windows, whatever the case of Path and PathExt', async () => {
    const bin = join(testDir, 'winbin');
    mkdirSync(bin);
    const j = writeJudge('judge');
    installProgram(join(bin, 'win-judge.XQZ'), j.script);
    const { PATH: _path, ...rest } = process.env;
    gatesJudgeDeps.env = () => ({ ...rest, Path: bin, PathExt: '.EXE;.XQZ' });
    useServer({
      data: videoInput({ argv: ['win-judge', '--video', '{{levr_file_0}}'] }),
    });
    await onWindows(async () => {
      const { ctx, err } = await judge();
      expect(err.join('')).toBe('');
      expect(ctx.process.exitCode).toBe(0);
    });
  });

  it('on Windows refuses a judge that only a shell can run', async () => {
    const j = writeJudge('judge');
    for (const [n, shim] of ['win-judge.CMD', 'win-judge.bat'].entries()) {
      const bin = join(testDir, `shims-${n}`);
      mkdirSync(bin);
      installProgram(join(bin, shim), j.script);
      // npm puts a script for other shells beside it, with no extension.
      installProgram(join(bin, 'win-judge'), j.script);
      const { PATH: _path, ...rest } = process.env;
      const env = { ...rest, Path: bin, PATHEXT: '.EXE;.CMD;.bat;' };
      gatesJudgeDeps.env = () => env;
      for (const program of ['win-judge', shim]) {
        useServer({
          data: videoInput({ argv: [program, '--video', '{{levr_file_0}}'] }),
        });
        await onWindows(async () => {
          const { ctx, err } = await judge();
          expect(err.join(''), program).toContain('needs a shell to run');
          expect(ctx.process.exitCode, program).toBe(1);
        });
        expect(fetched, program).toEqual([]);
        expectRefusedBeforeJudging(j.record, program);
      }
    }
  });

  it('on Windows a native judge later on PATH wins over a shell script', async () => {
    const j = writeJudge('judge');
    const shims = join(testDir, 'shims');
    const native = join(testDir, 'native');
    for (const dir of [shims, native]) mkdirSync(dir);
    installProgram(join(shims, 'win-judge'), j.script);
    installProgram(join(shims, 'win-judge.CMD'), j.script);
    installProgram(join(native, 'win-judge.EXE'), j.script);
    const { PATH: _path, ...rest } = process.env;
    const Path = `${shims}${delimiter}${native}`;
    gatesJudgeDeps.env = () => ({ ...rest, Path, PATHEXT: '.EXE;.CMD' });
    useServer({
      data: videoInput({ argv: ['win-judge', '--video', '{{levr_file_0}}'] }),
    });
    await onWindows(async () => {
      const { ctx, out } = await judge();
      expect(ctx.process.exitCode).toBe(0);
      expect(out.join('')).toContain(join(native, 'win-judge.EXE'));
    });
  });

  it('refuses a judge that cannot be started at all', async () => {
    const j = writeJudge('judge');
    useServer({
      data: videoInput({
        argv: [NODE, j.script, '--video', '{{levr_file_0}}'],
        // No argument can hold this character: the start itself throws.
        prompt: 'before\u0000after',
        prompt_via: 'arg',
      }),
    });
    const { ctx, err } = await judge();
    expect(err.join('')).toContain('could not be started');
    expect(err.join('')).toContain(
      'Nothing was reported; the check is still open.',
    );
    expect(ctx.process.exitCode).toBe(1);
    expectRefusedBeforeJudging(j.record);
  });

  it('hands the judge absolute paths when the temp folder is a relative one', async () => {
    const j = writeJudge('judge');
    useVideoJudge(j.script);
    gatesJudgeDeps.tmpRoot = () => 'tmp';
    const here = process.cwd();
    process.chdir(testDir);
    try {
      const { ctx } = await judge();
      expect(ctx.process.exitCode).toBe(0);
    } finally {
      process.chdir(here);
    }
    expect(Object.values(readRecord(j.record).files)).toEqual(['WEBMBYTES']);
  });

  it('stops a download that sends more than it should', async () => {
    const j = writeJudge('judge');
    const CHUNK = 1024 * 1024;
    const over = async (bytes: number | null, chunk: number) => {
      const input = videoInput({
        argv: [NODE, j.script, '--video', '{{levr_file_0}}'],
      });
      (input['files'] as Array<Record<string, unknown>>)[0]!['bytes'] = bytes;
      useServer({ data: input });
      let sent = 0;
      let cancelled = false;
      useFetch({
        [VIDEO_URL]: () =>
          new Response(
            new ReadableStream<Uint8Array>({
              pull(stream) {
                // It ends by itself, so a failing test ends too.
                if (sent >= 80 * CHUNK) {
                  stream.close();
                  return;
                }
                sent += chunk;
                stream.enqueue(new Uint8Array(chunk));
              },
              cancel() {
                cancelled = true;
              },
            }),
          ),
      });
      const { ctx, err } = await judge();
      expect(ctx.process.exitCode).toBe(1);
      expect(cancelled).toBe(true);
      expectRefusedBeforeJudging(j.record);
      return { sent, said: err.join('') };
    };
    // Past the stated size.
    const stated = await over(9, CHUNK);
    expect(stated.said).toContain('more than 9 bytes');
    expect(stated.sent).toBeLessThan(5 * CHUNK);
    // No size stated, or one no recording has: the limit of a recording.
    for (const bytes of [null, 1024 * CHUNK]) {
      const { said } = await over(bytes, CHUNK);
      expect(said).toContain(`more than ${50 * CHUNK} bytes`);
    }
  });

  it('refuses an empty or incomplete download before running the judge', async () => {
    const j = writeJudge('judge');
    const argv = [NODE, j.script, '--video', '{{levr_file_0}}'];
    const sized = (bytes: unknown) => {
      const input = videoInput({ argv });
      (input['files'] as Array<Record<string, unknown>>)[0]!['bytes'] = bytes;
      return input;
    };
    const cases: Array<[string, unknown, () => Response, string]> = [
      ['an empty file', null, () => new Response(''), 'is empty'],
      [
        'shorter than the server stated',
        9,
        () => new Response('WEBM'),
        'gave 4 of 9 bytes',
      ],
      [
        'shorter than Content-Length',
        null,
        () => new Response('WEBM', { headers: { 'content-length': '9' } }),
        'gave 4 of 9 bytes',
      ],
      [
        'only a part of the file',
        null,
        () => new Response(VIDEO, { status: 206 }),
        'HTTP 206',
      ],
    ];
    for (const [label, bytes, answer, reason] of cases) {
      useServer({ data: sized(bytes) });
      useFetch({ [VIDEO_URL]: answer });
      const { ctx, err } = await judge();
      expect(err.join(''), label).toContain(reason);
      expect(err.join(''), label).not.toContain('sig=');
      expect(ctx.process.exitCode, label).toBe(1);
      expectRefusedBeforeJudging(j.record, label);
    }

    // Whole files pass: the sizes agree, or none is stated, or the stated
    // one counts the compressed bytes that travelled.
    const whole: Array<[string, unknown, Record<string, string>]> = [
      ['both sizes agree', 9, { 'content-length': '9' }],
      ['no size stated', null, {}],
      [
        'a compressed answer',
        null,
        { 'content-length': '5', 'content-encoding': 'gzip' },
      ],
    ];
    for (const [label, bytes, headers] of whole) {
      useServer({ data: sized(bytes) });
      useFetch({ [VIDEO_URL]: () => new Response(VIDEO, { headers }) });
      const { ctx } = await judge();
      expect(ctx.process.exitCode, label).toBe(0);
    }
    expect(reports).toHaveLength(whole.length);
  });

  it('never prints a signed link in a download error', async () => {
    const j = writeJudge('judge');
    const argv = [NODE, j.script, '--video', '{{levr_file_0}}'];
    // A link that redirects to itself for ever.
    useServer({ data: videoInput({ argv }) });
    useFetch({
      [VIDEO_URL]: () =>
        new Response(null, { status: 302, headers: { location: VIDEO_URL } }),
    });
    const loop = await judge();
    expect(loop.err.join('')).toContain(
      '/v1/files/rec-1/signed redirected more than',
    );
    expect(loop.err.join('')).not.toContain('sig=');
    // One that is no URL at all.
    useServer({
      data: videoInput({ argv }, '/v1/files/rec-1/signed?expires=1&sig=abc'),
    });
    const bare = await judge();
    expect(bare.err.join('')).toContain('/v1/files/rec-1/signed is not a URL');
    expect(bare.err.join('')).not.toContain('sig=');
    expectRefusedBeforeJudging(j.record);
  });

  it('says a lost report answer is unknown, never that nothing was recorded', async () => {
    const j = writeJudge('judge');
    const lost: Array<[string, () => Outcome]> = [
      [
        'the connection broke',
        () => {
          throw new Error('socket hang up');
        },
      ],
      ['no answer at all', () => ({ error: new TypeError('fetch failed') })],
      [
        'a gateway error',
        () => ({ error: 'Bad Gateway', response: { status: 502 } }),
      ],
    ];
    for (const [label, answer] of lost) {
      useVideoJudge(j.script, answer);
      const { ctx, err } = await judge();
      const said = err.join('');
      expect(ctx.process.exitCode, label).toBe(1);
      expect(said, label).toContain('may or may not have been recorded');
      expect(said, label).toContain('levr gates status internal');
      expect(said, label).not.toContain('Nothing was recorded');
    }
    // A refusal is an answer: the server recorded nothing.
    useVideoJudge(j.script, () => ({
      error: { message: 'Forbidden' },
      response: { status: 403 },
    }));
    const refused = (await judge()).err.join('');
    expect(refused).toContain('Forbidden');
    expect(refused).toContain('Nothing was recorded');
    expect(refused).not.toContain('may or may not');
  });

  it('still reports the verdict when a temporary folder cannot be removed', async () => {
    const j = writeJudge('judge');
    useServer({
      data: videoInput({
        argv: [NODE, j.script, '--video', '{{levr_file_0}}'],
        private_tmpdir: true,
      }),
    });
    const tried: string[] = [];
    gatesJudgeDeps.removeDir = (dir) => {
      tried.push(dir);
      return Promise.reject(new Error('EBUSY: resource busy'));
    };
    const { ctx, out, err } = await judge({ json: true });
    expect(ctx.process.exitCode).toBe(0);
    expect(reports).toHaveLength(1);
    // Both folders were tried, and the person is told which ones are left.
    const rec = readRecord(j.record);
    expect(tried).toEqual([rec.cwd, rec.tmpdir]);
    for (const dir of tried) expect(err.join('')).toContain(dir);
    // The warning stays out of the JSON.
    expect(JSON.parse(out.join(''))).toMatchObject({
      judge_answer: `${VERDICT}\n`,
    });
  });

  it('refuses a prompt too long to pass as one argument', async () => {
    const j = writeJudge('judge');
    const run = (length: number, prompt_via: 'arg' | 'stdin') => {
      useServer({
        data: videoInput({
          argv: [NODE, j.script, '--video', '{{levr_file_0}}'],
          // Two bytes each: the limit counts bytes, not characters.
          prompt: '\u00e9'.repeat(length / 2),
          prompt_via,
        }),
      });
      return judge();
    };
    const long = await run(ARGV_TRANSPORT_MAX_BYTES + 2, 'arg');
    expect(long.ctx.process.exitCode).toBe(1);
    expect(long.err.join('')).toContain('Record a shorter walk');
    expectRefusedBeforeJudging(j.record);

    const atLimit = await run(ARGV_TRANSPORT_MAX_BYTES, 'arg');
    expect(atLimit.ctx.process.exitCode).toBe(0);
    const onStdin = await run(ARGV_TRANSPORT_MAX_BYTES + 2, 'stdin');
    expect(onStdin.ctx.process.exitCode).toBe(0);
  });

  it('exits 1 and asks the server for nothing without a session or the issue', async () => {
    const j = writeJudge('judge');
    useVideoJudge(j.script);
    gatesJudgeDeps.openSession = () => Promise.resolve(null);
    expect((await judge()).ctx.process.exitCode).toBe(1);
    gatesJudgeDeps.openSession = () => Promise.resolve(session);
    gatesJudgeDeps.resolveIssue = () => Promise.resolve(null);
    expect((await judge()).ctx.process.exitCode).toBe(1);
    expect(inputCalls).toEqual([]);
    expect(fetched).toEqual([]);
    expectRefusedBeforeJudging(j.record);
  });

  it('refuses a malformed judge input before downloading anything', async () => {
    const j = writeJudge('judge');
    const good = () =>
      videoInput({ argv: [NODE, j.script, '--video', '{{levr_file_0}}'] });
    const inv = good()['invocation'] as Record<string, unknown>;
    const file = (good()['files'] as Array<Record<string, unknown>>)[0]!;
    const cases: Array<[unknown, string]> = [
      ['a string', 'not an object'],
      [{ ...good(), input: 'audio' }, 'input'],
      [{ ...good(), invocation: null }, 'invocation'],
      [{ ...good(), invocation: { ...inv, argv: [] } }, 'invocation.argv'],
      [{ ...good(), invocation: { ...inv, argv: [1] } }, 'invocation.argv'],
      [{ ...good(), invocation: { ...inv, prompt: 5 } }, 'invocation.prompt'],
      [
        { ...good(), invocation: { ...inv, prompt_via: 'file' } },
        'invocation.prompt_via',
      ],
      [
        { ...good(), invocation: { ...inv, output: null } },
        'invocation.output',
      ],
      [{ ...good(), evidence: { recording_id: 'rec-1' } }, 'evidence'],
      [{ ...good(), files: [] }, 'files'],
      [{ ...good(), files: [{ ...file, url: null }] }, 'files[0]'],
      [{ ...good(), files: [{ ...file, token: null }] }, 'files[0].token'],
      [{ ...good(), files: [{ ...file, kind: 'har' }] }, 'files[0].kind'],
      [
        { ...good(), files: [{ ...file, kind: 'evidence_frames' }] },
        'files[0].members',
      ],
      [{ ...good(), input: 'frames' }, 'a file that is not the frames input'],
    ];
    for (const [data, what] of cases) {
      useServer({ data });
      const { ctx, err } = await judge();
      expect(err.join('')).toContain(
        `the server's judge input is malformed: ${what}. Nothing was reported`,
      );
      expect(ctx.process.exitCode, what).toBe(1);
      expect(fetched, what).toEqual([]);
      expectRefusedBeforeJudging(j.record, what);
    }
  });

  it('exits 1 and reports nothing when the stream-json prompt wrap fails', async () => {
    const j = writeJudge('judge');
    const broken = join(testDir, 'broken-node');
    const script = join(testDir, 'broken-node.cjs');
    writeFileSync(script, "process.stderr.write('no wrap'); process.exit(3);");
    installProgram(broken, script);
    gatesJudgeDeps.nodePath = () => broken;
    useServer({
      data: videoInput({
        argv: [NODE, j.script, '--video', '{{levr_file_0}}'],
        output: 'stream-json',
      }),
    });
    const { ctx, err } = await judge();
    expect(err.join('')).toContain(
      'the stream-json prompt wrap failed (exit 3): no wrap',
    );
    expect(ctx.process.exitCode).toBe(1);
    expectRefusedBeforeJudging(j.record);
  });

  // [issue:internal] D6.7 DEC-9911 — the judge's own answer is printed: the
  // server's reason carries only the verdict and the family note.
  const ANSWER_LINES = [
    'REMARK the save button moves when the toast appears',
    'REMARK  indented remark kept as written',
    'FAIL step 3: the header still shows the old name for 2 s',
    VERDICT,
  ];
  const ANSWER = `${ANSWER_LINES.join('\n')}\n`;

  it('prints the judge answer after the verdict', async () => {
    const j = writeJudge('judge', { stdout: ANSWER });
    useServer({
      data: videoInput({
        argv: [NODE, j.script, '--video', '{{levr_file_0}}'],
      }),
    });
    const { ctx, out } = await judge();
    expect(ctx.process.exitCode).toBe(0);
    const lines = out.join('').split('\n');
    const verdictAt = lines.findIndex((l) =>
      l.includes('verdict PASS recorded'),
    );
    const noteAt = lines.indexOf(passReceipt.reason);
    const headerAt = lines.indexOf("Judge's answer:");
    const evidenceAt = lines.findIndex((l) => l.startsWith('Evidence ('));
    expect(verdictAt, lines.join('\n')).toBeGreaterThanOrEqual(0);
    expect(noteAt, lines.join('\n')).toBeGreaterThan(verdictAt);
    expect(headerAt, lines.join('\n')).toBeGreaterThan(noteAt);
    // Every line of the answer, as the judge wrote it, right after the header.
    expect(
      lines.slice(headerAt + 1, headerAt + 1 + ANSWER_LINES.length),
    ).toEqual(ANSWER_LINES);
    expect(evidenceAt).toBeGreaterThan(headerAt + ANSWER_LINES.length);
  });

  it('says an answer was not recorded when the recording already had a result', async () => {
    const answer = '{"result":"fail","reason":"no","review_complete":true}';
    const j = writeJudge('judge', { stdout: `${answer}\n` });
    const receipt = {
      ...passReceipt,
      reason: 'already recorded',
      ux_flow_retry: true,
    };
    const run = (json: boolean) => {
      useVideoJudge(j.script, () => ({
        data: { receipts: [receipt] },
        response: { status: 201 },
      }));
      return judge({ json });
    };
    const { ctx, out } = await run(false);
    // The recorded verdict decides, not this answer.
    expect(ctx.process.exitCode).toBe(0);
    const lines = out.join('').split('\n');
    expect(lines).not.toContain("Judge's answer:");
    expect(lines[lines.indexOf(answer) - 1]).toContain('not recorded');
    // --json passes the server's mark on.
    const inJson = await run(true);
    expect(inJson.ctx.process.exitCode).toBe(0);
    expect(JSON.parse(inJson.out.join(''))).toEqual({
      receipts: [receipt],
      judge_answer: `${answer}\n`,
    });
  });

  it('json output adds the judge answer to the report response', async () => {
    const j = writeJudge('judge', { stdout: ANSWER });
    useServer({
      data: videoInput({
        argv: [NODE, j.script, '--video', '{{levr_file_0}}'],
      }),
    });
    const { ctx, out } = await judge({ json: true });
    expect(ctx.process.exitCode).toBe(0);
    // One JSON object and nothing outside it: any other stdout line breaks
    // the parse.
    const text = out.join('');
    expect(text.trim().startsWith('{')).toBe(true);
    expect(JSON.parse(text)).toEqual({
      receipts: [passReceipt],
      judge_answer: ANSWER,
    });
  });
});
