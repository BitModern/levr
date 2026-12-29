// Generated from the Levr OpenAPI specification. Do not edit.
export type IssueGateVerificationVerifyGatesV1Body = {
  commit_sha?: string;
  profile?: "quick" | "standard" | "full";
  intent?: "run" | "check";
};

export type IssueGateVerificationReportGateResultsV1Body = {
  results: Array<{
  gate_type: string;
  link_id: string;
  status?: "pass" | "fail" | "error";
  output?: string;
  steps?: Array<{
  command: string;
  exit_code: number;
  stdout_tail: string;
  stderr_tail: string;
  step_id?: string;
}>;
  step_results?: Array<{
  step_id?: string;
  result: string;
}>;
  expected?: string;
  step_id?: string;
  rule_hash?: string;
  claim_token?: string;
  ci_run?: {
  run_id: number;
  repository: string;
  head_sha: string;
  run_url: string;
  status: "queued" | "in_progress" | "completed";
  conclusion?: string | null | null;
  jobs: Array<{
  name: string;
  conclusion: string | null | null;
  log_tail?: string;
}>;
};
  rerun?: boolean;
  previous_run_id?: number;
  ux_flow_evidence?: {
  recording_id: string;
  trace_id: string;
  frames_id?: string | null | null;
  input: "video" | "frames";
};
}>;
  commit_sha?: string;
  claim_token?: string;
};

export type IssueGateVerificationDeployGatesV1Body = {
  gate_file?: string | Array<string>;
  gates_by_issue?: Record<string, Array<{
  name: string;
  test_id?: string;
  rename_from?: string;
  required?: boolean;
  advisory_reason?: string;
  criterion_ids?: Array<string>;
  data: Record<string, unknown>;
}>>;
  root_folder_name?: string;
  child_folders?: Array<{
  deliverable: number;
  name: string;
}>;
  tests_by_deliverable?: Record<string, Array<{
  name: string;
  test_id?: string;
  rename_from?: string;
  required?: boolean;
  advisory_reason?: string;
  criterion_ids?: Array<string>;
  data: Record<string, unknown>;
}>>;
  link_template?: Record<string, string>;
  verification_rule?: Record<string, unknown>;
  remove?: Record<string, Array<string>>;
  sync_plan?: boolean;
  dry_run?: boolean;
  rename_reused?: boolean;
  criteria_digest_by_issue?: Record<string, Record<string, string>>;
  criteria_revision?: number;
  change_reason_code?: "mis_authored" | "decision" | "amendment" | "rename" | "admin";
  change_ref?: string;
  test_origin?: string;
  validate?: boolean;
  change_reason?: string;
};

export type GateClaimRequestDto = {
  link_id: string;
  rule_hash: string;
  claim_token?: string;
};

export type GateClaimReleaseRequestDto = {
  link_id: string;
  rule_hash: string;
  claim_token: string;
};

export type IssueGateVerificationGateStatusV1Data = {
  body?: never;
  path: {
    id: string;
  };
  query?: {
    executor_type?: "human" | "agent" | "ci";
  };
  url: '/v1/issue/{id}/gate-status';
};

export type IssueGateVerificationGateStatusV1Responses = unknown;

export type IssueGateVerificationGateStatusV1Errors = unknown;

export type IssueGateVerificationGateFileV1Data = {
  body?: never;
  path: {
    id: string;
  };
  query?: never;
  url: '/v1/issue/{id}/gate-file';
};

export type IssueGateVerificationGateFileV1Responses = unknown;

export type IssueGateVerificationGateFileV1Errors = unknown;

export type IssueGateVerificationVerifyGatesV1Data = {
  body?: IssueGateVerificationVerifyGatesV1Body;
  path: {
    id: string;
  };
  query?: never;
  url: '/v1/issue/{id}/verify-gates';
};

export type IssueGateVerificationVerifyGatesV1Responses = unknown;

export type IssueGateVerificationVerifyGatesV1Errors = unknown;

export type IssueGateVerificationReportGateResultsV1Data = {
  body: IssueGateVerificationReportGateResultsV1Body;
  path: {
    id: string;
  };
  query?: never;
  url: '/v1/issue/{id}/gate-results';
};

export type IssueGateVerificationReportGateResultsV1Responses = unknown;

export type IssueGateVerificationReportGateResultsV1Errors = unknown;

export type IssueGateVerificationUxFlowInputV1Data = {
  body?: never;
  path: {
    id: string;
  };
  query?: {
    recording_id: string;
    link_id: string;
  };
  url: '/v1/issue/{id}/ux-flow-input';
};

export type IssueGateVerificationUxFlowInputV1Responses = unknown;

export type IssueGateVerificationUxFlowInputV1Errors = unknown;

export type IssueGateVerificationClaimGateAttemptV1Data = {
  body: GateClaimRequestDto;
  path: {
    id: string;
  };
  query?: never;
  url: '/v1/issue/{id}/gate-claims';
};

export type IssueGateVerificationClaimGateAttemptV1Responses = unknown;

export type IssueGateVerificationClaimGateAttemptV1Errors = unknown;

export type IssueGateVerificationReleaseGateClaimV1Data = {
  body: GateClaimReleaseRequestDto;
  path: {
    id: string;
  };
  query?: never;
  url: '/v1/issue/{id}/gate-claims/release';
};

export type IssueGateVerificationReleaseGateClaimV1Responses = unknown;

export type IssueGateVerificationReleaseGateClaimV1Errors = unknown;

export type IssueGateVerificationDeployGatesV1Data = {
  body: IssueGateVerificationDeployGatesV1Body;
  path?: never;
  query?: never;
  url: '/v1/issue/deploy-gates';
};

export type IssueGateVerificationDeployGatesV1Responses = unknown;

export type IssueGateVerificationDeployGatesV1Errors = unknown;

