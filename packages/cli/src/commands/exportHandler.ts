/**
 * `levr export` (internal D8; DD23, R1-16, R2-01).
 *
 * File and stdout exports call `POST /v1/export/:entity/stream`, the
 * uncapped streamed route: the CLI never applies a row cap of its own. The
 * response body is piped with `stream.pipeline` to `<out>.partial` and
 * renamed to `<out>` only when the pipeline ends cleanly. The server aborts
 * the connection on a failure after the first byte (never a short file that
 * looks complete), which rejects the pipeline: the partial file is deleted
 * (`unlink`) and the CLI exits 1 with "export failed partway". So the output
 * file only ever appears complete. There is no resume: a failed export is
 * re-run.
 *
 * Every 4xx comes before the first byte; the server's code and message are
 * printed and `process.exitCode` is 1. Google errors (only `--sheets-new` /
 * `--sheets-url`, which go to `POST /v1/export/:entity` with
 * format=sheets) go through `printGoogleError`.
 */
import { createWriteStream } from 'node:fs';
import { rename, unlink } from 'node:fs/promises';
import { Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { pipeline } from 'node:stream/promises';
import { tabularTransferExportStreamV1 } from '@levr-one/sdk';
import { detectFormatFromName } from '@levr/tabular/formats';
import type {
  TabularFileFormat,
  TabularFormat,
  TransferEntity,
} from '@levr/tabular/formats';
import type { LocalContext } from '../context.js';
import type { ExportCommandFlags } from './export.js';
import { printGoogleError } from './googleError.js';
import { resolveTeamId } from './resolve-team.js';
import { connect } from '../utils/connect.js';
import {
  TransferApiError,
  apiErrorOf,
  exportToSheets,
} from '../utils/transfer-api.js';
import type { ExportRequestBody } from '../utils/transfer-api.js';

/** The uncapped streamed export route (DD23). */
export const EXPORT_STREAM_ROUTE = '/v1/export/:entity/stream';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDENTIFIER = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]{2,10})?-\d+$/i;
const SHEET_ID = /\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/;

/** A usage error: printed and exit 1, before any request. */
class UsageError extends Error {}

