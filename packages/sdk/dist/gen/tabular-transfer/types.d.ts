// Generated from the Levr OpenAPI specification. Do not edit.
export type TransferPreviewImportDto = {
  file_id?: string;
  content?: string;
  sheets_url?: string;
  spreadsheet_id?: string;
  format?: "csv" | "xlsx" | "json" | "ndjson" | "jsonl" | "yaml" | "sheets" | "xml";
  file_name?: string;
  team_id?: string;
  data_set_id?: string;
  data_set_name?: string;
  source?: string;
  match_by_title?: boolean;
  key_column?: string;
  dry_run?: boolean;
  run?: {
  id?: string;
  identifier?: string;
  key?: string;
  name?: string;
};
  mapping?: Record<string, string | null> | {
  columns: Array<Record<string, unknown>>;
};
  value_map?: Record<string, Record<string, string>>;
  mapping_file?: Record<string, unknown>;
  other_team_action?: "skip" | "share" | "move";
  new_run_key?: string | number | null;
  encoding?: string;
  include_review?: boolean;
};

export type TransferCommitImportDto = {
  session_id: string;
  mapping?: Record<string, string | null> | {
  columns: Array<Record<string, unknown>>;
};
  value_map?: Record<string, Record<string, string>>;
  confirm_vendor_writes?: boolean;
  team_ids?: Array<string>;
  assignee_plan?: {
  role?: "owner" | "admin" | "member" | "guest";
  teamIds?: Array<string>;
  entries: Array<{
  sourceValue: string;
  action: "assign" | "create" | "skip";
  userId?: string;
  email?: string;
}>;
};
  force?: boolean;
  other_team_action?: "skip" | "share" | "move";
};

export type ExportRequestDto = {
  ids?: Array<string>;
  filter?: Record<string, unknown>;
  format: "csv" | "xlsx" | "json" | "ndjson" | "jsonl" | "yaml" | "sheets";
  include_descendants?: boolean;
  attachments?: boolean | "names" | "none" | "bundle" | "urls";
  include_attachments?: boolean;
  spreadsheet_id?: string;
  sheets_target?: {
  mode: "new";
  title?: string;
} | {
  mode: "existing";
  spreadsheet_id: string;
};
};

export type TabularTransferSheetsInfoV1Data = {
  body?: never;
  path?: never;
  query?: never;
  url: '/v1/import/sheets-info';
};

export type TabularTransferSheetsInfoV1Responses = unknown;

export type TabularTransferSheetsInfoV1Errors = unknown;

export type TabularTransferTargetsV1Data = {
  body?: never;
  path: {
    entity: "test" | "issue" | "run" | "data_set";
  };
  query?: never;
  url: '/v1/import/{entity}/targets';
};

export type TabularTransferTargetsV1Responses = unknown;

export type TabularTransferTargetsV1Errors = unknown;

export type TabularTransferPreviewV1Data = {
  body: TransferPreviewImportDto;
  path: {
    entity: "test" | "issue" | "run" | "data_set";
  };
  query?: never;
  url: '/v1/import/{entity}/preview';
};

export type TabularTransferPreviewV1Responses = unknown;

export type TabularTransferPreviewV1Errors = unknown;

export type TabularTransferCommitV1Data = {
  body: TransferCommitImportDto;
  path: {
    entity: "test" | "issue" | "run" | "data_set";
  };
  query?: never;
  url: '/v1/import/{entity}/commit';
};

export type TabularTransferCommitV1Responses = unknown;

export type TabularTransferCommitV1Errors = unknown;

export type TabularTransferExportV1Data = {
  body: ExportRequestDto;
  path: {
    entity: "test" | "issue" | "run" | "data_set";
  };
  query?: never;
  url: '/v1/export/{entity}';
};

export type TabularTransferExportV1Responses = unknown;

export type TabularTransferExportV1Errors = unknown;

export type TabularTransferExportStreamV1Data = {
  body: ExportRequestDto;
  path: {
    entity: "test" | "issue" | "run" | "data_set";
  };
  query?: never;
  url: '/v1/export/{entity}/stream';
};

export type TabularTransferExportStreamV1Responses = unknown;

export type TabularTransferExportStreamV1Errors = unknown;

