import { buildCommand } from '@stricli/core';

import type { LocalContext } from '../../context.js';

/** `levr gates schema` (internal, plan internal D5.8). */
export const gatesSchemaCommand = buildCommand({
  docs: {
    brief: 'Print the gate file v1 JSON Schema',
  },
  parameters: {
    positional: { kind: 'tuple', parameters: [] },
    flags: {},
  },
  func: async function (this: LocalContext) {
    const { printGateFileSchema } = await import('./gateFileHandler.js');
    printGateFileSchema.call(this, {});
  },
});
