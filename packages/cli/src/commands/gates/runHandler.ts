import {
  client,
  issueFindAllV1,
  issueGateVerificationClaimGateAttemptV1,
  issueGateVerificationGateStatusV1,
  issueGateVerificationReleaseGateClaimV1,
  issueGateVerificationReportGateResultsV1,
  issueGateVerificationVerifyGatesV1,
} from '@levr-one/sdk';
import type { LocalContext } from '../../context.js';
import { resolveToken } from '../../auth/resolve-token.js';
import { resolveWorkspaceFor } from '../../workspace/resolve-workspace.js';
import { configureClient } from '../../utils/sdk-client.js';
import {
  approvalOf,
  chooseShell,
  ciWorkflowOpOf,
  needsShell,
  NoPosixShellError,
  runInShell,
  runLocalCommands,
  runsWhere,
  type GateLocalCommand,
  type GateManualTask,
  type InspectRunner,
  type ShellRunner,
} from './gate-runner.js';
import { executeInspect } from './inspect.js';
import {
  ciCommitSha,
  ciOidcAudience,
  ciRequestHeaders,
  requestActionsOidcToken,
  withOidcJwksRetry,
} from './ci-oidc.js';
import {
  cancelOrphanedRuns,
  checkIssueCiGates,
  CiWorkflowError,
  describeOutcome,
  headMovedError,
  assertMovedHeadPushed,
  headMovedFrom,
  productionDeps,
  rerunInProgress,
  retireMovedRun,
  runCiWorkflowOp,
  type CiDriverDeps,
  type CiGateApi,
  type CiGateOutcome,
  type CiReportResponse,
  type GateStatusRead,
} from './ci-workflow.js';
import { ciGateApiFrom } from './ci-workflow-api.js';
import { isWaivedOutcome, waitExitCode, waitForCiGates } from './wait.js';

