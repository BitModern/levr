import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { LocalContext } from '../context.js';

vi.mock('@levr-one/sdk', () => ({
  transferSessionApplyBatchV1: vi.fn(),
  transferSessionCompleteV1: vi.fn(),
  transferSessionMappingProposalsV1: vi.fn(),
  transferSessionOpenV1: vi.fn(),
  transferSessionStatusV1: vi.fn(),
}));

import {
  transferSessionApplyBatchV1,
  transferSessionOpenV1,
  transferSessionStatusV1,
} from '@levr-one/sdk';
import {
  BATCH_RETRY_BASE_MS,
  MAX_BATCH_RETRIES,
  MAX_VENDOR_RECONFIRMS,
  getSession,
  isRetryable,
  openSession,
  printSessionError,
  sendBatch,
} from './session-client.js';
import { TransferApiError } from './transfer-api.js';

const apply = vi.mocked(transferSessionApplyBatchV1);
const SESSION = '01a10000-0000-7000-8000-0000000000a1';
const ROWS = [{ name: 'a' }, { name: 'b' }];

function ok(data: unknown) {
  return { data, error: undefined, response: { status: 200 } } as never;
}
function refused(status: number, body: unknown) {
  return { data: undefined, error: body, response: { status } } as never;
}
const applied = (seq: number) =>
  ok({ seq, results: [], totals: { created: 2 } });

function sentBodies(): Array<Record<string, unknown>> {
  return apply.mock.calls.map(
    ([options]) => (options as { body: Record<string, unknown> }).body,
  );
}

function ctx() {
  const errors: string[] = [];
  const lines: string[] = [];
  const c = {
    process: { exitCode: 0 },
    logger: {
      error: (m: string) => errors.push(m),
      info: (m: string) => lines.push(m),
      warning: vi.fn(),
      success: vi.fn(),
      debug: vi.fn(),
    },
  } as unknown as LocalContext;
  return { c, errors, lines };
}

