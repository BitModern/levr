import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';

import {
  CI_REF_PATTERN,
  CI_REPOSITORY_PATTERN,
  CI_SHA_PATTERN,
  CiWorkflowOpSchema,
  redactCiLogTokens,
  type CiRunReport,
  type CiWorkflowOp,
} from '@levr/shared';

import {
  GATE_WAIVED_REASON,
  isWaivedOutcome,
  recordedVerdict,
  settleReceipt,
} from './wait.js';

/**
 * The `ci_workflow` gate driver (internal D3, issue internal).
 *
 * A `ci_workflow` gate runs in the target repository's GitHub Actions. This
 * driver dispatches (or finds) that run through the developer's own `gh`
 * login, watches it, and files `ci_run` reports to
 * `POST /v1/issue/:id/gate-results`. The server derives the verdict from the
 * run's jobs and the `required_jobs` of the op it issued; nothing here
 * decides a verdict.
 *
 * Rules every function below keeps:
 *
 * - Every `gh` and `git` call goes through `execFile` with an argv array
 *   (`CiDriverDeps.exec`), never through a command string, so a workflow
 *   name, an input value, a ref or a repository is always one argument.
 * - Every `gh` call carries `--repo <owner/name>`. A new dispatch takes the
 *   repository from the remote it dispatches to; a call about a run already
 *   bound to an attempt (status, wait, cancel, rerun) takes it from the
 *   `repository` stored on the attempt, never from the current checkout.
 * - fail_closed: a `gh` or `git` failure that is not a known answer throws a
 *   `CiWorkflowError` and files nothing. Nothing is ever reported as a pass
 *   by this module.
 */

/** Refusal and failure codes the driver raises (Shared vocabulary). */
export type CiWorkflowErrorCode =
  | 'SHA_NOT_PUSHED_HEAD'
  | 'REPOSITORY_MISMATCH'
  | 'GH_MISSING'
  | 'GH_UNAUTHENTICATED'
  | 'GH_FAILED'
  | 'GIT_FAILED'
  | 'DETACHED_HEAD'
  | 'INVALID_OP'
  | 'NO_ATTEMPT'
  | 'DISPATCH_NOT_FOUND'
  | 'RUN_NOT_ACCESSIBLE'
  | 'CANCEL_FAILED'
  | 'RUN_NOT_OWNED'
  | 'HEAD_MOVED'
  | 'API_FAILED';

/** A driver failure. `fail_closed`: nothing was reported as a pass. */
export class CiWorkflowError extends Error {
  constructor(
    readonly code: CiWorkflowErrorCode,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = 'CiWorkflowError';
  }
}

/** What one `execFile` call produced. `code` 127: the binary is missing. */
export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs one binary with an argv array. Never a shell. */
export type ExecFn = (
  file: string,
  args: readonly string[],
) => Promise<ExecResult>;

/** How long one `gh` or `git` call may run before it is killed. */
export const EXEC_TIMEOUT_MS = 120_000;

/** `gh run view --log-failed` downloads whole job logs: it gets longer. */
export const LOG_FAILED_TIMEOUT_MS = 300_000;

/** The timeout for one argv: longer for `--log-failed`, else the default. */
export function execTimeoutFor(args: readonly string[]): number {
  return args.includes('--log-failed')
    ? LOG_FAILED_TIMEOUT_MS
    : EXEC_TIMEOUT_MS;
}

/**
 * The production executor: `node:child_process` `execFile`, which spawns the
 * binary directly with the argv array. A missing binary (ENOENT) is 127. A
 * call that outlives `execTimeoutFor(args)` is killed and answers as a
 * failure (fail_closed), so a hung `gh` cannot hold a gate forever.
 */
export const execFileRunner: ExecFn = (file, args) =>
  new Promise((resolve) => {
    execFile(
      file,
      [...args],
      {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        timeout: execTimeoutFor(args),
        killSignal: 'SIGTERM',
        // `--repo owner/name` names a github.com repository and the remote
        // URLs are read as github.com only, so gh is pinned to that host: a
        // GH_HOST in the environment cannot send the dispatch elsewhere.
        env: { ...process.env, GH_HOST: 'github.com' },
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ code: 0, stdout, stderr });
          return;
        }
        const errno = (error as NodeJS.ErrnoException).code;
        const killed = (error as { killed?: boolean }).killed === true;
        resolve({
          code:
            errno === 'ENOENT'
              ? 127
              : typeof (error as { code?: unknown }).code === 'number'
                ? (error as { code: number }).code
                : 1,
          stdout: stdout ?? '',
          stderr: killed
            ? `${file} ${args[0] ?? ''} timed out after ${execTimeoutFor(args) / 1000}s and was killed. ${stderr ?? ''}`
            : `${stderr ?? ''}${stderr ? '' : error.message}`,
        });
      },
    );
  });

// ─── The Levr API this driver needs ──────────────────────────────────────

/** A gate's CI run in flight, as `GET gate-status` reports it. */
export interface GateInProgress {
  run_id: number | null;
  run_url: string | null;
  repository: string | null;
  head_sha: string | null;
  rule_hash: string | null;
  last_check_in_at?: string | null;
  abandoned?: boolean;
  stale: boolean;
  stale_unchecked?: boolean;
  op: Record<string, unknown> | null;
}

/** One gate on `GET gate-status`. */
export interface GateStatusGate {
  link_id: string;
  gate_key?: string;
  gate_name?: string;
  status: string;
  required?: boolean;
  in_progress: GateInProgress | null;
  issued_rule_hash: string | null;
}

/** One `orphaned_runs` entry: a run no live attempt is bound to any more. */
export interface OrphanedRun {
  link_id: string;
  run_id: number;
  run_url: string | null;
  repository: string | null;
  reason: string;
  /**
   * The rule_hash the run was dispatched under (its marker's), or null when
   * the marker lacks it. Optional only for an older server; either way a
   * missing one leaves the orphan alone.
   */
  rule_hash?: string | null;
  /** The sha the run was dispatched for, or null: as `rule_hash`. */
  head_sha?: string | null;
}

/** The part of `GET gate-status` this driver reads. */
export interface GateStatusRead {
  issue_id?: string;
  gates: GateStatusGate[];
  orphaned_runs: OrphanedRun[];
}

/** One receipt of a report, for one link. */
export interface CiReceipt {
  link_id: string;
  accepted: boolean;
  code?: string;
  reason?: string;
  recorded_status?: string;
  ci_run?: { kind: string; run_id: number; written: boolean };
  run_id?: number;
  superseded_reason?: string;
}

/** The report response this driver reads. */
export interface CiReportResponse {
  status?: string;
  gates?: Array<{ link_id?: string; status?: string; test_name?: string }>;
  receipts?: CiReceipt[];
  dead_gates?: Array<{ link_id: string; required?: boolean }>;
}

/** One `results[]` entry of a `ci_run` report. */
export interface CiRunReportEntry {
  gate_type: string;
  link_id: string;
  rule_hash?: string;
  claim_token?: string;
  rerun?: boolean;
  previous_run_id?: number;
  ci_run: CiRunReport;
}

/** The answer of `POST gate-claims` (ClaimGateAttempt). */
export type ClaimGateAttemptResult =
  | { ok: true; claim_token: string }
  | { ok: false; code: string; message: string };

/**
 * The three endpoints the driver calls: `GET gate-status`
 * (`IssueGateVerification_gateStatus_v1`), `POST gate-claims`
 * (`IssueGateVerification_claimGateAttempt_v1`, ClaimGateAttempt) and
 * `POST gate-results` (`IssueGateVerification_reportGateResults_v1`). It
 * never calls verify: reading status issues no attempt.
 */
export interface CiGateApi {
  gateStatus(issueId: string): Promise<GateStatusRead>;
  claimGateAttempt(
    issueId: string,
    body: { link_id: string; rule_hash: string },
  ): Promise<ClaimGateAttemptResult>;
  reportCiRun(
    issueId: string,
    entry: CiRunReportEntry,
  ): Promise<CiReportResponse>;
  /**
   * `POST gate-claims/release` (`IssueGateVerification_releaseGateClaim_v1`,
   * PR #4815 review 4699056114): hand back a claim no run was bound under.
   * Optional: an adapter without it leaves the claim to its lease.
   */
  releaseGateClaim?: (
    issueId: string,
    body: { link_id: string; rule_hash: string; claim_token: string },
  ) => Promise<ReleaseGateClaimResult>;
}

/** The answer of `POST gate-claims/release`. */
export type ReleaseGateClaimResult =
  | { ok: true }
  | { ok: false; code: string; message: string };

/** Everything the driver touches outside itself, injectable for tests. */
export interface CiDriverDeps {
  exec: ExecFn;
  api: CiGateApi;
  sleep: (ms: number) => Promise<void>;
  /** A fresh `dispatch_id`: 16 lowercase hex characters. */
  dispatchId: () => string;
  out: (line: string) => void;
  /** Milliseconds now; for the dispatch poll budget. */
  now: () => number;
  /**
   * Run `cleanup` on an interrupt (Ctrl-C, SIGINT) before the process exits;
   * returns the unregister. Optional: without it nothing is hooked.
   */
  onInterrupt?: (cleanup: () => Promise<void>) => () => void;
}

/** Exit code after an interrupt: 128 + SIGINT. */
export const INTERRUPT_EXIT_CODE = 130;

/**
 * The production `onInterrupt`: one SIGINT listener for the claim's window.
 * Registering it replaces Node's default exit, so it exits itself
 * (`INTERRUPT_EXIT_CODE`) once `cleanup` settles, whatever it did.
 */
export function onProcessInterrupt(cleanup: () => Promise<void>): () => void {
  const handler = (): void => {
    void cleanup().finally(() => process.exit(INTERRUPT_EXIT_CODE));
  };
  process.once('SIGINT', handler);
  return () => {
    process.off('SIGINT', handler);
  };
}

/** `dispatch_id`: `randomBytes(8)` as 16 lowercase hex characters. */
export function newDispatchId(): string {
  return randomBytes(8).toString('hex');
}

/** The production dependencies, given the API adapter and a printer. */
export function productionDeps(
  api: CiGateApi,
  out: (line: string) => void,
): CiDriverDeps {
  return {
    exec: execFileRunner,
    api,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    dispatchId: newDispatchId,
    out,
    now: () => Date.now(),
    onInterrupt: onProcessInterrupt,
  };
}

// ─── Constants ──────────────────────────────────────────────────────────

/**
 * The reuse policy: a listed run is reused only in one of these states.
 * queued and in_progress are still running; completed is reused only with
 * conclusion success or failure, the two conclusions that carry a verdict.
 * A cancelled, skipped, stale or timed_out run (or any other state) is never
 * reused, and a new run is dispatched instead.
 */
export const REUSABLE_RUN_STATES: ReadonlyArray<{
  status: string;
  conclusion?: string;
}> = [
  { status: 'queued' },
  { status: 'in_progress' },
  { status: 'completed', conclusion: 'success' },
  { status: 'completed', conclusion: 'failure' },
];

/** How often the dispatch poll lists runs. */
export const DISPATCH_POLL_INTERVAL_MS = 5_000;

/** How long the dispatch poll looks for the run it just dispatched. */
export const DISPATCH_POLL_BUDGET_MS = 60_000;

/** How often a foreground watch views the run. */
export const WATCH_POLL_INTERVAL_MS = 15_000;

/** The failure-log tail kept per required job, in bytes. */
export const LOG_TAIL_PER_JOB_BYTES = 4_000;

/** The failure-log tails kept for one run in total, in bytes. */
export const LOG_TAIL_TOTAL_BYTES = 16_000;

/** The `run list` page: the newest 100 dispatches of the workflow. */
const RUN_LIST_LIMIT = '100';

/** GitHub run states that mean the run is still queued or running. */
const LIVE_RUN_STATES: readonly string[] = [
  'queued',
  'in_progress',
  'waiting',
  'pending',
  'requested',
];

// ─── gh and git ─────────────────────────────────────────────────────────

async function gh(deps: CiDriverDeps, args: string[]): Promise<ExecResult> {
  return deps.exec('gh', args);
}

async function git(deps: CiDriverDeps, args: string[]): Promise<ExecResult> {
  return deps.exec('git', args);
}

function ghFailure(what: string, r: ExecResult): CiWorkflowError {
  return new CiWorkflowError(
    'GH_FAILED',
    `fail_closed: gh ${what} exited ${r.code}: ${(r.stderr || r.stdout).trim().slice(0, 500)}`,
  );
}

/**
 * Preflight: `gh` is on PATH and logged in. fail_closed: either missing is a
 * refusal that names the fix, and nothing is dispatched or reported.
 */
