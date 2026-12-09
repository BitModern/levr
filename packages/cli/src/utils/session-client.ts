/**
 * The import session client (internal D8, DD22): what `levr import` streams a
 * local file through.
 *
 *   POST /v1/import/:entity/mapping-proposals   proposeMapping
 *   POST /v1/import/:entity/sessions            openSession
 *   GET  /v1/import/:entity/sessions/:id        getSession   (--resume reads
 *                                                next_seq, rows_applied and
 *                                                source_sha256 here)
 *   POST /v1/import/:entity/sessions/:id/batches   sendBatch  { seq, rows, commit }
 *   POST /v1/import/:entity/sessions/:id/complete  completeSession
 *
 * Batch retries (audit run 4, E3). A network error, a 5xx, 409
 * BATCH_IN_PROGRESS or 409 IMPORT_IN_PROGRESS re-sends the SAME `seq` up to
 * 3 times with exponential backoff, never a new seq: the server's seq ledger
 * makes a re-sent seq idempotent (the same rows answer from the stored
 * results). Any other 4xx is terminal.
 *
 * Vendor budget (R4-16). 422 VENDOR_WRITES_CHANGED (or _UNCONFIRMED) carries
 * the new cumulative estimate. The caller's `confirmVendorWrites` decides:
 * with `--confirm-vendor-writes` it says yes without asking, interactively it
 * asks, and otherwise it says no. A yes re-sends the same seq with
 * `confirm_vendor_writes` set to that estimate; a no stops the import.
 *
 * Terminal session errors: SEQ_CONFLICT, SEQ_OUT_OF_ORDER and the vendor
 * refusals print the session id for `--resume`; SESSION_EXPIRED (24 h idle)
 * prints "the session expired; re-run the import" and never suggests
 * `--resume`; RESUME_SOURCE_MISMATCH never suggests it either. Each exits 1.
 */
import {
  transferSessionApplyBatchV1,
  transferSessionCompleteV1,
  transferSessionMappingProposalsV1,
  transferSessionOpenV1,
  transferSessionStatusV1,
} from '@levr-one/sdk';
import type {
  TabularImportFileFormat,
  TransferEntity,
} from '@levr/tabular/formats';
import type { LocalContext } from '../context.js';
import { printGoogleError } from '../commands/googleError.js';
import { sleep as defaultSleep } from './sleep.js';
import { TransferApiError, apiErrorOf, unwrap } from './transfer-api.js';
import type { SdkResult } from './transfer-api.js';

/** Re-sends of one seq after the first attempt. */
export const MAX_BATCH_RETRIES = 3;

/**
 * Vendor-estimate confirmations per batch (F-063). A server whose estimate
 * keeps changing would otherwise be re-sent the same seq forever.
 */
export const MAX_VENDOR_RECONFIRMS = 3;

/** The first backoff; each retry doubles it (500 ms, 1 s, 2 s). */
export const BATCH_RETRY_BASE_MS = 500;

/** Codes a re-send of the same seq can clear (E3). */
const RETRYABLE_CODES: ReadonlySet<string> = new Set([
  'BATCH_IN_PROGRESS',
  'IMPORT_IN_PROGRESS',
]);

/** Codes the vendor-write confirmation answers (R4-16). */
const VENDOR_CODES: ReadonlySet<string> = new Set([
  'VENDOR_WRITES_CHANGED',
  'VENDOR_WRITES_UNCONFIRMED',
]);

export type SessionTotals = Record<string, number>;

/** One row result from a batch. */
export interface BatchRowResult {
  row: number;
  action: string;
  matched_by?: string | null;
  key?: string;
  entity_id?: string;
  warnings?: string[];
  codes?: string[];
  changed?: string[];
  error?: string;
}

export interface BatchResponse {
  seq: number;
  results: BatchRowResult[];
  totals: SessionTotals;
}

export interface SessionStatus {
  session_id: string;
  entity: TransferEntity;
  status: string;
  dry_run: boolean;
  last_seq: number;
  /** `last_seq + 1`; `--resume` sends it next (R4-20). */
  next_seq: number;
  /** Rows in applied batches; `--resume` skips exactly this many (R4-07). */
  rows_applied: number;
  /** `--resume` refuses a local file with another digest (R4-07). */
  source_sha256: string | null;
  batch_size: number | null;
  totals: SessionTotals;
  expires_at: string;
  vendor_write_estimate: Record<string, number> | null;
  vendor_writes_used: Record<string, number>;
  /**
   * The mapping the session was opened with, when the server returns it
   * (flat `{ column: target }` or `{ columns: [...] }`). `--resume` reads
   * it to find where tests start (F-224).
   */
  mapping?: Record<string, unknown> | null;
}

