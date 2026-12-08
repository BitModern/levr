import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { LocalContext } from '../context.js';
import type { ExportCommandFlags } from './export.js';

vi.mock('@levr-one/sdk', () => ({
  tabularTransferExportStreamV1: vi.fn(),
  tabularTransferExportV1: vi.fn(),
}));
vi.mock('../utils/connect.js', () => ({
  connect: vi.fn().mockResolvedValue(true),
}));
vi.mock('./resolve-team.js', () => ({
  resolveTeamId: vi
    .fn()
    .mockResolvedValue({ teamId: 'team-uuid', source: 'team-key' }),
}));

import {
  tabularTransferExportStreamV1,
  tabularTransferExportV1,
} from '@levr-one/sdk';
import {
  EXPORT_STREAM_ROUTE,
  buildExportRequest,
  defaultOut,
  exportHandler,
  resolveFormat,
} from './exportHandler.js';

const stream = vi.mocked(tabularTransferExportStreamV1);
const RUN = '01a10000-0000-7000-8000-0000000000c1';
const DS = '01a10000-0000-7000-8000-0000000000d1';

function flags(extra: Partial<ExportCommandFlags> = {}): ExportCommandFlags {
  return {
    entity: 'issue',
    'sheets-new': false,
    'include-descendants': false,
    'no-attachments': false,
    verbose: false,
    ...extra,
  };
}

function ctx() {
  const errors: string[] = [];
  const lines: string[] = [];
  const stdout = new PassThrough();
  const chunks: Buffer[] = [];
  stdout.on('data', (c: Buffer) => chunks.push(c));
  const c = {
    process: { exitCode: 0, stdout },
    logger: {
      error: (m: string) => errors.push(m),
      info: (m: string) => lines.push(m),
      success: (m: string) => lines.push(m),
      warning: vi.fn(),
      debug: vi.fn(),
      setVerbose: vi.fn(),
    },
  } as unknown as LocalContext;
  return { c, errors, lines, out: () => Buffer.concat(chunks).toString() };
}

/** A web stream that yields `parts`, then ends or errors (an aborted connection). */
function body(parts: string[], abort = false): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      await Promise.resolve();
      const next = parts.shift();
      if (next !== undefined) {
        controller.enqueue(new TextEncoder().encode(next));
        return;
      }
      if (abort) controller.error(new TypeError('terminated'));
      else controller.close();
    },
  });
}

function streamed(parts: string[], abort = false) {
  return {
    data: body(parts, abort),
    error: undefined,
    response: { status: 200 },
  } as never;
}

