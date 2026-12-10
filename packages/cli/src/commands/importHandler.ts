/**
 * `levr import` (internal D8; DD22, DD28).
 *
 * The file is read HERE, streamed row by row with the shared tabular readers
 * (`@levr/tabular/read`, never the package root), and sent to an import
 * session in batches: the CLI never holds the whole file and has no row or
 * byte cap. A `.zip` bundle is opened locally and each attachment it names
 * is uploaded on its own (`utils/bundle-attachments.ts`). A Google Sheets URL
 * is read by the server, through the caller's own web Google connection.
 *
 *   1. mapping   headers + a 50-row sample → mapping-proposals; confirmed
 *                interactively, or pinned by --map / --mapping-file /
 *                --value-map / --yes (a non-interactive run takes it as is)
 *   2. session   source_sha256 (a streaming hash of the file, computed
 *                before the first batch) and batch_size on open
 *   3. batches   { seq, rows, commit }, seq from 1; running totals printed
 *   4. complete  final totals
 *
 * Batches are cut at --batch-size rows, but a test import cuts only before a
 * row that STARTS a test (F-005): a LONG-layout test (a `test` row, then its
 * precondition and step rows) never straddles two batches, because the
 * server assembles each batch on its own. Only a test larger than the
 * server's cap (1,000 rows / 7 MiB) is split, with a warning. One ROW over
 * 7 MiB (a Zephyr XML test's data table) cannot be split: the import stops
 * with ROW_TOO_LARGE, for an XML file before any session opens (F-016).
 *
 * --dry-run streams every batch to a dry-run session (commit: false) and
 * writes nothing, attachments included: a bundle's files are not uploaded.
 * --resume reads next_seq, rows_applied and source_sha256,
 * refuses a different file (RESUME_SOURCE_MISMATCH), skips exactly
 * rows_applied rows (whatever --batch-size is now) and continues at next_seq.
 *
 * Exit codes: 0 when everything was imported (or a dry run finished); 1 when
 * the import failed or was refused; 2 when a committed import finished but
 * some rows failed or were skipped (conflict, ambiguous) or a bundle file was
 * not uploaded (F-062).
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import chalk from 'chalk';
import { mergeValueMaps } from '@levr/shared';
import { detectImportFormatFromName } from '@levr/tabular/formats';
import type {
  TabularImportFileFormat,
  TransferEntity,
} from '@levr/tabular/formats';
import {
  YAML_STREAMING_WARN_BYTES,
  encodingWarning,
  isTabularReadError,
  readTabularPreview,
  streamTabularRows,
} from '@levr/tabular/read';
import type { LocalContext } from '../context.js';
import type { ImportCommandFlags } from './import.js';
import { printGoogleError } from './googleError.js';
import { resolveTeamId } from './resolve-team.js';
import { connect } from '../utils/connect.js';
import { getTeamId } from '../utils/env.js';
import {
  ATTACHMENT_FILENAMES_COLUMN,
  BundleAttachmentUploader,
} from '../utils/bundle-attachments.js';
import {
  applyOverrides,
  assertKnownTargets,
  labelPrefixesOf,
  missingRequired,
  parseMapFlag,
  parseValueMap,
  buildMappingFile,
  loadMappingFile,
  presentOverrides,
  serializeMappingFile,
  sessionMapping,
} from '../utils/import-mapping.js';
import type {
  ColumnMapping,
  LoadedMappingFile,
  MapOverride,
} from '../utils/import-mapping.js';
import {
  completeSession,
  formatCounts,
  getSession,
  openSession,
  printSessionError,
  proposeMapping,
  sendBatch,
} from '../utils/session-client.js';
import type {
  BatchRowResult,
  OpenSessionBody,
  SessionStatus,
  SessionTotals,
} from '../utils/session-client.js';
import {
  TransferApiError,
  commitSheetsImport,
  getTargets,
  previewSheetsImport,
} from '../utils/transfer-api.js';
import type { TargetField } from '../utils/transfer-api.js';
import { BundleError, extractEntry, openBundle } from '../utils/zip-bundle.js';
import type { OpenedBundle } from '../utils/zip-bundle.js';

/** Rows per batch when --batch-size is not given. */
export const DEFAULT_BATCH_SIZE = 500;

/** The server's CLI batch cap: 1,000 rows and 8 MiB (D13). */
export const MAX_BATCH_ROWS = 1000;

/** Bytes of row JSON per batch, under the server's 8 MiB with headroom. */
export const MAX_BATCH_BYTES = 7 * 1024 * 1024;

/**
 * The byte limit the import enforces: MAX_BATCH_BYTES, except in a test that
 * lowers it to exercise the F-016 checks with a small file (a real over-limit
 * row takes seconds to parse on a busy CI runner). Restore it after.
 */
export const batchByteLimit = { bytes: MAX_BATCH_BYTES };

/** A committed import that finished with rows or attachments left out. */
export const EXIT_PARTIAL = 2;

/**
 * One row whose JSON alone is over MAX_BATCH_BYTES (F-016): no batch can
 * carry it, so the import stops instead of sending a request the server
 * refuses. A Zephyr Scale XML test's whole data table is one row.
 */
export class RowTooLargeError extends Error {}

/** The error for a row no batch can carry, naming its test and the limit. */
export function rowTooLargeError(
  row: Record<string, unknown>,
  rowNumber: number,
  bytes: number,
): RowTooLargeError {
  const key = ['Key', 'key', 'test_key']
    .map((k) => row[k])
    .find((v): v is string => typeof v === 'string' && v.trim() !== '');
  const mib = (n: number) => `${(n / (1024 * 1024)).toFixed(1)} MiB`;
  return new RowTooLargeError(
    `ROW_TOO_LARGE: ${key ? `test ${key} (row ${rowNumber})` : `row ${rowNumber}`} is ${mib(bytes)} of data, more than the ${batchByteLimit.bytes / (1024 * 1024)} MiB one import batch can carry, so it cannot be imported. Make its test data table smaller (or split it across tests) in the source, export again, and re-run the import.`,
  );
}

