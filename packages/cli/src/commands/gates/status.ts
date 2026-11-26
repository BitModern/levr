import { buildCommand } from '@stricli/core';

import type { LocalContext } from '../../context.js';

/**
 * `levr gates status <issue>` (internal D3, internal).
 *
 * Reads `GET gate-status` through `issueGateVerificationGateStatusV1` —
 * never verify, so it issues no attempt — and, for every in_progress
 * ci_workflow gate, checks its run once with `gh` (using the repository
 * stored on the attempt) and files a check-in, or the final report when the
 * run completed, echoing the attempt's own rule_hash, repository and
 * head_sha. The check-in is filed on every call: the server throttles the
 * write, not the staleness check. A gate that shows `stale`, or whose report
 * comes back STALE_RULE, prints as superseded (rule_changed); the command
 * then re-reads gate status and cancels every `orphaned_runs` entry still
 * queued or running. ATTEMPT_ALREADY_REPORTED and RUN_ID_MISMATCH are
 * handled as `gates wait` does.
 *
 * Exit code 0 when no gate it checked ended fail, superseded or refused. A
 * gate a waiver superseded (`gate_waived`) is excused, not failed: it
 * prints as waived and its run is cancelled. A
 * transient failure (gh, the Levr API, the gate registry) is refused here,
 * not retried: this is one pass, so it exits 1 (F-043).
 */

export interface GatesStatusFlags {
  'workspace-id'?: string;
  verbose: boolean;
}

export async function gatesStatusHandler(
  this: LocalContext,
  flags: GatesStatusFlags,
  issue: string,
): Promise<void> {
  if (flags.verbose) this.logger.setVerbose(true);
  const out = (s: string) => this.process.stdout.write(`${s}\n`);
  const { openGateSession, resolveIssueRef, sdkCiGateApi, gatesRunDeps } =
    await import('./runHandler.js');
  const { checkIssueCiGates, CiWorkflowError } = await import(
    './ci-workflow.js'
  );
  const session = await openGateSession.call(this, flags['workspace-id']);
  if (!session) return;
  const resolved = await resolveIssueRef.call(this, issue, session.workspaceId);
  if (!resolved) return;
  // Gate status is read here and only here; verify is never called. Fresh
  // credentials before every call, as run, wait and ci-run do (F-002,
  // internal): a near-expired stored login refreshes instead of a 401.
  const api = sdkCiGateApi(session.refreshAuth);
  const deps = gatesRunDeps.ciDeps(api, out);
  try {
    const before = await api.gateStatus(resolved.issueId);
    for (const gate of before.gates) {
      if (gate.in_progress) continue;
      out(`${gate.gate_name ?? gate.link_id}: ${gate.status}`);
    }
    // One pass, no later poll to retry: a transient failure (gh, the Levr
    // API, the gate registry) is refused at once, so a persistent one exits
    // 1 instead of 0 forever (F-043, internal).
    const outcomes = await checkIssueCiGates(
      deps,
      resolved.issueId,
      undefined,
      new Map(),
      1,
    );
    const { outcomeFails } = await import('./wait.js');
    this.process.exitCode = outcomes.some(outcomeFails) ? 1 : 0;
  } catch (error) {
    if (!(error instanceof CiWorkflowError)) throw error;
    this.logger.error(error.message);
    this.process.exitCode = 1;
  }
}

export const gatesStatusCommand = buildCommand({
  docs: {
    brief: "Show an issue's gates and check in on its CI runs",
    fullDescription: `Read an issue's gate status (never verify) and check each in_progress
ci_workflow gate's GitHub Actions run once: file a check-in, or the final
report when the run completed. A gate redeployed during its run is printed
superseded and its run cancelled, as is every run no attempt is bound to.
A gate waived during its run prints as waived and its run is cancelled; that
never fails the exit code.

Exit code 1 when a checked gate ended fail, superseded or refused (a gh or
API failure included: one pass never retries it); else 0.

Example:
  levr gates status internal`,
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
        brief: 'Workspace ID (see levr gates run --help)',
        placeholder: 'uuid',
        optional: true,
      },
      verbose: {
        kind: 'boolean',
        default: false,
        brief: 'Show detailed output',
      },
    },
    aliases: { w: 'workspace-id', v: 'verbose' },
  },
  func: gatesStatusHandler,
});
