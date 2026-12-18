import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { LocalContext } from '../../context.js';

vi.mock('../../utils/connect.js', () => ({
  connect: vi.fn().mockResolvedValue(true),
}));
vi.mock('./proofApi.js', () => ({
  resolveIssueId: vi.fn(),
  openProofSession: vi.fn(),
  approveProofScript: vi.fn(),
  voiceProofBeat: vi.fn(),
  uploadStagedProofFile: vi.fn(),
  publishProof: vi.fn(),
}));
vi.mock('@levr/proof-video/renderer', () => ({
  renderProofVideo: vi.fn(),
  probeDurationMs: vi.fn(),
  profileCapMs: (p: 'short' | 'standard' | 'deep') =>
    ({ short: 120_000, standard: 240_000, deep: 480_000 })[p],
}));

import { proofHandler, scriptHash } from './proofHandler.js';
import {
  approveProofScript,
  openProofSession,
  publishProof,
  resolveIssueId,
  uploadStagedProofFile,
  voiceProofBeat,
} from './proofApi.js';
import { ProofApiError } from './proofApiError.js';
import {
  probeDurationMs,
  renderProofVideo,
} from '@levr/proof-video/renderer';

const sha256Hex = (s: string): string =>
  createHash('sha256').update(s).digest('hex');

const SESSION = '01a10000-0000-7000-8000-0000000000aa';
const ISSUE = '01a10000-0000-7000-8000-0000000000bb';

const mockResolve = vi.mocked(resolveIssueId);
const mockOpen = vi.mocked(openProofSession);
const mockApprove = vi.mocked(approveProofScript);
const mockVoice = vi.mocked(voiceProofBeat);
const mockUpload = vi.mocked(uploadStagedProofFile);
const mockPublish = vi.mocked(publishProof);
const mockRender = vi.mocked(renderProofVideo);
const mockProbe = vi.mocked(probeDurationMs);

function sessionView(extra: Record<string, unknown> = {}) {
  return {
    id: SESSION,
    issue_id: ISSUE,
    status: 'open',
    profile: 'short' as const,
    language: 'en',
    publish_mode: 'replace' as const,
    script_hash: null,
    approved_characters: null,
    characters_used: 0,
    retakes: 0,
    script_cap: 1600,
    session_cap: 4800,
    max_seconds: 120,
    published_at: null,
    capture_mode: 'screencast' as const,
    voice_id: null,
    ...extra,
  };
}

