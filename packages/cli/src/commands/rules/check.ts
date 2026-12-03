import { buildCommand } from '@stricli/core';

// internal D9.3: the rule-tag checker.
export const rulesCheckCommand = buildCommand({
  docs: {
    brief: 'Compare the rule tags in md files with Levr',
    fullDescription: `Find every rule tag (<!-- levr:rule RULE-n vN <hash> -->) in the tracked .md
files, or under [path], parse and hash each tagged list item, and compare it
with the rule in Levr: in_sync, stale_version, edited, conflict, missing or
orphaned. Untagged bullets beside tagged ones are reported as
untagged_candidate; a key Levr does not know as unknown_key.

Read-only unless --propose or --publish is given. --propose, from any branch,
files a pending version for each edited block of an active rule (and for a
conflict, against Levr's current version), records no placement, and moves
the block's tag to the text it filed, at the version it becomes once
accepted (the current version + 1), so accepting it needs no commit. A later check
asks Levr what became of that text: pending (left alone), rejected
(rejected_version: \`levr rules write\` reverts it) or accepted (in_sync, no
commit needed). A file merely behind an accepted version reads stale_version,
never conflict. --publish runs only on the repository's
default branch (refused elsewhere with PUBLISH_DEFAULT_BRANCH_ONLY, before any
API call): it records the placements in Levr and files a pending version for
each edited block of an active rule. Outside GitHub Actions it also needs HEAD
to be on origin's default branch already, and it ignores GITHUB_REF.

Exit code: 0 when every block is in sync, 1 otherwise; with --report, 0 except
on a malformed tag. 2 for a usage, connection or API error.

Examples:
  levr rules check --report
  levr rules check docs --report
  levr rules check --report --no-remote
  levr rules check --report --publish
  levr rules check CLAUDE.md --propose`,
  },
  parameters: {
    positional: {
      kind: 'tuple',
      parameters: [
        {
          parse: String,
          brief: 'File or directory to check (default: the whole repository)',
          placeholder: 'path',
          optional: true,
        },
      ] as const,
    },
    flags: {
      report: {
        kind: 'boolean',
        default: false,
        brief: 'Exit 0 unless a tag is malformed',
      },
      propose: {
        kind: 'boolean',
        optional: true,
        brief:
          'File a pending version for each edited block of an active rule (any branch; records no placement)',
      },
      publish: {
        kind: 'boolean',
        default: false,
        brief:
          'Record placements and file pending versions (default branch only)',
      },
      'no-remote': {
        kind: 'boolean',
        default: false,
        brief:
          'Check tag syntax only: no Levr call (for runs without a credential)',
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
    const { rulesCheckHandler } = await import('./checkHandler.js');
    return rulesCheckHandler;
  },
});
