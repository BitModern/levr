/**
 * The tabular transfer API as the CLI calls it (internal D8): one error type
 * for every non-2xx answer, and thin wrappers over the `@levr-one/sdk` operations
 * `levr import`, `levr export` and `levr google connect` use that are not part
 * of an import session (`session-client.ts` has those).
 *
 * Every refusal the transfer API sends carries an `error_code` (or, for a
 * Google error, a `GoogleErrorBody` `code`) and a `message`; `TransferApiError`
 * keeps both, plus the HTTP status and the raw body, so a caller can print the
 * server's own code and message and decide what is retryable.
 */
import {
  tabularTransferCommitV1,
  tabularTransferExportV1,
  tabularTransferPreviewV1,
  tabularTransferSheetsInfoV1,
  tabularTransferTargetsV1,
} from '@levr-one/sdk';
import { isGoogleErrorBody } from '@levr/tabular/formats';
import type {
  GoogleErrorBody,
  TabularFormat,
  TransferEntity,
} from '@levr/tabular/formats';

/** A non-2xx answer from the transfer API. */
export class TransferApiError extends Error {
  constructor(
    readonly status: number,
    /** `error_code` (transfer errors) or `code` (Google errors), else null. */
    readonly code: string | null,
    message: string,
    readonly body: unknown,
  ) {
    super(message);
    this.name = 'TransferApiError';
  }

  /** The Google error this answer carries, if it is one. */
  get google(): GoogleErrorBody | null {
    return isGoogleErrorBody(this.body) ? this.body : null;
  }

  /** A detail field of the body (`estimate`, `last_seq`, `command`, …). */
  detail(key: string): unknown {
    return this.body !== null && typeof this.body === 'object'
      ? (this.body as Record<string, unknown>)[key]
      : undefined;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : {};
}

/** Build the error for one failed SDK result. */
export function apiErrorOf(status: number, body: unknown): TransferApiError {
  const record = asRecord(body);
  const code =
    typeof record['error_code'] === 'string'
      ? record['error_code']
      : isGoogleErrorBody(body)
        ? body.code
        : null;
  const raw = record['message'];
  const message =
    typeof raw === 'string'
      ? raw
      : Array.isArray(raw)
        ? raw.map(String).join('; ')
        : typeof body === 'string' && body.trim() !== ''
          ? body.trim().slice(0, 500)
          : `HTTP ${status}`;
  return new TransferApiError(status, code, message, body);
}

/** The shape every `@levr-one/sdk` call resolves to. */
export interface SdkResult {
  data?: unknown;
  error?: unknown;
  response?: { status: number };
}

/** The data of a 2xx result; any other result throws `TransferApiError`. */
export function unwrap<T>(result: SdkResult): T {
  const status = result.response?.status ?? 0;
  if (result.error !== undefined || status < 200 || status >= 300) {
    throw apiErrorOf(status, result.error);
  }
  return result.data as T;
}

/** One field an import of an entity maps onto. */
export interface TargetField {
  key: string;
  label: string;
  required?: boolean;
  prefix?: boolean;
}

export async function getTargets(
  entity: TransferEntity,
): Promise<TargetField[]> {
  const schema = unwrap<{ fields?: TargetField[] }>(
    await tabularTransferTargetsV1({ path: { entity } }),
  );
  return schema.fields ?? [];
}

/** `GET /v1/import/sheets-info`: YOUR Google connection in this workspace. */
export interface SheetsInfo {
  available: boolean;
  connected: boolean;
  google_email: string | null;
  needs_reconnect: boolean;
  connect_url: string | null;
}

export async function getSheetsInfo(): Promise<SheetsInfo> {
  return unwrap(await tabularTransferSheetsInfoV1({}));
}

/** The preview of a Google Sheets import (`--sheets-url`), read as you. */
export interface PreviewResponse {
  session_id: string;
  row_count: number;
  totals: Record<string, number>;
  column_mapping: Record<string, string | null>;
  warnings?: string[];
  vendor_writes?: unknown;
}

export async function previewSheetsImport(
  entity: TransferEntity,
  body: Record<string, unknown>,
): Promise<PreviewResponse> {
  return unwrap(
    await tabularTransferPreviewV1({
      path: { entity },
      // The OpenAPI document publishes the legacy test-case preview schema
      // under this DTO's name; the route validates the real body itself.
      body: body as never,
      requestValidator: undefined,
    }),
  );
}

export async function commitSheetsImport(
  entity: TransferEntity,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return unwrap(
    await tabularTransferCommitV1({
      path: { entity },
      body: body as never,
      requestValidator: undefined,
    }),
  );
}

/** The export request body (`ExportRequestDto`). */
export interface ExportRequestBody {
  format: TabularFormat;
  ids?: string[];
  filter?: Record<string, unknown>;
  include_descendants?: boolean;
  attachments?: 'bundle' | 'urls';
  include_attachments?: boolean;
  sheets_target?:
    | { mode: 'new'; title?: string }
    | { mode: 'existing'; spreadsheet_id: string };
}

/** `POST /v1/export/:entity` with format=sheets: `{ sheet_url, spreadsheet_id }`. */
export async function exportToSheets(
  entity: TransferEntity,
  body: ExportRequestBody,
): Promise<{ sheet_url: string; spreadsheet_id: string }> {
  return unwrap(
    await tabularTransferExportV1({
      path: { entity },
      body: body as never,
      requestValidator: undefined,
    }),
  );
}
