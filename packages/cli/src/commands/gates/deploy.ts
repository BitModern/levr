import { buildCommand } from '@stricli/core';

import type { LocalContext } from '../../context.js';
import type { ChangeReasonCode, DeployFlags } from './gateFileHandler.js';

/** Every code once: a code the API adds or drops fails the typecheck here. */
export const CHANGE_REASON_CODES = Object.keys({
  mis_authored: true,
  decision: true,
  amendment: true,
  rename: true,
  admin: true,
} satisfies Record<ChangeReasonCode, true>) as ChangeReasonCode[];

/**
 * `levr gates deploy <file...>` (internal, plan internal D5.4, D5.11):
 * send gate files (or a legacy plan's gate tables) through the SDK deploy
 * op. The request body is never printed.
 */
export const gatesDeployCommand = buildCommand({
  docs: {
    brief: 'Deploy gate files (or a legacy plan) to their issues',
    fullDescription: `Send each gate file's text, unchanged, to the deploy-gates API and
print the result: counts, warnings, refused rows, and changes the server
deferred or revoked. The request body is never printed. To run the gates
after a deploy, use levr gates run.

--sync removes the gates of each issue that no gate in its file matches
(a partial file, from pull --partial, is refused with --sync). A file with
no gates under --sync would remove every gate on its issue, so it is
refused unless --remove-all says that is meant (or --dry-run). --dry-run
plans everything and writes nothing. --change-reason and
--change-reason-code are required by the server to change, make advisory or
withdraw a gate that has been run, once work on its issue has started.

A gate whose test another issue also uses keeps that test's name when this
file declares another (the result says "name kept"); --rename-reused renames
the shared test everywhere instead. Every deploy also runs the server's own
checks (validate: true): an ambiguous pattern is refused, and advice such as
a missing standard gate category is printed.

--plan <plan.md> --issue-map D1=internal,D2=internal deploys a legacy plan's
markdown gate tables, resolving {this_issue_uuid}, {deliverable_issue_uuid}
and {dN_uuid} from the issue map. On an issue the old gate parser deployed,
run with --dry-run --sync first: per-row gates replace its clustered tests.

Exit code 0 only when the deploy committed (or, with --dry-run, planned
without committing) and no row was skipped; else 1.

Examples:
  levr gates deploy deliverables/*.gates.yaml
  levr gates deploy --sync --dry-run deliverables/D1.gates.yaml
  levr gates deploy --plan plan.md --issue-map D1=internal,D2=internal`,
  },
  parameters: {
    positional: {
      kind: 'array',
      parameter: {
        parse: String,
        brief: 'Gate files to deploy',
        placeholder: 'file',
      },
    },
    flags: {
      sync: {
        kind: 'boolean',
        default: false,
        brief: "Remove each issue's gates that its file no longer declares",
      },
      'dry-run': {
        kind: 'boolean',
        default: false,
        brief: 'Plan the deploy and write nothing',
      },
      'remove-all': {
        kind: 'boolean',
        default: false,
        brief:
          'With --sync: allow a file with no gates, removing every gate on its issue',
      },
      'change-reason': {
        kind: 'parsed',
        parse: String,
        brief: 'Why a run or verified gate changes (sent as change_reason)',
        placeholder: 'text',
        optional: true,
      },
      'change-reason-code': {
        kind: 'enum',
        values: CHANGE_REASON_CODES,
        brief: 'The kind of change (sent as change_reason_code)',
        optional: true,
      },
      'change-ref': {
        kind: 'parsed',
        parse: String,
        brief:
          'The criterion (AC-D1-2) or decision behind the change (sent as change_ref)',
        placeholder: 'id',
        optional: true,
      },
      'rename-reused': {
        kind: 'boolean',
        optional: true,
        brief:
          'Rename a test other issues share to the name this file declares',
      },
      plan: {
        kind: 'parsed',
        parse: String,
        brief: 'A legacy single-file plan whose markdown gate tables to deploy',
        placeholder: 'plan.md',
        optional: true,
      },
      'issue-map': {
        kind: 'parsed',
        parse: String,
        brief: 'With --plan: D1=internal,D2=internal,...',
        placeholder: 'map',
        optional: true,
      },
      'workspace-id': {
        kind: 'parsed',
        parse: String,
        brief: 'Workspace ID (see levr gates run --help)',
        placeholder: 'uuid',
        optional: true,
      },
    },
    aliases: { w: 'workspace-id' },
  },
  func: async function (
    this: LocalContext,
    flags: DeployFlags,
    ...files: string[]
  ) {
    const { deployGateFiles, gatesDeployHandler } = await import(
      './gateFileHandler.js'
    );
    // Gate files go straight to deployGateFiles; --plan / --issue-map take
    // the dispatching handler (legacy plan deploy and its refusals).
    if (flags.plan === undefined && flags['issue-map'] === undefined) {
      await deployGateFiles.call(this, flags, files);
      return;
    }
    await gatesDeployHandler.call(this, flags, ...files);
  },
});
