import { buildCommand } from '@stricli/core';

import type { LocalContext } from '../../context.js';
import type { EditFlags } from './gateFileHandler.js';

/** `levr gates edit <file> <id>` (internal, plan internal D5.5). */
export const gatesEditCommand = buildCommand({
  docs: {
    brief: 'Change fields of a gate in a gate file',
    fullDescription: `Change the named fields of the gate with <id>, keeping comments and
every other field, and write the file atomically. An unknown id or an
invalid result is refused and the file is left unchanged.

Example:
  levr gates edit D1.gates.yaml g02 --expected ">= 2"
  levr gates edit D1.gates.yaml g03 --advisory "heuristic only"`,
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
    flags: {
      name: {
        kind: 'parsed',
        parse: String,
        brief: 'New name',
        placeholder: 'name',
        optional: true,
      },
      description: {
        kind: 'parsed',
        parse: String,
        brief: 'New description',
        placeholder: 'text',
        optional: true,
      },
      technique: {
        kind: 'parsed',
        parse: String,
        brief: 'New technique',
        placeholder: 'technique',
        optional: true,
      },
      type: {
        kind: 'parsed',
        parse: String,
        brief: 'New gate type',
        placeholder: 'type',
        optional: true,
      },
      params: {
        kind: 'parsed',
        parse: String,
        brief: 'New params (JSON object; replaces all params)',
        placeholder: 'json',
        optional: true,
      },
      expected: {
        kind: 'parsed',
        parse: String,
        brief: 'New expected result',
        placeholder: 'text',
        optional: true,
      },
      advisory: {
        kind: 'parsed',
        parse: String,
        brief: 'Make the gate advisory for this reason',
        placeholder: 'reason',
        optional: true,
      },
      required: {
        kind: 'boolean',
        optional: true,
        brief: 'Make the gate required (clears advisory_reason)',
      },
    },
  },
  func: async function (
    this: LocalContext,
    flags: EditFlags,
    file: string,
    id: string,
  ) {
    const { editGateInFile } = await import('./gateFileHandler.js');
    editGateInFile.call(this, flags, file, id);
  },
});
