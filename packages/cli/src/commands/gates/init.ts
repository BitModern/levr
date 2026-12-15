import { buildCommand } from '@stricli/core';

import type { LocalContext } from '../../context.js';
import type { InitFlags } from './gateFileHandler.js';

/**
 * `levr gates init <file>` (internal, plan internal D5.2): a gate file v1
 * skeleton. It refuses an existing file, always: no flag replaces one.
 */
export const gatesInitCommand = buildCommand({
  docs: {
    brief: 'Write a new gate file skeleton',
    fullDescription: `Write a gate file v1 skeleton (with the yaml-language-server schema
comment) at <file>. An existing file is never replaced: edit it with
levr gates add / edit / remove instead.

Example:
  levr gates init deliverables/D1.gates.yaml --issue internal --deliverable D1`,
  },
  parameters: {
    positional: {
      kind: 'tuple',
      parameters: [
        {
          parse: String,
          brief: 'Gate file to create',
          placeholder: 'file',
          optional: false,
        },
      ] as const,
    },
    flags: {
      issue: {
        kind: 'parsed',
        parse: String,
        brief: 'Issue identifier (internal) or UUID; set it later with set-issue',
        placeholder: 'issue',
        optional: true,
      },
      deliverable: {
        kind: 'parsed',
        parse: String,
        brief: 'Plan-local deliverable key (D1)',
        placeholder: 'Dn',
        optional: true,
      },
    },
  },
  func: async function (this: LocalContext, flags: InitFlags, file: string) {
    const { initGateFile } = await import('./gateFileHandler.js');
    initGateFile.call(this, flags, file);
  },
});
