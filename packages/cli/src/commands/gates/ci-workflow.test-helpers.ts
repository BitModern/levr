/**
 * A fake `gh` + `git` world and a fake Levr API for the ci_workflow driver
 * tests (internal). No network, no processes: `exec` answers each argv from
 * the world's state and records every call.
 */
import type {
  CiDriverDeps,
  CiGateApi,
  CiReceipt,
  CiReportResponse,
  CiRunReportEntry,
  ExecResult,
  GateStatusGate,
  GateStatusRead,
  ListedRun,
  ReleaseGateClaimResult,
  ViewedRun,
} from './ci-workflow.js';

export const ISSUE = '01a1a3da-9cab-7f31-a5f2-1dafd9c82b80';
export const LINK = '01a1a3da-0000-7000-8000-000000000001';
export const SHA = 'a'.repeat(40);
export const OTHER_SHA = 'b'.repeat(40);
export const RULE = 'e7.f00d';
export const REPO = 'acme/app';

export const OP = {
  op: 'ci_workflow',
  workflow: 'levr.yml',
  issue_id: ISSUE,
  levr_gate: LINK,
  required_jobs: ['test'],
  inputs: { suite: '@all' },
};

export interface World {
  ghMissing: boolean;
  ghUnauthenticated: boolean;
  branch: string | null;
  upstreamRemote: string | null;
  merge: string | null;
  remotes: Record<string, string>;
  head: string;
  /** `<owner/name> <ref>` → the head sha GitHub reports for the branch. */
  remoteHeads: Record<string, string>;
  runs: ListedRun[];
  /** `gh run view` answers; absent ids view as queued. */
  views: Record<number, ViewedRun | 'not_found' | 'auth_error'>;
  logs: Record<number, string>;
  repoReadable: boolean;
  /** Whether a `gh workflow run` makes a run appear in `run list`. */
  dispatchAppears: boolean;
  /** Runs another shell dispatched, listed beside ours. */
  extraRuns: ListedRun[];
  cancelFails: boolean;
  /** Whether `gh run list --status ...` (liveRunIds) fails. */
  liveListFails: boolean;
  /** How many workflow `gh run list` calls fail (GH_FAILED) before one answers. */
  runListFailures: number;
  nextRunId: number;
  /** The remote URLs as configured when the world was made. */
  urlsAtStart: Record<string, string>;
  /** When set, a remote's URL becomes this after its first read. */
  remoteUrlAfterRead: string | null;
  /** When set, the heads every head check after the first sees. */
  remoteHeadsAfterFirstCheck: Record<string, string> | null;
  /** When set, every head check fails with this gh error text. */
  headCheckError: string | null;
  headChecks: number;
  calls: Array<{ file: string; args: string[] }>;
}

export function world(overrides: Partial<World> = {}): World {
  const w: World = {
    ghMissing: false,
    ghUnauthenticated: false,
    branch: 'feat',
    upstreamRemote: 'origin',
    merge: 'refs/heads/feat',
    remotes: { origin: `https://github.com/${REPO}.git` },
    head: SHA,
    remoteHeads: { [`${REPO} feat`]: SHA },
    runs: [],
    views: {},
    logs: {},
    repoReadable: true,
    dispatchAppears: true,
    extraRuns: [],
    cancelFails: false,
    liveListFails: false,
    runListFailures: 0,
    nextRunId: 101,
    calls: [],
    urlsAtStart: {},
    remoteUrlAfterRead: null,
    remoteHeadsAfterFirstCheck: null,
    headCheckError: null,
    headChecks: 0,
    ...overrides,
  };
  w.urlsAtStart = { ...w.remotes };
  return w;
}

const ok = (stdout = ''): ExecResult => ({ code: 0, stdout, stderr: '' });
const fail = (stderr: string, code = 1): ExecResult => ({
  code,
  stdout: '',
  stderr,
});

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

export function fakeExec(w: World) {
  return (file: string, argsIn: readonly string[]): Promise<ExecResult> => {
    const args = [...argsIn];
    w.calls.push({ file, args });
    return Promise.resolve(answer(w, file, args));
  };
}

