// Generated from the Levr OpenAPI specification. Do not edit.

import { z } from 'zod/v3';

export const zMappingProposalsDto = /* @__PURE__ */ z.object({
  headers: z.array(z.string()),
  sample_rows: z.array(z.record(z.string(), z.unknown())),
  preset: z.record(z.string(), z.string()).optional(),
});

export const zOpenSessionDto = /* @__PURE__ */ z.object({
  mapping: z.record(z.string(), z.unknown()),
  value_map: z.record(z.string(), z.unknown()).nullable().optional(),
  options: z.object({
  team_id: z.string().optional(),
  data_set_id: z.string().optional(),
  data_set_name: z.string().max(250).optional(),
  match_by_title: z.boolean().optional(),
  key_column: z.string().max(255).optional(),
  run: z.record(z.string(), z.unknown()).optional(),
  force: z.boolean().optional(),
  encoding: z.string().max(64).optional(),
  delimiter: z.string().optional(),
  multi_value_separator: z.string().max(8).optional(),
  folder_delimiter: z.string().max(8).optional(),
  parent_suite_column: z.string().max(255).optional(),
  new_run_key: z.union([z.string().max(255), z.number()]).nullable().optional(),
  units: z.record(z.string(), z.enum(["ms", "s", "min", "h"])).optional(),
  other_team_action: z.enum(["skip", "share", "move"]).optional(),
}).optional(),
  dry_run: z.boolean(),
  dry_run_session_id: z.string().optional(),
  confirm_vendor_writes: z.boolean().optional(),
  format: z.enum(["csv", "xlsx", "json", "ndjson", "jsonl", "yaml", "sheets", "xml", "zip"]),
  file_name: z.string().max(255).optional(),
  source: z.string().max(600).optional(),
  source_sha256: z.string().optional(),
  batch_size: z.number().optional(),
});

export const zApplyBatchDto = /* @__PURE__ */ z.object({
  seq: z.number(),
  rows: z.array(z.record(z.string(), z.unknown())),
  commit: z.boolean().optional(),
  confirm_vendor_writes: z.record(z.string(), z.number()).optional(),
  last: z.boolean().optional(),
});

export const zCompleteSessionDto = /* @__PURE__ */ z.record(z.string(), z.unknown());

export const zTransferSessionMappingProposalsV1Data = /* @__PURE__ */ z.object({
  body: zMappingProposalsDto,
  path: z.object({
    'entity': z.enum(["test", "issue", "run", "data_set"]),
  }),
  url: z.literal('/v1/import/{entity}/mapping-proposals'),
});

export const zTransferSessionOpenV1Data = /* @__PURE__ */ z.object({
  body: zOpenSessionDto,
  path: z.object({
    'entity': z.enum(["test", "issue", "run", "data_set"]),
  }),
  url: z.literal('/v1/import/{entity}/sessions'),
});

export const zTransferSessionStatusV1Data = /* @__PURE__ */ z.object({
  path: z.object({
    'entity': z.enum(["test", "issue", "run", "data_set"]),
    'id': z.string(),
  }),
  url: z.literal('/v1/import/{entity}/sessions/{id}'),
});

export const zTransferSessionApplyBatchV1Data = /* @__PURE__ */ z.object({
  body: zApplyBatchDto,
  path: z.object({
    'entity': z.enum(["test", "issue", "run", "data_set"]),
    'id': z.string(),
  }),
  url: z.literal('/v1/import/{entity}/sessions/{id}/batches'),
});

export const zTransferSessionCompleteV1Data = /* @__PURE__ */ z.object({
  body: zCompleteSessionDto.optional(),
  path: z.object({
    'entity': z.enum(["test", "issue", "run", "data_set"]),
    'id': z.string(),
  }),
  url: z.literal('/v1/import/{entity}/sessions/{id}/complete'),
});

