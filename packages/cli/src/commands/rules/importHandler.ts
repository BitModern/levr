import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmod,
  readFile,
  realpath,
  rename,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import * as path from 'node:path';

import { client } from '@levr-one/sdk';
import {
  appendRuleTag,
  computeRuleContentHash,
  formatRuleBlock,
  formatRuleTag,
  parseRuleTags,
  readUntaggedRule,
  scanListItems,
  shortRuleHash,
  type ListItem,
} from '@levr/shared';

import type { LocalContext } from '../../context.js';
import { connect } from '../../utils/connect.js';
import { RULES_ROUTES, type RemoteRule } from './rules-api.js';
import { createRulesGitAtRoot, type RulesGit } from './rules-git.js';
import { sectionName, sectionRange } from './section-range.js';

/**
 * `levr rules import --file CLAUDE.md --section "Lessons Learned"`
 * (internal D7.1, D7.4): bring a section's lesson bullets under rules.
 *
 * For each top-level bullet of the section that has a bold title and no rule
 * tag yet, the import:
 *
 *   1. resolves EVIDENCE, and only from what is written down:
 *      - the bullet's link to a `docs/dev/lessons-learned.md#<anchor>` that
 *        the lessons doc really holds (`<a id="<anchor>">`), plus every ENG
 *        id in that anchor's section of the doc;
 *      - else the commit that introduced the bullet's bold title to the file
 *        (`git log -S<title> --reverse -- <file>`);
 *      - else nothing: the bullet is SKIPPED and reported as
 *        `skipped_no_evidence`. No proposal is made and no tag is written;
 *        a reference is never invented.
 *   2. PROPOSES a `convention` rule through the `manage_rules` tool's
 *      `propose` action (the server's one propose path: binding, evidence,
 *      dedup and the wrapping `rule_change` decision awaiting a person;
 *      the generated REST create refuses client writes to rules), then
 *      reads the new rule's RULE-n, version and content hash back. It never activates one:
 *      activation is a person's act. Its title and body are the bullet's,
 *      read with D9's block grammar (`parseRuleTags`, which runs
 *      `parseRuleBlock`), so the rule's `content_hash` is the hash the tag
 *      carries. The binding is `{ agent: any, repo: <origin> (and its
 *      repository_id when given), paths: any }`.
 *   3. TAGS the bullet: one inline `levr:rule` comment at the end of its last
 *      line (D9.1, `appendRuleTag`), with the rule's key, version and hash.
 *
 * The import records no placement and has no flag to: placements are
 * recorded by the default-branch run of `levr rules check` after the tags
 * are committed.
 *
 * Fail closed:
 *   - a file that cannot be read, or whose existing tags are malformed, is
 *     refused before anything is proposed: the file is left byte-identical;
 *   - a bullet whose proposal fails is left untouched and named in the
 *     report; the others still get their tags;
 *   - the new text is re-parsed before it is written: every new tag must
 *     parse as its rule's block with the rule's hash, no tag may be
 *     malformed, and the text with the tags stripped must equal the file as
 *     read. Otherwise nothing is written;
 *   - the file is re-read just before it is written: a file that changed
 *     while the proposals were made is refused, never overwritten;
 *   - a refusal after rules were proposed names those RULE-n keys: they
 *     exist in Levr untagged, and a re-run adopts them;
 *   - a duplicate is adopted only when the existing rule is live, holds this
 *     bullet's content and is a convention with the binding the import
 *     proposes; two bullets never get the same RULE-n;
 *   - a git failure while looking for evidence is a failure of that bullet,
 *     never "no evidence";
 *   - the file is replaced atomically, so a failed write leaves it intact;
 *   - the exit code is non-zero when any bullet failed.
 *
 * A re-run creates no duplicate: a tagged bullet is skipped
 * (`already_tagged`), and a proposal the server refuses as a duplicate of a
 * rule whose content hash is this bullet's (a run that stopped after
 * proposing, before writing) adopts that rule's key instead of proposing
 * again.
 */
export interface ImportFlags {
  file: string;
  section: string;
  /** owner/name the rules bind to (default: the origin remote). */
  repo?: string;
  /** The repository's id in Levr, bound with the name when given. */
  'repository-id'?: string;
  /** Resolve and report, propose and write nothing. */
  'dry-run'?: boolean;
  json?: boolean;
  'workspace-id'?: string;
}

/** The proposal the import sends (manage_rules, action propose). */
export interface ImportProposal {
  kind: 'convention';
  title: string;
  body: string;
  scope: {
    agent: { any: true };
    repo: { value: string; repository_id: string | null };
    paths: { any: true };
  };
  evidence: EvidenceItem[];
}

export interface EvidenceItem {
  kind: string;
  ref: string;
  note?: string;
}

/** A proposed (or adopted) rule, as the tag needs it. */
export interface ImportedRule {
  id: string;
  identifier: string;
  version: number;
  content_hash: string;
}

/** The server refused a proposal; `duplicate_of` names the rule it repeats. */
export class ImportProposalError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
    readonly duplicate_of: { id: string } | null = null,
  ) {
    super(message);
    this.name = 'ImportProposalError';
  }
}