/**
 * The message the server gives an XML file for an entity other than tests
 * (backender `assertImportFormatFor`), so the CLI refuses it the same way
 * before reading the file or asking for a mapping (F-018).
 */
export function xmlEntityError(
  entity: TransferEntity,
  fileName: string,
): Error {
  return new Error(
    `Could not parse xml file "${fileName}": an XML file can be imported only as tests (a Zephyr Scale test case export), not as ${entity.replace(/_/g, ' ')}s.`,
  );
}

/** Mapping proposals read this many sample rows. */
const SAMPLE_ROWS = 50;

/** Conflict and ambiguous rows a dry run prints before summarising. */
const MAX_LISTED_ROWS = 50;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDENTIFIER = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]{2,10})?-\d+$/i;

/** --batch-size after a Number.isFinite check, clamped to the server cap. */
export function clampBatchSize(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) return DEFAULT_BATCH_SIZE;
  return Math.min(Math.max(Math.trunc(raw), 1), MAX_BATCH_ROWS);
}

/** `--run` as the session's `options.run` object (D11). */
export function runOption(value: string): Record<string, string> {
  const v = value.trim();
  if (UUID.test(v)) return { id: v };
  if (IDENTIFIER.test(v)) return { identifier: v.toUpperCase() };
  return { name: v };
}

/** A streaming sha256 of a file (never read whole). */
export async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest('hex');
}

const TOTAL_KEYS = [
  'created',
  'updated',
  'unchanged',
  'conflict',
  'ambiguous',
  'skipped',
] as const;

/** `created 3 / updated 1 / unchanged 0 / conflict 0 / ambiguous 0 / skipped 0`. */
export function formatTotals(
  totals: SessionTotals,
  entity: TransferEntity,
): string {
  const parts = TOTAL_KEYS.map((k) => `${k} ${totals[k] ?? 0}`);
  if (entity === 'run')
    parts.push(`tests_created ${totals['tests_created'] ?? 0}`);
  if (entity === 'data_set' && (totals['rows_appended'] ?? 0) > 0) {
    parts.push(`rows_appended ${totals['rows_appended'] ?? 0}`);
  }
  // internal: folders a test import made that hold no test.
  if ((totals['folders_created'] ?? 0) > 0) {
    parts.push(`folders_created ${totals['folders_created'] ?? 0}`);
  }
  return parts.join(' / ');
}

/**
 * The line a committed bundle import prints about its attachments. Every
 * bundle file is uploaded before the server compares rows, and the server
 * attaches a file only to a row it writes, never one the entity already
 * holds; the rest are swept with the other unused staged files. So the
 * count is what was SENT, and when no row was written the line says that
 * nothing was attached, instead of reading as 24 new attachments.
 */
export function attachmentSummary(
  uploaded: number,
  totals: SessionTotals,
): string {
  if (uploaded === 0) return 'Attachment files sent: 0.';
  const written =
    (totals['created'] ?? 0) +
    (totals['updated'] ?? 0) +
    (totals['rows_appended'] ?? 0) +
    (totals['tests_created'] ?? 0);
  return written === 0
    ? `Attachment files sent: ${uploaded}. No row changed, so none were attached.`
    : `Attachment files sent: ${uploaded}. A file an item already has is not attached again.`;
}

/** The mapping targets that tell where a test starts (the server's assembler). */
const TEST_START_TARGETS = ['row_type', 'test_key', 'test_id', 'test_name'];

/**
 * Whether each row, read in order, may START a batch (F-005). Mirrors the
 * server's test-case assembler: with `row_type` mapped (LONG), a `test` or
 * blank row starts a test; with a key mapped (SEMI-LONG), a row whose key is
 * set and differs from the last one (a blank key continues the current
 * test, as on the server); otherwise a row with a test name. Null for
 * entities whose rows each stand alone.
 *
 * `columns` is the mapping (file column → target): the confirmed one, or on
 * --resume the session's (`resumeColumns`). When it is null the columns
 * named like the targets are used. When no column maps to any start target
 * the detector cannot tell where a test starts, so every row may start a
 * batch (F-224): --batch-size is kept and no split warning is printed for a
 * split it cannot see. The server's F-005 carry keeps the tests whole.
 */
export function testStartDetector(
  entity: TransferEntity,
  columns: ColumnMapping | null,
): ((row: Record<string, unknown>) => boolean) | null {
  if (entity !== 'test') return null;
  let byTarget: Map<string, string> | null = null;
  const resolve = (row: Record<string, unknown>): Map<string, string> => {
    const map = new Map<string, string>();
    if (columns) {
      for (const [column, target] of Object.entries(columns)) {
        if (target && TEST_START_TARGETS.includes(target) && !map.has(target)) {
          map.set(target, column);
        }
      }
    } else {
      for (const key of Object.keys(row)) {
        const target = key.trim().toLowerCase().replace(/\s+/g, '_');
        if (TEST_START_TARGETS.includes(target) && !map.has(target)) {
          map.set(target, key);
        }
      }
    }
    return map;
  };
  const cell = (row: Record<string, unknown>, column: string | undefined) => {
    if (column === undefined) return '';
    const value = row[column];
    if (typeof value === 'string') return value.trim();
    return typeof value === 'number' || typeof value === 'boolean'
      ? String(value)
      : '';
  };
  let lastKey = '';
  return (row) => {
    byTarget ??= resolve(row);
    if (byTarget.size === 0) return true;
    if (byTarget.has('row_type')) {
      const type = cell(row, byTarget.get('row_type')).toLowerCase();
      return type === 'test' || type === '';
    }
    if (byTarget.has('test_key') || byTarget.has('test_id')) {
      const key =
        cell(row, byTarget.get('test_key')) ||
        cell(row, byTarget.get('test_id'));
      const starts = key !== '' && key !== lastKey;
      if (key !== '') lastKey = key;
      return starts;
    }
    return cell(row, byTarget.get('test_name')) !== '';
  };
}

