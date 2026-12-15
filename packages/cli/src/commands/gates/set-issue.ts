import { buildCommand } from '@stricli/core';

import type { LocalContext } from '../../context.js';
import type { SetIssueFlags } from './gateFileHandler.js';

/**
 * `levr gates set-issue <file...> --issue ENG-n` (internal, plan internal
 * D5.2, review R1 C27): stamp gate files written before their issue existed.
 */
export const gatesSetIssueCommand = buildCommand({
  docs: {
    brief: 'Set the issue of one or more gate files',
    fullDescription: `Set or replace the file-level issue of each gate file, keeping its
comments and key order, and write it atomically.

Example:
  levr gates set-issue deliverables/D1.gates.yaml --issue internal`,
  },
  parameters: {
    positional: {
      kind: 'array',
      parameter: {
        parse: String,
        brief: 'Gate files to stamp',
        placeholder: 'file',
      },
    },
    flags: {
      issue: {
        kind: 'parsed',
        parse: String,
        brief: 'Issue identifier (internal) or UUID',
        placeholder: 'issue',
      },
    },
  },
  func: async function (
    this: LocalContext,
    flags: SetIssueFlags,
    ...files: string[]
  ) {
    const { setGateFileIssue } = await import('./gateFileHandler.js');
    setGateFileIssue.call(this, flags, ...files);
  },
});
