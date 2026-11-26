// Generated from the Levr OpenAPI specification. Do not edit.

import { z } from 'zod/v3';

export const zIssueGateVerificationVerifyGatesV1Body = /* @__PURE__ */ z.object({
  commit_sha: z.string().optional(),
  profile: z.enum(["quick", "standard", "full"]).optional(),
  intent: z.enum(["run", "check"]).optional(),
});

export const zIssueGateVerificationReportGateResultsV1Body = /* @__PURE__ */ z.object({
  results: z.array(z.object({
  gate_type: z.string(),
  link_id: z.string(),
  status: z.enum(["pass", "fail", "error"]).optional(),
  output: z.string().optional(),
  steps: z.array(z.object({
  command: z.string(),
  exit_code: z.number(),
  stdout_tail: z.string(),
  stderr_tail: z.string(),
  step_id: z.string().optional(),
})).optional(),
  step_results: z.array(z.object({
  step_id: z.string().optional(),
  result: z.string(),
})).optional(),
  expected: z.string().optional(),
  step_id: z.string().optional(),
  rule_hash: z.string().optional(),
  claim_token: z.string().optional(),
  ci_run: z.object({
  run_id: z.number(),
  repository: z.string(),
  head_sha: z.string(),
  run_url: z.string(),
  status: z.enum(["queued", "in_progress", "completed"]),
  conclusion: z.string().max(100).nullable().optional(),
  jobs: z.array(z.object({
  name: z.string(),
  conclusion: z.string().nullable(),
  log_tail: z.string().max(65536).optional(),
})),
}).optional(),
  rerun: z.boolean().optional(),
  previous_run_id: z.number().optional(),
})),
  commit_sha: z.string().optional(),
  claim_token: z.string().optional(),
});

export const zGateClaimRequestDto = /* @__PURE__ */ z.object({
  link_id: z.string(),
  rule_hash: z.string(),
  claim_token: z.string().optional(),
});

export const zGateClaimReleaseRequestDto = /* @__PURE__ */ z.object({
  link_id: z.string(),
  rule_hash: z.string(),
  claim_token: z.string(),
});

export const zIssueGateVerificationGateStatusV1Data = /* @__PURE__ */ z.object({
  path: z.object({
    'id': z.string(),
  }),
  query: z.object({
    'executor_type': z.enum(["human", "agent", "ci"]).optional(),
  }).optional(),
  url: z.literal('/v1/issue/{id}/gate-status'),
});

export const zIssueGateVerificationVerifyGatesV1Data = /* @__PURE__ */ z.object({
  body: zIssueGateVerificationVerifyGatesV1Body.optional(),
  path: z.object({
    'id': z.string(),
  }),
  url: z.literal('/v1/issue/{id}/verify-gates'),
});

export const zIssueGateVerificationReportGateResultsV1Data = /* @__PURE__ */ z.object({
  body: zIssueGateVerificationReportGateResultsV1Body,
  path: z.object({
    'id': z.string(),
  }),
  url: z.literal('/v1/issue/{id}/gate-results'),
});

export const zIssueGateVerificationClaimGateAttemptV1Data = /* @__PURE__ */ z.object({
  body: zGateClaimRequestDto,
  path: z.object({
    'id': z.string(),
  }),
  url: z.literal('/v1/issue/{id}/gate-claims'),
});

export const zIssueGateVerificationReleaseGateClaimV1Data = /* @__PURE__ */ z.object({
  body: zGateClaimReleaseRequestDto,
  path: z.object({
    'id': z.string(),
  }),
  url: z.literal('/v1/issue/{id}/gate-claims/release'),
});

