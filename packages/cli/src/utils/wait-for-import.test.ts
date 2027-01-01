import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./sdk-client.js', () => ({ getImport: vi.fn() }));

import { getImport } from './sdk-client.js';
import { isTerminalStatus, waitForImport } from './wait-for-import.js';
import type { WaitOutcome } from './wait-for-import.js';

const JOB = 'job-1';
const mockGetImport = vi.mocked(getImport);
type Read = Awaited<ReturnType<typeof getImport>>;

const running: Read = { status: 200, data: { id: JOB, status: 'processing' } };
const completed: Read = { status: 200, data: { id: JOB, status: 'completed' } };

/** When each read was made, in ms since the wait began. */
let readAt: number[];
let start: number;

/** The server's answer to a read made `atMs` after the wait began. */
function server(
  answer: (atMs: number, signal: AbortSignal) => Read | Promise<Read>,
): void {
  mockGetImport.mockImplementation(async (_id, _includeResults, signal) => {
    const atMs = Date.now() - start;
    readAt.push(atMs);
    return answer(atMs, signal);
  });
}

/** Wait `seconds` under the fake clock; also says when the wait ended. */
async function wait(
  seconds: number,
  renewLogin?: () => Promise<void>,
): Promise<{ outcome: WaitOutcome | Error; endedAt: number }> {
  let endedAt = -1;
  const outcome = waitForImport(JOB, {
    includeResults: false,
    deadline: start + seconds * 1000,
    renewLogin,
  })
    .catch((err: unknown) => err as Error)
    .finally(() => {
      endedAt = Date.now() - start;
    });
  await vi.advanceTimersByTimeAsync((seconds + 60) * 1000);
  return { outcome: await outcome, endedAt };
}