function answer(w: World, file: string, args: string[]): ExecResult {
  if (file === 'git') {
    const [cmd] = args;
    if (cmd === 'symbolic-ref') {
      return w.branch ? ok(`${w.branch}\n`) : fail('not a symbolic ref');
    }
    if (cmd === 'config') {
      const key = args[2] ?? '';
      if (key.endsWith('.remote')) {
        return w.upstreamRemote ? ok(`${w.upstreamRemote}\n`) : fail('', 1);
      }
      if (key.endsWith('.merge')) {
        return w.merge ? ok(`${w.merge}\n`) : fail('', 1);
      }
    }
    if (cmd === 'remote') {
      const name = args[2] ?? '';
      const url = w.remotes[name];
      // A remote reconfigured after its first read (G30).
      if (url && w.remoteUrlAfterRead) w.remotes[name] = w.remoteUrlAfterRead;
      return url ? ok(`${url}\n`) : fail('No such remote', 2);
    }
    if (cmd === 'rev-parse') return ok(`${w.head}\n`);
    return fail(`unexpected git ${args.join(' ')}`);
  }
  if (file !== 'gh') return fail(`unexpected ${file}`);
  if (w.ghMissing) return fail('spawn gh ENOENT', 127);
  if (args[0] === '--version') return ok('gh version 2.101.0\n');
  if (args[0] === 'api') {
    // The pushed-head check: repos/<owner>/<name>/git/ref/heads/<ref>.
    const m = /^repos\/([^/]+\/[^/]+)\/git\/ref\/heads\/(.+)$/.exec(
      args[1] ?? '',
    );
    if (!m || flag(args, '--jq') !== '.object.sha') {
      return fail(`unexpected gh ${args.join(' ')}`);
    }
    w.headChecks++;
    if (w.headCheckError) return fail(w.headCheckError);
    const heads =
      w.remoteHeadsAfterFirstCheck && w.headChecks > 1
        ? w.remoteHeadsAfterFirstCheck
        : w.remoteHeads;
    const sha = heads[`${m[1]} ${m[2]}`];
    return sha ? ok(`${sha}\n`) : fail('gh: Not Found (HTTP 404)');
  }
  if (args[0] === 'auth') {
    return w.ghUnauthenticated
      ? fail('You are not logged into any GitHub hosts.')
      : ok();
  }
  if (args[0] === 'workflow' && args[1] === 'run') {
    const key = args
      .filter((_, i) => args[i - 1] === '-f')
      .find((v) => v.startsWith('levr_gate='))
      ?.slice('levr_gate='.length);
    const sha = args
      .filter((_, i) => args[i - 1] === '-f')
      .find((v) => v.startsWith('sha='))
      ?.slice('sha='.length);
    if (w.dispatchAppears && key && sha) {
      w.runs.push({
        databaseId: w.nextRunId++,
        displayTitle: `levr ${sha} ${key}`,
        status: 'queued',
        conclusion: null,
        createdAt: new Date(2026, 10, 9, 12, w.runs.length).toISOString(),
      });
    }
    return ok();
  }
  if (args[0] === 'run' && args[1] === 'list') {
    // liveRunIds: the runs whose view has that status; every such list
    // answers HTTP 502 when `liveListFails` is set.
    const state = flag(args, '--status');
    if (state !== undefined) {
      if (w.liveListFails) return fail('HTTP 502: Bad Gateway');
      return ok(
        JSON.stringify(
          Object.entries(w.views)
            .filter(([, v]) => typeof v === 'object' && v.status === state)
            .map(([id]) => ({ databaseId: Number(id), status: state })),
        ),
      );
    }
    // The readability check after a 404 lists one run of the repository.
    if (flag(args, '--json') === 'databaseId') {
      return w.repoReadable ? ok('[]') : fail('HTTP 404: Not Found');
    }
    if (w.runListFailures > 0) {
      w.runListFailures--;
      return fail('HTTP 502: Bad Gateway');
    }
    return ok(JSON.stringify([...w.runs, ...w.extraRuns]));
  }
  if (args[0] === 'run' && args[1] === 'view') {
    const id = Number(args[2]);
    if (args.includes('--log-failed')) return ok(w.logs[id] ?? '');
    const view = w.views[id];
    if (view === 'not_found') {
      return fail('HTTP 404: Not Found (https://api.github.com/...)');
    }
    if (view === 'auth_error') return fail('HTTP 401: Bad credentials');
    // The title: the view's own, else the listed run's, else a run of this
    // gate (LINK, RULE, SHA) — so a bound run id passes the ownership check
    // unless a test gives it another title.
    const listedRun = [...w.runs, ...w.extraRuns].find(
      (r) => r.databaseId === id,
    );
    const displayTitle =
      view?.displayTitle ??
      listedRun?.displayTitle ??
      `levr ${SHA} ${LINK}.${RULE}.00cccccccccccccc`;
    return ok(
      JSON.stringify({
        ...(view ?? {
          status: 'queued',
          conclusion: null,
          jobs: [],
          url: `https://github.com/${flag(args, '--repo')}/actions/runs/${id}`,
        }),
        displayTitle,
      }),
    );
  }
  if (args[0] === 'run' && args[1] === 'cancel') {
    return w.cancelFails ? fail('HTTP 500') : ok();
  }
  return fail(`unexpected gh ${args.join(' ')}`);
}

/** The gh calls made, as space-joined strings. */
export function ghCalls(w: World): string[] {
  return w.calls.filter((c) => c.file === 'gh').map((c) => c.args.join(' '));
}

