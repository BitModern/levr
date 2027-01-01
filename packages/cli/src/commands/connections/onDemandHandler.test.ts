/**
 * [issue:internal] `levr jira|github on-demand`, run through the real command
 * tree against an in-memory server that keeps the settings and enforces the
 * consent hash, behind the SDK client's `request`.
 */
import { run } from '@stricli/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LocalContext } from '../../context.js';

interface Sent {
  method: string;
  url: string;
  path?: Record<string, string>;
  query?: Record<string, string>;
  body?: Record<string, unknown>;
}
interface Refusal {
  status: number;
  error: Record<string, unknown>;
}

const { request, confirm, connect } = vi.hoisted(() => ({
  request: vi.fn(),
  confirm: vi.fn(),
  connect: vi.fn(),
}));
vi.mock('@levr-one/sdk', async (original) => ({
  ...(await original<object>()),
  client: { request },
}));
vi.mock('@clack/prompts', () => ({ confirm }));
vi.mock('../../utils/connect.js', () => ({ connect }));

const { app } = await import('../../app.js');

const CURRENT_HASH = 'hash-Y';
const consentBlock = {
  version: 2,
  locale: 'en',
  text: { title: 'What this allows', read: 'Guests can read tickets.' },
  sha256: CURRENT_HASH,
};

let settings: Record<string, unknown>;
let paused: boolean;
let connections: Record<string, unknown>[];
/** When set, what the server answers to the matching method. */
let refuse: Partial<Record<string, Refusal>>;
let output: string;

const ok = (data: unknown) => ({ ok: true, data, response: { status: 200 } });
const refused = ({ status, error }: Refusal) => ({
  ok: false,
  error,
  response: { status },
});

function serve({ method, url, path, body }: Sent) {
  const refusal = refuse[url] ?? refuse[method];
  if (refusal) return refused(refusal);
  if (url.endsWith('/installations')) return ok({ data: connections });
  const state = () => ({
    provider: path?.['provider'],
    connection_id: path?.['connectionId'],
    settings,
    paused,
  });
  if (method === 'GET') return ok({ ...state(), consent: consentBlock });
  if (method === 'PUT') {
    if (body?.['enabled'] === true && body['consent'] !== CURRENT_HASH) {
      return refused({
        status: 409,
        error: {
          code: 'consent_stale',
          message: 'The consent text has changed.',
          consent: consentBlock,
        },
      });
    }
    settings = { ...settings, on_demand_enabled: body?.['enabled'] };
  } else {
    const { paused: nextPaused, ...patch } = body ?? {};
    settings = { ...settings, ...patch };
    if (typeof nextPaused === 'boolean') paused = nextPaused;
  }
  return ok(state());
}

const sent = () => request.mock.calls.map(([call]) => call as Sent);
const writes = () => sent().filter(({ method }) => method !== 'GET');

/** Runs `levr <args>`; what it exits with. */
async function levr(
  args: string,
  { tty = false, stdoutTty = tty }: { tty?: boolean; stdoutTty?: boolean } = {},
): Promise<number> {
  const write = (text: string) => {
    output += text;
    return true;
  };
  const process = {
    stdout: { write, isTTY: stdoutTty },
    stderr: { write },
    stdin: { isTTY: tty },
    env: {},
    exitCode: undefined as number | undefined,
  };
  // As bin/cli.ts does: stricli resets the code a handler set.
  let exitCode = 0;
  const kept = new Proxy(process, {
    set: (target, key, value: unknown) => {
      if (key === 'exitCode' && typeof value === 'number' && value !== 0) {
        exitCode = value;
      }
      return Reflect.set(target, key, value);
    },
  });
  const line = (text: string) => write(`${text}\n`);
  await run(app, args.split(' '), {
    process: kept,
    logger: { info: line, success: line, warning: line, error: line },
  } as unknown as LocalContext);
  return exitCode;
}

beforeEach(() => {
  settings = {
    on_demand_enabled: false,
    on_demand_direction: 'both',
    on_demand_sync_comments: true,
  };
  paused = false;
  connections = [{ id: 'c-1', site_url: 'https://acme.atlassian.net' }];
  refuse = {};
  output = '';
  request.mockReset().mockImplementation((call: Sent) => serve(call));
  confirm.mockReset().mockResolvedValue(true);
  connect.mockReset().mockResolvedValue(true);
});

