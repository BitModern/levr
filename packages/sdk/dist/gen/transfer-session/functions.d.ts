// Generated from the Levr OpenAPI specification. Do not edit.

import type { Options } from '../../runtime/types.js';
import type {
  TransferSessionMappingProposalsV1Data,
  TransferSessionMappingProposalsV1Responses,
  TransferSessionMappingProposalsV1Errors,
  TransferSessionOpenV1Data,
  TransferSessionOpenV1Responses,
  TransferSessionOpenV1Errors,
  TransferSessionStatusV1Data,
  TransferSessionStatusV1Responses,
  TransferSessionStatusV1Errors,
  TransferSessionApplyBatchV1Data,
  TransferSessionApplyBatchV1Responses,
  TransferSessionApplyBatchV1Errors,
  TransferSessionCompleteV1Data,
  TransferSessionCompleteV1Responses,
  TransferSessionCompleteV1Errors,
} from './types.js';

/** POST /v1/import/{entity}/mapping-proposals */
export declare const transferSessionMappingProposalsV1: <ThrowOnError extends boolean = false>(
  options: Options<TransferSessionMappingProposalsV1Data, ThrowOnError>,
) => import('../../runtime/types.js').RequestResult<TransferSessionMappingProposalsV1Responses, TransferSessionMappingProposalsV1Errors, ThrowOnError>;

/** POST /v1/import/{entity}/sessions */
export declare const transferSessionOpenV1: <ThrowOnError extends boolean = false>(
  options: Options<TransferSessionOpenV1Data, ThrowOnError>,
) => import('../../runtime/types.js').RequestResult<TransferSessionOpenV1Responses, TransferSessionOpenV1Errors, ThrowOnError>;

/** GET /v1/import/{entity}/sessions/{id} */
export declare const transferSessionStatusV1: <ThrowOnError extends boolean = false>(
  options?: Options<TransferSessionStatusV1Data, ThrowOnError>,
) => import('../../runtime/types.js').RequestResult<TransferSessionStatusV1Responses, TransferSessionStatusV1Errors, ThrowOnError>;

/** POST /v1/import/{entity}/sessions/{id}/batches */
export declare const transferSessionApplyBatchV1: <ThrowOnError extends boolean = false>(
  options: Options<TransferSessionApplyBatchV1Data, ThrowOnError>,
) => import('../../runtime/types.js').RequestResult<TransferSessionApplyBatchV1Responses, TransferSessionApplyBatchV1Errors, ThrowOnError>;

/** POST /v1/import/{entity}/sessions/{id}/complete */
export declare const transferSessionCompleteV1: <ThrowOnError extends boolean = false>(
  options: Options<TransferSessionCompleteV1Data, ThrowOnError>,
) => import('../../runtime/types.js').RequestResult<TransferSessionCompleteV1Responses, TransferSessionCompleteV1Errors, ThrowOnError>;