/**
 * A session's stored mapping as file column → target: the flat form, or the
 * `{ columns: [{ originalName, targetProperty }] }` form (`sessionMapping`).
 * Null when it is neither. The result has no prototype, so a column named
 * `__proto__` is kept as a column, never routed to the prototype setter
 * (F-312).
 */
export function columnsOfSessionMapping(raw: unknown): ColumnMapping | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  if (Array.isArray(record['columns'])) {
    const out: ColumnMapping = Object.create(null) as ColumnMapping;
    for (const item of record['columns'] as unknown[]) {
      if (item === null || typeof item !== 'object') continue;
      const c = item as { originalName?: unknown; targetProperty?: unknown };
      if (typeof c.originalName !== 'string') continue;
      out[c.originalName] =
        typeof c.targetProperty === 'string' ? c.targetProperty : null;
    }
    return Object.keys(out).length > 0 ? out : null;
  }
  const out: ColumnMapping = Object.create(null) as ColumnMapping;
  for (const [column, target] of Object.entries(record)) {
    if (typeof target === 'string' || target === null) out[column] = target;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** A shell word: quoted unless it is plainly safe. */
function shellWord(word: string): string {
  return /^[\w@%+=:,./-]+$/.test(word)
    ? word
    : `'${word.replace(/'/g, `'\\''`)}'`;
}

/** Everything about the target an import writes into. */
interface ImportScope {
  options: OpenSessionBody['options'];
  /** --mapping-file, read and validated before anything else (null: none). */
  mappingFile: LoadedMappingFile | null;
  /** The `levr import …` prefix printed with a --resume hint. */
  command: string;
}

/** Where the rows are read from. */
interface LocalSource {
  /** The file the user named (the bundle itself for a .zip). */
  path: string;
  /** The tabular file the readers stream (the extracted data file for a bundle). */
  readPath: string;
  format: TabularImportFileFormat;
  /** The format the session records (`zip` for a bundle). */
  sessionFormat: OpenSessionBody['format'];
  bundle: OpenedBundle | null;
  tempDir: string | null;
  /** Reader options every pass uses (the mapping file's CSV encoding and delimiter). */
  readOptions: { encoding?: string; delimiter?: string };
}

function fail(ctx: LocalContext, message: string): void {
  ctx.logger.error(message);
  ctx.process.exitCode = 1;
}

function isInteractive(flags: ImportCommandFlags): boolean {
  return !flags.yes && process.stdin.isTTY === true;
}

async function ask(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question(question)).trim().toLowerCase();
    return answer === 'y' || answer === 'yes';
  } finally {
    rl.close();
  }
}

export async function importHandler(
  this: LocalContext,
  flags: ImportCommandFlags,
  file?: string,
): Promise<void> {
  if (flags.verbose) this.logger.setVerbose(true);

  if (!file && !flags['sheets-url']) {
    return fail(this, 'Provide a file path or --sheets-url.');
  }
  if (file && flags['sheets-url']) {
    return fail(this, 'Provide a file OR --sheets-url, not both.');
  }
  if (flags['sheets-url'] && flags.resume) {
    return fail(
      this,
      '--resume continues a file import; --sheets-url has none.',
    );
  }
  if (flags['data-set'] && !UUID.test(flags['data-set'])) {
    return fail(
      this,
      `--data-set takes a data set UUID; use --data-set-name "${flags['data-set']}" to name one.`,
    );
  }

  if (!(await connect(this, flags['workspace-id']))) return;

  let scope: ImportScope;
  try {
    scope = await resolveScope(this, flags, file);
  } catch (err) {
    return fail(this, err instanceof Error ? err.message : String(err));
  }

  if (flags['sheets-url']) {
    return importSheet(this, flags, scope);
  }

  let source: LocalSource;
  try {
    source = await openSource(this, flags, file!);
  } catch (err) {
    if (err instanceof BundleError) {
      return fail(this, `${err.code}: ${err.message}`);
    }
    return fail(this, err instanceof Error ? err.message : String(err));
  }
  source.readOptions = csvReadOptions(scope.mappingFile?.options ?? {});
  try {
    await importFile(this, flags, scope, source);
  } finally {
    if (source.tempDir) {
      await rm(source.tempDir, { recursive: true, force: true });
    }
  }
}

/**
 * The reader options a mapping file sets for every pass over a CSV: its
 * encoding and its field delimiter (`;`, a tab). The readers ignore both for
 * the other formats.
 */
export function csvReadOptions(options: {
  encoding?: string;
  delimiter?: string;
}): { encoding?: string; delimiter?: string } {
  return {
    ...(options.encoding ? { encoding: options.encoding } : {}),
    ...(options.delimiter !== undefined
      ? { delimiter: options.delimiter }
      : {}),
  };
}

/** The team, data set, run and matching options, as the session takes them. */
async function resolveScope(
  ctx: LocalContext,
  flags: ImportCommandFlags,
  file: string | undefined,
): Promise<ImportScope> {
  const entity = flags.entity;
  const options: OpenSessionBody['options'] = {};
  const mappingFile = flags['mapping-file']
    ? await loadMappingFile(
        flags['mapping-file'],
        await readFile(flags['mapping-file'], 'utf8'),
      )
    : null;
  const fileOptions = mappingFile?.options ?? {};
  for (const key of ['encoding', 'delimiter'] as const) {
    if (fileOptions[key] !== undefined && flags['sheets-url']) {
      ctx.logger.warning(
        `options.${key} applies to CSV files only; a Google Sheet ignores it.`,
      );
    }
  }
  const command = [
    'levr',
    'import',
    file ? shellWord(file) : '<file>',
    '--entity',
    entity,
  ];
  // --resume reconnects with these (F-060): the session lives in that
  // workspace, and a file whose format is not in its name needs --format.
  if (flags['workspace-id']) {
    command.push('--workspace-id', shellWord(flags['workspace-id']));
  }
  if (flags.format && flags.format !== 'sheets') {
    command.push('--format', flags.format);
  }
  // --resume re-reads the mapping with these to find where tests start
  // (F-224) when the session does not return its own.
  if (flags['mapping-file']) {
    command.push('--mapping-file', shellWord(flags['mapping-file']));
  }
  for (const m of flags.map ?? []) command.push('--map', shellWord(m));
  if (entity !== 'data_set') {
    const team = await resolveTeamId(
      flags['team-id'],
      flags['team-key'],
      getTeamId(),
    );
    options.team_id = team.teamId;
    if (team.source === 'active-team') {
      ctx.logger.info(`Importing into your active team (${team.teamId}).`);
    } else if (team.source === 'env') {
      ctx.logger.info(`Importing into LEVR_TEAM_ID (${team.teamId}).`);
    } else if (team.source === 'only-team') {
      ctx.logger.info('Importing into the only team in this workspace.');
    }
    command.push('--team-id', team.teamId);
  }
  if (flags['data-set']) options.data_set_id = flags['data-set'];
  if (flags['data-set-name']) options.data_set_name = flags['data-set-name'];
  const keyColumn = flags['key-column'] ?? fileOptions.key_column;
  if (keyColumn) options.key_column = keyColumn;
  // The mapping file's import options the server's adapters read.
  for (const key of [
    'multi_value_separator',
    'folder_delimiter',
    'parent_suite_column',
  ] as const) {
    const value = fileOptions[key];
    if (value !== undefined) options[key] = value;
  }
  if (fileOptions.new_run_key !== undefined) {
    options.new_run_key = fileOptions.new_run_key;
  }
  if (fileOptions.units !== undefined) options.units = fileOptions.units;
  if (fileOptions.other_team_action !== undefined) {
    options.other_team_action = fileOptions.other_team_action;
  }
  if (flags['match-by-title']) options.match_by_title = true;
  if (flags.run) options.run = runOption(flags.run);
  if (flags.force) options.force = true;
  return { options, mappingFile, command: command.join(' ') };
}

/** Open the local file, or the bundle and its data file. */
async function openSource(
  ctx: LocalContext,
  flags: ImportCommandFlags,
  file: string,
): Promise<LocalSource> {
  const size = (await stat(file)).size;
  if (/\.zip$/i.test(file)) {
    const bundle = await openBundle(file, flags.entity);
    // An XML data file is tests only, as for a plain file (F-017, F-018).
    if (bundle.dataFile.format === 'xml' && flags.entity !== 'test') {
      throw xmlEntityError(flags.entity, basename(bundle.dataFile.path));
    }
    if (!bundle.manifest) {
      ctx.logger.warning(
        'BUNDLE_MANIFEST_MISSING: the bundle has no manifest.json, so it may be incomplete. Its rows are read as they are.',
      );
    }
    const tempDir = await mkdtemp(join(tmpdir(), 'levr-import-'));
    const readPath = join(tempDir, basename(bundle.dataFile.path));
    try {
      await extractEntry(file, bundle.dataFile, readPath);
    } catch (err) {
      // The caller cleans up only a returned source (F-066).
      await rm(tempDir, { recursive: true, force: true });
      throw err;
    }
    warnLargeYaml(ctx, bundle.dataFile.format, bundle.dataFile.size);
    return {
      path: file,
      readPath,
      format: bundle.dataFile.format,
      sessionFormat: 'zip',
      bundle,
      tempDir,
      readOptions: {},
    };
  }
  // internal: a Zephyr Scale XML export (.xml) reads like any file.
  const detected = flags.format ?? detectImportFormatFromName(file);
  if (!detected || detected === 'sheets') {
    throw new Error(
      `Cannot tell the format of "${file}"; pass --format (csv, xlsx, json, ndjson, jsonl, yaml or xml).`,
    );
  }
  if (detected === 'xml' && flags.entity !== 'test') {
    throw xmlEntityError(flags.entity, basename(file));
  }
  warnLargeYaml(ctx, detected, size);
  return {
    path: file,
    readPath: file,
    format: detected,
    sessionFormat: detected,
    bundle: null,
    tempDir: null,
    readOptions: {},
  };
}

/**
 * js-yaml's loadAll holds the whole document, so a large .yaml/.yml file is
 * read in one piece. Warn, never refuse: it can still succeed with memory.
 */
export function warnLargeYaml(
  ctx: Pick<LocalContext, 'logger'>,
  format: TabularImportFileFormat,
  bytes: number,
): void {
  if (format === 'yaml' && bytes > YAML_STREAMING_WARN_BYTES) {
    ctx.logger.warning(
      'This yaml file is larger than 50 MB. YAML is read whole into memory; for a file this size, export it as ndjson or csv instead.',
    );
  }
}

/**
 * On --resume of a test import, the mapping the start detector reads
 * (F-224): the session's stored mapping when the server returns it, else
 * the server's proposal for this file's headers and first rows, with
 * --mapping-file and --map applied, as when the session was opened. Null (the detector then
 * matches header names) for other entities, or when the proposal cannot be
 * read: it only steers where batches are cut.
 */
async function resumeColumns(
  ctx: LocalContext,
  flags: ImportCommandFlags,
  source: LocalSource,
  session: SessionStatus,
  mappingFile: LoadedMappingFile | null,
): Promise<ColumnMapping | null> {
  if (flags.entity !== 'test') return null;
  const stored = columnsOfSessionMapping(session.mapping);
  if (stored) return stored;
  try {
    // The first rows only, never a pass to the end of the file (F-065).
    let headers: string[] = [];
    const sampleRows: Record<string, unknown>[] = [];
    for await (const parsed of streamTabularRows(
      source.readPath,
      source.format,
      source.readOptions,
    )) {
      headers = parsed.headers;
      sampleRows.push(parsed.row);
      if (sampleRows.length >= SAMPLE_ROWS) break;
    }
    const proposal = await proposeMapping(flags.entity, headers, sampleRows);
    const fromFile = presentOverrides(
      proposal.column_mapping,
      mappingFile?.overrides ?? [],
    ).overrides;
    return applyOverrides(proposal.column_mapping, [
      ...fromFile,
      ...(flags.map ?? []).map(parseMapFlag),
    ]);
  } catch (err) {
    ctx.logger.debug(
      `Could not re-read the mapping to find where tests start (${err instanceof Error ? err.message : String(err)}); matching columns by name.`,
    );
    return null;
  }
}

/** Read the column mapping the session will use (not on --resume). */
async function confirmMapping(
  ctx: LocalContext,
  flags: ImportCommandFlags,
  source: LocalSource,
  mappingFile: LoadedMappingFile | null,
): Promise<{
  mapping: Record<string, unknown>;
  columns: ColumnMapping;
  valueMap: Record<string, unknown> | null;
} | null> {
  const preview = await readTabularPreview(source.readPath, source.format, {
    limit: SAMPLE_ROWS,
    ...source.readOptions,
  });
  // A CSV that is not UTF-8 is decoded with the detected encoding; name it,
  // and warn when the detector was unsure (TestQuality legacy import).
  const encoding =
    preview.encoding && preview.encoding.encoding !== 'utf-8'
      ? `, ${preview.encoding.encoding}`
      : '';
  ctx.logger.info(
    `${basename(source.path)} (${source.format}${encoding}): ${preview.rowCount} data rows, ${preview.headers.length} columns.`,
  );
  const encodingNote = preview.encoding
    ? encodingWarning(preview.encoding)
    : null;
  if (encodingNote) ctx.logger.warning(encodingNote);
  const proposal = await proposeMapping(
    flags.entity,
    preview.headers,
    preview.sampleRows,
  );
  let targets: TargetField[] = [];
  try {
    targets = await getTargets(flags.entity);
  } catch {
    // Validation of --map targets is a convenience; the server checks too.
  }

  // The mapping file first, --map on top (single overrides win). A file
  // column this file lacks is named and skipped: a mapping file is reused
  // across one tool's exports.
  const fromFile = presentOverrides(
    proposal.column_mapping,
    mappingFile?.overrides ?? [],
  );
  for (const column of fromFile.absent) {
    ctx.logger.info(
      `Mapping file: "${column}" is not a column of this file; skipped.`,
    );
  }
  const overrides: MapOverride[] = [
    ...fromFile.overrides,
    ...(flags.map ?? []).map(parseMapFlag),
  ];
  // --value-map is laid over the mapping file's values, the explicit map
  // winning per field and value (F-405): the session body carries only the
  // merged value_map, so the server cannot merge them back.
  let valueMap: Record<string, unknown> | null = mappingFile?.value_map ?? null;
  if (flags['value-map']) {
    valueMap = mergeValueMaps(
      valueMap,
      parseValueMap(await readFile(flags['value-map'], 'utf8')),
    );
  }
  assertKnownTargets(overrides, targets);
  const mapping: ColumnMapping = applyOverrides(
    proposal.column_mapping,
    overrides,
  );
  const labelPrefixes = labelPrefixesOf(overrides);

  printMapping(ctx, mapping, labelPrefixes);
  printValueProposals(ctx, proposal.value_mapping_proposals, valueMap);
  for (const warning of proposal.warnings) {
    ctx.logger.warning(warning);
  }
  const missing = missingRequired(mapping, targets);
  if (missing.length > 0) {
    ctx.logger.warning(
      `Required field(s) not mapped: ${missing.join(', ')}. Map them with --map "Source Column=${missing[0]}".`,
    );
  }

  if (isInteractive(flags)) {
    const proceed = await ask(
      flags['dry-run']
        ? 'Run this dry run? [y/N]: '
        : 'Import with this mapping? [y/N]: ',
    );
    if (!proceed) {
      ctx.logger.info('Aborted — nothing was written.');
      return null;
    }
  }

  if (flags['save-mapping']) {
    await writeFile(
      flags['save-mapping'],
      await serializeMappingFile(
        buildMappingFile({
          proposal: proposal.column_mapping,
          confirmed: mapping,
          labelPrefixes,
          valueMap,
          options: mappingFile?.options ?? {},
        }),
        flags['save-mapping'],
      ),
    );
    ctx.logger.info(`Confirmed mapping saved to ${flags['save-mapping']}`);
  }
  return {
    mapping: sessionMapping(flags.entity, mapping, labelPrefixes),
    columns: mapping,
    valueMap,
  };
}

function printMapping(
  ctx: LocalContext,
  mapping: ColumnMapping,
  labelPrefixes: Record<string, string>,
): void {
  const columns = Object.keys(mapping);
  const width = Math.max(13, ...columns.map((c) => c.length));
  ctx.logger.info(chalk.bold(`  ${'SOURCE COLUMN'.padEnd(width)}  →  TARGET`));
  for (const column of columns) {
    const target = mapping[column];
    const shown = target
      ? labelPrefixes[column]
        ? `labels:${labelPrefixes[column]}`
        : target
      : chalk.red('— unmapped —');
    ctx.logger.info(`  ${column.padEnd(width)}  →  ${shown}`);
  }
}

function printValueProposals(
  ctx: LocalContext,
  proposals: Record<string, unknown>,
  valueMap: Record<string, unknown> | null,
): void {
  for (const [field, list] of Object.entries(proposals)) {
    if (!Array.isArray(list) || list.length === 0) continue;
    const pinned = valueMap?.[field] !== undefined;
    ctx.logger.info(
      `  ${field} values${pinned ? ' (overridden by your value map)' : ''}:`,
    );
    for (const item of list.slice(0, 20)) {
      if (item !== null && typeof item === 'object') {
        const p = item as { value?: unknown; status?: unknown; via?: unknown };
        const to =
          typeof p.status === 'string' ? p.status : chalk.red('unresolved');
        ctx.logger.info(`    ${String(p.value)} → ${to}`);
      } else {
        ctx.logger.info(`    ${String(item)}`);
      }
    }
  }
}

/** Collects the dry-run report while batches stream. */
class RowReport {
  conflicts: BatchRowResult[] = [];
  ambiguous: BatchRowResult[] = [];
  failed: BatchRowResult[] = [];

  add(results: readonly BatchRowResult[]): void {
    for (const r of results) {
      if (r.action === 'conflict') this.conflicts.push(r);
      else if (r.action === 'ambiguous') this.ambiguous.push(r);
      if (r.error) this.failed.push(r);
    }
  }

  /** Rows that were not imported: failed, conflicting or ambiguous. */
  get leftOut(): number {
    return this.failed.length + this.conflicts.length + this.ambiguous.length;
  }

  print(ctx: LocalContext): void {
    const list = (title: string, rows: BatchRowResult[]) => {
      if (rows.length === 0) return;
      ctx.logger.info(chalk.bold(`${title} (${rows.length}):`));
      for (const r of rows.slice(0, MAX_LISTED_ROWS)) {
        const detail = [
          ...(r.changed?.length ? [`changed: ${r.changed.join(', ')}`] : []),
          ...(r.warnings ?? []),
          ...(r.error ? [r.error] : []),
        ].join('; ');
        ctx.logger.info(
          `  row ${r.row}${r.key ? ` (${r.key})` : ''}: ${detail}`,
        );
      }
      if (rows.length > MAX_LISTED_ROWS) {
        ctx.logger.info(`  … and ${rows.length - MAX_LISTED_ROWS} more`);
      }
    };
    list('Conflicts', this.conflicts);
    list('Ambiguous rows (skipped; candidates named)', this.ambiguous);
    list('Rows that failed', this.failed);
  }
}

interface StreamOptions {
  sessionId: string;
  dryRun: boolean;
  startSeq: number;
  skipRows: number;
  batchSize: number;
  report: RowReport;
  /** Whether a row may start a batch (F-005); null = any row. */
  startsBatch: ((row: Record<string, unknown>) => boolean) | null;
}

/** Stream the rows to one session; returns the last cumulative totals. */
async function streamRows(
  ctx: LocalContext,
  flags: ImportCommandFlags,
  source: LocalSource,
  uploader: BundleAttachmentUploader | null,
  opts: StreamOptions,
): Promise<SessionTotals | null> {
  const entity = flags.entity;
  let seq = opts.startSeq;
  let skipped = 0;
  let rows: Record<string, unknown>[] = [];
  let bytes = 0;
  let totals: SessionTotals | null = null;
  let splitWarned = false;

  // F-005: a batch flushed inside the loop is cut by the row that starts
  // the next one, so only the flush after the loop is the session's last.
  const flush = async (last: boolean) => {
    if (rows.length === 0) return;
    const response = await sendBatch(
      entity,
      opts.sessionId,
      { seq, rows, commit: !opts.dryRun, ...(last ? { last: true } : {}) },
      {
        confirmVendorWrites: (estimate) =>
          confirmVendorEstimate(ctx, flags, estimate),
        onRetry: (attempt, err) =>
          ctx.logger.warning(
            `Batch ${seq} failed (${err.code ?? `HTTP ${err.status}`}); re-sending the same batch (attempt ${attempt + 1}).`,
          ),
      },
    );
    totals = response.totals;
    opts.report.add(response.results);
    ctx.logger.info(`batch ${seq}: ${formatTotals(response.totals, entity)}`);
    seq += 1;
    rows = [];
    bytes = 0;
  };

  for await (const parsed of streamTabularRows(
    source.readPath,
    source.format,
    source.readOptions,
  )) {
    // Read every row, skipped ones included: the detector keeps state.
    const canStart = opts.startsBatch ? opts.startsBatch(parsed.row) : true;
    if (skipped < opts.skipRows) {
      skipped += 1;
      continue;
    }
    const row = uploader ? await uploader.prepareRow(parsed.row) : parsed.row;
    const size = Buffer.byteLength(JSON.stringify(row));
    // No batch can carry it: never send a request the server refuses (F-016).
    if (size > batchByteLimit.bytes) {
      throw rowTooLargeError(row, parsed.rowNumber, size);
    }
    const overCap =
      rows.length >= MAX_BATCH_ROWS || bytes + size > batchByteLimit.bytes;
    if (
      rows.length > 0 &&
      (overCap || (canStart && rows.length >= opts.batchSize))
    ) {
      if (!canStart && !splitWarned) {
        splitWarned = true;
        ctx.logger.warning(
          `A test is larger than one batch (${MAX_BATCH_ROWS} rows / ${batchByteLimit.bytes / (1024 * 1024)} MiB), so its rows were split across batches; check that test's steps after the import.`,
        );
      }
      await flush(false);
    }
    rows.push(row);
    bytes += size;
  }
  await flush(true);
  if (skipped < opts.skipRows) {
    throw new TransferApiError(
      0,
      'RESUME_SOURCE_MISMATCH',
      `The session applied ${opts.skipRows} rows but the file has ${skipped}.`,
      null,
    );
  }
  return totals;
}

