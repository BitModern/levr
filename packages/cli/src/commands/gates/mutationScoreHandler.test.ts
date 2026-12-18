import { readFileSync, rmSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { TempRepo } from './change-scope.test-helpers.js';
import type { LocalContext } from '../../context.js';
import {
  countMutants,
  executeMutationScore,
  formatScore,
  gatesMutationScoreHandler,
  mutationScore,
  parseMutationReport,
  type MutationScoreFlags,
} from './mutationScoreHandler.js';

/**
 * internal (plan internal D12) — `levr gates mutation-score`. Every case runs
 * against a real temp git repository and a real report file. Times are set
 * explicitly with utimes, relative to HEAD's committer time: this box's clock
 * steps back ~110 ms every 30 s (internal), so no case depends on elapsed
 * wall time.
 */

let repo: TempRepo;
beforeEach(() => {
  repo = new TempRepo('gates-mutation-score-');
  // Stryker's reports are gitignored, as in apps/backender (D1).
  repo.write('.gitignore', 'reports/\n');
});
afterEach(() => {
  repo.dispose();
});

const REPORT = 'reports/mutation.json';

const run = (over: Partial<MutationScoreFlags> = {}) =>
  executeMutationScore(
    { report: REPORT, min: '60', base: '', 'report-root': '.', ...over },
    repo.root,
    { ciTargetBranch: '' },
  );

type Status =
  | 'Killed'
  | 'Timeout'
  | 'Survived'
  | 'NoCoverage'
  | 'CompileError'
  | 'RuntimeError'
  | 'Ignored'
  | 'Pending';

/** One report file entry: its source (read from the repo) and mutants. */
/** `coveredBy`: one list for every mutant, or one list per mutant. */
function entry(
  source: string,
  statuses: Status[],
  coveredBy?: string[] | string[][],
) {
  const coverOf = (i: number): string[] | undefined =>
    coveredBy === undefined
      ? undefined
      : coveredBy.every((c) => Array.isArray(c))
        ? coveredBy[i]
        : coveredBy;
  return {
    language: 'typescript',
    source,
    mutants: statuses.map((status, i) => ({
      id: String(i),
      mutatorName: 'ConditionalExpression',
      location: {
        start: { line: i + 1, column: 1 },
        end: { line: i + 1, column: 2 },
      },
      status,
      ...(coverOf(i) ? { coveredBy: coverOf(i) } : {}),
    })),
  };
}

/** `n` of each status, in order. */
function mix(counts: Partial<Record<Status, number>>): Status[] {
  return Object.entries(counts).flatMap(([s, n]) =>
    Array.from({ length: n }, () => s as Status),
  );
}

const headSeconds = () => Number(repo.git('log', '-1', '--format=%ct').trim());

/** Set a repo file's atime and mtime to `seconds` since the epoch. */
function setTime(file: string, seconds: number): void {
  utimesSync(join(repo.root, file), seconds, seconds);
}

/**
 * Write the report keyed by `keys` (report path → repo file whose current
 * content is its source), then date every changed file at HEAD's commit and
 * the report 60 s after it: a fresh report.
 */
function writeReport(
  files: Record<
    string,
    {
      repoPath: string;
      statuses: Status[];
      coveredBy?: string[] | string[][];
    }
  >,
  changed: string[],
  testFiles?: Record<string, { repoPath: string; ids: string[] }>,
): void {
  const json = {
    schemaVersion: '2',
    thresholds: { high: 80, low: 60 },
    files: Object.fromEntries(
      Object.entries(files).map(([key, { repoPath, statuses, coveredBy }]) => [
        key,
        entry(
          readFileSync(join(repo.root, repoPath), 'utf8'),
          statuses,
          coveredBy,
        ),
      ]),
    ),
    ...(testFiles
      ? {
          testFiles: Object.fromEntries(
            Object.entries(testFiles).map(([key, { repoPath, ids }]) => [
              key,
              {
                source: readFileSync(join(repo.root, repoPath), 'utf8'),
                tests: ids.map((id) => ({ id, name: `test ${id}` })),
              },
            ]),
          ),
        }
      : {}),
  };
  repo.write(REPORT, JSON.stringify(json));
  const ct = headSeconds();
  for (const f of changed) setTime(f, ct);
  setTime(REPORT, ct + 60);
}

/** Base with `src/a.ts`, then a feature commit that changes it. */
function changeA(): void {
  repo.write('src/a.ts', 'export const a = 1;\n');
  repo.commitBase();
  repo.write('src/a.ts', 'export const a = 2;\n');
  repo.commit('change a');
}

describe('gates mutation-score — the score', () => {
  it('exits 0 for a 70% score with min 60', () => {
    changeA();
    writeReport(
      {
        'src/a.ts': {
          repoPath: 'src/a.ts',
          statuses: mix({ Killed: 7, Survived: 3 }),
        },
      },
      ['src/a.ts'],
    );
    const out = run({ min: '60' });
    expect(out.stderr).toBe('');
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toContain('PASS mutation score 70.00% (min 60%)');
    expect(out.stdout).toContain('src/a.ts (changed)');
  });

  it('exits 1 below min and lists every undetected mutant', () => {
    changeA();
    writeReport(
      {
        'src/a.ts': {
          repoPath: 'src/a.ts',
          statuses: mix({ Killed: 5, Survived: 3, NoCoverage: 2 }),
        },
      },
      ['src/a.ts'],
    );
    const out = run({ min: '60' });
    expect(out.exitCode).toBe(1);
    expect(out.stdout).toContain('FAIL mutation score 50.00% (min 60%)');
    expect(out.stdout).toContain('src/a.ts:6 ConditionalExpression (Survived)');
    expect(out.stdout).toContain(
      'src/a.ts:10 ConditionalExpression (NoCoverage)',
    );
    expect(out.stdout.match(/^ {2}src\/a\.ts:/gm)).toHaveLength(5);
  });

  it('exits 0 at exactly min', () => {
    changeA();
    writeReport(
      {
        'src/a.ts': {
          repoPath: 'src/a.ts',
          statuses: mix({ Killed: 3, Survived: 1 }),
        },
      },
      ['src/a.ts'],
    );
    expect(run({ min: '75' }).exitCode).toBe(0);
    expect(run({ min: '75.01' }).exitCode).toBe(1);
  });

  it('counts timed-out mutants as detected (1 killed, 8 timeout, 1 survived = 90%)', () => {
    changeA();
    writeReport(
      {
        'src/a.ts': {
          repoPath: 'src/a.ts',
          statuses: mix({ Killed: 1, Timeout: 8, Survived: 1 }),
        },
      },
      ['src/a.ts'],
    );
    const out = run({ min: '90' });
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toContain('90.00%');
  });

  it('leaves compile-error, runtime-error and ignored mutants out of the denominator', () => {
    changeA();
    writeReport(
      {
        'src/a.ts': {
          repoPath: 'src/a.ts',
          statuses: mix({
            Killed: 1,
            Survived: 1,
            CompileError: 5,
            RuntimeError: 5,
            Ignored: 5,
          }),
        },
      },
      ['src/a.ts'],
    );
    const out = run({ min: '50' });
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toContain('50.00%');
    expect(out.stdout).toContain('1/2 valid mutants detected');
    expect(out.stdout).toContain('15 not valid');
  });

  it('scores only files the change touched, not every file in the report', () => {
    repo.write('src/a.ts', 'export const a = 1;\n');
    repo.write('src/b.ts', 'export const b = 1;\n');
    repo.commitBase();
    repo.write('src/a.ts', 'export const a = 2;\n');
    repo.commit('change a only');
    writeReport(
      {
        'src/a.ts': { repoPath: 'src/a.ts', statuses: mix({ Killed: 1 }) },
        'src/b.ts': { repoPath: 'src/b.ts', statuses: mix({ Survived: 9 }) },
      },
      ['src/a.ts'],
    );
    const out = run({ min: '100' });
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toContain('1/1 valid mutants detected');
  });

  it('--scope restricts the scored files to the given path', () => {
    repo.write('src/keep/a.ts', 'export const a = 1;\n');
    repo.write('src/other/b.ts', 'export const b = 1;\n');
    repo.commitBase();
    repo.write('src/keep/a.ts', 'export const a = 2;\n');
    repo.write('src/other/b.ts', 'export const b = 2;\n');
    repo.commit('change both');
    writeReport(
      {
        'src/keep/a.ts': {
          repoPath: 'src/keep/a.ts',
          statuses: mix({ Killed: 1 }),
        },
        'src/other/b.ts': {
          repoPath: 'src/other/b.ts',
          statuses: mix({ Survived: 1 }),
        },
      },
      ['src/keep/a.ts', 'src/other/b.ts'],
    );
    expect(run({ min: '100' }).exitCode).toBe(1);
    const scoped = run({ min: '100', scope: ['src/keep'] });
    expect(scoped.exitCode).toBe(0);
    expect(scoped.stdout).toContain('in 1 file(s)');
  });
});

describe('gates mutation-score — report paths', () => {
  it('matches a report keyed src/… to the changed apps/be/src/… through --report-root', () => {
    repo.write('apps/be/src/import/parsers/x.ts', 'export const x = 1;\n');
    repo.commitBase();
    repo.write('apps/be/src/import/parsers/x.ts', 'export const x = 2;\n');
    repo.commit('change x');
    writeReport(
      {
        'src/import/parsers/x.ts': {
          repoPath: 'apps/be/src/import/parsers/x.ts',
          statuses: mix({ Killed: 4 }),
        },
      },
      ['apps/be/src/import/parsers/x.ts'],
    );
    const out = run({ min: '100', 'report-root': 'apps/be' });
    expect(out.stderr).toBe('');
    expect(out.exitCode).toBe(0);
    // Without --report-root the same key matches nothing: never a pass.
    const unrooted = run({ min: '100' });
    expect(unrooted.exitCode).toBe(2);
    expect(unrooted.stderr).toContain('nothing to score');
  });

  it('resolves an absolute report path against the repository root', () => {
    changeA();
    writeReport(
      {
        [join(repo.root, 'src/a.ts')]: {
          repoPath: 'src/a.ts',
          statuses: mix({ Killed: 2 }),
        },
      },
      ['src/a.ts'],
    );
    const out = run({ min: '100', 'report-root': 'somewhere/else' });
    expect(out.exitCode).toBe(0);
  });
});

describe('gates mutation-score — usage and evidence (exit 2)', () => {
  it('exits 2 when --min is missing: there is no default threshold', () => {
    changeA();
    writeReport(
      { 'src/a.ts': { repoPath: 'src/a.ts', statuses: mix({ Killed: 1 }) } },
      ['src/a.ts'],
    );
    const out = executeMutationScore(
      { report: REPORT, base: '', 'report-root': '.' },
      repo.root,
      { ciTargetBranch: '' },
    );
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain('--min is required');
  });

  it('exits 2 on a non-numeric or out-of-range --min', () => {
    for (const min of ['', ' ', 'sixty', '101', '-1', 'NaN']) {
      const out = run({ min });
      expect(out.exitCode, min).toBe(2);
      expect(out.stderr, min).toContain('--min');
    }
  });

  it('exits 2 when --report is missing or names no file', () => {
    changeA();
    expect(run({ report: undefined }).stderr).toContain('--report is required');
    expect(run({ report: undefined }).exitCode).toBe(2);
    const out = run({ report: 'reports/none.json' });
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain('no mutation report at reports/none.json');
  });

  it('exits 2 on malformed JSON, never 0', () => {
    changeA();
    repo.write(REPORT, '{"files": {');
    setTime(REPORT, headSeconds() + 60);
    const out = run({ min: '0' });
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain('not a readable mutation-testing report');
  });

  it('exits 2 on a report missing what the score needs', () => {
    changeA();
    const bad = [
      '[]',
      '{}',
      '{"files": []}',
      '{"files": {"src/a.ts": {"mutants": []}}}',
      '{"files": {"src/a.ts": {"source": "", "mutants": {}}}}',
      '{"files": {"src/a.ts": {"source": "", "mutants": [{}]}}}',
      '{"files": {"src/a.ts": {"source": "", "mutants": [{"status": "Pending"}]}}}',
      '{"files": {"src/a.ts": {"source": "", "mutants": [{"status": "Exploded"}]}}}',
    ];
    for (const text of bad) {
      repo.write(REPORT, text);
      setTime(REPORT, headSeconds() + 60);
      const out = run({ min: '0' });
      expect(out.exitCode, text).toBe(2);
      expect(out.stderr, text).toContain('not a readable');
    }
  });

  it('exits 2 when the change touches no mutated file and the report cannot trace tests (not a vacuous pass)', () => {
    repo.write('src/a.ts', 'export const a = 1;\n');
    repo.write('src/a.spec.ts', 'test\n');
    repo.commitBase();
    repo.write('src/a.spec.ts', 'test 2\n');
    repo.commit('tests only');
    writeReport(
      { 'src/a.ts': { repoPath: 'src/a.ts', statuses: mix({ Killed: 1 }) } },
      ['src/a.spec.ts'],
    );
    const out = run({ min: '0' });
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain('nothing to score');
    expect(out.stderr).toContain('coverageAnalysis "perTest"');
  });

  it('exits 2 when the touched files have zero valid mutants', () => {
    changeA();
    writeReport(
      {
        'src/a.ts': {
          repoPath: 'src/a.ts',
          statuses: mix({ Ignored: 2, CompileError: 1 }),
        },
      },
      ['src/a.ts'],
    );
    const out = run({ min: '0' });
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain('zero valid mutants');
    expect(out.stderr).toContain('scored file(s)');
  });

  it('exits 2 with "no merge base" when there is no base to diff against', () => {
    repo.write('src/a.ts', 'a\n');
    repo.commit('no origin/HEAD');
    writeReport(
      { 'src/a.ts': { repoPath: 'src/a.ts', statuses: mix({ Killed: 1 }) } },
      ['src/a.ts'],
    );
    const out = run();
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain('no merge base');
  });

  it('exits 2 when anything throws (never an uncaught error)', () => {
    changeA();
    writeReport(
      { 'src/a.ts': { repoPath: 'src/a.ts', statuses: mix({ Killed: 1 }) } },
      ['src/a.ts'],
    );
    const out = executeMutationScore(
      {
        report: REPORT,
        min: '0',
        base: '',
        'report-root': 7 as unknown as string,
      },
      repo.root,
      { ciTargetBranch: '' },
    );
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain('crashed');
  });
});

describe('gates mutation-score — stale reports (exit 2)', () => {
  const freshA = () => {
    changeA();
    writeReport(
      { 'src/a.ts': { repoPath: 'src/a.ts', statuses: mix({ Killed: 1 }) } },
      ['src/a.ts'],
    );
  };

  it('exits 2 when the report is older than HEAD’s committer time', () => {
    freshA();
    setTime(REPORT, headSeconds() - 10);
    setTime('src/a.ts', headSeconds() - 20);
    const out = run({ min: '0' });
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain('stale report');
    expect(out.stderr).toContain("before HEAD's commit");
  });

  it('reads the committer time, not the author time (a rebase keeps the author date)', () => {
    changeA();
    // Author date far in the past, committer time now: a report written
    // between the two predates the commit and is stale.
    repo.git('commit', '--amend', '--no-edit', '--date=@1000000000');
    expect(Number(repo.git('log', '-1', '--format=%at').trim())).toBe(
      1000000000,
    );
    writeReport(
      { 'src/a.ts': { repoPath: 'src/a.ts', statuses: mix({ Killed: 1 }) } },
      ['src/a.ts'],
    );
    setTime('src/a.ts', 1000000000);
    setTime(REPORT, 1000000100);
    const out = run({ min: '0' });
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain("before HEAD's commit");
  });

  it('exits 2 when a changed file is newer than the report', () => {
    freshA();
    setTime('src/a.ts', headSeconds() + 120);
    const out = run({ min: '0' });
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain('stale report');
    expect(out.stderr).toContain('src/a.ts');
  });

  it('skips a deleted file in the change scope: neither live, changed nor unscored', () => {
    repo.write('src/a.ts', 'export const a = 1;\n');
    repo.write('src/gone.ts', 'export const g = 1;\n');
    repo.commitBase();
    repo.write('src/a.ts', 'export const a = 2;\n');
    rmSync(join(repo.root, 'src/gone.ts'));
    repo.commit('change a, delete gone');
    writeReport(
      { 'src/a.ts': { repoPath: 'src/a.ts', statuses: mix({ Killed: 1 }) } },
      ['src/a.ts'],
    );
    const out = run({ min: '100' });
    expect(out.stderr).toBe('');
    expect(out.exitCode).toBe(0);
    // Only in the deleted-files note, never as a changed file the report
    // missed: without the `deleted` filter it would be listed as unscored.
    expect(out.stdout).not.toContain('not in the report');
    expect(out.stdout).toContain(
      'deleted by the change, so what they covered is not traced: src/gone.ts',
    );
  });

  it('exits 2 when the report still lists a source file the change deleted', () => {
    repo.write('src/a.ts', 'export const a = 1;\n');
    repo.write('src/gone.ts', 'export const g = 1;\n');
    repo.commitBase();
    repo.write('src/a.ts', 'export const a = 2;\n');
    const goneSource = readFileSync(join(repo.root, 'src/gone.ts'), 'utf8');
    rmSync(join(repo.root, 'src/gone.ts'));
    repo.commit('change a, delete gone');
    writeReport(
      { 'src/a.ts': { repoPath: 'src/a.ts', statuses: mix({ Killed: 1 }) } },
      ['src/a.ts'],
    );
    const report = JSON.parse(
      readFileSync(join(repo.root, REPORT), 'utf8'),
    ) as { files: Record<string, unknown> };
    report.files['src/gone.ts'] = entry(goneSource, mix({ Survived: 1 }));
    repo.write(REPORT, JSON.stringify(report));
    setTime(REPORT, headSeconds() + 60);
    const out = run({ min: '0' });
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain(
      'still lists 1 file(s) the change deleted or renamed (src/gone.ts)',
    );
  });

  /** A committed change of a.ts that also deletes or renames src/gone.ts. */
  const reportListingGone = (rename: boolean) => {
    repo.write('src/a.ts', 'export const a = 1;\n');
    repo.write('src/gone.ts', 'export const g = 1;\n');
    repo.commitBase();
    repo.write('src/a.ts', 'export const a = 2;\n');
    const goneSource = readFileSync(join(repo.root, 'src/gone.ts'), 'utf8');
    if (rename) repo.git('mv', 'src/gone.ts', 'src/moved.ts');
    else rmSync(join(repo.root, 'src/gone.ts'));
    repo.commit(rename ? 'change a, rename gone' : 'change a, delete gone');
    const live = rename ? ['src/a.ts', 'src/moved.ts'] : ['src/a.ts'];
    writeReport(
      { 'src/a.ts': { repoPath: 'src/a.ts', statuses: mix({ Killed: 1 }) } },
      live,
    );
    const report = JSON.parse(
      readFileSync(join(repo.root, REPORT), 'utf8'),
    ) as { files: Record<string, unknown> };
    report.files['src/gone.ts'] = entry(goneSource, mix({ Survived: 1 }));
    repo.write(REPORT, JSON.stringify(report));
    setTime(REPORT, headSeconds() + 60);
  };

  it('exits 2 when the report still lists a file the change renamed', () => {
    reportListingGone(true);
    const out = run({ min: '0' });
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain(
      'still lists 1 file(s) the change deleted or renamed (src/gone.ts)',
    );
  });

  it('still lists a deleted file outside --scope: refused, as --scope does not limit staleness', () => {
    // Staleness is about the whole report, not the part --scope scores.
    reportListingGone(false);
    const out = run({ min: '0', scope: ['src/a.ts'] });
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain(
      'still lists 1 file(s) the change deleted or renamed (src/gone.ts)',
    );
  });

  it('a file untracked with git rm --cached is not a deleted file', () => {
    repo.write('src/a.ts', 'export const a = 1;\n');
    repo.write('src/x.ts', 'export const x = 1;\n');
    repo.commitBase();
    repo.write('src/a.ts', 'export const a = 2;\n');
    repo.git('add', 'src/a.ts');
    repo.git('rm', '--cached', '-q', 'src/x.ts');
    // Not repo.commit(): its `add -A` would track x.ts again.
    repo.git('commit', '-q', '-m', 'change a, stop tracking x');
    expect(repo.git('ls-files', 'src/x.ts')).toBe('');
    // x.ts is still on disk, so a report made now rightly lists it.
    writeReport(
      {
        'src/a.ts': { repoPath: 'src/a.ts', statuses: mix({ Killed: 1 }) },
        'src/x.ts': { repoPath: 'src/x.ts', statuses: mix({ Killed: 1 }) },
      },
      ['src/a.ts', 'src/x.ts'],
    );
    const out = run({ min: '100' });
    expect(out.stderr).toBe('');
    expect(out.exitCode).toBe(0);
  });

  it('exits 2 when files[path].source differs from the file on disk, even with a newer mtime', () => {
    freshA();
    // An edit after the run, dated before the report: mtimes look fine.
    repo.write('src/a.ts', 'export const a = 3;\n');
    setTime('src/a.ts', headSeconds());
    setTime(REPORT, headSeconds() + 60);
    const out = run({ min: '0' });
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain('files[path].source');
    expect(out.stderr).toContain('src/a.ts');
  });

  it('checks every changed file, not only those under --scope (review F-003)', () => {
    repo.write('src/a.ts', 'export const a = 1;\n');
    repo.write('test/a.spec.ts', 'test\n');
    repo.commitBase();
    repo.write('src/a.ts', 'export const a = 2;\n');
    repo.write('test/a.spec.ts', 'test 2\n');
    repo.commit('change both');
    writeReport(
      { 'src/a.ts': { repoPath: 'src/a.ts', statuses: mix({ Killed: 1 }) } },
      ['src/a.ts', 'test/a.spec.ts'],
    );
    // The test was weakened after the run; the gate scores only src/.
    setTime('test/a.spec.ts', headSeconds() + 120);
    const out = run({ min: '0', scope: ['src'] });
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain('stale report');
    expect(out.stderr).toContain('test/a.spec.ts');
  });

  it("exits 2 when a changed test file differs from the report's copy", () => {
    repo.write('src/a.ts', 'export const a = 1;\n');
    repo.write('src/a.spec.ts', 'test\n');
    repo.commitBase();
    repo.write('src/a.spec.ts', 'test 2\n');
    repo.commit('tests only');
    writeReport(
      {
        'src/a.ts': {
          repoPath: 'src/a.ts',
          statuses: mix({ Killed: 1 }),
          coveredBy: ['t1'],
        },
      },
      ['src/a.spec.ts'],
      { 'src/a.spec.ts': { repoPath: 'src/a.spec.ts', ids: ['t1'] } },
    );
    repo.write('src/a.spec.ts', 'test 3\n');
    setTime('src/a.spec.ts', headSeconds());
    const out = run({ min: '0' });
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain('stale report');
    expect(out.stderr).toContain('src/a.spec.ts (testFiles[path].source)');
  });
});

describe('gates mutation-score — a change that only touches tests', () => {
  /** Base with a.ts, b.ts and their specs; the change edits a.spec.ts only. */
  const testsOnly = () => {
    repo.write('src/a.ts', 'export const a = 1;\n');
    repo.write('src/b.ts', 'export const b = 1;\n');
    repo.write('src/a.spec.ts', 'test a\n');
    repo.write('src/b.spec.ts', 'test b\n');
    repo.commitBase();
    repo.write('src/a.spec.ts', 'test a, stronger\n');
    repo.commit('strengthen a.spec');
  };
  const tests = {
    'src/a.spec.ts': { repoPath: 'src/a.spec.ts', ids: ['a1', 'a2'] },
    'src/b.spec.ts': { repoPath: 'src/b.spec.ts', ids: ['b1'] },
  };

  it('scores the mutated files a changed test covers, and only those', () => {
    testsOnly();
    writeReport(
      {
        'src/a.ts': {
          repoPath: 'src/a.ts',
          statuses: mix({ Killed: 3, Survived: 1 }),
          coveredBy: ['a2'],
        },
        'src/b.ts': {
          repoPath: 'src/b.ts',
          statuses: mix({ Survived: 4 }),
          coveredBy: ['b1'],
        },
      },
      ['src/a.spec.ts'],
      tests,
    );
    const out = run({ min: '75' });
    expect(out.stderr).toBe('');
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toContain('3/4 valid mutants detected');
    expect(out.stdout).toContain('(0 changed, 1 covered by a changed test)');
    expect(out.stdout).toContain('src/a.ts (covered)');
    expect(out.stdout).not.toContain('src/b.ts');
    expect(run({ min: '76' }).exitCode).toBe(1);
  });

  it('--scope restricts the covered files too', () => {
    testsOnly();
    writeReport(
      {
        'src/a.ts': {
          repoPath: 'src/a.ts',
          statuses: mix({ Killed: 1 }),
          coveredBy: ['a1'],
        },
      },
      ['src/a.spec.ts'],
      tests,
    );
    expect(run({ min: '0', scope: ['src/a.ts'] }).exitCode).toBe(0);
    const elsewhere = run({ min: '0', scope: ['lib'] });
    expect(elsewhere.exitCode).toBe(2);
    expect(elsewhere.stderr).toContain('nothing to score');
  });

  it('exits 2 when no changed test covers a mutated file', () => {
    testsOnly();
    writeReport(
      {
        'src/a.ts': {
          repoPath: 'src/a.ts',
          statuses: mix({ Killed: 1 }),
          coveredBy: ['b1'],
        },
      },
      ['src/a.spec.ts'],
      tests,
    );
    const out = run({ min: '0' });
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain('nothing to score');
    expect(out.stderr).not.toContain('perTest');
  });

  it('scores only the mutants of an unchanged file that a changed test covers (review round 2 F-010)', () => {
    testsOnly();
    writeReport(
      {
        'src/a.ts': {
          repoPath: 'src/a.ts',
          // Two mutants a2 runs over (one survives); three only b1 kills.
          statuses: mix({ Survived: 1, Killed: 4 }),
          coveredBy: [['a2'], ['a2', 'b1'], ['b1'], ['b1'], ['b1']],
        },
      },
      ['src/a.spec.ts'],
      tests,
    );
    const out = run({ min: '60' });
    expect(out.exitCode).toBe(1);
    expect(out.stdout).toContain('1/2 valid mutants detected');
  });

  it('rejects a coveredBy that is not a list of test ids (review round 2 F-002)', () => {
    for (const coveredBy of ['a1', [1], null]) {
      expect(() =>
        parseMutationReport(
          JSON.stringify({
            files: {
              'x.ts': {
                source: '',
                mutants: [{ status: 'Killed', coveredBy }],
              },
            },
          }),
        ),
      ).toThrow(/coveredBy/);
    }
  });

  it('a covered file deleted after the run is a stale report, not a crash (review round 2 F-005)', () => {
    testsOnly();
    writeReport(
      {
        'src/b.ts': {
          repoPath: 'src/b.ts',
          statuses: mix({ Killed: 1 }),
          coveredBy: ['a1'],
        },
      },
      ['src/a.spec.ts'],
      tests,
    );
    rmSync(join(repo.root, 'src/b.ts'));
    const out = run({ min: '0' });
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain('stale report');
    expect(out.stderr).toContain('src/b.ts');
  });

  it('scores a changed test whose report entry carries no source (review round 2 F-008)', () => {
    testsOnly();
    writeReport(
      {
        'src/a.ts': {
          repoPath: 'src/a.ts',
          statuses: mix({ Killed: 1 }),
          coveredBy: ['a1'],
        },
      },
      ['src/a.spec.ts'],
      tests,
    );
    const report = JSON.parse(
      readFileSync(join(repo.root, REPORT), 'utf8'),
    ) as { testFiles: Record<string, { source?: string }> };
    const spec = report.testFiles['src/a.spec.ts'];
    expect(spec).toBeDefined();
    if (spec) delete spec.source;
    repo.write(REPORT, JSON.stringify(report));
    setTime(REPORT, headSeconds() + 60);
    expect(run({ min: '100' }).exitCode).toBe(0);
  });

  it('ignores tests with no file name and says so (review round 2 F-012)', () => {
    testsOnly();
    writeReport(
      {
        'src/a.ts': {
          repoPath: 'src/a.ts',
          statuses: mix({ Killed: 1 }),
          coveredBy: ['a1'],
        },
      },
      ['src/a.spec.ts'],
      tests,
    );
    const report = JSON.parse(
      readFileSync(join(repo.root, REPORT), 'utf8'),
    ) as { testFiles: Record<string, unknown> };
    report.testFiles[''] = { tests: [{ id: 'x1', name: 'anonymous' }] };
    repo.write(REPORT, JSON.stringify(report));
    setTime(REPORT, headSeconds() + 60);
    const out = run({ min: '0' });
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toContain('ignored 1 report test(s) with no file name');
    expect(out.stdout).not.toContain('outside the repository');
  });

  it('exits 2 when the report still lists a test file the change deleted (an uncommitted deletion)', () => {
    testsOnly();
    writeReport(
      {
        'src/b.ts': {
          repoPath: 'src/b.ts',
          statuses: mix({ Survived: 1 }),
          coveredBy: ['b1'],
        },
      },
      ['src/a.spec.ts'],
      tests,
    );
    // Deleted after the run and not committed: HEAD's time and every live
    // file's mtime still pass, so only the deletion itself can tell.
    rmSync(join(repo.root, 'src/b.spec.ts'));
    const out = run({ min: '0' });
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain('stale report');
    expect(out.stderr).toContain('src/b.spec.ts');
  });

  it('a gitignored file under --scope is not scored', () => {
    repo.write('.gitignore', 'src/gen/\n');
    testsOnly();
    // Ignored, so neither in the change nor under --scope, even though a
    // changed test covers it.
    repo.write('src/gen/x.ts', 'export const x = 1;\n');
    writeReport(
      {
        'src/a.ts': {
          repoPath: 'src/a.ts',
          statuses: mix({ Killed: 1 }),
          coveredBy: ['a1'],
        },
        'src/gen/x.ts': {
          repoPath: 'src/gen/x.ts',
          statuses: mix({ Survived: 1 }),
          coveredBy: ['a1'],
        },
      },
      ['src/a.spec.ts'],
      tests,
    );
    const out = run({ min: '100', scope: ['src'] });
    expect(out.stderr).toBe('');
    expect(out.exitCode).toBe(0);
    expect(out.stdout).not.toContain('src/gen/x.ts:');
  });

  it('names deleted files, whose covered code cannot be traced (review round 2 F-011)', () => {
    testsOnly();
    rmSync(join(repo.root, 'src/b.spec.ts'));
    repo.commit('delete b.spec');
    writeReport(
      {
        'src/a.ts': {
          repoPath: 'src/a.ts',
          statuses: mix({ Killed: 1 }),
          coveredBy: ['a1'],
        },
      },
      ['src/a.spec.ts'],
      { 'src/a.spec.ts': { repoPath: 'src/a.spec.ts', ids: ['a1'] } },
    );
    const out = run({ min: '0' });
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toContain(
      'deleted by the change, so what they covered is not traced: src/b.spec.ts',
    );
  });
});

describe('gates mutation-score — output', () => {
  it('names changed source files the report neither mutated nor ran (review F-004)', () => {
    repo.write('src/a.ts', 'export const a = 1;\n');
    repo.write('src/extra.ts', 'export const e = 1;\n');
    repo.commitBase();
    repo.write('src/a.ts', 'export const a = 2;\n');
    repo.write('src/extra.ts', 'export const e = 2;\n');
    repo.write('README.md', 'docs\n');
    repo.commit('change a, extra and docs');
    writeReport(
      { 'src/a.ts': { repoPath: 'src/a.ts', statuses: mix({ Killed: 1 }) } },
      ['src/a.ts', 'src/extra.ts', 'README.md'],
    );
    const out = run({ min: '0' });
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toContain(
      'not in the report, so not scored: src/extra.ts\n',
    );
  });

  it('leaves out of that note what is out of scope and the tests the report ran (review round 2 F-004)', () => {
    repo.write('src/a.ts', 'export const a = 1;\n');
    repo.write('src/a.spec.ts', 'test\n');
    repo.write('lib/other.ts', 'export const o = 1;\n');
    repo.commitBase();
    repo.write('src/a.ts', 'export const a = 2;\n');
    repo.write('src/a.spec.ts', 'test 2\n');
    repo.write('lib/other.ts', 'export const o = 2;\n');
    repo.commit('change all three');
    writeReport(
      {
        'src/a.ts': {
          repoPath: 'src/a.ts',
          statuses: mix({ Killed: 1 }),
          coveredBy: ['t1'],
        },
      },
      ['src/a.ts', 'src/a.spec.ts', 'lib/other.ts'],
      { 'src/a.spec.ts': { repoPath: 'src/a.spec.ts', ids: ['t1'] } },
    );
    const scoped = run({ min: '0', scope: ['src'] });
    expect(scoped.exitCode).toBe(0);
    expect(scoped.stdout).not.toContain('not in the report');
    const all = run({ min: '0' });
    expect(all.stdout).toContain(
      'not in the report, so not scored: lib/other.ts\n',
    );
  });

  it('exits 2 when two report keys name the same file, never scoring only one of them', () => {
    changeA();
    writeReport(
      {
        'src/a.ts': { repoPath: 'src/a.ts', statuses: mix({ Killed: 1 }) },
        './src/a.ts': { repoPath: 'src/a.ts', statuses: mix({ Survived: 3 }) },
      },
      ['src/a.ts'],
    );
    const out = run({ min: '0' });
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain('more than one report key names src/a.ts');
  });

  it('exits 2 when two testFiles keys name the same test file', () => {
    repo.write('src/a.ts', 'export const a = 1;\n');
    repo.write('src/a.spec.ts', 'test\n');
    repo.commitBase();
    repo.write('src/a.spec.ts', 'test 2\n');
    repo.commit('tests only');
    writeReport(
      {
        'src/a.ts': {
          repoPath: 'src/a.ts',
          statuses: mix({ Killed: 1 }),
          coveredBy: ['t1'],
        },
      },
      ['src/a.spec.ts'],
      {
        'src/a.spec.ts': { repoPath: 'src/a.spec.ts', ids: ['t1'] },
        './src/a.spec.ts': { repoPath: 'src/a.spec.ts', ids: ['t2'] },
      },
    );
    const out = run({ min: '0' });
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain(
      'more than one report key names src/a.spec.ts',
    );
  });

  it('notes report keys outside the repository and ignores them (review F-010)', () => {
    changeA();
    writeReport(
      {
        'src/a.ts': { repoPath: 'src/a.ts', statuses: mix({ Killed: 1 }) },
        '../../elsewhere/x.ts': {
          repoPath: 'src/a.ts',
          statuses: mix({ Survived: 5 }),
        },
      },
      ['src/a.ts'],
    );
    const out = run({ min: '100' });
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toContain(
      'ignored 1 report file(s) outside the repository: ../../elsewhere/x.ts',
    );
  });

  it('never prints a failing score equal to min (review F-005)', () => {
    changeA();
    // 2/3 = 66.666…%: with min 66.67 it fails, and must not print 66.67.
    writeReport(
      {
        'src/a.ts': {
          repoPath: 'src/a.ts',
          statuses: mix({ Killed: 2, Survived: 1 }),
        },
      },
      ['src/a.ts'],
    );
    const out = run({ min: '66.67' });
    expect(out.exitCode).toBe(1);
    expect(out.stdout).toContain('FAIL mutation score 66.66% (min 66.67%)');
    expect(formatScore(2, 3, false)).toBe('66.66');
    expect(formatScore(2, 3, true)).toBe('66.67');
    // Exact scores print exactly, whichever way the verdict rounds (review
    // round 2 F-001: 23/125 printed 18.39 through float error).
    for (const pass of [true, false]) {
      expect(formatScore(23, 125, pass)).toBe('18.40');
      expect(formatScore(7, 10, pass)).toBe('70.00');
      expect(formatScore(1, 1, pass)).toBe('100.00');
      expect(formatScore(0, 4, pass)).toBe('0.00');
    }
    for (let valid = 1; valid <= 400; valid++) {
      for (let detected = 0; detected <= valid; detected++) {
        const exact = (detected * 10000) % valid === 0;
        if (exact) {
          expect(formatScore(detected, valid, false)).toBe(
            formatScore(detected, valid, true),
          );
        }
      }
    }
  });

  it('the command handler writes the outcome and sets the exit code (review F-007)', () => {
    changeA();
    writeReport(
      {
        'src/a.ts': {
          repoPath: 'src/a.ts',
          statuses: mix({ Killed: 1, Survived: 1 }),
        },
      },
      ['src/a.ts'],
    );
    const out: string[] = [];
    const err: string[] = [];
    const ctx = {
      process: {
        stdout: { write: (s: string) => out.push(s) },
        stderr: { write: (s: string) => err.push(s) },
        exitCode: undefined as number | undefined,
      },
    };
    const cwd = process.cwd();
    // The handler reads process.cwd(). An explicit --base wins over every CI
    // provider's target-branch variable, so the run does not depend on them.
    process.chdir(repo.root);
    try {
      gatesMutationScoreHandler.call(ctx as unknown as LocalContext, {
        report: REPORT,
        min: '60',
        base: 'origin/main',
        'report-root': '.',
      });
    } finally {
      process.chdir(cwd);
    }
    expect(ctx.process.exitCode).toBe(1);
    expect(out.join('')).toContain('FAIL mutation score 50.00%');
    expect(err).toEqual([]);
  });

  it('--scope takes git pathspecs, globs included, and refuses a path outside the repository (review round 2 F-003, F-007)', () => {
    repo.write('src/a.ts', 'export const a = 1;\n');
    repo.write('lib/b.ts', 'export const b = 1;\n');
    repo.commitBase();
    repo.write('src/a.ts', 'export const a = 2;\n');
    repo.write('lib/b.ts', 'export const b = 2;\n');
    repo.commit('change both');
    writeReport(
      {
        'src/a.ts': { repoPath: 'src/a.ts', statuses: mix({ Killed: 1 }) },
        'lib/b.ts': { repoPath: 'lib/b.ts', statuses: mix({ Survived: 1 }) },
      },
      ['src/a.ts', 'lib/b.ts'],
    );
    expect(run({ min: '100', scope: ['src'] }).exitCode).toBe(0);
    expect(run({ min: '100', scope: ['src/a.ts'] }).exitCode).toBe(0);
    expect(run({ min: '100', scope: ['src/*.ts'] }).exitCode).toBe(0);
    expect(run({ min: '100', scope: ['src', 'lib'] }).exitCode).toBe(1);
    expect(run({ min: '100', scope: ['.'] }).exitCode).toBe(1);
    const outside = run({ min: '0', scope: ['../elsewhere'] });
    expect(outside.exitCode).toBe(2);
    expect(outside.stderr).toContain('resolves outside the repository');
  });

  it('--scope includes a new file that is not yet added to git', () => {
    repo.write('src/a.ts', 'export const a = 1;\n');
    repo.commitBase();
    repo.write('src/a.ts', 'export const a = 2;\n');
    repo.commit('change a');
    // New, untracked: part of the change, so --scope src must score it.
    repo.write('src/new.ts', 'export const n = 1;\n');
    writeReport(
      {
        'src/a.ts': { repoPath: 'src/a.ts', statuses: mix({ Killed: 1 }) },
        'src/new.ts': {
          repoPath: 'src/new.ts',
          statuses: mix({ Survived: 1 }),
        },
      },
      ['src/a.ts', 'src/new.ts'],
    );
    const out = run({ min: '100', scope: ['src'] });
    expect(out.exitCode).toBe(1);
    expect(out.stdout).toContain(
      'src/new.ts:1 ConditionalExpression (Survived)',
    );
  });

  it('does not list changed test files as unscored when the report has no test list (review round 2 F-006)', () => {
    repo.write('src/a.ts', 'export const a = 1;\n');
    repo.write('src/a.spec.ts', 'test\n');
    repo.commitBase();
    repo.write('src/a.ts', 'export const a = 2;\n');
    repo.write('src/a.spec.ts', 'test 2\n');
    repo.commit('change both');
    writeReport(
      { 'src/a.ts': { repoPath: 'src/a.ts', statuses: mix({ Killed: 1 }) } },
      ['src/a.ts', 'src/a.spec.ts'],
    );
    const out = run({ min: '0' });
    expect(out.exitCode).toBe(0);
    expect(out.stdout).not.toContain('not in the report');
  });
});

describe('score helpers', () => {
  it('parses a report and computes Stryker’s score', () => {
    const report = parseMutationReport(
      JSON.stringify({
        files: {
          'x.ts': entry('x', mix({ Killed: 2, Timeout: 1, NoCoverage: 1 })),
        },
      }),
    );
    const file = report.files.get('x.ts');
    expect(file?.mutants).toHaveLength(4);
    expect(file).toBeDefined();
    if (!file) return;
    const r = countMutants([{ path: 'x.ts', file }]);
    expect(mutationScore(r)).toBe(75);
    expect(mutationScore(countMutants([]))).toBeNull();
    expect(report.testFiles.size).toBe(0);
  });

  it('rejects an optional field that is present with the wrong type, and accepts it absent', () => {
    const mutant = (extra: Record<string, unknown>) =>
      JSON.stringify({
        files: {
          'x.ts': { source: '', mutants: [{ status: 'Killed', ...extra }] },
        },
      });
    for (const [extra, field] of [
      [{ mutatorName: 7 }, 'mutatorName'],
      [{ location: 'L1' }, 'location'],
      [{ location: { start: 3 } }, 'location.start'],
      [{ location: { start: { line: '3' } } }, 'location.start.line'],
    ] as const) {
      expect(() => parseMutationReport(mutant(extra))).toThrow(
        new RegExp(
          `^files\\["x\\.ts"\\]\\.mutants\\[0\\]\\.${field.replaceAll('.', '\\.')} is not `,
        ),
      );
    }
    expect(
      parseMutationReport(mutant({})).files.get('x.ts')?.mutants[0],
    ).toEqual({
      status: 'Killed',
      mutatorName: '?',
      line: null,
      coveredBy: null,
    });
    const tests = (source: unknown) =>
      JSON.stringify({
        files: {},
        testFiles: { 'a.spec.ts': { source, tests: [{ id: 't1' }] } },
      });
    expect(() => parseMutationReport(tests(42))).toThrow(
      /testFiles\["a\.spec\.ts"\]\.source is not a string/,
    );
    expect(
      parseMutationReport(tests(undefined)).testFiles.get('a.spec.ts')?.source,
    ).toBeNull();
  });

  it('exits 2, not 0, for a report whose changed test has a non-string source', () => {
    repo.write('src/a.ts', 'export const a = 1;\n');
    repo.write('src/a.spec.ts', 'test\n');
    repo.commitBase();
    repo.write('src/a.spec.ts', 'test 2\n');
    repo.commit('tests only');
    writeReport(
      {
        'src/a.ts': {
          repoPath: 'src/a.ts',
          statuses: mix({ Killed: 1 }),
          coveredBy: ['t1'],
        },
      },
      ['src/a.spec.ts'],
      { 'src/a.spec.ts': { repoPath: 'src/a.spec.ts', ids: ['t1'] } },
    );
    const report = JSON.parse(
      readFileSync(join(repo.root, REPORT), 'utf8'),
    ) as { testFiles: Record<string, { source: unknown }> };
    const spec = report.testFiles['src/a.spec.ts'];
    expect(spec).toBeDefined();
    if (spec) spec.source = 42;
    repo.write(REPORT, JSON.stringify(report));
    setTime(REPORT, headSeconds() + 60);
    const out = run({ min: '0' });
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain(
      'testFiles["src/a.spec.ts"].source is not a string',
    );
  });

  it('rejects a testFiles entry without a tests array or a test without an id', () => {
    for (const testFiles of [
      [],
      { 'a.spec.ts': {} },
      { 'a.spec.ts': { tests: [{}] } },
    ]) {
      expect(() =>
        parseMutationReport(JSON.stringify({ files: {}, testFiles })),
      ).toThrow(/testFiles/);
    }
  });
});
