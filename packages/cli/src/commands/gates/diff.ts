import { buildCommand } from '@stricli/core';

import type { LocalContext } from '../../context.js';
import type { DiffFlags } from './gateFileHandler.js';

/**
 * `levr gates diff <file>` (internal): compare a gate file with the gates
 * deployed on its issue, without a hand-written read-back program.
 */
export const gatesDiffCommand = buildCommand({
  docs: {
    brief: "Compare a gate file with its issue's deployed gates",
    fullDescription: `Read the gate file, fetch the gates deployed on its issue (as levr gates
pull does) and print, gate by gate, matched by name as a deploy matches
them:

  + name   in the file, not deployed (a deploy would create it)
  - name   deployed, not in the file (deploy --sync would remove it)
  ~ name   both, with each field that differs (deployed value, file value)
  ? name   deployed, but a gate file cannot hold it
  ! name   deployed as one clustered test the export splits into gates;
           deploy --sync of the file replaces it

A gate only in the file and one only deployed with the same checks are
shown as one renamed gate (~ new (renamed from old; same checks)), as a
deploy matches them. A gate name used twice on either side is an error.

Placeholders for the file's own issue ({this_issue_uuid}) are resolved
before comparing. Nothing is written.

Exit code 0 when the file and the deployed gates agree; 1 when they differ
or the check could not run.

Example:
  levr gates diff deliverables/D1.gates.yaml`,
  },
  parameters: {
    positional: {
      kind: 'tuple',
      parameters: [
        {
          parse: String,
          brief: 'Gate file to compare',
          placeholder: 'file',
          optional: false,
        },
      ] as const,
    },
    flags: {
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
  func: async function (this: LocalContext, flags: DiffFlags, file: string) {
    const { diffGateFile } = await import('./gateFileHandler.js');
    await diffGateFile.call(this, flags, file);
  },
});
