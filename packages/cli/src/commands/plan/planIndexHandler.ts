/**
 * internal (plan internal D5.9, D5.12) — `levr plan index <dir> [--check]`.
 *
 * Regenerates a plan bundle's OKF index files (`index.md`,
 * `deliverables/index.md`) from D6's `renderPlanIndex`. `--check` writes
 * nothing and exits 1 when either file on disk differs from the rendering,
 * or when a deliverable's `x-levr-issue` differs from its gate file's
 * `issue` (review R1 C27): the drift check the Tactician runs before review.
 * A deliverable whose `x-levr-gates` file is missing, or whose gate file has
 * no `issue` while `x-levr-issue` is declared, is drift too (review F-081).
 *
 * Output containment (review R2 C10) is checked on the filesystem before
 * anything is rendered or written: each output's parent directory and, when
 * it exists, the output itself must resolve (realpath) inside the bundle's
 * real root. A symlinked `deliverables/` or an `index.md` linking out of the
 * bundle is refused and nothing is written. Writes go to a temp file in the
 * verified directory and are renamed into place.
 */
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import path from 'node:path';

import { parseGateFile } from '@levr/shared/gate-files';
import {
  listBundleDeliverables,
  renderPlanIndex,
  type BundleDeliverable,
  type PlanIndex,
} from '@levr/shared/gate-files/plan-bundle';

import type { LocalContext } from '../../context.js';
import { writeFileAtomic } from '../gates/gate-file-io.js';

