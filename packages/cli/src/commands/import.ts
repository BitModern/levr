import { buildCommand } from '@stricli/core';
import {
  DEFAULT_TRANSFER_LIMITS,
  TABULAR_IMPORT_FORMATS,
  TRANSFER_ENTITIES,
} from '@levr/tabular/formats';
import type {
  TabularImportFormat,
  TransferEntity,
} from '@levr/tabular/formats';

export interface ImportCommandFlags {
  'workspace-id'?: string;
  'team-id'?: string;
  'team-key'?: string;
  'sheets-url'?: string;
  entity: TransferEntity;
  format?: TabularImportFormat;
  map?: string[];
  'mapping-file'?: string;
  'value-map'?: string;
  'save-mapping'?: string;
  'batch-size'?: number;
  'dry-run': boolean;
  resume?: string;
  source?: string;
  'match-by-title': boolean;
  'key-column'?: string;
  run?: string;
  'data-set'?: string;
  'data-set-name'?: string;
  force: boolean;
  'confirm-vendor-writes': boolean;
  yes: boolean;
  verbose: boolean;
}

/** A positive whole number, or the flag is refused (never NaN into a clamp). */
function parseBatchSize(raw: string): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1) {
    throw new SyntaxError(
      `--batch-size must be a whole number of rows, got "${raw}"`,
    );
  }
  return n;
}