/** A rule as the import reads it: with its kind and binding (internal). */
export interface ImportRemoteRule extends RemoteRule {
  kind: string;
  scope: unknown;
}

/** The Levr calls the import makes: a proposal and a rule read, nothing else. */
export interface ImportApi {
  propose(proposal: ImportProposal): Promise<ImportedRule>;
  getRuleById(id: string): Promise<ImportRemoteRule | null>;
}

/** Git could not answer (timeout, buffer overflow, non-zero exit). */
export class ImportGitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImportGitError';
  }
}

export interface ImportGit {
  root(): string | null;
  repoFullName(): string | null;
  /**
   * The commit that introduced `needle` to `file` (repo-relative): the
   * oldest commit `git log -S` finds. Null when none does. Throws
   * ImportGitError when git failed: a failure is never "no commit"
   * (internal).
   */
  introducingCommit(needle: string, file: string): string | null;
}

export interface ImportDeps {
  cwd: string;
  git: ImportGit;
  readFile(absPath: string): Promise<string>;
  /**
   * Replace the file. `root` is the repository root: a file whose real path
   * leaves it is never written (internal).
   */
  writeFile(absPath: string, text: string, root: string): Promise<void>;
  /**
   * The real path, every symlink resolved; Node's `realpath` by default. The
   * outside-the-repository guard compares real paths (internal).
   */
  realpath?: (absPath: string) => Promise<string>;
  connect(): Promise<ImportApi | null>;
  hash(title: string, body: string): string;
  /** How a tag is appended to an item's text; `appendRuleTag` by default. */
  appendTag?: typeof appendRuleTag;
  /**
   * How the round trip renders a bullet as a rule block; `formatRuleBlock`
   * by default (a seam for the round-trip checks, internal).
   */
  renderBlock?: typeof formatRuleBlock;
}

export interface ImportedBullet {
  line: number;
  title: string;
  key: string;
  version: number;
  hash: string;
  evidence: EvidenceItem[];
  /** `adopted`: the rule already existed with this content (a re-run). */
  how: 'proposed' | 'adopted';
}

export interface ImportReport {
  file: string;
  section: string;
  dry_run: boolean;
  proposed: ImportedBullet[];
  already_tagged: Array<{ line: number; key: string }>;
  skipped_no_evidence: Array<{ line: number; title: string }>;
  /** Bullets with no bold title: not rule blocks, left alone. */
  skipped_not_a_rule: Array<{ line: number; text: string }>;
  failed: Array<{ line: number; title: string; error: string }>;
  /**
   * The file was refused after these rules were proposed or adopted: they
   * exist in Levr with no tag in the file, and a re-run adopts them.
   */
  proposed_untagged: ImportedBullet[];
  /** Dry run: what would be proposed, with its evidence. */
  would_propose: Array<{
    line: number;
    title: string;
    evidence: EvidenceItem[];
  }>;
}

export interface ImportOutcome {
  exitCode: 0 | 1 | 2;
  stdout: string;
  stderr: string;
  report: ImportReport | null;
}

/** The lessons doc the evidence anchors point into, repo-relative. */
export const LESSONS_DOC = 'docs/dev/lessons-learned.md';

/** A read failure because the file does not exist (ENOENT), not any other. */
function isMissingFile(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

/** A link to a lessons-learned anchor, as D9's grammar reads one. */
const LESSONS_LINK =
  /\]\(<?(?:\.{1,2}\/)*docs\/dev\/lessons-learned\.md#([A-Za-z0-9][\w-]*)>?\)/g;
const ENG_ID = /\bENG-\d+\b/g;
/**
 * A tag with the prefix `appendRuleTag` writes before it: one space on the
 * item's last line, or, after a closing fence or a nested list, a newline
 * (two after a list) and the item's content indent (internal).
 */
const ANY_TAG =
  /(?: |\n\n?[ \t]*)<!-- levr:rule RULE-\d+ v\d+ [0-9a-f]{12}(?: suspended)? -->/g;

/** Whether a path relative to the repository root leaves it. */
function outsideRoot(rel: string): boolean {
  return (
    rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)
  );
}

