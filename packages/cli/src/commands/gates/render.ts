import { buildCommand } from '@stricli/core';

import type { LocalContext } from '../../context.js';

/** `levr gates render <file>` (internal, plan internal D5.8). */
export const gatesRenderCommand = buildCommand({
  docs: {
    brief: 'Print a gate file as a markdown gate table',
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
    flags: {},
  },
  func: async function (
    this: LocalContext,
    _flags: Record<string, never>,
    file: string,
  ) {
    const { renderGateFile } = await import('./gateFileHandler.js');
    renderGateFile.call(this, {}, file);
  },
});
