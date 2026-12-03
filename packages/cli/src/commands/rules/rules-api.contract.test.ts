/**
 * internal: the routes `levr rules` calls are outside the public SDK
 * profile, so nothing generated would notice a rename. This pins each route
 * in RULES_ROUTES against the NestJS controller that serves it (base path,
 * method decorator, sub-path and `@Version('1')`), and checks each RulesApi
 * call sends its route's method and URL with the path, query and body the
 * controller reads (round 3 F-011), with bearer security (round 4 F-116),
 * and how a failed or unexpected answer reads (round 3 F-024, F-056; round
 * 4 F-042).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { isSafePlacementPath } from '@levr/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface Call {
  method: string;
  url: string;
  path?: unknown;
  query?: unknown;
  body?: unknown;
  security?: unknown;
}
const calls: Call[] = [];
interface Answer {
  ok: boolean;
  data: unknown;
  error: unknown;
  response: { status: number };
}
const RULE = {
  id: 'r',
  identifier: 'RULE-3',
  status: 'active',
  version: 2,
  content_hash: 'abc',
  title: 't',
  body: 'b',
};
const OK: Answer = {
  ok: true,
  data: { ...RULE, placements: [], unknown_keys: [] },
  error: undefined,
  response: { status: 200 },
};
/** Answers for the next calls, in order; OK once they run out. */
const answers: Answer[] = [];
const respond = (method: string) =>
  vi.fn(
    (opts: {
      url: string;
      path?: unknown;
      query?: unknown;
      body?: unknown;
      security?: unknown;
    }) => {
      const call: Call = { method, url: opts.url };
      if (opts.path !== undefined) call.path = opts.path;
      if (opts.query !== undefined) call.query = opts.query;
      if (opts.body !== undefined) call.body = opts.body;
      if (opts.security !== undefined) call.security = opts.security;
      calls.push(call);
      return Promise.resolve(answers.shift() ?? OK);
    },
  );
const fail = (status: number, error: unknown): Answer => ({
  ok: false,
  data: undefined,
  error,
  response: { status },
});

vi.mock('@levr-one/sdk', () => ({
  client: {
    get: respond('GET'),
    post: respond('POST'),
    patch: respond('PATCH'),
  },
}));

const { RULES_ROUTES, RulesApiError, createRulesApi } = await import(
  './rules-api.js'
);
const { IMPORT_MCP_ROUTE } = await import('./importHandler.js');

/** Without it the SDK sends no Authorization header on these routes. */
const BEARER = [{ scheme: 'bearer', type: 'http' }];

const BACKEND = '../../../../../apps/backender/src/';
function source(rel: string): string {
  return readFileSync(
    fileURLToPath(new URL(BACKEND + rel, import.meta.url)),
    'utf8',
  );
}

/** The routes a controller declares, as `METHOD /v1/<base>/<sub>`. */
function declaredRoutes(text: string): Set<string> {
  const base = /@Controller\('([^']+)'\)/.exec(text)?.[1];
  if (!base) throw new Error('no @Controller base path');
  const routes = new Set<string>();
  const decorator =
    /@(Get|Post|Patch|Put|Delete)\((?:'([^']*)')?\)([\s\S]*?)\n\s*(?:async\s+)?\w+\(/g;
  for (const m of text.matchAll(decorator)) {
    if (!/@Version\('1'\)/.test(m[3] as string)) continue;
    const sub = (m[2] ?? '').replace(/:(\w+)/g, '{$1}');
    routes.add(
      `${(m[1] as string).toUpperCase()} /v1/${base}${sub ? `/${sub}` : ''}`,
    );
  }
  return routes;
}

const SERVED_BY: Record<keyof typeof RULES_ROUTES, string> = {
  ruleByKey: 'gen/rule/rule.controller.ts',
  ruleById: 'gen/rule/rule.controller.ts',
  ruleVersion: 'rule/adapters/rule-version.controller.ts',
  knownHashes: 'rule/adapters/rule-version.controller.ts',
  placementsList: 'rule/adapters/rule-placement.controller.ts',
  placementsReport: 'rule/adapters/rule-placement.controller.ts',
};

