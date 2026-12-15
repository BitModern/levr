import { buildCommand, numberParser } from '@stricli/core';

import type { LocalContext } from '../../context.js';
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
and refusals.

Exit code 1 on any error or refusal; else 0.

Examples:
  levr gates validate deliverables/*.gates.yaml
  levr gates validate --online --min-gates 12 --require-techniques D1.gates.yaml`,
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
        brief:
          'Require presence, pattern, structure, semantic and execution gates',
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