describe('on-demand enable, asking', () => {
  it('shows the consent text, asks to confirm, then sends the issued sha256', async () => {
    confirm.mockImplementation(() => {
      expect(output).toContain('Guests can read tickets.');
      expect(writes()).toEqual([]);
      return true;
    });
    expect(await levr('jira on-demand enable', { tty: true })).toBe(0);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(writes().map(({ path, body }) => ({ path, body }))).toEqual([
      {
        path: { provider: 'jira', connectionId: 'c-1' },
        body: { enabled: true, consent: CURRENT_HASH },
      },
    ]);
    expect(settings['on_demand_enabled']).toBe(true);
  });

  it.each([
    ['no', false],
    ['a cancelled prompt', Symbol('cancel')],
  ])('changes nothing on %s', async (_answer, value) => {
    confirm.mockResolvedValue(value);
    await levr('jira on-demand enable', { tty: true });
    expect(writes()).toEqual([]);
    expect(output).toContain('Nothing was changed.');
  });

  it('refuses without a terminal and without --consent, sending nothing', async () => {
    expect(await levr('github on-demand enable')).toBe(1);
    expect(sent()).toEqual([]);
    expect(output).toContain('--consent <sha256>');
  });

  it.each([
    ['stdout', { tty: true, stdoutTty: false }],
    ['stdin', { tty: false, stdoutTty: true }],
  ])(
    'refuses when only %s is not a terminal, sending nothing',
    async (_stream, terminals) => {
      expect(await levr('jira on-demand enable', terminals)).toBe(1);
      expect(confirm).not.toHaveBeenCalled();
      expect(sent()).toEqual([]);
      expect(output).toContain('--consent <sha256>');
    },
  );

  it('asks nothing when the server sends no consent text', async () => {
    request.mockResolvedValue(ok({ settings, paused }));
    expect(
      await levr('jira on-demand enable --connection c-1', { tty: true }),
    ).toBe(1);
    expect(confirm).not.toHaveBeenCalled();
    expect(writes()).toEqual([]);
  });
});

describe('on-demand enable --consent', () => {
  it('sends the hash unchanged when GET would return another; a 409 consent_stale is not sent again', async () => {
    expect(
      await levr('jira on-demand enable --connection c-9 --consent hash-X', {
        tty: true,
      }),
    ).toBe(1);
    // One request in all: no GET for the hash, no second PUT.
    expect(request).toHaveBeenCalledTimes(1);
    expect(writes()[0]?.body).toEqual({ enabled: true, consent: 'hash-X' });
    expect(confirm).not.toHaveBeenCalled();
    expect(output).toContain('The consent text has changed.');
    expect(output).toContain('Guests can read tickets.');
    expect(output).toContain(CURRENT_HASH);
    expect(settings['on_demand_enabled']).toBe(false);
  });

  it('turns linking on without a prompt when the hash is current', async () => {
    expect(await levr(`jira on-demand enable --consent ${CURRENT_HASH}`)).toBe(
      0,
    );
    expect(confirm).not.toHaveBeenCalled();
    expect(settings['on_demand_enabled']).toBe(true);
  });
});

describe('locale', () => {
  it.each([
    ['jira on-demand show', undefined],
    ['jira on-demand show --locale es_MX.UTF-8', { locale: 'es_MX.UTF-8' }],
    ['jira on-demand enable', undefined],
    ['jira on-demand enable --locale es', { locale: 'es' }],
  ])('%s sends the locale only when given', async (command, query) => {
    vi.stubEnv('LANG', 'fr_FR.UTF-8');
    await levr(command, { tty: true });
    vi.unstubAllEnvs();
    expect(sent().find(({ url }) => url.endsWith('/settings'))?.query).toEqual(
      query,
    );
  });
});

