import { buildCommand } from '@stricli/core';

import type { LocalContext } from '../../context.js';

/**
 * `levr gates ci-run '<op json>'` (internal D3, internal): the display
 * command of a `ci_workflow` gate. It runs one op: the issue and the gate
 * link come from `op.issue_id` and `op.levr_gate`, the rule_hash from
 * `GET gate-status`. It claims the issued attempt, finds a reusable run or
 * dispatches a new one, files the begin report itself, prints `in_progress`
 * and returns. An agent never follows it with its own report_gate_results:
 * `levr gates status` or `levr gates wait` files the rest.
 */

export interface GatesCiRunFlags {
  'workspace-id'?: string;
  verbose: boolean;
}

export async function gatesCiRunHandler(
  this: LocalContext,
  flags: GatesCiRunFlags,
  opJson: string,
): Promise<void> {
  if (flags.verbose) this.logger.setVerbose(true);
  const out = (s: string) => this.process.stdout.write(`${s}\n`);
  let raw: unknown;
  try {
    raw = JSON.parse(opJson);
  } catch {
    this.logger.error('fail_closed: the op is not JSON. Nothing was run.');
    this.process.exitCode = 1;
    return;
  }
  const { openGateSession, sdkCiGateApi, gatesRunDeps } = await import(
    './runHandler.js'
  );
  const { CiWorkflowError, describeOutcome, parseCiOp, runCiWorkflowOp } =
    await import('./ci-workflow.js');
  let op;
  try {
    op = parseCiOp(raw);
  } catch (error) {
    if (!(error instanceof CiWorkflowError)) throw error;
    this.logger.error(error.message);
    this.process.exitCode = 1;
    return;
  }
  const session = await openGateSession.call(this, flags['workspace-id']);
  if (!session) return;
  const deps = gatesRunDeps.ciDeps(
    // F-027 — fresh credentials before every call of a long wait.
    sdkCiGateApi(session.refreshAuth),
    out,
  );
  try {
    const outcome = await runCiWorkflowOp(op, {
      deps,
      issueId: op.issue_id,
      background: true,
    });
    out(describeOutcome(outcome));
    const { outcomeFails } = await import('./wait.js');
    this.process.exitCode = outcomeFails(outcome) ? 1 : 0;
  } catch (error) {
    if (!(error instanceof CiWorkflowError)) throw error;
    this.logger.error(error.message);
    this.process.exitCode = 1;
  }
}

export const gatesCiRunCommand = buildCommand({
  docs: {
    brief: "Dispatch or find a ci_workflow gate's GitHub Actions run",
    fullDescription: `Run one ci_workflow gate op (the command verify prints for the gate).

Claims the gate's issued attempt, then reuses a run of the workflow for the
same commit and gate (queued, in progress, or completed with success or
failure) or dispatches a new one with your gh login, files the begin report,
and prints in_progress. Follow it with levr gates status or levr gates wait;
never report the gate yourself.

Needs gh on PATH and logged in (gh auth login), and the commit pushed as the
head of its branch on the remote the dispatch goes to.

Example:
  levr gates ci-run '{"op":"ci_workflow","workflow":"levr.yml",...}'`,
  },
  parameters: {
    positional: {
      kind: 'tuple',
      parameters: [
        {
          parse: String,
          brief: 'The ci_workflow op, as JSON',
          placeholder: 'op-json',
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
  func: gatesCiRunHandler,
});