export async function preflightGh(deps: CiDriverDeps): Promise<void> {
  const version = await gh(deps, ['--version']);
  if (version.code !== 0) {
    throw new CiWorkflowError(
      'GH_MISSING',
      'fail_closed: the GitHub CLI (gh) is not on PATH. Install it ' +
        '(https://cli.github.com), run `gh auth login`, then re-run. ' +
        'Nothing was dispatched or reported.',
    );
  }
  // Only github.com counts: `--repo owner/name` names a github.com
  // repository, so a login to another host alone is not logged in here.
  const auth = await gh(deps, ['auth', 'status', '--hostname', 'github.com']);
  if (auth.code !== 0) {
    throw new CiWorkflowError(
      'GH_UNAUTHENTICATED',
      'fail_closed: gh is not logged in. Run `gh auth login`, then re-run. ' +
        'Nothing was dispatched or reported.',
    );
  }
}

/** Where a new dispatch goes: the remote, its repository, and the ref. */
export interface DispatchTarget {
  remote: string;
  ref: string;
  /**
   * `owner/name` on github.com, read ONCE from the remote's URL. The
   * pushed-head check (through gh) and the dispatch both use this one value.
   */
  repository: string;
}

/** The `refs/heads/` prefix of an upstream `branch.<name>.merge` value. */
const HEADS_PREFIX = 'refs/heads/';

/**
 * The remote and ref a new dispatch uses, from the current branch's upstream.
 *
 * The remote is `branch.<name>.remote` and the ref is `branch.<name>.merge`
 * with the `refs/heads/` prefix stripped. A branch with no upstream, or whose
 * merge value is not under `refs/heads/`, uses `origin` and the branch name. A `ref` on the op replaces
 * the ref, never the remote. A detached HEAD with no `ref` on the op is
 * refused.
 */
export async function resolveUpstream(
  deps: CiDriverDeps,
  opRef: string | undefined,
): Promise<{ remote: string; ref: string }> {
  const head = await git(deps, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  const branch = head.code === 0 ? head.stdout.trim() : '';
  let remote = 'origin';
  let ref = branch;
  if (branch) {
    const r = await git(deps, ['config', '--get', `branch.${branch}.remote`]);
    const m = await git(deps, ['config', '--get', `branch.${branch}.merge`]);
    const upstreamRemote = r.code === 0 ? r.stdout.trim() : '';
    const merge = m.code === 0 ? m.stdout.trim() : '';
    if (
      upstreamRemote &&
      merge.startsWith(HEADS_PREFIX) &&
      merge.length > HEADS_PREFIX.length
    ) {
      remote = upstreamRemote;
      ref = merge.slice(HEADS_PREFIX.length);
    }
  }
  // F-045 (internal) — an op ref written `refs/heads/<name>` is the branch
  // `<name>`: the pushed-head check reads `git/ref/heads/<ref>`, so the
  // prefix would 404 there.
  if (opRef) {
    ref =
      opRef.startsWith(HEADS_PREFIX) && opRef.length > HEADS_PREFIX.length
        ? opRef.slice(HEADS_PREFIX.length)
        : opRef;
  }
  if (!ref) {
    throw new CiWorkflowError(
      'DETACHED_HEAD',
      'fail_closed: HEAD is detached and the op names no ref. Check out the ' +
        'branch the gate should run on, then re-run.',
    );
  }
  return { remote, ref };
}

/**
 * `owner/name` from a github.com remote URL (`https://github.com/o/n.git`,
 * `git@github.com:o/n.git`, `ssh://git@github.com/o/n`). `null` for any other
 * host: `gh --repo owner/name` names a github.com repository, so a remote on
 * another host would let the pushed-head check read one repository while
 * the dispatch goes to another.
 */
export function repositoryFromRemoteUrl(url: string): string | null {
  const trimmed = url
    .trim()
    .replace(/\/+$/, '')
    .replace(/\.git$/, '');
  const match =
    /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|ssh:\/\/(?:[^@/]+@)?github\.com(?::\d+)?\/|(?:[^@/]+@)?github\.com:)([^/:]+)\/([^/:]+)$/.exec(
      trimmed,
    );
  if (!match) return null;
  const repo = `${match[1]}/${match[2]}`;
  return CI_REPOSITORY_PATTERN.test(repo) ? repo : null;
}

/**
 * The remote's URL and the github.com repository it names, read in ONE
 * `git remote get-url` call.
 */
export async function repositoryOfRemote(
  deps: CiDriverDeps,
  remote: string,
): Promise<{ url: string; repository: string }> {
  const r = await git(deps, ['remote', 'get-url', remote]);
  const url = r.stdout.trim();
  const repo = r.code === 0 ? repositoryFromRemoteUrl(url) : null;
  if (!repo) {
    throw new CiWorkflowError(
      'GIT_FAILED',
      `fail_closed: could not read an owner/name github.com repository from remote ${remote}` +
        (r.code !== 0 ? ` (git exited ${r.code}: ${r.stderr.trim()})` : ''),
    );
  }
  return { url, repository: repo };
}

/** The commit to gate: the op's `sha`, else `git rev-parse HEAD`. */
export async function resolveSha(
  deps: CiDriverDeps,
  opSha: string | undefined,
): Promise<string> {
  if (opSha) return opSha;
  const r = await git(deps, ['rev-parse', 'HEAD']);
  const sha = r.stdout.trim();
  if (r.code !== 0 || !CI_SHA_PATTERN.test(sha)) {
    throw new CiWorkflowError(
      'GIT_FAILED',
      `fail_closed: git rev-parse HEAD did not give a commit sha (exit ${r.code})`,
    );
  }
  return sha;
}

/**
 * Refuse unless `sha` is the head of `ref` as GitHub reports it through gh,
 * for the same host and repository the dispatch goes to:
 * `gh api repos/<owner>/<name>/git/ref/heads/<ref> --jq .object.sha`, with
 * `target.repository` (the very `owner/name` passed to `gh workflow run
 * --repo`) on github.com (`GH_HOST` is pinned by the executor). Never
 * `git ls-remote`: its url.insteadOf rewrites can reach another repository.
 * The workflow checks out `inputs.sha`, and a sha that is not the branch
 * head is refused. Every failure refuses and dispatches nothing: a 404 (no
 * such branch, or the repository is not visible) is SHA_NOT_PUSHED_HEAD, and
 * any other gh error is GH_FAILED. Callers run it before Find, and the
 * dispatch runs it again immediately before `gh workflow run`; the window
 * between that last check and the dispatch is accepted, because the run
 * gates `inputs.sha`.
 */
export async function ensurePushedHead(
  deps: CiDriverDeps,
  target: DispatchTarget,
  sha: string,
): Promise<void> {
  const { ref, repository } = target;
  // The ref goes into an API path: a plain git ref, no `..` segment.
  if (!CI_REF_PATTERN.test(ref) || ref.split('/').includes('..')) {
    throw new CiWorkflowError(
      'SHA_NOT_PUSHED_HEAD',
      `fail_closed: ${JSON.stringify(ref)} is not a plain branch name. Nothing was dispatched.`,
    );
  }
  const r = await gh(deps, [
    'api',
    `repos/${repository}/git/ref/heads/${ref}`,
    '--jq',
    '.object.sha',
  ]);
  if (r.code !== 0) {
    if (isNotFound(r)) {
      throw new CiWorkflowError(
        'SHA_NOT_PUSHED_HEAD',
        `branch ${ref} was not found on ${repository} (HTTP 404), so ${sha} ` +
          'is not its pushed head. Push it, then re-run. Nothing was dispatched.',
      );
    }
    throw ghFailure(`api repos/${repository}/git/ref/heads/${ref}`, r);
  }
  const pushed = r.stdout.trim();
  if (pushed !== sha) {
    throw new CiWorkflowError(
      'SHA_NOT_PUSHED_HEAD',
      `${sha} is not the pushed head of ${ref} on ${repository} ` +
        `(GitHub has ${pushed || 'no sha'}). Push it, then re-run. ` +
        'Nothing was dispatched.',
    );
  }
}

/**
 * The whole dispatch target: upstream remote and ref, and the remote's URL
 * and repository, resolved ONCE. The pushed-head check and the dispatch both
 * use this one target.
 */
export async function resolveDispatchTarget(
  deps: CiDriverDeps,
  opRef: string | undefined,
): Promise<DispatchTarget> {
  const { remote, ref } = await resolveUpstream(deps, opRef);
  const { repository } = await repositoryOfRemote(deps, remote);
  return { remote, ref, repository };
}

// ─── Runs ───────────────────────────────────────────────────────────────

/** One run of `gh run list --json databaseId,displayTitle,status,conclusion,createdAt`. */
export interface ListedRun {
  databaseId: number;
  displayTitle: string;
  status: string;
  conclusion: string | null;
  createdAt: string;
}

/** The dispatch key prefix every run of this attempt carries. */
export function dispatchKeyPrefix(levrGate: string, ruleHash: string): string {
  return `${levrGate}.${ruleHash}.`;
}

/** The full dispatch key of one dispatch: `<levr_gate>.<rule_hash>.<dispatch_id>`. */
export function dispatchKey(
  levrGate: string,
  ruleHash: string,
  dispatchId: string,
): string {
  return `${dispatchKeyPrefix(levrGate, ruleHash)}${dispatchId}`;
}

function titleTokens(run: Pick<ListedRun, 'displayTitle'>): string[] {
  return run.displayTitle.split(/\s+/).filter(Boolean);
}

/**
 * A reuse candidate: `sha` is a whole whitespace-delimited token of the run
 * title, and another token begins with `<levr_gate>.<rule_hash>.` — the
 * trailing dot keeps gate `g1` from matching a run of `g10`, and a run
 * started under an older rule_hash never matches.
 */
export function isReuseCandidate(
  run: Pick<ListedRun, 'displayTitle'>,
  sha: string,
  levrGate: string,
  ruleHash: string,
): boolean {
  const tokens = titleTokens(run);
  const prefix = dispatchKeyPrefix(levrGate, ruleHash);
  // Whole whitespace-delimited tokens only: one token IS the sha, and
  // another token begins with `<levr_gate>.<rule_hash>.` (Shared vocabulary).
  // The trailing dot ends the gate id and the rule_hash, so `g1` never
  // matches a `g10` token and an older rule_hash never matches.
  return tokens.includes(sha) && tokens.some((t) => t.startsWith(prefix));
}

/** True when the run's state is in `REUSABLE_RUN_STATES`. */
export function isReusableState(run: {
  status: string;
  conclusion: string | null;
}): boolean {
  return REUSABLE_RUN_STATES.some(
    (s) =>
      s.status === run.status &&
      (s.conclusion === undefined || s.conclusion === run.conclusion),
  );
}

/**
 * A github.com `owner/name` as `--repo` takes it: `CI_REPOSITORY_PATTERN`,
 * and neither part is `.` or `..` (the pattern allows dots, and the value
 * also goes into a `repos/<owner>/<name>/` API path).
 */
export function isRepository(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    CI_REPOSITORY_PATTERN.test(value) &&
    value.split('/').every((part) => part !== '.' && part !== '..')
  );
}

/** A GitHub run id: a positive safe integer. */
export function isRunId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/** Whose run a bound or orphaned run must be before the driver acts on it. */
export interface RunOwner {
  linkId: string;
  /** The attempt's rule_hash; without it any `<link_id>.` key token counts. */
  ruleHash?: string | null;
  /** The gated sha; without it any 40-hex token counts. */
  sha?: string | null;
}

/**
 * The ownership check (F-010): a run is this gate's only when a whole title
 * token begins with `<levr_gate>.<rule_hash>.` (just `<levr_gate>.` when the
 * rule_hash is not known) and carries a dispatch id after it, and another
 * token is the gated sha. A run id stored on an attempt is only a number:
 * before `gh run cancel`, a report on it, or reading its logs, its title is
 * read with `gh run view --json displayTitle` and checked here.
 */
export function runTitleOwnedBy(title: string, owner: RunOwner): boolean {
  const tokens = title.split(/\s+/).filter(Boolean);
  const prefix = owner.ruleHash
    ? dispatchKeyPrefix(owner.linkId, owner.ruleHash)
    : `${owner.linkId}.`;
  const keyed = tokens.some(
    (t) => t.startsWith(prefix) && t.length > prefix.length,
  );
  const shaToken = owner.sha
    ? tokens.includes(owner.sha)
    : tokens.some((t) => CI_SHA_PATTERN.test(t));
  return keyed && shaToken;
}

/** The refusal for a run whose title is not this gate's. */
function notOwned(
  repository: string,
  runId: number,
  title: string,
  owner: RunOwner,
): CiWorkflowError {
  return new CiWorkflowError(
    'RUN_NOT_OWNED',
    `fail_closed: run ${runId} in ${repository} is titled ${JSON.stringify(title)}, ` +
      `which does not carry gate ${owner.linkId}'s dispatch key ` +
      `${owner.ruleHash ? dispatchKeyPrefix(owner.linkId, owner.ruleHash) : `${owner.linkId}.`}` +
      `<dispatch_id> and the sha ${owner.sha ?? '(any)'}; nothing was cancelled or reported for it.`,
  );
}