export interface MappingProposal {
  column_mapping: Record<string, string | null>;
  value_mapping_proposals: Record<string, unknown>;
  unmapped: string[];
  warnings: string[];
}

/** `POST …/sessions`. */
export interface OpenSessionBody {
  mapping: Record<string, unknown>;
  value_map?: Record<string, unknown> | null;
  options: {
    team_id?: string;
    data_set_id?: string;
    data_set_name?: string;
    match_by_title?: boolean;
    key_column?: string;
    run?: Record<string, unknown>;
    force?: boolean;
    /** The mapping file's import options (internal). */
    multi_value_separator?: string;
    folder_delimiter?: string;
    parent_suite_column?: string;
    new_run_key?: string | number | null;
    /** Duration units by target, e.g. { duration_ms: 's' }. */
    units?: Record<string, 'ms' | 's' | 'min' | 'h'>;
    /** A row whose key is another team's test or issue: skip, share or move. */
    other_team_action?: 'skip' | 'share' | 'move';
  };
  dry_run: boolean;
  dry_run_session_id?: string;
  confirm_vendor_writes?: boolean;
  format: TabularImportFileFormat | 'zip';
  file_name?: string;
  source?: string;
  /** A streaming sha256 of the file, computed before the first batch. */
  source_sha256?: string;
  batch_size?: number;
}

/** Call one SDK operation; a rejected fetch is a network error (status 0). */
async function call(op: () => Promise<SdkResult>): Promise<SdkResult> {
  try {
    return await op();
  } catch (err) {
    throw new TransferApiError(
      0,
      'NETWORK_ERROR',
      err instanceof Error ? err.message : String(err),
      null,
    );
  }
}

export async function proposeMapping(
  entity: TransferEntity,
  headers: string[],
  sampleRows: Record<string, unknown>[],
): Promise<MappingProposal> {
  return unwrap(
    await call(() =>
      transferSessionMappingProposalsV1({
        path: { entity },
        body: { headers, sample_rows: sampleRows.slice(0, 50) },
        requestValidator: undefined,
      }),
    ),
  );
}

export async function openSession(
  entity: TransferEntity,
  body: OpenSessionBody,
): Promise<{ session_id: string; expires_at: string }> {
  return unwrap(
    await call(() =>
      transferSessionOpenV1({
        path: { entity },
        body,
        requestValidator: undefined,
      }),
    ),
  );
}

export async function getSession(
  entity: TransferEntity,
  sessionId: string,
): Promise<SessionStatus> {
  return unwrap(
    await call(() =>
      transferSessionStatusV1({ path: { entity, id: sessionId } }),
    ),
  );
}

/** What completing a session answers. */
export interface CompletedSession {
  status: string;
  totals: SessionTotals;
  retained_until: string;
  /**
   * The in-app import log (F-055), built by the server from its web app URL
   * and the workspace; null or absent when the server cannot build it.
   */
  log_url?: string | null;
}

export async function completeSession(
  entity: TransferEntity,
  sessionId: string,
): Promise<CompletedSession> {
  return unwrap(
    await call(() =>
      transferSessionCompleteV1({
        path: { entity, id: sessionId },
        body: {},
        requestValidator: undefined,
      }),
    ),
  );
}

export interface SendBatchOptions {
  /**
   * Asked on 422 VENDOR_WRITES_CHANGED / _UNCONFIRMED with the new estimate.
   * true re-sends the same seq with `confirm_vendor_writes` set to it.
   */
  confirmVendorWrites?: (
    estimate: Record<string, number>,
    code: string,
  ) => Promise<boolean>;
  /** Test seam for the backoff. */
  sleep?: (ms: number) => Promise<void>;
  /** Told before each re-send of the same seq. */
  onRetry?: (attempt: number, error: TransferApiError) => void;
}

/** Network errors, 5xx (except a Google 503) and the in-progress 409s. */
export function isRetryable(error: TransferApiError): boolean {
  if (error.google) return false;
  if (error.status === 0 || error.status >= 500) return true;
  return error.status === 409 && RETRYABLE_CODES.has(error.code ?? '');
}

/** Two estimates are the same whatever their key order (F-063). */
export function sameEstimate(
  a: Record<string, number>,
  b: Record<string, number>,
): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if ((a[key] ?? 0) !== (b[key] ?? 0)) return false;
  }
  return true;
}

function estimateOf(error: TransferApiError): Record<string, number> {
  const raw = error.detail('estimate');
  const out: Record<string, number> = {};
  if (raw !== null && typeof raw === 'object') {
    for (const [vendor, n] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof n === 'number' && Number.isFinite(n)) out[vendor] = n;
    }
  }
  return out;
}