describe('levr rules REST routes (internal)', () => {
  beforeEach(() => {
    calls.length = 0;
    answers.length = 0;
  });

  for (const [name, route] of Object.entries(RULES_ROUTES)) {
    it(`${name}: ${route.method} ${route.url} is served by its controller`, () => {
      const file = SERVED_BY[name as keyof typeof RULES_ROUTES];
      expect(declaredRoutes(source(file))).toContain(
        `${route.method} ${route.url}`,
      );
    });
  }

  it(`import: ${IMPORT_MCP_ROUTE.method} ${IMPORT_MCP_ROUTE.url} is served by McpController (internal)`, () => {
    // The MCP controller puts @Version before the method decorator, so it is
    // pinned on its own: the base path, then the versioned bare POST.
    const text = source('mcp/mcp.controller.ts');
    expect(/@Controller\('([^']+)'\)/.exec(text)?.[1]).toBe('mcp');
    expect(text).toMatch(
      /@Version\('1'\)\s*\n\s*@Post\(\)\s*\n[\s\S]*?async handleMcpPost\(/,
    );
    expect(IMPORT_MCP_ROUTE).toEqual({ method: 'POST', url: '/v1/mcp' });
  });

  it('each RulesApi call sends its route method, URL, path, query, body and bearer security', async () => {
    const api = createRulesApi();
    const report = {
      ref: 'refs/heads/main',
      commit: null,
      repo_full_name: 'o/r',
      source: 'user' as const,
      placements: [],
    };
    await api.getRuleByKey('RULE-3');
    await api.getRuleById('r');
    await api.listPlacements({
      repo_full_name: 'o/r',
      file_path_prefix: 'docs',
    });
    await api.reportPlacements(report);
    await api.proposeVersion('r', { title: 't', body: 'b', base_version: 1 });
    expect(calls).toEqual([
      // The backend reads `+key`: the digits only, never `RULE-3`.
      {
        method: 'GET',
        url: RULES_ROUTES.ruleByKey.url,
        path: { key: '3' },
        security: BEARER,
      },
      {
        method: 'GET',
        url: RULES_ROUTES.ruleById.url,
        path: { id: 'r' },
        security: BEARER,
      },
      {
        method: 'GET',
        url: RULES_ROUTES.placementsList.url,
        query: { repo_full_name: 'o/r', file_path_prefix: 'docs' },
        security: BEARER,
      },
      {
        method: 'POST',
        url: RULES_ROUTES.placementsReport.url,
        body: report,
        security: BEARER,
      },
      {
        method: 'POST',
        url: RULES_ROUTES.ruleVersion.url,
        path: { id: 'r' },
        body: { title: 't', body: 'b', base_version: 1 },
        security: BEARER,
      },
    ]);
  });

  it('the placement path rule is the one the server enforces (round 4 F-037, F-165)', () => {
    // One definition in @levr/shared: the server's domain module re-exports
    // it, reportPlacements reads it from there, and the checker imports it.
    const domain = source('rule/domain/rule-placement.ts');
    expect(domain).toMatch(
      /export \{[^}]*\bisSafePlacementPath\b[^}]*\} from '@testlm\/shared';/,
    );
    expect(domain).not.toMatch(/const SAFE_PLACEMENT_PATH\b/);
    expect(source('rule/rules.service.ts')).toMatch(
      /import \{[^}]*\bisSafePlacementPath\b[^}]*\} from '\.\/domain\/rule-placement';/,
    );
    const checker = readFileSync(
      fileURLToPath(new URL('./checkHandler.ts', import.meta.url)),
      'utf8',
    );
    expect(checker).toMatch(
      /import \{[^}]*\bisSafePlacementPath\b[^}]*\} from '@testlm\/shared';/,
    );
    expect(isSafePlacementPath('docs/CLAUDE.md')).toBe(true);
    expect(isSafePlacementPath('~/.claude/CLAUDE.md')).toBe(true);
    expect(isSafePlacementPath('docs/Team Notes.md')).toBe(false);
    expect(isSafePlacementPath('docs/a+b.md')).toBe(false);
    expect(isSafePlacementPath('docs/../x.md')).toBe(false);
  });

  it('a key that is not RULE-n reads as unknown without a call', async () => {
    expect(await createRulesApi().getRuleByKey('not-a-key')).toBeNull();
    expect(calls).toEqual([]);
  });
});

