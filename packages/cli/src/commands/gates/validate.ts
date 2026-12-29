import { buildCommand, numberParser } from '@stricli/core';

import type { LocalContext } from '../../context.js';
import { CHANGE_REASON_CODES } from './deploy.js';
import type { ValidateFlags } from './gateFileHandler.js';

/**
 * `levr gates validate <file...>` (internal, plan internal D5.3): check
 * gate files offline, and with `--online` against the server's registry as
 * a dry-run deploy that writes nothing.
 */
export const gatesValidateCommand = buildCommand({
  docs: {
    brief: 'Check gate files (offline, or against the server with --online)',
    fullDescription: `Parse and validate each gate file offline and print every error as
file:line:col message. --online then sends the files to the server as a
dry-run deploy (dry_run: true, nothing is written) and prints its warnings
and refusals. A governed change (a gate that has run, on an issue whose work
has started) needs --change-reason and --change-reason-code here too, as it
does on deploy.

Each semantic code check (spec_conformance, behavioral_intent,
edge_case_coverage) is also checked offline: its path must name exactly one
readable file in the checkout, and its question is linted for wording a judge
reads badly. A blocking finding exits 1; warnings print and the file still
passes. A file with no gates is an error.

--plan <plan.md> checks a legacy plan's markdown gate tables the same way,
without deploying (the checks levr gates deploy --plan runs first).

Exit code 1 on any error or refusal; else 0.

Examples:
  levr gates validate deliverables/*.gates.yaml
  levr gates validate --online --min-gates 12 --require-techniques D1.gates.yaml
  levr gates validate --plan specs/plans/x/plan.md`,
  },
  parameters: {
    positional: {
      kind: 'array',
      parameter: {
        parse: String,
        brief: 'Gate files to check',
        placeholder: 'file',
      },
    },
    flags: {
      online: {
        kind: 'boolean',
        default: false,
        brief: 'Also check against the server (a dry-run deploy)',
      },
      'min-gates': {
        kind: 'parsed',
        parse: numberParser,
        brief: 'Fewest gates each file must carry',
        placeholder: 'n',
        optional: true,
      },
      'require-techniques': {
        kind: 'boolean',
        default: false,
        brief: 'Require presence, pattern, structure and execution gates',
      },
      'change-reason': {
        kind: 'parsed',
        parse: String,
        brief:
          'With --online: why a run or verified gate changes (sent as change_reason)',
        placeholder: 'text',
        optional: true,
      },
      'change-reason-code': {
        kind: 'enum',
        values: CHANGE_REASON_CODES,
        brief: 'With --online: the kind of change (sent as change_reason_code)',
        optional: true,
      },
      'change-ref': {
        kind: 'parsed',
        parse: String,
        brief:
          'With --online: the criterion or decision behind the change (sent as change_ref)',
        placeholder: 'id',
        optional: true,
      },
      plan: {
        kind: 'parsed',
        parse: String,
        brief:
          "Check a legacy plan's markdown gate tables instead of gate files",
        placeholder: 'plan.md',
        optional: true,
      },
      'workspace-id': {
        kind: 'parsed',
        parse: String,
        brief: 'Workspace ID for --online (see levr gates run --help)',
        placeholder: 'uuid',
        optional: true,
      },
    },
    aliases: { w: 'workspace-id' },
  },
  func: async function (
    this: LocalContext,
    flags: ValidateFlags,
    ...files: string[]
  ) {
    const { validateGateFiles } = await import('./gateFileHandler.js');
    await validateGateFiles.call(this, flags, ...files);
  },
});
