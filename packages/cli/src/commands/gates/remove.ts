import { buildCommand } from '@stricli/core';

import type { LocalContext } from '../../context.js';

/** `levr gates remove <file> <id>` (internal, plan internal D5.5). */
export const gatesRemoveCommand = buildCommand({
  docs: {
    brief: 'Remove a gate from a gate file',
    fullDescription: `Remove the gate with <id> from the file and write it atomically. It is
removed from the issue at the next levr gates deploy --sync.

Example:
  levr gates remove D1.gates.yaml g04`,
  },
  parameters: {
    positional: {
      kind: 'tuple',
      parameters: [
        {
          parse: String,
          brief: 'Gate file',
          placeholder: 'file',
          optional: false,
        },
        { parse: String, brief: 'Gate id', placeholder: 'id', optional: false },
      ] as const,
    },
    flags: {},
  },
  func: async function (
    this: LocalContext,
    _flags: Record<string, never>,
    file: string,
    id: string,
  ) {
    const { removeGateFromFile } = await import('./gateFileHandler.js');
    removeGateFromFile.call(this, {}, file, id);
  },
});
