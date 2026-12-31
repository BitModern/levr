// Generated from the Levr OpenAPI specification. Do not edit.

import type { Options, WithoutPrefer } from '../../runtime/types.js';
import type {
  ImportCreateV1Data,
  ImportCreateV1Responses,
  ImportCreateV1Errors,
  ImportFindOneV1Data,
  ImportFindOneV1Responses,
  ImportFindOneV1Errors,
} from './types.js';

/** POST /v1/imports */
export declare const importCreateV1: {
  <ThrowOnError extends boolean = false>(
    options: Options<ImportCreateV1Data, ThrowOnError> & { headers: { Prefer: 'respond-async' } },
  ): import('../../runtime/types.js').RequestResult<Pick<ImportCreateV1Responses, 202>, ImportCreateV1Errors, ThrowOnError>;
  <ThrowOnError extends boolean = false>(
    options: Options<ImportCreateV1Data, ThrowOnError> & { headers?: undefined },
  ): import('../../runtime/types.js').RequestResult<Omit<ImportCreateV1Responses, 202>, ImportCreateV1Errors, ThrowOnError>;
  <ThrowOnError extends boolean = false, Headers extends Record<string, string> = Record<string, string>>(
    options: Options<ImportCreateV1Data, ThrowOnError> & { headers: Headers & WithoutPrefer<Headers> },
  ): import('../../runtime/types.js').RequestResult<Omit<ImportCreateV1Responses, 202>, ImportCreateV1Errors, ThrowOnError>;
  <ThrowOnError extends boolean = false>(
    options: Options<ImportCreateV1Data, ThrowOnError>,
  ): import('../../runtime/types.js').RequestResult<ImportCreateV1Responses, ImportCreateV1Errors, ThrowOnError>;
};

/** GET /v1/imports/{id} */
export declare const importFindOneV1: <ThrowOnError extends boolean = false>(
  options?: Options<ImportFindOneV1Data, ThrowOnError>,
) => import('../../runtime/types.js').RequestResult<ImportFindOneV1Responses, ImportFindOneV1Errors, ThrowOnError>;