describe('proofHandler (internal)', () => {
  let dir: string;
  const errors: string[] = [];
  const warnings: string[] = [];
  const out: string[] = [];

  function ctx(): LocalContext {
    return {
      process: {
        stdout: { write: vi.fn((s: string) => (out.push(s), true)) },
        stderr: { write: vi.fn() },
        exitCode: 0,
      },
      logger: {
        error: (m: string) => errors.push(m),
        warning: (m: string) => warnings.push(m),
        info: (m: string) => out.push(m),
        success: (m: string) => out.push(m),
        debug: vi.fn(),
        setVerbose: vi.fn(),
      },
    } as unknown as LocalContext;
  }

  function writeScript(texts: string[]): void {
    writeFileSync(
      join(dir, 'script.json'),
      JSON.stringify({ beats: texts.map((text) => ({ text })) }),
    );
  }

  async function startSession(add = false): Promise<void> {
    mockResolve.mockResolvedValue(ISSUE);
    mockOpen.mockResolvedValue(sessionView(add ? { publish_mode: 'add' } : {}));
    const c = ctx();
    await proofHandler.start.call(c, { profile: 'short', add, dir }, 'internal');
    expect(c.process.exitCode).toBe(0);
  }

  async function approveScript(): Promise<LocalContext> {
    mockApprove.mockImplementation((_id, body) =>
      Promise.resolve(
        sessionView({
          script_hash: body.script_hash,
          approved_characters: body.characters,
        }),
      ),
    );
    const c = ctx();
    await proofHandler.approveScript.call(c, { dir });
    return c;
  }

  function voicedBeat(index: number) {
    return {
      beat_index: index,
      characters: 10,
      retake: false,
      audio_base64: Buffer.from(`audio-${index}`).toString('base64'),
      mime_type: 'audio/mpeg',
      duration_ms: 2000,
      characters_used: 10,
      session_cap: 4800,
    };
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'levr-proof-'));
    errors.length = 0;
    warnings.length = 0;
    out.length = 0;
    vi.clearAllMocks();
    // The capture probes at 4 s unless a test says otherwise.
    mockProbe.mockResolvedValue(4000);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  // G13 — the reproduction gate.
  it('approve-script rejects a script over the profile cap and exits non-zero', async () => {
    await startSession();
    // short: 1,600 characters. Three beats of 600 = 1,800.
    writeScript(['a'.repeat(600), 'b'.repeat(600), 'c'.repeat(600)]);

    const c = await approveScript();

    expect(c.process.exitCode).toBe(1);
    expect(errors.join('\n')).toMatch(/1800 characters.*1600/);
    expect(mockApprove).not.toHaveBeenCalled();
    const session = JSON.parse(
      readFileSync(join(dir, 'session.json'), 'utf8'),
    ) as { script_hash: string | null };
    expect(session.script_hash).toBeNull();
  });

  it('approve-script accepts exactly the cap and writes the hash', async () => {
    await startSession();
    writeScript(['a'.repeat(600), 'b'.repeat(600), 'c'.repeat(400)]);

    const c = await approveScript();

    expect(c.process.exitCode).toBe(0);
    const hash = scriptHash([
      'a'.repeat(600),
      'b'.repeat(600),
      'c'.repeat(400),
    ]);
    expect(mockApprove).toHaveBeenCalledWith(SESSION, {
      script_hash: hash,
      characters: 1600,
      profile: 'short',
    });
    const session = JSON.parse(
      readFileSync(join(dir, 'session.json'), 'utf8'),
    ) as { script_hash: string };
    expect(session.script_hash).toBe(hash);
  });

  it('approve-script refuses a beat over 600 characters', async () => {
    await startSession();
    writeScript(['a'.repeat(601)]);

    const c = await approveScript();

    expect(c.process.exitCode).toBe(1);
    expect(mockApprove).not.toHaveBeenCalled();
  });

  it('start --add opens the session with publish_mode add', async () => {
    await startSession(true);
    expect(mockOpen).toHaveBeenCalledWith({
      issue_id: ISSUE,
      profile: 'short',
      publish_mode: 'add',
    });
  });

  it('start --add says publish still needs --add to keep the current proof video', async () => {
    await startSession(true);

    const said = out.join('\n');
    expect(said).toMatch(/still replaces/);
    expect(said).toContain('levr proof publish --add');
    expect(said).not.toMatch(/Publishing will add/);
  });

  it('start without --add opens the session with publish_mode replace', async () => {
    await startSession(false);
    expect(mockOpen).toHaveBeenCalledWith({
      issue_id: ISSUE,
      profile: 'short',
      publish_mode: 'replace',
    });
  });

  it('voice discloses that the script leaves this machine, and after editing one beat sends only that beat', async () => {
    await startSession();
    writeScript(['one', 'two', 'three']);
    await approveScript();
    mockVoice.mockImplementation((_id, body) =>
      Promise.resolve(voicedBeat(body.beat_index)),
    );

    const first = ctx();
    await proofHandler.voice.call(first, { dir });
    expect(first.process.exitCode).toBe(0);
    expect(mockVoice).toHaveBeenCalledTimes(3);
    expect(out.join('\n')).toMatch(/leaves this machine/);

    // Edit beat 2, approve again, voice: exactly one beat is sent.
    writeScript(['one', 'TWO, edited', 'three']);
    await approveScript();
    mockVoice.mockClear();
    const second = ctx();
    await proofHandler.voice.call(second, { dir });

    expect(second.process.exitCode).toBe(0);
    expect(mockVoice).toHaveBeenCalledTimes(1);
    expect(mockVoice.mock.calls[0]![1]).toMatchObject({
      beat_index: 1,
      text: 'TWO, edited',
      script_hash: scriptHash(['one', 'TWO, edited', 'three']),
    });
  });

  it('voice refuses a script edited since approval', async () => {
    await startSession();
    writeScript(['one']);
    await approveScript();
    writeScript(['one, edited']);

    const c = ctx();
    await proofHandler.voice.call(c, { dir });

    expect(c.process.exitCode).toBe(1);
    expect(mockVoice).not.toHaveBeenCalled();
    expect(errors.join('\n')).toMatch(/approve-script/);
  });

  it('a network failure during voice keeps the beats already voiced, and a retry resends only the rest', async () => {
    await startSession();
    writeScript(['one', 'two', 'three']);
    await approveScript();
    mockVoice
      .mockResolvedValueOnce(voicedBeat(0))
      .mockRejectedValueOnce(new TypeError('fetch failed'));

    const failed = ctx();
    await proofHandler.voice.call(failed, { dir });
    expect(failed.process.exitCode).toBe(1);
    expect(existsSync(join(dir, 'beats', '0.mp3'))).toBe(true);
    expect(errors.join('\n')).toMatch(/fetch failed/);

    mockVoice.mockReset();
    mockVoice.mockImplementation((_id, body) =>
      Promise.resolve(voicedBeat(body.beat_index)),
    );
    const retry = ctx();
    await proofHandler.voice.call(retry, { dir });

    expect(retry.process.exitCode).toBe(0);
    expect(mockVoice.mock.calls.map((c) => c[1].beat_index)).toEqual([1, 2]);
  });

  async function voiceAll(texts: string[], durationMs = 2000): Promise<void> {
    writeScript(texts);
    await approveScript();
    mockVoice.mockImplementation((_id, body) =>
      Promise.resolve({
        ...voicedBeat(body.beat_index),
        duration_ms: durationMs,
      }),
    );
    await proofHandler.voice.call(ctx(), { dir });
  }

  it('render fails when the duration exceeds the profile maximum, before rendering', async () => {
    await startSession();
    // short: 120 s. Two beats of 61 s = 122 s.
    await voiceAll(['one', 'two'], 61_000);
    writeFileSync(join(dir, 'capture.webm'), 'capture');

    const c = ctx();
    await proofHandler.render.call(c, { dir });

    expect(c.process.exitCode).toBe(1);
    expect(errors.join('\n')).toMatch(/122\.0 s.*120 s/);
    expect(mockRender).not.toHaveBeenCalled();
  });

  it('render refuses a capture over the profile maximum, before rendering', async () => {
    await startSession();
    await voiceAll(['one', 'two']);
    writeFileSync(join(dir, 'capture.webm'), 'capture');
    mockProbe.mockResolvedValue(120_001);

    const c = ctx();
    await proofHandler.render.call(c, { dir });

    expect(c.process.exitCode).toBe(1);
    expect(mockProbe).toHaveBeenCalledWith(join(dir, 'capture.webm'));
    expect(errors.join('\n')).toMatch(/capture runs 120\.0 s.*120 s/);
    expect(mockRender).not.toHaveBeenCalled();
  });

  it('render refuses, and does not keep, a rendered video over the profile maximum', async () => {
    await startSession();
    await voiceAll(['one', 'two']);
    writeFileSync(join(dir, 'capture.webm'), 'capture');
    mockRender.mockImplementation((input) => {
      writeFileSync(join(input.outDir, 'proof.mp4'), 'video-bytes');
      writeFileSync(join(input.outDir, 'proof.vtt'), 'WEBVTT\n');
      return Promise.resolve({
        videoPath: join(input.outDir, 'proof.mp4'),
        captionsPath: join(input.outDir, 'proof.vtt'),
        durationMs: 120_500,
        bytes: 11,
      });
    });

    const c = ctx();
    await proofHandler.render.call(c, { dir });

    expect(c.process.exitCode).toBe(1);
    expect(errors.join('\n')).toMatch(/rendered video runs 120\.5 s.*120 s/);
    expect(existsSync(join(dir, 'render.json'))).toBe(false);
    expect(existsSync(join(dir, 'proof.mp4'))).toBe(false);
  });

  async function renderAndMaybeApprove(approve: boolean): Promise<void> {
    await startSession();
    await voiceAll(['one', 'two']);
    writeFileSync(join(dir, 'capture.webm'), 'capture');
    mockRender.mockImplementation((input) => {
      writeFileSync(join(input.outDir, 'proof.mp4'), 'video-bytes');
      writeFileSync(join(input.outDir, 'proof.vtt'), 'WEBVTT\n');
      return Promise.resolve({
        videoPath: join(input.outDir, 'proof.mp4'),
        captionsPath: join(input.outDir, 'proof.vtt'),
        durationMs: 4000,
        bytes: 11,
      });
    });
    const r = ctx();
    await proofHandler.render.call(r, { dir });
    expect(r.process.exitCode).toBe(0);
    if (approve) {
      const a = ctx();
      await proofHandler.approve.call(a, { dir });
      expect(a.process.exitCode).toBe(0);
    }
  }

  it('publish before approve exits non-zero and uploads nothing', async () => {
    await renderAndMaybeApprove(false);

    const c = ctx();
    await proofHandler.publish.call(c, { dir, add: false });

    expect(c.process.exitCode).toBe(1);
    expect(errors.join('\n')).toMatch(/levr proof approve/);
    expect(mockUpload).not.toHaveBeenCalled();
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it('publish refuses a video changed after approval', async () => {
    await renderAndMaybeApprove(true);
    writeFileSync(join(dir, 'proof.mp4'), 'other-bytes');

    const c = ctx();
    await proofHandler.publish.call(c, { dir, add: false });

    expect(c.process.exitCode).toBe(1);
    expect(mockPublish).not.toHaveBeenCalled();
  });

  function stubPublish(): void {
    mockUpload
      .mockResolvedValueOnce({ id: '01a10000-0000-7000-8000-0000000000c1' })
      .mockResolvedValueOnce({ id: '01a10000-0000-7000-8000-0000000000c2' });
    mockPublish.mockResolvedValue({
      session_id: SESSION,
      issue_id: ISSUE,
      mode: 'replace',
      attachments: [],
      replaced: [],
    });
  }

  it('publish sends mode replace by default', async () => {
    await renderAndMaybeApprove(true);
    stubPublish();

    const c = ctx();
    await proofHandler.publish.call(c, { dir, add: false });

    expect(c.process.exitCode).toBe(0);
    expect(mockUpload).toHaveBeenCalledTimes(2);
    expect(mockUpload.mock.calls[0]![0]).toMatchObject({
      sessionId: SESSION,
      mimeType: 'video/mp4',
    });
    expect(mockPublish).toHaveBeenCalledWith(
      SESSION,
      expect.objectContaining({
        mode: 'replace',
        script_hash: scriptHash(['one', 'two']),
        duration_ms: 4000,
        assets: [
          {
            upload_id: '01a10000-0000-7000-8000-0000000000c1',
            sha256: sha256Hex('video-bytes'),
          },
          {
            upload_id: '01a10000-0000-7000-8000-0000000000c2',
            sha256: sha256Hex('WEBVTT\n'),
          },
        ],
      }),
    );
  });

  it('publish without --add of a session started with --add warns and sends mode replace', async () => {
    await startSession(true);
    await voiceAll(['one', 'two']);
    writeFileSync(join(dir, 'capture.webm'), 'capture');
    mockRender.mockImplementation((input) => {
      writeFileSync(join(input.outDir, 'proof.mp4'), 'video-bytes');
      writeFileSync(join(input.outDir, 'proof.vtt'), 'WEBVTT\n');
      return Promise.resolve({
        videoPath: join(input.outDir, 'proof.mp4'),
        captionsPath: join(input.outDir, 'proof.vtt'),
        durationMs: 4000,
        bytes: 11,
      });
    });
    await proofHandler.render.call(ctx(), { dir });
    await proofHandler.approve.call(ctx(), { dir });
    stubPublish();

    const c = ctx();
    await proofHandler.publish.call(c, { dir, add: false });

    expect(c.process.exitCode).toBe(0);
    expect(warnings.join('\n')).toMatch(/started with --add/);
    expect(mockPublish).toHaveBeenCalledWith(
      SESSION,
      expect.objectContaining({ mode: 'replace' }),
    );
  });

  it('publish --add sends mode add', async () => {
    await renderAndMaybeApprove(true);
    stubPublish();

    const c = ctx();
    await proofHandler.publish.call(c, { dir, add: true });

    expect(c.process.exitCode).toBe(0);
    expect(mockPublish).toHaveBeenCalledWith(
      SESSION,
      expect.objectContaining({ mode: 'add' }),
    );
  });

  // internal — publish is once per session.
  const UP1 = '01a10000-0000-7000-8000-0000000000c1';
  const UP2 = '01a10000-0000-7000-8000-0000000000c2';
  const published = {
    session_id: SESSION,
    issue_id: ISSUE,
    mode: 'replace' as const,
    attachments: [{ id: UP1 }, { id: UP2 }],
    replaced: [],
  };
  const alreadyPublished = () =>
    new ProofApiError(
      409,
      'This proof session is already published; these files were not attached. Start a new proof session to publish another video.',
      'session_already_published',
    );
  const assetsOf = (call: number) =>
    mockPublish.mock.calls[call]![1].assets.map((a) => a.upload_id);

  it('publish of a session already published here is refused before anything is uploaded', async () => {
    await renderAndMaybeApprove(true);
    stubPublish();
    await proofHandler.publish.call(ctx(), { dir, add: false });
    expect(mockUpload).toHaveBeenCalledTimes(2);
    out.length = 0;

    const c = ctx();
    await proofHandler.publish.call(c, { dir, add: false });

    expect(c.process.exitCode).toBe(1);
    expect(errors.join('\n')).toMatch(
      /already published; run `levr proof start` again/,
    );
    expect(mockUpload).toHaveBeenCalledTimes(2);
    expect(mockPublish).toHaveBeenCalledTimes(1);
    expect(out.join('\n')).not.toMatch(/Published to/);
  });

  it('a 409 session_already_published from publish is a failure that says to start again, never a success', async () => {
    await renderAndMaybeApprove(true);
    mockUpload
      .mockResolvedValueOnce({ id: UP1 })
      .mockResolvedValueOnce({ id: UP2 });
    mockPublish.mockRejectedValue(alreadyPublished());

    const c = ctx();
    await proofHandler.publish.call(c, { dir, add: false });

    expect(c.process.exitCode).toBe(1);
    expect(errors.join('\n')).toMatch(
      /already published; run `levr proof start` again/,
    );
    expect(out.join('\n')).not.toMatch(/Published to/);

    // And it is remembered: the next attempt uploads nothing.
    const again = ctx();
    await proofHandler.publish.call(again, { dir, add: false });
    expect(again.process.exitCode).toBe(1);
    expect(mockUpload).toHaveBeenCalledTimes(2);
    expect(mockPublish).toHaveBeenCalledTimes(1);
  });

  it('a retry after a network failure on publish resends the same upload ids and uploads nothing', async () => {
    await renderAndMaybeApprove(true);
    mockUpload
      .mockResolvedValueOnce({ id: UP1 })
      .mockResolvedValueOnce({ id: UP2 });
    mockPublish
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(published);

    const first = ctx();
    await proofHandler.publish.call(first, { dir, add: false });
    expect(first.process.exitCode).toBe(1);

    const retry = ctx();
    await proofHandler.publish.call(retry, { dir, add: false });

    expect(retry.process.exitCode).toBe(0);
    expect(mockUpload).toHaveBeenCalledTimes(2);
    expect(assetsOf(1)).toEqual([UP1, UP2]);
    expect(out.join('\n')).toMatch(/Published to internal: 2 file/);
  });

  it('a retry after the captions upload failed uploads only the captions', async () => {
    await renderAndMaybeApprove(true);
    mockUpload
      .mockResolvedValueOnce({ id: UP1 })
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce({ id: UP2 });
    mockPublish.mockResolvedValue(published);

    await proofHandler.publish.call(ctx(), { dir, add: false });
    expect(mockPublish).not.toHaveBeenCalled();

    const retry = ctx();
    await proofHandler.publish.call(retry, { dir, add: false });

    expect(retry.process.exitCode).toBe(0);
    expect(mockUpload).toHaveBeenCalledTimes(3);
    expect(mockUpload.mock.calls[2]![0]).toMatchObject({
      mimeType: 'text/vtt',
    });
    expect(assetsOf(0)).toEqual([UP1, UP2]);
  });

  it('a retry whose saved uploads are gone uploads once more and publishes those', async () => {
    await renderAndMaybeApprove(true);
    const UP3 = '01a10000-0000-7000-8000-0000000000c3';
    const UP4 = '01a10000-0000-7000-8000-0000000000c4';
    mockUpload
      .mockResolvedValueOnce({ id: UP1 })
      .mockResolvedValueOnce({ id: UP2 })
      .mockResolvedValueOnce({ id: UP3 })
      .mockResolvedValueOnce({ id: UP4 });
    mockPublish
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockRejectedValueOnce(
        new ProofApiError(404, 'Upload not found.', 'asset_not_found'),
      )
      .mockResolvedValueOnce(published);

    await proofHandler.publish.call(ctx(), { dir, add: false });
    const retry = ctx();
    await proofHandler.publish.call(retry, { dir, add: false });

    expect(retry.process.exitCode).toBe(0);
    expect(assetsOf(1)).toEqual([UP1, UP2]);
    expect(assetsOf(2)).toEqual([UP3, UP4]);
  });

  // internal: uploads the server asked to replace are never resent.
  it.each([
    [
      'asset_hash_mismatch',
      'An uploaded file does not match the approved video. Upload it again.',
    ],
    [
      'asset_changed',
      'An uploaded file changed while it was being checked. Upload it again.',
    ],
  ])(
    'a retry whose saved uploads are refused with 409 %s uploads once more and publishes those',
    async (code, message) => {
      await renderAndMaybeApprove(true);
      const UP3 = '01a10000-0000-7000-8000-0000000000c3';
      const UP4 = '01a10000-0000-7000-8000-0000000000c4';
      mockUpload
        .mockResolvedValueOnce({ id: UP1 })
        .mockResolvedValueOnce({ id: UP2 })
        .mockResolvedValueOnce({ id: UP3 })
        .mockResolvedValueOnce({ id: UP4 });
      mockPublish
        .mockRejectedValueOnce(new TypeError('fetch failed'))
        .mockRejectedValueOnce(new ProofApiError(409, message, code))
        .mockResolvedValueOnce(published);

      await proofHandler.publish.call(ctx(), { dir, add: false });
      const retry = ctx();
      await proofHandler.publish.call(retry, { dir, add: false });

      expect(retry.process.exitCode).toBe(0);
      expect(assetsOf(1)).toEqual([UP1, UP2]);
      expect(assetsOf(2)).toEqual([UP3, UP4]);
    },
  );

  it.each([
    [409, 'asset_hash_mismatch'],
    [409, 'asset_changed'],
    [404, 'asset_not_found'],
  ])(
    'a fresh upload refused with %i %s clears the saved upload ids, so the next run uploads again',
    async (status, code) => {
      await renderAndMaybeApprove(true);
      const UP3 = '01a10000-0000-7000-8000-0000000000c3';
      const UP4 = '01a10000-0000-7000-8000-0000000000c4';
      mockUpload
        .mockResolvedValueOnce({ id: UP1 })
        .mockResolvedValueOnce({ id: UP2 })
        .mockResolvedValueOnce({ id: UP3 })
        .mockResolvedValueOnce({ id: UP4 });
      mockPublish
        .mockRejectedValueOnce(
          new ProofApiError(status, 'Upload it again.', code),
        )
        .mockResolvedValueOnce(published);

      const first = ctx();
      await proofHandler.publish.call(first, { dir, add: false });
      expect(first.process.exitCode).toBe(1);
      const saved = JSON.parse(
        readFileSync(join(dir, 'publish.json'), 'utf8'),
      ) as { video_upload_id: unknown; captions_upload_id: unknown };
      expect(saved.video_upload_id).toBeNull();
      expect(saved.captions_upload_id).toBeNull();

      const retry = ctx();
      await proofHandler.publish.call(retry, { dir, add: false });

      expect(retry.process.exitCode).toBe(0);
      expect(mockUpload).toHaveBeenCalledTimes(4);
      expect(assetsOf(0)).toEqual([UP1, UP2]);
      expect(assetsOf(1)).toEqual([UP3, UP4]);
    },
  );

  it('an unrelated publish refusal keeps the saved upload ids', async () => {
    await renderAndMaybeApprove(true);
    mockUpload
      .mockResolvedValueOnce({ id: UP1 })
      .mockResolvedValueOnce({ id: UP2 });
    mockPublish
      .mockRejectedValueOnce(
        new ProofApiError(422, 'A video is required.', 'video_required'),
      )
      .mockResolvedValueOnce(published);

    await proofHandler.publish.call(ctx(), { dir, add: false });
    const retry = ctx();
    await proofHandler.publish.call(retry, { dir, add: false });

    expect(retry.process.exitCode).toBe(0);
    expect(mockUpload).toHaveBeenCalledTimes(2);
    expect(assetsOf(1)).toEqual([UP1, UP2]);
  });

  it('start of a new session clears the earlier session publish record', async () => {
    await renderAndMaybeApprove(true);
    stubPublish();
    await proofHandler.publish.call(ctx(), { dir, add: false });
    expect(existsSync(join(dir, 'publish.json'))).toBe(true);

    await startSession();

    expect(existsSync(join(dir, 'publish.json'))).toBe(false);
  });

  it('a command run before start explains that there is no session', async () => {
    const c = ctx();
    await proofHandler.approveScript.call(c, { dir });

    expect(c.process.exitCode).toBe(1);
    expect(errors.join('\n')).toMatch(/levr proof start/);
  });

  // internal
  it('start git-ignores the working directory', async () => {
    await startSession();

    expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toMatch(/^\*$/m);
  });

  // internal
  it('capture --file naming the current capture (same path) keeps it', async () => {
    await startSession();
    writeFileSync(join(dir, 'capture.webm'), 'recording');

    const c = ctx();
    await proofHandler.capture.call(c, {
      dir,
      file: join(dir, 'capture.webm'),
    });

    expect(c.process.exitCode).toBe(0);
    expect(readFileSync(join(dir, 'capture.webm'), 'utf8')).toBe('recording');
  });

  it('capture --file that cannot be read leaves the previous capture in place', async () => {
    await startSession();
    writeFileSync(join(dir, 'capture.webm'), 'recording');
    // A directory named like a recording: it exists, but reading it fails.
    const unreadable = join(dir, 'other.mp4');
    mkdirSync(unreadable);

    const c = ctx();
    await proofHandler.capture.call(c, { dir, file: unreadable });

    expect(c.process.exitCode).toBe(1);
    expect(readFileSync(join(dir, 'capture.webm'), 'utf8')).toBe('recording');
    expect(existsSync(join(dir, 'capture.mp4'))).toBe(false);
    expect(existsSync(join(dir, 'capture.mp4.tmp'))).toBe(false);
  });

  it('capture --file with a new recording replaces the previous capture', async () => {
    await startSession();
    writeFileSync(join(dir, 'capture.webm'), 'old');
    const source = join(dir, '..', `${dir.split('/').pop()}-new.mp4`);
    writeFileSync(source, 'new');
    try {
      const c = ctx();
      await proofHandler.capture.call(c, { dir, file: source });

      expect(c.process.exitCode).toBe(0);
      expect(readFileSync(join(dir, 'capture.mp4'), 'utf8')).toBe('new');
      expect(existsSync(join(dir, 'capture.webm'))).toBe(false);
      expect(readFileSync(source, 'utf8')).toBe('new');
    } finally {
      rmSync(source, { force: true });
    }
  });

  // internal
  it('render refuses stale narration voiced for an earlier approved script', async () => {
    await startSession();
    await voiceAll(['one', 'two']);
    writeFileSync(join(dir, 'capture.webm'), 'capture');
    // Edit beat 2 and approve again, but do not voice it again.
    writeScript(['one', 'two, edited']);
    await approveScript();

    const c = ctx();
    await proofHandler.render.call(c, { dir });

    expect(c.process.exitCode).toBe(1);
    expect(errors.join('\n')).toMatch(
      /Beat 2 changed since it was voiced.*levr proof voice/,
    );
    expect(mockRender).not.toHaveBeenCalled();
  });

  // internal
  it('render refuses a beat cache entry that points outside the working directory', async () => {
    await startSession();
    await voiceAll(['one']);
    writeFileSync(join(dir, 'capture.webm'), 'capture');
    const cacheFile = join(dir, 'beats', 'cache.json');
    const cache = JSON.parse(readFileSync(cacheFile, 'utf8')) as Record<
      string,
      { file: string }
    >;
    cache['0']!.file = '../../outside.mp3';
    writeFileSync(join(dir, '..', 'outside.mp3'), 'x');
    writeFileSync(cacheFile, JSON.stringify(cache));
    try {
      const c = ctx();
      await proofHandler.render.call(c, { dir });

      expect(c.process.exitCode).toBe(1);
      expect(errors.join('\n')).toMatch(/not a file name inside/);
      expect(mockRender).not.toHaveBeenCalled();
    } finally {
      rmSync(join(dir, '..', 'outside.mp3'), { force: true });
    }
  });

  it('approve refuses a render record that names a file outside the working directory', async () => {
    await renderAndMaybeApprove(false);
    const renderFile = join(dir, 'render.json');
    const record = JSON.parse(readFileSync(renderFile, 'utf8')) as {
      video: { file: string };
    };
    record.video.file = '/etc/hosts';
    writeFileSync(renderFile, JSON.stringify(record));

    const c = ctx();
    await proofHandler.approve.call(c, { dir });

    expect(c.process.exitCode).toBe(1);
    expect(errors.join('\n')).toMatch(/not a file name inside/);
    expect(existsSync(join(dir, 'approval.json'))).toBe(false);
  });

  // internal (D15): the per-recording overrides on `levr proof start`.
  describe('recording overrides (internal)', () => {
    const VOICE = '01a10000-0000-7000-8000-0000000000cc';

    async function startWith(
      flags: {
        'tab-capture'?: boolean;
        'no-tab-capture'?: boolean;
        voice?: string;
      },
      view: Record<string, unknown> = {},
    ): Promise<LocalContext> {
      mockResolve.mockResolvedValue(ISSUE);
      mockOpen.mockResolvedValue(sessionView(view));
      const c = ctx();
      await proofHandler.start.call(
        c,
        { profile: 'short', add: false, dir, ...flags },
        'internal',
      );
      expect(c.process.exitCode).toBe(0);
      return c;
    }

    function savedSession(): {
      capture_mode?: string;
      voice_id?: string | null;
    } {
      return JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8')) as {
        capture_mode?: string;
        voice_id?: string | null;
      };
    }

    it('start --tab-capture sends capture_mode tabcapture and saves it', async () => {
      await startWith({ 'tab-capture': true }, { capture_mode: 'tabcapture' });

      expect(mockOpen).toHaveBeenCalledWith({
        issue_id: ISSUE,
        profile: 'short',
        publish_mode: 'replace',
        capture_mode: 'tabcapture',
      });
      expect(savedSession().capture_mode).toBe('tabcapture');
      expect(out.join('\n')).toMatch(/tabcapture/);
    });

    it('start --no-tab-capture sends capture_mode screencast', async () => {
      await startWith({ 'no-tab-capture': true });

      expect(mockOpen).toHaveBeenCalledWith({
        issue_id: ISSUE,
        profile: 'short',
        publish_mode: 'replace',
        capture_mode: 'screencast',
      });
      expect(savedSession().capture_mode).toBe('screencast');
      expect(out.join('\n')).toMatch(/screencast/);
    });

    it('start with neither flag sends no capture_mode or voice_id and saves the mode the server chose', async () => {
      // The server applies the person's preference (here: tab capture on).
      await startWith({}, { capture_mode: 'tabcapture' });

      const body = mockOpen.mock.calls[0]?.[0];
      expect(body).not.toHaveProperty('capture_mode');
      expect(body).not.toHaveProperty('voice_id');
      expect(savedSession()).toMatchObject({
        capture_mode: 'tabcapture',
        voice_id: null,
      });
    });

    it('start --voice sends voice_id and saves it in session.json', async () => {
      await startWith({ voice: VOICE }, { voice_id: VOICE });

      expect(mockOpen).toHaveBeenCalledWith({
        issue_id: ISSUE,
        profile: 'short',
        publish_mode: 'replace',
        voice_id: VOICE,
      });
      expect(savedSession().voice_id).toBe(VOICE);
    });

    it('an empty --voice is never dropped silently', async () => {
      // start --voice "" (and a blank one): refused with a clear error and
      // exit 1, before any request; never sent as "no voice".
      for (const blank of ['', '   ']) {
        errors.length = 0;
        mockOpen.mockClear();
        mockResolve.mockClear();
        mockResolve.mockResolvedValue(ISSUE);
        mockOpen.mockResolvedValue(sessionView());
        const c = ctx();
        await proofHandler.start.call(
          c,
          { profile: 'short', add: false, dir, voice: blank },
          'internal',
        );
        expect(c.process.exitCode).toBe(1);
        expect(errors.join('\n')).toMatch(/--voice needs a voice id/);
        expect(mockOpen).not.toHaveBeenCalled();
      }

      // voice --voice "": refused before any beat is sent.
      await startSession();
      writeScript(['one', 'two']);
      await approveScript();
      mockVoice.mockClear();
      errors.length = 0;
      const v = ctx();
      await proofHandler.voice.call(v, { dir, voice: '' });
      expect(v.process.exitCode).toBe(1);
      expect(errors.join('\n')).toMatch(/--voice needs a voice id/);
      expect(mockVoice).not.toHaveBeenCalled();

      // Through the parsed command too: `levr proof start internal --voice ""`.
      const { buildApplication, run } = await import('@stricli/core');
      const { proofStartCommand } = await import('./proof.js');
      const app = buildApplication(proofStartCommand, { name: 'levr' });
      mockOpen.mockClear();
      const parsed = ctx();
      errors.length = 0;
      await run(app, ['internal', '--dir', dir, '--voice', ''], parsed);
      // The parsed flag reaches the handler as '' (never dropped by the
      // parser) and is refused there, with nothing sent.
      expect(errors.join('\n')).toMatch(/--voice needs a voice id/);
      expect(mockOpen).not.toHaveBeenCalled();
    });

    it('start with both --tab-capture and --no-tab-capture is refused before anything is sent', async () => {
      mockResolve.mockResolvedValue(ISSUE);
      const c = ctx();
      await proofHandler.start.call(
        c,
        { add: false, dir, 'tab-capture': true, 'no-tab-capture': true },
        'internal',
      );

      expect(c.process.exitCode).toBe(1);
      expect(errors.join('\n')).toMatch(/not both/);
      expect(mockOpen).not.toHaveBeenCalled();
    });

    it('the levr proof start command parses --tab-capture, --no-tab-capture and --voice', async () => {
      const { buildApplication, run } = await import('@stricli/core');
      const { proofStartCommand } = await import('./proof.js');
      const app = buildApplication(proofStartCommand, { name: 'levr' });
      mockResolve.mockResolvedValue(ISSUE);
      mockOpen.mockResolvedValue(sessionView());
      for (const [argv, expected] of [
        [['--tab-capture'], { capture_mode: 'tabcapture' }],
        [['--no-tab-capture'], { capture_mode: 'screencast' }],
        [['--voice', VOICE], { voice_id: VOICE }],
      ] as const) {
        mockOpen.mockClear();
        const c = ctx();
        await run(app, ['internal', '--dir', dir, ...argv], c);
        expect(c.process.exitCode).toBe(0);
        expect(mockOpen).toHaveBeenCalledWith({
          issue_id: ISSUE,
          publish_mode: 'replace',
          ...expected,
        });
      }
    });

    it('a NULL capture_mode from the server is saved as screencast', async () => {
      await startWith({}, { capture_mode: null });
      expect(savedSession().capture_mode).toBe('screencast');
    });

    it('capture prints browser_start_recording with mode tabcapture and the Allow tab capture click for a tab capture session', async () => {
      await startWith({ 'tab-capture': true }, { capture_mode: 'tabcapture' });
      out.length = 0;

      const c = ctx();
      await proofHandler.capture.call(c, { dir });

      expect(c.process.exitCode).toBe(0);
      const said = out.join('\n');
      expect(said).toContain("browser_start_recording with mode: 'tabcapture'");
      expect(said).toMatch(/Allow tab capture/);
    });

    it('capture prints browser_start_recording with mode screencast and no click for a screencast session', async () => {
      await startWith({ 'no-tab-capture': true });
      out.length = 0;

      const c = ctx();
      await proofHandler.capture.call(c, { dir });

      const said = out.join('\n');
      expect(said).toContain("browser_start_recording with mode: 'screencast'");
      expect(said).not.toMatch(/Allow tab capture/);
      // Terminal work is recorded live too, on this machine only.
      expect(said).toContain(
        'ttyd -d 3 -W -O -m 1 -c "levr:$(cat ~/.levr-ttyd)"',
      );
      expect(said).toContain('Stop ttyd');
      expect(said).toContain('http://127.0.0.1:7681');
      expect(said).toContain('ask the person to connect it first');
    });

    it('capture reads a session.json written before internal (no capture_mode) as screencast', async () => {
      await startWith({});
      const file = join(dir, 'session.json');
      const {
        capture_mode: _mode,
        voice_id: _voice,
        ...legacy
      } = JSON.parse(readFileSync(file, 'utf8')) as {
        capture_mode?: string;
        voice_id?: string | null;
      };
      writeFileSync(file, JSON.stringify(legacy));
      out.length = 0;

      await proofHandler.capture.call(ctx(), { dir });

      expect(out.join('\n')).toContain(
        "browser_start_recording with mode: 'screencast'",
      );
    });

    it('a new session with another voice never reuses beat audio cached for the earlier voice', async () => {
      // [issue:internal] F-008: the beat cache is keyed on the session's
      // voice, so a session started with --voice B in the same directory
      // resynthesizes a beat cached under --voice A.
      const OTHER = '01a10000-0000-7000-8000-0000000000dd';
      await startWith({ voice: VOICE }, { voice_id: VOICE });
      writeScript(['One beat.']);
      await approveScript();
      mockVoice.mockResolvedValue(voicedBeat(0));
      const first = ctx();
      await proofHandler.voice.call(first, { dir });
      expect(first.process.exitCode).toBe(0);
      expect(mockVoice).toHaveBeenCalledTimes(1);

      // Same directory, same script, another session voice.
      await startWith({ voice: OTHER }, { voice_id: OTHER });
      expect(savedSession().voice_id).toBe(OTHER);
      await approveScript();
      mockVoice.mockClear();
      const second = ctx();
      await proofHandler.voice.call(second, { dir });

      expect(second.process.exitCode).toBe(0);
      expect(mockVoice).toHaveBeenCalledTimes(1);
      expect(mockVoice.mock.calls[0]?.[1]).toMatchObject({
        beat_index: 0,
        text: 'One beat.',
      });
      // Still the session voice on the server: no voice_id is sent.
      expect(mockVoice.mock.calls[0]?.[1]).not.toHaveProperty('voice_id');
      expect(out.join('\n')).not.toMatch(
        /Every beat is already voiced; nothing was sent/,
      );

      // The cache now holds the new voice's beat: a rerun sends nothing.
      mockVoice.mockClear();
      const third = ctx();
      await proofHandler.voice.call(third, { dir });
      expect(third.process.exitCode).toBe(0);
      expect(mockVoice).not.toHaveBeenCalled();
    });

    it('a second session without --voice voices its beats again instead of reusing the earlier session audio', async () => {
      // [issue:internal] F-004: without --voice the server resolves the
      // voice per beat (the person's preference or the workspace default),
      // so voice_id is null in both sessions; the preference may have changed
      // in between. The cache must never carry audio across sessions then.
      const FIRST = '01a10000-0000-7000-8000-0000000000e1';
      const SECOND = '01a10000-0000-7000-8000-0000000000e2';
      await startWith({}, { id: FIRST, voice_id: null });
      writeScript(['One beat.']);
      await approveScript();
      mockVoice.mockResolvedValue(voicedBeat(0));
      const first = ctx();
      await proofHandler.voice.call(first, { dir });
      expect(first.process.exitCode).toBe(0);
      expect(mockVoice).toHaveBeenCalledTimes(1);
      expect(mockVoice.mock.calls[0]?.[0]).toBe(FIRST);

      // Same directory, same script, a new session with no voice of its own.
      await startWith({}, { id: SECOND, voice_id: null });
      expect(savedSession().voice_id).toBeNull();
      await approveScript();
      mockVoice.mockClear();
      const second = ctx();
      await proofHandler.voice.call(second, { dir });

      expect(second.process.exitCode).toBe(0);
      expect(mockVoice).toHaveBeenCalledTimes(1);
      expect(mockVoice.mock.calls[0]?.[0]).toBe(SECOND);
      expect(mockVoice.mock.calls[0]?.[1]).toMatchObject({
        beat_index: 0,
        text: 'One beat.',
      });
      expect(mockVoice.mock.calls[0]?.[1]).not.toHaveProperty('voice_id');

      // Within that session the cache still holds: a rerun sends nothing.
      mockVoice.mockClear();
      const third = ctx();
      await proofHandler.voice.call(third, { dir });
      expect(third.process.exitCode).toBe(0);
      expect(mockVoice).not.toHaveBeenCalled();
    });

    it('voice without --voice sends no voice_id, so the server uses the session voice', async () => {
      await startWith({ voice: VOICE }, { voice_id: VOICE });
      writeScript(['One beat.']);
      await approveScript();
      mockVoice.mockResolvedValue(voicedBeat(0));

      const c = ctx();
      await proofHandler.voice.call(c, { dir });

      expect(c.process.exitCode).toBe(0);
      expect(mockVoice).toHaveBeenCalledTimes(1);
      expect(mockVoice.mock.calls[0]?.[1]).not.toHaveProperty('voice_id');
    });
  });
});

