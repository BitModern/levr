import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockSetConfig } = vi.hoisted(() => ({ mockSetConfig: vi.fn() }));

vi.mock('@levr-one/sdk', () => ({
  client: { setConfig: mockSetConfig },
  importCreateV1: vi.fn(),
}));

vi.mock('./ci-detect.js', () => ({
  getCiMetadata: vi.fn(),
  detectSource: vi.fn(),
}));

import { importCreateV1 } from '@levr-one/sdk';
import type { CiEnvironment } from '@levr/ci-env';
import { version } from '../../package.json' with { type: 'json' };
import { getCiMetadata } from './ci-detect.js';
import { configureClient, uploadImport } from './sdk-client.js';

const mockImportCreate = vi.mocked(importCreateV1);

// internal — the wire field names are what the server's exactly-one rule
// reads; a misspelt key would 400 every push while routing tests stay green.
describe('uploadImport request body', () => {
  beforeEach(() => {
    mockImportCreate.mockReset();
    mockImportCreate.mockResolvedValue({
      data: { status: 'completed' },
    } as never);
  });

  const file = new Blob(['<testsuites/>']);

  it('sends a source UUID as automation_source_id and no name', async () => {
    await uploadImport({
      file,
      fileName: 'r.xml',
      automationSourceId: 'src-uuid',
    });

    const body = mockImportCreate.mock.calls[0]![0].body;
    expect(body.automation_source_id).toBe('src-uuid');
    expect(body.automation_source).toBeUndefined();
  });

  it('sends a source name as automation_source and no UUID', async () => {
    await uploadImport({
      file,
      fileName: 'r.xml',
      automationSource: 'backend-unit',
    });

    const body = mockImportCreate.mock.calls[0]![0].body;
    expect(body.automation_source).toBe('backend-unit');
    expect(body.automation_source_id).toBeUndefined();
  });

  // internal: ignored server-side since internal, so never sent.
  it('never sends parent_folder_id or update_mode', async () => {
    await uploadImport({
      file,
      fileName: 'r.xml',
      automationSource: 'backend-unit',
    });

    const body = mockImportCreate.mock.calls[0]![0].body as Record<
      string,
      unknown
    >;
    expect(body).not.toHaveProperty('parent_folder_id');
    expect(body).not.toHaveProperty('update_mode');
  });
});

// internal (plan internal D2): the CLI names itself and its CI in the
// User-Agent, so staff analytics can classify CI pushes as automated.
describe('configureClient User-Agent', () => {
  const mockCi = vi.mocked(getCiMetadata);
  const auth = { token: 'tok' } as Parameters<typeof configureClient>[0];

  function userAgentSent(): string | undefined {
    const config = mockSetConfig.mock.calls.at(-1)?.[0] as
      | { headers?: Record<string, string> }
      | undefined;
    return config?.headers?.['User-Agent'];
  }

  beforeEach(() => {
    mockSetConfig.mockReset();
    mockCi.mockReset();
  });

  it('sends levr-cli/<version> (ci=github_actions) on GitHub Actions', () => {
    mockCi.mockReturnValue({
      ci_provider: 'github_actions',
    } as CiEnvironment);
    configureClient(auth, 'ws-1');
    expect(userAgentSent()).toBe(`levr-cli/${version} (ci=github_actions)`);
  });

  it('sends ci=generic_ci when only CI=true is set', () => {
    mockCi.mockReturnValue({ ci_provider: 'generic_ci' } as CiEnvironment);
    configureClient(auth);
    expect(userAgentSent()).toBe(`levr-cli/${version} (ci=generic_ci)`);
  });

  it('sends ci=local off CI', () => {
    mockCi.mockReturnValue(undefined);
    configureClient(auth);
    expect(userAgentSent()).toBe(`levr-cli/${version} (ci=local)`);
  });

  it('keeps the base URL, auth and workspace it already set', () => {
    mockCi.mockReturnValue(undefined);
    configureClient(auth, 'ws-1');
    const config = mockSetConfig.mock.calls.at(-1)?.[0] as {
      auth: () => string;
      workspaceId?: string;
      baseUrl?: string;
    };
    expect(config.auth()).toBe('tok');
    expect(config.workspaceId).toBe('ws-1');
    expect(typeof config.baseUrl).toBe('string');
  });
});

// internal: the requests as they leave, through the real SDK client.
describe('import requests on the wire', () => {
  const sent: Request[] = [];
  let reply: () => Promise<Response>;
  let cli: typeof import('./sdk-client.js');

  beforeEach(async () => {
    sent.length = 0;
    vi.stubEnv('LEVR_URL', 'https://levr.test');
    vi.mocked(getCiMetadata).mockReturnValue(undefined);
    vi.stubGlobal(
      'fetch',
      (request: Request, init?: { signal?: AbortSignal }) => {
        sent.push(request);
        return new Promise<Response>((resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new Error('aborted')),
          );
          reply().then(resolve, reject);
        });
      },
    );
    vi.doUnmock('@levr-one/sdk');
    vi.resetModules();
    cli = await import('./sdk-client.js');
    cli.configureClient(
      { token: 'tok' } as Parameters<typeof configureClient>[0],
      'ws-1',
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('asks for a queued import and still names the CLI', async () => {
    const queued = { id: 'job-1', status: 'queued', status_url: '/x' };
    reply = () => Promise.resolve(Response.json(queued, { status: 202 }));

    const result = await cli.uploadImport({
      file: new Blob(['<testsuites/>']),
      fileName: 'r.xml',
      automationSource: 'e2e',
    });

    expect(result).toEqual(queued);
    expect(sent[0]!.headers.get('Prefer')).toBe('respond-async');
    expect(sent[0]!.headers.get('User-Agent')).toBe(
      `levr-cli/${version} (ci=local)`,
    );
    expect(sent[0]!.headers.get('Authorization')).toBe('Bearer tok');
  });

  it('reads a job with its results, signed and in the workspace', async () => {
    const job = { id: 'job-1', status: 'completed' };
    reply = () => Promise.resolve(Response.json(job));

    const read = await cli.getImport(
      'job-1',
      true,
      new AbortController().signal,
    );

    expect(read).toMatchObject({ status: 200, data: job });
    expect(sent[0]!.url).toBe(
      'https://levr.test/v1/imports/job-1?include_results=true',
    );
    expect(sent[0]!.headers.get('Authorization')).toBe('Bearer tok');
    expect(sent[0]!.headers.get('Workspace-Id')).toBe('ws-1');
    expect(sent[0]!.headers.get('User-Agent')).toMatch(/^levr-cli\//);
  });

  it('asks for no results when none are needed', async () => {
    reply = () => Promise.resolve(Response.json({ status: 'queued' }));
    await cli.getImport('job-1', false, new AbortController().signal);
    expect(sent[0]!.url).toBe('https://levr.test/v1/imports/job-1');
  });

  it('returns an HTTP error as a value', async () => {
    reply = () =>
      Promise.resolve(Response.json({ message: 'no' }, { status: 404 }));
    const read = await cli.getImport(
      'job-1',
      false,
      new AbortController().signal,
    );
    expect(read).toMatchObject({ status: 404, error: { message: 'no' } });
    expect(read.data).toBeUndefined();
  });

  it('stops a hung read when the signal aborts', async () => {
    reply = () => new Promise<Response>(() => {});
    const controller = new AbortController();
    const read = cli.getImport('job-1', false, controller.signal);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    controller.abort();
    await expect(read).rejects.toThrow('aborted');
  });
});
