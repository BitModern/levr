import { buildCommand } from '@stricli/core';
import { TABULAR_FORMATS, TRANSFER_ENTITIES } from '@levr/tabular/formats';
import type { TabularFormat, TransferEntity } from '@levr/tabular/formats';

export interface ExportCommandFlags {
  'workspace-id'?: string;
  entity: TransferEntity;
  format?: TabularFormat;
  out?: string;
  'sheets-new': boolean;
  'sheets-title'?: string;
  'sheets-url'?: string;
  ids?: string;
  filter?: string;
  'team-id'?: string;
  'team-key'?: string;
  project?: string;
  run?: string;
  'data-set'?: string;
  'include-descendants': boolean;
  'no-attachments': boolean;
  attachments?: 'bundle' | 'urls';
  verbose: boolean;
}

export const exportCommand = buildCommand({
  docs: {
    brief:
      'Export tests, issues, runs or data sets to csv, xlsx, json, ndjson, jsonl, yaml or Google Sheets',
    fullDescription: `Streams the export to a file with no row limit (the web app's export cap does
not apply). The file is written to <out>.partial and renamed to <out> only
when the export ends cleanly; a failed export deletes the partial file and
exits 1, and is re-run (there is no resume). --out - writes to stdout.

Select with --ids, --filter (JSON, the get_issues filter grammar for issues),
or the shortcuts --team-key, --project, --run and --data-set, which add to
the filter. For issues, --filter '{}' exports every issue you can see that is
not archived. To filter issues by label ids, use label_id ("$in:<uuid>,<uuid>"):
label also matches label names, so a label named like an id would match too.
initiative_id selects issues put in an initiative directly ($eq, $not, $null,
$in); an issue in the initiative only through its project needs project_id.
--sheets-new or --sheets-url writes to Google Sheets through your
Google connection in the Levr web app (run \`levr google connect\` first).

Examples:
  levr export --entity issue --team-key ENG --out issues.csv
  levr export --entity issue --filter '{"priority":"$in:1,2"}' --include-descendants --out p1.ndjson
  levr export --entity test --ids 01a0…,01a1… --attachments bundle --out tests.zip
  levr export --entity run --run TR-12 --out run.xlsx
  levr export --entity data_set --data-set <uuid> --format json --out -
  levr export --entity issue --team-key ENG --sheets-new --sheets-title "ENG issues"`,
  },
  parameters: {
    positional: { kind: 'tuple', parameters: [] as const },
    flags: {
      'workspace-id': {
        kind: 'parsed',
        parse: String,
        brief:
          'Workspace ID: needed with a login token and several workspaces; a personal access token is bound to its own',
        placeholder: 'uuid',
        optional: true,
      },
      entity: {
        kind: 'enum',
        values: TRANSFER_ENTITIES,
        brief: 'What to export',
        default: 'test',
      },
      format: {
        kind: 'enum',
        values: TABULAR_FORMATS,
        brief:
          'Output format (inferred from the --out extension; csv when it cannot be)',
        optional: true,
      },
      out: {
        kind: 'parsed',
        parse: String,
        brief: 'Where to write the file; - for stdout',
        placeholder: 'path',
        optional: true,
      },
      'sheets-new': {
        kind: 'boolean',
        default: false,
        brief: 'Export to a new Google spreadsheet in your Drive',
      },
      'sheets-title': {
        kind: 'parsed',
        parse: String,
        brief: 'The title of the --sheets-new spreadsheet',
        placeholder: 'title',
        optional: true,
      },
      'sheets-url': {
        kind: 'parsed',
        parse: String,
        brief:
          'Export into a new tab of this Google spreadsheet (one you picked or created with Levr)',
        placeholder: 'url',
        optional: true,
      },
      ids: {
        kind: 'parsed',
        parse: String,
        brief: 'Comma-separated ids (UUIDs) to export',
        placeholder: 'id,id,…',
        optional: true,
      },
      filter: {
        kind: 'parsed',
        parse: String,
        brief:
          'A JSON filter, e.g. {"team_id":"<uuid>","priority":"$in:1,2"} (unknown fields are refused)',
        placeholder: 'json',
        optional: true,
      },
      'team-id': {
        kind: 'parsed',
        parse: String,
        brief: 'Only this team (tests, issues, runs), by UUID',
        placeholder: 'uuid',
        optional: true,
      },
      'team-key': {
        kind: 'parsed',
        parse: String,
        brief: 'Only this team (tests, issues, runs), by key (e.g. ENG)',
        placeholder: 'key',
        optional: true,
      },
      project: {
        kind: 'parsed',
        parse: String,
        brief: 'Only this project (issues, runs), by UUID',
        placeholder: 'uuid',
        optional: true,
      },
      run: {
        kind: 'parsed',
        parse: String,
        brief: 'Runs: the run to export, by UUID or TR-n',
        placeholder: 'run',
        optional: true,
      },
      'data-set': {
        kind: 'parsed',
        parse: String,
        brief: 'Data sets: the data set to export, by UUID',
        placeholder: 'uuid',
        optional: true,
      },
      'include-descendants': {
        kind: 'boolean',
        default: false,
        brief: "Issues: also export each selected issue's sub-issues",
      },
      'no-attachments': {
        kind: 'boolean',
        default: false,
        brief: 'Tests and issues: leave the attachment column blank',
      },
      attachments: {
        kind: 'enum',
        values: ['bundle', 'urls'] as const,
        brief:
          'Tests and issues: bundle = a .zip with every attachment; urls = signed links (valid 1 hour) in the file',
        optional: true,
      },
      verbose: {
        kind: 'boolean',
        default: false,
        brief: 'Show detailed output',
      },
    },
    aliases: {
      w: 'workspace-id',
      e: 'entity',
      f: 'format',
      o: 'out',
      k: 'team-key',
      v: 'verbose',
    },
  },
  loader: async () => {
    const { exportHandler } = await import('./exportHandler.js');
    return exportHandler;
  },
});
