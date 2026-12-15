import { buildCommand } from '@stricli/core';

import type { LocalContext } from '../../context.js';
import type { AddFlags } from './gateFileHandler.js';

/** `levr gates add <file>` (internal, plan internal D5.5). */
export const gatesAddCommand = buildCommand({
  docs: {
    brief: 'Add a gate to a gate file',
    fullDescription: `Append a gate to a gate file, keeping its comments, and write it
atomically. A duplicate id or an invalid gate is refused and the file is
left unchanged.

Example:
  levr gates add D1.gates.yaml --id g02 --name "Service wired" \\
    --technique pattern --type file_contains \\
    --params '{"path":"src/app.ts","keywords":["WidgetService"]}' --expected ">= 1"`,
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
      ] as const,
    },
    flags: {
      id: {
        kind: 'parsed',
        parse: String,
        brief: 'Gate id (g02)',
        placeholder: 'id',
      },
      name: {
        kind: 'parsed',
        parse: String,
        brief: 'Gate name',
        placeholder: 'name',
      },
      technique: {
        kind: 'parsed',
        parse: String,
        brief: 'presence | pattern | structure | semantic | execution | state',
        placeholder: 'technique',
      },
      type: {
        kind: 'parsed',
        parse: String,
        brief: 'Gate type (file_exists)',
        placeholder: 'type',
      },
      params: {
        kind: 'parsed',
        parse: String,
        brief: 'Params as a JSON object',
        placeholder: 'json',
      },
      expected: {
        kind: 'parsed',
        parse: String,
        brief: 'Expected result',
        placeholder: 'text',
        optional: true,
      },
      description: {
        kind: 'parsed',
        parse: String,
        brief: 'Gate description',
        placeholder: 'text',
        optional: true,
      },
      advisory: {
        kind: 'parsed',
        parse: String,
        brief: 'Make the gate advisory (required: false) for this reason',
        placeholder: 'reason',
        optional: true,
      },
    },
  },
  func: async function (this: LocalContext, flags: AddFlags, file: string) {
    const { addGateToFile } = await import('./gateFileHandler.js');
    addGateToFile.call(this, flags, file);
  },
});
