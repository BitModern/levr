// Generated from the Levr OpenAPI specification. Do not edit.

import { z } from 'zod/v3';

export const zTransferPreviewImportDto = /* @__PURE__ */ z.object({
  file_id: z.string().optional(),
  content: z.string().optional(),
  sheets_url: z.string().max(2048).optional(),
  spreadsheet_id: z.string().max(2048).optional(),
  format: z.enum(["csv", "xlsx", "json", "ndjson", "jsonl", "yaml", "sheets", "xml"]).optional(),
  file_name: z.string().max(255).optional(),
  team_id: z.string().optional(),
  data_set_id: z.string().optional(),
  data_set_name: z.string().max(250).optional(),
  source: z.string().max(600).optional(),
  match_by_title: z.boolean().optional(),
  key_column: z.string().max(255).optional(),
  dry_run: z.boolean().optional(),
  run: z.object({
  id: z.string().optional(),
  identifier: z.string().max(255).optional(),
  key: z.string().max(255).optional(),
  name: z.string().max(500).optional(),
}).optional(),
  mapping: z.union([z.record(z.string(), z.string().nullable()), z.object({
  columns: z.array(z.record(z.string(), z.unknown())),
})]).optional(),
  value_map: z.record(z.string(), z.record(z.string(), z.string())).optional(),
  mapping_file: z.record(z.string(), z.unknown()).optional(),
  other_team_action: z.enum(["skip", "share", "move"]).optional(),
  new_run_key: z.union([z.string().max(255), z.number()]).nullable().optional(),
  encoding: z.string().max(64).optional(),
  include_review: z.boolean().optional(),
});

export const zTransferCommitImportDto = /* @__PURE__ */ z.object({
  session_id: z.string(),
  mapping: z.union([z.record(z.string(), z.string().nullable()), z.object({
  columns: z.array(z.record(z.string(), z.unknown())),
})]).optional(),
  value_map: z.record(z.string(), z.record(z.string(), z.string())).optional(),
  confirm_vendor_writes: z.boolean().optional(),
  team_ids: z.array(z.string()).optional(),
  assignee_plan: z.object({
  role: z.enum(["owner", "admin", "member", "guest"]).optional(),
  teamIds: z.array(z.string()).optional(),
  entries: z.array(z.object({
  sourceValue: z.string(),
  action: z.enum(["assign", "create", "skip"]),
  userId: z.string().optional(),
  email: z.string().optional(),
})),
}).optional(),
  force: z.boolean().optional(),
  other_team_action: z.enum(["skip", "share", "move"]).optional(),
});

export const zExportRequestDto = /* @__PURE__ */ z.object({
  ids: z.array(z.string()).optional(),
  filter: z.record(z.string(), z.unknown()).optional(),
  format: z.enum(["csv", "xlsx", "json", "ndjson", "jsonl", "yaml", "sheets"]),
  include_descendants: z.boolean().optional(),
  attachments: z.union([z.boolean(), z.enum(["names", "none", "bundle", "urls"])]).optional(),
  include_attachments: z.boolean().optional(),
  spreadsheet_id: z.string().max(2048).optional(),
  sheets_target: z.union([z.object({
  mode: z.enum(["new"]),
  title: z.string().max(200).optional(),
}), z.object({
  mode: z.enum(["existing"]),
  spreadsheet_id: z.string().max(2048),
})]).optional(),
});

export const zTabularTransferSheetsInfoV1Data = /* @__PURE__ */ z.object({
  url: z.literal('/v1/import/sheets-info'),
});

export const zTabularTransferTargetsV1Data = /* @__PURE__ */ z.object({
  path: z.object({
    'entity': z.enum(["test", "issue", "run", "data_set"]),
  }),
  url: z.literal('/v1/import/{entity}/targets'),
});

export const zTabularTransferPreviewV1Data = /* @__PURE__ */ z.object({
  body: zTransferPreviewImportDto,
  path: z.object({
    'entity': z.enum(["test", "issue", "run", "data_set"]),
  }),
  url: z.literal('/v1/import/{entity}/preview'),
});

export const zTabularTransferCommitV1Data = /* @__PURE__ */ z.object({
  body: zTransferCommitImportDto,
  path: z.object({
    'entity': z.enum(["test", "issue", "run", "data_set"]),
  }),
  url: z.literal('/v1/import/{entity}/commit'),
});

export const zTabularTransferExportV1Data = /* @__PURE__ */ z.object({
  body: zExportRequestDto,
  path: z.object({
    'entity': z.enum(["test", "issue", "run", "data_set"]),
  }),
  url: z.literal('/v1/export/{entity}'),
});

export const zTabularTransferExportStreamV1Data = /* @__PURE__ */ z.object({
  body: zExportRequestDto,
  path: z.object({
    'entity': z.enum(["test", "issue", "run", "data_set"]),
  }),
  url: z.literal('/v1/export/{entity}/stream'),
});