/** The `ids` list of --ids. */
export function parseIds(raw: string | undefined): string[] {
  if (raw === undefined) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** --filter as an object; anything else is a usage error. */
export function parseFilter(raw: string | undefined): Record<string, unknown> {
  if (raw === undefined) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new UsageError(`--filter is not valid JSON: ${raw}`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new UsageError('--filter must be a JSON object of field: value.');
  }
  return parsed as Record<string, unknown>;
}

/** Add one shortcut field to the filter, refusing a contradiction. */
function addFilter(
  filter: Record<string, unknown>,
  field: string,
  value: string,
  flag: string,
): void {
  if (filter[field] !== undefined && filter[field] !== value) {
    throw new UsageError(
      `${flag} sets ${field}, which --filter already sets to ${JSON.stringify(filter[field])}.`,
    );
  }
  filter[field] = value;
}

function onlyFor(
  entity: TransferEntity,
  allowed: readonly TransferEntity[],
  flag: string,
): void {
  if (!allowed.includes(entity)) {
    throw new UsageError(
      `${flag} applies to ${allowed.join(' and ')} exports, not ${entity}.`,
    );
  }
}

/**
 * The output format: --sheets-* ⇒ sheets; --format; the --out extension;
 * else csv. A `.zip` --out is a bundle of a csv data file (see
 * `resolveAttachments`).
 */
export function resolveFormat(flags: ExportCommandFlags): TabularFormat {
  if (flags['sheets-new'] || flags['sheets-url'] || flags['sheets-title']) {
    return 'sheets';
  }
  if (flags.format) return flags.format;
  if (flags.out && flags.out !== '-') {
    const detected = detectFormatFromName(flags.out);
    if (detected && detected !== 'sheets') return detected;
  }
  return 'csv';
}

/** A file --out (not stdout) that names a .zip. */
function zipOut(out: string | undefined): boolean {
  return out !== undefined && out !== '-' && /\.zip$/i.test(out);
}

/**
 * The attachment mode, kept consistent with --out (F-059): a `.zip` --out is
 * an attachment bundle (tests and issues only), and a bundle is written only
 * to a `.zip`. Without this, `--out tests.zip` wrote a plain csv into a .zip
 * and `--attachments bundle --out tests.csv` wrote zip bytes into a .csv.
 */
export function resolveAttachments(
  flags: ExportCommandFlags,
): ExportCommandFlags['attachments'] {
  const out = flags.out;
  if (zipOut(out)) {
    if (flags.entity !== 'test' && flags.entity !== 'issue') {
      throw new UsageError(
        `A .zip export is an attachment bundle, which only tests and issues have; name --out with the data format (e.g. ${flags.entity}.csv).`,
      );
    }
    if (flags['no-attachments'] || flags.attachments === 'urls') {
      throw new UsageError(
        'A .zip --out is an attachment bundle; drop --no-attachments / --attachments urls, or name --out with the data format (e.g. tests.csv).',
      );
    }
    return 'bundle';
  }
  if (flags.attachments === 'bundle' && out !== undefined && out !== '-') {
    throw new UsageError(
      `--attachments bundle writes a .zip; name --out with .zip (not ${out}).`,
    );
  }
  return flags.attachments;
}

/** The default file name when --out is not given. */
export function defaultOut(
  entity: TransferEntity,
  format: TabularFileFormat,
  bundle: boolean,
): string {
  return `${entity}-export.${bundle ? 'zip' : format}`;
}

/** Build the export request body from the flags (no network but team keys). */
export async function buildExportRequest(
  flags: ExportCommandFlags,
  format: TabularFormat,
): Promise<ExportRequestBody> {
  const entity = flags.entity;
  const ids = parseIds(flags.ids);
  const filter = parseFilter(flags.filter);

  if (flags['team-id'] || flags['team-key']) {
    onlyFor(entity, ['test', 'issue', 'run'], '--team-key/--team-id');
    const team = await resolveTeamId(flags['team-id'], flags['team-key']);
    addFilter(filter, 'team_id', team.teamId, '--team-key');
  }
  if (flags.project) {
    onlyFor(entity, ['issue', 'run'], '--project');
    if (!UUID.test(flags.project)) {
      throw new UsageError('--project takes a project UUID.');
    }
    addFilter(filter, 'project_id', flags.project, '--project');
  }
  if (flags.run) {
    onlyFor(entity, ['run'], '--run');
    const run = flags.run.trim();
    if (UUID.test(run)) ids.push(run);
    else if (IDENTIFIER.test(run)) {
      // Run export ids are UUIDs; a TR-n selects by filter (D11).
      addFilter(filter, 'identifier', run.toUpperCase(), '--run');
    } else {
      throw new UsageError('--run takes a run UUID or identifier (TR-n).');
    }
  }
  if (flags['data-set']) {
    onlyFor(entity, ['data_set'], '--data-set');
    if (!UUID.test(flags['data-set'])) {
      throw new UsageError('--data-set takes a data set UUID.');
    }
    addFilter(filter, 'data_set_id', flags['data-set'], '--data-set');
  }
  // An explicit `--filter '{}'` is a selection of its own (for issues:
  // every visible, non-archived issue); it is sent, never dropped. So with
  // ids it is a second selection and refused like any other filter (F-244):
  // `buildCliCommand` never writes both.
  const hasFilter =
    Object.keys(filter).length > 0 || flags.filter !== undefined;
  if (ids.length > 0 && hasFilter) {
    throw new UsageError(
      'Select with ids (--ids, a run UUID) or a filter (--filter and the shortcuts), not both.',
    );
  }
  if (flags['no-attachments'] && flags.attachments) {
    throw new UsageError('--no-attachments and --attachments contradict.');
  }
  // A Google Sheet holds no files, so a bundle cannot go there (F-251).
  if (format === 'sheets' && flags.attachments === 'bundle') {
    throw new UsageError(
      '--attachments bundle writes a .zip; a Google Sheets export cannot carry one. Use --attachments urls, or export to a .zip with --out.',
    );
  }
  const attachments =
    format === 'sheets' ? flags.attachments : resolveAttachments(flags);
  if (flags['include-descendants']) {
    onlyFor(entity, ['issue'], '--include-descendants');
  }

  const body: ExportRequestBody = {
    format,
    ...(ids.length > 0 ? { ids } : {}),
    ...(hasFilter ? { filter } : {}),
    ...(flags['include-descendants'] ? { include_descendants: true } : {}),
    ...(attachments ? { attachments } : {}),
    ...(flags['no-attachments'] ? { include_attachments: false } : {}),
  };
  if (format === 'sheets') {
    if (flags['sheets-new'] && flags['sheets-url']) {
      throw new UsageError('Use --sheets-new or --sheets-url, not both.');
    }
    if (flags['sheets-url']) {
      const id = SHEET_ID.exec(flags['sheets-url'])?.[1] ?? flags['sheets-url'];
      body.sheets_target = { mode: 'existing', spreadsheet_id: id };
    } else {
      body.sheets_target = {
        mode: 'new',
        ...(flags['sheets-title'] ? { title: flags['sheets-title'] } : {}),
      };
    }
  }
  return body;
}

/** Print a refused request: a Google body, else the server's code and message. */
function printApiError(ctx: LocalContext, err: TransferApiError): void {
  if (err.google) {
    // Connect link, `levr google connect` hint and the fixed per-code hint.
    printGoogleError(err.google, ctx);
  } else {
    ctx.logger.error(`${err.code ?? `HTTP ${err.status}`}: ${err.message}`);
    const command = err.detail('command');
    if (typeof command === 'string') {
      ctx.logger.info(`Run instead: ${command}`);
    }
  }
  // Every refused export exits non-zero, a Google error included.
  ctx.process.exitCode = 1;
}

export async function exportHandler(
  this: LocalContext,
  flags: ExportCommandFlags,
): Promise<void> {
  if (flags.verbose) this.logger.setVerbose(true);
  const entity = flags.entity;
  const format = resolveFormat(flags);
  const toStdout = flags.out === '-';

  if (format === 'sheets' && flags.out) {
    this.logger.error('--out writes a file; a Google Sheets export has none.');
    this.process.exitCode = 1;
    return;
  }
  if (!(await connect(this, flags['workspace-id']))) return;

  let body: ExportRequestBody;
  try {
    body = await buildExportRequest(flags, format);
  } catch (err) {
    this.logger.error(err instanceof Error ? err.message : String(err));
    this.process.exitCode = 1;
    return;
  }

  if (format === 'sheets') {
    try {
      const written = await exportToSheets(entity, body);
      this.logger.success(`Exported to Google Sheets: ${written.sheet_url}`);
    } catch (err) {
      if (err instanceof TransferApiError) printApiError(this, err);
      else {
        this.logger.error(err instanceof Error ? err.message : String(err));
        this.process.exitCode = 1;
      }
    }
    return;
  }

  // POST /v1/export/:entity/stream — no row cap (DD23).
  let web: ReadableStream<Uint8Array>;
  try {
    const result = await tabularTransferExportStreamV1({
      path: { entity },
      body: body as never,
      parseAs: 'stream',
      requestValidator: undefined,
    });
    const status = result.response?.status ?? 0;
    if (result.error !== undefined || status < 200 || status >= 300) {
      throw apiErrorOf(status, result.error);
    }
    if (!result.data) {
      throw new TransferApiError(
        status,
        null,
        'The export answered with no body.',
        null,
      );
    }
    web = result.data as ReadableStream<Uint8Array>;
  } catch (err) {
    if (err instanceof TransferApiError) printApiError(this, err);
    else {
      this.logger.error(
        `Export failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      this.process.exitCode = 1;
    }
    return;
  }

  if (toStdout) {
    try {
      const source = Readable.fromWeb(web as WebReadableStream<Uint8Array>);
      await pipeline(source, this.process.stdout, { end: false });
    } catch (err) {
      // Nothing more is written after an error; stdout is left as is.
      await web.cancel().catch(() => undefined);
      this.logger.error(
        `export failed partway: ${err instanceof Error ? err.message : String(err)}`,
      );
      this.process.exitCode = 1;
    }
    return;
  }

  const out =
    flags.out ?? defaultOut(entity, format, body.attachments === 'bundle');
  const partial = `${out}.partial`;
  let bytes = 0;
  try {
    // Set-up failures (an unwritable path) land here too: same cleanup.
    const source = Readable.fromWeb(web as WebReadableStream<Uint8Array>);
    const sink = createWriteStream(partial);
    await pipeline(source, sink);
    bytes = sink.bytesWritten;
    await rename(partial, out);
  } catch (err) {
    await web.cancel().catch(() => undefined);
    await unlink(partial).catch(() => undefined);
    this.logger.error(
      `export failed partway: ${err instanceof Error ? err.message : String(err)}. Nothing was written to ${out}; re-run the export.`,
    );
    this.process.exitCode = 1;
    return;
  }
  this.logger.success(`Exported ${entity} data to ${out} (${bytes} bytes).`);
}
