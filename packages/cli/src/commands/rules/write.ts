import { buildCommand } from '@stricli/core';

// internal D9.4: the rule-tag writer.
export const rulesWriteCommand = buildCommand({
  docs: {
    brief: 'Write one rule into an md file as a tagged list item',
    fullDescription: `Insert or update the tagged list item for RULE-n in --file, from the rule as
Levr holds it. Only that item changes. A file that cannot be read, or whose
tags are malformed, is refused; a block that is conflict, edited or orphaned
is never written. A converged block gets a fresh tag and unchanged text.

The command never records the placement in Levr: it prints it. Commit the
write, then run \`levr rules check --publish\` on the default branch, which
records only committed files. --publish is refused. --file must be an .md
file inside the repository.

--section must match a heading exactly (case aside); a miss names the close
headings. --create-section adds a missing one at the end of the file.

A block whose text waits as a pending version is left alone; one whose filed
version was rejected is reverted to Levr's text. An edited or conflicting
block is refused unless --force, which takes Levr's text.

Examples:
  levr rules write RULE-12 --file CLAUDE.md --section "Lessons Learned"
  levr rules write RULE-12 --file AGENTS.md --section "Rules" --create-section`,
  },
  parameters: {
    positional: {
      kind: 'tuple',
      parameters: [
        {
          parse: String,
          brief: 'The rule key, e.g. RULE-12',
          placeholder: 'key',
        },
      ] as const,
    },
    flags: {
      file: {
        kind: 'parsed',
        parse: String,
        brief: 'The md file to write',
        placeholder: 'path',
      },
      section: {
        kind: 'parsed',
        parse: String,
        brief: 'Heading to add a new item under (default: end of file)',
        placeholder: 'heading',
        optional: true,
      },
      force: {
        kind: 'boolean',
        optional: true,
        brief:
          "Overwrite an edited or conflicting block with Levr's current text",
      },
      'create-section': {
        kind: 'boolean',
        optional: true,
        brief:
          'Add "## <section>" at the end of the file when it has no such heading',
      },
      publish: {
        kind: 'boolean',
        default: false,
        brief:
          'Refused: commit the write, then run `levr rules check --publish`',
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
    const { rulesWriteHandler } = await import('./writeHandler.js');
    return rulesWriteHandler;
  },
});