/** List the workflow's dispatched runs on the ref. Never filters by commit. */
export async function listRuns(
  deps: CiDriverDeps,
  repository: string,
  workflow: string,
  ref: string,
): Promise<ListedRun[]> {
  const r = await gh(deps, [
    'run',
    'list',
    '--repo',
    repository,
    // `=` binds the value to the flag, so a name starting with `-` is never
    // read as a flag of its own (internal F-011).
    `--workflow=${workflow}`,
    '--branch',
    ref,
    '--event',
    'workflow_dispatch',
    '--limit',
    RUN_LIST_LIMIT,
    '--json',
    'databaseId,displayTitle,status,conclusion,createdAt',
  ]);
  if (r.code !== 0) throw ghFailure('run list', r);
  let parsed: unknown;
  try {
    parsed = JSON.parse(r.stdout);
  } catch {
    throw new CiWorkflowError(
      'GH_FAILED',
      'fail_closed: gh run list did not print JSON',
    );
  }
  if (!Array.isArray(parsed)) {
    throw new CiWorkflowError(
      'GH_FAILED',
      'fail_closed: gh run list did not print a JSON array',
    );
  }
  return parsed.filter(
    (x): x is ListedRun =>
      !!x &&
      typeof (x as ListedRun).databaseId === 'number' &&
      typeof (x as ListedRun).displayTitle === 'string' &&
      typeof (x as ListedRun).status === 'string',
  );
}

/**
 * The newest reusable run for this sha and dispatch key prefix, or null.
 * When run list returns two runs for the same sha and gate, the newest
 * (`createdAt`) wins. A run id in `excludeRunIds` (the issue's
 * `orphaned_runs`: bound to no attempt any more, and about to be cancelled)
 * is never reused.
 */
export function pickReusableRun(
  runs: readonly ListedRun[],
  sha: string,
  levrGate: string,
  ruleHash: string,
  excludeRunIds: ReadonlySet<number> = new Set(),
): ListedRun | null {
  const candidates = runs
    .filter((run) => !excludeRunIds.has(run.databaseId))
    .filter((run) => isReuseCandidate(run, sha, levrGate, ruleHash))
    .filter((run) => isReusableState(run))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return candidates[0] ?? null;
}

/**
 * Dispatch a new run and find it. A fresh `dispatch_id` makes the key
 * `<levr_gate>.<rule_hash>.<dispatch_id>`, sent as the `levr_gate` input; the
 * run this shell dispatched is the one whose title has a token EQUAL to that
 * full key, so a run another shell dispatched for the same attempt is never
 * taken. Inputs go with `-f` (raw), so a value starting with `@` is never read
 * as a file. The pushed head is checked again right before `gh workflow
 * run`, against the same resolved target, to narrow the window in which a
 * push could move the ref after the caller's own check. If the run does not appear within `DISPATCH_POLL_BUDGET_MS`,
 * nothing is bound or cancelled: the key is printed and this throws.
 */
async function dispatchAndLocate(
  deps: CiDriverDeps,
  op: CiWorkflowOp,
  target: DispatchTarget,
  sha: string,
  ruleHash: string,
): Promise<ListedRun> {
  const dispatchId = deps.dispatchId();
  const key = dispatchKey(op.levr_gate, ruleHash, dispatchId);
  // Flags first, then `--`, then the workflow name: gh never reads a name
  // starting with `-` as a flag (internal F-011).
  const args = [
    'workflow',
    'run',
    '--repo',
    target.repository,
    '--ref',
    target.ref,
    '-f',
    `sha=${sha}`,
    '-f',
    `levr_gate=${key}`,
  ];
  for (const [k, v] of Object.entries(op.inputs)) {
    args.push('-f', `${k}=${v}`);
  }
  args.push('--', op.workflow);
  deps.out(
    `dispatching ${op.workflow} on ${target.repository}@${target.ref} ` +
      `(sha ${sha}, dispatch_id ${dispatchId})`,
  );
  // Re-check right before dispatching (SHA_NOT_PUSHED_HEAD, nothing sent).
  await ensurePushedHead(deps, target, sha);
  const dispatched = await gh(deps, args);
  if (dispatched.code !== 0) throw ghFailure('workflow run', dispatched);

  // A transient gh failure listing runs keeps the search going inside the
  // budget (internal F-007); only the budget ends it, and the key is
  // printed either way.
  const start = deps.now();
  let lastError: CiWorkflowError | null = null;
  for (;;) {
    try {
      const runs = await listRuns(
        deps,
        target.repository,
        op.workflow,
        target.ref,
      );
      lastError = null;
      const mine = runs.find((run) => titleTokens(run).includes(key));
      if (mine) return mine;
    } catch (error) {
      if (!(error instanceof CiWorkflowError) || error.code !== 'GH_FAILED') {
        deps.out(
          `listing runs failed; nothing was bound or cancelled. Its dispatch key is ${key}`,
        );
        throw error;
      }
      lastError = error;
      deps.out(
        `listing runs failed (transient GH_FAILED), still looking for dispatch key ${key}: ${error.message}`,
      );
    }
    if (deps.now() - start >= DISPATCH_POLL_BUDGET_MS) break;
    await deps.sleep(DISPATCH_POLL_INTERVAL_MS);
  }
  deps.out(
    `the dispatched run did not appear within ${DISPATCH_POLL_BUDGET_MS / 1000}s; ` +
      `nothing was bound or cancelled. Its dispatch key is ${key}`,
  );
  throw new CiWorkflowError(
    'DISPATCH_NOT_FOUND',
    `no run titled with dispatch key ${key} appeared in run list` +
      (lastError ? ` (the last run list failed: ${lastError.message})` : ''),
  );
}

/** One job of `gh run view --json jobs`. */
interface ViewedJob {
  name: string;
  conclusion: string | null;
}

/** What `gh run view --json status,conclusion,jobs,url,displayTitle` gives. */
export interface ViewedRun {
  status: string;
  conclusion: string | null;
  jobs: ViewedJob[];
  url: string;
  /** The run title: the ownership check reads its tokens. */
  displayTitle?: string;
}

/** `gh run view` answered that GitHub no longer has the run. */
export type RunViewResult =
  | { kind: 'found'; run: ViewedRun }
  | { kind: 'gone' };

function isNotFound(r: ExecResult): boolean {
  return /HTTP 404|Not Found|could not find any workflow run/i.test(
    `${r.stderr}\n${r.stdout}`,
  );
}

/**
 * View a run in the repository given (the marker's, for a bound run).
 *
 * An HTTP 404 means GitHub no longer has the run ONLY when the repository
 * itself is readable: GitHub answers 404 too for a private repository this
 * login cannot see. So a 404 is checked by listing a run of the same
 * repository (`gh run list --repo <repository>`);
 * when that fails, this is an access failure (`RUN_NOT_ACCESSIBLE`), never a
 * missing run. Any other failure (auth, network) throws; nothing is filed.
 */
export async function viewRun(
  deps: CiDriverDeps,
  repository: string,
  runId: number,
): Promise<RunViewResult> {
  const r = await gh(deps, [
    'run',
    'view',
    String(runId),
    '--repo',
    repository,
    '--json',
    'status,conclusion,jobs,url,displayTitle',
  ]);
  if (r.code !== 0) {
    if (isNotFound(r)) {
      // Is the repository itself readable with this login? Listing one run
      // in it answers that, with the same --repo.
      const repo = await gh(deps, [
        'run',
        'list',
        '--repo',
        repository,
        '--limit',
        '1',
        '--json',
        'databaseId',
      ]);
      if (repo.code === 0) return { kind: 'gone' };
      throw new CiWorkflowError(
        'RUN_NOT_ACCESSIBLE',
        `fail_closed: run ${runId} answered 404 and repository ${repository} ` +
          'is not readable with this gh login; nothing was filed.',
      );
    }
    throw ghFailure('run view', r);
  }
  let parsed: Partial<ViewedRun>;
  try {
    parsed = JSON.parse(r.stdout) as Partial<ViewedRun>;
  } catch {
    throw new CiWorkflowError(
      'GH_FAILED',
      'fail_closed: gh run view did not print JSON',
    );
  }
  if (typeof parsed.status !== 'string' || typeof parsed.url !== 'string') {
    throw new CiWorkflowError(
      'GH_FAILED',
      'fail_closed: gh run view gave no status or url',
    );
  }
  return {
    kind: 'found',
    run: {
      status: parsed.status,
      conclusion: parsed.conclusion ?? null,
      url: parsed.url,
      displayTitle:
        typeof parsed.displayTitle === 'string' ? parsed.displayTitle : '',
      jobs: (parsed.jobs ?? [])
        .filter((j) => j && typeof j.name === 'string' && j.name.length > 0)
        .map((j) => ({ name: j.name, conclusion: j.conclusion ?? null })),
    },
  };
}

/** Keep the last `limit` bytes of `text` as UTF-8, never a split character. */
export function tailBytes(text: string, limit: number): string {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= limit) return text;
  let start = bytes.length - limit;
  // Skip UTF-8 continuation bytes so the tail starts on a character.
  while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start++;
  return bytes.subarray(start).toString('utf8');
}

/**
 * The failure-log tail of each failed required job, from
 * `gh run view <id> --log-failed`, whose lines are `<job>\t<step>\t<line>`.
 * Bounded to `LOG_TAIL_PER_JOB_BYTES` per required job and
 * `LOG_TAIL_TOTAL_BYTES` for the run: jobs take their share in the order of
 * `required_jobs` until the total is spent. A log that cannot be read leaves
 * the tails out; it never changes what the jobs concluded.
 */
export async function failedLogTails(
  deps: CiDriverDeps,
  repository: string,
  runId: number,
  failedRequiredJobs: readonly string[],
): Promise<Map<string, string>> {
  const tails = new Map<string, string>();
  if (failedRequiredJobs.length === 0) return tails;
  const r = await gh(deps, [
    'run',
    'view',
    String(runId),
    '--repo',
    repository,
    '--log-failed',
  ]);
  if (r.code !== 0) return tails;
  const byJob = new Map<string, string[]>();
  for (const line of r.stdout.split('\n')) {
    const tab = line.indexOf('\t');
    if (tab <= 0) continue;
    const job = line.slice(0, tab);
    const list = byJob.get(job) ?? [];
    list.push(line.slice(tab + 1));
    byJob.set(job, list);
  }
  let remaining = LOG_TAIL_TOTAL_BYTES;
  for (const job of failedRequiredJobs) {
    if (remaining <= 0) break;
    const lines = byJob.get(job);
    if (!lines) continue;
    // Masked first, then bounded: the tail never carries a token.
    const tail = tailBytes(
      redactCiLogTokens(lines.join('\n')),
      Math.min(LOG_TAIL_PER_JOB_BYTES, remaining),
    );
    remaining -= Buffer.byteLength(tail, 'utf8');
    tails.set(job, tail);
  }
  return tails;
}

/** GitHub's run status as the report schema takes it. */
function reportStatus(status: string): CiRunReport['status'] {
  if (status === 'completed') return 'completed';
  if (status === 'in_progress') return 'in_progress';
  return 'queued';
}

const KNOWN_CONCLUSIONS: readonly string[] = [
  'success',
  'failure',
  'cancelled',
  'timed_out',
  'stale',
  'skipped',
  'action_required',
  'neutral',
  'startup_failure',
];

/** The run binding every report carries. */
export interface RunBinding {
  run_id: number;
  repository: string;
  head_sha: string;
  run_url: string;
}

/**
 * A `ci_run` body from a viewed run. A completed run's failed required jobs
 * carry their bounded log tails, read only when the run's title passes the
 * ownership check for `owner` (`runTitleOwnedBy`): another run's logs are
 * never read. A run GitHub no longer has (`gone`) is a
 * completed run with no conclusion and no jobs, which the server reads as
 * `no_verdict`, so the attempt cannot block Done forever.
 */
