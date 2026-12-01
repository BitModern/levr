import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import * as path from 'node:path';

import {
  compareRuleBlock,
  computeRuleContentHash,
  formatRuleBlock,
  formatRuleItemText,
  appendRuleTag,
  formatRuleTag,
  type KnownRuleHash,
  parseRuleTags,
  scanListItems,
  shortRuleHash,
} from '@levr/shared';

import type { LocalContext } from '../../context.js';
import { connect } from '../../utils/connect.js';
import {
  createRulesApi,
  type PlacementReportItem,
  type RemoteRule,
  type RulesApi,
} from './rules-api.js';
import { createRulesGitAtRoot, type RulesGit } from './rules-git.js';

/**
 * `levr rules write RULE-n --file <path>` (internal D9.4): insert or update
 * one tagged list item from the rule as Levr holds it.
 *
 * Safety rules, in order:
 *   - `--publish` is refused before anything else (round 4 F-002): the
 *     writer never records a placement, because the text it just wrote is
 *     not committed. Commit the write, then run `levr rules check --publish`
 *     on the default branch, whose HEAD and clean-tree guards make it the
 *     only path that records one;
 *   - a file that is not `.md`, or that lies outside the repository, is
 *     refused: `levr rules check` scans only the repository's tracked `.md`
 *     files, so a placement anywhere else could never be checked (round 4
 *     F-065, F-118);
 *   - a file that cannot be read is refused, and nothing is written;
 *   - a file whose tags are malformed is refused, and nothing is written;
 *   - a block that is `conflict`, `edited` or `orphaned` is never written
 *     (the file is left byte-identical): only `stale_version` blocks,
 *     `suspended` blocks without the marker, and new blocks are written;
 *   - only that one item changes: the text after its list marker and before
 *     its tag; on a converged block only the tag changes and the text stays
 *     byte-identical;
 *   - a rule `suspended` in Levr (D3.4, R3 C2): its item text is replaced by
 *     the fixed one-line notice `Suspended in Levr: RULE-n vN; do not
 *     apply.` and its tag gains the `suspended` marker while keeping its key,
 *     version and OLD hash, so Claude does not follow a suspended rule it
 *     loads from the file. A block that already carries the marker is left
 *     alone. Once the rule is active again the marked block reads
 *     `stale_version` and is rewritten from the rule's current title, body,
 *     version and hash, which clears the marker;
 *   - the file is replaced atomically (a temporary file renamed over it),
 *     so a failed write leaves it intact (round 4 F-172), and the placement
 *     to publish is printed only after the write succeeded.
 */
export interface WriteFlags {
  file: string;
  publish: boolean;
  section?: string;
  /** Add `## <section>` at the end of the file when it has no such heading. */
  'create-section'?: boolean;
  /** Overwrite an edited or conflicting block with Levr's current text. */
  force?: boolean;
  'workspace-id'?: string;
}

export interface WriteDeps {
  cwd: string;
  env: NodeJS.ProcessEnv;
  git: RulesGit;
  readFile(absPath: string): Promise<string>;
  writeFile(absPath: string, text: string): Promise<void>;
  connect(): Promise<RulesApi | null>;
  hash(title: string, body: string): string;
}

export interface WriteOutcome {
  exitCode: 0 | 1 | 2;
  stdout: string;
  stderr: string;
}

const WRITABLE_STATUSES = new Set(['active', 'proposed']);

function refuse(message: string, exitCode: 1 | 2 = 1): WriteOutcome {
  return {
    exitCode,
    stdout: '',
    stderr: `rules write: ${message}; the file was not changed\n`,
  };
}

/** An ATX heading line: its 0-based index, level and text. */
interface Heading {
  index: number;
  level: number;
  text: string;
}

/**
 * The ATX headings of `lines`, outside fenced code: a `# comment` line in a
 * fenced shell block is code, not a heading (round 3 F-210).
 */
