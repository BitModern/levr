import * as fs from 'node:fs';
import * as path from 'node:path';

import type { LocalContext } from '../../context.js';
import {
  computeChangeScope,
  GitError,
  NoMergeBaseError,
  runGit,
  listFiles,
  scopePathspecs,
  type ChangeScopeOptions,
  type GitRunner,
  type ChangedFile,
} from './change-scope.js';

/**
 * `levr gates mutation-score` (internal, plan internal D12): the Stryker
 * mutation score of the source files the change affects, read from a
 * mutation-testing-report JSON. The `mutation_score` gate runs it.
 *
 * Scored are every mutant of the report's mutated files that the change
 * touched, plus, in other files, the mutants a test in a test file the
 * change touched runs over (the report's `testFiles` and each mutant's
 * `coveredBy`, written by Stryker's perTest coverage analysis). So a change
 * that only strengthens tests scores the code those tests exercise, and
 * other tests' kills cannot carry it. `--scope` restricts the scored files
 * to the git pathspecs it names.
 *
 * The score is Stryker's own: (killed + timeout) / (killed + timeout +
 * survived + no coverage). A timed-out mutant counts as detected; compile
 * error, runtime error and ignored mutants are not valid and stay out of
 * the denominator.
 *
 * A report is refused as stale (exit 2) when its mtime is older than HEAD's
 * committer time (`git log -1 --format=%ct`: a rebase keeps the author date,
 * so `%at` would let a pre-rebase report through), older than any existing
 * file the change touched, in or out of `--scope` (an edit after the run),
 * or when the report's copy of a scored file (`files[path].source`) or of a
 * changed test file differs from the file on disk (exact even when a branch
 * switch or a clock leaves the times plausible), or when the report still
 * lists a file the change deleted or renamed.
 *
 * Exit 0 when the score is at or above `--min`; 1 below it, listing every
 * surviving and uncovered mutant; 2 for a usage error, no merge base, a
 * missing, malformed or stale report, nothing to score, zero valid mutants
 * in the scored files, or a crash. `--min` has no default: this command
 * assumes no threshold.
 */

export interface MutationScoreFlags {
  report?: string;
  min?: string;
  base: string;
  scope?: readonly string[];
  'report-root': string;
}

export interface MutationScoreOutcome {
  exitCode: 0 | 1 | 2;
  stdout: string;
  stderr: string;
}

/** What a test may set besides the flags: never `cwd`, `base` or `scope`. */
export type MutationScoreScopeOptions = Pick<
  ChangeScopeOptions,
  'git' | 'ciTargetBranch'
>;

/** Statuses that count as detected. */
const DETECTED = new Set(['Killed', 'Timeout']);
/** Statuses that count as valid but undetected. */
const UNDETECTED = new Set(['Survived', 'NoCoverage']);
/** Statuses Stryker leaves out of the score. */
const INVALID = new Set(['CompileError', 'RuntimeError', 'Ignored']);

/** Changed files with these extensions are reported when nothing scores them. */
/** A test file by name, for a report that does not list its test files. */
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;

const SOURCE_EXTENSIONS = [
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
];

export interface ReportMutant {
  status: string;
  mutatorName: string;
  line: number | null;
  /** Test ids that ran over the mutant; null when the report has none. */
  coveredBy: string[] | null;
}

export interface ReportFile {
  source: string;
  mutants: ReportMutant[];
}

export interface ReportTestFile {
  /** The test file's content when the report carries it. */
  source: string | null;
  testIds: string[];
}

export interface MutationReport {
  /** Mutated files, by report key as written. */
  files: Map<string, ReportFile>;
  /** Test files, by report key as written (empty when the report has none). */
  testFiles: Map<string, ReportTestFile>;
}

export class MalformedReportError extends Error {}

/**
 * An optional report field: absent is `null`, present with the wrong type
 * is a malformed report. Never read a wrong-typed field as absent: the
 * report would then be scored on less than it says.
 */
function optional<T>(
  value: unknown,
  is: (v: unknown) => v is T,
  where: string,
  expected: string,
): T | null {
  if (value === undefined) return null;
  if (!is(value)) throw new MalformedReportError(`${where} is not ${expected}`);
  return value;
}

