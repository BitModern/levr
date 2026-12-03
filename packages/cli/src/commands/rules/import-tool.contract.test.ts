/**
 * internal, internal: `levr rules import` proposes through the
 * `manage_rules` MCP tool (action `propose`), which no generated SDK pins.
 * This reads apps/backender/src/tool/rule.tool.ts as text (as
 * rules-api.contract.test.ts reads the controllers) and checks the tool
 * name, the action, every argument the CLI sends and every answer key it
 * reads; then drives createImportApi against a mocked SDK client for the
 * request shape, headers, bearer security and error mapping.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { beforeEach, describe, expect, it, vi } from 'vitest';

interface Call {
  method: string;
  url: string;
  path?: unknown;
  body?: unknown;
  headers?: unknown;
  parseAs?: unknown;
  security?: unknown;
}
interface Answer {
  ok: boolean;
  data: unknown;
  error: unknown;
  response: { status: number };
}
const calls: Call[] = [];
const answers: Answer[] = [];
const respond = (method: string) =>
  vi.fn((opts: Omit<Call, 'method'>) => {
    calls.push({ method, ...opts });
    const next = answers.shift();
    if (!next) throw new Error(`no answer queued for ${method} ${opts.url}`);
    return Promise.resolve(next);
  });

vi.mock('@levr-one/sdk', () => ({
  client: { get: respond('GET'), post: respond('POST') },
}));

const { IMPORT_MCP_ROUTE, IMPORT_TOOL, ImportProposalError, createImportApi } =
  await import('./importHandler.js');
const { RULES_ROUTES } = await import('./rules-api.js');

const BEARER = [{ scheme: 'bearer', type: 'http' }];
const ROOT = '../../../../../';
function source(rel: string): string {
  return readFileSync(
    fileURLToPath(new URL(ROOT + rel, import.meta.url)),
    'utf8',
  );
}
const TOOL = source('apps/backender/src/tool/rule.tool.ts');

/** The text of `const <name> ... = z.object({ ... });` in rule.tool.ts. */
function schemaBlock(name: string): string {
  const start = TOOL.indexOf(`const ${name}`);
  if (start < 0) throw new Error(`no ${name} in rule.tool.ts`);
  const end = TOOL.indexOf('\n});', start);
  return TOOL.slice(start, end);
}
/** The top-level keys (two-space indent) of a z.object block. */
function topKeys(block: string): string[] {
  return [...block.matchAll(/^ {2}(\w+): /gm)].map((m) => m[1] as string);
}
/** The body of `function <name>(...) { ... }` in rule.tool.ts. */
function fnBody(name: string): string {
  const start = TOOL.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`no function ${name} in rule.tool.ts`);
  return TOOL.slice(start, TOOL.indexOf('\n}\n', start));
}

const PROPOSAL = {
  kind: 'convention' as const,
  title: 'Always use yarn',
  body: ', never npm.',
  scope: {
    agent: { any: true as const },
    repo: { value: 'BitModern/tq-llm-eval', repository_id: null },
    paths: { any: true as const },
  },
  evidence: [{ kind: 'commit', ref: 'a'.repeat(40), note: 'git log -S' }],
};
const RULE = {
  id: 'rule-1',
  identifier: 'RULE-41',
  status: 'proposed',
  version: 1,
  content_hash: 'c'.repeat(64),
  title: 'Always use yarn',
  body: ', never npm.',
  kind: 'convention',
  scope: PROPOSAL.scope,
};
const ok = (data: unknown, status = 200): Answer => ({
  ok: true,
  data,
  error: undefined,
  response: { status },
});
const fail = (status: number, error: unknown = undefined): Answer => ({
  ok: false,
  data: undefined,
  error,
  response: { status },
});
const toolAnswer = (structuredContent: unknown, isError = false, text = '') =>
  ok(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      result: {
        content: [{ type: 'text', text }],
        structuredContent,
        ...(isError ? { isError: true } : {}),
      },
    }),
  );

beforeEach(() => {
  calls.length = 0;
  answers.length = 0;
});