/**
 * The terminal command (internal): a fresh password per recording, never
 * printed. The client's prompt, the agent tool and the help page give the
 * same command; they share no package all of them may import.
 */
describe('the browser terminal command (internal)', () => {
  const repo = join(import.meta.dirname, '../../../../..');
  const COMMAND =
    '(umask 077; set -o noclobber; p=$(openssl rand -hex 16) && echo "$p" > ~/.levr-ttyd) && { ttyd -d 3 -W -O -m 1 -c "levr:$(cat ~/.levr-ttyd)" -i 127.0.0.1 -p 7681 bash; rm -f ~/.levr-ttyd; }';

  it.each([
    'packages/cli/src/commands/proof/proofHandler.ts',
    'apps/client/app/elements/IssueProof/captureProofPrompt.ts',
    'apps/backender/src/tool/issue-proof.tool.ts',
    'packages/help-content/docs/issues/record-a-proof-video.mdx',
  ])('%s gives exactly this command', (file) => {
    const text = readFileSync(join(repo, file), 'utf8');
    expect(text).toContain(COMMAND);
    expect(text.split('ttyd -').length - 1).toBe(1);
  });

  // Pasted into bash or zsh, or run by an agent's shell (internal F-030).
  // bash always runs. zsh runs wherever it is installed (every Mac, so the
  // pre-push hook); CI's Linux lanes may not have it, and installing it on
  // every unit lane would cost every run for this one case (internal), so
  // a missing zsh is a named skip, never a silent one.
  const runInShell = (shell: string) => {
    let home: string;
    let bin: string;
    beforeEach(() => {
      home = mkdtempSync(join(tmpdir(), 'levr-ttyd-home-'));
      bin = join(home, 'bin');
      mkdirSync(bin);
      // Stands in for ttyd: records its arguments and the password file.
      writeFileSync(
        join(bin, 'ttyd'),
        '#!/bin/sh\nprintf "%s\\n" "$@" > ~/args\nls -l ~/.levr-ttyd > ~/mode\n',
        { mode: 0o755 },
      );
    });
    afterEach(() => rmSync(home, { recursive: true, force: true }));
    const run = (path: string) =>
      spawnSync(shell, ['-c', COMMAND], {
        env: { HOME: home, PATH: path },
        encoding: 'utf8',
      });

    it('starts ttyd with a fresh private password and prints nothing', () => {
      const passwords = [1, 2].map(() => {
        const r = run(`${bin}:${process.env['PATH']}`);
        expect(r.stdout + r.stderr).toBe('');
        expect(readFileSync(join(home, 'mode'), 'utf8')).toMatch(/^-rw-------/);
        expect(existsSync(join(home, '.levr-ttyd'))).toBe(false);
        const args = readFileSync(join(home, 'args'), 'utf8').split('\n');
        return args[args.indexOf('-c') + 1];
      });
      for (const p of passwords) expect(p).toMatch(/^levr:[0-9a-f]{32}$/);
      expect(passwords[0]).not.toBe(passwords[1]);
    });

    it('does not start ttyd when no password can be made', () => {
      writeFileSync(join(bin, 'openssl'), '#!/bin/sh\nexit 1\n', {
        mode: 0o755,
      });
      run(`${bin}:${process.env['PATH']}`);
      expect(existsSync(join(home, 'args'))).toBe(false);
      // No empty file is left to block the next start.
      expect(existsSync(join(home, '.levr-ttyd'))).toBe(false);
    });

    // internal: while one terminal runs, a second start must not delete the
    // first one's password file.
    it("a second start leaves the first one's password file alone", () => {
      const file = join(home, '.levr-ttyd');
      writeFileSync(file, 'first\n', { mode: 0o600 });
      const r = run(`${bin}:${process.env['PATH']}`);
      expect(r.status).not.toBe(0);
      expect(existsSync(join(home, 'args'))).toBe(false);
      expect(readFileSync(file, 'utf8')).toBe('first\n');
    });
  };
  describe.skipIf(process.platform === 'win32')('run in /bin/bash', () =>
    runInShell('/bin/bash'),
  );
  const hasZsh = existsSync('/bin/zsh');
  if (!hasZsh && process.env['CI']) {
    console.warn(
      'proofHandler.test.ts: zsh not installed here, so the terminal command runs in bash only',
    );
  }
  describe.skipIf(process.platform === 'win32' || !hasZsh)(
    hasZsh
      ? 'run in /bin/zsh'
      : 'run in /bin/zsh (skipped: zsh not installed here)',
    () => runInShell('/bin/zsh'),
  );
});
