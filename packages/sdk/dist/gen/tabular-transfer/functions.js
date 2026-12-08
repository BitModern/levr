// Generated from the Levr OpenAPI specification. Do not edit.

import { client as _client } from '../../runtime/index.js';

/** GET /v1/import/sheets-info */
export const tabularTransferSheetsInfoV1 = (options) => {
  return (options?.client ?? _client).get({
    security: [
      {
        scheme: 'bearer',
        type: 'http',
      },
    ],
    url: '/v1/import/sheets-info',
    ...options,
  });
};

/** GET /v1/import/{entity}/targets */
export const tabularTransferTargetsV1 = (options) => {
  return (options?.client ?? _client).get({
    security: [
      {
        scheme: 'bearer',
        type: 'http',
      },
    ],
    url: '/v1/import/{entity}/targets',
    ...options,
  });
};

/** POST /v1/import/{entity}/preview */
export const tabularTransferPreviewV1 = (options) => {
  return (options?.client ?? _client).post({
    security: [
      {
        scheme: 'bearer',
        type: 'http',
      },
    ],
    url: '/v1/import/{entity}/preview',
    ...options,
  });
};

/** POST /v1/import/{entity}/commit */
export const tabularTransferCommitV1 = (options) => {
  return (options?.client ?? _client).post({
    security: [
      {
        scheme: 'bearer',
        type: 'http',
      },
    ],
    url: '/v1/import/{entity}/commit',
    ...options,
  });
};

/** POST /v1/export/{entity} */
export const tabularTransferExportV1 = (options) => {
  return (options?.client ?? _client).post({
    security: [
      {
        scheme: 'bearer',
        type: 'http',
      },
    ],
    url: '/v1/export/{entity}',
    ...options,
  });
};

/** POST /v1/export/{entity}/stream */
export const tabularTransferExportStreamV1 = (options) => {
  return (options?.client ?? _client).post({
    security: [
      {
        scheme: 'bearer',
        type: 'http',
      },
    ],
    url: '/v1/export/{entity}/stream',
    ...options,
  });
};

