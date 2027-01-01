/**
 * [issue:internal] The routes `levr jira` and `levr github` call are outside
 * the public SDK profile, so nothing generated would notice a rename. This
 * pins each route in CONNECTIONS_ROUTES against the controller that serves it,
 * and checks what a call puts on the wire through the real SDK client.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { client } from '@levr-one/sdk';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CONNECTIONS_ROUTES, callRoute } from './connections-api.js';

const SETTINGS_CONTROLLER =
  'external-links/adapters/http/connection-settings.controller.ts';

const SERVED_BY: Record<keyof typeof CONNECTIONS_ROUTES, string> = {
  jiraConnections: 'jira/jira.controller.ts',
  githubConnections: 'github-app-client/github-app-client.controller.ts',
  settings: SETTINGS_CONTROLLER,
  setOnDemandLinking: SETTINGS_CONTROLLER,
  updateSettings: SETTINGS_CONTROLLER,
  allowList: SETTINGS_CONTROLLER,
  setAllowance: SETTINGS_CONTROLLER,
};

/** The version 1 routes a backend controller declares, as `METHOD /v1/<base>/<sub>`. */
function declaredRoutes(file: string): string[] {
  const source = readFileSync(
    fileURLToPath(
      new URL(`../../../../../apps/backender/src/${file}`, import.meta.url),
    ),
    'utf8',
  );
  const base = /@Controller\((?:\{ path: )?'([^']+)'/.exec(source)?.[1];
  if (!base) throw new Error(`${file} has no @Controller base path`);
  return [
    ...source.matchAll(
      /@Version\('1'\)\s*@(Get|Put|Patch|Post|Delete)\('([^']+)'\)/g,
    ),
  ].map(
    ([, method = '', sub = '']) =>
      `${method.toUpperCase()} /v1/${base}/${sub.replace(/:(\w+)/g, '{$1}')}`,
  );
}

describe('connection routes', () => {
  it.each(Object.entries(CONNECTIONS_ROUTES))(
    '%s is served by its controller',
    (name, route) => {
      expect(
        declaredRoutes(SERVED_BY[name as keyof typeof CONNECTIONS_ROUTES]),
      ).toContain(`${route.method} ${route.url}`);
    },
  );
});

describe('callRoute', () => {
  const before = client.getConfig();
  const sent: Request[] = [];
  let answer: Response;

  beforeEach(() => {
    sent.length = 0;
    answer = Response.json({ done: true });
    client.setConfig({
      baseUrl: 'https://levr.test',
      auth: 'token-1',
      fetch: (request) => {
        sent.push(request as Request);
        return Promise.resolve(answer);
      },
    });
  });
  afterEach(() => {
    client.setConfig(before);
  });

  const path = { provider: 'jira', connectionId: 'c-1' };
  const base = 'https://levr.test/v1/external-links/connections/jira/c-1';

  it.each([
    [
      'jiraConnections',
      {},
      'GET',
      'https://levr.test/v1/jira/installations',
      '',
    ],
    [
      'githubConnections',
      {},
      'GET',
      'https://levr.test/v1/github-app/installations',
      '',
    ],
    [
      'settings',
      { path, query: { locale: 'es' } },
      'GET',
      `${base}/settings?locale=es`,
      '',
    ],
    [
      'setOnDemandLinking',
      { path, body: { enabled: false } },
      'PUT',
      `${base}/settings/on-demand-linking`,
      '{"enabled":false}',
    ],
    [
      'updateSettings',
      { path, body: { paused: true } },
      'PATCH',
      `${base}/settings`,
      '{"paused":true}',
    ],
    ['allowList', { path }, 'GET', `${base}/allow-list`, ''],
    [
      'setAllowance',
      { path: { ...path, jiraProjectId: '10/1' }, body: { allowed: true } },
      'PUT',
      `${base}/allow-list/10%2F1`,
      '{"allowed":true}',
    ],
  ] as const)(
    '%s sends its method, URL and body with bearer security',
    async (name, options, method, url, body) => {
      expect(await callRoute(CONNECTIONS_ROUTES[name], options)).toEqual({
        ok: true,
        data: { done: true },
      });
      expect(sent).toHaveLength(1);
      const [request] = sent as [Request];
      expect(request.method).toBe(method);
      expect(request.url).toBe(url);
      expect(await request.text()).toBe(body);
      expect(request.headers.get('Authorization')).toBe('Bearer token-1');
    },
  );

  it('returns a refusal with its status and body, and does not send again', async () => {
    answer = Response.json({ code: 'consent_stale' }, { status: 409 });
    expect(
      await callRoute(CONNECTIONS_ROUTES.setOnDemandLinking, {
        path,
        body: { enabled: true },
      }),
    ).toEqual({ ok: false, status: 409, error: { code: 'consent_stale' } });
    expect(sent).toHaveLength(1);
  });
});