describe('exportHandler (internal D8, DD23)', () => {
  let dir: string;

  beforeEach(() => {
    vi.clearAllMocks();
    dir = mkdtempSync(join(tmpdir(), 'levr-export-test-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it(`calls the uncapped stream route (${EXPORT_STREAM_ROUTE}) and writes <out> only after a clean end`, async () => {
    const out = join(dir, 'issues.ndjson');
    stream.mockResolvedValueOnce(streamed(['{"a":1}\n', '{"a":2}\n']));
    const { c } = ctx();
    await exportHandler.call(c, flags({ out, 'team-key': 'ENG' }));
    expect(c.process.exitCode).toBe(0);
    expect(readFileSync(out, 'utf8')).toBe('{"a":1}\n{"a":2}\n');
    expect(existsSync(`${out}.partial`)).toBe(false);
    expect(stream).toHaveBeenCalledTimes(1);
    expect(stream.mock.calls[0]![0]).toMatchObject({
      path: { entity: 'issue' },
      parseAs: 'stream',
      body: { format: 'ndjson', filter: { team_id: 'team-uuid' } },
    });
  });

  it('an aborted connection deletes the .partial file, writes no <out>, and exits 1', async () => {
    const out = join(dir, 'issues.csv');
    stream.mockResolvedValueOnce(streamed(['id,title\n', 'x,y\n'], true));
    const { c, errors } = ctx();
    await exportHandler.call(c, flags({ out, ids: RUN }));
    expect(c.process.exitCode).toBe(1);
    expect(errors.join('\n')).toContain('export failed partway');
    expect(existsSync(out)).toBe(false);
    expect(existsSync(`${out}.partial`)).toBe(false);
  });

  it('an unwritable --out exits 1 with the same cleanup', async () => {
    const out = join(dir, 'missing-dir', 'issues.csv');
    stream.mockResolvedValueOnce(streamed(['id\n']));
    const { c, errors } = ctx();
    await exportHandler.call(c, flags({ out, ids: RUN }));
    expect(c.process.exitCode).toBe(1);
    expect(errors.join('\n')).toContain('export failed partway');
    expect(existsSync(out)).toBe(false);
  });

  it('a non-2xx answer prints the server code and message, exits 1 and writes nothing', async () => {
    const out = join(dir, 'issues.csv');
    stream.mockResolvedValueOnce({
      data: undefined,
      error: {
        statusCode: 422,
        error_code: 'UNKNOWN_FILTER_FIELD',
        message: 'Unknown issue filter field "colour".',
      },
      response: { status: 422 },
    } as never);
    const { c, errors } = ctx();
    await exportHandler.call(c, flags({ out, filter: '{"colour":"red"}' }));
    expect(c.process.exitCode).toBe(1);
    expect(errors).toEqual([
      'UNKNOWN_FILTER_FIELD: Unknown issue filter field "colour".',
    ]);
    expect(existsSync(out)).toBe(false);
    expect(existsSync(`${out}.partial`)).toBe(false);
  });

  it('--out - streams to stdout', async () => {
    stream.mockResolvedValueOnce(streamed(['a,b\n', '1,2\n']));
    const { c, out } = ctx();
    await exportHandler.call(
      c,
      flags({ entity: 'data_set', 'data-set': DS, out: '-' }),
    );
    expect(c.process.exitCode).toBe(0);
    expect(out()).toBe('a,b\n1,2\n');
    expect(stream.mock.calls[0]![0]).toMatchObject({
      path: { entity: 'data_set' },
      body: { format: 'csv', filter: { data_set_id: DS } },
    });
  });

  it('--out - exits 1 on an aborted stream', async () => {
    stream.mockResolvedValueOnce(streamed(['a,b\n'], true));
    const { c, errors } = ctx();
    await exportHandler.call(c, flags({ out: '-', ids: RUN }));
    expect(c.process.exitCode).toBe(1);
    expect(errors.join('\n')).toContain('export failed partway');
  });

  it('--sheets-new goes to the Sheets export and prints the sheet URL', async () => {
    vi.mocked(tabularTransferExportV1).mockResolvedValueOnce({
      data: {
        sheet_url: 'https://docs.google.com/spreadsheets/d/abc',
        spreadsheet_id: 'abc',
      },
      error: undefined,
      response: { status: 200 },
    } as never);
    const { c, lines } = ctx();
    await exportHandler.call(
      c,
      flags({ 'sheets-new': true, 'sheets-title': 'ENG issues', ids: RUN }),
    );
    expect(lines.join('\n')).toContain(
      'https://docs.google.com/spreadsheets/d/abc',
    );
    expect(vi.mocked(tabularTransferExportV1).mock.calls[0]![0]).toMatchObject({
      body: {
        format: 'sheets',
        sheets_target: { mode: 'new', title: 'ENG issues' },
      },
    });
    expect(stream).not.toHaveBeenCalled();
  });

  it('a Google error goes through printGoogleError (connect link, exit 1)', async () => {
    vi.mocked(tabularTransferExportV1).mockResolvedValueOnce({
      data: undefined,
      error: {
        statusCode: 422,
        code: 'GOOGLE_NOT_CONNECTED',
        message: 'Connect Google first.',
        connect_url: 'https://ai.levr.one/w/acme/settings/google-sheets',
      },
      response: { status: 422 },
    } as never);
    const { c, errors, lines } = ctx();
    await exportHandler.call(
      c,
      flags({
        'sheets-url': 'https://docs.google.com/spreadsheets/d/XYZ_1/edit',
        ids: RUN,
      }),
    );
    expect(c.process.exitCode).toBe(1);
    expect(errors[0]).toContain('GOOGLE_NOT_CONNECTED');
    expect(lines.join('\n')).toContain('levr google connect');
    expect(vi.mocked(tabularTransferExportV1).mock.calls[0]![0]).toMatchObject({
      body: { sheets_target: { mode: 'existing', spreadsheet_id: 'XYZ_1' } },
    });
  });

  describe('the request body', () => {
    it('--format sheets passes --sheets-title and --sheets-url through (internal)', async () => {
      expect(resolveFormat(flags({ format: 'sheets' }))).toBe('sheets');
      expect(
        await buildExportRequest(
          flags({ format: 'sheets', 'sheets-title': 'ENG issues', ids: RUN }),
          'sheets',
        ),
      ).toMatchObject({
        format: 'sheets',
        sheets_target: { mode: 'new', title: 'ENG issues' },
      });
      expect(
        await buildExportRequest(
          flags({
            format: 'sheets',
            'sheets-url': 'https://docs.google.com/spreadsheets/d/XYZ_1/edit',
            ids: RUN,
          }),
          'sheets',
        ),
      ).toMatchObject({
        sheets_target: { mode: 'existing', spreadsheet_id: 'XYZ_1' },
      });
      expect(
        await buildExportRequest(
          flags({ format: 'sheets', ids: RUN }),
          'sheets',
        ),
      ).toMatchObject({ sheets_target: { mode: 'new' } });
    });

    it('any --sheets-* flag selects Sheets, --sheets-title included', () => {
      expect(resolveFormat(flags({ 'sheets-title': 'T' }))).toBe('sheets');
      expect(resolveFormat(flags({ 'sheets-new': true }))).toBe('sheets');
      expect(
        resolveFormat(
          flags({ 'sheets-url': 'https://docs.google.com/spreadsheets/d/X' }),
        ),
      ).toBe('sheets');
    });

    it('infers the format from --out, csv otherwise', () => {
      expect(resolveFormat(flags({ out: 'a.xlsx' }))).toBe('xlsx');
      expect(resolveFormat(flags({ out: 'a.yml' }))).toBe('yaml');
      expect(resolveFormat(flags({ out: '-' }))).toBe('csv');
      expect(resolveFormat(flags({ out: 'a.zip' }))).toBe('csv');
      expect(resolveFormat(flags({ out: 'a.csv', format: 'json' }))).toBe(
        'json',
      );
      expect(resolveFormat(flags({ 'sheets-new': true }))).toBe('sheets');
    });

    it('accepts the flags buildCliCommand emits: --ids, --filter, --include-descendants', async () => {
      expect(
        await buildExportRequest(
          flags({
            filter: '{"priority":"$in:1,2"}',
            'include-descendants': true,
          }),
          'csv',
        ),
      ).toEqual({
        format: 'csv',
        filter: { priority: '$in:1,2' },
        include_descendants: true,
      });
      expect(
        await buildExportRequest(flags({ ids: `${RUN}, ${DS}` }), 'csv'),
      ).toEqual({ format: 'csv', ids: [RUN, DS] });
    });

    it("--filter '{}' (the whole Issues view, as the web app's hand-off writes it) sends an empty filter, never no selection", async () => {
      expect(await buildExportRequest(flags({ filter: '{}' }), 'csv')).toEqual({
        format: 'csv',
        filter: {},
      });
      // With ids, an empty filter is a second selection: refused, never
      // silently dropped (F-244).
      await expect(
        buildExportRequest(flags({ filter: '{}', ids: RUN }), 'csv'),
      ).rejects.toThrow(/not both/);
      await expect(
        buildExportRequest(
          flags({ entity: 'run', run: RUN, filter: '{}' }),
          'csv',
        ),
      ).rejects.toThrow(/not both/);
      // No --filter at all is still no filter.
      expect(await buildExportRequest(flags({}), 'csv')).toEqual({
        format: 'csv',
      });
    });

    it('passes the new Issues view fields through untouched (the server owns the allowlist)', async () => {
      const filter = {
        workflow_state_id: `$in:${RUN}`,
        due_date: '$btw:2026-11-01,2026-11-30',
        started_at: '$gte:2026-11-01',
        canceled_at: '$null:true',
      };
      expect(
        await buildExportRequest(
          flags({ filter: JSON.stringify(filter) }),
          'csv',
        ),
      ).toEqual({ format: 'csv', filter });
    });

    it('--run selects a run by UUID (ids) or TR-n (filter.identifier)', async () => {
      expect(
        await buildExportRequest(flags({ entity: 'run', run: RUN }), 'csv'),
      ).toMatchObject({ ids: [RUN] });
      expect(
        await buildExportRequest(flags({ entity: 'run', run: 'tr-7' }), 'csv'),
      ).toMatchObject({ filter: { identifier: 'TR-7' } });
    });

    it('maps the attachment flags', async () => {
      expect(
        await buildExportRequest(flags({ attachments: 'bundle' }), 'csv'),
      ).toMatchObject({ attachments: 'bundle' });
      expect(
        await buildExportRequest(flags({ attachments: 'urls' }), 'csv'),
      ).toMatchObject({ attachments: 'urls' });
      expect(
        await buildExportRequest(flags({ 'no-attachments': true }), 'csv'),
      ).toMatchObject({ include_attachments: false });
    });

    it('a .zip --out is an attachment bundle; a bundle needs a .zip --out (F-059)', async () => {
      expect(
        await buildExportRequest(
          flags({ entity: 'test', out: 'tests.zip' }),
          'csv',
        ),
      ).toMatchObject({ format: 'csv', attachments: 'bundle' });
      expect(
        await buildExportRequest(
          flags({ attachments: 'bundle', out: 'issues.ZIP' }),
          'csv',
        ),
      ).toMatchObject({ attachments: 'bundle' });
      // stdout and the default name stay as they were.
      expect(
        await buildExportRequest(
          flags({ attachments: 'bundle', out: '-' }),
          'csv',
        ),
      ).toMatchObject({ attachments: 'bundle' });
      expect(
        await buildExportRequest(flags({ out: 'issues.csv' }), 'csv'),
      ).not.toHaveProperty('attachments');
      // No --out: the default name of a bundle is a .zip (F-242).
      expect(defaultOut('test', 'csv', true)).toBe('test-export.zip');
      expect(defaultOut('issue', 'xlsx', false)).toBe('issue-export.xlsx');
    });

    it('refuses --attachments bundle on a Google Sheets export (F-251)', async () => {
      for (const extra of [
        { 'sheets-new': true },
        { 'sheets-url': 'https://docs.google.com/spreadsheets/d/X' },
        { format: 'sheets' as const },
      ]) {
        await expect(
          buildExportRequest(
            flags({ ...extra, ids: RUN, attachments: 'bundle' }),
            'sheets',
          ),
        ).rejects.toThrow(/Google Sheets export cannot carry one/);
      }
      // urls still goes through.
      expect(
        await buildExportRequest(
          flags({ 'sheets-new': true, ids: RUN, attachments: 'urls' }),
          'sheets',
        ),
      ).toMatchObject({ attachments: 'urls' });
    });

    it.each([
      [{ filter: 'not json' }, /valid JSON/],
      [{ filter: '[1]' }, /JSON object/],
      [{ ids: RUN, 'team-key': 'ENG' }, /not both/],
      [{ entity: 'test', project: RUN }, /--project applies to issue and run/],
      [{ entity: 'issue', 'data-set': DS }, /--data-set applies to data_set/],
      [{ filter: '{"team_id":"a"}', 'team-key': 'ENG' }, /already sets/],
      [{ 'no-attachments': true, attachments: 'bundle' }, /contradict/],
      [{ attachments: 'bundle', out: 'tests.csv' }, /writes a \.zip/],
      [{ entity: 'run', out: 'runs.zip' }, /only tests and issues/],
      [{ entity: 'data_set', out: 'rows.zip' }, /only tests and issues/],
      [{ 'no-attachments': true, out: 'issues.zip' }, /attachment bundle/],
      [{ attachments: 'urls', out: 'issues.zip' }, /attachment bundle/],
    ] as Array<[Partial<ExportCommandFlags>, RegExp]>)(
      'refuses %o before any request',
      async (extra, message) => {
        await expect(buildExportRequest(flags(extra), 'csv')).rejects.toThrow(
          message,
        );
      },
    );
  });
});
