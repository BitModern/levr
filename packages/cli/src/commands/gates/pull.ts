import { buildCommand } from '@stricli/core';

import type { LocalContext } from '../../context.js';
import type { PullFlags } from './gateFileHandler.js';

/** `levr gates pull <issue>` (internal, plan internal D5.7). */
export const gatesPullCommand = buildCommand({
  docs: {
    brief: "Write an issue's deployed gates as a gate file",
    fullDescription: `Read an issue's deployed gates as a gate file v1 and write it to --out
(or print it). When some gates cannot be held by a gate file, they are
listed and nothing is written, unless --partial: then the rest is written
marked partial: true, which deploy --sync refuses. A clustered test the
server exports one gate per step is listed as "<name> → N gates": it stays
one clustered test on the server until a deploy --sync of the file removes
it (a plain deploy adds the N gates beside it).

--out is never replaced without --force.

Example:
  levr gates pull internal --out deliverables/D1.gates.yaml`,
  },
  parameters: {
    positional: {
      kind: 'tuple',
      parameters: [
        {
          parse: String,
          brief: 'Issue identifier (internal) or UUID',
          placeholder: 'issue',
          optional: false,
        },
      ] as const,
    },
    flags: {
      out: {
        kind: 'parsed',
        parse: String,
        brief: 'File to write (default: print to stdout)',
        placeholder: 'file',
        optional: true,
      },
      partial: {
        kind: 'boolean',
        default: false,
        brief: 'Write the exportable gates, marked partial: true',
      },
      force: {
        kind: 'boolean',
        default: false,
        brief: 'Replace an existing --out file',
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
  func: async function (this: LocalContext, flags: PullFlags, issue: string) {
    const { pullGateFile } = await import('./gateFileHandler.js');
    await pullGateFile.call(this, flags, issue);
  },
});
