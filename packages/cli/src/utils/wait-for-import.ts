import type { ImportResponseDto } from '@levr-one/sdk';
import { REFRESH_TIMEOUT_MS } from '../auth/token-refresh.js';
import { getImport } from './sdk-client.js';
import type { ImportResult } from './sdk-client.js';
import { sleep } from './sleep.js';

const FIRST_DELAY_MS = 2_000;
const MAX_DELAY_MS = 5_000;
const BACKOFF = 1.25;
/** One stuck status read must not use up the whole wait. */
const MAX_REQUEST_MS = 30_000;
/** A stuck login renewal must not hold back the status reads. */
const MAX_RENEW_MS = 10_000;

/**
 * Whether an import job in this status has ended. A status the API adds does
 * not compile until it is classified here.
 */
const HAS_ENDED: Record<ImportResponseDto['status'], boolean> = {
  queued: false,
  processing: false,
  completed: true,
  completed_with_warnings: true,
  failed: true,
};

/** A status this CLI does not know counts as still running. */
export function isTerminalStatus(status: string | undefined): boolean {
  return (
    status !== undefined &&
    // `=== true`, because a name such as "constructor" is found on any object.
    (HAS_ENDED as Record<string, unknown>)[status] === true
  );
}

export type WaitOutcome =
  | { ended: true; job: ImportResult }
  /** `lastError`: why the last status read failed, when it did. */
  | { ended: false; lastError?: string };

/**
 * Read an import job until it ends or `deadline` (epoch ms) passes.
 *
 * A 5xx, a 429 and a network error say nothing about the job, so they are
 * retried until the deadline. Any other error, 401, 403 and 404 among them,
 * would be the same on the next read: it throws at once.
 *
 * `renewLogin` runs before each read, because a wait can outlive a stored
 * login. When it fails or gets stuck, the read goes on with the current login,
 * which is renewed minutes before it expires; one that has really ended gets a
 * 401 there. What to tell the user about a failure is up to the caller. None
 * starts so late that its request could still run after the deadline.
 */
export async function waitForImport(
  jobId: string,
  options: {
    includeResults: boolean;
    deadline: number;
    renewLogin?: () => Promise<void>;
  },
): Promise<WaitOutcome> {
  const { includeResults, deadline, renewLogin } = options;
  // Every read but the last is followed by a sleep of FIRST_DELAY_MS or more,
  // so the deadline always comes first. This ends the loop when the clock does
  // not move forward.
  const MAX_POLLS = Math.ceil((deadline - Date.now()) / FIRST_DELAY_MS) + 1;

  let lastError: string | undefined;
  let delay = FIRST_DELAY_MS;
  for (let polls = 0; polls < MAX_POLLS; polls++) {
    let left = deadline - Date.now();
    if (left <= 0) break;

    if (renewLogin && left >= REFRESH_TIMEOUT_MS) {
      await readWithin(MAX_RENEW_MS, renewLogin);
      left = deadline - Date.now();
    }

    const read = await readWithin(Math.min(left, MAX_REQUEST_MS), (signal) =>
      getImport(jobId, includeResults, signal),
    );
    if ('networkError' in read) {
      // The deadline cut this read short, seconds after the one before it: the
      // server was only slow, and what that one said still stands.
      const cutShort = read.timedOut && polls > 0 && left < MAX_DELAY_MS;
      if (!cutShort) lastError = read.networkError;
    } else if (read.status >= 200 && read.status < 300) {
      if (read.data && isTerminalStatus(read.data.status)) {
        return { ended: true, job: read.data };
      }
      // A proxy can answer 200 with a page of its own: that is not a job.
      lastError =
        typeof read.data?.status === 'string'
          ? undefined
          : 'the reply was not an import job';
    } else if (read.status >= 500 || read.status === 429) {
      lastError = `HTTP ${read.status}`;
    } else {
      throw new Error(
        `Import job ${jobId} was queued, but its status could not be read: ${refusal(read.status)}`,
      );
    }

    const rest = deadline - Date.now();
    if (rest <= 0) break;
    await sleep(Math.min(delay, rest));
    delay = Math.min(delay * BACKOFF, MAX_DELAY_MS);
  }
  return { ended: false, lastError };
}

/**
 * Run one request for at most `ms`: `signal` aborts it then, and one that does
 * not listen is left behind. A failed request is a value.
 */
async function readWithin<T>(
  ms: number,
  read: (signal: AbortSignal) => Promise<T>,
): Promise<T | { networkError: string; timedOut: boolean }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  const aborted = new Promise<never>((_resolve, reject) => {
    controller.signal.addEventListener('abort', () =>
      reject(new Error('aborted')),
    );
  });
  try {
    return await Promise.race([aborted, read(controller.signal)]);
  } catch (err) {
    const timedOut = controller.signal.aborted;
    return {
      timedOut,
      networkError: timedOut
        ? 'the request timed out'
        : err instanceof Error
          ? err.message
          : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

function refusal(status: number): string {
  switch (status) {
    case 401:
      return "authentication failed. Check your token or run 'levr auth login'.";
    case 403:
      return 'permission denied. Check your team access.';
    case 404:
      return 'the job was not found.';
    default:
      return `HTTP ${status}.`;
  }
}