/**
 * Read the file once and refuse it when any row alone is over
 * MAX_BATCH_BYTES (F-016). Run for an XML export, whose reader puts a
 * test's whole data table in one row; the XML reader holds the document in
 * memory anyway (at most 64 MiB), so this pass costs no extra memory.
 */
export async function assertRowsFitBatch(
  source: Pick<LocalSource, 'readPath' | 'format' | 'readOptions'>,
): Promise<void> {
  for await (const parsed of streamTabularRows(
    source.readPath,
    source.format,
    source.readOptions,
  )) {
    const size = Buffer.byteLength(JSON.stringify(parsed.row));
    if (size > batchByteLimit.bytes) {
      throw rowTooLargeError(parsed.row, parsed.rowNumber, size);
    }
  }
}

/** Answer a vendor-write estimate (R1-08, R4-16). */
async function confirmVendorEstimate(
  ctx: LocalContext,
  flags: ImportCommandFlags,
  estimate: Record<string, number>,
): Promise<boolean> {
  ctx.logger.info(`Linked-item writes estimated: ${formatCounts(estimate)}.`);
  if (flags['confirm-vendor-writes']) return true;
  if (isInteractive(flags)) {
    return ask(
      'This import updates linked Jira/GitHub items. Continue? [y/N]: ',
    );
  }
  ctx.logger.error(
    'This import updates linked Jira/GitHub items. Re-run with --confirm-vendor-writes to accept the estimate.',
  );
  return false;
}