describe('refusals', () => {
  const enable = `jira on-demand enable --consent ${CURRENT_HASH}`;

  it('403 insufficient_scope names the login to run', async () => {
    refuse = {
      PUT: {
        status: 403,
        error: { error: 'insufficient_scope', message: 'scope' },
      },
    };
    expect(await levr(enable)).toBe(1);
    expect(output).toContain('levr auth login --admin');
  });

  it('a Member or guest is told who can change the settings', async () => {
    refuse = {
      PUT: {
        status: 403,
        error: {
          message: 'You do not have permission to write:all on workspace',
          error: 'Forbidden',
          statusCode: 403,
        },
      },
    };
    expect(await levr(enable)).toBe(1);
    expect(output).toContain('Only workspace Owners and Admins');
    expect(output).not.toContain('write:all');
    expect(output).not.toContain('levr auth login --admin');
  });

  it("another 403 prints the server's message, not a login that would not help", async () => {
    refuse = {
      PUT: { status: 403, error: { message: 'This needs an admin role.' } },
    };
    expect(await levr(enable)).toBe(1);
    expect(output).toContain('This needs an admin role.');
    expect(output).not.toContain('levr auth login --admin');
  });

  it('a rollout-off refusal prints the message the server sent', async () => {
    refuse = {
      PUT: {
        status: 400,
        error: {
          code: 'ON_DEMAND_LINKING_NOT_AVAILABLE',
          message: 'Not rolled out here.',
        },
      },
    };
    expect(await levr(enable)).toBe(1);
    expect(output).toContain('Not rolled out here.');
  });

  it.each([
    ['not_adopted', '--pause'],
    ['already_paused', '--pause'],
    ['not_paused', '--resume'],
  ])('%s prints the server message', async (code, flag) => {
    refuse = {
      PATCH: { status: 409, error: { code, message: `Refused: ${code}.` } },
    };
    expect(await levr(`github on-demand set ${flag}`)).toBe(1);
    expect(output).toContain(`Refused: ${code}.`);
    expect(writes()).toHaveLength(1);
  });

  it('an answer without a message still names its status', async () => {
    refuse = { PUT: { status: 502, error: {} } };
    expect(await levr(enable)).toBe(1);
    expect(output).toContain('HTTP 502');
  });

  it('control characters from the server are escaped', async () => {
    refuse = { PUT: { status: 409, error: { message: 'bad\u001b[2J' } } };
    await levr(enable);
    expect(output).toContain('bad\\u001b[2J');
    expect(output).not.toContain('\u001b[2J');
  });

  it('a 200 that is not the settings is an error, never a success', async () => {
    request.mockResolvedValue(ok('<html>'));
    expect(await levr(`${enable} --connection c-1`)).toBe(1);
    expect(output).not.toContain('On-demand linking is on.');
  });
});

describe('on-demand show and disable', () => {
  it('show prints the settings, and the consent text with its hash', async () => {
    paused = true;
    expect(await levr('jira on-demand show')).toBe(0);
    for (const line of [
      'On-demand linking: off',
      'Linked tickets: paused',
      'Direction: both',
      'Comments: on',
      'Guests can read tickets.',
      CURRENT_HASH,
    ]) {
      expect(output).toContain(line);
    }
    expect(writes()).toEqual([]);
  });

  it('show fails when the server sends no consent text', async () => {
    request.mockResolvedValue(ok({ settings, paused }));
    expect(await levr('jira on-demand show --connection c-1')).toBe(1);
    expect(output).toContain('On-demand linking: off');
    expect(output).toContain('The server sent no consent text.');
  });

  it('disable sends enabled: false alone, without asking', async () => {
    settings['on_demand_enabled'] = true;
    expect(await levr('jira on-demand disable', { tty: true })).toBe(0);
    expect(writes()[0]?.body).toEqual({ enabled: false });
    expect(confirm).not.toHaveBeenCalled();
    expect(settings['on_demand_enabled']).toBe(false);
  });
});