function headingsOf(lines: string[]): Heading[] {
  const headings: Heading[] = [];
  let fence: string | null = null;
  lines.forEach((raw, index) => {
    const line = raw.replace(/\r$/, '');
    if (fence) {
      const close = new RegExp(
        `^ {0,3}${fence[0] === '`' ? '`' : '~'}{${fence.length},}\\s*$`,
      );
      if (close.test(line)) fence = null;
      return;
    }
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (open) {
      fence = open[1] as string;
      return;
    }
    const heading = /^ {0,3}(#{1,6})(?:\s+(.*?))?\s*$/.exec(line);
    if (heading) {
      headings.push({
        index,
        level: (heading[1] as string).length,
        text: (heading[2] ?? '').replace(/\s+#+$/, '').trim(),
      });
    }
  });
  return headings;
}

/** At most this many headings are listed when none is close. */
const MAX_LISTED_HEADINGS = 8;

/**
 * Why --section matched nothing, for the refusal: the headings that are
 * close (a case or punctuation difference, or one name containing the
 * other), else the file's headings, then how to add a new one.
 */
export function headingHint(text: string, section: string): string {
  const want = normaliseHeading(section.replace(/^#+\s*/, ''));
  const headings = headingsOf(text.split('\n')).map((hd) => hd.text);
  const close = headings.filter((h) => {
    const have = normaliseHeading(h);
    return (
      want !== '' &&
      have !== '' &&
      (have === want || have.includes(want) || want.includes(have))
    );
  });
  const quote = (h: string) => `"${h}"`;
  const create = '; or pass --create-section to add it';
  if (close.length > 0) {
    return `; did you mean ${close.map(quote).join(' or ')}?${create.replace('; or', ' Or')}`;
  }
  if (headings.length === 0) return `; the file has no headings${create}`;
  const listed = headings.slice(0, MAX_LISTED_HEADINGS).map(quote).join(', ');
  const more =
    headings.length > MAX_LISTED_HEADINGS
      ? ` and ${headings.length - MAX_LISTED_HEADINGS} more`
      : '';
  return `; its headings are ${listed}${more}${create}`;
}

function normaliseHeading(h: string): string {
  return h
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Where a new block goes: after the last top-level item of `section`, or at
 * the end. The section runs from its heading to the next heading of the same
 * or a higher level (its subsections are part of it), and headings inside
 * fenced code are not headings (round 3 F-210).
 */
function insertBlock(
  text: string,
  block: string,
  section?: string,
  createSection = false,
): string | null {
  if (section) {
    const lines = text.split('\n');
    const name = section.trim().replace(/^#+\s*/, '');
    const want = name.toLowerCase();
    const headings = headingsOf(lines);
    const at = headings.findIndex((hd) => hd.text.toLowerCase() === want);
    const heading = headings[at];
    if (!heading) {
      if (!createSection || name === '') return null;
      // --create-section: a new level-2 heading at the end, holding the block.
      const trimmed = text.replace(/\n*$/, '');
      const head = `## ${name}\n\n${block}\n`;
      return trimmed ? `${trimmed}\n\n${head}` : head;
    }
    const headingIndex = heading.index;
    const headingLine = headingIndex + 1;
    const after = headings
      .slice(at + 1)
      .find((hd) => hd.level <= heading.level);
    const nextHeading = after ? after.index + 1 : lines.length + 1;
    const items = scanListItems(text).filter(
      (it) =>
        it.line > headingLine && it.line < nextHeading && it.indent === '',
    );
    const last = items[items.length - 1];
    if (last) {
      return `${text.slice(0, last.end)}\n${block}${text.slice(last.end)}`;
    }
    const headingEnd = lines.slice(0, headingIndex + 1).join('\n').length;
    return `${text.slice(0, headingEnd)}\n\n${block}\n${text.slice(headingEnd)}`;
  }
  const trimmed = text.replace(/\n*$/, '');
  return trimmed ? `${trimmed}\n\n${block}\n` : `${block}\n`;
}

/**
 * The fixed one-line notice a suspended rule's item text is replaced by
 * (D3.4). The state lives in the tag's `suspended` marker, never in this
 * text: the checker skips the grammar for a marked block and never reads it.
 */
export function suspensionNotice(key: string, version: number): string {
  return `Suspended in Levr: ${key} v${version}; do not apply.`;
}

/** A rule whose content hash was checked present (round 4 F-194). */
type HashedRule = RemoteRule & { content_hash: string };

function toFormattable(rule: HashedRule, key: string, evidence: string | null) {
  return {
    key,
    version: rule.version,
    content_hash: rule.content_hash,
    title: rule.title,
    body: rule.body,
    evidence,
  };
}

/** The whole command minus process I/O, so tests can drive it. */
export async function executeWrite(
  keyArg: string,
  flags: WriteFlags,
  deps: WriteDeps,
): Promise<WriteOutcome> {
  const key = keyArg.trim().toUpperCase();
  if (!/^RULE-\d+$/.test(key))
    return refuse(`"${keyArg}" is not a RULE-n key`, 2);

  if (flags.publish) {
    return refuse(
      '--publish records a placement only for committed files; commit the write, then run `levr rules check --publish` on the default branch',
      2,
    );
  }
  if (flags['create-section'] && !flags.section?.trim()) {
    return refuse('--create-section needs --section <heading>', 2);
  }
  if (!flags.file.toLowerCase().endsWith('.md')) {
    return refuse(
      `${flags.file} is not an md file; levr rules check scans only tracked .md files`,
    );
  }

  const abs = path.resolve(deps.cwd, flags.file);
  // The placement path is repo-relative, never the raw --file (round 4
  // F-118): `..` or `../x` leaves the repository.
  const root = deps.git.root();
  if (!root) return refuse('not inside a git repository', 2);
  const rel = path.relative(root, abs);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return refuse(`${flags.file} is outside the repository`);
  }
  const filePath = rel.split(path.sep).join('/');
  let text: string;
  try {
    text = await deps.readFile(abs);
  } catch (error) {
    return refuse(
      `cannot read ${flags.file}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const scan = parseRuleTags(text);
  if (scan.malformed.length > 0) {
    const first = scan.malformed[0];
    return refuse(
      `${flags.file} has ${scan.malformed.length} malformed rule tag(s) (line ${first?.line}: ${first?.reason})`,
    );
  }

  const api = await deps.connect();
  if (!api) return refuse('could not connect to Levr', 2);
  let remote: RemoteRule | null;
  try {
    remote = await api.getRuleByKey(key);
  } catch (error) {
    return refuse(error instanceof Error ? error.message : String(error), 2);
  }
  if (!remote)
    return refuse(`unknown_key: ${key} is not a rule in this workspace`);
  if (!remote.content_hash)
    return refuse(`${key} has no content hash in Levr`, 2);
  const rule: HashedRule = { ...remote, content_hash: remote.content_hash };

  const block = scan.blocks.find((b) => b.key === key);
  let next: string;
  let action: string;
  let placementStatus: PlacementReportItem['status'] = 'in_sync';
  let placementVersion = rule.version;
  let placementHash = shortRuleHash(rule.content_hash);
  if (block) {
    // Every content hash Levr knows for the rule (PR #4858 manual test): a
    // block whose text was filed as a pending version is left alone while it
    // waits and reverted once it is rejected; one merely behind is updated.
    let known: KnownRuleHash[] | null;
    try {
      known = await api.knownHashes(rule.id);
    } catch (error) {
      return refuse(error instanceof Error ? error.message : String(error), 2);
    }
    let result = compareRuleBlock(
      {
        tagVersion: block.version,
        tagHash: block.tagHash,
        fileHash:
          block.title === null || block.body === null
            ? null
            : deps.hash(block.title, block.body),
        suspended: block.suspended,
      },
      { ...rule, known: known ?? undefined },
    );
    // --force: Levr wins. Only an edited or conflicting block, which is
    // otherwise never written; the local text is replaced.
    const forced =
      flags.force === true &&
      (result.status === 'edited' || result.status === 'conflict');
    if (forced) result = { status: result.status, action: 'rewrite' };
    const filed = (known ?? []).find(
      (k) =>
        k.state !== 'accepted' &&
        shortRuleHash(k.hash) === shortRuleHash(block.tagHash),
    );
    const filedRef =
      filed && filed.state !== 'accepted' && filed.decision_identifier
        ? ` ${filed.decision_identifier}`
        : '';
    if (result.action === 'none') {
      const why =
        result.status === 'pending'
          ? `; its text waits for a person as pending version${filedRef}, nothing to write`
          : '; nothing to write';
      return {
        exitCode: 0,
        stdout: `${result.status} ${flags.file}:${block.item.line} ${key} v${rule.version}${why}\n`,
        stderr: '',
      };
    }
    // Tagged child items inside the replaced range are their own blocks:
    // kept verbatim, between the new text and the tag (round 3 F-212).
    const continuation = ' '.repeat(block.item.contentIndent);
    const nested = block.nestedBlocks
      .map((n) => text.slice(n.start, n.end))
      .join('\n');
    const withNested = (itemText: string) =>
      nested ? `${itemText}\n${nested}` : itemText;
    if (result.status === 'suspended' && result.action === 'rewrite') {
      // Suspended in Levr (D3.4): the notice replaces the text; the tag keeps
      // the key, the file's version and its OLD hash and gains the marker.
      // The evidence suffix stays after the notice, so a restore writes it
      // back (round 3 F-033).
      const tag = formatRuleTag({
        key,
        version: block.version,
        hash: block.tagHash,
        suspended: true,
      });
      const notice = suspensionNotice(key, block.version);
      const noticeText = block.evidence
        ? `${notice} ${block.evidence}`
        : notice;
      next = `${text.slice(0, block.textStart)}${appendRuleTag(withNested(noticeText), tag, continuation)}${text.slice(block.tagEnd)}`;
      action = 'suspended';
      placementStatus = 'suspended';
      placementVersion = block.version;
      placementHash = shortRuleHash(block.tagHash);
    } else if (result.action === 'refresh_tag') {
      // Converged (R3, C5): only the tag changes, the text stays byte-identical.
      const tag = formatRuleTag({
        key,
        version: rule.version,
        hash: rule.content_hash,
      });
      next = text.slice(0, block.tagStart) + tag + text.slice(block.tagEnd);
      action = 'tag refreshed';
    } else if (result.action === 'rewrite') {
      // Continuation lines at the item's content column (internal).
      const itemText = formatRuleItemText(
        toFormattable(rule, key, block.evidence),
        continuation,
      );
      const tag = formatRuleTag({
        key,
        version: rule.version,
        hash: rule.content_hash,
      });
      next = `${text.slice(0, block.textStart)}${appendRuleTag(withNested(itemText), tag, continuation)}${text.slice(block.tagEnd)}`;
      action =
        result.status === 'rejected_version'
          ? `reverted to Levr's v${rule.version} (the filed version${filedRef} was rejected${filed && filed.state === 'rejected' && filed.reason ? `: ${filed.reason}` : ''})`
          : forced
            ? `overwritten with Levr's v${rule.version} (--force)`
            : 'rewritten';
    } else {
      // conflict, edited, orphaned: never written, unless --force.
      const remedy =
        result.status === 'edited'
          ? " (run `levr rules check --propose` to file it as a pending version, or pass --force to take Levr's text)"
          : result.status === 'conflict'
            ? " (both the file and Levr changed: run `levr rules check --propose` to file the file's text against Levr's current version, or pass --force to take Levr's text)"
            : '';
      return refuse(
        `${key} at ${flags.file}:${block.item.line} is ${result.status}${remedy}`,
      );
    }
  } else {
    if (!WRITABLE_STATUSES.has(rule.status)) {
      return refuse(
        `${key} is ${rule.status} in Levr; only an active or proposed rule is written`,
      );
    }
    const inserted = insertBlock(
      text,
      formatRuleBlock(toFormattable(rule, key, null)),
      flags.section,
      flags['create-section'] === true,
    );
    if (inserted === null)
      return refuse(
        `no heading "${flags.section}" in ${flags.file}${headingHint(text, flags.section ?? '')}`,
      );
    next = inserted;
    action = 'inserted';
  }

  // Re-read what is about to be written (internal): the file must still
  // parse, with the item for this key exactly as just formatted: its
  // version, its marker, the hash in its tag, and (for a rule's text) the
  // hash of the title and body it parses back to, so a body the parser
  // would read differently (a trailing evidence link, round 3 F-211) is
  // never written. A block the checker would call malformed is never
  // written.
  const reread = parseRuleTags(next);
  const written = reread.blocks.find((b) => b.key === key);
  // Every other rule block of the file survives too (a nested tagged
  // bullet inside the rewritten item is its own block, internal), and no
  // block appears that was not there (a body that formats as its own
  // tagged bullet).
  const kept = new Set(reread.blocks.map((b) => b.key));
  const before = new Set(scan.blocks.map((b) => b.key));
  const lost = scan.blocks.filter((b) => !kept.has(b.key)).map((b) => b.key);
  const added = reread.blocks
    .map((b) => b.key)
    .filter((k) => k !== key && !before.has(k));
  const wantSuspended = placementStatus === 'suspended';
  const mismatch = !written
    ? `${key} would not parse back`
    : written.version !== placementVersion ||
        written.suspended !== wantSuspended ||
        written.tagHash !== placementHash
      ? `${key} would not parse back with the tag just written`
      : !wantSuspended &&
          (written.title === null ||
            written.body === null ||
            shortRuleHash(deps.hash(written.title, written.body)) !==
              placementHash)
        ? `${key} would parse back to text whose hash is not the one in its tag`
        : null;
  // The first reason the rewrite would not parse cleanly, or null.
  const why =
    reread.malformed[0]?.reason ??
    (lost.length > 0
      ? `${lost.join(', ')} would be lost`
      : added.length > 0
        ? `${added.join(', ')} would appear`
        : mismatch);
  if (why !== null) {
    return refuse(
      `the rewritten ${flags.file} would not parse cleanly (${why})`,
      2,
    );
  }

  try {
    await deps.writeFile(abs, next);
  } catch (error) {
    return refuse(
      `writing ${flags.file} failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  // Only now, after the write succeeded, is the placement to publish
  // printed. It is never published from here (round 4 F-002).
  const stdout =
    `${action} ${flags.file} ${key} v${placementVersion}\n` +
    `placement to publish from the default branch: ${filePath} ${key} v${placementVersion} ${placementHash} ` +
    '(commit, then run `levr rules check --publish` there)\n';
  return { exitCode: 0, stdout, stderr: '' };
}

/**
 * Replace `p` with `text` atomically (round 4 F-172): write a temporary file
 * beside it and rename it over the original, so a failed or interrupted
 * write never leaves the original truncated.
 */
export async function writeFileAtomic(p: string, text: string): Promise<void> {
  const tmp = `${p}.levr-${process.pid}.tmp`;
  try {
    await writeFile(tmp, text, 'utf-8');
    await rename(tmp, p);
  } catch (error) {
    await unlink(tmp).catch(() => undefined);
    throw error;
  }
}

export async function rulesWriteHandler(
  this: LocalContext,
  flags: WriteFlags,
  key: string,
): Promise<void> {
  const cwd = this.process.cwd();
  const result = await executeWrite(key, flags, {
    cwd,
    env: this.process.env,
    // Every git command runs at the repository root (internal).
    git: createRulesGitAtRoot(cwd),
    readFile: (p) => readFile(p, 'utf-8'),
    writeFile: writeFileAtomic,
    connect: async () =>
      (await connect(this, flags['workspace-id'])) ? createRulesApi() : null,
    // The root barrel's crypto-free hash (DEC-5110), byte-identical to the
    // server's and bundleable into the published CLI (D8.4).
    hash: computeRuleContentHash,
  });
  if (result.stdout) this.process.stdout.write(result.stdout);
  if (result.stderr) this.process.stderr.write(result.stderr);
  this.process.exitCode = result.exitCode;
}
