import type { IssueGateVerificationReportGateResultsV1Body } from '@levr-one/sdk';

import type {
  CiGateApi,
  CiReportResponse,
  CiRunReportEntry,
  GateStatusRead,
  ReleaseGateClaimResult,
} from './ci-workflow.js';
import { CiWorkflowError } from './ci-workflow.js';

/**
 * The `CiGateApi` over the public SDK (`@levr-one/sdk`, internal): `GET
 * gate-status`, `POST gate-claims` and `POST gate-results`. The SDK functions
 * are passed in, so the command modules load `@levr-one/sdk` lazily and tests
 * hand in fakes. It never calls verify.
 */

/** A hey-api call result: `data` on success, `error` (the body) otherwise. */
interface SdkResult {
  data?: unknown;
  error?: unknown;
  response?: { status?: number };
}

/** The SDK functions this adapter calls. */
export interface CiGateSdk {
  issueGateVerificationGateStatusV1(options: {
    path: { id: string };
  }): Promise<SdkResult>;
  issueGateVerificationClaimGateAttemptV1(options: {
    path: { id: string };
    body: { link_id: string; rule_hash: string };
  }): Promise<SdkResult>;
  issueGateVerificationReportGateResultsV1(options: {
    path: { id: string };
    // The generated body (F-028, internal): a CiRunReportEntry that drifts
    // from the DTO fails typecheck. A type-only import, erased from the bundle.
    body: IssueGateVerificationReportGateResultsV1Body;
  }): Promise<SdkResult>;
  /**
   * `POST gate-claims/release` (PR #4815 review 4699056114). Optional so a
   * fake can leave it out; without it the claim is left to its lease.
   */
  issueGateVerificationReleaseGateClaimV1?: (options: {
    path: { id: string };
    body: { link_id: string; rule_hash: string; claim_token: string };
  }) => Promise<SdkResult>;
}

/** The server's words for a failed call, for an error line. */
export function describeApiError(result: SdkResult): string {
  const status = result.response?.status;
  const body = result.error as
    | { code?: unknown; message?: unknown }
    | string
    | undefined;
  const message =
    typeof body === 'string'
      ? body
      : typeof body?.message === 'string'
        ? body.message
        : JSON.stringify(body ?? null);
  return `${status !== undefined ? `HTTP ${status}: ` : ''}${message}`.slice(
    0,
    300,
  );
}

function errorCode(result: SdkResult): string | null {
  const body = result.error as { code?: unknown } | undefined;
  return body && typeof body === 'object' && typeof body.code === 'string'
    ? body.code
    : null;
}

/**
 * Run one SDK call. A rejected promise (a network failure: the public SDK
 * runtime does not catch fetch rejections, so it arrives as a raw TypeError)
 * becomes `API_FAILED`, the transient code every caller already retries
 * (internal F-006). A `CiWorkflowError` passes through unchanged.
 * `beforeCall` (the credential refresh, F-027) runs first; a refresh that
 * throws is `API_FAILED` too, so the poll retries it.
 */
async function sdkCall<T>(
  op: string,
  call: () => Promise<T>,
  beforeCall?: () => Promise<void>,
): Promise<T> {
  try {
    await beforeCall?.();
    return await call();
  } catch (error) {
    if (error instanceof CiWorkflowError) throw error;
    const text = error instanceof Error ? error.message : String(error);
    throw new CiWorkflowError(
      'API_FAILED',
      `fail_closed: ${op} request failed (${text.slice(0, 300)})`,
    );
  }
}

/** Options for `ciGateApiFrom`. */
export interface CiGateApiOptions {
  /**
   * Runs before EVERY call (F-027, internal): refresh the credentials the
   * SDK sends. `gates wait` and a foreground `gates run` poll for hours, past
   * the life of the access token (and of an Actions OIDC token) read at
   * start-up, so each call gets fresh ones instead of a 401.
   */
  beforeCall?: () => Promise<void>;
}

/** Build the adapter from the SDK functions. */
export function ciGateApiFrom(
  sdk: CiGateSdk,
  options: CiGateApiOptions = {},
): CiGateApi {
  const { beforeCall } = options;
  const releaseFn = sdk.issueGateVerificationReleaseGateClaimV1;
  return {
    async gateStatus(issueId: string): Promise<GateStatusRead> {
      const r = await sdkCall(
        'gate-status',
        () =>
          sdk.issueGateVerificationGateStatusV1({
            path: { id: issueId },
          }),
        beforeCall,
      );
      if (r.error !== undefined || !r.data) {
        throw new CiWorkflowError(
          'API_FAILED',
          `fail_closed: gate-status failed (${describeApiError(r)})`,
        );
      }
      const data = r.data as Partial<GateStatusRead>;
      if (!Array.isArray(data.gates)) {
        throw new CiWorkflowError(
          'API_FAILED',
          'fail_closed: gate-status returned no gates array',
        );
      }
      return {
        ...(data.issue_id ? { issue_id: data.issue_id } : {}),
        gates: data.gates,
        orphaned_runs: Array.isArray(data.orphaned_runs)
          ? data.orphaned_runs
          : [],
      };
    },

    async claimGateAttempt(issueId, body) {
      const r = await sdkCall(
        'gate-claims',
        () =>
          sdk.issueGateVerificationClaimGateAttemptV1({
            path: { id: issueId },
            body,
          }),
        beforeCall,
      );
      if (r.error !== undefined) {
        return {
          ok: false,
          code: errorCode(r) ?? `HTTP_${r.response?.status ?? 'unknown'}`,
          message: describeApiError(r),
        };
      }
      const token = (r.data as { claim_token?: unknown } | undefined)
        ?.claim_token;
      if (typeof token !== 'string' || token.length === 0) {
        return {
          ok: false,
          code: 'NO_CLAIM_TOKEN',
          message: 'gate-claims returned no claim_token',
        };
      }
      return { ok: true, claim_token: token };
    },

    async reportCiRun(
      issueId: string,
      entry: CiRunReportEntry,
    ): Promise<CiReportResponse> {
      const r = await sdkCall(
        'gate-results',
        () =>
          sdk.issueGateVerificationReportGateResultsV1({
            path: { id: issueId },
            body: { results: [entry] },
          }),
        beforeCall,
      );
      if (r.error !== undefined || !r.data) {
        throw new CiWorkflowError(
          'API_FAILED',
          `fail_closed: gate-results failed (${describeApiError(r)})`,
        );
      }
      return r.data as CiReportResponse;
    },

    ...(releaseFn
      ? {
          async releaseGateClaim(
            issueId: string,
            body: { link_id: string; rule_hash: string; claim_token: string },
          ): Promise<ReleaseGateClaimResult> {
            const r = await sdkCall(
              'gate-claims/release',
              () => releaseFn({ path: { id: issueId }, body }),
              beforeCall,
            );
            if (r.error !== undefined) {
              return {
                ok: false,
                code: errorCode(r) ?? `HTTP_${r.response?.status ?? 'unknown'}`,
                message: describeApiError(r),
              };
            }
            return { ok: true };
          },
        }
      : {}),
  };
}
