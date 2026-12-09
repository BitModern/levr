// Generated from the Levr OpenAPI specification. Do not edit.
export type MappingProposalsDto = {
  headers: Array<string>;
  sample_rows: Array<Record<string, unknown>>;
  preset?: Record<string, string>;
};

export type OpenSessionDto = {
  mapping: Record<string, unknown>;
  value_map?: Record<string, unknown> | null;
  options?: {
  team_id?: string;
  data_set_id?: string;
  data_set_name?: string;
  match_by_title?: boolean;
  key_column?: string;
  run?: Record<string, unknown>;
  force?: boolean;
  encoding?: string;
  delimiter?: string;
  multi_value_separator?: string;
  folder_delimiter?: string;
  parent_suite_column?: string;
  new_run_key?: string | number | null;
  units?: Record<string, "ms" | "s" | "min" | "h">;
  other_team_action?: "skip" | "share" | "move";
};
  dry_run: boolean;
  dry_run_session_id?: string;
  confirm_vendor_writes?: boolean;
  format: "csv" | "xlsx" | "json" | "ndjson" | "jsonl" | "yaml" | "sheets" | "xml" | "zip";
  file_name?: string;
  source?: string;
  source_sha256?: string;
  batch_size?: number;
};

export type ApplyBatchDto = {
  seq: number;
  rows: Array<Record<string, unknown>>;
  commit?: boolean;
  confirm_vendor_writes?: Record<string, number>;
  last?: boolean;
};

export type CompleteSessionDto = Record<string, unknown>;

export type TransferSessionMappingProposalsV1Data = {
  body: MappingProposalsDto;
  path: {
    entity: "test" | "issue" | "run" | "data_set";
  };
  query?: never;
  url: '/v1/import/{entity}/mapping-proposals';
};

export type TransferSessionMappingProposalsV1Responses = unknown;

export type TransferSessionMappingProposalsV1Errors = unknown;

export type TransferSessionOpenV1Data = {
  body: OpenSessionDto;
  path: {
    entity: "test" | "issue" | "run" | "data_set";
  };
  query?: never;
  url: '/v1/import/{entity}/sessions';
};

export type TransferSessionOpenV1Responses = unknown;

export type TransferSessionOpenV1Errors = unknown;

export type TransferSessionStatusV1Data = {
  body?: never;
  path: {
    entity: "test" | "issue" | "run" | "data_set";
    id: string;
  };
  query?: never;
  url: '/v1/import/{entity}/sessions/{id}';
};

export type TransferSessionStatusV1Responses = unknown;

export type TransferSessionStatusV1Errors = unknown;

export type TransferSessionApplyBatchV1Data = {
  body: ApplyBatchDto;
  path: {
    entity: "test" | "issue" | "run" | "data_set";
    id: string;
  };
  query?: never;
  url: '/v1/import/{entity}/sessions/{id}/batches';
};

export type TransferSessionApplyBatchV1Responses = unknown;

export type TransferSessionApplyBatchV1Errors = unknown;

export type TransferSessionCompleteV1Data = {
  body?: CompleteSessionDto;
  path: {
    entity: "test" | "issue" | "run" | "data_set";
    id: string;
  };
  query?: never;
  url: '/v1/import/{entity}/sessions/{id}/complete';
};

export type TransferSessionCompleteV1Responses = unknown;

export type TransferSessionCompleteV1Errors = unknown;