/** The server's own words for a failed SDK call, for an error line. */
function describeSdkError(error: unknown): string {
  if (typeof error === 'string') {
    return error.length > 200 ? `${error.slice(0, 200)}…` : error;
  }
  if (!error || typeof error !== 'object') return 'request failed';
  const e = error as {
    message?: unknown;
    error?: unknown;
    statusCode?: unknown;
  };
  const message = Array.isArray(e.message)
    ? e.message.map(String).join('; ')
    : typeof e.message === 'string'
      ? e.message
      : typeof e.error === 'string'
        ? e.error
        : '';
  const status = typeof e.statusCode === 'number' ? `HTTP ${e.statusCode}` : '';
  const text = [status, message].filter(Boolean).join(': ') || 'request failed';
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

export interface GatesRunFlags {
  'workspace-id'?: string;
  'dry-run': boolean;
  json: boolean;
  verbose: boolean;
  ci: boolean;
  /**
   * internal — ci_workflow gates are dispatched or found, their begin report
   * filed, and left in_progress; every other gate still runs to completion
   * in the foreground.
   */
  background: boolean;
  /** internal — ci_workflow gates always dispatch a new run. */
  rerun: boolean;
}

/** The subset of the verify / report response this command reads. */
interface VerificationSummary {
  deliverable?: string;
  status?: string;
  gates_passing?: number;
  gates_total?: number;
  local_commands?: GateLocalCommand[];
  manual_tasks?: GateManualTask[];
  gates?: Array<{
    gate_type?: string;
    status?: string;
    test_name?: string;
    actual?: string;
    link_id?: string;
  }>;
  receipts?: Array<{
    link_id: string;
    accepted: boolean;
    recorded_status?: string;
    reason?: string;
  }>;
  /**
   * internal — gates that can never run (their test deleted, or the gate
   * removed). A required one keeps the status off `all_pass`.
   */
  dead_gates?: Array<{
    link_id: string;
    /** internal R8 — the gate's name: its test's name. */
    test_name?: string | null;
    reason?: string;
    required?: boolean;
    remedy?: string;
  }>;
}

/** internal review R5 M3 — dead gates are named, with their remedy. */
function printDeadGates(
  out: (s: string) => void,
  dead: VerificationSummary['dead_gates'],
): void {
  for (const d of dead ?? []) {
    out(
      `  DEAD ${d.test_name ? `"${d.test_name}"` : d.link_id}${d.required === false ? ' (advisory)' : ''}: ` +
        `${d.reason === 'test_deleted' ? 'its test was deleted' : 'the gate was removed'}` +
        `${d.remedy ? ` — ${d.remedy}` : ''}`,
    );
  }
}

/**
 * Gate statuses that are not a failure while a CI run is still going: passed
 * (`pass`, or `not_applicable`, an exemption the server's `all_pass` counts
 * as passed by leaving it out of the denominator) or `in_progress`.
 */
const SETTLED_UNDER_BACKGROUND: readonly string[] = [
  'pass',
  'not_applicable',
  // A waiver (one that superseded a live CI attempt included, `gate_waived`)
  // never blocks Done, so it never fails the exit code.
  'waived',
  // internal D3 — unconfigured is advisory: it never blocks Done, so it
  // never fails the exit code either (F-008).
  'unconfigured',
  'in_progress',
];

/** Gate statuses that count as settled without --background. */
const SETTLED: readonly string[] = [
  'pass',
  'not_applicable',
  'unconfigured',
  'waived',
];

/**
 * The per-gate exit-code rule both `exitCodeOf` under --background and a
 * dry run use (A-006): 1 with a required dead gate or no listed gate; else 0
 * only when every listed gate is `pass` or `not_applicable` — or, under
 * --background only, `in_progress`. Any other status (`fail`, `error`,
 * `unknown`, …) is 1.
 */
export function settledGatesExitCode(
  summary: VerificationSummary,
  options: { background?: boolean; advisory?: ReadonlySet<string> } = {},
): number {
  if ((summary.dead_gates ?? []).some((d) => d.required !== false)) return 1;
  const gates = summary.gates ?? [];
  if (gates.length === 0) return 1;
  const settled =
    options.background === true ? SETTLED_UNDER_BACKGROUND : SETTLED;
  // An advisory gate (`required: false`, known from a gate-status read)
  // never fails the exit code, whatever its status (F-008).
  const advisory = options.advisory ?? new Set<string>();
  return gates.every(
    (g) =>
      settled.includes(String(g.status)) ||
      (g.link_id !== undefined && advisory.has(g.link_id)),
  )
    ? 0
    : 1;
}

/**
 * internal review R5 M3 — exit 0 only on `all_pass` with no REQUIRED dead
 * gate (an older server's summary can still count a dead gate's old pass).
 *
 * internal — `in_progress` counts as success ONLY under `--background`. Then
 * the exit code is 0 only when no gate failed and every gate that has not
 * passed (`pass`, or the exemption `not_applicable` that `all_pass` already
 * counts as passed) is in_progress (its CI run still going). Without that flag an
 * in_progress summary is never 0: a plain `gates run` waits for the runs.
 */
export function exitCodeOf(
  summary: VerificationSummary,
  options: { background?: boolean; advisory?: ReadonlySet<string> } = {},
): number {
  const requiredDead = (summary.dead_gates ?? []).some(
    (d) => d.required !== false,
  );
  if (requiredDead) return 1;
  if (options.background === true) {
    // DEC-2953 — under --background the exit code is exactly the per-gate
    // rule; the summary status is not read: 0 only when the summary lists
    // gates, none of them failed or is pending, and every one that has not
    // passed is in_progress. fail_closed: an empty list proves nothing.
    return settledGatesExitCode(summary, {
      background: true,
      ...(options.advisory ? { advisory: options.advisory } : {}),
    });
  }
  // Without --background, only all_pass is 0, and in_progress never counts:
  // a listed gate still in_progress makes it 1 whatever the status says.
  if (summary.status !== 'all_pass') return 1;
  return (summary.gates ?? []).some((g) => g.status === 'in_progress') ? 1 : 0;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** How long a plain (foreground) `gates run` waits for its CI runs. */
export const FOREGROUND_CI_WAIT_MS = 6 * 60 * 60 * 1000;

/**
 * Seams for tests: the shell runner (production: `chooseShell`'s bash), the
 * in-process inspect runner (internal review C1), the shell resolution
 * checked BEFORE anything runs (F-020), and (internal) the ci_workflow
 * driver's `gh`/`git` executor, sleeper and clock.
 */
export const gatesRunDeps: {
  run: ShellRunner;
  inspect: InspectRunner;
  resolveShell: () => unknown;
  ciDeps: (api: CiGateApi, out: (line: string) => void) => CiDriverDeps;
} = {
  run: runInShell,
  inspect: (opJson) => executeInspect(opJson),
  resolveShell: () => chooseShell(),
  ciDeps: productionDeps,
};

/**
 * internal — `GET gate-status`, `POST gate-claims` and `POST gate-results`
 * over the public SDK, for the ci_workflow driver.
 */
export function sdkCiGateApi(beforeCall?: () => Promise<void>): CiGateApi {
  return ciGateApiFrom(
    {
      issueGateVerificationGateStatusV1: (o) =>
        issueGateVerificationGateStatusV1(o),
      issueGateVerificationClaimGateAttemptV1: (o) =>
        issueGateVerificationClaimGateAttemptV1(o),
      issueGateVerificationReportGateResultsV1: (o) =>
        issueGateVerificationReportGateResultsV1(o),
      issueGateVerificationReleaseGateClaimV1: (o) =>
        issueGateVerificationReleaseGateClaimV1(o),
    },
    beforeCall ? { beforeCall } : {},
  );
}

/**
 * Authenticate, configure the SDK and resolve the workspace: the start of
 * every gates command that talks to the server. `afterConfigure` runs right
 * after the SDK is configured, before any request. Null (error logged, exit
 * code 1) when either fails.
 *
 * `refreshAuth` (F-027, internal) re-resolves a stored login before a call:
 * `resolveToken` re-reads the credentials file and refreshes the access token
 * when it is within 5 minutes of expiry. The new token goes into the same
 * `auth` object the SDK's `auth: () => auth.token` callback reads, so the
 * workspace and CI headers set on the client stay as they are. A LEVR_TOKEN
 * from the environment is never refreshed. Concurrent calls share one
 * refresh, so a rotating refresh token is never spent twice.
 */
export async function openGateSession(
  this: LocalContext,
  workspaceFlag: string | undefined,
  afterConfigure?: () => void,
): Promise<{ workspaceId?: string; refreshAuth: () => Promise<void> } | null> {
  let auth;
  try {
    auth = await resolveToken();
  } catch (err) {
    this.logger.error(
      err instanceof Error ? err.message : 'Authentication failed.',
    );
    this.process.exitCode = 1;
    return null;
  }
  configureClient(auth);
  afterConfigure?.();
  const session = auth;
  let refreshing: Promise<void> | null = null;
  const refreshAuth = (): Promise<void> => {
    if (session.source === 'env') return Promise.resolve();
    refreshing ??= (async () => {
      try {
        session.token = (await resolveToken()).token;
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  };
  // Looked up for a JWT; for a PAT an explicit --workspace-id or
  // LEVR_WORKSPACE_ID is sent as given and the server refuses a mismatch;
  // with neither the token's own workspace applies (internal).
  try {
    const ws = await resolveWorkspaceFor(auth, workspaceFlag);
    if (!ws) return { refreshAuth };
    client.setConfig({ ...client.getConfig(), workspaceId: ws.workspaceId });
    return { workspaceId: ws.workspaceId, refreshAuth };
  } catch (err) {
    this.logger.error(
      err instanceof Error ? err.message : 'Workspace resolution failed.',
    );
    this.process.exitCode = 1;
    return null;
  }
}

/**
 * An identifier (internal) or a UUID to the issue's UUID and workspace. Null
 * (error logged, exit code 1) when it is not found.
 */
export async function resolveIssueRef(
  this: LocalContext,
  issue: string,
  workspaceId: string | undefined,
): Promise<{ issueId: string; workspaceId?: string } | null> {
  if (UUID_RE.test(issue)) {
    return { issueId: issue, ...(workspaceId ? { workspaceId } : {}) };
  }
  const found = await issueFindAllV1({
    query: { 'filter.identifier': [`$eq:${issue}`], limit: 1 },
  });
  const row = (
    found.data as
      | { data?: Array<{ id: string; workspace_id?: string }> }
      | undefined
  )?.data?.[0];
  if (found.error || !row) {
    // Say WHERE it was looked for and what the server said: a 400 for a
    // missing Workspace-Id, or a 403 for a PAT naming another workspace,
    // used to read as a plain not-found (internal).
    const where = workspaceId
      ? `workspace ${workspaceId}`
      : "the token's workspace";
    this.logger.error(
      found.error
        ? `Could not look up issue ${issue} in ${where} (${describeSdkError(found.error)}).`
        : `Issue ${issue} not found in ${where}.`,
    );
    this.process.exitCode = 1;
    return null;
  }
  const ws = workspaceId ?? row.workspace_id;
  return { issueId: row.id, ...(ws ? { workspaceId: ws } : {}) };
}

/**
 * `levr gates run <issue>` — internal F. Verify the deliverable's gates, run
 * each `local_commands` entry exactly as returned, report the raw facts, and
 * list any guided gates (which a person or agent performs and reports with
 * `report_gate_results` step_results — this command never reports them).
 *
 * internal F-008 — the commands come from the server, so nothing runs unseen:
 *  - every command is printed BEFORE it runs (to stderr under `--json`, so
 *    the JSON on stdout stays parseable);
 *  - `--dry-run` lists the commands and the report entries they would
 *    produce, and runs NOTHING.
 * There is no local allowlist (user decision 2026-09-25, review R3-01): the
 * SERVER validates every local command it renders (`validateGateCommand`)
 * and returns one that fails as a verification error, never as a command.
 *
 * internal — `local_commands` are split in two. (Guided gates are not
 * local commands and have no op: `manual_tasks` are listed for a person or
 * agent to perform, never run by this command, with or without a flag.) Every entry whose op is
 * `ci_workflow` is routed to `runCiWorkflowOp` (the GitHub Actions driver,
 * in this process); its display string is never executed and it is never
 * passed to `runLocalCommands`. The remaining entries (shell and inspect
 * ops) go to `runLocalCommands`, run FIRST, to completion, in the
 * foreground, and are reported before any CI gate is dispatched — with or
 * without `--background`. Then each ci_workflow gate is dispatched or found
 * and its begin report filed. Under `--background` the command returns
 * there, leaving those gates in_progress; without it, it waits for every
 * in_progress gate as `gates wait` does. `--rerun` dispatches a new run for
 * every ci_workflow gate, including one already in_progress (which verify
 * hands no command for, so it is read from `GET gate-status`).
 *
 * Exit code: 0 when the server's summary after the report is `all_pass`
 * (or, with nothing to run, already all_pass); 1 otherwise, so a CI step can
 * gate on it. Under `--background` the exit code is the per-gate rule alone
 * (DEC-2953): 0 only when no gate failed and every remaining gate is
 * in_progress or passing, whatever the summary status says.
 */
export async function gatesRunHandler(
  this: LocalContext,
  flags: GatesRunFlags,
  issue: string,
): Promise<void> {
  if (flags.verbose) this.logger.setVerbose(true);
  const out = (s: string) => this.process.stdout.write(`${s}\n`);

  // `--ci` declares CI on every request; the OIDC token itself is fetched
  // later, per request (review H7). After configureClient: that call
  // replaces the SDK config outright.
  const setCiHeaders = (oidc: string | null) => {
    const current = client.getConfig();
    client.setConfig({
      ...current,
      headers: { ...current.headers, ...ciRequestHeaders(oidc) },
    });
  };
  const session = await openGateSession.call(
    this,
    flags['workspace-id'],
    () => {
      if (flags.ci) setCiHeaders(null);
    },
  );
  if (!session) return;
  const resolved = await resolveIssueRef.call(this, issue, session.workspaceId);
  if (!resolved) return;
  const issueId = resolved.issueId;
  let workspaceId = resolved.workspaceId;

  // Review H7 — the token is minted for one workspace and lives minutes, so
  // it is requested fresh right before each verify and report, never once at
  // start-up. A PAT carries no workspace the CLI can see, so the issue says.
  const commitSha = flags.ci ? ciCommitSha() : undefined;
  // F-027 — every refresh also renews a stored login, and it runs before
  // EVERY ci_workflow API call (the CiGateApi below), not only at start-up:
  // a foreground wait polls for up to FOREGROUND_CI_WAIT_MS.
  const refreshCiToken = async (): Promise<void> => {
    await session.refreshAuth();
    if (!flags.ci) return;
    if (!workspaceId) {
      const found = await issueFindAllV1({
        query: { 'filter.id': [`$eq:${issueId}`], limit: 1 },
      });
      workspaceId = (
        found.data as { data?: Array<{ workspace_id?: string }> } | undefined
      )?.data?.[0]?.workspace_id;
    }
    setCiHeaders(
      workspaceId
        ? await requestActionsOidcToken(ciOidcAudience(workspaceId))
        : null,
    );
  };
  const ciBody = commitSha ? { commit_sha: commitSha } : {};
  // A dry run runs nothing, so it tells verify so (`intent: 'check'`, optional;
  // absent on a real run, which is `run`): verify must not withdraw a standing CI pass for a
  // caller that will not run the gate. Only the first verify carries it.
  const verifyBody =
    flags['dry-run'] === true ? { ...ciBody, intent: 'check' } : ciBody;

  await refreshCiToken();
  const verified = await withOidcJwksRetry(() =>
    issueGateVerificationVerifyGatesV1({
      path: { id: issueId },
      ...(commitSha || flags['dry-run'] === true
        ? { body: verifyBody as never }
        : {}),
    }),
  );
  if (verified.error) {
    this.logger.error(
      `verify-gates failed (${String(verified.response?.status ?? 'unknown')}): ${JSON.stringify(verified.error)}`,
    );
    this.process.exitCode = 1;
    return;
  }
  const summary = verified.data as VerificationSummary;
  const allCommands = summary.local_commands ?? [];
  // internal — ci_workflow ops go to the driver; every other local command
  // (shell and inspect ops) goes to runLocalCommands.
  const ciCommands = allCommands.filter((c) => ciWorkflowOpOf(c) !== null);
  const commands = allCommands.filter((c) => ciWorkflowOpOf(c) === null);
  const tasks = summary.manual_tasks ?? [];
  // Guided gates (`manual_tasks`) are not local commands: a person or agent
  // performs and reports them, with or without --background (listed below).
  const label = summary.deliverable ?? issue;
  const background = flags.background === true;
  // A gate already in_progress gets no command from verify: a foreground run
  // waits for it, and --rerun dispatches it again. Only a ci_workflow gate
  // can be in_progress (the server gives no other gate that state), so every
  // non-ci_workflow gate is in `commands` and runs in the foreground below.
  const inProgressAtVerify = (summary.gates ?? []).some(
    (g) => g.status === 'in_progress',
  );
  const followInProgress =
    inProgressAtVerify && (!background || flags.rerun === true);
  // F-008 / G28 — an advisory (required: false) gate never fails the exit
  // code, on every path that applies the per-gate rule (the early return,
  // the dry run, a run with no CI gate and the CI path below). The verify and
  // report summaries carry no required-ness, so when the rule would exit 1
  // the advisory set is read from gate status; an unreadable status leaves
  // it empty, so the exit stays 1 (fail closed).
  const withAdvisory = async (
    judged: VerificationSummary,
    rule: (advisory?: ReadonlySet<string>) => number,
  ): Promise<number> => {
    const code = rule();
    if (code === 0) return code;
    // Read only when advisory gates could change it: were every listed gate
    // advisory and it still exits 1 (a required dead gate, no gate listed),
    // gate status is not read.
    const listed = new Set(
      (judged.gates ?? []).flatMap((g) => (g.link_id ? [g.link_id] : [])),
    );
    if (rule(listed) !== 0) return code;
    let advisory: Set<string>;
    try {
      const status = await sdkCiGateApi(refreshCiToken).gateStatus(issueId);
      advisory = new Set(
        status.gates.filter((g) => g.required === false).map((g) => g.link_id),
      );
    } catch (error) {
      if (!(error instanceof CiWorkflowError)) throw error;
      this.logger.error(error.message);
      return code;
    }
    return advisory.size === 0 ? code : rule(advisory);
  };

  // PR #4815 review 4699056056 — a gate in_progress on a run dispatched for
  // another commit than HEAD (a push since) is never followed or counted as
  // in_progress for HEAD. Without --rerun the run is refused before anything
  // runs (exit 1), naming --rerun and gates wait; --rerun retires that run
  // and dispatches HEAD below. fail_closed: an unreadable gate status or
  // HEAD refuses too. A dry run reads nothing.
  // The refusal never skips the local gates: they always run to completion
  // and are reported first, then the moved gate is refused (exit 1) with
  // nothing dispatched for it. With no local command to run it refuses at once.
  const movedRefusals: Array<{
    link_id?: string;
    required?: boolean;
    code: string;
    message: string;
  }> = [];
  // A refused gate follows the per-gate rule: a required one (or one whose
  // required-ness is unknown) makes the exit 1; an advisory one never does,
  // and the rest of the run is judged as usual with it counted advisory.
  const movedOutcomes = () =>
    movedRefusals.map((r) => ({
      state: 'refused' as const,
      ...(r.link_id ? { link_id: r.link_id } : {}),
      code: r.code,
      reason: r.message,
    }));
  const movedExitCode = async (
    judged: VerificationSummary,
  ): Promise<number> => {
    const movedAdvisory = new Set(
      movedRefusals.flatMap((r) =>
        r.link_id && r.required === false ? [r.link_id] : [],
      ),
    );
    if (movedRefusals.some((r) => !r.link_id || r.required !== false)) return 1;
    return withAdvisory(judged, (advisory) =>
      settledGatesExitCode(judged, {
        background,
        advisory: new Set([...(advisory ?? []), ...movedAdvisory]),
      }),
    );
  };
  if (inProgressAtVerify && flags.rerun !== true && !flags['dry-run']) {
    try {
      const status = await sdkCiGateApi(refreshCiToken).gateStatus(issueId);
      const headDeps = gatesRunDeps.ciDeps(
        sdkCiGateApi(refreshCiToken),
        (line) => this.process.stderr.write(`${line}\n`),
      );
      for (const gate of status.gates) {
        if (!gate.in_progress) continue;
        const moved = await headMovedFrom(headDeps, gate);
        if (moved) {
          const error = headMovedError(issueId, gate, moved);
          movedRefusals.push({
            link_id: gate.link_id,
            required: gate.required !== false,
            code: error.code,
            message: error.message,
          });
        }
      }
    } catch (error) {
      if (!(error instanceof CiWorkflowError)) throw error;
      movedRefusals.push({ code: error.code, message: error.message });
    }
    if (movedRefusals.length > 0 && commands.length === 0) {
      for (const r of movedRefusals) this.logger.error(r.message);
      const code = await movedExitCode(summary);
      this.process.exitCode = code;
      if (flags.json) {
        out(
          JSON.stringify(
            {
              verify: summary,
              ci: { outcomes: movedOutcomes() },
              exit_code: code,
            },
            null,
            2,
          ),
        );
      } else {
        // Guided gates are always listed, as a normal run lists them.
        printManualTasks(out, tasks);
      }
      return;
    }
  }

  if (allCommands.length === 0 && (!followInProgress || flags['dry-run'])) {
    if (!flags.json) {
      out(
        `${label}: no local commands to run (status ${summary.status ?? 'unknown'}, ` +
          `${summary.gates_passing ?? 0}/${summary.gates_total ?? 0} gates passing).`,
      );
      printDeadGates(out, summary.dead_gates);
      printManualTasks(out, tasks);
    } else {
      out(JSON.stringify({ verify: summary }, null, 2));
    }
    this.process.exitCode = background
      ? await withAdvisory(summary, (advisory) =>
          exitCodeOf(summary, {
            background,
            ...(advisory ? { advisory } : {}),
          }),
        )
      : exitCodeOf(summary, { background });
    return;
  }

  if (flags['dry-run']) {
    // Lists, never executes: a dry run exists to let a person read what a
    // real run would do before anything touches their machine. A ci_workflow
    // op lists as `in-process`: it is dispatched by this CLI, never spawned.
    out(
      JSON.stringify(
        {
          dry_run: true,
          deliverable: label,
          commands: allCommands.map((c) => ({
            test_name: c.test_name ?? c.gate_type,
            gate_type: c.gate_type,
            link_id: c.link_id,
            command: c.command,
            // Where it runs, and what the server approved it as. Display
            // only: a `confirm` command is not prompted for yet (D10).
            runs: runsWhere(c),
            ...approvalOf(c),
            ...(c.expected !== undefined ? { expected: c.expected } : {}),
            ...(c.step_id ? { step_id: c.step_id } : {}),
            ...(c.rule_hash ? { rule_hash: c.rule_hash } : {}),
          })),
          // One report entry per command: this shape, with the exit code and
          // the output tails filled in by the run.
          report_entry_shape: {
            gate_type: '<gate_type>',
            link_id: '<link_id>',
            status: 'pass | fail (exit code 0 or not)',
            output: '<last 4000 chars of stdout+stderr>',
            step_id: '<step_id>',
            rule_hash: '<rule_hash>',
            steps: [
              {
                command: '<command, exactly as above>',
                exit_code: '<n>',
                stdout_tail: '<last 4000 chars>',
                stderr_tail: '<last 4000 chars>',
              },
            ],
          },
        },
        null,
        2,
      ),
    );
    if (!flags.json) printManualTasks(out, tasks);
    // A dry run never falls through without an exit code. Both branches use
    // the one per-gate rule (`settledGatesExitCode`, A-006): 0 only when
    // every listed gate is pass or not_applicable, plus in_progress under
    // --background (G28). A gate in fail, error or any other status is 1
    // either way. An advisory gate never fails it (F-008).
    this.process.exitCode = await withAdvisory(summary, (advisory) =>
      settledGatesExitCode(summary, {
        background,
        ...(advisory ? { advisory } : {}),
      }),
    );
    return;
  }

  // internal F-020 — no bash and no sh: refuse before running anything,
  // naming what to install. Never fall back to cmd.exe. Inspect and
  // ci_workflow ops run in process, so a run made only of them needs no
  // shell.
  if (needsShell(commands)) {
    try {
      gatesRunDeps.resolveShell();
    } catch (error) {
      if (!(error instanceof NoPosixShellError)) throw error;
      this.logger.error(error.message);
      this.process.exitCode = 1;
      return;
    }
  }

  // Printed BEFORE each command runs; stderr under --json keeps stdout JSON.
  const announce = (s: string) =>
    flags.json ? this.process.stderr.write(`${s}\n`) : out(s);

  // ── 1. Local gates: run to completion in the foreground, and report. ──
  let after: VerificationSummary = summary;
  // Under --json with CI gates, the local results wait for the one document.
  let localJson: { results: unknown; report: VerificationSummary } | null =
    null;
  const runLocal = (list: GateLocalCommand[]) =>
    runLocalCommands(
      list,
      gatesRunDeps.run,
      (_command, result) => {
        if (flags.json) return;
        out(`  [exit ${result.steps[0]!.exit_code}]`);
      },
      (command, index) => {
        announce(
          `[${index + 1}/${list.length}] ${command.test_name ?? command.gate_type}: ${command.command}`,
        );
        // internal — a judge runs as `"${__j[@]}"`, so name the program the
        // binding is about to execute on this machine before it runs.
        if (command.judge_program) {
          announce(`[judge] running ${command.judge_program}`);
        }
      },
      gatesRunDeps.inspect,
    );
  if (commands.length > 0) {
    const results = runLocal(commands);

    await refreshCiToken();
    const reported = await withOidcJwksRetry(() =>
      issueGateVerificationReportGateResultsV1({
        path: { id: issueId },
        body: { results, ...ciBody } as never,
      }),
    );
    if (reported.error) {
      this.logger.error(
        `gate-results failed (${String(reported.response?.status ?? 'unknown')}): ${JSON.stringify(reported.error)}`,
      );
      this.process.exitCode = 1;
      return;
    }
    after = reported.data as VerificationSummary;

    if (flags.json) {
      // With CI gates to follow, the document is written once, at the end,
      // with their outcomes in it (F-004): exactly one JSON document.
      if (
        ciCommands.length === 0 &&
        !followInProgress &&
        movedRefusals.length === 0
      ) {
        out(JSON.stringify({ results, report: after }, null, 2));
      } else {
        localJson = { results, report: after };
      }
    } else {
      out('');
      out(
        `${after.deliverable ?? label}: ${after.status ?? 'unknown'} — ` +
          `${after.gates_passing ?? 0}/${after.gates_total ?? 0} gates passing`,
      );
      for (const g of after.gates ?? []) {
        if (g.status === 'pass') continue;
        out(
          `  ${String(g.status).toUpperCase()} ${g.test_name ?? g.gate_type}: ${String(g.actual ?? '').slice(0, 300)}`,
        );
      }
      for (const r of after.receipts ?? []) {
        if (!r.accepted) out(`  REJECTED ${r.link_id}: ${r.reason ?? ''}`);
      }
      printDeadGates(out, after.dead_gates ?? summary.dead_gates);
      printManualTasks(out, tasks);
    }
  }

  if (movedRefusals.length > 0) {
    // The local gates ran and were reported above; the moved CI gate is
    // refused HEAD_MOVED and nothing is dispatched (no CI command runs).
    for (const r of movedRefusals) this.logger.error(r.message);
    const movedCode = await movedExitCode({
      ...after,
      dead_gates: after.dead_gates ?? summary.dead_gates,
    });
    this.process.exitCode = movedCode;
    if (flags.json) {
      out(
        JSON.stringify(
          {
            ...(localJson ?? {}),
            ci: { outcomes: movedOutcomes() },
            exit_code: movedCode,
          },
          null,
          2,
        ),
      );
    }
    return;
  }

  if (ciCommands.length === 0 && !followInProgress) {
    const settled = {
      ...after,
      dead_gates: after.dead_gates ?? summary.dead_gates,
    };
    this.process.exitCode = background
      ? await withAdvisory(settled, (advisory) =>
          exitCodeOf(settled, {
            background,
            ...(advisory ? { advisory } : {}),
          }),
        )
      : exitCodeOf(settled, { background });
    return;
  }

  // ── 2. ci_workflow gates: dispatch or find, file the begin report. ──
  await refreshCiToken();
  let lastCiReport: CiReportResponse | null = null;
  const sdkApi = sdkCiGateApi(refreshCiToken);
  const api: CiGateApi = {
    ...sdkApi,
    reportCiRun: async (id, entry) => {
      const response = await sdkApi.reportCiRun(id, entry);
      lastCiReport = response;
      return response;
    },
  };
  const deps = gatesRunDeps.ciDeps(api, announce);
  const outcomes: CiGateOutcome[] = [];
  const failClosed = (linkId: string, error: unknown): void => {
    if (!(error instanceof CiWorkflowError)) throw error;
    this.logger.error(error.message);
    outcomes.push({
      state: 'refused',
      link_id: linkId,
      code: error.code,
      reason: error.message,
    });
  };
  for (const [index, command] of ciCommands.entries()) {
    announce(
      `[ci ${index + 1}/${ciCommands.length}] ${command.test_name ?? command.gate_type}: ${command.command}`,
    );
    try {
      outcomes.push(
        await runCiWorkflowOp(ciWorkflowOpOf(command), {
          deps,
          issueId,
          ...(command.rule_hash ? { ruleHash: command.rule_hash } : {}),
          rerun: flags.rerun === true,
          // Every CI gate is dispatched first, so the runs go in parallel;
          // the foreground wait below follows them all.
          background: true,
        }),
      );
    } catch (error) {
      failClosed(command.link_id, error);
    }
  }
  // Advisory gates (`required: false`) never fail the exit code (F-008);
  // which they are is read from gate status below.
  const advisory = new Set<string>();
  // internal — which gates are unconfigured (advisory, internal) is read
  // ONCE, from the pre-run verify summary. Every later read is too late: once
  // a CI outcome is on the ledger the server lists the gate failing (fail
  // ranks first, the newest row wins), so a post-report summary or the final
  // gate-status read no longer says unconfigured. Both exit paths use it.
  const unconfiguredLinks: ReadonlySet<string> = new Set(
    (summary.gates ?? []).flatMap((g) =>
      g.status === 'unconfigured' && g.link_id !== undefined ? [g.link_id] : [],
    ),
  );
  const noteAdvisory = (status: GateStatusRead): void => {
    for (const g of status.gates) {
      if (g.required === false) advisory.add(g.link_id);
    }
  };
  // F-014 — every gate-status read here is guarded: an error is logged and
  // the orphan cancel and outcome printing still run. A failed --rerun read
  // refuses its gates and a failed final read exits 1.
  const readStatus = async (): Promise<GateStatusRead | null> => {
    try {
      const status = await api.gateStatus(issueId);
      noteAdvisory(status);
      return status;
    } catch (error) {
      if (!(error instanceof CiWorkflowError)) throw error;
      this.logger.error(error.message);
      return null;
    }
  };
  if (flags.rerun === true && inProgressAtVerify) {
    const handled = new Set(ciCommands.map((c) => c.link_id));
    const status = await readStatus();
    if (!status) {
      // Gate status unreadable: every gate verify listed in_progress is
      // refused, never silently skipped.
      for (const g of summary.gates ?? []) {
        if (g.status !== 'in_progress' || !g.link_id) continue;
        if (handled.has(g.link_id)) continue;
        outcomes.push({
          state: 'refused',
          link_id: g.link_id,
          code: 'API_FAILED',
          reason: 'gate status could not be read to rerun this gate',
        });
      }
    }
    // PR #4815 review 4699056056 — a gate whose run is bound to another
    // commit than HEAD cannot be rebound (the server pins head_sha): its run
    // is retired (cancelled, its final report filed) and the gate is
    // dispatched for HEAD under the fresh attempt a second verify issues.
    const retired = new Map<string, CiGateOutcome>();
    for (const gate of status?.gates ?? []) {
      if (!gate.in_progress || handled.has(gate.link_id)) continue;
      try {
        const moved = await headMovedFrom(deps, gate);
        if (moved) {
          // Nothing is cancelled unless HEAD can be dispatched: a HEAD that is
          // not the pushed head refuses here (SHA_NOT_PUSHED_HEAD), old run kept.
          await assertMovedHeadPushed(deps, gate, moved);
          announce(
            `${gate.link_id}: run ${moved.run_id} tests ${moved.bound}, not HEAD ${moved.head}; retiring it`,
          );
          const ended = await retireMovedRun(deps, issueId, gate);
          announce(describeOutcome(ended));
          if (ended.state === 'in_progress' || ended.state === 'refused') {
            outcomes.push(
              ended.state === 'refused'
                ? ended
                : {
                    state: 'refused',
                    link_id: gate.link_id,
                    code: 'HEAD_MOVED',
                    reason:
                      `run ${moved.run_id} was cancelled but has not completed yet; ` +
                      `run levr gates wait ${issue}, then levr gates run ${issue} --rerun`,
                  },
            );
          } else {
            retired.set(gate.link_id, ended);
          }
          continue;
        }
        outcomes.push(
          await rerunInProgress(
            { deps, issueId, rerun: true, background: true },
            issueId,
            gate,
          ),
        );
      } catch (error) {
        failClosed(gate.link_id, error);
      }
    }
    if (retired.size > 0) {
      await refreshCiToken();
      const again = await withOidcJwksRetry(() =>
        issueGateVerificationVerifyGatesV1({
          path: { id: issueId },
          ...(commitSha ? { body: ciBody as never } : {}),
        }),
      );
      // EVERY CI command this verify issues is dispatched, not only the
      // retired gates': it is issue-wide, so it also re-issues a gate that
      // finished meanwhile (the server withdraws its pass), and an issued
      // attempt nobody dispatches strands the gate run.
      const againCommands = again.error
        ? []
        : ((again.data as VerificationSummary).local_commands ?? []);
      const reissued = againCommands.filter((c) => ciWorkflowOpOf(c) !== null);
      // The same issue-wide verify also re-issues shell and inspect gates
      // (the server withdraws a pass it had recorded): they run and report
      // here exactly as in a normal run, never left issued and unreported.
      const reissuedLocal = againCommands.filter(
        (c) => ciWorkflowOpOf(c) === null,
      );
      if (reissuedLocal.length > 0) {
        const refuseLocal = (code: string, reason: string): void => {
          this.logger.error(reason);
          for (const c of reissuedLocal) {
            outcomes.push({
              state: 'refused',
              link_id: c.link_id,
              code,
              reason,
            });
          }
        };
        let shellOk = true;
        if (needsShell(reissuedLocal)) {
          try {
            gatesRunDeps.resolveShell();
          } catch (error) {
            if (!(error instanceof NoPosixShellError)) throw error;
            shellOk = false;
            refuseLocal('NO_SHELL', error.message);
          }
        }
        if (shellOk) {
          const localResults = runLocal(reissuedLocal);
          await refreshCiToken();
          const localReport = await withOidcJwksRetry(() =>
            issueGateVerificationReportGateResultsV1({
              path: { id: issueId },
              body: { results: localResults, ...ciBody } as never,
            }),
          );
          if (localReport.error) {
            refuseLocal(
              'API_FAILED',
              `gate-results failed (${String(localReport.response?.status ?? 'unknown')}): ${JSON.stringify(localReport.error)}`,
            );
          } else {
            for (const r of localResults as Array<{
              link_id?: string;
              status?: string;
            }>) {
              if (r.status !== 'pass' && r.link_id) {
                outcomes.push({ state: 'fail', link_id: r.link_id });
              }
            }
          }
        }
      }
      for (const command of reissued) {
        const wasRetired = retired.delete(command.link_id);
        try {
          const outcome = await runCiWorkflowOp(ciWorkflowOpOf(command), {
            deps,
            issueId,
            ...(command.rule_hash ? { ruleHash: command.rule_hash } : {}),
            rerun: wasRetired,
            background: true,
          });
          // One outcome per gate: this dispatch replaces any earlier outcome
          // recorded for the same link in this run.
          for (let i = outcomes.length - 1; i >= 0; i--) {
            if (outcomes[i]?.link_id === command.link_id) outcomes.splice(i, 1);
          }
          outcomes.push(outcome);
        } catch (error) {
          failClosed(command.link_id, error);
        }
      }
      // fail_closed: a retired gate verify issued no new attempt for was not
      // dispatched for HEAD, whatever its old run recorded.
      for (const [linkId, ended] of retired) {
        outcomes.push({
          state: 'refused',
          link_id: linkId,
          code: again.error ? 'API_FAILED' : 'NO_ATTEMPT',
          reason: again.error
            ? `verify-gates failed (${String(again.response?.status ?? 'unknown')}) after its old run was retired`
            : `its old run was retired (${ended.state}) but verify issued no new attempt to dispatch for HEAD`,
        });
      }
    }
  }
  try {
    const status = await readStatus();
    if (status) await cancelOrphanedRuns(deps, status.orphaned_runs);
  } catch (error) {
    if (!(error instanceof CiWorkflowError)) throw error;
    this.logger.error(error.message);
  }
  for (const outcome of outcomes) announce(describeOutcome(outcome));
  // Guided gates are listed as before. With local commands they were listed
  // with the local report above; with none, they are listed here.
  if (commands.length === 0 && !flags.json) printManualTasks(out, tasks);

  // F-004 — under --json, ONE document: the local results (if any), the CI
  // outcomes and the exit code. Human lines went to stderr (`announce`).
  const finish = (exitCode: number, ci: Record<string, unknown> = {}): void => {
    this.process.exitCode = exitCode;
    if (!flags.json) return;
    out(
      JSON.stringify(
        {
          ...(localJson ?? {}),
          ci: { outcomes, ...ci },
          exit_code: exitCode,
        },
        null,
        2,
      ),
    );
  };

  if (background) {
    // G28 — a CI gate's outcome is folded into the per-gate rule as that
    // gate's status (`withCiOutcomes`); it never decides the exit code on its
    // own. A failed or refused REQUIRED CI gate is a failing status (exit 1);
    // an advisory one never fails it (F-008), and no outcome on a gate the
    // PRE-RUN verify summary lists as unconfigured fails it either
    // (`unconfiguredLinks`, `isAdvisoryUnconfiguredOutcome`, internal), even
    // when the post-report summary already lists it failing (internal).
    // Exit 0 only when nothing failed and every remaining gate is in_progress
    // (in_progress is success only under --background; printed above).
    const finalSummary: VerificationSummary =
      (lastCiReport as VerificationSummary | null) ?? after;
    finish(
      exitCodeOf(
        withCiOutcomes(
          {
            ...finalSummary,
            dead_gates: finalSummary.dead_gates ?? summary.dead_gates,
          },
          outcomes,
          unconfiguredLinks,
        ),
        { background: true, advisory },
      ),
    );
    return;
  }

  // ── 3. Foreground: wait for every in_progress gate, as gates wait does. ──
  let waited;
  try {
    waited = await waitForCiGates(deps, issueId, {
      timeoutMs: FOREGROUND_CI_WAIT_MS,
      check: checkIssueCiGates,
    });
  } catch (error) {
    if (!(error instanceof CiWorkflowError)) throw error;
    this.logger.error(error.message);
    finish(1, { error: error.message });
    return;
  }
  // The per-gate rule over each CI gate's LATEST outcome (the wait's, else
  // the dispatch's): a required gate that failed, was refused or is still
  // in_progress exits 1; an advisory gate's outcome never fails the exit code
  // (F-008), and the final read below still holds an advisory in_progress.
  // A dispatch's in_progress is not an outcome here: the wait followed that
  // run, and a gate it no longer found in_progress is settled by the final
  // read.
  const latest = new Map<string, CiGateOutcome>();
  for (const o of outcomes) {
    if (o.state !== 'in_progress') latest.set(o.link_id, o);
  }
  for (const o of waited.outcomes) latest.set(o.link_id, o);
  // An unconfigured gate is advisory (internal): a fail, refused or
  // superseded outcome on a gate the PRE-RUN verify summary lists as
  // unconfigured is dropped from the wait verdict (the same
  // `isAdvisoryUnconfiguredOutcome` rule `withCiOutcomes` applies on the
  // --background path), and `foregroundExitOf` exempts those gates from the
  // final read's unsettled set (internal). This does NOT override G28: a gate
  // the final read still finds in_progress, unconfigured or not, exits 1 on
  // the foreground; in_progress is held as success only under --background.
  const waitedExit = waitExitCode(
    [...latest.values()].filter(
      (o) =>
        !advisory.has(o.link_id) &&
        !isAdvisoryUnconfiguredOutcome(
          o,
          unconfiguredLinks.has(o.link_id) ? 'unconfigured' : undefined,
        ),
    ),
  );
  if (waitedExit !== 0) {
    finish(1, { wait: waited.outcomes });
    return;
  }
  // Every CI gate passed: the issue passes when every required gate does.
  const final = await readStatus();
  if (!final) {
    finish(1, { wait: waited.outcomes });
    return;
  }
  const { exitCode, line } = foregroundExitOf(
    final,
    summary.dead_gates,
    unconfiguredLinks,
  );
  if (!flags.json) out(`${label}: ${line}`);
  finish(exitCode, { wait: waited.outcomes, final: line });
}

/**
 * The one rule for a CI outcome on an unconfigured gate (internal, DEC-5721):
 * unconfigured is advisory, so an outcome on a gate whose PRE-RUN status is
 * `unconfigured` is held as unconfigured — `fail`, `refused`, `superseded`
 * and `in_progress` alike, not only a refusal. A `pass` or `recorded`
 * verdict is the one exception: it is not held as unconfigured but replaces
 * the status with `pass` (`withCiOutcomes`), which exits 0 just the same.
 * Both the --background path (`withCiOutcomes`) and the foreground wait path
 * read it here. A held fail, refused or superseded never fails the exit code
 * on either path; a held in_progress is success only under --background — on
 * the foreground a gate still in_progress at the final read exits 1 (G28).
 */
export function isAdvisoryUnconfiguredOutcome(
  outcome: CiGateOutcome,
  gateStatus: string | undefined,
): boolean {
  return (
    gateStatus === 'unconfigured' &&
    outcome.state !== 'pass' &&
    outcome.state !== 'recorded'
  );
}

/**
 * internal G28 — the summary with each CI gate's driver outcome as its
 * status, so the per-gate rule (`exitCodeOf`) decides the exit code for CI
 * gates as for every other: `pass` and `recorded` (judged, DEC-4750) are
 * `pass`, `in_progress` stays `in_progress`, and `fail`, `refused` and
 * `superseded` are `fail` — except that on a gate that is unconfigured
 * (listed `unconfigured` here, or named in `unconfiguredLinks`, the gates the
 * PRE-RUN verify summary listed unconfigured — a post-report summary already
 * lists such a gate failing, internal), every outcome but a pass (`fail`,
 * `refused`, `superseded`, `in_progress`) is stamped `unconfigured`
 * (`isAdvisoryUnconfiguredOutcome`): unconfigured is advisory (internal) and
 * never fails the --background exit code, whatever the CI run did. A pass
 * still replaces it with `pass`. A CI gate the summary does not list is
 * added under the same unconfigured rule (`unconfiguredLinks`).
 */
export function withCiOutcomes(
  summary: VerificationSummary,
  outcomes: readonly CiGateOutcome[],
  unconfiguredLinks: ReadonlySet<string> = new Set(),
): VerificationSummary {
  const statusOf = (o: CiGateOutcome): string =>
    o.state === 'pass' || o.state === 'recorded'
      ? 'pass'
      : isWaivedOutcome(o)
        ? 'waived'
        : o.state === 'in_progress'
          ? 'in_progress'
          : 'fail';
  const byLink = new Map(outcomes.map((o) => [o.link_id, o]));
  const gates = (summary.gates ?? []).map((g) => {
    const o = g.link_id !== undefined ? byLink.get(g.link_id) : undefined;
    if (!o) return g;
    // A waiver never blocks Done: no CI outcome downgrades a waived gate.
    if (g.status === 'waived') return g;
    const status =
      g.link_id !== undefined && unconfiguredLinks.has(g.link_id)
        ? 'unconfigured'
        : g.status;
    if (isAdvisoryUnconfiguredOutcome(o, status)) {
      return { ...g, status: 'unconfigured' };
    }
    return { ...g, status: statusOf(o) };
  });
  for (const [link_id, o] of byLink) {
    if (!gates.some((g) => g.link_id === link_id)) {
      const status = isAdvisoryUnconfiguredOutcome(
        o,
        unconfiguredLinks.has(link_id) ? 'unconfigured' : undefined,
      )
        ? 'unconfigured'
        : statusOf(o);
      gates.push({ link_id, gate_type: 'ci_workflow', status });
    }
  }
  return { ...summary, gates };
}

/**
 * internal G28 — the foreground exit code after the CI wait: 0 only when every
 * required gate passed (or is waived / not_applicable / unconfigured), no
 * required gate is dead, and NO gate, advisory or unconfigured included, is
 * still in_progress. Outside --background in_progress is never success for
 * the exit code. `unconfiguredLinks` names the gates the PRE-RUN verify
 * summary listed unconfigured: the final read lists such a gate failing once
 * its CI fail is on the ledger, and it is still advisory (internal).
 */
export function foregroundExitOf(
  final: GateStatusRead,
  deadGates: VerificationSummary['dead_gates'],
  unconfiguredLinks: ReadonlySet<string> = new Set(),
): { exitCode: number; line: string } {
  const unsettled = final.gates.filter(
    (g) =>
      g.required !== false &&
      // unconfigured is advisory (internal D3): never a failure (F-008).
      !unconfiguredLinks.has(g.link_id) &&
      !['passing', 'waived', 'not_applicable', 'unconfigured'].includes(
        g.status,
      ),
  );
  const inProgress = final.gates.filter(
    (g) => g.in_progress != null || g.status === 'in_progress',
  );
  const requiredDead = (deadGates ?? []).some((d) => d.required !== false);
  const line =
    unsettled.length > 0
      ? `${unsettled.length} required gate(s) not passing`
      : inProgress.length > 0
        ? `${inProgress.length} gate(s) still in_progress`
        : 'all_pass';
  const exitCode =
    unsettled.length === 0 && inProgress.length === 0 && !requiredDead ? 0 : 1;
  return { exitCode, line };
}

/**
 * [issue:internal] D6.5 — a `ux_flow` manual task: verify adds the gate's
 * two fields and, when it handed out a check, the `levr gates judge`
 * command to run after the walk.
 */
type UxFlowManualTask = GateManualTask & {
  ux_flow?: { task?: string; should_see?: string; command?: string };
};

function isUxFlowTask(task: GateManualTask): boolean {
  return (
    task.gate_type === 'ux_flow' ||
    (task as UxFlowManualTask).ux_flow !== undefined
  );
}

function printManualTasks(
  out: (s: string) => void,
  tasks: readonly GateManualTask[],
): void {
  const guided = tasks.filter((t) => !isUxFlowTask(t));
  const uxFlow = tasks.filter(isUxFlowTask) as UxFlowManualTask[];
  if (guided.length > 0) {
    out('');
    out(
      `${guided.length} guided gate(s) — perform each and report what you ` +
        `OBSERVED with report_gate_results step_results[] (not run by this command):`,
    );
    for (const t of guided) {
      out(`  - [${t.link_id}] ${t.test_name ?? t.gate_type}: ${t.instruction}`);
      if (t.expected) out(`    expected: ${t.expected}`);
    }
  }
  // D6.5 — never run here (no recording exists yet) and never reported
  // with step_results: the judge command reports it with the recording.
  // The exit code counts it exactly as it counts a guided gate.
  if (uxFlow.length > 0) {
    out('');
    out(
      `${uxFlow.length} UX flow check(s) — walk each in Levr Browser with ` +
        `recording on, then run its levr gates judge command with the ` +
        `recording's id (not run by this command):`,
    );
    for (const t of uxFlow) {
      out(`  - [${t.link_id}] ${t.test_name ?? t.gate_type}:`);
      for (const line of t.instruction.split('\n')) out(`    ${line}`);
      const command = t.ux_flow?.command;
      out(
        command
          ? `    judge command: ${command}`
          : '    no judge command: this verify handed out no check to judge',
      );
    }
  }
}