describe('session client (internal D8, DD22)', () => {
  const sleep = vi.fn((_ms: number) => Promise.resolve());

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('sends { seq, rows, commit } to the batch route', async () => {
    apply.mockResolvedValueOnce(applied(4));
    const res = await sendBatch('test', SESSION, {
      seq: 4,
      rows: ROWS,
      commit: true,
    });
    expect(res.seq).toBe(4);
    expect(apply).toHaveBeenCalledTimes(1);
    const [options] = apply.mock.calls[0]!;
    expect(options).toMatchObject({
      path: { entity: 'test', id: SESSION },
      body: { seq: 4, rows: ROWS, commit: true },
    });
  });

  it('sends last: true only on the final batch, and keeps it on a re-send (F-005)', async () => {
    apply
      .mockResolvedValueOnce(
        refused(409, { error_code: 'BATCH_IN_PROGRESS', message: 'busy' }),
      )
      .mockResolvedValueOnce(applied(5));
    await sendBatch(
      'test',
      SESSION,
      { seq: 5, rows: ROWS, commit: true, last: true },
      { sleep },
    );
    expect(sentBodies()).toEqual([
      { seq: 5, rows: ROWS, commit: true, last: true },
      { seq: 5, rows: ROWS, commit: true, last: true },
    ]);
    apply.mockClear();
    apply.mockResolvedValueOnce(applied(6));
    await sendBatch('test', SESSION, { seq: 6, rows: ROWS, commit: true });
    expect(sentBodies()[0]).not.toHaveProperty('last');
  });

  it.each([
    ['a network error', () => Promise.reject(new TypeError('fetch failed'))],
    ['a 502', () => Promise.resolve(refused(502, { message: 'bad gateway' }))],
    [
      '409 BATCH_IN_PROGRESS',
      () =>
        Promise.resolve(
          refused(409, { error_code: 'BATCH_IN_PROGRESS', message: 'busy' }),
        ),
    ],
    [
      '409 IMPORT_IN_PROGRESS',
      () =>
        Promise.resolve(
          refused(409, { error_code: 'IMPORT_IN_PROGRESS', message: 'busy' }),
        ),
    ],
  ])('re-sends the SAME seq after %s, with backoff', async (_label, fail) => {
    apply
      .mockImplementationOnce(fail as never)
      .mockImplementationOnce(fail as never)
      .mockResolvedValueOnce(applied(7));
    const res = await sendBatch(
      'issue',
      SESSION,
      { seq: 7, rows: ROWS, commit: true },
      { sleep },
    );
    expect(res.seq).toBe(7);
    expect(sentBodies().map((b) => b['seq'])).toEqual([7, 7, 7]);
    expect(sentBodies().every((b) => b['rows'] === ROWS)).toBe(true);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([
      BATCH_RETRY_BASE_MS,
      BATCH_RETRY_BASE_MS * 2,
    ]);
  });

  it(`gives up after ${MAX_BATCH_RETRIES} re-sends`, async () => {
    apply.mockResolvedValue(refused(503, { message: 'down' }));
    await expect(
      sendBatch(
        'test',
        SESSION,
        { seq: 1, rows: ROWS, commit: true },
        { sleep },
      ),
    ).rejects.toMatchObject({ status: 503 });
    expect(apply).toHaveBeenCalledTimes(MAX_BATCH_RETRIES + 1);
    expect(sentBodies().every((b) => b['seq'] === 1)).toBe(true);
  });

  it.each([
    [400, 'BAD_REQUEST'],
    [404, 'SESSION_NOT_FOUND'],
    [409, 'SEQ_CONFLICT'],
    [409, 'SEQ_OUT_OF_ORDER'],
    [410, 'SESSION_EXPIRED'],
    [413, 'BATCH_TOO_LARGE'],
  ])('never retries a %s %s', async (status, code) => {
    apply.mockResolvedValueOnce(
      refused(status, { error_code: code, message: `no: ${code}` }),
    );
    await expect(
      sendBatch(
        'test',
        SESSION,
        { seq: 2, rows: ROWS, commit: true },
        { sleep },
      ),
    ).rejects.toMatchObject({ status, code });
    expect(apply).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('a Google 503 is terminal, not retried', async () => {
    apply.mockResolvedValueOnce(
      refused(503, { code: 'GOOGLE_UNAVAILABLE', message: 'g' }),
    );
    await expect(
      sendBatch(
        'test',
        SESSION,
        { seq: 1, rows: ROWS, commit: true },
        { sleep },
      ),
    ).rejects.toBeInstanceOf(TransferApiError);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  describe('VENDOR_WRITES_CHANGED (R4-16)', () => {
    const changed = refused(422, {
      error_code: 'VENDOR_WRITES_CHANGED',
      message: 'more',
      estimate: { jira: 12, github: 3 },
      confirmed: { jira: 10 },
    });

    it('re-sends the same seq with confirm_vendor_writes when confirmed', async () => {
      apply.mockResolvedValueOnce(changed).mockResolvedValueOnce(applied(5));
      const confirm = vi.fn(() => Promise.resolve(true));
      await sendBatch(
        'issue',
        SESSION,
        { seq: 5, rows: ROWS, commit: true },
        { confirmVendorWrites: confirm, sleep },
      );
      expect(confirm).toHaveBeenCalledWith(
        { jira: 12, github: 3 },
        'VENDOR_WRITES_CHANGED',
      );
      expect(sentBodies()).toEqual([
        { seq: 5, rows: ROWS, commit: true },
        {
          seq: 5,
          rows: ROWS,
          commit: true,
          confirm_vendor_writes: { jira: 12, github: 3 },
        },
      ]);
    });

    it('stops without a re-send when not confirmed (non-interactive, no flag)', async () => {
      apply.mockResolvedValueOnce(changed);
      const confirm = vi.fn(() => Promise.resolve(false));
      await expect(
        sendBatch(
          'issue',
          SESSION,
          { seq: 5, rows: ROWS, commit: true },
          { confirmVendorWrites: confirm, sleep },
        ),
      ).rejects.toMatchObject({ code: 'VENDOR_WRITES_CHANGED' });
      expect(apply).toHaveBeenCalledTimes(1);
    });

    it('stops when there is no confirmer at all', async () => {
      apply.mockResolvedValueOnce(changed);
      await expect(
        sendBatch('issue', SESSION, { seq: 5, rows: ROWS, commit: true }),
      ).rejects.toMatchObject({ code: 'VENDOR_WRITES_CHANGED' });
      expect(apply).toHaveBeenCalledTimes(1);
    });

    it('does not loop when the same estimate is refused again', async () => {
      apply.mockResolvedValue(changed);
      const confirm = vi.fn(() => Promise.resolve(true));
      await expect(
        sendBatch(
          'issue',
          SESSION,
          { seq: 5, rows: ROWS, commit: true },
          { confirmVendorWrites: confirm, sleep },
        ),
      ).rejects.toMatchObject({ code: 'VENDOR_WRITES_CHANGED' });
      expect(apply).toHaveBeenCalledTimes(2);
    });

    it('caps re-confirmations when the estimate changes on every re-send (F-063)', async () => {
      let n = 0;
      apply.mockImplementation(() => {
        n += 1;
        return Promise.resolve(
          refused(422, {
            error_code: 'VENDOR_WRITES_CHANGED',
            message: 'more',
            estimate: { jira: 10 + n },
          }),
        );
      });
      const confirm = vi.fn(() => Promise.resolve(true));
      await expect(
        sendBatch(
          'issue',
          SESSION,
          { seq: 5, rows: ROWS, commit: true },
          { confirmVendorWrites: confirm, sleep },
        ),
      ).rejects.toMatchObject({ code: 'VENDOR_WRITES_CHANGED' });
      expect(confirm).toHaveBeenCalledTimes(MAX_VENDOR_RECONFIRMS);
      expect(apply).toHaveBeenCalledTimes(MAX_VENDOR_RECONFIRMS + 1);
    });

    it('treats a re-ordered estimate as the same one (F-063)', async () => {
      apply
        .mockResolvedValueOnce(
          refused(422, {
            error_code: 'VENDOR_WRITES_CHANGED',
            estimate: { jira: 12, github: 3 },
          }),
        )
        .mockResolvedValueOnce(
          refused(422, {
            error_code: 'VENDOR_WRITES_CHANGED',
            estimate: { github: 3, jira: 12 },
          }),
        );
      const confirm = vi.fn(() => Promise.resolve(true));
      await expect(
        sendBatch(
          'issue',
          SESSION,
          { seq: 5, rows: ROWS, commit: true },
          { confirmVendorWrites: confirm, sleep },
        ),
      ).rejects.toMatchObject({ code: 'VENDOR_WRITES_CHANGED' });
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(apply).toHaveBeenCalledTimes(2);
    });
  });

  it('isRetryable: network, 5xx and the in-progress 409s only', () => {
    const e = (status: number, code: string | null) =>
      new TransferApiError(status, code, 'm', { error_code: code });
    expect(isRetryable(e(0, 'NETWORK_ERROR'))).toBe(true);
    expect(isRetryable(e(500, null))).toBe(true);
    expect(isRetryable(e(409, 'BATCH_IN_PROGRESS'))).toBe(true);
    expect(isRetryable(e(409, 'IMPORT_IN_PROGRESS'))).toBe(true);
    expect(isRetryable(e(409, 'SEQ_CONFLICT'))).toBe(false);
    expect(isRetryable(e(422, 'VENDOR_WRITES_CHANGED'))).toBe(false);
    expect(isRetryable(e(429, null))).toBe(false);
  });

  it('openSession and getSession call the session routes', async () => {
    vi.mocked(transferSessionOpenV1).mockResolvedValueOnce(
      ok({ session_id: SESSION, expires_at: 'x' }),
    );
    vi.mocked(transferSessionStatusV1).mockResolvedValueOnce(
      ok({
        session_id: SESSION,
        next_seq: 3,
        rows_applied: 1000,
        source_sha256: 'a'.repeat(64),
      }),
    );
    const opened = await openSession('data_set', {
      mapping: { key: 'key' },
      options: { data_set_name: 'Matrix', key_column: 'key' },
      dry_run: true,
      format: 'csv',
      source_sha256: 'a'.repeat(64),
      batch_size: 500,
    });
    expect(opened.session_id).toBe(SESSION);
    expect(vi.mocked(transferSessionOpenV1).mock.calls[0]![0]).toMatchObject({
      path: { entity: 'data_set' },
      body: { dry_run: true, options: { data_set_name: 'Matrix' } },
    });
    const status = await getSession('data_set', SESSION);
    expect(status).toMatchObject({ next_seq: 3, rows_applied: 1000 });
  });

  describe('printSessionError', () => {
    const resume = {
      sessionId: SESSION,
      command: 'levr import f.csv --entity test',
    };

    it('SEQ_CONFLICT prints the server message and the resume command, exit 1', () => {
      const { c, errors, lines } = ctx();
      printSessionError(
        c,
        new TransferApiError(409, 'SEQ_CONFLICT', 'seq 3 differs', {
          error_code: 'SEQ_CONFLICT',
          last_seq: 3,
        }),
        resume,
      );
      expect(errors).toEqual(['SEQ_CONFLICT: seq 3 differs']);
      expect(lines.join('\n')).toContain(`--resume ${SESSION}`);
      expect(c.process.exitCode).toBe(1);
    });

    it('SESSION_EXPIRED says to re-run and never suggests --resume, exit 1', () => {
      const { c, errors, lines } = ctx();
      printSessionError(
        c,
        new TransferApiError(410, 'SESSION_EXPIRED', 'expired', {
          error_code: 'SESSION_EXPIRED',
        }),
        resume,
      );
      expect(errors.join('\n')).toContain(
        'the session expired; re-run the import',
      );
      expect([...errors, ...lines].join('\n')).not.toContain('--resume');
      expect(c.process.exitCode).toBe(1);
    });

    it('VENDOR_WRITES_CHANGED prints the new estimate and the resume command', () => {
      const { c, lines } = ctx();
      printSessionError(
        c,
        new TransferApiError(422, 'VENDOR_WRITES_CHANGED', 'more', {
          error_code: 'VENDOR_WRITES_CHANGED',
          estimate: { jira: 4 },
        }),
        resume,
      );
      expect(lines.join('\n')).toContain('jira 4');
      expect(lines.join('\n')).toContain('--resume');
      expect(c.process.exitCode).toBe(1);
    });

    it('a Google body goes through printGoogleError', () => {
      const { c, errors, lines } = ctx();
      printSessionError(
        c,
        new TransferApiError(422, 'GOOGLE_NOT_CONNECTED', 'connect', {
          code: 'GOOGLE_NOT_CONNECTED',
          message: 'connect',
          connect_url: 'https://ai.levr.one/settings/google-sheets',
        }),
        resume,
      );
      expect(errors[0]).toContain('GOOGLE_NOT_CONNECTED');
      expect(lines.join('\n')).toContain('levr google connect');
      expect(c.process.exitCode).toBe(1);
    });
  });
});