function refuse(message: string, exitCode: 1 | 2 = 1): ImportOutcome {
  return {
    exitCode,
    stdout: '',
    stderr: `rules import: ${message}; the file was not changed\n`,
    report: null,
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The anchors the lessons doc defines, each with its section's ENG ids. */
export function lessonsSections(doc: string): Map<string, string[]> {
  const sections = new Map<string, string[]>();
  const anchors = [...doc.matchAll(/<a id="([A-Za-z0-9][\w-]*)"><\/a>/g)];
  anchors.forEach((m, i) => {
    const anchor = m[1];
    if (!anchor) return;
    const from = m.index;
    const to = anchors[i + 1]?.index ?? doc.length;
    const ids = [...new Set(doc.slice(from, to).match(ENG_ID) ?? [])];
    sections.set(anchor, ids);
  });
  return sections;
}

/**
 * The evidence for one bullet, from the lessons doc or git, or null when it
 * has none. Never invented: an anchor the doc does not define is not
 * evidence, and neither is a link to anything else.
 */
export function resolveEvidence(
  itemText: string,
  title: string,
  lessons: Map<string, string[]>,
  introducingCommit: (needle: string) => string | null,
): EvidenceItem[] | null {
  const anchors = [
    ...new Set([...itemText.matchAll(LESSONS_LINK)].map((m) => m[1] ?? '')),
  ].filter((anchor) => lessons.has(anchor));
  if (anchors.length > 0) {
    const items: EvidenceItem[] = [];
    const ids = new Set<string>();
    for (const anchor of anchors) {
      items.push({
        kind: 'doc',
        ref: `${LESSONS_DOC}#${anchor}`,
        note: 'the lesson this rule records',
      });
      for (const id of lessons.get(anchor) ?? []) ids.add(id);
    }
    for (const id of ids) {
      items.push({
        kind: 'issue',
        ref: id,
        note: `cited by ${LESSONS_DOC}`,
      });
    }
    return items;
  }
  const commit = introducingCommit(title);
  if (commit) {
    return [
      {
        kind: 'commit',
        ref: commit,
        note: 'the commit that introduced this lesson (git log -S)',
      },
    ];
  }
  return null;
}

/** The rule block one untagged bullet reads as (D9 grammar), or why not. */
function readBullet(
  text: string,
  item: ListItem,
): { title: string; body: string } | { reason: string } {
  // One reading with the server's drift-row hash (internal).
  return readUntaggedRule(
    text.slice(item.start, item.textStart),
    text.slice(item.textStart, item.end),
    item.contentIndent,
  );
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** `{ any: true }` and nothing else. */
function isAny(v: unknown): boolean {
  return isRecord(v) && v['any'] === true && Object.keys(v).length === 1;
}

/**
 * Why a stored binding is not the one the import proposes, or null when it
 * is: any agent, any path, and the same repository (its name compared
 * case-insensitively, its Levr id exactly, absent read as null).
 */
export function bindingMismatch(
  scope: unknown,
  want: ImportProposal['scope'],
): string | null {
  if (!isRecord(scope)) return 'it has no binding';
  if (!isAny(scope['agent'])) return 'it is bound to an agent';
  if (!isAny(scope['paths'])) return 'it is bound to paths';
  const repo = scope['repo'];
  if (!isRecord(repo) || typeof repo['value'] !== 'string') {
    return `it is not bound to ${want.repo.value}`;
  }
  if (repo['value'].toLowerCase() !== want.repo.value.toLowerCase()) {
    return `it is bound to ${repo['value']}, not ${want.repo.value}`;
  }
  const id: unknown = repo['repository_id'] ?? null;
  if (id !== want.repo.repository_id) {
    const shown =
      typeof id === 'string' || id === null ? String(id) : 'malformed';
    return `it is bound to repository id ${shown}, not ${String(want.repo.repository_id)}`;
  }
  return null;
}

/**
 * The adoptable rule a duplicate refusal names (internal): still live, the
 * same content, a convention, and bound as this proposal is. Null when the
 * refusal names no duplicate; `refused` says why the named one is not
 * adoptable.
 */
async function adoptDuplicate(
  api: ImportApi,
  error: ImportProposalError,
  proposal: ImportProposal,
  hash: string,
): Promise<{ rule: ImportedRule } | { refused: string } | null> {
  if (error.code !== 'RULE_DUPLICATE_PROPOSAL' || !error.duplicate_of) {
    return null;
  }
  const existing = await api.getRuleById(error.duplicate_of.id);
  if (!existing || !existing.identifier || !existing.content_hash) {
    return { refused: 'the rule it repeats cannot be read with its key' };
  }
  const name = existing.identifier;
  if (existing.status !== 'proposed' && existing.status !== 'active') {
    return { refused: `${name} is ${existing.status}` };
  }
  if (shortRuleHash(existing.content_hash) !== shortRuleHash(hash)) {
    return { refused: `${name} holds other content` };
  }
  if (existing.kind !== proposal.kind) {
    return { refused: `${name} is a ${existing.kind}, not a ${proposal.kind}` };
  }
  const mismatch = bindingMismatch(existing.scope, proposal.scope);
  if (mismatch) return { refused: `${name}: ${mismatch}` };
  return {
    rule: {
      id: existing.id,
      identifier: existing.identifier,
      version: existing.version,
      content_hash: existing.content_hash,
    },
  };
}

function renderReport(report: ImportReport): string {
  const lines: string[] = [];
  const verb = report.dry_run ? 'would propose' : 'proposed';
  const count = report.dry_run
    ? report.would_propose.length
    : report.proposed.length;
  lines.push(
    `rules import: ${report.file} "${report.section}": ${verb} ${count}, already tagged ${report.already_tagged.length}, skipped_no_evidence ${report.skipped_no_evidence.length}, failed ${report.failed.length}`,
  );
  for (const p of report.proposed) {
    lines.push(
      `  ${p.how} line ${p.line}: ${p.key} v${p.version} ${p.hash} "${p.title}" (${p.evidence.map((e) => e.ref).join(', ')})`,
    );
  }
  for (const p of report.would_propose) {
    lines.push(
      `  would propose line ${p.line}: "${p.title}" (${p.evidence.map((e) => e.ref).join(', ')})`,
    );
  }
  for (const s of report.skipped_no_evidence) {
    lines.push(`  skipped_no_evidence line ${s.line}: "${s.title}"`);
  }
  for (const s of report.skipped_not_a_rule) {
    lines.push(`  skipped (no bold title) line ${s.line}: ${s.text}`);
  }
  for (const f of report.failed) {
    lines.push(`  FAILED line ${f.line}: "${f.title}": ${f.error}`);
  }
  for (const p of report.proposed_untagged) {
    lines.push(
      `  UNTAGGED line ${p.line}: ${p.key} v${p.version} ${p.hash} "${p.title}" (in Levr, not tagged in the file)`,
    );
  }
  return `${lines.join('\n')}\n`;
}

/**
 * The refusal of a file after rules were proposed (internal): it names the
 * RULE-n keys that now exist in Levr with no tag, and says a re-run adopts
 * them. The report carries them as `proposed_untagged`, and is printed on
 * stdout as on success: JSON under `--json`, rendered otherwise (internal).
 */
function refuseAfterProposals(
  message: string,
  report: ImportReport,
  untagged: ImportedBullet[],
  json: boolean,
): ImportOutcome {
  report.proposed_untagged = [...untagged].sort((a, b) => a.line - b.line);
  const base = {
    ...refuse(message),
    stdout: json ? `${JSON.stringify(report)}\n` : renderReport(report),
  };
  const keys = report.proposed_untagged.map((b) => b.key).join(', ');
  return {
    ...base,
    stderr: `${base.stderr}rules import: ${untagged.length} rule(s) are in Levr but not tagged in the file: ${keys}; re-run the import to adopt and tag them\n`,
    report,
  };
}

export async function executeImport(
  flags: ImportFlags,
  deps: ImportDeps,
): Promise<ImportOutcome> {
  const section = flags.section?.trim();
  if (!section || !sectionName(section)) {
    return refuse('--section names the heading to import', 2);
  }
  if (!flags.file.toLowerCase().endsWith('.md')) {
    return refuse(`${flags.file} is not an md file`, 2);
  }
  const root = deps.git.root();
  if (!root) return refuse('not inside a git repository', 2);
  const abs = path.resolve(deps.cwd, flags.file);
  const rel = path.relative(root, abs);
  if (outsideRoot(rel)) {
    return refuse(`${flags.file} is outside the repository`, 2);
  }
  // The lexical check above cannot see a symlink: an in-repo CLAUDE.md that
  // links outside the root (or a path through a linked directory) passes it.
  // The real paths are compared too, before anything is read or proposed
  // (internal).
  const resolveReal = deps.realpath ?? realpath;
  try {
    const [realRoot, realFile] = await Promise.all([
      resolveReal(root),
      resolveReal(abs),
    ]);
    if (outsideRoot(path.relative(realRoot, realFile))) {
      return refuse(`${flags.file} is outside the repository`, 2);
    }
  } catch (error) {
    return refuse(`cannot read ${flags.file}: ${errorText(error)}`);
  }
  const filePath = rel.split(path.sep).join('/');
  const repo = flags.repo?.trim() || deps.git.repoFullName();
  if (!repo) {
    return refuse('cannot tell the repository: pass --repo owner/name', 2);
  }

  let text: string;
  try {
    text = await deps.readFile(abs);
  } catch (error) {
    return refuse(`cannot read ${flags.file}: ${errorText(error)}`);
  }
  const scan = parseRuleTags(text);
  if (scan.malformed.length > 0) {
    const first = scan.malformed[0];
    return refuse(
      `${flags.file} has ${scan.malformed.length} malformed rule tag(s) (line ${first?.line}: ${first?.reason})`,
    );
  }
  const range = sectionRange(text, section);
  if (!range) return refuse(`${flags.file} has no "${section}" heading`, 2);

  // internal / internal: a repository without the lessons document has no
  // anchors, so evidence comes from the introducing commit (the documented
  // fallback). Only a missing file is that case; any other read failure is
  // refused, never treated as an empty document.
  let lessonsDoc: string;
  try {
    lessonsDoc = await deps.readFile(path.join(root, LESSONS_DOC));
  } catch (error) {
    if (!isMissingFile(error)) {
      return refuse(`cannot read ${LESSONS_DOC}: ${errorText(error)}`);
    }
    lessonsDoc = '';
  }
  const lessons = lessonsSections(lessonsDoc);

  const items = scanListItems(text).filter(
    (it) => it.indent === '' && it.start >= range.start && it.end <= range.end,
  );
  const tagged = new Map(scan.blocks.map((b) => [b.item.start, b.key]));
  const report: ImportReport = {
    file: filePath,
    section,
    dry_run: Boolean(flags['dry-run']),
    proposed: [],
    already_tagged: [],
    skipped_no_evidence: [],
    skipped_not_a_rule: [],
    failed: [],
    proposed_untagged: [],
    would_propose: [],
  };

  interface Pending {
    item: ListItem;
    title: string;
    body: string;
    evidence: EvidenceItem[];
    /** The bullet's content hash, checked to round-trip. */
    hash: string;
  }
  const renderBlock = deps.renderBlock ?? formatRuleBlock;
  const pending: Pending[] = [];
  for (const item of items) {
    const key = tagged.get(item.start);
    if (key) {
      report.already_tagged.push({ line: item.line, key });
      continue;
    }
    const read = readBullet(text, item);
    if ('reason' in read) {
      report.skipped_not_a_rule.push({
        line: item.line,
        text: (text.slice(item.textStart, item.end).split('\n')[0] ?? '').slice(
          0,
          80,
        ),
      });
      continue;
    }
    let evidence: EvidenceItem[] | null;
    try {
      evidence = resolveEvidence(
        text.slice(item.textStart, item.end),
        read.title,
        lessons,
        (needle) => deps.git.introducingCommit(needle, filePath),
      );
    } catch (error) {
      // A git failure is never "no evidence" (internal).
      report.failed.push({
        line: item.line,
        title: read.title,
        error: `looking for the commit that introduced it failed: ${errorText(error)}`,
      });
      continue;
    }
    if (!evidence) {
      report.skipped_no_evidence.push({ line: item.line, title: read.title });
      continue;
    }
    // The block the bullet renders to must read back as the bullet (D9.1),
    // checked BEFORE the proposal (internal): a bullet that cannot round-trip
    // is never tagged, so proposing it would leave a rule in Levr the file
    // never carries. The check is pure, so it runs here, before --dry-run
    // reports and before any connection (internal). The key and version are
    // probes; neither affects the title or body the block reads back as.
    const hash = deps.hash(read.title, read.body);
    const renderedScan = parseRuleTags(
      `${renderBlock({
        key: 'RULE-0',
        version: 1,
        content_hash: hash,
        title: read.title,
        body: read.body,
      })}\n`,
    );
    const rendered = renderedScan.blocks[0];
    if (
      renderedScan.malformed.length > 0 ||
      renderedScan.blocks.length !== 1 ||
      !rendered ||
      rendered.title === null ||
      shortRuleHash(deps.hash(rendered.title, rendered.body ?? '')) !==
        shortRuleHash(hash)
    ) {
      report.failed.push({
        line: item.line,
        title: read.title,
        error:
          'its text does not round-trip through the rule block grammar; not proposed, not tagged',
      });
      continue;
    }
    pending.push({ item, ...read, evidence, hash });
  }

  if (report.dry_run) {
    report.would_propose = pending.map((p) => ({
      line: p.item.line,
      title: p.title,
      evidence: p.evidence,
    }));
    return {
      exitCode: report.failed.length > 0 ? 1 : 0,
      stdout: flags.json ? `${JSON.stringify(report)}\n` : renderReport(report),
      stderr: '',
      report,
    };
  }

  let api: ImportApi | null = null;
  if (pending.length > 0) {
    api = await deps.connect();
    if (!api) return refuse('could not connect to Levr', 2);
  }

  // Tags to insert, keyed by the item they end; applied from the end of the
  // file backwards, so earlier offsets stay valid.
  const inserts: Array<{
    item: ListItem;
    tag: string;
    bullet: ImportedBullet;
  }> = [];
  // Every key the file already tags, and every key this run tags: a second
  // tag for one key would make the whole file malformed (internal).
  const usedKeys = new Set(scan.blocks.map((b) => b.key));
  for (const p of pending) {
    if (!api) break;
    const { hash } = p;
    const proposal: ImportProposal = {
      kind: 'convention',
      title: p.title,
      body: p.body,
      scope: {
        agent: { any: true },
        repo: {
          value: repo,
          repository_id: flags['repository-id']?.trim() || null,
        },
        paths: { any: true },
      },
      evidence: p.evidence,
    };
    let rule: ImportedRule | null = null;
    let how: ImportedBullet['how'] = 'proposed';
    try {
      rule = await api.propose(proposal);
    } catch (error) {
      if (error instanceof ImportProposalError) {
        let adopted: Awaited<ReturnType<typeof adoptDuplicate>>;
        try {
          adopted = await adoptDuplicate(api, error, proposal, hash);
        } catch (readError) {
          report.failed.push({
            line: p.item.line,
            title: p.title,
            error: `${error.message}; reading the duplicate failed: ${errorText(readError)}`,
          });
          continue;
        }
        if (adopted && 'refused' in adopted) {
          report.failed.push({
            line: p.item.line,
            title: p.title,
            error: `${error.message}; not adopted: ${adopted.refused}`,
          });
          continue;
        }
        if (adopted) {
          rule = adopted.rule;
          how = 'adopted';
        }
      }
      if (!rule) {
        report.failed.push({
          line: p.item.line,
          title: p.title,
          error: errorText(error),
        });
        continue;
      }
    }
    // The tag must carry the hash the file's block reads as: a server that
    // normalised the title or body differently is a failure, never a tag
    // that would read `edited` (round-trip, R2 C16).
    if (shortRuleHash(rule.content_hash) !== shortRuleHash(hash)) {
      report.failed.push({
        line: p.item.line,
        title: p.title,
        error: `${rule.identifier} holds content hash ${shortRuleHash(rule.content_hash)}, the bullet reads ${shortRuleHash(hash)}; not tagged`,
      });
      continue;
    }
    if (usedKeys.has(rule.identifier)) {
      report.failed.push({
        line: p.item.line,
        title: p.title,
        error: `${rule.identifier} already tags another bullet in this file; a rule is tagged once, so this bullet is not tagged`,
      });
      continue;
    }
    usedKeys.add(rule.identifier);
    const tag = formatRuleTag({
      key: rule.identifier,
      version: rule.version,
      hash: rule.content_hash,
    });
    inserts.push({
      item: p.item,
      tag,
      bullet: {
        line: p.item.line,
        title: p.title,
        key: rule.identifier,
        version: rule.version,
        hash: shortRuleHash(rule.content_hash),
        evidence: p.evidence,
        how,
      },
    });
  }

  const appendTag = deps.appendTag ?? appendRuleTag;
  let next = text;
  for (const insert of [...inserts].sort((a, b) => b.item.end - a.item.end)) {
    const { item } = insert;
    const own = next.slice(item.textStart, item.end);
    next =
      next.slice(0, item.textStart) +
      appendTag(own, insert.tag, ' '.repeat(item.contentIndent)) +
      next.slice(item.end);
  }

  if (inserts.length > 0) {
    // Re-parse before writing: every new tag reads as its rule's block with
    // its hash, nothing is malformed, and the lesson text is unchanged.
    const after = parseRuleTags(next);
    const problems: string[] = [];
    if (after.malformed.length > 0) {
      problems.push(
        `${after.malformed.length} malformed tag(s) (line ${after.malformed[0]?.line}: ${after.malformed[0]?.reason})`,
      );
    }
    for (const { bullet } of inserts) {
      const block = after.blocks.find((b) => b.key === bullet.key);
      if (
        !block ||
        block.title === null ||
        block.tagHash !== bullet.hash ||
        shortRuleHash(deps.hash(block.title, block.body ?? '')) !== bullet.hash
      ) {
        problems.push(`${bullet.key} does not read back as its rule`);
      }
    }
    if (next.replace(ANY_TAG, '') !== text.replace(ANY_TAG, '')) {
      problems.push('the lesson text would change');
    }
    const untagged = inserts.map((i) => i.bullet);
    if (problems.length > 0) {
      return refuseAfterProposals(
        `the tagged file does not check: ${problems.join('; ')}`,
        report,
        untagged,
        Boolean(flags.json),
      );
    }
    // Re-read right before writing: an edit saved while the proposals were
    // made is never overwritten (internal).
    let current: string;
    try {
      current = await deps.readFile(abs);
    } catch (error) {
      return refuseAfterProposals(
        `cannot re-read ${flags.file} before writing: ${errorText(error)}`,
        report,
        untagged,
        Boolean(flags.json),
      );
    }
    if (current !== text) {
      return refuseAfterProposals(
        `${flags.file} changed while the import ran; it was not overwritten`,
        report,
        untagged,
        Boolean(flags.json),
      );
    }
    try {
      await deps.writeFile(abs, next, root);
    } catch (error) {
      return refuseAfterProposals(
        `writing ${flags.file} failed: ${errorText(error)}`,
        report,
        untagged,
        Boolean(flags.json),
      );
    }
    report.proposed = inserts
      .map((i) => i.bullet)
      .sort((a, b) => a.line - b.line);
  }

  const failed = report.failed.length > 0;
  return {
    exitCode: failed ? 1 : 0,
    stdout: flags.json ? `${JSON.stringify(report)}\n` : renderReport(report),
    stderr: failed
      ? `rules import: ${report.failed.length} bullet(s) failed and were left untagged: ${report.failed.map((f) => `line ${f.line}`).join(', ')}\n`
      : '',
    report,
  };
}

// ---------------------------------------------------------------------------
// Adapters
// ---------------------------------------------------------------------------

/**
 * The proposal goes through the `manage_rules` MCP tool (action `propose`),
 * sent as one JSON-RPC `tools/call` to the stateless MCP endpoint with the
 * CLI's bearer token: the server's propose path. The generated REST create
 * (`POST /v1/rule`) refuses client writes to rules (CLIENT_WRITE_DENIED).
 */
export const IMPORT_MCP_ROUTE = { method: 'POST', url: '/v1/mcp' } as const;

/** The MCP tool and action the proposal is sent to. */
export const IMPORT_TOOL = { name: 'manage_rules', action: 'propose' } as const;

const BEARER = [{ scheme: 'bearer', type: 'http' }] as const;

interface ToolCallResult {
  isError: boolean;
  text: string;
  artifact: Record<string, unknown>;
}

/** The JSON-RPC answer, from a JSON body or the first SSE `data:` line. */
export function readToolCall(raw: string): ToolCallResult | null {
  let body: unknown;
  try {
    const trimmed = raw.trim();
    const json = trimmed.startsWith('{')
      ? trimmed
      : (trimmed
          .split('\n')
          .find((line) => line.startsWith('data: '))
          ?.slice(6) ?? '');
    body = JSON.parse(json);
  } catch {
    return null;
  }
  if (!body || typeof body !== 'object') return null;
  const envelope = body as {
    result?: {
      content?: Array<{ text?: unknown }>;
      isError?: unknown;
      structuredContent?: unknown;
    };
    error?: { message?: unknown };
  };
  if (envelope.error) {
    return {
      isError: true,
      text:
        typeof envelope.error.message === 'string'
          ? envelope.error.message
          : 'the MCP call failed',
      artifact: {},
    };
  }
  const result = envelope.result;
  if (!result) return null;
  const text = result.content?.[0]?.text;
  const artifact = result.structuredContent;
  return {
    isError: result.isError === true,
    text: typeof text === 'string' ? text : '',
    artifact:
      artifact && typeof artifact === 'object'
        ? (artifact as Record<string, unknown>)
        : {},
  };
}

const RULE_STATUSES: ReadonlySet<string> = new Set<RemoteRule['status']>([
  'proposed',
  'active',
  'retired',
  'rejected',
  'suspended',
]);

/**
 * One rule with its kind and binding, checked field by field, or null when
 * the answer is not shaped like one: no field is ever defaulted.
 */
export function toImportRule(raw: unknown): ImportRemoteRule | null {
  if (!isRecord(raw)) return null;
  const nullableString = (v: unknown) => v === null || typeof v === 'string';
  const id = raw['id'];
  const status = raw['status'];
  const version = raw['version'];
  const title = raw['title'];
  const body = raw['body'];
  const kind = raw['kind'];
  const identifier = raw['identifier'] ?? null;
  const contentHash = raw['content_hash'] ?? null;
  if (
    typeof id !== 'string' ||
    typeof status !== 'string' ||
    !RULE_STATUSES.has(status) ||
    typeof version !== 'number' ||
    !Number.isSafeInteger(version) ||
    typeof title !== 'string' ||
    typeof body !== 'string' ||
    typeof kind !== 'string' ||
    !nullableString(identifier) ||
    !nullableString(contentHash)
  ) {
    return null;
  }
  return {
    id,
    identifier,
    status: status as RemoteRule['status'],
    version,
    content_hash: contentHash,
    title,
    body,
    kind,
    scope: raw['scope'] ?? null,
  };
}

function describeFailure(status: number, error: unknown): string {
  if (isRecord(error) && typeof error['message'] === 'string') {
    return `HTTP ${status}: ${error['message']}`;
  }
  return `HTTP ${status}`;
}

export function createImportApi(workspaceId: string | null): ImportApi {
  /** GET /v1/rule/{id}: null for a 404, an error for anything else. */
  async function getRuleById(id: string): Promise<ImportRemoteRule | null> {
    const result = await client.get<unknown, unknown>({
      url: RULES_ROUTES.ruleById.url,
      path: { id },
      security: BEARER,
    });
    if (result.ok) {
      const rule = toImportRule(result.data);
      if (!rule) {
        throw new ImportProposalError(
          result.response.status,
          null,
          'reading a rule failed: the answer is not a rule',
        );
      }
      return rule;
    }
    if (result.response.status === 404) return null;
    throw new ImportProposalError(
      result.response.status,
      null,
      `reading a rule failed: ${describeFailure(result.response.status, result.error)}`,
    );
  }
  return {
    async propose(proposal) {
      const result = await client.post<unknown, unknown>({
        url: IMPORT_MCP_ROUTE.url,
        body: {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: IMPORT_TOOL.name,
            arguments: { action: IMPORT_TOOL.action, ...proposal },
          },
        },
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...(workspaceId ? { 'Workspace-Id': workspaceId } : {}),
        },
        parseAs: 'text',
        security: BEARER,
      });
      const status = result.response.status;
      if (!result.ok) {
        throw new ImportProposalError(
          status,
          null,
          `HTTP ${status}: the propose call failed`,
        );
      }
      const call = readToolCall(
        typeof result.data === 'string' ? result.data : '',
      );
      if (!call) {
        throw new ImportProposalError(
          status,
          null,
          'the propose answer is not a tool result',
        );
      }
      if (call.isError || call.artifact['error'] === true) {
        const code =
          typeof call.artifact['code'] === 'string'
            ? call.artifact['code']
            : null;
        const dup = call.artifact['duplicate_of'];
        const duplicateOf =
          isRecord(dup) && typeof dup['id'] === 'string'
            ? { id: dup['id'] }
            : null;
        throw new ImportProposalError(
          status,
          code,
          call.text || code || 'the proposal was refused',
          duplicateOf,
        );
      }
      const id = call.artifact['id'];
      if (typeof id !== 'string' || id === '') {
        throw new ImportProposalError(
          status,
          null,
          'the propose answer names no rule id',
        );
      }
      // The tool answers with the wrapping decision; the rule's own key,
      // version and content hash are read from the rule.
      const rule = await getRuleById(id);
      if (!rule || !rule.identifier || !rule.content_hash) {
        throw new ImportProposalError(
          status,
          null,
          `rule ${id} was proposed but cannot be read back with its key and content hash`,
        );
      }
      return {
        id: rule.id,
        identifier: rule.identifier,
        version: rule.version,
        content_hash: rule.content_hash,
      };
    },
    getRuleById,
  };
}

/** Runs git in `cwd` and returns its stdout; throws when git fails. */
export type ImportGitRunner = (cwd: string, args: string[]) => string;

function runGit(cwd: string, args: string[]): string {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
      timeout: 60_000,
      killSignal: 'SIGKILL',
    });
  } catch (error) {
    const stderr =
      isRecord(error) && typeof error['stderr'] === 'string'
        ? error['stderr'].trim()
        : '';
    throw new ImportGitError(
      `git ${args[0] ?? ''} failed: ${stderr || errorText(error)}`,
    );
  }
}