async function importFile(
  ctx: LocalContext,
  flags: ImportCommandFlags,
  scope: ImportScope,
  source: LocalSource,
): Promise<void> {
  const entity = flags.entity;
  const batchSize = clampBatchSize(flags['batch-size']);
  if (flags['batch-size'] !== undefined && batchSize !== flags['batch-size']) {
    ctx.logger.warning(`--batch-size clamped to ${batchSize}.`);
  }
  const resumeCommand = `${scope.command}${flags['dry-run'] ? ' --dry-run' : ''}`;
  let sessionId: string | undefined = flags.resume;
  // The --confirm-vendor-writes estimate runs in a dry-run session; a failure
  // there is never resumable as the import (F-061).
  let estimating = false;

  try {
    // An XML test's data table is one row: one too large for any batch is
    // refused before a session opens, so nothing is half imported (F-016).
    if (source.format === 'xml') await assertRowsFitBatch(source);
    const sourceSha256 = await sha256File(source.path);
    let filenamesColumn: string | null = null;
    let columns: ColumnMapping | null = null;

    let startSeq = 1;
    let skipRows = 0;
    let dryRun = flags['dry-run'];

    if (flags.resume) {
      const session = await getSession(entity, flags.resume);
      if (session.source_sha256 && session.source_sha256 !== sourceSha256) {
        ctx.logger.error(
          'RESUME_SOURCE_MISMATCH: this file is not the one the session was opened with (its sha256 differs). Re-run the import without --resume.',
        );
        ctx.process.exitCode = 1;
        return;
      }
      startSeq = session.next_seq;
      skipRows = session.rows_applied;
      dryRun = session.dry_run;
      if (dryRun && !flags['dry-run']) {
        ctx.logger.warning(
          `Session ${session.session_id} is a DRY RUN: resuming it writes nothing. To import, re-run without --resume.`,
        );
      }
      ctx.logger.info(
        `Resuming session ${session.session_id} at batch ${session.next_seq}, skipping ${session.rows_applied} rows already applied.`,
      );
      columns = await resumeColumns(
        ctx,
        flags,
        source,
        session,
        scope.mappingFile,
      );
    } else {
      const confirmed = await confirmMapping(
        ctx,
        flags,
        source,
        scope.mappingFile,
      );
      if (!confirmed) return;
      columns = confirmed.columns;
      filenamesColumn =
        Object.entries(confirmed.columns).find(
          ([, target]) => target === ATTACHMENT_FILENAMES_COLUMN,
        )?.[0] ?? null;
      const base: OpenSessionBody = {
        mapping: confirmed.mapping,
        value_map: confirmed.valueMap,
        options: scope.options,
        dry_run: dryRun,
        format: source.sessionFormat,
        file_name: basename(source.path),
        ...(flags.source ? { source: flags.source } : {}),
        source_sha256: sourceSha256,
        batch_size: batchSize,
      };

      // --confirm-vendor-writes on a committed import: confirm the estimate
      // of a dry run made in this same invocation (R1-08).
      if (!dryRun && flags['confirm-vendor-writes']) {
        estimating = true;
        const dry = await openSession(entity, { ...base, dry_run: true });
        ctx.logger.info(
          `Dry run ${dry.session_id} to estimate linked-item writes…`,
        );
        await streamRows(ctx, flags, source, null, {
          sessionId: dry.session_id,
          dryRun: true,
          startSeq: 1,
          skipRows: 0,
          batchSize,
          report: new RowReport(),
          startsBatch: testStartDetector(entity, columns),
        });
        await completeSession(entity, dry.session_id);
        const status = await getSession(entity, dry.session_id);
        ctx.logger.info(
          `Linked-item writes estimated: ${formatCounts(status.vendor_writes_used ?? {})}.`,
        );
        base.dry_run_session_id = dry.session_id;
        base.confirm_vendor_writes = true;
      }

      const opened = await openSession(entity, base);
      estimating = false;
      sessionId = opened.session_id;
      ctx.logger.info(
        `${dryRun ? 'Dry-run session' : 'Session'} ${opened.session_id} opened (batches of ${batchSize}).`,
      );
    }

    // No uploads on a dry run (F-014); on --resume the references column
    // is found in each row, never by an extra pass over the file (F-065).
    const uploader =
      source.bundle && entity !== 'run' && entity !== 'data_set'
        ? new BundleAttachmentUploader(
            source.bundle,
            filenamesColumn,
            undefined,
            dryRun,
          )
        : null;
    const report = new RowReport();
    await streamRows(ctx, flags, source, uploader, {
      sessionId: sessionId!,
      dryRun,
      startSeq,
      skipRows,
      batchSize,
      report,
      startsBatch: testStartDetector(entity, columns),
    });
    const done = await completeSession(entity, sessionId!);
    report.print(ctx);
    if (uploader) {
      ctx.logger.info(
        dryRun
          ? `Attachments a committed import would upload: ${uploader.report.wouldUpload} (none uploaded on a dry run, so the plan may list them as missing).`
          : attachmentSummary(uploader.report.uploaded, done.totals),
      );
      for (const f of uploader.report.failed) {
        ctx.logger.warning(`Attachment ${f.path} not uploaded: ${f.reason}`);
      }
    }
    if (dryRun) {
      const status = await getSession(entity, sessionId!);
      ctx.logger.success(
        `Dry run: ${formatTotals(done.totals, entity)}. Nothing was written.`,
      );
      ctx.logger.info(
        `Linked-item writes this import would make: ${formatCounts(status.vendor_writes_used ?? {})}.`,
      );
    } else {
      ctx.logger.success(`Imported: ${formatTotals(done.totals, entity)}.`);
      // F-055: the in-app import log, where every row's result can be read.
      if (typeof done.log_url === 'string' && done.log_url.length > 0) {
        ctx.logger.info(`Import log: ${done.log_url}`);
      }
      const attachmentsLeftOut = uploader?.report.failed.length ?? 0;
      if (report.leftOut > 0 || attachmentsLeftOut > 0) {
        ctx.logger.warning(
          `Finished with ${report.leftOut} row(s) not imported and ${attachmentsLeftOut} attachment(s) not uploaded; exit code ${EXIT_PARTIAL}.`,
        );
        ctx.process.exitCode = EXIT_PARTIAL;
      }
    }
  } catch (err) {
    if (err instanceof BundleError) {
      return fail(ctx, `${err.code}: ${err.message}`);
    }
    if (err instanceof RowTooLargeError) {
      fail(ctx, err.message);
      if (sessionId && !estimating) {
        ctx.logger.info(
          `Session ${sessionId}. Batches before this row may already be imported; fix the file, then re-run the import.`,
        );
      }
      return;
    }
    if (isTabularReadError(err)) {
      ctx.logger.error(`Could not read ${source.format} file: ${err.message}`);
      ctx.process.exitCode = 1;
      if (sessionId && !estimating) {
        ctx.logger.info(
          `Session ${sessionId}. Fix the file, then re-run the import (the file changed, so --resume cannot continue it).`,
        );
      }
      return;
    }
    if (err instanceof TransferApiError && err.google) {
      printGoogleError(err.google, ctx);
      return;
    }
    printSessionError(
      ctx,
      err,
      sessionId && !estimating
        ? { sessionId, command: resumeCommand }
        : undefined,
    );
    if (estimating) {
      ctx.logger.info(
        'This failed during the dry run that estimates linked-item writes; nothing was imported. Re-run the import from the start.',
      );
    }
  }
}

