import { buildCommand } from '@stricli/core';

import type { LocalContext } from '../../context.js';
import type { PlanIndexFlags } from './planIndexHandler.js';

/** `levr plan index <dir> [--check]` (internal, plan internal D5.9). */
export const planIndexCommand = buildCommand({
  docs: {
    brief: "Regenerate a plan bundle's index files",
    fullDescription: `Write index.md and deliverables/index.md of a plan bundle from its
overview and deliverables (OKF v0.3). An output that would land outside the
bundle (a symlinked deliverables/ or index.md) is refused and nothing is
written.

--check writes nothing and exits 1 when either file differs from what would
be written, when a deliverable's x-levr-issue differs from its gate
file's issue, when its x-levr-gates file does not exist, or when that gate
file has no issue while x-levr-issue is declared.

Examples:
  levr plan index specs/plans/my-plan
  levr plan index --check specs/plans/my-plan`,
  },
  parameters: {
    positional: {
      kind: 'tuple',
      parameters: [
        {
          parse: String,
          brief: 'Plan bundle directory',
          placeholder: 'dir',
          optional: false,
        },
      ] as const,
    },
    flags: {
      check: {
        kind: 'boolean',
        default: false,
        brief: 'Exit 1 when the index files are stale; write nothing',
      },
    },
  },
  func: async function (
    this: LocalContext,
    flags: PlanIndexFlags,
    dir: string,
  ) {
    const { planIndex } = await import('./planIndexHandler.js');
    planIndex.call(this, flags, dir);
  },
});
