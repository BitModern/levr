// Generated from the Levr OpenAPI specification. Do not edit.

import type { Options } from '../../runtime/types.js';
import type {
  IssueGateVerificationGateStatusV1Data,
  IssueGateVerificationGateStatusV1Responses,
  IssueGateVerificationGateStatusV1Errors,
  IssueGateVerificationGateFileV1Data,
  IssueGateVerificationGateFileV1Responses,
  IssueGateVerificationGateFileV1Errors,
  IssueGateVerificationVerifyGatesV1Data,
  IssueGateVerificationVerifyGatesV1Responses,
  IssueGateVerificationVerifyGatesV1Errors,
  IssueGateVerificationReportGateResultsV1Data,
  IssueGateVerificationReportGateResultsV1Responses,
  IssueGateVerificationReportGateResultsV1Errors,
  IssueGateVerificationUxFlowInputV1Data,
  IssueGateVerificationUxFlowInputV1Responses,
  IssueGateVerificationUxFlowInputV1Errors,
  IssueGateVerificationClaimGateAttemptV1Data,
  IssueGateVerificationClaimGateAttemptV1Responses,
  IssueGateVerificationClaimGateAttemptV1Errors,
  IssueGateVerificationReleaseGateClaimV1Data,
  IssueGateVerificationReleaseGateClaimV1Responses,
  IssueGateVerificationReleaseGateClaimV1Errors,
  IssueGateVerificationDeployGatesV1Data,
  IssueGateVerificationDeployGatesV1Responses,
  IssueGateVerificationDeployGatesV1Errors,
} from './types.js';

/** GET /v1/issue/{id}/gate-status */
export declare const issueGateVerificationGateStatusV1: <ThrowOnError extends boolean = false>(
  options?: Options<IssueGateVerificationGateStatusV1Data, ThrowOnError>,
) => import('../../runtime/types.js').RequestResult<IssueGateVerificationGateStatusV1Responses, IssueGateVerificationGateStatusV1Errors, ThrowOnError>;

/** GET /v1/issue/{id}/gate-file */
export declare const issueGateVerificationGateFileV1: <ThrowOnError extends boolean = false>(
  options?: Options<IssueGateVerificationGateFileV1Data, ThrowOnError>,
) => import('../../runtime/types.js').RequestResult<IssueGateVerificationGateFileV1Responses, IssueGateVerificationGateFileV1Errors, ThrowOnError>;

/** POST /v1/issue/{id}/verify-gates */
export declare const issueGateVerificationVerifyGatesV1: <ThrowOnError extends boolean = false>(
  options: Options<IssueGateVerificationVerifyGatesV1Data, ThrowOnError>,
) => import('../../runtime/types.js').RequestResult<IssueGateVerificationVerifyGatesV1Responses, IssueGateVerificationVerifyGatesV1Errors, ThrowOnError>;

/** POST /v1/issue/{id}/gate-results */
export declare const issueGateVerificationReportGateResultsV1: <ThrowOnError extends boolean = false>(
  options: Options<IssueGateVerificationReportGateResultsV1Data, ThrowOnError>,
) => import('../../runtime/types.js').RequestResult<IssueGateVerificationReportGateResultsV1Responses, IssueGateVerificationReportGateResultsV1Errors, ThrowOnError>;

/** GET /v1/issue/{id}/ux-flow-input */
export declare const issueGateVerificationUxFlowInputV1: <ThrowOnError extends boolean = false>(
  options?: Options<IssueGateVerificationUxFlowInputV1Data, ThrowOnError>,
) => import('../../runtime/types.js').RequestResult<IssueGateVerificationUxFlowInputV1Responses, IssueGateVerificationUxFlowInputV1Errors, ThrowOnError>;

/** POST /v1/issue/{id}/gate-claims */
export declare const issueGateVerificationClaimGateAttemptV1: <ThrowOnError extends boolean = false>(
  options: Options<IssueGateVerificationClaimGateAttemptV1Data, ThrowOnError>,
) => import('../../runtime/types.js').RequestResult<IssueGateVerificationClaimGateAttemptV1Responses, IssueGateVerificationClaimGateAttemptV1Errors, ThrowOnError>;

/** POST /v1/issue/{id}/gate-claims/release */
export declare const issueGateVerificationReleaseGateClaimV1: <ThrowOnError extends boolean = false>(
  options: Options<IssueGateVerificationReleaseGateClaimV1Data, ThrowOnError>,
) => import('../../runtime/types.js').RequestResult<IssueGateVerificationReleaseGateClaimV1Responses, IssueGateVerificationReleaseGateClaimV1Errors, ThrowOnError>;

/** POST /v1/issue/deploy-gates */
export declare const issueGateVerificationDeployGatesV1: <ThrowOnError extends boolean = false>(
  options: Options<IssueGateVerificationDeployGatesV1Data, ThrowOnError>,
) => import('../../runtime/types.js').RequestResult<IssueGateVerificationDeployGatesV1Responses, IssueGateVerificationDeployGatesV1Errors, ThrowOnError>;

