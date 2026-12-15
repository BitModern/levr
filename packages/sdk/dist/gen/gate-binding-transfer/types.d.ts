// Generated from the Levr OpenAPI specification. Do not edit.
export type ExportedGateConfigDto = {
  description?: string;
  definitions: Array<{
  key: string;
  name: string;
  description: string | null | null;
  technique: string;
  category: string | null | null;
  resolver_template: Record<string, unknown> | null;
}>;
  bindings: Array<{
  gate_key: string;
  repo_key?: string;
  path_prefix?: string;
  enabled: boolean;
  config: Record<string, unknown>;
}>;
};

export type GateConfigFileDto = {
  description?: string;
  definitions?: Array<Record<string, unknown>>;
  bindings: Array<Record<string, unknown>>;
};

export type GateConfigImportResultDto = {
  dry_run: boolean;
  definitions: Array<{
  key: string;
  action: "create" | "exists" | "differs";
  stored_id?: string;
  applied: boolean;
}>;
  bindings: Array<{
  gate_key: string;
  repo_key: string | null | null;
  path_prefix: string | null | null;
  action: "create" | "exists" | "differs" | "update" | "replace" | "delete" | "absent";
  stored_id?: string;
  note?: string;
  previous?: {
  enabled: boolean;
  config: Record<string, unknown>;
};
  applied: boolean;
  technique?: string;
}>;
  now_configured?: {
  total_gates: number;
  issues: Array<{
  issue_id: string;
  identifier: string;
  gates: Array<{
  link_id: string;
  name: string;
  gate_key: string;
}>;
}>;
  issues_truncated: number;
};
  no_longer_configured?: {
  total_gates: number;
  issues: Array<{
  issue_id: string;
  identifier: string;
  gates: Array<{
  link_id: string;
  name: string;
  gate_key: string;
}>;
}>;
  issues_truncated: number;
};
  impact_unavailable_reason?: string;
};

export type GateBindingTransferExportConfigV1Data = {
  body?: never;
  path?: never;
  query?: never;
  url: '/v1/gate/bindings/export';
};

export type GateBindingTransferExportConfigV1Responses = {
  200: ExportedGateConfigDto;
};

export type GateBindingTransferExportConfigV1Errors = unknown;

export type GateBindingTransferImportConfigV1Data = {
  body: GateConfigFileDto;
  path?: never;
  query?: {
    dry_run?: "true" | "false";
    replace_judge?: "true" | "false";
    replace?: "true" | "false";
  };
  url: '/v1/gate/bindings/import';
};

export type GateBindingTransferImportConfigV1Responses = {
  200: GateConfigImportResultDto;
};

export type GateBindingTransferImportConfigV1Errors = unknown;