const isString = (v: unknown): v is string => typeof v === 'string';
const isNumber = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const items = value as unknown[];
  return items.every((v) => typeof v === 'string') ? items : null;
}

/**
 * Parse a mutation-testing-report JSON. Anything the score depends on that
 * is missing or of the wrong type throws `MalformedReportError`, as does a
 * status that is not final (`Pending`) or not known: a report the command
 * cannot read completely is never scored. `testFiles` and `coveredBy` are
 * optional (Stryker writes them with perTest coverage analysis).
 */
export function parseMutationReport(text: string): MutationReport {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new MalformedReportError(`not JSON: ${message}`);
  }
  if (!isRecord(raw) || !isRecord(raw['files'])) {
    throw new MalformedReportError('no "files" object');
  }
  const files = new Map<string, ReportFile>();
  for (const [key, entry] of Object.entries(raw['files'])) {
    if (!isRecord(entry)) {
      throw new MalformedReportError(`files["${key}"] is not an object`);
    }
    const source = entry['source'];
    if (typeof source !== 'string') {
      throw new MalformedReportError(`files["${key}"].source is not a string`);
    }
    const listed: unknown = entry['mutants'];
    if (!Array.isArray(listed)) {
      throw new MalformedReportError(`files["${key}"].mutants is not an array`);
    }
    const mutants: ReportMutant[] = [];
    for (const [i, m] of (listed as unknown[]).entries()) {
      if (!isRecord(m) || typeof m['status'] !== 'string') {
        throw new MalformedReportError(
          `files["${key}"].mutants[${i}] has no status`,
        );
      }
      const status = m['status'];
      if (
        !DETECTED.has(status) &&
        !UNDETECTED.has(status) &&
        !INVALID.has(status)
      ) {
        throw new MalformedReportError(
          `files["${key}"].mutants[${i}] has status "${status}", not a final Stryker status`,
        );
      }
      const where = `files["${key}"].mutants[${i}]`;
      const location = optional(
        m['location'],
        isRecord,
        `${where}.location`,
        'an object',
      );
      const begin = optional(
        location?.['start'],
        isRecord,
        `${where}.location.start`,
        'an object',
      );
      const line = optional(
        begin?.['line'],
        isNumber,
        `${where}.location.start.line`,
        'a number',
      );
      const mutatorName = optional(
        m['mutatorName'],
        isString,
        `${where}.mutatorName`,
        'a string',
      );
      const covered: unknown = m['coveredBy'];
      const coveredBy = covered === undefined ? null : stringArray(covered);
      if (covered !== undefined && coveredBy === null) {
        throw new MalformedReportError(
          `files["${key}"].mutants[${i}].coveredBy is not an array of test ids`,
        );
      }
      mutants.push({
        status,
        mutatorName: mutatorName ?? '?',
        line,
        coveredBy,
      });
    }
    files.set(key, { source, mutants });
  }

  const testFiles = new Map<string, ReportTestFile>();
  const rawTests = raw['testFiles'];
  if (rawTests !== undefined) {
    if (!isRecord(rawTests)) {
      throw new MalformedReportError('"testFiles" is not an object');
    }
    for (const [key, entry] of Object.entries(rawTests)) {
      const tests = isRecord(entry) ? entry['tests'] : undefined;
      if (!isRecord(entry) || !Array.isArray(tests)) {
        throw new MalformedReportError(
          `testFiles["${key}"].tests is not an array`,
        );
      }
      const testIds: string[] = [];
      for (const [i, t] of (tests as unknown[]).entries()) {
        if (!isRecord(t) || typeof t['id'] !== 'string') {
          throw new MalformedReportError(
            `testFiles["${key}"].tests[${i}] has no id`,
          );
        }
        testIds.push(t['id']);
      }
      testFiles.set(key, {
        source: optional(
          entry['source'],
          isString,
          `testFiles["${key}"].source`,
          'a string',
        ),
        testIds,
      });
    }
  }
  return { files, testFiles };
}

