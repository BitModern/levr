// Generated from the Levr OpenAPI specification. Do not edit.

import { client as _client } from '../../runtime/index.js';

/** GET /v1/issue/{id}/gate-status */
export const issueGateVerificationGateStatusV1 = (options) => {
  return (options?.client ?? _client).get({
    security: [
      {
        scheme: 'bearer',
        type: 'http',
      },
    ],
    url: '/v1/issue/{id}/gate-status',
    ...options,
  });
};

/** GET /v1/issue/{id}/gate-file */
export const issueGateVerificationGateFileV1 = (options) => {
  return (options?.client ?? _client).get({
    security: [
      {
        scheme: 'bearer',
        type: 'http',
      },
    ],
    url: '/v1/issue/{id}/gate-file',
    ...options,
  });
};

/** POST /v1/issue/{id}/verify-gates */
export const issueGateVerificationVerifyGatesV1 = (options) => {
  return (options?.client ?? _client).post({
    security: [
      {
        scheme: 'bearer',
        type: 'http',
      },
    ],
    url: '/v1/issue/{id}/verify-gates',
    ...options,
  });
};

/** POST /v1/issue/{id}/gate-results */
export const issueGateVerificationReportGateResultsV1 = (options) => {
  return (options?.client ?? _client).post({
    security: [
      {
        scheme: 'bearer',
        type: 'http',
      },
    ],
    url: '/v1/issue/{id}/gate-results',
    ...options,
  });
};

/** GET /v1/issue/{id}/ux-flow-input */
export const issueGateVerificationUxFlowInputV1 = (options) => {
  return (options?.client ?? _client).get({
    security: [
      {
        scheme: 'bearer',
        type: 'http',
      },
    ],
    url: '/v1/issue/{id}/ux-flow-input',
    ...options,
  });
};

/** POST /v1/issue/{id}/gate-claims */
export const issueGateVerificationClaimGateAttemptV1 = (options) => {
  return (options?.client ?? _client).post({
    security: [
      {
        scheme: 'bearer',
        type: 'http',
      },
    ],
    url: '/v1/issue/{id}/gate-claims',
    ...options,
  });
};

/** POST /v1/issue/{id}/gate-claims/release */
export const issueGateVerificationReleaseGateClaimV1 = (options) => {
  return (options?.client ?? _client).post({
    security: [
      {
        scheme: 'bearer',
        type: 'http',
      },
    ],
    url: '/v1/issue/{id}/gate-claims/release',
    ...options,
  });
};

/** POST /v1/issue/deploy-gates */
export const issueGateVerificationDeployGatesV1 = (options) => {
  return (options?.client ?? _client).post({
    security: [
      {
        scheme: 'bearer',
        type: 'http',
      },
    ],
    url: '/v1/issue/deploy-gates',
    ...options,
  });
};