describe('waitForImport', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    start = Date.now();
    readAt = [];
    mockGetImport.mockReset();
  });

  afterEach(() => {
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });

  it('returns the job when it ends', async () => {
    server((atMs) => (atMs >= 10_000 ? completed : running));
    const { outcome, endedAt } = await wait(60);

    expect(outcome).toEqual({ ended: true, job: completed.data });
    expect(endedAt).toBeLessThan(15_000);
  });

  it('waits 2 s between reads at first and 5 s at most', async () => {
    server(() => running);
    await wait(120);

    const gaps = readAt.slice(1).map((at, i) => at - readAt[i]!);
    expect(gaps[0]).toBe(2_000);
    expect(Math.max(...gaps)).toBe(5_000);
    expect(gaps).toEqual([...gaps].sort((a, b) => a - b));
  });

  it.each([1, 7, 30, 3600])(
    'still running at a %i s deadline ends there, not before or after',
    async (seconds) => {
      server(() => running);
      const { outcome, endedAt } = await wait(seconds);

      expect(outcome).toEqual({ ended: false, lastError: undefined });
      expect(endedAt).toBe(seconds * 1000);
    },
  );

  it('retries 5xx until the deadline', async () => {
    server(() => ({ status: 503, error: {} }));
    const { outcome, endedAt } = await wait(30);

    expect(outcome).toEqual({ ended: false, lastError: 'HTTP 503' });
    expect(endedAt).toBe(30_000);
    expect(readAt.length).toBeGreaterThan(3);
  });

  it.each([
    ['a 503', () => ({ status: 503, error: {} })],
    ['a 429', () => ({ status: 429, error: {} })],
    ['a network error', () => Promise.reject(new TypeError('fetch failed'))],
  ])('reads the job again after %s', async (_name, fail) => {
    server((atMs) => (atMs < 5_000 ? fail() : completed));
    const { outcome } = await wait(30);
    expect(outcome).toEqual({ ended: true, job: completed.data });
  });

  it('forgets an error once a later read works', async () => {
    server((atMs) => (atMs === 0 ? { status: 502, error: {} } : running));
    const { outcome } = await wait(30);
    expect(outcome).toEqual({ ended: false, lastError: undefined });
  });

  it.each([
    ['a page', '<html></html>' as unknown as Read['data']],
    ['an empty object', {}],
    ['nothing', undefined],
  ])('says so when a 200 holds %s instead of a job', async (_name, data) => {
    server(() => ({ status: 200, data }));
    const { outcome } = await wait(30);
    expect(outcome).toEqual({
      ended: false,
      lastError: 'the reply was not an import job',
    });
  });

  it.each([400, 401, 403, 404])('fails at once on a %i', async (status) => {
    server(() => ({ status, error: {} }));
    const { outcome, endedAt } = await wait(30);

    expect(outcome).toBeInstanceOf(Error);
    expect((outcome as Error).message).toContain(JOB);
    expect(readAt).toEqual([0]);
    expect(endedAt).toBe(0);
  });

  const hang = (signal: AbortSignal) =>
    new Promise<Read>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('aborted')));
    });

  it('ends at the deadline when a read hangs', async () => {
    server((_atMs, signal) => hang(signal));
    const { outcome, endedAt } = await wait(20);

    expect(outcome).toEqual({
      ended: false,
      lastError: 'the request timed out',
    });
    expect(endedAt).toBe(20_000);
  });

  // Reads are made at 0, 2, 4.5, 7.6 and 11.5 s, then every 5 s.
  it('does not count a read that the deadline cut short as failed', async () => {
    server((atMs, signal) => (atMs > 11_000 ? hang(signal) : running));
    const { outcome, endedAt } = await wait(13);

    expect(readAt.length).toBe(5);
    expect(outcome).toEqual({ ended: false, lastError: undefined });
    expect(endedAt).toBe(13_000);
  });

  it('counts a read that failed just before the deadline', async () => {
    server((atMs) =>
      atMs > 11_000 ? Promise.reject(new TypeError('fetch failed')) : running,
    );
    const { outcome } = await wait(13);
    expect(outcome).toEqual({ ended: false, lastError: 'fetch failed' });
  });

  it('counts a read that went unanswered for 5 s before the deadline', async () => {
    server((atMs, signal) => (atMs > 11_000 ? hang(signal) : running));
    const { outcome } = await wait(18);
    expect(outcome).toEqual({
      ended: false,
      lastError: 'the request timed out',
    });
  });

  it('keeps an earlier failure when the deadline cuts the last read short', async () => {
    server((atMs, signal) =>
      atMs > 11_000 ? hang(signal) : { status: 503, error: {} },
    );
    const { outcome } = await wait(13);
    expect(outcome).toEqual({ ended: false, lastError: 'HTTP 503' });
  });

  it('counts the only read, however short the wait', async () => {
    server((_atMs, signal) => hang(signal));
    const { outcome } = await wait(1);
    expect(outcome).toEqual({
      ended: false,
      lastError: 'the request timed out',
    });
  });

  it('gives up on one hung read and tries again', async () => {
    server((atMs, signal) => (atMs === 0 ? hang(signal) : completed));
    const { outcome, endedAt } = await wait(300);

    expect(outcome).toEqual({ ended: true, job: completed.data });
    expect(endedAt).toBeLessThan(60_000);
  });

  it('renews the login before every read', async () => {
    let login = 0;
    const loginAtRead: number[] = [];
    server((atMs) => {
      loginAtRead.push(login);
      return atMs >= 5_000 ? completed : running;
    });
    await wait(30, () => {
      login++;
      return Promise.resolve();
    });
    expect(loginAtRead).toEqual([1, 2, 3, 4]);
  });

  it('reads with the current login when a renewal fails', async () => {
    server((atMs) => (atMs >= 5_000 ? completed : running));
    const { outcome } = await wait(30, () =>
      Promise.reject(new Error('Token refresh failed')),
    );
    expect(outcome).toEqual({ ended: true, job: completed.data });
  });

  it('reads with the current login when a renewal is stuck', async () => {
    server(() => completed);
    const { outcome, endedAt } = await wait(60, () => new Promise(() => {}));
    expect(outcome).toEqual({ ended: true, job: completed.data });
    expect(endedAt).toBe(10_000);
  });

  it('starts no renewal that could outlast the deadline', async () => {
    server(() => running);
    const renewedAt: number[] = [];
    const { endedAt } = await wait(60, () => {
      renewedAt.push(Date.now() - start);
      return Promise.resolve();
    });

    expect(endedAt).toBe(60_000);
    // A renewal request can take 20 s.
    expect(Math.max(...renewedAt)).toBeLessThanOrEqual(40_000);
    expect(readAt.filter((at) => at <= 40_000)).toEqual(renewedAt);
    expect(Math.max(...readAt)).toBeGreaterThan(50_000);
  });

  it('reads nothing when the deadline has passed already', async () => {
    server(() => completed);
    const { outcome } = await wait(0);
    expect(outcome).toEqual({ ended: false, lastError: undefined });
    expect(readAt).toEqual([]);
  });

  it('ends as still running when the clock stands still', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const now = vi.spyOn(Date, 'now').mockReturnValue(start);
    try {
      server(() => running);
      const pending = waitForImport(JOB, {
        includeResults: false,
        deadline: start + 10_000,
      });
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
      expect(await pending).toEqual({ ended: false, lastError: undefined });
    } finally {
      now.mockRestore();
    }
  });
});

describe('isTerminalStatus', () => {
  it.each(['completed', 'completed_with_warnings', 'failed'])(
    '%s has ended',
    (status) => expect(isTerminalStatus(status)).toBe(true),
  );
  it.each([
    'queued',
    'processing',
    'a_new_status',
    'constructor',
    '__proto__',
    undefined,
  ])('%s has not ended', (status) =>
    expect(isTerminalStatus(status)).toBe(false),
  );
});
