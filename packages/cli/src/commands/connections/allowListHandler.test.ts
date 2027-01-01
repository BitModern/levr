/**
 * [issue:internal] `levr jira allow-list` against an in-memory allow-list
 * behind the SDK client's `request`.
 */
import { buildApplication, run } from '@stricli/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LocalContext } from '../../context.js';

interface Project {
  jira_project_id: string;
  project_key: string | null;
  project_name: string | null;
  allowed: boolean;
  blocked: boolean;
}

const { request, connect } = vi.hoisted(() => ({
  request: vi.fn(),
  connect: vi.fn(),
}));
vi.mock('@levr-one/sdk', () => ({ client: { request } }));
vi.mock('../../utils/connect.js', () => ({ connect }));

const { allowListList, allowListSet } = await import('./allowListHandler.js');
const { allowListRoutes } = await import('./allowList.js');

let projects: Project[];
let output: string[];
let ctx: LocalContext;

const project = (id: string, over: Partial<Project> = {}): Project => ({
  jira_project_id: id,
  project_key: `K${id}`,
  project_name: `Name ${id}`,
  allowed: true,
  blocked: false,
  ...over,
});
const answer = (data: unknown) => ({ ok: true, data });
const refused = (status: number, error: object) => ({
  ok: false,
  error,
  response: { status },
});

/** Keeps the list as the server does: a new row needs a key and a name. */
function serve(call: {
  method: string;
  url: string;
  path: { jiraProjectId: string };
  body: Partial<Project>;
}) {
  if (call.url === '/v1/jira/installations') {
    return answer({ data: [{ id: 'c-1', site_url: 'https://acme.test' }] });
  }
  if (call.method === 'GET') return answer(projects);
  const id = call.path.jiraProjectId;
  const stored = projects.find((p) => p.jira_project_id === id);
  if (stored?.blocked) {
    return refused(409, { code: 'blocked_by_jira', message: 'Blocked.' });
  }
  if (!stored && !(call.body.project_key && call.body.project_name)) {
    return refused(400, {
      code: 'project_not_listed',
      message: 'project_key and project_name are needed.',
    });
  }
  const next = { ...(stored ?? project(id)), ...call.body };
  projects = [...projects.filter((p) => p !== stored), next];
  return answer(next);
}

beforeEach(() => {
  projects = [project('1'), project('2', { allowed: false })];
  output = [];
  request.mockReset().mockImplementation(serve);
  connect.mockReset().mockResolvedValue(true);
  const line = (text: string) => output.push(text);
  ctx = {
    process: {
      stdout: { write: line },
      stderr: { write: line },
      env: {},
      exitCode: 0,
    },
    logger: { info: line, success: line, error: line },
  } as unknown as LocalContext;
});

const lastCall = () => request.mock.lastCall?.[0] as Record<string, unknown>;

describe('allow-list list', () => {
  it('prints each project with its state, escaping what the server sent', async () => {
    projects.push(
      project('3', { blocked: true, project_name: 'x\u001b[2J' }),
      project('4', { project_key: null, project_name: null }),
    );
    await allowListList(ctx, {});
    expect(output).toEqual([
      '1  K1  Name 1  allowed\n',
      '2  K2  Name 2  not allowed\n',
      '3  K3  x\\u001b[2J  blocked by a Jira admin\n',
      '4  allowed\n',
    ]);
    expect(ctx.process.exitCode).toBe(0);
  });

  it('says so when the list is empty', async () => {
    projects = [];
    await allowListList(ctx, {});
    expect(output).toEqual(["No project is on this connection's allow-list."]);
    expect(ctx.process.exitCode).toBe(0);
  });

  it('an unreadable answer is an error, never an empty list', async () => {
    request.mockResolvedValue(answer({}));
    await allowListList(ctx, { connection: 'c-1' });
    expect(ctx.process.exitCode).toBe(1);
  });
});

describe('allow-list allow and deny', () => {
  it('deny sends allowed: false alone for the project', async () => {
    await allowListSet(ctx, false, {}, '1');
    expect(lastCall()).toMatchObject({
      method: 'PUT',
      path: { provider: 'jira', connectionId: 'c-1', jiraProjectId: '1' },
    });
    expect(lastCall()['body']).toEqual({ allowed: false });
    expect(projects.find((p) => p.jira_project_id === '1')?.allowed).toBe(
      false,
    );
    expect(ctx.process.exitCode).toBe(0);
  });

  it('allow sends the key and name of a project that is not listed yet', async () => {
    await allowListSet(
      ctx,
      true,
      { 'project-key': 'OPS', 'project-name': 'Operations' },
      '9',
    );
    expect(projects.at(-1)).toMatchObject({
      jira_project_id: '9',
      project_key: 'OPS',
      project_name: 'Operations',
      allowed: true,
    });
  });

  it('a refusal prints its message, exits non-zero and changes nothing', async () => {
    projects.push(project('5', { blocked: true, allowed: false }));
    const before = structuredClone(projects);
    await allowListSet(ctx, true, {}, '5');
    expect(output).toEqual(['Blocked.']);
    expect(ctx.process.exitCode).toBe(1);
    expect(projects).toEqual(before);
  });

  it('an unlisted project names the flags to allow it, and says there is nothing to stop', async () => {
    const before = structuredClone(projects);
    await allowListSet(ctx, true, {}, '9');
    expect(output.join('')).toContain('--project-key');
    expect(output.join('')).toContain('--project-name');
    expect(ctx.process.exitCode).toBe(1);

    output = [];
    ctx.process.exitCode = 0;
    await allowListSet(ctx, false, {}, '9');
    expect(output.join('')).toContain('nothing to stop');
    expect(output.join('')).not.toContain('--project-key');
    expect(ctx.process.exitCode).toBe(1);
    expect(projects).toEqual(before);
  });

  it('403 insufficient_scope names the login to run', async () => {
    request.mockResolvedValue(refused(403, { error: 'insufficient_scope' }));
    await allowListSet(ctx, true, { connection: 'c-1' }, '1');
    expect(output.join('')).toContain('levr auth login --admin');
    expect(ctx.process.exitCode).toBe(1);
  });
});

describe('the allow-list commands', () => {
  const command = (...args: string[]) =>
    run(buildApplication(allowListRoutes, { name: 'levr' }), args, ctx);
  const stored = (id: string) => projects.find((p) => p.jira_project_id === id);

  it('allow allows the named project and deny stops allowing it', async () => {
    await command('allow', '2');
    expect(stored('2')?.allowed).toBe(true);
    await command('deny', '2');
    expect(stored('2')?.allowed).toBe(false);
  });

  it('allow --help says the key and name are ignored for a listed project', async () => {
    await command('allow', '--help');
    const help = output.join('');
    for (const flag of ['--project-key', '--project-name']) {
      expect(help).toMatch(
        new RegExp(`${flag}.*ignored once the project is on the list`),
      );
    }
  });

  it('connects to the workspace --workspace-id names', async () => {
    await command('deny', '1', '--workspace-id', 'ws-7');
    expect(connect).toHaveBeenCalledWith(expect.anything(), 'ws-7');
    expect(stored('1')?.allowed).toBe(false);
  });

  it('allow passes the key and name flags on', async () => {
    await command(
      'allow',
      '9',
      '--project-key',
      'OPS',
      '--project-name',
      'Operations',
    );
    expect(stored('9')).toMatchObject({
      project_key: 'OPS',
      project_name: 'Operations',
      allowed: true,
    });
  });
});
