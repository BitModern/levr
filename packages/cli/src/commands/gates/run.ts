import { buildCommand } from '@stricli/core';

export const gatesRunCommand = buildCommand({
  docs: {
    brief: "Run an issue's gate commands and report the raw results",
    fullDescription: `Verify an issue's gates, run every local command from the current
directory (run it from the repo root), and report the raw exit code and output
tails so the server can derive each verdict.

File checks (inspect ops, printed as \`npx @levr-one/cli gates inspect '…'\`)
run inside this CLI and spawn nothing. Every other command runs EXACTLY as the
server returned it, in /bin/bash -c (or sh).

Each command is printed before it runs; use --dry-run to read them first. A
dry run runs nothing locally and shows, per command, where it would run
(\`runs\`) and the server's approval (\`approval\`). It still calls the
server's verify, which records state there. A \`confirm\` approval is not
prompted for yet: the command runs. The server validates every local command
before handing it out: a command that fails its check comes back as a
verification error, never as a command to run.

Guided gates are listed, not run: perform them and report what you observed
with report_gate_results step_results[].

ci_workflow gates (internal) run in the target repository's GitHub Actions
through your gh login: each is dispatched (or a reusable run for the same
commit is found), its begin report filed, and, without --background, waited
for until the run reports. Local gates always run to completion first.
  --background  dispatch or find the CI runs, report their begin, and return;
                follow up with levr gates wait or levr gates status
  --rerun       always dispatch a new CI run, even for a gate already
                in_progress (its old run is cancelled once the new one is
                bound). A run dispatched for another commit than HEAD is
                cancelled, reported, and replaced by a run for HEAD.

A gate in_progress on a run for another commit than HEAD (pushed since) is
refused HEAD_MOVED without --rerun (exit 1): the local gates still run and are
reported first, and nothing is dispatched for it.

Exit code 0 when every gate passes after the report, 1 otherwise. Under
--background, 0 also when nothing failed and the remaining gates are
in_progress. A --dry-run judges the gates as they stand: 0 only when every
listed gate is pass or not_applicable (or in_progress under --background),
so a dry run that lists a command to run, or no gate, exits 1. Advisory gates
never make it 1.

Examples:
  levr gates run internal
  levr gates run internal --dry-run      # list the commands; run and report nothing
  levr gates run <issue-uuid> --json
  levr gates run internal --background   # leave CI gates running
  levr gates run internal --rerun        # dispatch fresh CI runs`,
  },
  parameters: {
    positional: {
      kind: 'tuple',
      parameters: [
        {
          parse: String,
          brief: 'Issue identifier (internal) or UUID',
          placeholder: 'issue',
          optional: false,
        },
      ] as const,
    },
    flags: {
      'workspace-id': {
        kind: 'parsed',
        parse: String,
        brief:
          'Workspace ID: needed with a login token and several workspaces; a personal access token is bound to its own',
        placeholder: 'uuid',
        optional: true,
      },
      'dry-run': {
        kind: 'boolean',
        default: false,
        brief:
          'List the commands and the report entries they would produce; run nothing',
      },
      json: {
        kind: 'boolean',
        default: false,
        brief: 'Print machine-readable JSON',
      },
      verbose: {
        kind: 'boolean',
        default: false,
        brief: 'Show detailed output',
      },
      background: {
        kind: 'boolean',
        default: false,
        brief:
          'Dispatch or find ci_workflow gates, report their begin, and return with them in_progress; local gates still run in the foreground',
      },
      rerun: {
        kind: 'boolean',
        default: false,
        brief:
          'Always dispatch a new run for ci_workflow gates, including one already in_progress',
      },
      ci: {
        kind: 'boolean',
        default: false,
        brief:
          'Declare this run is CI. On GitHub Actions, attach an OIDC token (audience levr:<workspace_id>); without one the server records the run as unverified',
      },
    },
    aliases: {
      w: 'workspace-id',
      v: 'verbose',
    },
  },
  loader: async () => {
    const { gatesRunHandler } = await import('./runHandler.js');
    return gatesRunHandler;
  },
});
