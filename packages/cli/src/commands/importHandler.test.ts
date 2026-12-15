import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import type { LocalContext } from '../context.js';
import type { ImportCommandFlags } from './import.js';

vi.mock('../utils/connect.js', () => ({
  connect: vi.fn().mockResolvedValue(true),
}));
vi.mock('./resolve-team.js', () => ({
  resolveTeamId: vi
    .fn()
    .mockResolvedValue({ teamId: 'team-uuid', source: 'team-key' }),
}));
vi.mock('../utils/sdk-client.js', () => ({
  uploadAttachment: vi.fn(),
}));
vi.mock('../utils/transfer-api.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/transfer-api.js')>()),
  getTargets: vi.fn().mockResolvedValue([]),
  previewSheetsImport: vi.fn(),
  commitSheetsImport: vi.fn(),
}));
vi.mock('@levr/tabular/read', async (importOriginal) => {
  const real = await importOriginal<typeof import('@levr/tabular/read')>();
  return { ...real, readTabularPreview: vi.fn(real.readTabularPreview) };
});
vi.mock('../utils/session-client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/session-client.js')>()),
  proposeMapping: vi.fn(),
  openSession: vi.fn(),
  getSession: vi.fn(),
  sendBatch: vi.fn(),
  completeSession: vi.fn(),
}));

import { readTabularPreview } from '@levr/tabular/read';
import {
  EXIT_PARTIAL,
  MAX_BATCH_BYTES,
  attachmentSummary,
  batchByteLimit,
  clampBatchSize,
  columnsOfSessionMapping,
  csvReadOptions,
  formatTotals,
  importHandler,
  testStartDetector,
  runOption,
  warnLargeYaml,
} from './importHandler.js';
import { uploadAttachment } from '../utils/sdk-client.js';
import {
  completeSession,
  getSession,
  openSession,
  proposeMapping,
  sendBatch,
} from '../utils/session-client.js';
import { TransferApiError } from '../utils/transfer-api.js';

const SESSION = '01a10000-0000-7000-8000-0000000000a1';

function flags(extra: Partial<ImportCommandFlags> = {}): ImportCommandFlags {
  return {
    entity: 'test',
    'dry-run': false,
    'match-by-title': false,
    force: false,
    'confirm-vendor-writes': false,
    yes: true,
    verbose: false,
    'team-key': 'ENG',
    ...extra,
  };
}

function ctx() {
  const errors: string[] = [];
  const lines: string[] = [];
  const warnings: string[] = [];
  const c = {
    process: {
      exitCode: 0,
      stdout: { write: vi.fn(() => true) },
      stderr: { write: vi.fn(() => true) },
    },
    logger: {
      error: (m: string) => errors.push(m),
      info: (m: string) => lines.push(m),
      warning: (m: string) => warnings.push(m),
      success: (m: string) => lines.push(m),
      debug: vi.fn(),
      setVerbose: vi.fn(),
    },
  } as unknown as LocalContext;
  return { c, errors, lines, warnings };
}

type SentBatch = {
  seq: number;
  rows: Record<string, unknown>[];
  commit: boolean;
  last?: boolean;
};

function sent(): SentBatch[] {
  return vi.mocked(sendBatch).mock.calls.map(([, , batch]) => batch);
}