describe('the manage_rules contract the import depends on (internal)', () => {
  const input = schemaBlock('manageRulesInputSchema');

  it('the tool is named manage_rules and takes action propose', () => {
    expect(IMPORT_TOOL).toEqual({ name: 'manage_rules', action: 'propose' });
    expect(TOOL).toContain(`name: '${IMPORT_TOOL.name}',`);
    const action = /action: z\s*\.enum\(\[([^\]]*)\]\)/.exec(input)?.[1] ?? '';
    expect(action).toContain(`'${IMPORT_TOOL.action}'`);
  });

  it('every argument the CLI sends is one the tool reads', async () => {
    answers.push(toolAnswer({ id: 'rule-1' }), ok(RULE));
    await createImportApi(null).propose(PROPOSAL);
    const sent = (
      calls[0]?.body as { params: { arguments: Record<string, unknown> } }
    ).params.arguments;
    const keys = topKeys(input);
    for (const key of Object.keys(sent)) expect(keys).toContain(key);
    // The kind is one the tool's enum holds (RULE_KINDS).
    expect(input).toMatch(/kind: kindSchema/);
    expect(source('apps/backender/src/rule/domain/rule-status.ts')).toMatch(
      /RULE_KINDS = \[[^\]]*'convention'/,
    );
    // The binding: every dimension the import sends, in the shape it takes.
    const scope = input.slice(input.indexOf('scope: z'));
    for (const dim of Object.keys(PROPOSAL.scope)) {
      expect(scope).toMatch(new RegExp(`\\n {6}${dim}: z`));
    }
    expect(scope).toMatch(
      /value: z\.string\(\),\s*repository_id: z\.string\(\)\.nullable\(\)/,
    );
    expect(input).toMatch(
      /kind: z\.string\(\),\s*ref: z\.string\(\),\s*note: z\.string\(\)\.optional\(\)/,
    );
    // The proposal reaches rulesService.propose with these fields.
    const propose = TOOL.slice(TOOL.indexOf('rulesService.propose({'));
    for (const key of ['kind', 'title', 'body', 'scope', 'evidence']) {
      expect(propose).toMatch(new RegExp(`\\n {10}${key}: input\\.${key}`));
    }
  });

  it('every answer key the CLI reads is one the tool writes', () => {
    // A proposal answers describeProposed, which spreads describeStored: the
    // rule's own id is `id`.
    expect(fnBody('describeProposed')).toContain('...describeStored(rule)');
    expect(fnBody('describeStored')).toContain('id: rule.id,');
    expect(TOOL).toMatch(
      /return \[\s*`Proposed rule[\s\S]*?describeProposed\(proposed\),/,
    );
    // A refusal: error, code and the rule it repeats.
    const refusal = fnBody('toToolError');
    expect(refusal).toContain('error: true,');
    expect(refusal).toContain('code: error.code,');
    expect(refusal).toContain('duplicate_of: error.duplicate_of');
    // The rule read back carries the kind and binding adoption checks.
    const entity = source('packages/db-core/src/entities/gen/rule.entity.ts');
    expect(entity).toMatch(/\n {2}kind: string;/);
    expect(entity).toMatch(/\n {2}scope\?: JsonObject;/);
  });
});

describe('createImportApi (internal)', () => {
  it('sends one JSON-RPC tools/call with bearer security and the workspace, then reads the rule', async () => {
    answers.push(toolAnswer({ id: 'rule-1', status: 'proposed' }), ok(RULE));
    const rule = await createImportApi('ws-1').propose(PROPOSAL);
    expect(rule).toEqual({
      id: 'rule-1',
      identifier: 'RULE-41',
      version: 1,
      content_hash: 'c'.repeat(64),
    });
    expect(calls).toEqual([
      {
        method: IMPORT_MCP_ROUTE.method,
        url: IMPORT_MCP_ROUTE.url,
        body: {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'manage_rules',
            arguments: { action: 'propose', ...PROPOSAL },
          },
        },
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'Workspace-Id': 'ws-1',
        },
        parseAs: 'text',
        security: BEARER,
      },
      {
        method: 'GET',
        url: RULES_ROUTES.ruleById.url,
        path: { id: 'rule-1' },
        security: BEARER,
      },
    ]);
  });

  it('sends no Workspace-Id header without a workspace', async () => {
    answers.push(toolAnswer({ id: 'rule-1' }), ok(RULE));
    await createImportApi(null).propose(PROPOSAL);
    expect(calls[0]?.headers).not.toHaveProperty('Workspace-Id');
  });

  it('a failed HTTP call is an ImportProposalError with its status', async () => {
    answers.push(fail(401));
    await expect(createImportApi(null).propose(PROPOSAL)).rejects.toEqual(
      new ImportProposalError(401, null, 'HTTP 401: the propose call failed'),
    );
  });

  it('a duplicate refusal carries its code and the rule it repeats', async () => {
    answers.push(
      toolAnswer(
        {
          error: true,
          code: 'RULE_DUPLICATE_PROPOSAL',
          duplicate_of: { id: 'id-7', status: 'active', title: 't' },
        },
        true,
        'RULE_DUPLICATE_PROPOSAL: repeats RULE-7',
      ),
    );
    const error = await createImportApi(null)
      .propose(PROPOSAL)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ImportProposalError);
    expect(error).toMatchObject({
      code: 'RULE_DUPLICATE_PROPOSAL',
      duplicate_of: { id: 'id-7' },
      message: 'RULE_DUPLICATE_PROPOSAL: repeats RULE-7',
    });
    expect(calls).toHaveLength(1);
  });

  it('an answer that is not a tool result, or names no rule, is an error, never a rule', async () => {
    answers.push(ok('<html>bad gateway</html>'));
    await expect(createImportApi(null).propose(PROPOSAL)).rejects.toThrow(
      /not a tool result/,
    );
    answers.push(toolAnswer({ status: 'proposed' }));
    await expect(createImportApi(null).propose(PROPOSAL)).rejects.toThrow(
      /names no rule id/,
    );
  });

  it('a proposed rule that cannot be read back with its key and hash is an error', async () => {
    answers.push(toolAnswer({ id: 'rule-1' }), fail(404));
    await expect(createImportApi(null).propose(PROPOSAL)).rejects.toThrow(
      /rule rule-1 was proposed but cannot be read back/,
    );
    answers.push(
      toolAnswer({ id: 'rule-1' }),
      ok({ ...RULE, identifier: null }),
    );
    await expect(createImportApi(null).propose(PROPOSAL)).rejects.toThrow(
      /cannot be read back/,
    );
  });

  it('getRuleById reads kind and binding; a 404 is null; a failure or a non-rule throws', async () => {
    const api = createImportApi(null);
    answers.push(ok(RULE));
    expect(await api.getRuleById('rule-1')).toEqual(RULE);
    answers.push(fail(404));
    expect(await api.getRuleById('nope')).toBeNull();
    answers.push(fail(500, { message: 'boom' }));
    await expect(api.getRuleById('rule-1')).rejects.toThrow(
      'reading a rule failed: HTTP 500: boom',
    );
    answers.push(ok({ ...RULE, kind: undefined }));
    await expect(api.getRuleById('rule-1')).rejects.toThrow(
      /the answer is not a rule/,
    );
    answers.push(ok({ ...RULE, status: 'archived' }));
    await expect(api.getRuleById('rule-1')).rejects.toThrow(
      /the answer is not a rule/,
    );
  });
});
