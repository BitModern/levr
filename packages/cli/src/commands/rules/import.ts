import { buildCommand } from '@stricli/core';

// internal D7.1: bring a section's lesson bullets under rules.
export const rulesImportCommand = buildCommand({
  docs: {
    brief: 'Propose a rule for each lesson bullet of a section and tag it',
    fullDescription: `For each top-level bullet with a bold title under --section that carries no
rule tag yet, propose a convention rule in Levr and append its tag to the end
of the bullet's last line. The lesson text is never changed.

Evidence comes only from the bullet's docs/dev/lessons-learned.md#<anchor>
link (and the ENG ids in that anchor's section of the doc), else from the
commit that introduced the bullet. A bullet with neither is skipped and
reported as skipped_no_evidence: no proposal, no tag. A git failure is not
"no evidence": that bullet fails, and the command exits non-zero.

Rules are proposed, never activated: a person reviews and accepts them. The
import records no placement; commit the tags and the default-branch
\`levr rules check\` run records them. A re-run skips tagged bullets and
proposes no duplicate. A bullet whose proposal fails is left untagged and
named, and the command exits non-zero. The file is re-read before it is
written: if it changed meanwhile, nothing is written, and the RULE-n keys
already proposed are named (a re-run adopts and tags them).

Examples:
  levr rules import --file CLAUDE.md --section "Lessons Learned"
  levr rules import --file CLAUDE.md --section "Lessons Learned" --dry-run`,
  },
  parameters: {
    flags: {
      file: {
        kind: 'parsed',
        parse: String,
        brief: 'The md file holding the lessons',
        placeholder: 'path',
      },
      section: {
        kind: 'parsed',
        parse: String,
        brief: 'The heading whose bullets are imported',
        placeholder: 'heading',
      },
      repo: {
        kind: 'parsed',
        parse: String,
        brief: 'owner/name the rules bind to (default: the origin remote)',
        placeholder: 'owner/name',
        optional: true,
      },
      'repository-id': {
        kind: 'parsed',
        parse: String,
        brief: "The repository's id in Levr, bound with its name",
        placeholder: 'uuid',
        optional: true,
      },
      'dry-run': {
        kind: 'boolean',
        optional: true,
        brief: 'Resolve evidence and report; propose and write nothing',
      },
      json: {
        kind: 'boolean',
        optional: true,
        brief: 'Print the report as JSON',
      },
      'workspace-id': {
        kind: 'parsed',
        parse: String,
        brief: 'Workspace ID (for a login token with several workspaces)',
        placeholder: 'uuid',
        optional: true,
      },
    },
  },
  loader: async () => {
    const { rulesImportHandler } = await import('./importHandler.js');
    return rulesImportHandler;
  },
});