/**
 * A preview's vendor estimate (`{ jira: { updates, label_publishes }, …,
 * estimated_total }`) as per-vendor totals.
 */
export function vendorCountsOf(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (raw === null || typeof raw !== 'object') return out;
  for (const [vendor, value] of Object.entries(
    raw as Record<string, unknown>,
  )) {
    if (vendor === 'estimated_total') continue;
    if (typeof value === 'number' && Number.isFinite(value)) {
      out[vendor] = value;
    } else if (value !== null && typeof value === 'object') {
      let sum = 0;
      for (const n of Object.values(value as Record<string, unknown>)) {
        if (typeof n === 'number' && Number.isFinite(n)) sum += n;
      }
      out[vendor] = sum;
    }
  }
  return out;
}

/** --sheets-url: the server reads the sheet (preview), then commits it. */
async function importSheet(
  ctx: LocalContext,
  flags: ImportCommandFlags,
  scope: ImportScope,
): Promise<void> {
  const entity = flags.entity;
  try {
    const preview = await previewSheetsImport(entity, {
      sheets_url: flags['sheets-url'],
      ...scope.options,
      // The server reads a sheet, so it applies the mapping file too.
      ...(scope.mappingFile?.file
        ? { mapping_file: scope.mappingFile.file }
        : {}),
      ...(flags.format && flags.format !== 'sheets'
        ? {}
        : { format: 'sheets' }),
      ...(flags.source ? { source: flags.source } : {}),
    });
    ctx.logger.info(
      `Sheet: ${preview.row_count} rows — ${formatTotals(preview.totals, entity)} (preview).`,
    );
    for (const w of preview.warnings ?? []) ctx.logger.warning(w);
    if (flags['dry-run']) {
      ctx.logger.success('Dry run: nothing was written.');
      return;
    }
    if (isInteractive(flags) && !(await ask('Import this sheet? [y/N]: '))) {
      ctx.logger.info('Aborted — nothing was written.');
      return;
    }
    const vendor = vendorCountsOf(preview.vendor_writes);
    let confirmWrites = false;
    if (Object.values(vendor).some((n) => n > 0)) {
      confirmWrites = await confirmVendorEstimate(ctx, flags, vendor);
      if (!confirmWrites) {
        ctx.process.exitCode = 1;
        return;
      }
    }
    const result = await commitSheetsImport(entity, {
      session_id: preview.session_id,
      ...(confirmWrites ? { confirm_vendor_writes: true } : {}),
      ...(flags.force ? { force: true } : {}),
    });
    const totals = (result['totals'] ?? {}) as SessionTotals;
    ctx.logger.success(`Imported: ${formatTotals(totals, entity)}.`);
  } catch (err) {
    if (err instanceof TransferApiError && err.google) {
      printGoogleError(err.google, ctx);
      return;
    }
    printSessionError(ctx, err);
  }
}