export const importCommand = buildCommand({
  docs: {
    brief:
      'Import tests, issues, runs or data sets from csv, xlsx, json, ndjson, jsonl, yaml, a bundle (.zip), Google Sheets or (tests only) a Zephyr Scale xml export',
    fullDescription: `Reads the file on this machine and streams it to Levr in batches through an
import session, so there is no size limit: the browser's ${DEFAULT_TRANSFER_LIMITS.import_max_rows}-row /
${Math.round(DEFAULT_TRANSFER_LIMITS.import_max_bytes / (1024 * 1024))} MB limit applies only to the web app.

Levr proposes a column mapping from the headers and a sample of rows. Confirm
it interactively, or pin it with --map, --mapping-file, --value-map or --yes.
Known vendor exports (Testmo, TestQuality, Zephyr Scale) are detected from their headers.
A Zephyr Scale XML export (.xml, tests only) is read whole, so it is limited
to 64 MiB; split a larger export, or export Excel or CSV instead.
A mapping file (YAML or JSON) holds only what that cannot work out:

  columns: { Severity: test_priority, Internal ID: ~ }
  values:  { test_priority: { Blocker: Highest } }
  options: { encoding: windows-1251, key_column: Case ID }
Rows are matched to existing items (id, identifier, linked Jira/GitHub key,
a key recorded by an earlier import of the same --source, then name) and
updated or created; an ambiguous match is skipped and reported, never guessed.

--dry-run plans every batch and writes nothing. An interrupted import is
continued with --resume <session_id> on the same file (any --batch-size).
A .zip bundle (from levr export --attachments bundle) uploads its attachments
(not on --dry-run, which uploads nothing).

Exit codes: 0 imported (or dry run finished); 1 failed or refused; 2 a
committed import finished but some rows failed or were skipped, or a bundle
attachment was not uploaded.

Examples:
  levr import ./cases.csv --team-key ENG
  levr import ./zephyr-export.xml --team-key ENG
  levr import ./issues.ndjson --entity issue --team-key ENG --source jira:ENG --dry-run
  levr import ./results.csv --entity run --team-key QA --run TR-12
  levr import ./rows.csv --entity data_set --data-set-name "Login matrix" --key-column case_id
  levr import ./cases.zip --team-key ENG --yes
  levr import ./big.csv --team-key ENG --resume <session_id>
  levr import --sheets-url "https://docs.google.com/spreadsheets/d/..." --team-key ENG --yes`,
  },
  parameters: {
    positional: {
      kind: 'tuple',
      parameters: [
        {
          parse: String,
          brief:
            'Path to the source file (.csv, .xlsx, .json, .ndjson, .jsonl, .yaml, .yml or a .zip bundle)',
          placeholder: 'file',
          optional: true,
        },
      ] as const,
    },
    flags: {
      'workspace-id': {
        kind: 'parsed',
        parse: String,
        brief:
          'Workspace ID: needed with a login token and several workspaces; a personal access token is bound to its own',
        placeholder: 'uuid',
        optional: true,
      },
      'team-id': {
        kind: 'parsed',
        parse: String,
        brief:
          'Team imported into (tests, issues, runs), by UUID. Optional: use --team-key, or omit both when the workspace has one team',
        placeholder: 'uuid',
        optional: true,
      },
      'team-key': {
        kind: 'parsed',
        parse: String,
        brief:
          'Team imported into, by key (e.g. ENG). Case-insensitive. Alternative to --team-id',
        placeholder: 'key',
        optional: true,
      },
      'sheets-url': {
        kind: 'parsed',
        parse: String,
        brief:
          'A Google Sheets URL instead of a file (read by the server: a public link, or a private sheet through your Google connection)',
        placeholder: 'url',
        optional: true,
      },
      entity: {
        kind: 'enum',
        values: TRANSFER_ENTITIES,
        brief: 'What the rows are',
        default: 'test',
      },
      format: {
        kind: 'enum',
        values: TABULAR_IMPORT_FORMATS,
        brief: 'Source format (detected from the file name if omitted)',
        optional: true,
      },
      map: {
        kind: 'parsed',
        parse: String,
        brief:
          'Column override (repeatable): "Column=target_field", "Column=" to drop, or "Column=labels:prefix" (tests)',
        placeholder: 'pair',
        variadic: true,
        optional: true,
      },
      'mapping-file': {
        kind: 'parsed',
        parse: String,
        brief:
          'A mapping file (.yaml/.yml or .json): column overrides, value maps and options (encoding, key_column, ...) auto-detection cannot work out. --map overrides it',
        placeholder: 'path',
        optional: true,
      },
      'value-map': {
        kind: 'parsed',
        parse: String,
        brief:
          'JSON file mapping file values to Levr values, e.g. {"status":{"ok":"Passed"},"environment":{"stg":"Staging"}}',
        placeholder: 'path',
        optional: true,
      },
      'save-mapping': {
        kind: 'parsed',
        parse: String,
        brief:
          'Write a mapping file of what differs from the proposal (YAML for .yaml/.yml, else JSON), for --mapping-file',
        placeholder: 'path',
        optional: true,
      },
      'batch-size': {
        kind: 'parsed',
        parse: parseBatchSize,
        brief: 'Rows per batch (default 500, at most 1000)',
        placeholder: 'n',
        optional: true,
      },
      'dry-run': {
        kind: 'boolean',
        default: false,
        brief:
          'Plan every row and print the totals, conflicts and linked-item writes; write nothing',
      },
      resume: {
        kind: 'parsed',
        parse: String,
        brief: 'Continue an interrupted import session on the same file',
        placeholder: 'session_id',
        optional: true,
      },
      source: {
        kind: 'parsed',
        parse: String,
        brief:
          'The system the file came from, kind:scope (e.g. jira:ENG, github:org/repo, file:nightly); re-imports match by it',
        placeholder: 'kind:scope',
        optional: true,
      },
      'match-by-title': {
        kind: 'boolean',
        default: false,
        brief: 'Issues: also match an existing issue by its exact title',
      },
      'key-column': {
        kind: 'parsed',
        parse: String,
        brief: 'Data sets: the column whose value identifies each row',
        placeholder: 'column',
        optional: true,
      },
      run: {
        kind: 'parsed',
        parse: String,
        brief:
          'Runs: the run to update, by TR-n, key or UUID (a name creates or matches by name)',
        placeholder: 'run',
        optional: true,
      },
      'data-set': {
        kind: 'parsed',
        parse: String,
        brief: 'Data sets: the data set to import into, by UUID',
        placeholder: 'uuid',
        optional: true,
      },
      'data-set-name': {
        kind: 'parsed',
        parse: String,
        brief:
          'Data sets: the data set to import into by name; a new one is created when none has it',
        placeholder: 'name',
        optional: true,
      },
      force: {
        kind: 'boolean',
        default: false,
        brief:
          'Apply rows over a newer edit in Levr (otherwise they are reported as conflicts)',
      },
      'confirm-vendor-writes': {
        kind: 'boolean',
        default: false,
        brief:
          'Accept the updates this import makes to linked Jira and GitHub items without asking',
      },
      yes: {
        kind: 'boolean',
        default: false,
        brief: 'Accept the proposed mapping without prompts',
      },
      verbose: {
        kind: 'boolean',
        default: false,
        brief: 'Show detailed output',
      },
    },
    aliases: {
      w: 'workspace-id',
      t: 'team-id',
      k: 'team-key',
      e: 'entity',
      f: 'format',
      m: 'map',
      y: 'yes',
      v: 'verbose',
    },
  },
  loader: async () => {
    const { importHandler } = await import('./importHandler.js');
    return importHandler;
  },
});