/**
 * Report keys → repo-root-relative paths. An absolute key is made relative
 * to the repository root; a relative one is resolved against `reportRoot`
 * (relative to the repository root, e.g. `apps/backender` when Stryker ran
 * from that app). A key outside the repository is returned in `outside`.
 * Two keys naming the same file (`src/a.ts` and `./src/a.ts`) are returned
 * in `duplicates` rather than one silently replacing the other.
 */
export function normaliseReportPaths<T>(
  byKey: ReadonlyMap<string, T>,
  repoRoot: string,
  reportRoot: string,
): { byFile: Map<string, T>; outside: string[]; duplicates: string[] } {
  const byFile = new Map<string, T>();
  const outside: string[] = [];
  const duplicates: string[] = [];
  const base = path.resolve(repoRoot, reportRoot);
  for (const [key, value] of byKey) {
    const abs = path.isAbsolute(key)
      ? path.normalize(key)
      : path.resolve(base, key);
    const rel = path.relative(repoRoot, abs);
    if (
      rel === '' ||
      rel === '..' ||
      rel.startsWith(`..${path.sep}`) ||
      path.isAbsolute(rel)
    ) {
      outside.push(key);
      continue;
    }
    const repoPath = rel.split(path.sep).join('/');
    if (byFile.has(repoPath)) duplicates.push(repoPath);
    byFile.set(repoPath, value);
  }
  return { byFile, outside, duplicates };
}

/**
 * `--scope` → a predicate on repo-relative paths, with the same pathspecs
 * (and the same refusal of a path outside the repository) as the change
 * scope: git expands them, so a directory, a file or a glob all work. It
 * lists untracked files too, as the change scope does, so a new file that is
 * not yet added is in scope. No scope accepts everything.
 */
function scopeFilter(
  root: string,
  cwd: string,
  scope: readonly string[] | undefined,
  git: GitRunner,
): (repoPath: string) => boolean {
  const specs = scopePathspecs(root, cwd, scope);
  if (specs.length === 0) return () => true;
  const files = new Set(listFiles(git, root, ['--', ...specs], 'all'));
  return (p) => files.has(p);
}

export interface ScoreResult {
  killed: number;
  timeout: number;
  survived: number;
  noCoverage: number;
  invalid: number;
  /** `file:line mutator (status)` for every survived or uncovered mutant. */
  undetected: string[];
}

/** Count the mutants of `files` by status. */
export function countMutants(
  files: ReadonlyArray<{ path: string; file: ReportFile }>,
): ScoreResult {
  const r: ScoreResult = {
    killed: 0,
    timeout: 0,
    survived: 0,
    noCoverage: 0,
    invalid: 0,
    undetected: [],
  };
  for (const { path: p, file } of files) {
    for (const m of file.mutants) {
      if (m.status === 'Killed') r.killed++;
      else if (m.status === 'Timeout') r.timeout++;
      else if (m.status === 'Survived') r.survived++;
      else if (m.status === 'NoCoverage') r.noCoverage++;
      else r.invalid++;
      if (UNDETECTED.has(m.status)) {
        r.undetected.push(
          `${p}:${m.line === null ? '?' : m.line} ${m.mutatorName} (${m.status})`,
        );
      }
    }
  }
  return r;
}

/** Valid mutants: killed, timed out, survived and uncovered. */
export function validMutants(r: ScoreResult): number {
  return r.killed + r.timeout + r.survived + r.noCoverage;
}

/** Stryker's mutation score in percent; null when there is no valid mutant. */
export function mutationScore(r: ScoreResult): number | null {
  const valid = validMutants(r);
  return valid === 0 ? null : (100 * (r.killed + r.timeout)) / valid;
}

/**
 * `detected / valid` as a percentage to two decimals, rounded TOWARD the
 * verdict: down for a fail and up for a pass, so a printed score never
 * contradicts the comparison with `--min` (79.996 below a min of 80 prints
 * 79.99, never 80.00). Computed from the integer counts: an exact score such
 * as 23/125 = 18.40 has no float error to round the wrong way.
 */