export function createImportGit(
  cwd: string,
  run: ImportGitRunner = runGit,
  base: Pick<RulesGit, 'root' | 'repoFullName'> = createRulesGitAtRoot(cwd),
): ImportGit {
  /** Runs git, every failure an ImportGitError. */
  function git(root: string, args: string[]): string {
    try {
      return run(root, args);
    } catch (error) {
      if (error instanceof ImportGitError) throw error;
      throw new ImportGitError(
        `git ${args[0] ?? ''} failed: ${errorText(error)}`,
      );
    }
  }
  let shallow: boolean | null = null;
  /** Asked once; an answer other than true or false is a failure. */
  function isShallow(root: string): boolean {
    if (shallow !== null) return shallow;
    const answer = git(root, ['rev-parse', '--is-shallow-repository']).trim();
    if (answer !== 'true' && answer !== 'false') {
      throw new ImportGitError(
        `git rev-parse --is-shallow-repository answered "${answer.slice(0, 80)}"`,
      );
    }
    shallow = answer === 'true';
    return shallow;
  }
  /** Whether git sees no parent of `sha` (a root, or a graft boundary). */
  function parentless(root: string, sha: string): boolean {
    const line = git(root, ['rev-list', '--parents', '-n', '1', sha]).trim();
    const [self, ...parents] = line.split(/\s+/);
    if (self !== sha) {
      throw new ImportGitError(
        `git rev-list answered "${line.slice(0, 80)}" for ${sha.slice(0, 12)}`,
      );
    }
    return parents.length === 0;
  }
  return {
    root: () => base.root(),
    repoFullName: () => base.repoFullName(),
    introducingCommit(needle, file) {
      const root = base.root();
      if (!root || needle.trim() === '') return null;
      // git log -S<needle>: the commits that changed how often the text
      // occurs; the oldest is the one that introduced it. An empty answer is
      // "none"; a failure throws (internal).
      const out = git(root, [
        'log',
        `-S${needle}`,
        '--reverse',
        '--format=%H',
        '--',
        file,
      ]);
      const sha = out.split('\n')[0]?.trim() ?? '';
      if (sha === '') return null;
      if (!/^[0-9a-f]{40,64}$/.test(sha)) {
        throw new ImportGitError(
          `git log answered "${sha.slice(0, 80)}", not a commit`,
        );
      }
      // In a shallow clone the graft boundary has no parents, so it appears
      // to add the whole file and matches every needle: it is never the
      // introducing commit (internal). A failure, never evidence. Only a
      // parentless commit can be the boundary, so only then is git asked.
      if (parentless(root, sha) && isShallow(root)) {
        throw new ImportGitError(
          `the repository is a shallow clone and ${sha.slice(0, 12)} is its cutoff: git log -S cannot tell which commit introduced the lesson; run git fetch --unshallow and re-run`,
        );
      }
      return sha;
    },
  };
}