/** Gate status helpers. */
export function inProgressGate(
  overrides: Partial<NonNullable<GateStatusGate['in_progress']>> = {},
  gate: Partial<GateStatusGate> = {},
): GateStatusGate {
  return {
    link_id: LINK,
    status: 'unknown',
    issued_rule_hash: null,
    in_progress: {
      run_id: 123,
      run_url: `https://github.com/${REPO}/actions/runs/123`,
      repository: REPO,
      head_sha: SHA,
      rule_hash: RULE,
      stale: false,
      op: OP,
      ...overrides,
    },
    ...gate,
  };
}

export function issuedGate(gate: Partial<GateStatusGate> = {}): GateStatusGate {
  return {
    link_id: LINK,
    status: 'unknown',
    issued_rule_hash: RULE,
    in_progress: null,
    ...gate,
  };
}

export function status(
  gates: GateStatusGate[],
  orphaned_runs: GateStatusRead['orphaned_runs'] = [],
): GateStatusRead {
  return { issue_id: ISSUE, gates, orphaned_runs };
}

export function receipt(r: Partial<CiReceipt>): CiReportResponse {
  return { receipts: [{ link_id: LINK, accepted: true, ...r }] };
}

/**
 * A fake API. `statuses` answer `gateStatus` in order (the last repeats);
 * `reports` answer `reportCiRun` in order (the last repeats).
 */
export function fakeApi(opts: {
  statuses: GateStatusRead[];
  reports?: CiReportResponse[];
  claim?: Awaited<ReturnType<CiGateApi['claimGateAttempt']>>;
  /** The release answer, or an Error it throws. Default `{ ok: true }`. */
  release?: ReleaseGateClaimResult | Error;
}) {
  const statuses = [...opts.statuses];
  const reports = [...(opts.reports ?? [])];
  const reported: CiRunReportEntry[] = [];
  const claims: Array<{ link_id: string; rule_hash: string }> = [];
  const order: string[] = [];
  const releases: Array<{
    link_id: string;
    rule_hash: string;
    claim_token: string;
  }> = [];
  const api: CiGateApi = {
    releaseGateClaim: (_issue, body) => {
      order.push('release');
      releases.push(body);
      return opts.release instanceof Error
        ? Promise.reject(opts.release)
        : Promise.resolve(opts.release ?? { ok: true });
    },
    gateStatus: () => {
      order.push('gateStatus');
      const next = statuses.length > 1 ? statuses.shift()! : statuses[0]!;
      return Promise.resolve(next);
    },
    claimGateAttempt: (_issue, body) => {
      order.push('claim');
      claims.push(body);
      return Promise.resolve(
        opts.claim ?? { ok: true, claim_token: 'claim-1' },
      );
    },
    reportCiRun: (_issue, entry) => {
      order.push('report');
      reported.push(entry);
      const next =
        reports.length > 1
          ? reports.shift()!
          : (reports[0] ??
            receipt({
              ci_run: {
                kind: 'begin',
                run_id: entry.ci_run.run_id,
                written: true,
              },
            }));
      return Promise.resolve(next);
    },
  };
  return { api, reported, claims, order, releases };
}

/** Driver deps over a world and an API, with a fake clock. */
export function deps(w: World, api: CiGateApi, out: string[] = []) {
  let t = 0;
  let n = 0;
  const d: CiDriverDeps = {
    exec: fakeExec(w),
    api,
    sleep: (ms) => {
      t += ms;
      return Promise.resolve();
    },
    dispatchId: () => `${String(++n).padStart(2, '0')}${'c'.repeat(14)}`,
    out: (line) => out.push(line),
    now: () => t,
  };
  return d;
}

/**
 * F-006 / F-002 (internal, internal) — a stored login whose access token
 * expires mid-command, for the handler-level credential-refresh tests. Wire
 * `issue` into the mocked `resolveToken` and `capture` into the mocked
 * `configureClient`; the SDK fakes call `send()` as each request goes out:
 * it records the token the SDK would send (read from the `auth` object the
 * client was configured with, as the real `auth: () => auth.token` does) and
 * answers 401 when that token has expired. `expireAll()` expires every token
 * seen so far. Token `t0` is the one read at start-up.
 */
export function expiringLogin() {
  let issued = 0;
  let sent: { token: string } | undefined;
  const expired = new Set<string>();
  const seen: string[] = [];
  return {
    seen,
    issue: () =>
      Promise.resolve({
        type: 'pat' as const,
        token: `t${issued++}`,
        source: 'stored' as const,
      }),
    capture: (auth: { token: string }) => {
      sent = auth;
    },
    /** The 401 to answer with, or null when the outgoing token is live. */
    send(): { error: unknown; response: { status: number } } | null {
      const token = sent!.token;
      seen.push(token);
      return expired.has(token)
        ? { error: { message: 'jwt expired' }, response: { status: 401 } }
        : null;
    },
    expireAll: () => {
      for (const t of seen) expired.add(t);
    },
  };
}