export function formatScore(
  detected: number,
  valid: number,
  pass: boolean,
): string {
  const hundredths = (detected * 10000) / valid;
  const rounded = pass ? Math.ceil(hundredths) : Math.floor(hundredths);
  return `${Math.trunc(rounded / 100)}.${String(rounded % 100).padStart(2, '0')}`;
}

function fail2(message: string, notes = ''): MutationScoreOutcome {
  return {
    exitCode: 2,
    stdout: '',
    stderr: `${notes}gates mutation-score: ${message}\n`,
  };
}

const RERUN =
  'run Stryker again so the report describes the current code ' +
  '(a report restored from a cache, or a git checkout, stash or rebase after the run, does this too)';

/** The command body; `execute…` below maps any throw to exit 2. */
function runMutationScore(
  flags: MutationScoreFlags,
  cwd: string,
  scopeOptions: MutationScoreScopeOptions,
): MutationScoreOutcome {
  const minText = typeof flags.min === 'string' ? flags.min.trim() : '';
  if (minText === '') {
    return fail2('--min is required: this command assumes no threshold');
  }
  const min = Number(minText);
  if (!Number.isFinite(min) || min < 0 || min > 100) {
    return fail2(`--min "${flags.min}" must be a number from 0 to 100`);
  }
  const reportFlag = typeof flags.report === 'string' ? flags.report : '';
  if (!reportFlag.trim()) return fail2('--report is required');
  const reportPath = path.resolve(cwd, reportFlag);
  if (!fs.existsSync(reportPath)) {
    return fail2(
      `no mutation report at ${reportFlag}; run Stryker with its json reporter first`,
    );
  }

  try {
    let parsed: MutationReport;
    try {
      parsed = parseMutationReport(fs.readFileSync(reportPath, 'utf8'));
    } catch (error) {
      if (error instanceof MalformedReportError) {
        return fail2(
          `${reportFlag} is not a readable mutation-testing report: ${error.message}`,
        );
      }
      throw error;
    }

    // The whole change: the staleness checks and the changed tests look past
    // --scope, which only restricts what is scored.
    const change = computeChangeScope({
      ...scopeOptions,
      cwd,
      base: flags.base,
    });
    const git = scopeOptions.git ?? runGit;
    const inScope = scopeFilter(change.root, cwd, flags.scope, git);
    const reportRoot = flags['report-root'] || '.';
    const mutated = normaliseReportPaths(parsed.files, change.root, reportRoot);
    // A runner that cannot say which file a test is in writes it under the
    // key "": those tests cannot be traced to a changed file.
    const namedTests = new Map(
      [...parsed.testFiles].filter(([key]) => key !== ''),
    );
    const unnamedTests = parsed.testFiles.get('')?.testIds.length ?? 0;
    const tests = normaliseReportPaths(namedTests, change.root, reportRoot);
    const duplicates = [...mutated.duplicates, ...tests.duplicates];
    if (duplicates.length > 0) {
      return fail2(
        `${reportFlag} is not a readable mutation-testing report: more than one report key names ${[...new Set(duplicates)].join(', ')}`,
      );
    }
    const outside = [...mutated.outside, ...tests.outside];
    const notes =
      (outside.length > 0
        ? `ignored ${outside.length} report file(s) outside the repository: ${outside.join(', ')}\n`
        : '') +
      (unnamedTests > 0
        ? `ignored ${unnamedTests} report test(s) with no file name: they cannot be traced to a changed test file\n`
        : '');

    // Stale (1/3): older than HEAD's committer time.
    const reportMtimeMs = fs.statSync(reportPath).mtimeMs;
    const ct = git(['log', '-1', '--format=%ct', 'HEAD'], change.root);
    const headSeconds = Number(ct.stdout.trim());
    if (ct.code !== 0 || !Number.isInteger(headSeconds)) {
      return fail2(
        `cannot read HEAD's committer time (git log -1 --format=%ct): ${ct.stderr.trim()}`,
        notes,
      );
    }
    if (reportMtimeMs < headSeconds * 1000) {
      return fail2(
        `stale report: ${reportFlag} is older than the code it scores (its mtime is before HEAD's commit); ${RERUN}`,
        notes,
      );
    }

    // Stale (2/3): older than any file the change touched. A deleted file
    // has nothing left on disk and is skipped.
    const live: ChangedFile[] = change.files.filter(
      (f) => f.status !== 'deleted',
    );
    const newer = live
      .filter((f) => {
        const abs = path.join(change.root, f.path);
        return fs.existsSync(abs) && fs.statSync(abs).mtimeMs > reportMtimeMs;
      })
      .map((f) => f.path);
    if (newer.length > 0) {
      return fail2(
        `stale report: ${reportFlag} is older than the code it scores: ${newer.length} changed file(s) have a later mtime (${newer.join(', ')}); ${RERUN}`,
        notes,
      );
    }

    // A path the change deleted or renamed away can be in the report only
    // if the report was made before that (an uncommitted one passes both
    // checks above): its mutants or its tests' coverage are gone, so it is
    // stale. A path still on disk (`git rm --cached`) is not gone.
    const deletedInReport = change.files
      .flatMap((f) =>
        f.status === 'deleted'
          ? [f.path]
          : f.status === 'renamed' && f.oldPath
            ? [f.oldPath]
            : [],
      )
      .filter((p) => !fs.existsSync(path.join(change.root, p)))
      .filter((p) => mutated.byFile.has(p) || tests.byFile.has(p));
    if (deletedInReport.length > 0) {
      return fail2(
        `stale report: ${reportFlag} still lists ${deletedInReport.length} file(s) the change deleted or renamed (${deletedInReport.join(', ')}); ${RERUN}`,
        notes,
      );
    }

    // What is scored: changed mutated files, then mutated files a changed
    // test covers.
    const changedTests = live
      .map((f) => ({ path: f.path, test: tests.byFile.get(f.path) }))
      .filter(
        (t): t is { path: string; test: ReportTestFile } =>
          t.test !== undefined,
      );
    const changedTestIds = new Set(changedTests.flatMap((t) => t.test.testIds));
    const changedPaths = new Set(live.map((f) => f.path));
    // A changed file scores all its mutants; an unchanged one only those a
    // changed test runs over, so other tests' kills cannot carry the score.
    const scored: Array<{
      path: string;
      file: ReportFile;
      why: 'changed' | 'covered';
    }> = [];
    for (const [p, file] of mutated.byFile) {
      if (!inScope(p)) continue;
      if (changedPaths.has(p)) {
        scored.push({ path: p, file, why: 'changed' });
        continue;
      }
      const covered = file.mutants.filter((m) =>
        m.coveredBy?.some((id) => changedTestIds.has(id)),
      );
      if (covered.length > 0) {
        scored.push({
          path: p,
          file: { source: file.source, mutants: covered },
          why: 'covered',
        });
      }
    }
    scored.sort((a, b) => a.path.localeCompare(b.path));

    if (scored.length === 0) {
      const coverage =
        parsed.testFiles.size === 0
          ? ' The report has no testFiles, so changed tests cannot be traced to the code they cover: run Stryker with coverageAnalysis "perTest".'
          : '';
      return fail2(
        `nothing to score: the change touches no file the report mutated, and no test the report traced to one ` +
          `(${live.length} changed file(s), ${mutated.byFile.size} mutated file(s) in the report). ` +
          `Nothing to score is not a pass: check --report-root (now "${reportRoot}") and --scope.${coverage}`,
        notes,
      );
    }

    // Stale (3/3): the report's copy of each scored file, and of each
    // changed test file it carries, must be the file on disk. A scored file
    // gone from the disk (deleted after the run) differs too.
    const onDisk = (repoPath: string): string | null => {
      const abs = path.join(change.root, repoPath);
      return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;
    };
    const sourceDiffers = scored
      .filter((s) => onDisk(s.path) !== s.file.source)
      .map((s) => `${s.path} (files[path].source)`);
    const testDiffers = changedTests
      .filter((t) => t.test.source !== null && onDisk(t.path) !== t.test.source)
      .map((t) => `${t.path} (testFiles[path].source)`);
    const differs = [...sourceDiffers, ...testDiffers];
    if (differs.length > 0) {
      return fail2(
        `stale report: the report's copy differs from the file on disk for ${differs.join(', ')}; ${RERUN}`,
        notes,
      );
    }

    // Changed source files in scope that the report neither mutated nor ran
    // as tests: named, so a partial run or a narrow `mutate` list is visible.
    // A report without testFiles cannot say which changed files are tests,
    // so test-named files are left out of that list rather than misreported.
    const isSource = (p: string): boolean =>
      SOURCE_EXTENSIONS.some((ext) => p.endsWith(ext));
    const unscored = live
      .map((f) => f.path)
      .filter(
        (p) =>
          inScope(p) &&
          isSource(p) &&
          !mutated.byFile.has(p) &&
          !tests.byFile.has(p) &&
          !(parsed.testFiles.size === 0 && TEST_FILE.test(p)),
      );
    // Deleted files are not in the report, so the code a deleted test
    // covered cannot be traced: name them.
    const deleted = change.files
      .filter((f) => f.status === 'deleted' && isSource(f.path))
      .map((f) => f.path);
    const info =
      notes +
      (unscored.length > 0
        ? `not in the report, so not scored: ${unscored.join(', ')}\n`
        : '') +
      (deleted.length > 0
        ? `deleted by the change, so what they covered is not traced: ${deleted.join(', ')}\n`
        : '');

    const result = countMutants(scored);
    const score = mutationScore(result);
    const where = `against ${change.baseRef} (merge base ${change.mergeBase.slice(0, 12)})`;
    if (score === null) {
      return fail2(
        `zero valid mutants in the ${scored.length} scored file(s) ` +
          `(${result.invalid} compile-error, runtime-error or ignored); nothing to score`,
        info,
      );
    }
    const pass = score >= min;
    const changedCount = scored.filter((s) => s.why === 'changed').length;
    const detected = result.killed + result.timeout;
    const summary =
      `mutation score ${formatScore(detected, validMutants(result), pass)}% (min ${min}%): ${detected}/${validMutants(result)} valid mutants detected ` +
      `(killed ${result.killed}, timeout ${result.timeout}, survived ${result.survived}, no coverage ${result.noCoverage}; ` +
      `${result.invalid} not valid) in ${scored.length} file(s) ` +
      `(${changedCount} changed, ${scored.length - changedCount} covered by a changed test) ${where}`;
    const files = scored.map((s) => `  ${s.path} (${s.why})\n`).join('');
    if (pass) {
      return {
        exitCode: 0,
        stdout: `${info}PASS ${summary}\nscored files:\n${files}`,
        stderr: '',
      };
    }
    return {
      exitCode: 1,
      stdout:
        `${info}FAIL ${summary}\nscored files:\n${files}undetected mutants:\n` +
        result.undetected.map((l) => `  ${l}\n`).join(''),
      stderr: '',
    };
  } catch (error) {
    if (error instanceof NoMergeBaseError || error instanceof GitError) {
      return fail2(error.message);
    }
    const message = error instanceof Error ? error.message : String(error);
    return fail2(`crashed: ${message}`);
  }
}

/**
 * The whole command minus process I/O, so tests can drive it. Any throw is
 * exit 2, never an uncaught error: stricli would exit 1 for it, which reads
 * as a verdict.
 */
export function executeMutationScore(
  flags: MutationScoreFlags,
  cwd?: string,
  scopeOptions: MutationScoreScopeOptions = {},
): MutationScoreOutcome {
  try {
    return runMutationScore(flags, cwd ?? process.cwd(), scopeOptions);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return fail2(`crashed: ${message}`);
  }
}

export function gatesMutationScoreHandler(
  this: LocalContext,
  flags: MutationScoreFlags,
): void {
  const result = executeMutationScore(flags);
  if (result.stdout.length > 0) this.process.stdout.write(result.stdout);
  if (result.stderr.length > 0) this.process.stderr.write(result.stderr);
  this.process.exitCode = result.exitCode;
}