/**
 * Replace the file at `p` with `text` atomically, through a symlink to its
 * target and keeping its mode (internal): a CLAUDE.md that links to
 * AGENTS.md stays a link, and the target gets the tags. The temporary file
 * sits beside the real path, so the rename never crosses a filesystem, and a
 * failed or interrupted write leaves the original intact.
 *
 * A target whose real path is outside `root` is refused (internal): a link
 * out of the repository is never followed to a write. The temporary file has
 * a random name and is created exclusively (`wx`, O_EXCL), so a link planted
 * at a temporary name is never followed (internal).
 */
export async function writeImportFile(
  p: string,
  text: string,
  root: string,
): Promise<void> {
  const [real, realRoot] = await Promise.all([realpath(p), realpath(root)]);
  if (outsideRoot(path.relative(realRoot, real))) {
    throw new Error(`${p} resolves to ${real}, outside the repository`);
  }
  const mode = (await stat(real)).mode & 0o7777;
  const tmp = `${real}.levr-${process.pid}-${randomBytes(6).toString('hex')}.tmp`;
  // Only a temporary file this call created is ever removed: one that was
  // already there (the exclusive create failed) is left alone.
  let created = false;
  try {
    await writeFile(tmp, text, { encoding: 'utf-8', mode, flag: 'wx' });
    created = true;
    // writeFile's mode is masked by the umask: set it exactly.
    await chmod(tmp, mode);
    await rename(tmp, real);
  } catch (error) {
    if (created) await unlink(tmp).catch(() => undefined);
    throw error;
  }
}

export async function rulesImportHandler(
  this: LocalContext,
  flags: ImportFlags,
): Promise<void> {
  const cwd = this.process.cwd();
  const result = await executeImport(flags, {
    cwd,
    git: createImportGit(cwd),
    readFile: (p) => readFile(p, 'utf-8'),
    writeFile: writeImportFile,
    realpath,
    connect: async () =>
      (await connect(this, flags['workspace-id']))
        ? createImportApi(client.getConfig().workspaceId ?? null)
        : null,
    hash: computeRuleContentHash,
  });
  if (result.stdout) this.process.stdout.write(result.stdout);
  if (result.stderr) this.process.stderr.write(result.stderr);
  this.process.exitCode = result.exitCode;
}
