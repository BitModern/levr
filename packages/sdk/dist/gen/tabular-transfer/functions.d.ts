// Generated from the Levr OpenAPI specification. Do not edit.

import type { Options } from '../../runtime/types.js';
import type {
  TabularTransferSheetsInfoV1Data,
  TabularTransferSheetsInfoV1Responses,
  TabularTransferSheetsInfoV1Errors,
  TabularTransferTargetsV1Data,
  TabularTransferTargetsV1Responses,
  TabularTransferTargetsV1Errors,
  TabularTransferPreviewV1Data,
  TabularTransferPreviewV1Responses,
  TabularTransferPreviewV1Errors,
  TabularTransferCommitV1Data,
  TabularTransferCommitV1Responses,
  TabularTransferCommitV1Errors,
  TabularTransferExportV1Data,
  TabularTransferExportV1Responses,
  TabularTransferExportV1Errors,
  TabularTransferExportStreamV1Data,
  TabularTransferExportStreamV1Responses,
  TabularTransferExportStreamV1Errors,
} from './types.js';

/** GET /v1/import/sheets-info */
export declare const tabularTransferSheetsInfoV1: <ThrowOnError extends boolean = false>(
  options?: Options<TabularTransferSheetsInfoV1Data, ThrowOnError>,
) => import('../../runtime/types.js').RequestResult<TabularTransferSheetsInfoV1Responses, TabularTransferSheetsInfoV1Errors, ThrowOnError>;

/** GET /v1/import/{entity}/targets */
export declare const tabularTransferTargetsV1: <ThrowOnError extends boolean = false>(
  options?: Options<TabularTransferTargetsV1Data, ThrowOnError>,
) => import('../../runtime/types.js').RequestResult<TabularTransferTargetsV1Responses, TabularTransferTargetsV1Errors, ThrowOnError>;

/** POST /v1/import/{entity}/preview */
export declare const tabularTransferPreviewV1: <ThrowOnError extends boolean = false>(
  options: Options<TabularTransferPreviewV1Data, ThrowOnError>,
) => import('../../runtime/types.js').RequestResult<TabularTransferPreviewV1Responses, TabularTransferPreviewV1Errors, ThrowOnError>;

/** POST /v1/import/{entity}/commit */
export declare const tabularTransferCommitV1: <ThrowOnError extends boolean = false>(
  options: Options<TabularTransferCommitV1Data, ThrowOnError>,
) => import('../../runtime/types.js').RequestResult<TabularTransferCommitV1Responses, TabularTransferCommitV1Errors, ThrowOnError>;

/** POST /v1/export/{entity} */
export declare const tabularTransferExportV1: <ThrowOnError extends boolean = false>(
  options: Options<TabularTransferExportV1Data, ThrowOnError>,
) => import('../../runtime/types.js').RequestResult<TabularTransferExportV1Responses, TabularTransferExportV1Errors, ThrowOnError>;

/** POST /v1/export/{entity}/stream */
export declare const tabularTransferExportStreamV1: <ThrowOnError extends boolean = false>(
  options: Options<TabularTransferExportStreamV1Data, ThrowOnError>,
) => import('../../runtime/types.js').RequestResult<TabularTransferExportStreamV1Responses, TabularTransferExportStreamV1Errors, ThrowOnError>;