export interface PlanIndexFlags {
  check: boolean;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function exists(p: string): boolean {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

interface Output {
  /** Bundle-relative POSIX path, for messages. */
  rel: string;
  /** The verified directory the file is written in (a real path), or null when it does not exist yet. */
  dirReal: string | null;
  /** The lexical directory, created when `dirReal` is null. */
  dir: string;
  name: string;
}

/**
 * Check one output against the bundle's real root. Returns the output, or
 * a refusal message.
 */
function containOutput(bundleReal: string, rel: string): Output | string {
  const lexical = path.join(bundleReal, ...rel.split('/'));
  const dir = path.dirname(lexical);
  const name = path.basename(lexical);
  let dirReal: string | null = null;
  if (exists(dir)) {
    try {
      dirReal = realpathSync(dir);
    } catch {
      return `${path.dirname(rel)}/ is a dangling symlink and is refused`;
    }
    if (!isInside(bundleReal, dirReal)) {
      return `${path.dirname(rel)}/ resolves to ${dirReal}, outside the plan bundle ${bundleReal}; nothing was written`;
    }
    if (!statSync(dirReal).isDirectory()) {
      return `${path.dirname(rel)} is not a directory`;
    }
    const target = path.join(dirReal, name);
    if (exists(target)) {
      let targetReal: string;
      try {
        targetReal = realpathSync(target);
      } catch {
        return `${rel} is a dangling symlink and is refused`;
      }
      if (!isInside(bundleReal, targetReal)) {
        return `${rel} resolves to ${targetReal}, outside the plan bundle ${bundleReal}; nothing was written`;
      }
      if (!statSync(targetReal).isFile()) {
        return `${rel} is not a regular file`;
      }
    }
  }
  return { rel, dirReal, dir, name };
}

function readIfPresent(file: string): string | null {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

export function planIndex(
  this: LocalContext,
  flags: PlanIndexFlags,
  dir: string,
): void {
  const out = (s: string) => this.process.stdout.write(`${s}\n`);
  const err = (s: string) => this.process.stderr.write(`${s}\n`);
  const fail = (s: string) => {
    err(`error ${s}`);
    this.process.exitCode = 1;
  };

  let bundleReal: string;
  try {
    bundleReal = realpathSync(dir);
    if (!statSync(bundleReal).isDirectory()) throw new Error('not a directory');
  } catch (error) {
    fail(`${dir} is not a plan bundle directory (${errorMessage(error)})`);
    return;
  }

  const outputs: Output[] = [];
  for (const rel of ['index.md', 'deliverables/index.md']) {
    const contained = containOutput(bundleReal, rel);
    if (typeof contained === 'string') {
      fail(contained);
      return;
    }
    outputs.push(contained);
  }

  runIndex.call(this, flags, bundleReal, outputs, { out, err, fail });
}

interface Io {
  out: (s: string) => void;
  err: (s: string) => void;
  fail: (s: string) => void;
}

function runIndex(
  this: LocalContext,
  flags: PlanIndexFlags,
  bundleReal: string,
  outputs: Output[],
  io: Io,
): void {
  let rendered: PlanIndex;
  let deliverables: BundleDeliverable[];
  try {
    rendered = renderPlanIndex(bundleReal);
    deliverables = listBundleDeliverables(bundleReal);
  } catch (error) {
    io.fail(errorMessage(error));
    return;
  }
  for (const w of rendered.warnings) io.err(`warning ${w}`);
  const texts = [rendered.root, rendered.deliverables];

  if (flags.check) {
    let drift = false;
    outputs.forEach((o, i) => {
      const onDisk = o.dirReal
        ? readIfPresent(path.join(o.dirReal, o.name))
        : null;
      if (onDisk === null) {
        drift = true;
        io.err(`${o.rel} is missing; run levr plan index`);
      } else if (onDisk !== texts[i]) {
        drift = true;
        io.err(`${o.rel} is stale; run levr plan index`);
      }
    });
    for (const d of deliverables) {
      const declared = d.frontmatter['x-levr-issue'];
      if (d.gateFile === null) continue;
      if (!d.gateFile.exists) {
        // A deliverable naming a gate file that is not there is drift, not
        // "up to date" (review F-081): fail closed.
        drift = true;
        io.err(
          `${d.id}: x-levr-gates in ${d.relativePath} names ${d.gateFile.path}, which does not exist`,
        );
        continue;
      }
      if (declared === undefined) continue;
      const gateText = readIfPresent(d.gateFile.path);
      if (gateText === null) {
        drift = true;
        io.err(`${d.id}: its gate file ${d.gateFile.path} cannot be read`);
        continue;
      }
      const parsed = parseGateFile(gateText);
      if (!parsed.ok) {
        drift = true;
        for (const e of parsed.errors)
          io.err(`${d.gateFile.path}:${e.line}:${e.column} ${e.message}`);
        continue;
      }
      const fileIssue = parsed.file.issue;
      if (fileIssue === undefined) {
        // x-levr-issue is declared but the gate file was never bound to it.
        drift = true;
        io.err(
          `${d.id}: ${path.basename(d.gateFile.path)} has no issue while ${d.relativePath} declares x-levr-issue ${declared}; run levr gates set-issue`,
        );
      } else if (fileIssue !== declared) {
        drift = true;
        io.err(
          `${d.id}: x-levr-issue ${declared} in ${d.relativePath} differs from issue ${fileIssue} in ${path.basename(d.gateFile.path)}`,
        );
      }
    }
    if (drift) {
      this.process.exitCode = 1;
      return;
    }
    io.out('plan index is up to date');
    this.process.exitCode = 0;
    return;
  }

  for (const [i, o] of outputs.entries()) {
    const text = texts[i] ?? '';
    let dirReal = o.dirReal;
    try {
      if (dirReal === null) {
        // The directory is created inside the bundle's real root, then
        // checked again before the write.
        mkdirSync(o.dir);
        dirReal = realpathSync(o.dir);
        if (!isInside(bundleReal, dirReal)) {
          io.fail(`${o.rel}: its directory resolves outside the plan bundle`);
          return;
        }
      }
      const target = path.join(dirReal, o.name);
      if (readIfPresent(target) === text) {
        io.out(`${o.rel} unchanged`);
        continue;
      }
      writeFileAtomic(target, text);
      io.out(`wrote ${o.rel}`);
    } catch (error) {
      io.fail(`${o.rel}: not written (${errorMessage(error)})`);
      return;
    }
  }
  this.process.exitCode = 0;
}
