/**
 * [issue:internal] The deployed gates a bindings import makes able to run
 * (`now_configured`) or stops (`no_longer_configured`), as `#` comment
 * lines after the import's row lines. `levr gates bindings import|add|set`
 * and `levr gates setup` print them; both lists empty prints nothing, an
 * impact the server could not work out (`impact_unavailable_reason`)
 * prints one line saying so, and a reply with neither the lists nor a
 * reason (a server that predates them) prints one line saying the impact
 * was not reported: never nothing.
 */
import type { GateConfigImportResultDto } from '@levr-one/sdk';

import { safeText } from '../../utils/safe-text.js';

/** One list as the import result carries it (the SDK's own type). */
export type ConfiguredChangeList = NonNullable<
  GateConfigImportResultDto['now_configured']
>;

export type ConfiguredChanges = Partial<
  Pick<
    GateConfigImportResultDto,
    | 'dry_run'
    | 'now_configured'
    | 'no_longer_configured'
    | 'impact_unavailable_reason'
  >
>;

const gates = (n: number) => `${n} gate${n === 1 ? '' : 's'}`;

const issues = (n: number) => `${n} more issue${n === 1 ? '' : 's'}`;

/**
 * `#   internal  <gate name>` per gate, then "... and N more issues". Server
 * text is printed through `safeText`: a gate name any member can author
 * must never carry a terminal control sequence.
 */
function listLines(list: ConfiguredChangeList): string[] {
  const rows = list.issues.map((issue) => ({
    id: safeText(issue.identifier),
    names: issue.gates.map((g) => safeText(g.name)),
  }));
  const width = Math.max(...rows.map((r) => r.id.length));
  const lines = rows.flatMap((r) =>
    r.names.map((name) => `#   ${r.id.padEnd(width)}  ${name}`),
  );
  if (list.issues_truncated > 0) {
    lines.push(`#   ... and ${issues(list.issues_truncated)}`);
  }
  return lines;
}

export function configuredChangeLines(result: ConfiguredChanges): string[] {
  const would = result.dry_run === true;
  if (result.impact_unavailable_reason) {
    return [
      `# Could not tell which deployed gates ${would ? 'this would make able to run, or stop' : 'this made able to run, or stopped'}: ${safeText(result.impact_unavailable_reason)}`,
    ];
  }
  // A server that predates the impact lists sends neither them nor a
  // reason: that is "not reported", never "no gate affected".
  if (!result.now_configured || !result.no_longer_configured) {
    return [
      `# The server did not report which deployed gates this ${would ? 'would make able to run, or stop' : 'made able to run, or stopped'}.`,
    ];
  }
  const out: string[] = [];
  const { now_configured: now, no_longer_configured: gone } = result;
  if (now.total_gates > 0) {
    const one = now.total_gates === 1;
    out.push(
      would
        ? `# ${gates(now.total_gates)} would be able to run (${one ? 'it is' : 'they are'} unconfigured now):`
        : `# ${gates(now.total_gates)} can now run (${one ? 'it was' : 'they were'} unconfigured):`,
    );
    out.push(...listLines(now));
    // `levr gates run` takes one issue: one command per listed issue, each
    // on its own line (never chained: `levr gates run` exits 1 when a gate
    // fails, so `&&` would stop at the first such issue). Issues past the
    // cap are named nowhere, so the line says how many it leaves out.
    if (!would && now.issues.length > 0) {
      out.push(`# Run ${one ? 'it' : 'them'}, one command per issue:`);
      for (const i of now.issues) {
        out.push(`#   levr gates run ${safeText(i.identifier)}`);
      }
      if (now.issues_truncated > 0) {
        out.push(
          `#   (and the ${issues(now.issues_truncated)} not listed: \`levr gates run <issue>\` for each)`,
        );
      }
    }
  }
  if (gone.total_gates > 0) {
    out.push(
      would
        ? `# ${gates(gone.total_gates)} would no longer run (no binding would supply ${gone.total_gates === 1 ? 'its' : 'their'} command):`
        : `# ${gates(gone.total_gates)} can no longer run (no binding supplies ${gone.total_gates === 1 ? 'its' : 'their'} command now):`,
    );
    out.push(...listLines(gone));
  }
  return out;
}