export async function ciRunBody(
  deps: CiDriverDeps,
  binding: RunBinding,
  view: RunViewResult,
  requiredJobs: readonly string[],
  owner: RunOwner,
): Promise<CiRunReport> {
  if (view.kind === 'gone') {
    return { ...binding, status: 'completed', jobs: [] };
  }
  const run = view.run;
  const status = reportStatus(run.status);
  let tails = new Map<string, string>();
  if (status === 'completed') {
    // A required job absent from the run's jobs is reported as absent, never
    // invented: the server's verdict for a missing required job is a fail
    // (`job_missing`). It is printed so the person sees why.
    const missing = requiredJobs.filter(
      (name) => !run.jobs.some((j) => j.name === name),
    );
    if (missing.length > 0) {
      deps.out(
        `run ${binding.run_id} completed without required job(s) ${missing.join(', ')}: ` +
          'the server records it as a fail (job_missing)',
      );
    }
    const failed = requiredJobs.filter((name) => {
      const entries = run.jobs.filter((j) => j.name === name);
      return (
        entries.length > 0 && !entries.every((j) => j.conclusion === 'success')
      );
    });
    if (runTitleOwnedBy(run.displayTitle ?? '', owner)) {
      tails = await failedLogTails(
        deps,
        binding.repository,
        binding.run_id,
        failed,
      );
    } else if (failed.length > 0) {
      deps.out(
        `run ${binding.run_id}: its title ${JSON.stringify(run.displayTitle ?? '')} ` +
          `is not gate ${owner.linkId}'s, so its failed-job logs were not read`,
      );
    }
  }
  const conclusion =
    status === 'completed' &&
    run.conclusion &&
    KNOWN_CONCLUSIONS.includes(run.conclusion)
      ? (run.conclusion as CiRunReport['conclusion'])
      : undefined;
  const tailed = new Set<string>();
  return {
    ...binding,
    run_url: run.url || binding.run_url,
    status,
    ...(conclusion ? { conclusion } : {}),
    jobs: run.jobs.map((job) => {
      // One tail per job name, on its first failed entry.
      const tail =
        job.conclusion !== 'success' && !tailed.has(job.name)
          ? tails.get(job.name)
          : undefined;
      if (tail !== undefined) tailed.add(job.name);
      return {
        name: job.name,
        conclusion: job.conclusion,
        ...(tail !== undefined ? { log_tail: tail } : {}),
      };
    }),
  };
}

/** True while a run is still queued or running. */
export function isLiveRunState(status: string): boolean {
  return LIVE_RUN_STATES.includes(status);
}

/**
 * The only states in which an orphaned run is cancelled: `queued` and
 * `in_progress`, exactly as the orphan contract names them. A run in another
 * live state (`waiting`, `pending`, `requested`) is printed and left alone
 * for now, and NOT settled, so a later pass cancels it once it is queued or
 * in_progress.
 */
const CANCELLABLE_ORPHAN_STATES: readonly string[] = ['queued', 'in_progress'];

/**
 * `gh run cancel <id> --repo <repository>`. True when cancelled; false when
 * the cancel failed, whether `gh` exited non-zero or the call itself threw
 * (gh not runnable, a timeout). It never throws, so every caller reaches its
 * "could not cancel ...; run: gh run cancel ..." line (`cancelCommand`) on
 * either kind of failure.
 */
export async function cancelRun(
  deps: CiDriverDeps,
  repository: string,
  runId: number,
): Promise<boolean> {
  try {
    const r = await gh(deps, [
      'run',
      'cancel',
      String(runId),
      '--repo',
      repository,
    ]);
    return r.code === 0;
  } catch {
    return false;
  }
}

/** The exact command a person runs when a cancel failed. */
export function cancelCommand(repository: string, runId: number): string {
  return `gh run cancel ${runId} --repo ${repository}`;
}

/**
 * How long an orphaned run found ENDED is left before it is viewed again
 * (F-019): 3 minutes. `gates wait` polls every 15 s and `orphaned_runs`
 * holds up to 35 days of runs, so re-viewing every ended run on every poll
 * would spend the user's GitHub API quota. 3 minutes keeps that to one
 * `gh run view` per ended run per 12 polls while a rerun under the same run
 * id (`gh run rerun` keeps the id) is still found live and cancelled within
 * minutes, well inside one run's lifetime.
 */
export const ENDED_ORPHAN_RECHECK_MS = 3 * 60_000;

/** The page of each `liveRunIds` list: at most this many runs per state. */
export const LIVE_RUN_LIST_LIMIT = 200;

/**
 * The ids of a repository's runs that are queued or in_progress right now:
 * `gh run list --repo <repository> --status queued` and `--status
 * in_progress`, two calls whatever the number of orphans. Null when that
 * cannot be known — a list failed, did not print a JSON array of runs, or
 * filled its page (`LIVE_RUN_LIST_LIMIT`, so a live run could be past it) —
 * and the caller then views each run itself (fail closed: unknown is never
 * read as "not live").
 */
export async function liveRunIds(
  deps: CiDriverDeps,
  repository: string,
): Promise<Set<number> | null> {
  const ids = new Set<number>();
  for (const state of CANCELLABLE_ORPHAN_STATES) {
    let r: ExecResult;
    try {
      r = await gh(deps, [
        'run',
        'list',
        '--repo',
        repository,
        '--status',
        state,
        '--limit',
        String(LIVE_RUN_LIST_LIMIT),
        '--json',
        'databaseId,status',
      ]);
    } catch {
      return null;
    }
    if (r.code !== 0) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(r.stdout);
    } catch {
      return null;
    }
    if (!Array.isArray(parsed) || parsed.length >= LIVE_RUN_LIST_LIMIT) {
      return null;
    }
    for (const run of parsed as unknown[]) {
      const id = (run as { databaseId?: unknown } | null)?.databaseId;
      if (!isRunId(id)) return null;
      ids.add(id);
    }
  }
  return ids;
}

/** One `settledOrphanRuns` record. */
export type OrphanMemo =
  | { state: 'settled'; line: string }
  | { state: 'ended'; checkedAt: number; line: string };

/**
 * What this PROCESS (one command invocation) remembers about an orphaned
 * run (keyed per exact entry, see `orphanKey`):
 * - `settled` (with the `line` printed) — a decision no later view can
 *   change: the run is gone, or the entry is invalid (no repository, a
 *   repository that is not owner/name, a run id that is not a positive
 *   integer, no rule_hash or head_sha). It is never viewed again, and its
 *   line is printed again on every pass.
 * - `ended` (with `checkedAt` and the `line` printed) — the run was viewed,
 *   found ended, and that was printed ("already ended; left alone"); every
 *   later pass that finds it still ended prints the line again. `gh run rerun` reruns a run
 *   under the SAME run id, so an ended run is still checked on every pass,
 *   but cheaply (F-019): within `ENDED_ORPHAN_RECHECK_MS` of its last view,
 *   a pass reads the repository's queued and in_progress run ids once
 *   (`liveRunIds`, two gh calls per repository however many orphans it has)
 *   and views the run again only when it is among them, or when that list
 *   could not be read. A rerun is so viewed, checked and cancelled on the
 *   first pass that sees it live, like any live orphan (judge point b).
 *   After the window it is viewed again whatever the list says, and one
 *   still ended is printed again and left alone. So every orphan left alone
 *   is printed on every pass, and no queued or in_progress owned orphan is
 *   ever left uncancelled by the memo.
 * A run this process cancelled is not remembered: a later pass that still
 * sees it queued or in_progress (the cancel in flight, or a rerun under the
 * same id between two polls) cancels it again, since a repeated cancel is
 * harmless and a skipped one leaves an orphan running.
 * A run whose view or cancel failed, a live run whose title did not prove it
 * the gate's, and a live run not yet queued or in_progress are not in it, so
 * the next pass views them again and cancels any that now passes the
 * ownership check (F-015). Closing the entries server-side is not this
 * module's (the server API is out of scope).
 */
export const settledOrphanRuns = new Map<string, OrphanMemo>();

/**
 * The `settledOrphanRuns` key of one entry:
 * `<link_id>:<repository>#<run_id>@<rule_hash>/<head_sha>` (a null or missing
 * field is empty). A decision is cached per exact entry.
 */
export function orphanKey(orphan: OrphanedRun): string {
  return (
    `${orphan.link_id}:${orphan.repository ?? ''}#${String(orphan.run_id)}` +
    `@${orphan.rule_hash ?? ''}/${orphan.head_sha ?? ''}`
  );
}

/**
 * Cancel every `orphaned_runs` entry whose run is still queued or in
 * progress AND whose title proves it is the gate's, with `gh run cancel <id>
 * --repo <its repository>`, and print `cancelled run <id>: <reason>`.
 *
 * The proof is the token the orphan was DISPATCHED under, never the gate's
 * current one: a whole title token beginning `<levr_gate>.<the entry's own
 * rule_hash>.` (so a `rule_changed` orphan matches its OLD rule_hash), and
 * the entry's own `head_sha` as another whole token (a `rebound` orphan's
 * may differ from the live attempt's). See `runTitleOwnedBy`.
 *
 * Everything else is printed and left alone: an entry whose `rule_hash` or
 * `head_sha` is null or missing (never a fallback to any sha), a live run
 * whose title does not prove it is the gate's, a run that already ended or
 * is gone, and an entry with no repository, a repository that is not
 * `owner/name` (`CI_REPOSITORY_PATTERN`) or a run_id that is not a positive
 * integer. An entry whose run cannot be viewed is printed and left for the
 * next `status`, `wait` or `run`, and so is a live run in a state other than
 * `queued` or `in_progress` (`waiting`, `pending`, `requested`). An entry
 * listed twice in one pass is checked once and the repeat is printed. Across
 * passes `settledOrphanRuns` says which entries are never viewed again (only
 * gone runs and invalid entries) and which ended runs, inside
 * `ENDED_ORPHAN_RECHECK_MS` of their last view, are checked against the
 * repository's live run ids (`liveRunIds`) instead of viewed, and viewed
 * again only when listed live or when the list cannot be read. Every other
 * entry, and so every orphan last seen live, is viewed on every pass, and
 * cancelled whenever that view finds it queued or in_progress and owned.
 */
