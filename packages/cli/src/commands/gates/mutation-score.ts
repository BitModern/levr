import { buildCommand } from '@stricli/core';

export const gatesMutationScoreCommand = buildCommand({
  docs: {
    brief: 'Check the mutation score of the code the change touched',
    fullDescription: `Read a Stryker mutation-testing report (its json reporter's output) and
score only the code this change affects, against the merge base. This is
the command a mutation_score gate runs.

The score is Stryker's: (killed + timeout) / (killed + timeout + survived +
no coverage). A timed-out mutant counts as detected; compile-error,
runtime-error and ignored mutants are left out.

The base is, first match wins: --base (empty or 'auto' counts as not given);
the CI provider's PR target branch (e.g. GITHUB_BASE_REF); origin/HEAD.

Scored are every mutant in the files the report mutated that the change
touched, plus, in other files, the mutants a test in a changed test file
runs over (the report's testFiles and coveredBy, which Stryker writes with
coverageAnalysis "perTest"). A change that only strengthens tests therefore
scores the code those tests run. --scope (git pathspecs, relative to the
current directory) restricts the scored files to the paths it names.

Report paths are matched against repository paths: an absolute path is made
relative to the repository root, a relative one is resolved against
--report-root, itself relative to the repository root (e.g. apps/backender
when Stryker ran from that app). --report is relative to the current
directory.

The report must describe the current code. It is refused as stale when it
is older than HEAD's committer time or than any changed file, or when the
report's copy of a scored file or of a changed test differs from the file
on disk, or when it still lists a file the change deleted or renamed: run Stryker right
before this command. Changed source files the
report neither mutated nor ran are named in the output.

Exit code 0 when the score is at or above --min; 1 below it, printing every
surviving and uncovered mutant; 2 for a usage error (--min and --report have
no default), no merge base, a missing, malformed or stale report, nothing
to score (no changed mutated file and no changed test covering one), zero
valid mutants in the scored files, or a crash.

Examples:
  levr gates mutation-score --report apps/backender/reports/mutation/mutation.json --report-root apps/backender --min 70
  levr gates mutation-score --report reports/mutation/mutation.json --min 60 --scope src/parsers --base origin/main`,
  },
  parameters: {
    flags: {
      report: {
        kind: 'parsed',
        parse: String,
        brief: 'Stryker mutation-testing report JSON to read',
        placeholder: 'file',
        optional: true,
      },
      min: {
        kind: 'parsed',
        parse: String,
        brief: 'Minimum mutation score in percent (required, no default)',
        placeholder: 'percent',
        optional: true,
      },
      base: {
        kind: 'parsed',
        parse: String,
        brief: "Base ref to diff against; empty or 'auto' means auto-detect",
        placeholder: 'ref',
        default: '',
      },
      scope: {
        kind: 'parsed',
        parse: String,
        brief: 'Only score files under this path (repeatable)',
        placeholder: 'path',
        variadic: true,
        optional: true,
      },
      'report-root': {
        kind: 'parsed',
        parse: String,
        brief:
          'Directory, relative to the repository root, that relative report paths are resolved against',
        placeholder: 'dir',
        default: '.',
      },
    },
  },
  loader: async () => {
    const { gatesMutationScoreHandler } = await import(
      './mutationScoreHandler.js'
    );
    return gatesMutationScoreHandler;
  },
});