describe('on-demand set', () => {
  it('set --help says the GitHub priority has no effect yet', async () => {
    expect(await levr('github on-demand set --help')).toBe(0);
    expect(output).toMatch(/--priority.*no effect yet/);
  });

  it('sends each flag as its setting, and only those given', async () => {
    expect(
      await levr(
        'github on-demand set --direction inbound --comments off --labels on --children off --attachments metadata_only --max-bytes 1024 --priority on',
      ),
    ).toBe(0);
    expect(writes()).toHaveLength(1);
    expect(writes()[0]).toMatchObject({
      method: 'PATCH',
      path: { provider: 'github', connectionId: 'c-1' },
    });
    expect(writes()[0]?.body).toEqual({
      on_demand_direction: 'inbound',
      on_demand_sync_comments: false,
      on_demand_sync_labels: true,
      on_demand_include_children: false,
      attachment_policy: 'metadata_only',
      attachment_max_bytes: 1024,
      on_demand_sync_priority: true,
    });

    await levr('jira on-demand set --comments on');
    expect(writes()[1]?.body).toEqual({ on_demand_sync_comments: true });
  });

  it.each([
    ['--pause', true],
    ['--resume', false],
  ])('%s alone sends only paused', async (flag, value) => {
    paused = !value;
    expect(await levr(`jira on-demand set ${flag}`)).toBe(0);
    expect(writes()[0]?.body).toEqual({ paused: value });
    expect(paused).toBe(value);
  });

  it.each([
    '--pause --comments off',
    '--resume --max-bytes 5',
    '--pause --resume',
    '--connection c-1',
    '--max-bytes 0',
    '--max-bytes 1.5',
    '--priority on',
  ])('jira set %s is refused here, sending nothing', async (flags) => {
    expect(await levr(`jira on-demand set ${flags}`)).not.toBe(0);
    expect(output).not.toBe('');
    expect(output).not.toContain('Settings saved.');
    expect(sent()).toEqual([]);
  });
});

describe('choosing the connection', () => {
  const enable = (provider: string) =>
    `${provider} on-demand enable --consent ${CURRENT_HASH}`;

  it('--connection is used as given, with no list call', async () => {
    expect(await levr(`${enable('jira')} --connection c-9`)).toBe(0);
    expect(sent().map(({ path }) => path?.['connectionId'])).toEqual(['c-9']);
  });

  it.each([
    ['jira', 'No Jira connection in this workspace.'],
    ['github', 'No GitHub connection in this workspace.'],
  ])(
    'zero connections: %s says so and changes nothing',
    async (provider, message) => {
      connections = [];
      expect(await levr(enable(provider))).toBe(1);
      expect(output).toContain(message);
      expect(sent()).toHaveLength(1);
    },
  );

  it.each([
    ['jira', 'site_url'],
    ['github', 'account_login'],
  ])(
    'several %s connections: lists each and asks for --connection',
    async (provider, field) => {
      connections = [
        { id: 'c-1', [field]: 'first' },
        { id: 'c-2', [field]: 'second' },
      ];
      expect(await levr(enable(provider))).toBe(1);
      expect(output).toContain('--connection <id>');
      expect(output).toContain('c-1  first');
      expect(output).toContain('c-2  second');
      expect(sent()).toHaveLength(1);
    },
  );

  it('a 403 from the list asks for --connection and changes nothing', async () => {
    refuse = {
      '/v1/jira/installations': { status: 403, error: { message: 'no' } },
    };
    expect(await levr(enable('jira'))).toBe(1);
    expect(output).toContain(
      'Pass --connection <id>: this account cannot list connections.',
    );
    expect(sent()).toHaveLength(1);
  });

  it('an unreadable list is an error, never "no connection"', async () => {
    request.mockResolvedValue(ok('<html>'));
    expect(await levr(enable('jira'))).toBe(1);
    expect(output).toContain('Listing connections failed');
    expect(sent()).toHaveLength(1);
  });

  it('connects to the workspace --workspace-id names', async () => {
    expect(await levr('jira on-demand disable --workspace-id ws-7')).toBe(0);
    expect(connect).toHaveBeenCalledWith(expect.anything(), 'ws-7');
  });

  it('leaves the workspace to connect when --workspace-id is absent', async () => {
    expect(await levr('jira on-demand disable')).toBe(0);
    expect(connect).toHaveBeenCalledWith(expect.anything(), undefined);
  });

  it('sends nothing when the login fails', async () => {
    connect.mockResolvedValue(false);
    await levr(enable('jira'));
    expect(sent()).toEqual([]);
  });
});