/**
 * Apply one batch. Re-sends the SAME seq on a retryable failure (at most
 * MAX_BATCH_RETRIES times, backing off 500 ms, 1 s, 2 s) and after a confirmed
 * vendor estimate (at most MAX_VENDOR_RECONFIRMS times); throws `TransferApiError` on anything terminal.
 */
export async function sendBatch(
  entity: TransferEntity,
  sessionId: string,
  batch: {
    seq: number;
    rows: Record<string, unknown>[];
    commit: boolean;
    confirm_vendor_writes?: Record<string, number>;
    /** The session's final batch (F-005): its last test is planned whole. */
    last?: boolean;
  },
  options: SendBatchOptions = {},
): Promise<BatchResponse> {
  const sleep = options.sleep ?? defaultSleep;
  let confirm = batch.confirm_vendor_writes;
  let retries = 0;
  let reconfirms = 0;
  for (;;) {
    const body = {
      seq: batch.seq,
      rows: batch.rows,
      commit: batch.commit,
      ...(confirm ? { confirm_vendor_writes: confirm } : {}),
      ...(batch.last === true ? { last: true } : {}),
    };
    let result: SdkResult;
    try {
      result = await call(() =>
        transferSessionApplyBatchV1({
          path: { entity, id: sessionId },
          body,
          requestValidator: undefined,
        }),
      );
      const status = result.response?.status ?? 0;
      if (result.error !== undefined || status < 200 || status >= 300) {
        throw apiErrorOf(status, result.error);
      }
      return result.data as BatchResponse;
    } catch (err) {
      if (!(err instanceof TransferApiError)) throw err;
      if (VENDOR_CODES.has(err.code ?? '') && options.confirmVendorWrites) {
        const estimate = estimateOf(err);
        const already =
          confirm !== undefined && sameEstimate(confirm, estimate);
        if (
          !already &&
          reconfirms < MAX_VENDOR_RECONFIRMS &&
          (await options.confirmVendorWrites(estimate, err.code ?? ''))
        ) {
          reconfirms += 1;
          confirm = estimate;
          continue;
        }
        throw err;
      }
      if (isRetryable(err) && retries < MAX_BATCH_RETRIES) {
        retries += 1;
        options.onRetry?.(retries, err);
        await sleep(BATCH_RETRY_BASE_MS * 2 ** (retries - 1));
        continue;
      }
      throw err;
    }
  }
}

/** Codes after which `--resume` cannot help. */
const NOT_RESUMABLE: ReadonlySet<string> = new Set([
  'SESSION_EXPIRED',
  'RESUME_SOURCE_MISMATCH',
  'SESSION_NOT_FOUND',
]);

/**
 * Print a session failure and exit 1. The server's code and message come
 * first; a Google body goes through `printGoogleError`; the resume hint is
 * printed only when `--resume` can continue the session.
 */
export function printSessionError(
  ctx: Pick<LocalContext, 'logger' | 'process'>,
  error: unknown,
  resume?: { sessionId: string; command: string },
): void {
  if (error instanceof TransferApiError && error.google) {
    printGoogleError(error.google, ctx);
    return;
  }
  if (!(error instanceof TransferApiError)) {
    ctx.logger.error(error instanceof Error ? error.message : String(error));
    ctx.process.exitCode = 1;
    return;
  }
  const code = error.code ?? `HTTP_${error.status}`;
  if (code === 'SESSION_EXPIRED') {
    ctx.logger.error(
      'SESSION_EXPIRED: the session expired; re-run the import.',
    );
    ctx.process.exitCode = 1;
    return;
  }
  ctx.logger.error(`${code}: ${error.message}`);
  if (VENDOR_CODES.has(code)) {
    const estimate = estimateOf(error);
    ctx.logger.info(
      `Linked-item writes now estimated: ${formatCounts(estimate)}. Re-run with --confirm-vendor-writes to accept them.`,
    );
  }
  const lastSeq = error.detail('last_seq');
  if (typeof lastSeq === 'number') {
    ctx.logger.info(`The server has applied batches up to seq ${lastSeq}.`);
  }
  if (resume && !NOT_RESUMABLE.has(code)) {
    ctx.logger.info(
      `Session ${resume.sessionId}. Continue it with: ${resume.command} --resume ${resume.sessionId}`,
    );
  }
  ctx.process.exitCode = 1;
}

/** `jira 12, github 3`, or `none`. */
export function formatCounts(counts: Record<string, number>): string {
  const parts = Object.entries(counts)
    .filter(([, n]) => n > 0)
    .map(([vendor, n]) => `${vendor} ${n}`);
  return parts.length > 0 ? parts.join(', ') : 'none';
}