describe('importHandler (internal D8)', () => {
  let dir: string;

  function csvFile(name: string, rows: number, header = 'name'): string {
    const path = join(dir, name);
    const lines = [header];
    for (let i = 1; i <= rows; i++) lines.push(`r${i}`);
    writeFileSync(path, `${lines.join('\n')}\n`);
    return path;
  }

  function sha(path: string): string {
    return createHash('sha256').update(readFileSync(path)).digest('hex');
  }

  beforeEach(() => {
    vi.clearAllMocks();
    dir = mkdtempSync(join(tmpdir(), 'levr-import-test-'));
    vi.mocked(proposeMapping).mockResolvedValue({
      column_mapping: { name: 'test_name' },
      value_mapping_proposals: {},
      unmapped: [],
      warnings: [],
    });
    vi.mocked(openSession).mockResolvedValue({
      session_id: SESSION,
      expires_at: '2026-10-27T00:00:00.000Z',
    });
    vi.mocked(sendBatch).mockImplementation((_e, _id, batch) =>
      Promise.resolve({
        seq: batch.seq,
        results: [],
        totals: { created: batch.rows.length },
      }),
    );
    vi.mocked(completeSession).mockResolvedValue({
      status: 'completed',
      totals: { created: 1 },
      retained_until: 'x',
    });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('never buffers the file into a Blob (DD28)', () => {
    const source = readFileSync(
      new URL('./importHandler.ts', import.meta.url),
      'utf8',
    );
    expect(source).not.toContain('new Blob(');
    expect(source).not.toContain('fileToBlob');
    expect(source).toContain('streamTabularRows(');
  });

  it('decodes a CSV that is not UTF-8 with the detected encoding, and names it (TestQuality legacy import)', async () => {
    // "Vidéo •Scope" in Mac Roman (é 0x8E, • 0xA5) with CR line endings.
    const path = join(dir, 'mac.csv');
    writeFileSync(
      path,
      Buffer.concat([
        Buffer.from('name\rVid'),
        Buffer.from([0x8e]),
        Buffer.from('o '),
        Buffer.from([0xa5]),
        Buffer.from('Scope\r'),
      ]),
    );
    const { c, lines, warnings } = ctx();
    await importHandler.call(c, flags(), path);
    expect(c.process.exitCode).toBe(0);
    expect(sent().flatMap((b) => b.rows)).toEqual([{ name: 'Vidéo •Scope' }]);
    expect(lines.join('\n')).toContain('mac.csv (csv, macintosh): 1 data rows');
    expect(warnings.join('\n')).not.toContain('encoding');
  });

  it('--mapping-file (YAML): its encoding reaches every read, its columns sit under --map, its options reach the session', async () => {
    // "Привет" in windows-1251: detection might guess another single-byte
    // encoding; the mapping file says which.
    const path = join(dir, 'cp1251.csv');
    writeFileSync(
      path,
      Buffer.concat([
        Buffer.from('name,Notes,Case ID\n'),
        Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]),
        Buffer.from(',x,7\n'),
      ]),
    );
    const mappingPath = join(dir, 'tq.mapping.yaml');
    writeFileSync(
      mappingPath,
      [
        'columns:',
        '  Notes: steps',
        '  Absent Column: labels',
        'values:',
        '  test_priority: { P1: Highest }',
        'options:',
        '  encoding: windows-1251',
        '  key_column: Case ID',
        '  folder_delimiter: /',
        '  other_team_action: share',
        '',
      ].join('\n'),
    );
    vi.mocked(proposeMapping).mockResolvedValue({
      column_mapping: { name: 'test_name', Notes: null, 'Case ID': null },
      value_mapping_proposals: {},
      unmapped: [],
      warnings: [],
    });
    const { c, lines } = ctx();
    await importHandler.call(
      c,
      flags({ 'mapping-file': mappingPath, map: ['Notes=test_description'] }),
      path,
    );
    expect(c.process.exitCode).toBe(0);
    expect(vi.mocked(readTabularPreview).mock.calls[0]![2]).toMatchObject({
      encoding: 'windows-1251',
    });
    expect(sent().flatMap((b) => b.rows)[0]).toMatchObject({ name: 'Привет' });
    const [, body] = vi.mocked(openSession).mock.calls[0]!;
    expect(body).toMatchObject({
      // --map wins over the file's Notes: steps.
      mapping: { name: 'test_name', Notes: 'test_description' },
      value_map: { test_priority: { P1: 'Highest' } },
      options: {
        key_column: 'Case ID',
        folder_delimiter: '/',
        other_team_action: 'share',
      },
    });
    expect(lines.join('\n')).toContain('"Absent Column" is not a column');
  });

  it('F-405: --value-map is merged over the --mapping-file values, explicit winning per value', async () => {
    const path = csvFile('values.csv', 1);
    const mappingPath = join(dir, 'tq.mapping.yaml');
    writeFileSync(
      mappingPath,
      [
        'values:',
        '  test_priority: { P1: Highest, P2: High }',
        '  is_automated: { "1": automated }',
        '',
      ].join('\n'),
    );
    const valueMapPath = join(dir, 'extra.json');
    writeFileSync(
      valueMapPath,
      JSON.stringify({
        test_priority: { P1: 'Critical' },
        status: { ok: 'Pass' },
      }),
    );
    vi.mocked(proposeMapping).mockResolvedValue({
      column_mapping: { name: 'test_name' },
      value_mapping_proposals: {},
      unmapped: [],
      warnings: [],
    });
    const { c } = ctx();
    await importHandler.call(
      c,
      flags({ 'mapping-file': mappingPath, 'value-map': valueMapPath }),
      path,
    );
    expect(c.process.exitCode).toBe(0);
    const [, body] = vi.mocked(openSession).mock.calls[0]!;
    expect(body.value_map).toEqual({
      test_priority: { P1: 'Critical', P2: 'High' },
      is_automated: { '1': 'automated' },
      status: { ok: 'Pass' },
    });
  });

  it('--mapping-file options.delimiter splits a semicolon CSV on every read (no refusal)', async () => {
    const path = join(dir, 'semi.csv');
    writeFileSync(path, 'name;Notes\nOne, with a comma;x\n"Two; quoted";y\n');
    const mappingPath = join(dir, 'semi.mapping.yaml');
    writeFileSync(mappingPath, 'options:\n  delimiter: ";"\n');
    vi.mocked(proposeMapping).mockResolvedValue({
      column_mapping: { name: 'test_name', Notes: null },
      value_mapping_proposals: {},
      unmapped: [],
      warnings: [],
    });
    const { c, errors } = ctx();
    await importHandler.call(c, flags({ 'mapping-file': mappingPath }), path);
    expect(errors).toEqual([]);
    expect(c.process.exitCode).toBe(0);
    expect(vi.mocked(readTabularPreview).mock.calls[0]![2]).toMatchObject({
      delimiter: ';',
    });
    expect(sent().flatMap((b) => b.rows)).toEqual([
      { name: 'One, with a comma', Notes: 'x' },
      { name: 'Two; quoted', Notes: 'y' },
    ]);
    // A read option, not a session option.
    const [, body] = vi.mocked(openSession).mock.calls[0]!;
    expect(body.options).not.toHaveProperty('delimiter');
  });

  it('csvReadOptions carries the encoding and delimiter, and nothing unset', () => {
    expect(csvReadOptions({})).toEqual({});
    expect(
      csvReadOptions({ encoding: 'windows-1252', delimiter: '\t' }),
    ).toEqual({ encoding: 'windows-1252', delimiter: '\t' });
  });

  it('--mapping-file with an unknown key fails before anything is sent', async () => {
    const file = csvFile('cases.csv', 2);
    const mappingPath = join(dir, 'bad.yml');
    writeFileSync(mappingPath, 'options:\n  delimeter: ";"\n');
    const { c, errors } = ctx();
    await importHandler.call(c, flags({ 'mapping-file': mappingPath }), file);
    expect(c.process.exitCode).toBe(1);
    expect(errors.join('\n')).toMatch(/Unknown key in options: delimeter/);
    expect(vi.mocked(openSession)).not.toHaveBeenCalled();
  });

  it('warns when the encoding of a non-UTF-8 CSV is a guess', async () => {
    const path = join(dir, 'guess.csv');
    writeFileSync(path, Buffer.from([...Buffer.from('name\n'), 0xe9, 0x0a]));
    const { c, warnings } = ctx();
    await importHandler.call(c, flags(), path);
    expect(warnings.join('\n')).toMatch(/not UTF-8 .* set the encoding option/);
  });

  it('streams the file in batches with seq 1, 2, 3 and opens the session with source_sha256 and batch_size', async () => {
    const file = csvFile('cases.csv', 5);
    const { c } = ctx();
    await importHandler.call(c, flags({ 'batch-size': 2 }), file);
    expect(c.process.exitCode).toBe(0);
    expect(sent().map((b) => b.seq)).toEqual([1, 2, 3]);
    expect(sent().map((b) => b.rows.length)).toEqual([2, 2, 1]);
    // F-005: only the final batch says it is the last.
    expect(sent().map((b) => b.last === true)).toEqual([false, false, true]);
    expect(sent().every((b) => b.commit)).toBe(true);
    expect(sent().flatMap((b) => b.rows.map((r) => r['name']))).toEqual([
      'r1',
      'r2',
      'r3',
      'r4',
      'r5',
    ]);
    expect(vi.mocked(openSession)).toHaveBeenCalledTimes(1);
    const [entity, body] = vi.mocked(openSession).mock.calls[0]!;
    expect(entity).toBe('test');
    expect(body).toMatchObject({
      mapping: { name: 'test_name' },
      dry_run: false,
      format: 'csv',
      file_name: 'cases.csv',
      source_sha256: sha(file),
      batch_size: 2,
      options: { team_id: 'team-uuid' },
    });
    expect(vi.mocked(completeSession)).toHaveBeenCalledWith('test', SESSION);
  });

  it('F-055: a committed import prints the in-app import log link the server returns', async () => {
    const file = csvFile('cases.csv', 2);
    const url = `https://ai.levr.one/w/acme/imports/test/${SESSION}`;
    vi.mocked(completeSession).mockResolvedValue({
      status: 'completed',
      totals: { created: 2 },
      retained_until: 'x',
      log_url: url,
    });
    const { c, lines } = ctx();
    await importHandler.call(c, flags(), file);
    expect(c.process.exitCode).toBe(0);
    expect(lines).toContain(`Import log: ${url}`);
    const imported = lines.findIndex((l) => l.startsWith('Imported:'));
    expect(lines.indexOf(`Import log: ${url}`)).toBeGreaterThan(imported);
  });

  it('F-055: no link line when the server sends none (older server, no app URL)', async () => {
    const file = csvFile('cases.csv', 1);
    vi.mocked(completeSession).mockResolvedValue({
      status: 'completed',
      totals: { created: 1 },
      retained_until: 'x',
      log_url: null,
    });
    const { c, lines } = ctx();
    await importHandler.call(c, flags(), file);
    expect(lines.some((l) => l.startsWith('Import log:'))).toBe(false);
  });

  it('F-055: a dry run prints no import log link', async () => {
    const file = csvFile('cases.csv', 1);
    vi.mocked(getSession).mockResolvedValue({
      vendor_writes_used: {},
    } as never);
    vi.mocked(completeSession).mockResolvedValue({
      status: 'completed',
      totals: { created: 1 },
      retained_until: 'x',
      log_url: `https://ai.levr.one/w/acme/imports/test/${SESSION}`,
    });
    const { c, lines } = ctx();
    await importHandler.call(c, flags({ 'dry-run': true }), file);
    expect(lines.some((l) => l.startsWith('Import log:'))).toBe(false);
  });

  it('--dry-run opens a dry-run session and sends every batch with commit: false', async () => {
    const file = csvFile('cases.csv', 3);
    vi.mocked(getSession).mockResolvedValue({
      vendor_writes_used: { jira: 3 },
    } as never);
    const { c, lines } = ctx();
    await importHandler.call(
      c,
      flags({ 'dry-run': true, 'batch-size': 2 }),
      file,
    );
    expect(vi.mocked(openSession).mock.calls[0]![1]).toMatchObject({
      dry_run: true,
    });
    expect(sent().length).toBe(2);
    expect(sent().every((b) => b.commit === false)).toBe(true);
    expect(lines.join('\n')).toContain('Nothing was written');
    expect(lines.join('\n')).toContain('jira 3');
    expect(c.process.exitCode).toBe(0);
  });

  it('--resume continues at next_seq and skips exactly rows_applied rows, whatever --batch-size is now (R4-07)', async () => {
    const file = csvFile('big.csv', 7);
    vi.mocked(getSession).mockResolvedValue({
      session_id: SESSION,
      entity: 'test',
      status: 'open',
      dry_run: false,
      last_seq: 2,
      next_seq: 3,
      // The first run used batches of 2: four rows are applied.
      rows_applied: 4,
      source_sha256: sha(file),
      batch_size: 2,
      totals: {},
      expires_at: 'x',
      vendor_write_estimate: null,
      vendor_writes_used: {},
    });
    const { c } = ctx();
    await importHandler.call(
      c,
      flags({ resume: SESSION, 'batch-size': 5 }),
      file,
    );
    expect(c.process.exitCode).toBe(0);
    expect(vi.mocked(openSession)).not.toHaveBeenCalled();
    // F-224: the mapping is re-read only to find where tests start; it is
    // never confirmed or sent again.
    expect(vi.mocked(proposeMapping)).toHaveBeenCalledTimes(1);
    expect(sent().map((b) => b.seq)).toEqual([3]);
    expect(sent()[0]!.rows.map((r) => r['name'])).toEqual(['r5', 'r6', 'r7']);
    // F-005: the resumed run's final batch is the session's last.
    expect(sent()[0]!.last).toBe(true);
  });

  it('--resume refuses a file whose sha256 differs (RESUME_SOURCE_MISMATCH)', async () => {
    const file = csvFile('big.csv', 3);
    vi.mocked(getSession).mockResolvedValue({
      session_id: SESSION,
      next_seq: 2,
      rows_applied: 1,
      source_sha256: 'f'.repeat(64),
      dry_run: false,
    } as never);
    const { c, errors } = ctx();
    await importHandler.call(c, flags({ resume: SESSION }), file);
    expect(c.process.exitCode).toBe(1);
    expect(errors.join('\n')).toContain('RESUME_SOURCE_MISMATCH');
    expect(vi.mocked(sendBatch)).not.toHaveBeenCalled();
  });

  it('a SESSION_EXPIRED batch stops the import, exit 1, without suggesting --resume', async () => {
    const file = csvFile('cases.csv', 3);
    vi.mocked(sendBatch).mockRejectedValueOnce(
      new TransferApiError(410, 'SESSION_EXPIRED', 'expired', {
        error_code: 'SESSION_EXPIRED',
      }),
    );
    const { c, errors, lines } = ctx();
    await importHandler.call(c, flags(), file);
    expect(c.process.exitCode).toBe(1);
    expect(errors.join('\n')).toContain('re-run the import');
    expect([...errors, ...lines].join('\n')).not.toContain('--resume');
    expect(vi.mocked(completeSession)).not.toHaveBeenCalled();
  });

  it('a SEQ_CONFLICT batch prints the session id for --resume, exit 1', async () => {
    const file = csvFile('cases.csv', 3);
    vi.mocked(sendBatch).mockRejectedValueOnce(
      new TransferApiError(409, 'SEQ_CONFLICT', 'other rows', {
        error_code: 'SEQ_CONFLICT',
      }),
    );
    const { c, lines } = ctx();
    await importHandler.call(c, flags(), file);
    expect(c.process.exitCode).toBe(1);
    expect(lines.join('\n')).toContain(`--resume ${SESSION}`);
  });

  it('--entity run sends options.run and the team; --entity data_set sends the set name and key column and no team', async () => {
    const file = csvFile('rows.csv', 1);
    await importHandler.call(
      ctx().c,
      flags({ entity: 'run', run: 'tr-12' }),
      file,
    );
    expect(vi.mocked(openSession).mock.calls[0]).toEqual([
      'run',
      expect.objectContaining({
        options: { team_id: 'team-uuid', run: { identifier: 'TR-12' } },
      }),
    ]);
    expect(vi.mocked(proposeMapping).mock.calls[0]![0]).toBe('run');

    vi.mocked(openSession).mockClear();
    await importHandler.call(
      ctx().c,
      flags({
        entity: 'data_set',
        'data-set-name': 'Login matrix',
        'key-column': 'name',
        'team-key': undefined,
      }),
      file,
    );
    expect(vi.mocked(openSession).mock.calls[0]).toEqual([
      'data_set',
      expect.objectContaining({
        options: { data_set_name: 'Login matrix', key_column: 'name' },
      }),
    ]);
  });

  it('--match-by-title, --source and --force reach the session as given', async () => {
    const file = csvFile('issues.csv', 1, 'title');
    await importHandler.call(
      ctx().c,
      flags({
        entity: 'issue',
        'match-by-title': true,
        source: 'jira:ENG',
        force: true,
      }),
      file,
    );
    expect(vi.mocked(openSession).mock.calls[0]![1]).toMatchObject({
      source: 'jira:ENG',
      options: { team_id: 'team-uuid', match_by_title: true, force: true },
    });
  });

  it('--confirm-vendor-writes confirms the estimate of a dry run made in the same invocation', async () => {
    const file = csvFile('issues.csv', 2, 'title');
    const DRY = '01a10000-0000-7000-8000-0000000000d1';
    vi.mocked(openSession)
      .mockResolvedValueOnce({ session_id: DRY, expires_at: 'x' })
      .mockResolvedValueOnce({ session_id: SESSION, expires_at: 'x' });
    vi.mocked(getSession).mockResolvedValue({
      vendor_writes_used: { jira: 2 },
    } as never);
    const { c } = ctx();
    await importHandler.call(
      c,
      flags({ entity: 'issue', 'confirm-vendor-writes': true }),
      file,
    );
    const opens = vi.mocked(openSession).mock.calls.map(([, b]) => b);
    expect(opens[0]).toMatchObject({ dry_run: true });
    expect(opens[1]).toMatchObject({
      dry_run: false,
      dry_run_session_id: DRY,
      confirm_vendor_writes: true,
    });
    expect(sent().map((b) => b.commit)).toEqual([false, true]);
  });

  it('a .zip bundle uploads each referenced attachment once and pairs attachment_staged_ids by position', async () => {
    const zip = new JSZip();
    zip.file(
      'test.csv',
      'name,attachment_filenames\n' +
        'one,https://example.com/x.png|attachments/a/shot.png\n' +
        'two,shot.png\n',
    );
    zip.file('attachments/a/shot.png', Buffer.from('PNGDATA'));
    zip.file('manifest.json', '{}');
    const path = join(dir, 'tests.zip');
    writeFileSync(
      path,
      await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }),
    );
    vi.mocked(proposeMapping).mockResolvedValue({
      column_mapping: {
        name: 'test_name',
        attachment_filenames: 'attachment_filenames',
      },
      value_mapping_proposals: {},
      unmapped: [],
      warnings: [],
    });
    vi.mocked(uploadAttachment).mockResolvedValue({
      status: 201,
      data: { id: 'staged-1' } as never,
    });
    const { c } = ctx();
    await importHandler.call(c, flags(), path);
    expect(c.process.exitCode).toBe(0);
    expect(vi.mocked(uploadAttachment)).toHaveBeenCalledTimes(1);
    const upload = vi.mocked(uploadAttachment).mock.calls[0]![0];
    expect(upload.related_type).toBe('unlinked');
    expect(Buffer.from(await upload.file.arrayBuffer()).toString()).toBe(
      'PNGDATA',
    );
    expect(vi.mocked(openSession).mock.calls[0]![1]).toMatchObject({
      format: 'zip',
      file_name: 'tests.zip',
    });
    const rows = sent()[0]!.rows;
    expect(rows[0]).toEqual({
      name: 'one',
      attachment_filenames: 'attachments/a/shot.png|https://example.com/x.png',
      attachment_staged_ids: 'staged-1',
    });
    expect(rows[1]).toEqual({
      name: 'two',
      attachment_filenames: 'shot.png',
      attachment_staged_ids: 'staged-1',
    });
  });

  it('refuses a file and --sheets-url together, and neither', async () => {
    const a = ctx();
    await importHandler.call(
      a.c,
      flags({ 'sheets-url': 'https://x' }),
      'f.csv',
    );
    expect(a.c.process.exitCode).toBe(1);
    const b = ctx();
    await importHandler.call(b.c, flags());
    expect(b.c.process.exitCode).toBe(1);
  });

  it('warns before reading a yaml file larger than 50 MB, and only then', () => {
    const big = ctx();
    warnLargeYaml(big.c, 'yaml', 50 * 1024 * 1024 + 1);
    expect(big.warnings.join('\n')).toMatch(/50 MB.*ndjson or csv/);
    const small = ctx();
    warnLargeYaml(small.c, 'yaml', 1024);
    warnLargeYaml(small.c, 'csv', 60 * 1024 * 1024);
    expect(small.warnings).toEqual([]);
  });

  it('clampBatchSize defaults to 500 and clamps to 1..1000 after a finite check', () => {
    expect(clampBatchSize(undefined)).toBe(500);
    expect(clampBatchSize(Number.NaN)).toBe(500);
    expect(clampBatchSize(5000)).toBe(1000);
    expect(clampBatchSize(0)).toBe(1);
    expect(clampBatchSize(250)).toBe(250);
  });

  it('runOption sends --run as an object: id, identifier or name (D11)', () => {
    expect(runOption('01a10000-0000-7000-8000-0000000000a1')).toEqual({
      id: '01a10000-0000-7000-8000-0000000000a1',
    });
    expect(runOption('tr-5')).toEqual({ identifier: 'TR-5' });
    expect(runOption('Nightly smoke')).toEqual({ name: 'Nightly smoke' });
  });

  // -------------------------------------------------------------------------
  // Review round 1 (internal F-005, F-014, F-059..F-066)
  // -------------------------------------------------------------------------

  function writeCsv(name: string, lines: string[]): string {
    const path = join(dir, name);
    writeFileSync(path, `${lines.join('\n')}\n`);
    return path;
  }

  function mapAs(columns: Record<string, string | null>) {
    vi.mocked(proposeMapping).mockResolvedValue({
      column_mapping: columns,
      value_mapping_proposals: {},
      unmapped: [],
      warnings: [],
    });
  }

  async function bundleWith(
    files: Record<string, string>,
    name = 'tests.zip',
  ): Promise<string> {
    const zip = new JSZip();
    for (const [p, body] of Object.entries(files)) zip.file(p, body);
    const path = join(dir, name);
    writeFileSync(
      path,
      await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }),
    );
    return path;
  }

  const LONG = [
    'row_type,test_key,test_name,method',
    'test,T-1,One,',
    'step,T-1,,a',
    'step,T-1,,b',
    'test,T-2,Two,',
    'step,T-2,,c',
    'test,T-3,Three,',
  ];

  it('F-005: a LONG-layout test never straddles a batch: batches are cut only before a test row', async () => {
    const file = writeCsv('long.csv', LONG);
    mapAs({
      row_type: 'row_type',
      test_key: 'test_key',
      test_name: 'test_name',
      method: 'method',
    });
    const { c } = ctx();
    await importHandler.call(c, flags({ 'batch-size': 2 }), file);
    expect(c.process.exitCode).toBe(0);
    expect(
      sent().map((b) =>
        b.rows.map((r) => [r['row_type'], r['test_key']].join(':')),
      ),
    ).toEqual([
      ['test:T-1', 'step:T-1', 'step:T-1'],
      ['test:T-2', 'step:T-2'],
      ['test:T-3'],
    ]);
  });

  it('F-005: --resume (no confirmed mapping) finds row_type by header and keeps cutting at test rows', async () => {
    const file = writeCsv('long.csv', LONG);
    // The proposal cannot be read: the detector falls back to header names.
    vi.mocked(proposeMapping).mockRejectedValue(new Error('offline'));
    vi.mocked(getSession).mockResolvedValue({
      session_id: SESSION,
      next_seq: 2,
      rows_applied: 3,
      source_sha256: sha(file),
      dry_run: false,
    } as never);
    const { c } = ctx();
    await importHandler.call(
      c,
      flags({ resume: SESSION, 'batch-size': 1 }),
      file,
    );
    expect(
      sent().map((b) =>
        b.rows.map((r) => [r['row_type'], r['test_key']].join(':')),
      ),
    ).toEqual([['test:T-2', 'step:T-2'], ['test:T-3']]);
    expect(sent().map((b) => b.seq)).toEqual([2, 3]);
    expect(sent().map((b) => b.last === true)).toEqual([false, true]);
  });

  // F-224: a file whose headers are not named like the targets.
  const RENAMED = [
    'Summary,Action',
    'Login,',
    ',open app',
    ',type password',
    'Logout,',
    ',tap menu',
  ];
  const RESUMED = {
    session_id: SESSION,
    next_seq: 1,
    rows_applied: 0,
    dry_run: false,
  };

  it('F-224: --resume finds where tests start from the server mapping, not header names: --batch-size holds, no false split warning', async () => {
    const file = writeCsv('renamed.csv', RENAMED);
    mapAs({ Summary: 'test_name', Action: 'steps' });
    vi.mocked(getSession).mockResolvedValue({
      ...RESUMED,
      source_sha256: sha(file),
    } as never);
    const { c, warnings } = ctx();
    await importHandler.call(
      c,
      flags({ resume: SESSION, 'batch-size': 1 }),
      file,
    );
    expect(c.process.exitCode).toBe(0);
    expect(sent().map((b) => b.rows.map((r) => r['Summary']))).toEqual([
      ['Login', '', ''],
      ['Logout', ''],
    ]);
    expect(warnings.join('\n')).not.toContain('larger than one batch');
    // A sample of the first rows, never a full preview pass (F-065).
    expect(vi.mocked(readTabularPreview)).not.toHaveBeenCalled();
    expect(vi.mocked(proposeMapping).mock.calls[0]![1]).toEqual([
      'Summary',
      'Action',
    ]);
  });

  it("F-224: --resume prefers the session's stored mapping (flat or columns form) over a new proposal", async () => {
    const file = writeCsv('renamed.csv', RENAMED);
    for (const mapping of [
      { Summary: 'test_name', Action: 'steps' },
      {
        columns: [
          { originalName: 'Summary', targetProperty: 'test_name' },
          { originalName: 'Action', targetProperty: 'steps' },
        ],
      },
    ]) {
      vi.mocked(sendBatch).mockClear();
      vi.mocked(proposeMapping).mockClear();
      vi.mocked(getSession).mockResolvedValue({
        ...RESUMED,
        source_sha256: sha(file),
        mapping,
      } as never);
      const { c } = ctx();
      await importHandler.call(
        c,
        flags({ resume: SESSION, 'batch-size': 1 }),
        file,
      );
      expect(vi.mocked(proposeMapping)).not.toHaveBeenCalled();
      expect(sent().map((b) => b.rows.length)).toEqual([3, 2]);
    }
  });

  it('F-224: --resume applies --map over the proposal, as the open did; the resume hint carries --map and --mapping-file', async () => {
    const file = writeCsv('renamed.csv', RENAMED);
    mapAs({ Summary: null, Action: 'steps' });
    vi.mocked(getSession).mockResolvedValue({
      ...RESUMED,
      source_sha256: sha(file),
    } as never);
    const { c } = ctx();
    await importHandler.call(
      c,
      flags({ resume: SESSION, 'batch-size': 1, map: ['Summary=test_name'] }),
      file,
    );
    expect(sent().map((b) => b.rows.length)).toEqual([3, 2]);

    vi.mocked(sendBatch).mockReset();
    vi.mocked(sendBatch).mockRejectedValueOnce(
      new TransferApiError(409, 'SEQ_CONFLICT', 'other rows', {
        error_code: 'SEQ_CONFLICT',
      }),
    );
    const saved = join(dir, 'my mapping.json');
    writeFileSync(saved, JSON.stringify({ mapping: { Summary: 'test_name' } }));
    const second = ctx();
    await importHandler.call(
      second.c,
      flags({ map: ['Summary=test_name'], 'mapping-file': saved }),
      file,
    );
    const hint = second.lines.find((l) => l.includes('--resume'))!;
    expect(hint).toContain('--map Summary=test_name');
    expect(hint).toContain(`--mapping-file '${saved}'`);
  });

  it('F-224: with no column mapped to a start target, every row may start a batch (--batch-size holds, no false warning)', async () => {
    const file = writeCsv('unmapped.csv', ['Title', 'a', 'b', 'c']);
    mapAs({ Title: 'description' });
    const { c, warnings } = ctx();
    await importHandler.call(c, flags({ 'batch-size': 1 }), file);
    expect(sent().map((b) => b.rows.length)).toEqual([1, 1, 1]);
    expect(warnings.join('\n')).not.toContain('larger than one batch');
    const noTargets = testStartDetector('test', { Title: 'description' })!;
    expect([{ Title: 'a' }, { Title: '' }].map(noTargets)).toEqual([
      true,
      true,
    ]);
    const byName = testStartDetector('test', null)!;
    expect([{ Summary: 'a' }, { Summary: '' }].map(byName)).toEqual([
      true,
      true,
    ]);
  });

  it('F-224: columnsOfSessionMapping reads both stored forms and refuses anything else', () => {
    expect(columnsOfSessionMapping({ A: 'test_name', B: null, C: 3 })).toEqual({
      A: 'test_name',
      B: null,
    });
    expect(
      columnsOfSessionMapping({
        columns: [
          { originalName: 'A', targetProperty: 'test_key' },
          { originalName: 'B', targetProperty: null },
          { targetProperty: 'x' },
        ],
      }),
    ).toEqual({ A: 'test_key', B: null });
    expect(columnsOfSessionMapping(null)).toBeNull();
    expect(columnsOfSessionMapping([])).toBeNull();
    expect(columnsOfSessionMapping({})).toBeNull();
  });

  it('F-312: a stored mapping column named __proto__ is kept, in both forms', () => {
    // JSON.parse makes "__proto__" an own key, as the session response does.
    const flat = columnsOfSessionMapping(
      JSON.parse('{"__proto__":"test_name","B":"step_action"}'),
    );
    expect(flat).not.toBeNull();
    expect(Object.keys(flat!)).toEqual(['__proto__', 'B']);
    expect(Object.prototype.hasOwnProperty.call(flat, '__proto__')).toBe(true);
    expect(flat!['__proto__']).toBe('test_name');

    const columns = columnsOfSessionMapping({
      columns: [{ originalName: '__proto__', targetProperty: 'test_key' }],
    });
    expect(columns).not.toBeNull();
    expect(Object.keys(columns!)).toEqual(['__proto__']);
    expect(columns!['__proto__']).toBe('test_key');

    // A __proto__ column mapped to null (dropped) is kept too, and never
    // re-parents the result.
    const dropped = columnsOfSessionMapping(
      JSON.parse('{"__proto__":null,"A":"test_name"}'),
    );
    expect(Object.keys(dropped!)).toEqual(['__proto__', 'A']);
    expect(dropped!['__proto__']).toBeNull();
  });

  it('F-005: the start detector mirrors the assembler for keyed (SEMI-LONG) and keyless files; other entities have none', () => {
    const keyed = testStartDetector('test', {
      Key: 'test_key',
      Step: 'steps',
    })!;
    expect(
      [
        { Key: 'A', Step: '1' },
        { Key: 'A', Step: '2' },
        { Key: '', Step: '3' },
        { Key: 'B', Step: '1' },
      ].map(keyed),
    ).toEqual([true, false, false, true]);
    const keyless = testStartDetector('test', { Name: 'test_name' })!;
    expect([{ Name: 'x' }, { Name: '' }, { Name: 'y' }].map(keyless)).toEqual([
      true,
      false,
      true,
    ]);
    expect(testStartDetector('issue', { a: 'title' })).toBeNull();
  });

  it('F-005: a test larger than the server cap is split, with a warning', async () => {
    const lines = ['row_type,test_name,method', 'test,Huge,'];
    for (let i = 0; i < 1001; i++) lines.push(`step,,s${i}`);
    const file = writeCsv('huge.csv', lines);
    mapAs({ row_type: 'row_type', test_name: 'test_name', method: 'method' });
    const { c, warnings } = ctx();
    await importHandler.call(c, flags({ 'batch-size': 10 }), file);
    expect(sent().map((b) => b.rows.length)).toEqual([1000, 2]);
    expect(warnings.join('\n')).toMatch(/split across batches/);
  });

  const zephyrXml = (tests: string) =>
    `<project><projectKey>SA</projectKey><testCases>${tests}</testCases></project>`;

  it('F-017: a .zip holding test.xml imports its tests, as the web import does', async () => {
    const path = await bundleWith({
      'test.xml': zephyrXml(
        '<testCase key="SA-T1"><name>One</name></testCase>',
      ),
      'manifest.json': '{}',
    });
    mapAs({ Key: 'test_key', Name: 'test_name' });
    const { c, errors } = ctx();
    await importHandler.call(c, flags(), path);
    expect(errors).toEqual([]);
    expect(c.process.exitCode).toBe(0);
    expect(vi.mocked(openSession).mock.calls[0]![1]).toMatchObject({
      format: 'zip',
    });
    expect(sent()[0]!.rows[0]).toMatchObject({ Key: 'SA-T1', Name: 'One' });
  });

  it('F-018: XML for any entity but tests is refused before mapping, with the server message', async () => {
    const file = join(dir, 'export.xml');
    writeFileSync(file, zephyrXml(''));
    const plain = ctx();
    await importHandler.call(plain.c, flags({ entity: 'issue' }), file);
    expect(plain.c.process.exitCode).toBe(1);
    expect(plain.errors).toEqual([
      'Could not parse xml file "export.xml": an XML file can be imported only as tests (a Zephyr Scale test case export), not as issues.',
    ]);
    const forced = ctx();
    const csv = csvFile('data.csv', 1);
    await importHandler.call(
      forced.c,
      flags({ entity: 'data_set', format: 'xml' }),
      csv,
    );
    expect(forced.errors[0]).toMatch(/not as data sets\.$/);
    const zipped = ctx();
    const path = await bundleWith({ 'issue.xml': zephyrXml('') });
    await importHandler.call(zipped.c, flags({ entity: 'issue' }), path);
    expect(zipped.errors[0]).toMatch(/xml file "issue\.xml".*not as issues\.$/);
    expect(vi.mocked(proposeMapping)).not.toHaveBeenCalled();
    expect(vi.mocked(openSession)).not.toHaveBeenCalled();
  });

  it('F-016: an XML test whose row is over the batch limit fails before any session opens, naming the test', async () => {
    const mib = 'x'.repeat(1024 * 1024);
    const rows = Array.from(
      { length: 8 },
      () =>
        `<testDataRow><testDataColumns><testData index="0"><name>v</name><value>${mib}</value></testData></testDataColumns></testDataRow>`,
    ).join('');
    const file = join(dir, 'big.xml');
    writeFileSync(
      file,
      zephyrXml(
        `<testCase key="SA-T1"><name>Small</name></testCase><testCase key="SA-T2"><name>Huge</name><testDataWrapper>${rows}</testDataWrapper></testCase>`,
      ),
    );
    mapAs({ Key: 'test_key', Name: 'test_name' });
    const { c, errors } = ctx();
    await importHandler.call(c, flags(), file);
    expect(c.process.exitCode).toBe(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^ROW_TOO_LARGE: test SA-T2 \(row 2\)/);
    expect(errors[0]).toContain('7 MiB');
    expect(vi.mocked(openSession)).not.toHaveBeenCalled();
    expect(vi.mocked(sendBatch)).not.toHaveBeenCalled();
  });

  it('F-016: any other file never sends a row over the batch limit', async () => {
    // A 1 KiB limit, so a small file has an over-limit row: a real 7 MiB
    // CSV field takes seconds to parse on a busy CI runner.
    batchByteLimit.bytes = 1024;
    try {
      const file = writeCsv('wide.csv', [
        'name,body',
        'small,a',
        `big,${'y'.repeat(1024)}`,
      ]);
      mapAs({ name: 'test_name', body: 'test_description' });
      const { c, errors } = ctx();
      await importHandler.call(c, flags(), file);
      expect(c.process.exitCode).toBe(1);
      expect(errors[0]).toMatch(/^ROW_TOO_LARGE: row 2 is /);
      // Nothing was sent: not the big row, and not the small one before it.
      expect(vi.mocked(sendBatch)).not.toHaveBeenCalled();
    } finally {
      batchByteLimit.bytes = MAX_BATCH_BYTES;
    }
  });

  it('F-014: --dry-run on a bundle uploads nothing and sends the rows unchanged', async () => {
    const path = await bundleWith({
      'test.csv': 'name,attachment_filenames\none,attachments/a/shot.png\n',
      'attachments/a/shot.png': 'PNG',
      'manifest.json': '{}',
    });
    mapAs({ name: 'test_name', attachment_filenames: 'attachment_filenames' });
    vi.mocked(getSession).mockResolvedValue({
      vendor_writes_used: {},
    } as never);
    const { c, lines } = ctx();
    await importHandler.call(c, flags({ 'dry-run': true }), path);
    expect(c.process.exitCode).toBe(0);
    expect(vi.mocked(uploadAttachment)).not.toHaveBeenCalled();
    expect(sent()[0]!.rows[0]).toEqual({
      name: 'one',
      attachment_filenames: 'attachments/a/shot.png',
    });
    expect(lines.join('\n')).toContain('would upload: 1');
  });

  it('F-065: --resume on a bundle finds the references column per row, with no extra pass over the file', async () => {
    const path = await bundleWith({
      'test.csv': 'name,Attachment Filenames\none,shot.png\n',
      'attachments/a/shot.png': 'PNG',
    });
    vi.mocked(getSession).mockResolvedValue({
      session_id: SESSION,
      next_seq: 1,
      rows_applied: 0,
      source_sha256: sha(path),
      dry_run: false,
    } as never);
    vi.mocked(uploadAttachment).mockResolvedValue({
      status: 201,
      data: { id: 'staged-9' } as never,
    });
    const { c } = ctx();
    await importHandler.call(c, flags({ resume: SESSION }), path);
    expect(c.process.exitCode).toBe(0);
    expect(vi.mocked(readTabularPreview)).not.toHaveBeenCalled();
    expect(sent()[0]!.rows[0]).toMatchObject({
      'Attachment Filenames': 'shot.png',
      attachment_staged_ids: 'staged-9',
    });
  });

  it('F-066: a bundle whose data file fails to inflate leaves no temp dir behind', async () => {
    const zip = new JSZip();
    zip.file('test.csv', 'name\n' + 'row\n'.repeat(50));
    const buf = await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
    });
    // Corrupt the data file's deflate stream (the first local entry).
    const start = 30 + buf.readUInt16LE(26) + buf.readUInt16LE(28);
    buf.fill(0xff, start, start + buf.readUInt32LE(18));
    const path = join(dir, 'bad.zip');
    writeFileSync(path, buf);
    // A private temp dir: other test files use the shared one (internal).
    const temp = join(dir, 'tmp');
    mkdirSync(temp);
    // TMPDIR on POSIX, TEMP and TMP on Windows.
    for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, temp);
    try {
      expect(tmpdir()).toBe(temp);
      const { c, errors } = ctx();
      await importHandler.call(c, flags(), path);
      expect(c.process.exitCode).toBe(1);
      expect(errors.join('\n')).toContain('MALFORMED_ZIP');
      expect(readdirSync(temp)).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(vi.mocked(openSession)).not.toHaveBeenCalled();
  });

  it('F-060: the --resume hint carries --workspace-id and --format', async () => {
    const file = writeCsv('cases.txt', ['name', 'a']);
    vi.mocked(sendBatch).mockRejectedValueOnce(
      new TransferApiError(409, 'SEQ_CONFLICT', 'other rows', {
        error_code: 'SEQ_CONFLICT',
      }),
    );
    const { c, lines } = ctx();
    await importHandler.call(
      c,
      flags({ 'workspace-id': 'ws-2', format: 'csv' }),
      file,
    );
    const hint = lines.find((l) => l.includes('--resume'))!;
    expect(hint).toContain('--workspace-id ws-2');
    expect(hint).toContain('--format csv');
    expect(hint).toContain(`--resume ${SESSION}`);
  });

  it('F-061: a failure in the --confirm-vendor-writes estimate never suggests resuming the dry-run session', async () => {
    const file = csvFile('issues.csv', 2, 'title');
    const DRY = '01a10000-0000-7000-8000-0000000000d1';
    vi.mocked(openSession).mockResolvedValueOnce({
      session_id: DRY,
      expires_at: 'x',
    });
    vi.mocked(sendBatch).mockRejectedValueOnce(
      new TransferApiError(409, 'SEQ_CONFLICT', 'other rows', {
        error_code: 'SEQ_CONFLICT',
      }),
    );
    const { c, lines } = ctx();
    await importHandler.call(
      c,
      flags({ entity: 'issue', 'confirm-vendor-writes': true }),
      file,
    );
    expect(c.process.exitCode).toBe(1);
    expect(lines.join('\n')).not.toContain('--resume');
    expect(lines.join('\n')).toContain('Re-run the import');
  });

  it('F-061: resuming a dry-run session from a committed invocation warns that nothing is written', async () => {
    const file = csvFile('cases.csv', 2);
    vi.mocked(getSession).mockResolvedValue({
      session_id: SESSION,
      next_seq: 1,
      rows_applied: 0,
      source_sha256: sha(file),
      dry_run: true,
      vendor_writes_used: {},
    } as never);
    const { c, warnings } = ctx();
    await importHandler.call(c, flags({ resume: SESSION }), file);
    expect(warnings.join('\n')).toMatch(/DRY RUN/);
  });

  it('F-062: a committed import with failed rows exits 2; a dry run with them exits 0', async () => {
    const file = csvFile('cases.csv', 2);
    vi.mocked(sendBatch).mockImplementation((_e, _id, batch) =>
      Promise.resolve({
        seq: batch.seq,
        results: [{ row: 2, action: 'failed', error: 'bad priority' }],
        totals: { created: 1 },
      }),
    );
    const committed = ctx();
    await importHandler.call(committed.c, flags(), file);
    expect(committed.c.process.exitCode).toBe(EXIT_PARTIAL);

    vi.mocked(getSession).mockResolvedValue({
      vendor_writes_used: {},
    } as never);
    const dry = ctx();
    await importHandler.call(dry.c, flags({ 'dry-run': true }), file);
    expect(dry.c.process.exitCode).toBe(0);
  });
});

describe('formatTotals', () => {
  it('internal F-031: folders that hold no test are listed apart from created, only when there are some', () => {
    expect(formatTotals({ created: 6, folders_created: 1 }, 'test')).toBe(
      'created 6 / updated 0 / unchanged 0 / conflict 0 / ambiguous 0 / skipped 0 / folders_created 1',
    );
    expect(formatTotals({ created: 6 }, 'test')).not.toContain(
      'folders_created',
    );
  });
});

describe('attachmentSummary', () => {
  it('an import that wrote no row says nothing was attached', () => {
    expect(attachmentSummary(24, { unchanged: 30 })).toBe(
      'Attachment files sent: 24. No row changed, so none were attached.',
    );
  });

  it('an import that wrote rows says files already held are not re-attached', () => {
    expect(attachmentSummary(24, { created: 2, unchanged: 28 })).toBe(
      'Attachment files sent: 24. A file an item already has is not attached again.',
    );
  });

  it('no files sent', () => {
    expect(attachmentSummary(0, { created: 3 })).toBe(
      'Attachment files sent: 0.',
    );
  });
});
