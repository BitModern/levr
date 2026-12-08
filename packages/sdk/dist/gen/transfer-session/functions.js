// Generated from the Levr OpenAPI specification. Do not edit.

import { client as _client } from '../../runtime/index.js';

/** POST /v1/import/{entity}/mapping-proposals */
export const transferSessionMappingProposalsV1 = (options) => {
  return (options?.client ?? _client).post({
    security: [
      {
        scheme: 'bearer',
        type: 'http',
      },
    ],
    url: '/v1/import/{entity}/mapping-proposals',
    ...options,
  });
};

/** POST /v1/import/{entity}/sessions */
export const transferSessionOpenV1 = (options) => {
  return (options?.client ?? _client).post({
    security: [
      {
        scheme: 'bearer',
        type: 'http',
      },
    ],
    url: '/v1/import/{entity}/sessions',
    ...options,
  });
};

/** GET /v1/import/{entity}/sessions/{id} */
export const transferSessionStatusV1 = (options) => {
  return (options?.client ?? _client).get({
    security: [
      {
        scheme: 'bearer',
        type: 'http',
      },
    ],
    url: '/v1/import/{entity}/sessions/{id}',
    ...options,
  });
};

/** POST /v1/import/{entity}/sessions/{id}/batches */
export const transferSessionApplyBatchV1 = (options) => {
  return (options?.client ?? _client).post({
    security: [
      {
        scheme: 'bearer',
        type: 'http',
      },
    ],
    url: '/v1/import/{entity}/sessions/{id}/batches',
    ...options,
  });
};

/** POST /v1/import/{entity}/sessions/{id}/complete */
export const transferSessionCompleteV1 = (options) => {
  return (options?.client ?? _client).post({
    security: [
      {
        scheme: 'bearer',
        type: 'http',
      },
    ],
    url: '/v1/import/{entity}/sessions/{id}/complete',
    ...options,
  });
};