export async function cancelOrphanedRuns(
  deps: CiDriverDeps,
  orphanedRuns: readonly OrphanedRun[],
): Promise<number[]> {
  const cancelled: number[] = [];
  const memo = settledOrphanRuns;
  // Print why an entry is left alone for good, and remember that line.
  const settle = (key: string, line: string) => {
    deps.out(line);
    memo.set(key, { state: 'settled', line });
  };
  // Entries checked in THIS pass: identical entries are checked once.
  const seenThisPass = new Set<string>();
  // Each repository's live run ids, read at most once per pass and only for
  // an ended run inside its re-check window.
  const liveByRepo = new Map<string, Promise<Set<number> | null>>();
  const liveIn = (repository: string) => {
    let live = liveByRepo.get(repository);
    if (!live) {
      live = liveRunIds(deps, repository);
      liveByRepo.set(repository, live);
    }
    return live;
  };
  for (const orphan of orphanedRuns) {
    // Keyed on the EXACT entry: ownership is checked against the entry's own
    // link, rule_hash and sha, so one entry left alone (another link's, or a
    // foreign token or sha) never settles the same run for an entry that
    // would prove ownership.
    const key = orphanKey(orphan);
    if (seenThisPass.has(key)) {
      deps.out(
        `orphaned run ${String(orphan.run_id)} (${orphan.reason}) is listed ` +
          'again; checked once above',
      );
      continue;
    }
    seenThisPass.add(key);
    const known = memo.get(key);
    // Settled: no view can change it. Printed again on every pass, with no
    // gh call.
    if (known?.state === 'settled') {
      deps.out(known.line);
      continue;
    }
    // Ended and viewed less than ENDED_ORPHAN_RECHECK_MS ago (printed on
    // that view): checked against the repository's live run ids instead of
    // viewed (F-019). It is viewed again at once when the list shows it
    // queued or in_progress (a rerun under the same id) or the list could
    // not be read; otherwise it is still ended and left alone. Only an
    // ENDED run is ever checked this way: one last seen live has no memo.
    if (
      known?.state === 'ended' &&
      orphan.repository &&
      deps.now() - known.checkedAt < ENDED_ORPHAN_RECHECK_MS
    ) {
      const live = await liveIn(orphan.repository);
      if (live && !live.has(orphan.run_id)) {
        // Still ended: printed again and left alone, with no gh run view.
        deps.out(known.line);
        continue;
      }
    }
    if (!orphan.repository) {
      settle(
        key,
        `orphaned run ${String(orphan.run_id)} (${orphan.reason}) names no repository; left alone`,
      );
      continue;
    }
    if (!isRepository(orphan.repository) || !isRunId(orphan.run_id)) {
      settle(
        key,
        `orphaned run ${JSON.stringify(orphan.run_id)} names repository ` +
          `${JSON.stringify(orphan.repository)}, which is not an owner/name ` +
          'github.com repository and a positive run id; left alone',
      );
      continue;
    }
    if (!orphan.rule_hash || !orphan.head_sha) {
      settle(
        key,
        `orphaned run ${orphan.run_id} (${orphan.reason}) lists no ` +
          `${!orphan.rule_hash ? 'rule_hash' : 'head_sha'}, so its title ` +
          "cannot prove it is the gate's; left alone",
      );
      continue;
    }
    let view: RunViewResult;
    try {
      view = await viewRun(deps, orphan.repository, orphan.run_id);
    } catch (error) {
      deps.out(
        `orphaned run ${orphan.run_id}: could not view it (${errorText(error)}); ` +
          'the next levr gates status, wait or run tries again',
      );
      continue;
    }
    if (view.kind === 'gone') {
      // GitHub no longer has the run: no later view changes that.
      settle(
        key,
        `orphaned run ${orphan.run_id} (${orphan.reason}) is gone; left alone`,
      );
      continue;
    }
    if (!isLiveRunState(view.run.status)) {
      // Ended, for now: printed and left alone. `gh run rerun` keeps the run
      // id, so later passes check it against the live run ids, and view it
      // again once ENDED_ORPHAN_RECHECK_MS has passed.
      const line = `orphaned run ${orphan.run_id} (${orphan.reason}) already ended; left alone`;
      deps.out(line);
      memo.set(key, { state: 'ended', checkedAt: deps.now(), line });
      continue;
    }
    // From here the run is live: one seen ended before and live now was
    // rerun under the same id, so it is checked afresh.
    memo.delete(key);
    const owner: RunOwner = {
      linkId: orphan.link_id,
      ruleHash: orphan.rule_hash,
      sha: orphan.head_sha,
    };
    if (!runTitleOwnedBy(view.run.displayTitle ?? '', owner)) {
      deps.out(
        notOwned(
          orphan.repository,
          orphan.run_id,
          view.run.displayTitle ?? '',
          owner,
        ).message,
      );
      continue;
    }
    if (!CANCELLABLE_ORPHAN_STATES.includes(view.run.status)) {
      deps.out(
        `orphaned run ${orphan.run_id} (${orphan.reason}) is ${view.run.status}, ` +
          'not queued or in_progress; left alone, and the next levr gates ' +
          'status, wait or run checks it again',
      );
      continue;
    }
    if (await cancelRun(deps, orphan.repository, orphan.run_id)) {
      cancelled.push(orphan.run_id);
      deps.out(
        orphan.reason === GATE_WAIVED_REASON
          ? `cancelled run ${orphan.run_id}: the gate was waived; its CI run was cancelled`
          : `cancelled run ${orphan.run_id}: ${orphan.reason}`,
      );
    } else {
      deps.out(
        `could not cancel orphaned run ${orphan.run_id} (${orphan.reason}); ` +
          `run: ${cancelCommand(orphan.repository, orphan.run_id)}`,
      );
    }
  }
  return cancelled;
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ─── Reports ────────────────────────────────────────────────────────────

/** The receipt for one link in a report response. */
export function receiptFor(
  response: CiReportResponse,
  linkId: string,
): CiReceipt | null {
  return response.receipts?.find((r) => r.link_id === linkId) ?? null;
}

/** How one gate stands after the driver touched it. */
export type CiGateOutcome =
  | { state: 'in_progress'; link_id: string; run_id: number; run_url: string }
  | { state: 'pass' | 'fail'; link_id: string; run_id?: number }
  | {
      state: 'superseded';
      link_id: string;
      run_id?: number;
      reason: string;
    }
  | { state: 'refused'; link_id: string; code: string; reason: string }
  /**
   * Another shell's final report was recorded, which only an
   * `ATTEMPT_ALREADY_REPORTED` receipt proves, but the gate status re-read
   * right after shows no verdict yet. `settleReceipt` (wait.ts) returns it
   * when it loses that race and the re-read lags: the gate still in_progress
   * on this same run, or on none. The server derives pass or fail for every
   * final report, so the run was judged: it neither fails the exit code nor
   * keeps a wait polling (DEC-4750, G-007). `status` names the status read.
   * Gate status alone never yields it: a gate not in_progress with no
   * verdict is refused `NO_ATTEMPT` (F-001, internal).
   */
  | { state: 'recorded'; link_id: string; status: string; run_id?: number };

/** The op an attempt was issued with, parsed fail_closed. */
export function parseCiOp(raw: unknown): CiWorkflowOp {
  const parsed = CiWorkflowOpSchema.safeParse(raw);
  if (!parsed.success) {
    throw new CiWorkflowError(
      'INVALID_OP',
      `fail_closed: not a ci_workflow op: ${parsed.error.issues
        .map((i) => `${i.path.join('.') || '(op)'} ${i.message}`)
        .join('; ')}`,
    );
  }
  return parsed.data;
}

/** The marker binding of an in_progress gate, fail_closed. */
function bindingOf(gate: GateStatusGate): RunBinding & { rule_hash?: string } {
  const p = gate.in_progress;
  if (
    !p ||
    !isRunId(p.run_id) ||
    !isRepository(p.repository) ||
    !p.head_sha ||
    !CI_SHA_PATTERN.test(p.head_sha)
  ) {
    throw new CiWorkflowError(
      'NO_ATTEMPT',
      `fail_closed: gate ${gate.link_id} is in_progress with no complete run binding ` +
        `(run_id ${JSON.stringify(p?.run_id ?? null)}, repository ${JSON.stringify(p?.repository ?? null)}, ` +
        `head_sha ${JSON.stringify(p?.head_sha ?? null)}); nothing was run for it`,
    );
  }
  return {
    run_id: p.run_id,
    repository: p.repository,
    head_sha: p.head_sha,
    run_url: p.run_url ?? '',
    ...(p.rule_hash ? { rule_hash: p.rule_hash } : {}),
  };
}

/**
 * Check one in_progress gate once and file its report: a check-in while the
 * run is queued or running, the final report once it completed. Every value
 * the report echoes (`rule_hash`, `repository`, `head_sha`) is the attempt's
 * own, and `gh` is called with the attempt's `repository`. The check-in is
 * filed on every call whatever the interval: the server throttles the write,
 * not the staleness check, so a redeploy shows here as `STALE_RULE`.
 */
export async function checkInProgressGate(
  deps: CiDriverDeps,
  issueId: string,
  gate: GateStatusGate,
  followDepth = 0,
): Promise<CiGateOutcome> {
  const binding = bindingOf(gate);
  const op = gate.in_progress?.op ? parseCiOp(gate.in_progress.op) : null;
  const view = await viewRun(deps, binding.repository, binding.run_id);
  const owner: RunOwner = {
    linkId: gate.link_id,
    ruleHash: binding.rule_hash ?? null,
    sha: binding.head_sha,
  };
  // The ownership check: a bound run_id is only a number, so its title must
  // be this gate's before anything is reported on it (F-010).
  if (
    view.kind === 'found' &&
    !runTitleOwnedBy(view.run.displayTitle ?? '', owner)
  ) {
    throw notOwned(
      binding.repository,
      binding.run_id,
      view.run.displayTitle ?? '',
      owner,
    );
  }
  const body = await ciRunBody(
    deps,
    {
      run_id: binding.run_id,
      repository: binding.repository,
      head_sha: binding.head_sha,
      run_url:
        binding.run_url ||
        `https://github.com/${binding.repository}/actions/runs/${binding.run_id}`,
    },
    view,
    op?.required_jobs ?? [],
    owner,
  );
  const response = await deps.api.reportCiRun(issueId, {
    gate_type: 'ci_workflow',
    link_id: gate.link_id,
    ...(binding.rule_hash ? { rule_hash: binding.rule_hash } : {}),
    ci_run: body,
  });
  return outcomeOfReceipt(
    deps,
    issueId,
    gate.link_id,
    receiptFor(response, gate.link_id),
    binding.run_id,
    body.run_url,
    followDepth,
  );
}

/**
 * What a receipt means for the gate (`settleReceipt` in wait.ts): a verdict,
 * still in_progress, superseded on STALE_RULE, the recorded verdict after an
 * ATTEMPT_ALREADY_REPORTED, the new run followed after a RUN_ID_MISMATCH, or
 * refused.
 */
export function outcomeOfReceipt(
  deps: CiDriverDeps,
  issueId: string,
  linkId: string,
  receipt: CiReceipt | null,
  runId: number,
  runUrl: string,
  followDepth = 0,
): Promise<CiGateOutcome> {
  return settleReceipt(
    deps.api,
    issueId,
    linkId,
    receipt,
    { run_id: runId, run_url: runUrl },
    (gate, depth) => checkInProgressGate(deps, issueId, gate, depth),
    followDepth,
  );
}

/** Print one gate's outcome. */
export function describeOutcome(outcome: CiGateOutcome): string {
  switch (outcome.state) {
    case 'in_progress':
      return `${outcome.link_id}: in_progress (run ${outcome.run_id} ${outcome.run_url})`;
    case 'pass':
    case 'fail':
      return `${outcome.link_id}: ${outcome.state}${outcome.run_id ? ` (run ${outcome.run_id})` : ''}`;
    case 'superseded':
      if (isWaivedOutcome(outcome)) {
        return (
          `${outcome.link_id}: waived (${GATE_WAIVED_REASON}): the gate was waived, ` +
          `so its CI run${outcome.run_id ? ` ${outcome.run_id}` : ''} no longer counts and is cancelled`
        );
      }
      return `${outcome.link_id}: superseded (${outcome.reason})${outcome.run_id ? `, run ${outcome.run_id}` : ''}`;
    case 'refused':
      return `${outcome.link_id}: refused ${outcome.code}: ${outcome.reason}`;
    case 'recorded':
      return (
        `${outcome.link_id}: recorded${outcome.run_id ? ` (run ${outcome.run_id})` : ''}; ` +
        `gate status ${outcome.status}, which is not a verdict yet`
      );
  }
}

/**
 * Failure codes that say nothing about the gate: a gh hiccup, a Levr API
 * error, the server's gate registry not loading. One of them keeps the gate
 * pending; `MAX_TRANSIENT_FAILURES` in a row refuses it.
 */
export const TRANSIENT_CODES: ReadonlySet<string> = new Set([
  'GH_FAILED',
  'API_FAILED',
  'GATE_REGISTRY_UNAVAILABLE',
  // The server could not write the final report; the attempt is still
  // in_progress, so the next poll files it again (F-019).
  'ATTEMPT_NOT_RECORDED',
]);

/**
 * The outcome of a gate this shell did not finish and that is no longer
 * in_progress: its recorded verdict, else null (the caller refuses it).
 *
 * Never `recorded` (F-001, internal): gate status carries no evidence that
 * THIS attempt was reported. A gate that is not in_progress, has no verdict
 * and no issued attempt is just as likely superseded (`rule_changed`,
 * `gate_run_completed`) or expired with nothing recorded, and reading that
 * as settled would exit 0 on a run nobody judged. Only an
 * `ATTEMPT_ALREADY_REPORTED` receipt proves a report (`settleReceipt`), so
 * DEC-4750 (a recorded non-verdict exits 0) holds there.
 */
export function finishedElsewhere(gate: GateStatusGate): CiGateOutcome | null {
  if (gate.in_progress) return null;
  const verdict = recordedVerdict(gate);
  return verdict ? { state: verdict, link_id: gate.link_id } : null;
}

/** Consecutive transient failures of one gate before it is refused. */
export const MAX_TRANSIENT_FAILURES = 5;

/**
 * One pass of `levr gates status` / one poll of `levr gates wait`: read
 * `GET gate-status` (never verify), check each in_progress gate once and file
 * its check-in or final report, print a gate whose report comes back
 * `STALE_RULE` as superseded (the receipt decides: a `stale` or
 * `stale_unchecked` flag on the read never overrides an accepted check-in),
 * then re-read `GET gate-status` and cancel its `orphaned_runs` that are
 * still queued or running.
 *
 * A transient failure (`TRANSIENT_CODES`) keeps the gate in_progress and is
 * counted in `transient` (per link, across polls); the
 * `maxTransient`-th (default `MAX_TRANSIENT_FAILURES`) in a row refuses it.
 * Any other answer resets the count. The one-shot `gates status` passes 1:
 * with no later poll to retry, a transient failure is refused at once, so a
 * persistent gh or API failure never exits 0 (F-043, internal).
 *
 * A tracked gate (`only`) that is no longer in_progress takes its recorded
 * verdict; with none it is refused `NO_ATTEMPT`, since gate status cannot
 * show that its attempt was reported rather than superseded or expired
 * (F-001, internal).
 */
export async function checkIssueCiGates(
  deps: CiDriverDeps,
  issueId: string,
  only?: ReadonlySet<string>,
  transient: Map<string, number> = new Map(),
  maxTransient: number = MAX_TRANSIENT_FAILURES,
): Promise<CiGateOutcome[]> {
  const status = await deps.api.gateStatus(issueId);
  const outcomes: CiGateOutcome[] = [];
  for (const gate of status.gates) {
    if (only && !only.has(gate.link_id)) continue;
    if (!gate.in_progress) {
      // A tracked gate another shell already finished: its recorded verdict.
      if (!only) continue;
      const outcome = finishedElsewhere(gate) ?? {
        state: 'refused',
        link_id: gate.link_id,
        code: 'NO_ATTEMPT',
        reason:
          'the gate is not in_progress and has no recorded verdict: its ' +
          'attempt was superseded, expired or replaced by a new issued one',
      };
      deps.out(describeOutcome(outcome));
      outcomes.push(outcome);
      continue;
    }
    let outcome: CiGateOutcome;
    try {
      outcome = await checkInProgressGate(deps, issueId, gate);
    } catch (error) {
      if (!(error instanceof CiWorkflowError)) throw error;
      outcome = {
        state: 'refused',
        link_id: gate.link_id,
        code: error.code,
        reason: error.message,
      };
    }
    if (outcome.state === 'refused' && TRANSIENT_CODES.has(outcome.code)) {
      const failures = (transient.get(gate.link_id) ?? 0) + 1;
      transient.set(gate.link_id, failures);
      if (failures < maxTransient) {
        deps.out(
          `${gate.link_id}: transient ${outcome.code} (${failures}/${maxTransient} in a row), ` +
            `still in_progress; the next poll tries again: ${outcome.reason}`,
        );
        outcome = {
          state: 'in_progress',
          link_id: gate.link_id,
          run_id: gate.in_progress.run_id ?? 0,
          run_url: gate.in_progress.run_url ?? '',
        };
      }
    } else {
      transient.delete(gate.link_id);
    }
    deps.out(describeOutcome(outcome));
    outcomes.push(outcome);
  }
  // Re-read: a check-in just answered STALE_RULE supersedes the attempt, so
  // its run is in orphaned_runs only now.
  const after = outcomes.some((o) => o.state === 'superseded')
    ? await deps.api.gateStatus(issueId)
    : status;
  await cancelOrphanedRuns(deps, after.orphaned_runs);
  return outcomes;
}

/** `bindRun`'s answer for a reused run already bound to a reported attempt. */
const SPENT_RUN = Symbol('spent run');

/**
 * `bindRun`'s answer for a reused run whose VIEWED state no longer meets the
 * reuse contract (`isReusableState`): it ended cancelled, skipped, stale or
 * timed_out, or is gone, after `gh run list` showed it reusable.
 */
const UNREUSABLE_RUN = Symbol('unreusable run');

// ─── Running one op ─────────────────────────────────────────────────────

/** What `runCiWorkflowOp` needs besides the op. */
export interface CiRunContext {
  deps: CiDriverDeps;
  /** The issue; the op's `issue_id` when not given. */
  issueId?: string;
  /** The rule_hash verify stamped; read from `GET gate-status` when absent. */
  ruleHash?: string;
  /** `--rerun`: always dispatch a new run. */
  rerun?: boolean;
  /** `--background`: dispatch or find, file the begin report, and return. */
  background?: boolean;
  /** How long a foreground watch waits for the run, in ms. */
  watchTimeoutMs?: number;
}

/**
 * Run one `ci_workflow` op: preflight, claim, dispatch or find, file the
 * begin report, then (unless `background`) watch the run and file the final
 * report.
 *
 * - Preflight, all read-only and all BEFORE the claim: `gh` present and
 *   logged in; the dispatch target (upstream remote, ref, repository); `sha`
 *   (the op's, else HEAD) is the pushed head of the upstream ref, else
 *   `SHA_NOT_PUSHED_HEAD`. A refused preflight (a forgotten push) takes no
 *   claim, so pushing and re-running works at once (F-001). A claim is
 *   only ever taken last, and handed back (`releaseClaim`) on any way out
 *   before a begin binds a run, Ctrl-C included.
 * - Claim (ClaimGateAttempt, `POST gate-claims`) comes BEFORE anything is
 *   dispatched, and only for an ISSUED attempt. A shell that loses the claim
 *   (`ATTEMPT_ALREADY_CLAIMED`) dispatches nothing and reads the winner's run
 *   from `GET gate-status`.
 * - Find (skipped under `--rerun`): the newest run of the workflow on the ref
 *   whose title tokens carry the sha and the dispatch key prefix, in a state
 *   of `REUSABLE_RUN_STATES`, and not listed in `orphaned_runs`. A
 *   cancelled, skipped, stale or timed_out run is never reused: a new run is
 *   dispatched.
 * - The begin report binds the run (`ci_run`: `run_id`, `repository`,
 *   `head_sha` = the gated sha, `run_url`) under the claim token. A begin
 *   refused for a run THIS shell dispatched cancels that run, so nothing is
 *   left running bound to no attempt; so does a throw from viewing the run,
 *   building the body or filing the begin (F-002), after which the error is
 *   rethrown. A cancel that fails prints the exact `gh run cancel` command.
 * - `--rerun` on an attempt already in_progress goes to `rerunInProgress`.
 *   Without it, an attempt in_progress on a run for another commit than the
 *   one gated now (`headMovedFrom`) is refused HEAD_MOVED, never followed.
 * - Every `orphaned_runs` entry still queued or in_progress is cancelled at
 *   the start (`cancelOrphanedRuns`).
 */
export async function runCiWorkflowOp(
  rawOp: unknown,
  ctx: CiRunContext,
): Promise<CiGateOutcome> {
  const { deps } = ctx;
  const op = parseCiOp(rawOp);
  const issueId = ctx.issueId ?? op.issue_id;

  const status = await deps.api.gateStatus(issueId);
  // Runs no attempt is bound to any more are cancelled first, whatever this
  // op then does (in --background too).
  await cancelOrphanedRuns(deps, status.orphaned_runs);
  const gate = status.gates.find((g) => g.link_id === op.levr_gate);
  // An attempt already in_progress is BOUND to its run: that is not a reuse
  // decision (no run is picked from run list), so it is followed as bound,
  // and the server judges whatever that run concluded. Only --rerun moves
  // it to a new run.
  if (gate?.in_progress) {
    if (ctx.rerun) return rerunInProgress(ctx, issueId, gate);
    // PR #4815 review 4699056056 — a run bound to another commit (HEAD moved
    // since it was dispatched) is never followed as if it gated HEAD.
    const moved = await headMovedFrom(deps, gate);
    if (moved) throw headMovedError(issueId, gate, moved);
    deps.out(
      `${op.levr_gate}: already in_progress on run ${gate.in_progress.run_id ?? '(unknown)'}`,
    );
    return ctx.background
      ? inProgressOutcome(gate)
      : watchGate(ctx, issueId, op.levr_gate);
  }
  const ruleHash = ctx.ruleHash ?? gate?.issued_rule_hash ?? null;
  if (!ruleHash || /\s/.test(ruleHash)) {
    throw new CiWorkflowError(
      'NO_ATTEMPT',
      `fail_closed: gate ${op.levr_gate} has no issued attempt to run; ` +
        'run levr gates run <issue> to issue one.',
    );
  }

  // Every read-only check runs BEFORE the claim: a refusal here (gh missing,
  // a forgotten push) leaves no claim behind to block the retry.
  await preflightGh(deps);
  const target = await resolveDispatchTarget(deps, op.ref);
  const sha = await resolveSha(deps, op.sha);
  await ensurePushedHead(deps, target, sha);

  // Claim last, right before anything is dispatched: it serialises two
  // shells.
  const claim = await deps.api.claimGateAttempt(issueId, {
    link_id: op.levr_gate,
    rule_hash: ruleHash,
  });
  if (!claim.ok) {
    if (claim.code !== 'ATTEMPT_ALREADY_CLAIMED') {
      throw new CiWorkflowError(
        'API_FAILED',
        `fail_closed: gate-claims refused (${claim.code}): ${claim.message}`,
      );
    }
    deps.out(
      `${op.levr_gate}: another shell holds the claim (ATTEMPT_ALREADY_CLAIMED); dispatching nothing`,
    );
    const now = await deps.api.gateStatus(issueId);
    const winner = now.gates.find((g) => g.link_id === op.levr_gate);
    if (winner?.in_progress) {
      deps.out(
        `${op.levr_gate}: following run ${winner.in_progress.run_id ?? '(unknown)'} ${winner.in_progress.run_url ?? ''}`.trimEnd(),
      );
      return ctx.background
        ? inProgressOutcome(winner)
        : watchGate(ctx, issueId, op.levr_gate);
    }
    // The winner may already be done (a reused, completed run goes straight
    // to its final report): its recorded verdict is the answer (G-013). Only
    // once the attempt is no longer issued: while it is, the status is an
    // older verdict and the winner has not bound a run yet. No verdict is
    // refused: nothing shows the winner's attempt was reported (F-001).
    const settled =
      winner && winner.issued_rule_hash == null
        ? finishedElsewhere(winner)
        : null;
    if (settled) {
      deps.out(`${op.levr_gate}: the claim winner recorded ${settled.state}`);
      return settled;
    }
    return {
      state: 'refused',
      link_id: op.levr_gate,
      code: 'ATTEMPT_ALREADY_CLAIMED',
      reason: 'another shell holds the claim and has not bound a run yet',
    };
  }

  // PR #4815 review 4699056114 — from here until a begin binds a run, any
  // way out (a refused begin, a thrown dispatch or begin, Ctrl-C) hands the
  // claim back, so a retry can claim at once instead of waiting out
  // GATE_CLAIM_LEASE_MS. Never after a begin bound a run: `begun`.
  const claimToken = claim.claim_token;
  let begun = false;
  let released = false;
  // A run this shell dispatched that no begin has bound yet. Ctrl-C in that
  // window would leave it running bound to nothing, so the interrupt cancels
  // it (best effort) before the claim is released.
  let unbound: RunBinding | null = null;
  // True between `gh workflow run` and locating the run it started.
  let locating = false;
  const release = async (why: string): Promise<void> => {
    if (begun || released) return;
    released = true;
    await releaseClaim(
      deps,
      issueId,
      { link_id: op.levr_gate, rule_hash: ruleHash, claim_token: claimToken },
      why,
    );
  };
  const offInterrupt = deps.onInterrupt?.(async () => {
    const orphan = unbound;
    if (!orphan && locating) {
      // Interrupted between `gh workflow run` and locating the run: its id
      // is not known, so it cannot be cancelled here. Say so.
      deps.out(
        `interrupted while dispatching ${op.workflow} on ${target.ref}: a run ` +
          `may have started that nothing will follow. Check gh run list ` +
          `--repo ${target.repository} --workflow ${op.workflow} and cancel it.`,
      );
    }
    if (orphan && !begun) {
      try {
        // The begin may have landed with its answer still in flight: a run
        // the server bound is never cancelled. Only a status read that
        // CONFIRMS the run is unbound cancels it; an unreadable status is
        // unknown, so the run is left running and the cancel command printed.
        let unboundConfirmed = false;
        try {
          const now = await deps.api.gateStatus(issueId);
          unboundConfirmed =
            now.gates.find((g) => g.link_id === op.levr_gate)?.in_progress
              ?.run_id !== orphan.run_id;
        } catch (error) {
          deps.out(
            `left run ${orphan.run_id} running after the interrupt: could not ` +
              `read whether it was bound (${errorText(error)}). If it was not, run: ` +
              cancelCommand(orphan.repository, orphan.run_id),
          );
        }
        if (unboundConfirmed) {
          const ok = await cancelRun(deps, orphan.repository, orphan.run_id);
          deps.out(
            ok
              ? `cancelled run ${orphan.run_id}: interrupted before it was bound`
              : `could not cancel run ${orphan.run_id} after the interrupt; run: ` +
                  cancelCommand(orphan.repository, orphan.run_id),
          );
        }
      } catch (error) {
        deps.out(
          `could not cancel run ${orphan.run_id} after the interrupt (${errorText(error)}); run: ` +
            cancelCommand(orphan.repository, orphan.run_id),
        );
      }
    }
    await release('interrupted');
  });
  let failure: unknown = null;
  try {
    deps.out(
      `${op.levr_gate}: workflow ${op.workflow}, ref ${target.ref}, inputs ${JSON.stringify(op.inputs)}`,
    );

    let run: ListedRun | null = null;
    if (!ctx.rerun) {
      run = pickReusableRun(
        await listRuns(deps, target.repository, op.workflow, target.ref),
        sha,
        op.levr_gate,
        ruleHash,
        new Set(status.orphaned_runs.map((o) => o.run_id)),
      );
      if (run) deps.out(`${op.levr_gate}: reusing run ${run.databaseId}`);
    }
    const bindRun = async (
      run: ListedRun,
      dispatchedHere: boolean,
    ): Promise<CiGateOutcome | typeof SPENT_RUN | typeof UNREUSABLE_RUN> => {
      const binding: RunBinding = {
        run_id: run.databaseId,
        repository: target.repository,
        head_sha: sha,
        run_url: `https://github.com/${target.repository}/actions/runs/${run.databaseId}`,
      };
      if (dispatchedHere) unbound = binding;
      const owner: RunOwner = { linkId: op.levr_gate, ruleHash, sha };
      const buildBegin = async () => {
        const view = await viewRun(deps, binding.repository, binding.run_id);
        return ciRunBody(deps, binding, view, op.required_jobs, owner);
      };
      const fileBegin = async (body: CiRunReport) => {
        const filed = await deps.api.reportCiRun(issueId, {
          gate_type: 'ci_workflow',
          link_id: op.levr_gate,
          rule_hash: ruleHash,
          claim_token: claimToken,
          ci_run: body,
        });
        return { begin: body, response: filed };
      };
      // A run this call dispatched is cancelled when the begin throws and the
      // server did not bind it: no run is left running bound to no attempt, and
      // a run the server DID bind (the answer was lost) is never cancelled.
      let filed: { begin: CiRunReport; response: CiReportResponse };
      if (dispatchedHere) {
        const attempt = await cancelOnThrow(
          deps,
          issueId,
          op.levr_gate,
          binding,
          'the begin report',
          buildBegin,
          fileBegin,
        );
        if (attempt.kind === 'bound') {
          begun = true;
          return ctx.background
            ? {
                state: 'in_progress',
                link_id: op.levr_gate,
                run_id: binding.run_id,
                run_url: binding.run_url,
              }
            : watchGate(ctx, issueId, op.levr_gate);
        }
        filed = attempt.value;
      } else {
        // The reuse contract is checked again on the run just VIEWED, state
        // AND title: a run listed queued may have been cancelled (or skipped,
        // timed out, gone) since `gh run list`, and a title that no longer has
        // the sha as a whole token and a `<levr_gate>.<rule_hash>.` token is
        // not this gate's run. Such a run is never reused.
        const view = await viewRun(deps, binding.repository, binding.run_id);
        if (
          view.kind === 'gone' ||
          !isReusableState(view.run) ||
          !isReuseCandidate(
            { displayTitle: view.run.displayTitle ?? '' },
            sha,
            op.levr_gate,
            ruleHash,
          )
        ) {
          return UNREUSABLE_RUN;
        }
        filed = await fileBegin(
          await ciRunBody(deps, binding, view, op.required_jobs, owner),
        );
      }
      const { begin, response } = filed;
      const receipt = receiptFor(response, op.levr_gate);
      if (
        !dispatchedHere &&
        receipt?.accepted === false &&
        receipt.code === 'ATTEMPT_ALREADY_REPORTED'
      ) {
        return SPENT_RUN;
      }
      if (!receipt?.accepted) {
        if (dispatchedHere) {
          const ok = await cancelRun(deps, binding.repository, binding.run_id);
          deps.out(
            ok
              ? `cancelled run ${binding.run_id}: begin refused (${receipt?.code ?? 'no receipt'})`
              : `could not cancel run ${binding.run_id}; run: ${cancelCommand(binding.repository, binding.run_id)}`,
          );
        }
        return outcomeOfReceipt(
          deps,
          issueId,
          op.levr_gate,
          receipt,
          binding.run_id,
          begin.run_url,
        );
      }
      begun = true;
      deps.out(
        `${op.levr_gate}: in_progress (run ${binding.run_id} ${begin.run_url})`,
      );
      // A reused run that already completed is final at once.
      if (begin.status === 'completed' || !ctx.background) {
        return watchGate(ctx, issueId, op.levr_gate);
      }
      return {
        state: 'in_progress',
        link_id: op.levr_gate,
        run_id: binding.run_id,
        run_url: begin.run_url,
      };
    };

    // F-028 (internal) — a reused run may already be bound to an attempt that
    // was REPORTED (same rule_hash and sha: the previous attempt ran on it).
    // Gate status does not list those runs, so the server says so: a begin on
    // a reused run refused ATTEMPT_ALREADY_REPORTED (this shell holds the claim,
    // so no other shell bound the issued attempt) means that run is spent. It
    // is never reused again; a fresh run is dispatched under the same claim,
    // so the issued attempt gets its own run without --rerun. At most once: a
    // run this shell dispatched is bound to no reported attempt.
    for (;;) {
      const dispatchedHere = run === null;
      if (!run) {
        locating = true;
        run = await dispatchAndLocate(deps, op, target, sha, ruleHash);
        locating = false;
      }
      const outcome = await bindRun(run, dispatchedHere);
      if (outcome === UNREUSABLE_RUN) {
        deps.out(
          `${op.levr_gate}: run ${run.databaseId} is no longer reusable; dispatching a new run`,
        );
        run = null;
        continue;
      }
      if (outcome !== SPENT_RUN) return outcome;
      deps.out(
        `${op.levr_gate}: run ${run.databaseId} is bound to an attempt already reported; dispatching a new run`,
      );
      run = null;
    }
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    // A release never masks the original error or outcome: releaseClaim
    // logs its own failures and never throws.
    await release(
      failure === null
        ? 'no run was bound'
        : `the dispatch or begin failed: ${errorText(failure)}`,
    );
    offInterrupt?.();
  }
}

/**
 * Hand back a claim no run was bound under (`POST gate-claims/release`).
 * NO_CLAIM (no claim, or no longer issued) and ATTEMPT_IN_PROGRESS (a begin
 * bound a run after all) mean there is nothing to release. Any other answer
 * or a throw is printed and swallowed: the claim's lease ends on its own,
 * and the caller's own error and exit code stand.
 */
export async function releaseClaim(
  deps: CiDriverDeps,
  issueId: string,
  body: { link_id: string; rule_hash: string; claim_token: string },
  why: string,
): Promise<void> {
  const api = deps.api;
  if (!api.releaseGateClaim) {
    deps.out(
      `${body.link_id}: could not release the claim (no release call); a retry waits for its lease to end`,
    );
    return;
  }
  try {
    const r = await api.releaseGateClaim(issueId, body);
    if (r.ok) {
      deps.out(`${body.link_id}: released the claim (${why})`);
    } else if (r.code !== 'NO_CLAIM' && r.code !== 'ATTEMPT_IN_PROGRESS') {
      deps.out(
        `${body.link_id}: could not release the claim (${r.code}: ${r.message}); a retry waits for its lease to end`,
      );
    }
  } catch (error) {
    deps.out(
      `${body.link_id}: could not release the claim (${errorText(error)}); a retry waits for its lease to end`,
    );
  }
}

/** What `cancelOnThrow` ended with. */
type FiledOrBound<T> = { kind: 'filed'; value: T } | { kind: 'bound' };

/**
 * Build a report for the run this call dispatched (`binding`), then file it.
 *
 * - A throw while building (viewing the run, building the body) means the
 *   server was never asked: cancel the run, print it, rethrow.
 * - A throw while filing may come after the server committed (the answer was
 *   lost), so gate status is re-read first (F-009). The gate bound to this
 *   run: the server accepted it, so nothing is cancelled and this returns
 *   `bound`. Bound to another run, or to none: cancel, print, rethrow. Gate
 *   status unreadable too: nothing is cancelled (it may be bound); the exact
 *   `gh run cancel` command is printed, and the error rethrown.
 *
 * A cancel that fails prints the exact `gh run cancel` command.
 */
async function cancelOnThrow<P, T>(
  deps: CiDriverDeps,
  issueId: string,
  linkId: string,
  binding: RunBinding,
  what: string,
  build: () => Promise<P>,
  file: (built: P) => Promise<T>,
): Promise<FiledOrBound<T>> {
  let built: P;
  try {
    built = await build();
  } catch (error) {
    await cancelAfter(deps, binding, what, error);
    throw error;
  }
  try {
    return { kind: 'filed', value: await file(built) };
  } catch (error) {
    let boundRunId: number | null | undefined;
    try {
      const now = await deps.api.gateStatus(issueId);
      boundRunId =
        now.gates.find((g) => g.link_id === linkId)?.in_progress?.run_id ??
        null;
    } catch {
      deps.out(
        `${what} failed (${errorText(error)}) and gate status could not be read, so run ` +
          `${binding.run_id} may be bound and was not cancelled. If it is bound to no attempt, run: ` +
          cancelCommand(binding.repository, binding.run_id),
      );
      throw error;
    }
    if (boundRunId === binding.run_id) {
      deps.out(
        `${linkId}: ${what} failed (${errorText(error)}), but the server bound run ` +
          `${binding.run_id}; it was not cancelled`,
      );
      return { kind: 'bound' };
    }
    await cancelAfter(deps, binding, what, error);
    throw error;
  }
}

/** Cancel `binding`'s run after `what` failed, and print what happened. */
async function cancelAfter(
  deps: CiDriverDeps,
  binding: RunBinding,
  what: string,
  error: unknown,
): Promise<void> {
  const ok = await cancelRun(deps, binding.repository, binding.run_id);
  deps.out(
    ok
      ? `cancelled run ${binding.run_id}: ${what} failed (${errorText(error)})`
      : `could not cancel run ${binding.run_id} after ${what} failed; run: ` +
          cancelCommand(binding.repository, binding.run_id),
  );
}

function inProgressOutcome(gate: GateStatusGate): CiGateOutcome {
  return {
    state: 'in_progress',
    link_id: gate.link_id,
    run_id: gate.in_progress?.run_id ?? 0,
    run_url: gate.in_progress?.run_url ?? '',
  };
}

/**
 * Watch one gate until its attempt has a verdict: check it, file the check-in
 * or the final report, and repeat every `WATCH_POLL_INTERVAL_MS` while it is
 * in_progress, up to `watchTimeoutMs` (default 6 h). Orphaned runs are
 * cancelled on every pass.
 */
async function watchGate(
  ctx: CiRunContext,
  issueId: string,
  linkId: string,
): Promise<CiGateOutcome> {
  const { deps } = ctx;
  const budget = ctx.watchTimeoutMs ?? 6 * 60 * 60 * 1000;
  const start = deps.now();
  const transient = new Map<string, number>();
  for (;;) {
    const [outcome] = await checkIssueCiGates(
      deps,
      issueId,
      new Set([linkId]),
      transient,
    );
    if (!outcome) {
      return {
        state: 'refused',
        link_id: linkId,
        code: 'NO_ATTEMPT',
        reason: 'the gate is no longer on the issue',
      };
    }
    if (outcome.state !== 'in_progress') return outcome;
    if (deps.now() - start >= budget) return outcome;
    await deps.sleep(WATCH_POLL_INTERVAL_MS);
  }
}

/**
 * `--rerun` on an attempt already in_progress. Verify hands out no command
 * for it, so the op, `repository`, `run_id` and `rule_hash` come from
 * `GET gate-status`. In this order:
 *
 * 1. No claim. Refuse `REPOSITORY_MISMATCH`, dispatching nothing, when the
 *    checkout's upstream repository is not the attempt's `repository`. Run
 *    the preflight (gh, and the sha is the pushed head).
 * 2. Dispatch the new run with a fresh `dispatch_id` and find it by its own
 *    full dispatch key.
 * 3. File the rebind: `rerun: true`, `previous_run_id` = the bound run, and
 *    `ci_run` naming the new run.
 * 4. Accepted: only NOW cancel the old run (`gh run cancel <old> --repo
 *    <marker repository>`) and print it, so no shell watching the old run
 *    sees it cancelled before the attempt moved — and only once its title
 *    passes the ownership check (`runTitleOwnedBy`). A failed cancel leaves
 *    it in `orphaned_runs` for the next status, wait or run. A throw while
 *    viewing the new run, building its body or filing the rebind cancels the
 *    NEW run (never the bound one) and rethrows.
 * 5. Refused (`ATTEMPT_ALREADY_REPORTED`, `RUN_ID_MISMATCH`, `STALE_RULE`):
 *    cancel the run just dispatched at once and print
 *    `cancelled run <new>: rerun lost to <code>`, then re-read gate status
 *    and follow the winning run when the gate is still in_progress, else
 *    exit on the recorded verdict. The live run comes first: a rerun is
 *    usually of a failed gate, so its old fail stays recorded while the
 *    winner's run is live (F-043, internal). If that
 *    cancel fails, print the exact `gh run cancel` command and fail (exit 1).
 */
export async function rerunInProgress(
  ctx: CiRunContext,
  issueId: string,
  gate: GateStatusGate,
): Promise<CiGateOutcome> {
  const { deps } = ctx;
  const bound = bindingOf(gate);
  const op = parseCiOp(gate.in_progress?.op);
  const ruleHash = bound.rule_hash;
  if (!ruleHash) {
    throw new CiWorkflowError(
      'NO_ATTEMPT',
      `fail_closed: gate ${gate.link_id} is in_progress with no rule_hash`,
    );
  }

  // A rerun moves the attempt to a new run of the SAME commit: the server
  // pins `head_sha` (`isReportAboutBoundRun`), so one bound to another commit
  // than HEAD is refused here with what to do, never as SHA_NOT_PUSHED_HEAD.
  // `levr gates run --rerun` retires such a run (`retireMovedRun`) and
  // dispatches HEAD under a fresh attempt instead of calling this.
  const moved = await headMovedFrom(deps, gate);
  if (moved) throw headMovedError(issueId, gate, moved);

  // 1. No claim; the checkout must dispatch to the attempt's repository.
  const resolved = await resolveDispatchTarget(deps, op.ref);
  // GitHub owner/name are case-insensitive (F-035, internal).
  if (resolved.repository.toLowerCase() !== bound.repository.toLowerCase()) {
    throw new CiWorkflowError(
      'REPOSITORY_MISMATCH',
      `this checkout's upstream is ${resolved.repository}, but the attempt's run ` +
        `is in ${bound.repository}. Re-run from a checkout of ${bound.repository}. ` +
        'Nothing was dispatched.',
    );
  }
  // Every gh call of a rerun (the pushed-head check, the dispatch, the
  // listing that finds the new run, the cancels) names the repository STORED
  // on the attempt, never the checkout's spelling of it.
  const target: DispatchTarget = {
    ...resolved,
    repository: bound.repository,
  };
  await preflightGh(deps);
  await ensurePushedHead(deps, target, bound.head_sha);

  // 2. Dispatch and find the new run by its own dispatch key.
  const run = await dispatchAndLocate(
    deps,
    op,
    target,
    bound.head_sha,
    ruleHash,
  );
  const binding: RunBinding = {
    run_id: run.databaseId,
    repository: bound.repository,
    head_sha: bound.head_sha,
    run_url: `https://github.com/${bound.repository}/actions/runs/${run.databaseId}`,
  };
  const owner: RunOwner = {
    linkId: gate.link_id,
    ruleHash,
    sha: bound.head_sha,
  };

  // 3. The rebind. A throw the server did not accept cancels the new run;
  // one it accepted (the answer was lost) is handled as accepted.
  const attempt = await cancelOnThrow(
    deps,
    issueId,
    gate.link_id,
    binding,
    'the rebind report',
    async () => {
      const view = await viewRun(deps, binding.repository, binding.run_id);
      return ciRunBody(deps, binding, view, op.required_jobs, owner);
    },
    async (built: CiRunReport) => {
      const filed = await deps.api.reportCiRun(issueId, {
        gate_type: 'ci_workflow',
        link_id: gate.link_id,
        rule_hash: ruleHash,
        rerun: true,
        previous_run_id: bound.run_id,
        ci_run: built,
      });
      return { body: built, response: filed };
    },
  );
  if (attempt.kind === 'bound') {
    await cancelReboundRun(deps, bound, owner, binding.run_id);
    if (ctx.background) {
      return {
        state: 'in_progress',
        link_id: gate.link_id,
        run_id: binding.run_id,
        run_url: binding.run_url,
      };
    }
    return watchGate(ctx, issueId, gate.link_id);
  }
  const { body, response } = attempt.value;
  const receipt = receiptFor(response, gate.link_id);

  if (receipt?.accepted) {
    // 4. Only now is the old run cancelled, and only once its title shows
    // it is this gate's (F-010).
    await cancelReboundRun(deps, bound, owner, binding.run_id);
    deps.out(
      `${gate.link_id}: in_progress (run ${binding.run_id} ${body.run_url})`,
    );
    if (ctx.background) {
      return {
        state: 'in_progress',
        link_id: gate.link_id,
        run_id: binding.run_id,
        run_url: body.run_url,
      };
    }
    return watchGate(ctx, issueId, gate.link_id);
  }

  // 5. Refused: cancel the run this shell just dispatched, at once.
  const code = receipt?.code ?? 'NO_RECEIPT';
  if (await cancelRun(deps, binding.repository, binding.run_id)) {
    deps.out(`cancelled run ${binding.run_id}: rerun lost to ${code}`);
  } else {
    deps.out(
      `could not cancel run ${binding.run_id} (rerun lost to ${code}); run: ` +
        cancelCommand(binding.repository, binding.run_id),
    );
    throw new CiWorkflowError(
      'CANCEL_FAILED',
      `run ${binding.run_id} is bound to no attempt and could not be cancelled`,
    );
  }
  const now = await deps.api.gateStatus(issueId);
  const current = now.gates.find((g) => g.link_id === gate.link_id);
  // A stale_unchecked flag (the registry did not load) is no evidence of a
  // redeploy: only `stale` with it checked stops the follow.
  const staleChecked =
    current?.in_progress?.stale === true &&
    current.in_progress.stale_unchecked !== true;
  if (current?.in_progress && !staleChecked) {
    deps.out(
      `${gate.link_id}: following run ${current.in_progress.run_id ?? '(unknown)'}`,
    );
    return ctx.background
      ? inProgressOutcome(current)
      : watchGate(ctx, issueId, gate.link_id);
  }
  // Only with no live run to follow is a recorded verdict the answer.
  const verdict = recordedVerdict(current);
  if (verdict) return { state: verdict, link_id: gate.link_id };
  await cancelOrphanedRuns(deps, now.orphaned_runs);
  if (code === 'STALE_RULE') {
    return {
      state: 'superseded',
      link_id: gate.link_id,
      run_id: receipt?.run_id ?? bound.run_id,
      reason: receipt?.superseded_reason ?? 'rule_changed',
    };
  }
  return {
    state: 'refused',
    link_id: gate.link_id,
    code,
    reason: receipt?.reason ?? 'the rerun was refused',
  };
}

/** The commit an in_progress gate's run is bound to, and HEAD, when they differ. */
export interface MovedHead {
  /** The `head_sha` the attempt's run is bound to. */
  bound: string;
  /** The commit this checkout gates now: the op's `sha`, else HEAD. */
  head: string;
  run_id: number;
}

/**
 * PR #4815 review 4699056056 — whether `gate`'s in_progress run was
 * dispatched for another commit than the one this checkout gates now (the
 * op's pinned `sha`, else `git rev-parse HEAD`): a push since the dispatch.
 * Null when they are the same. fail_closed: an incomplete run binding is
 * NO_ATTEMPT and an unreadable HEAD is GIT_FAILED, never "not moved".
 */
export async function headMovedFrom(
  deps: CiDriverDeps,
  gate: GateStatusGate,
): Promise<MovedHead | null> {
  const bound = bindingOf(gate);
  const op = gate.in_progress?.op ? parseCiOp(gate.in_progress.op) : null;
  const head = await resolveSha(deps, op?.sha);
  return head === bound.head_sha
    ? null
    : { bound: bound.head_sha, head, run_id: bound.run_id };
}

/**
 * PR #4815 review — `--rerun` on a moved run cancels the old run, then
 * dispatches HEAD, which `ensurePushedHead` refuses when HEAD is not the
 * pushed head: the CI run would be lost for nothing. This runs the SAME
 * check BEFORE anything is cancelled; a refusal (SHA_NOT_PUSHED_HEAD, with
 * the push message) leaves the old run alone.
 */
export async function assertMovedHeadPushed(
  deps: CiDriverDeps,
  gate: GateStatusGate,
  moved: MovedHead,
): Promise<void> {
  const op = gate.in_progress?.op ? parseCiOp(gate.in_progress.op) : null;
  // The repository STORED on the attempt's run (the one retireMovedRun and
  // cancel act on), never the checkout's spelling of it.
  const bound = bindingOf(gate);
  await preflightGh(deps);
  const resolved = await resolveDispatchTarget(deps, op?.ref);
  // GitHub owner/name are case-insensitive (F-035, internal).
  if (resolved.repository.toLowerCase() !== bound.repository.toLowerCase()) {
    throw new CiWorkflowError(
      'REPOSITORY_MISMATCH',
      `this checkout's upstream is ${resolved.repository}, but the attempt's run ` +
        `is in ${bound.repository}. Re-run from a checkout of ${bound.repository}. ` +
        'Nothing was dispatched.',
    );
  }
  await ensurePushedHead(
    deps,
    { ...resolved, repository: bound.repository },
    moved.head,
  );
}

/** The refusal for following or rerunning a run bound to another commit. */
export function headMovedError(
  issueId: string,
  gate: GateStatusGate,
  moved: MovedHead,
): CiWorkflowError {
  return new CiWorkflowError(
    'HEAD_MOVED',
    `gate ${gate.link_id} is in_progress on run ${moved.run_id} for commit ` +
      `${moved.bound}, but this checkout is at ${moved.head}, so that run does ` +
      `not test it. Run levr gates run ${issueId} --rerun to cancel run ` +
      `${moved.run_id} and dispatch a new run for ${moved.head}, or ` +
      `levr gates wait ${issueId} to follow run ${moved.run_id} for ` +
      `${moved.bound}. Nothing was dispatched.`,
  );
}

/** How long `retireMovedRun` waits for a cancelled run to complete. */
export const RETIRE_POLL_BUDGET_MS = 120_000;

/**
 * `--rerun` on a gate whose run is bound to another commit than HEAD
 * (`headMovedFrom`). The server never moves an attempt to another commit,
 * so the run is retired instead, and the caller then re-verifies (which
 * issues a fresh attempt) and dispatches HEAD under it:
 *
 * 1. The run's title must pass the ownership check (`runTitleOwnedBy`),
 *    else RUN_NOT_OWNED and nothing is cancelled.
 * 2. A run still queued or running is cancelled with `gh run cancel`; a
 *    cancel that fails is CANCEL_FAILED with the exact command.
 * 3. The gate is checked every `DISPATCH_POLL_INTERVAL_MS` (as `gates
 *    status` does: a check-in while the cancel lands, then the final report,
 *    which the server records as a fail, `no_verdict`), up to
 *    `RETIRE_POLL_BUDGET_MS`. Returns that outcome; `in_progress` when the
 *    cancel had not completed in time.
 */
export async function retireMovedRun(
  deps: CiDriverDeps,
  issueId: string,
  gate: GateStatusGate,
): Promise<CiGateOutcome> {
  const bound = bindingOf(gate);
  const owner: RunOwner = {
    linkId: gate.link_id,
    ruleHash: bound.rule_hash ?? null,
    sha: bound.head_sha,
  };
  const view = await viewRun(deps, bound.repository, bound.run_id);
  if (view.kind === 'found') {
    if (!runTitleOwnedBy(view.run.displayTitle ?? '', owner)) {
      throw notOwned(
        bound.repository,
        bound.run_id,
        view.run.displayTitle ?? '',
        owner,
      );
    }
    if (isLiveRunState(view.run.status)) {
      if (!(await cancelRun(deps, bound.repository, bound.run_id))) {
        throw new CiWorkflowError(
          'CANCEL_FAILED',
          `run ${bound.run_id} (commit ${bound.head_sha}) could not be cancelled; ` +
            `run: ${cancelCommand(bound.repository, bound.run_id)}, then re-run`,
        );
      }
      deps.out(
        `cancelled run ${bound.run_id}: it tests ${bound.head_sha}, not HEAD`,
      );
    }
  }
  const start = deps.now();
  for (;;) {
    const outcome = await checkInProgressGate(deps, issueId, gate);
    if (outcome.state !== 'in_progress') return outcome;
    if (deps.now() - start >= RETIRE_POLL_BUDGET_MS) return outcome;
    await deps.sleep(DISPATCH_POLL_INTERVAL_MS);
  }
}

/**
 * Cancel the run a rebind moved the attempt off, once its title passes the
 * ownership check. A run that cannot be viewed, is gone, already ended, is
 * not this gate's, or will not cancel is printed and left (it stays in
 * `orphaned_runs`, which the next status, wait or run handles).
 */
async function cancelReboundRun(
  deps: CiDriverDeps,
  bound: RunBinding,
  owner: RunOwner,
  newRunId: number,
): Promise<void> {
  let view: RunViewResult;
  try {
    view = await viewRun(deps, bound.repository, bound.run_id);
  } catch (error) {
    deps.out(
      `could not view run ${bound.run_id} (${errorText(error)}); it stays in ` +
        'orphaned_runs and the next levr gates status, wait or run cancels it',
    );
    return;
  }
  if (view.kind === 'gone' || !isLiveRunState(view.run.status)) return;
  if (!runTitleOwnedBy(view.run.displayTitle ?? '', owner)) {
    deps.out(
      notOwned(
        bound.repository,
        bound.run_id,
        view.run.displayTitle ?? '',
        owner,
      ).message,
    );
    return;
  }
  if (await cancelRun(deps, bound.repository, bound.run_id)) {
    deps.out(`cancelled run ${bound.run_id}: rebound to run ${newRunId}`);
  } else {
    deps.out(
      `could not cancel run ${bound.run_id}; it stays in orphaned_runs and ` +
        'the next levr gates status, wait or run cancels it',
    );
  }
}