describe('levr rules REST failures (round 3 F-024, F-056)', () => {
  beforeEach(() => {
    calls.length = 0;
    answers.length = 0;
  });

  it('a 404 rule read is null: the key is unknown', async () => {
    answers.push(fail(404, { message: 'Not Found' }), fail(404, undefined));
    const api = createRulesApi();
    expect(await api.getRuleByKey('RULE-3')).toBeNull();
    expect(await api.getRuleById('r')).toBeNull();
  });

  it('any other failed rule read throws a RulesApiError with the status and message', async () => {
    answers.push(fail(500, { message: 'boom' }));
    const err = await createRulesApi()
      .getRuleByKey('RULE-3')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RulesApiError);
    expect(err).toMatchObject({
      status: 500,
      message: 'reading a rule failed: HTTP 500: boom',
    });
  });

  it('a validation message list is joined into the error', async () => {
    answers.push(fail(400, { message: ['a is bad', 'b is bad'] }));
    await expect(
      createRulesApi().proposeVersion('r', {
        title: 't',
        body: 'b',
        base_version: 1,
      }),
    ).rejects.toMatchObject({
      status: 400,
      message: 'filing a pending version failed: HTTP 400: a is bad; b is bad',
    });
  });

  it('a failed placement list or report throws, never reads as empty', async () => {
    answers.push(fail(403, undefined), fail(409, { message: 'not default' }));
    const api = createRulesApi();
    await expect(
      api.listPlacements({ repo_full_name: 'o/r' }),
    ).rejects.toMatchObject({
      status: 403,
      message: 'listing placements failed: HTTP 403',
    });
    await expect(
      api.reportPlacements({
        ref: 'refs/heads/main',
        commit: null,
        repo_full_name: 'o/r',
        source: 'user',
        placements: [],
      }),
    ).rejects.toMatchObject({
      status: 409,
      message: 'reporting placements failed: HTTP 409: not default',
    });
  });

  it('a placement list answer that is not a list of placement rows throws', async () => {
    const api = createRulesApi();
    answers.push({ ...OK, data: {} });
    await expect(api.listPlacements({ repo_full_name: 'o/r' })).rejects.toThrow(
      /no placements list/,
    );
    answers.push({ ...OK, data: { placements: [{ rule_id: 'r' }] } });
    await expect(api.listPlacements({ repo_full_name: 'o/r' })).rejects.toThrow(
      /placement 0 is not a placement row/,
    );
  });

  it('reads a well-formed placement list field by field', async () => {
    const row = {
      id: 'p',
      rule_id: 'r',
      rule_version: 2,
      content_hash: 'abc',
      repo_full_name: 'o/r',
      file_path: 'CLAUDE.md',
      status: 'in_sync',
      last_checked_at: '2026-01-01T00:00:00.000Z',
      last_checked_commit: null,
      reported_by: null,
    };
    answers.push({ ...OK, data: { placements: [row] } });
    expect(
      await createRulesApi().listPlacements({ repo_full_name: 'o/r' }),
    ).toEqual([
      {
        rule_id: 'r',
        rule_version: 2,
        content_hash: 'abc',
        repo_full_name: 'o/r',
        file_path: 'CLAUDE.md',
        status: 'in_sync',
        last_checked_commit: null,
      },
    ]);
  });

  it('reads a well-formed rule field by field', async () => {
    expect(await createRulesApi().getRuleByKey('RULE-3')).toEqual(RULE);
  });

  it.each<[string, Record<string, unknown>]>([
    ['no status', { status: undefined }],
    ['a status Levr does not define', { status: 'archived' }],
    ['no version', { version: undefined }],
    ['a fractional version', { version: 1.5 }],
    ['no title', { title: undefined }],
    ['no body', { body: 42 }],
    ['no id', { id: undefined }],
  ])(
    'a 200 rule answer with %s throws, never reads as a rule or an unknown key (round 4 F-042)',
    async (_name, over) => {
      answers.push({ ...OK, data: { ...RULE, ...over } });
      await expect(createRulesApi().getRuleById('r')).rejects.toMatchObject({
        status: 200,
        message: 'reading a rule failed: the answer is not a rule',
      });
    },
  );

  it('a 200 report answer without an unknown_keys list throws (round 4 F-042)', async () => {
    const report = {
      ref: 'refs/heads/main',
      commit: null,
      repo_full_name: 'o/r',
      source: 'user' as const,
      placements: [],
    };
    const api = createRulesApi();
    for (const data of [{}, null, { unknown_keys: [1] }]) {
      answers.push({ ...OK, data });
      await expect(api.reportPlacements(report)).rejects.toThrow(
        /no unknown_keys list/,
      );
    }
    answers.push({ ...OK, data: { unknown_keys: ['RULE-2'] } });
    expect(await api.reportPlacements(report)).toEqual({
      unknown_keys: ['RULE-2'],
    });
  });

  it('a placement row with a status the compare does not define throws (round 4 F-186)', async () => {
    answers.push({
      ...OK,
      data: {
        placements: [
          {
            rule_id: 'r',
            rule_version: 1,
            content_hash: 'abc',
            file_path: 'CLAUDE.md',
            status: 'in-sync',
          },
        ],
      },
    });
    await expect(
      createRulesApi().listPlacements({ repo_full_name: 'o/r' }),
    ).rejects.toThrow(/placement 0 is not a placement row/);
  });
});
