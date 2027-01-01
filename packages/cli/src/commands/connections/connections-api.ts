import { client } from '@levr-one/sdk';

/**
 * [issue:internal] The REST calls `levr jira` and `levr github` make. The
 * routes are not in the public SDK profile, so they go through the SDK
 * client's typed request with bearer auth, at the routes in
 * CONNECTIONS_ROUTES. connections-api.contract.test.ts pins each one against
 * the backend controller that serves it.
 */

const CONNECTION = '/v1/external-links/connections/{provider}/{connectionId}';

export const CONNECTIONS_ROUTES = {
  jiraConnections: { method: 'GET', url: '/v1/jira/installations' },
  githubConnections: { method: 'GET', url: '/v1/github-app/installations' },
  settings: { method: 'GET', url: `${CONNECTION}/settings` },
  setOnDemandLinking: {
    method: 'PUT',
    url: `${CONNECTION}/settings/on-demand-linking`,
  },
  updateSettings: { method: 'PATCH', url: `${CONNECTION}/settings` },
  allowList: { method: 'GET', url: `${CONNECTION}/allow-list` },
  setAllowance: {
    method: 'PUT',
    url: `${CONNECTION}/allow-list/{jiraProjectId}`,
  },
} as const;

type ConnectionsRoute =
  (typeof CONNECTIONS_ROUTES)[keyof typeof CONNECTIONS_ROUTES];

export type ConnectionProvider = 'jira' | 'github';

export type RouteAnswer =
  | { ok: true; data: unknown }
  | { ok: false; status: number; error: unknown };

/** Sends one request to one route, once: a refusal is returned, never retried. */
export async function callRoute(
  route: ConnectionsRoute,
  options: {
    path?: Record<string, string>;
    query?: Record<string, string>;
    body?: Record<string, unknown>;
  } = {},
): Promise<RouteAnswer> {
  const result = await client.request<unknown, unknown>({
    ...route,
    ...options,
    security: [{ scheme: 'bearer', type: 'http' }],
  });
  return result.ok
    ? { ok: true, data: result.data }
    : { ok: false, status: result.response.status, error: result.error };
}

/** An untrusted answer's fields; none when it is not an object. */
export function fieldsOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : {};
}
