import { readFile } from 'node:fs/promises';
import * as path from 'node:path';

import {
  compareRuleBlock,
  computeRuleContentHash,
  formatRuleTag,
  isSafePlacementPath,
  type KnownRuleHash,
  parseRuleTags,
  shortRuleHash,
  type RuleBlock,
  type RuleBlockStatus,
} from '@levr/shared';

import type { LocalContext } from '../../context.js';
import { connect } from '../../utils/connect.js';
import {
  createRulesApi,
  placementStatusOf,
  type PlacementReportItem,
  type ProposedVersion,
  type RemotePlacement,
  type RemoteRule,
  type RulesApi,
} from './rules-api.js';
import { writeFileAtomic } from './writeHandler.js';
import {
  createRulesGitAtRoot,
  publishTarget,
  resolvePublishRef,
  type RulesGit,
} from './rules-git.js';

/**
 * `levr rules check [path]` (internal D9.3): find every rule tag in the
 * tracked `.md` files (or under one path), parse and hash each block, compare
 * it with Levr (D9.2) and print the result.
 *
 * Writes to Levr ONLY with `--publish`, and only from the repository's
 * default branch (the checked-out ref must be `refs/heads/<default branch>`:
 * `GITHUB_REF` and the event payload in CI, `git symbolic-ref` locally):
 * `--publish` anywhere else is refused with
 * PUBLISH_DEFAULT_BRANCH_ONLY before any API call. Without `--publish` the
 * run is read-only. With `--publish` it reports placements through
 * `POST /v1/rules/placements` (with the checked `ref` and `commit`) and files
 * a pending version for each edited block of an active rule.
 *
 * Before publishing it reads each placement's stored `last_checked_commit`
 * and publishes nothing for a placement whose stored commit descends from the
 * commit it checked (`git merge-base --is-ancestor`, never a date compare):
 * that placement is printed `skipped_older_commit`. A stored commit missing
 * from the checkout never blocks. A full run (no path) reports every stored
 * placement with no found block as `missing`; a path-scoped run reconciles
 * only placements under its path.
 *
 * A block whose rule is `suspended` in Levr (D3.4) is reported, and with
 * `--publish` recorded, as placement status `suspended`, never `in_sync`. A
 * block whose tag carries the `suspended` marker trusts the marker: its
 * grammar is skipped (no malformed line for the notice), it is never hashed
 * and never files a pending version; once the rule is active again it reads
 * `stale_version` (run `levr rules write`). `suspended` does not fail the run:
 * the pre-push hook warns on it, and `levr rules write` brings the file in line.
 *
 * A tagged block in a file whose path the server would refuse as a
 * placement path (anything but letters, digits, `.`, `_`, `-` and `/`) is
 * malformed and never published, so one such file never refuses the rest
 * of the report (round 4 F-037).
 *
 * `--no-remote` validates tag syntax only: no Levr call at all.
 * `--report` exits 0 except on a malformed tag, or on a `--publish` run that
 * did not record everything it was asked to (round 4 F-057).
 */
export interface CheckFlags {
  report: boolean;
  publish: boolean;
  /**
   * File a pending version for each edited block of an active rule, from any
   * branch: a proposal changes nothing until a person accepts it, and no
   * placement is recorded, so no rule is hidden from get_rules.
   */
  propose?: boolean;
  'no-remote': boolean;
  'workspace-id'?: string;
}

export interface CheckDeps {
  cwd: string;
  env: NodeJS.ProcessEnv;
  git: RulesGit;
  readFile(absPath: string): Promise<string>;
  /** Replace a file atomically (`check --propose` moves filed tags). */
  writeFile(absPath: string, text: string): Promise<void>;
  /** Authenticate; null when it failed (the failure is already reported). */
  connect(): Promise<RulesApi | null>;
  /** The rule content hash of a title and body (D8.4). */
  hash(title: string, body: string): string;
}

export interface CheckLine {
  status:
    | RuleBlockStatus
    | 'malformed'
    | 'unknown_key'
    | 'untagged_candidate'
    | 'skipped_older_commit';
  file: string;
  line: number;
  key?: string;
  note?: string;
}

export interface CheckOutcome {
  exitCode: 0 | 1 | 2;
  lines: CheckLine[];
  stdout: string;
  stderr: string;
  /** What was published (empty on a read-only run). */
  published: PlacementReportItem[];
  proposed: string[];
}

interface Found {
  file: string;
  block: RuleBlock;
}

/**
 * Statuses that fail a run without --report. `suspended` is not one: the
 * block is correct for a suspended rule, or `levr rules write` fixes it.
 */
const FAILING = new Set<CheckLine['status']>([
  'malformed',
  'unknown_key',
  'stale_version',
  'edited',
  'conflict',
  'missing',
  'orphaned',
]);

function formatLine(l: CheckLine): string {
  const where = l.line > 0 ? `${l.file}:${l.line}` : l.file;
  const key = l.key ? ` ${l.key}` : '';
  const note = l.note ? `  ${l.note}` : '';
  return `${l.status.padEnd(20)} ${where}${key}${note}`;
}

/** How many rule reads run at once (round 3 F-122). */
const READ_CONCURRENCY = 8;

/** `fn` over `items`, at most `limit` at a time, results in input order. */
async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next;
      next += 1;
      out[i] = await fn(items[i] as T);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return out;
}

/** A repo-relative path under `scope` (a file or a directory). */
function underScope(file: string, scope: string | null): boolean {
  if (!scope) return true;
  return (
    file === scope || file.startsWith(scope.endsWith('/') ? scope : `${scope}/`)
  );
}

/** The whole command minus process I/O, so tests can drive it. */
export async function executeCheck(
  flags: CheckFlags,
  target: string | undefined,
  deps: CheckDeps,
): Promise<CheckOutcome> {
  const lines: CheckLine[] = [];
  const stderr: string[] = [];
  const published: PlacementReportItem[] = [];
  const proposed: string[] = [];
  const done = (exitCode: 0 | 1 | 2): CheckOutcome => {
    const failing = lines.some((l) =>
      flags.report ? l.status === 'malformed' : FAILING.has(l.status),
    );
    const code = exitCode !== 0 ? exitCode : failing ? 1 : 0;
    const counts = new Map<string, number>();
    for (const l of lines)
      counts.set(l.status, (counts.get(l.status) ?? 0) + 1);
    const summary = [...counts].map(([s, n]) => `${n} ${s}`).join(', ');
    // A run refused before it compared anything (it fails with a refusal and
    // no lines: off the default branch, outside the repo, a dirty tree)
    // prints only that refusal: a summary of nothing would read "no rule tags
    // found", as if the files had none.
    const refusedBeforeScan =
      exitCode !== 0 && lines.length === 0 && stderr.length > 0;
    const stdout = refusedBeforeScan
      ? ''
      : lines.map(formatLine).join('\n') +
        (lines.length ? '\n' : '') +
        `rules check: ${summary || 'no rule tags found'}${flags.publish || flags.propose ? '' : ' (read-only)'}\n`;
    return {
      exitCode: code,
      lines,
      stdout,
      stderr: stderr.map((s) => `rules check: ${s}\n`).join(''),
      published,
      proposed,
    };
  };

  if (flags.publish && flags['no-remote']) {
    stderr.push('--publish needs Levr; it cannot be combined with --no-remote');
    return done(2);
  }
  if (flags.propose && flags['no-remote']) {
    stderr.push('--propose needs Levr; it cannot be combined with --no-remote');
    return done(2);
  }

  // The default-branch rule comes first: nothing below may run off it. The
  // ref it checked is the one published (round 3 F-106).
  let publishTargetRef: string | null = null;
  if (flags.publish) {
    const target = publishTarget(resolvePublishRef(deps.env, deps.git));
    if (!target.ok) {
      stderr.push(target.refusal);
      return done(1);
    }
    publishTargetRef = target.ref;
  }

  const root = deps.git.root();
  if (!root) {
    stderr.push('not inside a git repository');
    return done(2);
  }
  let scope: string | null = null;
  if (target) {
    const rel = path.relative(root, path.resolve(deps.cwd, target));
    // `..` or `../x` leaves the repository; a name like `..notes` does not
    // (round 3 F-148).
    if (
      rel === '..' ||
      rel.startsWith(`..${path.sep}`) ||
      path.isAbsolute(rel)
    ) {
      stderr.push(`${target} is outside the repository`);
      return done(2);
    }
    scope = rel === '' ? null : rel.split(path.sep).join('/');
  }

  // --publish hashes the files on disk but records HEAD as the commit it
  // checked, so the two must be the same text (round 3 F-202): refuse, before
  // any API call, when a tracked md file under the path differs from HEAD or
  // when CI names a commit other than the one checked out. The ref and the
  // HEAD checked here are the ones published (round 4 F-098).
  let publishAt: { ref: string; head: string } | null = null;
  if (publishTargetRef !== null) {
    const head = deps.git.headCommit();
    if (!head) {
      stderr.push('cannot read HEAD; --publish records the commit it checked');
      return done(2);
    }
    const ciSha = deps.env['GITHUB_SHA'];
    if (ciSha && ciSha !== head) {
      stderr.push(
        `GITHUB_SHA ${ciSha.slice(0, 12)} is not the checked-out commit ${head.slice(0, 12)}; --publish records only the commit whose files it read`,
      );
      return done(2);
    }
    const dirty = deps.git.changedMarkdown(scope ?? undefined);
    if (dirty === null) {
      stderr.push(
        'cannot tell whether tracked md files differ from HEAD (git status failed); nothing was checked or reported',
      );
      return done(2);
    }
    if (dirty.length > 0) {
      stderr.push(
        `--publish needs the tracked md files to match HEAD (${head.slice(0, 12)}); these differ: ${dirty.join(', ')}. Commit or stash them, or run without --publish.`,
      );
      return done(2);
    }
    // Outside GitHub Actions, HEAD must already be on the remote default
    // branch: an unpushed commit would be recorded as newer than the commits
    // CI later publishes (round 3 F-202).
    if (deps.env['GITHUB_ACTIONS'] !== 'true') {
      const branch = publishTargetRef.replace(/^refs\/heads\//, '');
      const tip = deps.git.remoteBranchCommit(branch);
      if (!tip) {
        stderr.push(
          `cannot read origin/${branch}; --publish outside CI records only a commit the remote has`,
        );
        return done(2);
      }
      if (tip !== head && deps.git.isAncestor(head, tip) !== true) {
        stderr.push(
          `HEAD ${head.slice(0, 12)} is not on origin/${branch}; push it first, or run without --publish`,
        );
        return done(2);
      }
    }
    publishAt = { ref: publishTargetRef, head };
  }

  // 1. Parse every tracked md file (or the ones under the path).
  const found: Found[] = [];
  const files = deps.git.listMarkdown(scope ?? undefined);
  if (files === null) {
    // Never read a failed listing as "no files": a full --publish run would
    // then report every stored placement missing (internal).
    stderr.push(
      'cannot list tracked files (git ls-files failed); nothing was checked or reported',
    );
    return done(2);
  }
  // Files whose scan failed (unreadable, or a malformed tag): their blocks
  // are unknown, so none of their stored placements is called missing
  // (internal).
  const unscanned = new Set<string>();
  for (const file of files) {
    let text: string;
    try {
      text = await deps.readFile(path.join(root, file));
    } catch (error) {
      unscanned.add(file);
      lines.push({
        status: 'malformed',
        file,
        line: 0,
        note: `cannot read: ${error instanceof Error ? error.message : String(error)}`,
      });
      continue;
    }
    const scan = parseRuleTags(text);
    if (scan.malformed.length > 0) unscanned.add(file);
    for (const m of scan.malformed) {
      lines.push({ status: 'malformed', file, line: m.line, note: m.reason });
    }
    for (const u of scan.untagged) {
      lines.push({
        status: 'untagged_candidate',
        file,
        line: u.line,
        note: u.text,
      });
    }
    if (scan.blocks.length > 0 && !isSafePlacementPath(file)) {
      // The server refuses the whole report over one such path (round 4
      // F-037): its blocks are malformed, never published, and none of the
      // file's stored placements is called missing.
      unscanned.add(file);
      for (const b of scan.blocks) {
        lines.push({
          status: 'malformed',
          file,
          line: b.item.line,
          key: b.key,
          note: "path is not a plain placement path (letters, digits, '.', '_', '-', '/')",
        });
      }
      continue;
    }
    for (const block of scan.blocks) found.push({ file, block });
  }

  if (flags['no-remote']) {
    for (const f of found) {
      lines.push({
        status: 'in_sync',
        file: f.file,
        line: f.block.item.line,
        key: f.block.key,
        note: 'syntax only (--no-remote)',
      });
    }
    // Syntax only: an in_sync line here asserts the tag parses, nothing more.
    return done(0);
  }

  const api = await deps.connect();
  if (!api) {
    stderr.push(
      'could not connect to Levr (use --no-remote to check tag syntax only)',
    );
    return done(2);
  }

  try {
    // 2. Levr's side of every key found: one read per distinct key, a few
    //    at a time (round 3 F-122).
    const keys = [...new Set(found.map((f) => f.block.key))];
    const fetched = await mapLimit(keys, READ_CONCURRENCY, (key) =>
      api.getRuleByKey(key),
    );
    const rules = new Map<string, RemoteRule | null>(
      keys.map((key, i) => [key, fetched[i] ?? null]),
    );
    // Every content hash Levr knows for each rule (PR #4858 manual test):
    // tells a block that is merely behind from one edited, and says what
    // became of text filed as a pending version. Null: a server too old to
    // answer, so the compare uses hashes alone and no tag is moved.
    const ruleIds = [
      ...new Set(
        [...rules.values()]
          .filter((r): r is RemoteRule => r !== null)
          .map((r) => r.id),
      ),
    ];
    const knownFetched = await mapLimit(ruleIds, READ_CONCURRENCY, (id) =>
      api.knownHashes(id),
    );
    const knownBy = new Map<string, KnownRuleHash[] | null>(
      ruleIds.map((id, i) => [id, knownFetched[i] ?? null]),
    );

    interface Compared {
      file: string;
      line: number;
      key: string;
      rule: RemoteRule;
      item: PlacementReportItem;
      block: RuleBlock | null;
      propose: boolean;
      /** What the checker reports (a placement may record it as edited). */
      shown: CheckLine['status'];
    }
    const compared: Compared[] = [];
    for (const f of found) {
      const rule = rules.get(f.block.key) ?? null;
      if (!rule) {
        // A key this workspace does not know is never written (R4, C10).
        lines.push({
          status: 'unknown_key',
          file: f.file,
          line: f.block.item.line,
          key: f.block.key,
        });
        continue;
      }
      const b = f.block;
      const result = compareRuleBlock(
        {
          tagVersion: b.version,
          tagHash: b.tagHash,
          fileHash:
            b.title === null || b.body === null
              ? null
              : deps.hash(b.title, b.body),
          suspended: b.suspended,
        },
        { ...rule, known: knownBy.get(rule.id) ?? undefined },
      );
      compared.push({
        file: f.file,
        line: b.item.line,
        key: b.key,
        rule,
        block: b,
        // --propose also files a conflict, against Levr's CURRENT version:
        // a person then sees the file's text beside what Levr holds now, and
        // accepting it means the file wins.
        propose:
          result.action === 'propose_version' ||
          (publishAt === null &&
            flags.propose === true &&
            result.status === 'conflict' &&
            rule.status === 'active'),
        shown: result.status,
        item: {
          key: b.key,
          file_path: f.file,
          status: placementStatusOf(result.status),
          rule_version: b.version,
          content_hash: b.tagHash,
          // F-022: the marker itself, so the server never guesses a notice
          // from the version.
          notice: b.suspended,
        },
      });
    }

    // Pending versions for edited blocks of active rules (D8.5, idempotent).
    // Each is filed on its own (round 3 F-203): one refusal never stops the
    // rest, and the run fails only after every block was tried. Returns
    // whether any failed.
    const fileVersions = async (
      targets: ReadonlyArray<{ c: Compared; line: CheckLine }>,
      skip: ReadonlySet<string> = new Set(),
    ): Promise<boolean> => {
      let failed = false;
      const tagMoves: Array<{ c: Compared; line: CheckLine; tag: string }> = [];
      // --propose reads files as they are on disk, so a block may hold an
      // edit no commit has yet: its git log would name whoever last committed
      // those lines, not who made this edit. (--publish has checked the
      // tree is clean.) Null when git cannot say: then no attribution at all.
      const uncommitted = publishAt === null ? deps.git.changedMarkdown() : [];
      for (const { c, line } of targets) {
        if (
          !c.propose ||
          !c.block ||
          c.block.title === null ||
          c.block.body === null ||
          skip.has(c.key)
        )
          continue;
        const dirty = uncommitted === null || uncommitted.includes(c.file);
        const change = dirty
          ? null
          : deps.git.lastChange(
              c.file,
              c.block.item.line,
              c.block.item.endLine,
            );
        let answer: ProposedVersion;
        try {
          answer = await api.proposeVersion(c.rule.id, {
            title: c.block.title,
            // Already free of the item's indentation (parseRuleTags dedents
            // it), so fenced code keeps its own indentation.
            body: c.block.body,
            // The version this run read and compared against: refused with
            // STALE_BASE if the rule moves on before the version is filed.
            base_version: c.rule.version,
          });
        } catch (error) {
          failed = true;
          const message =
            error instanceof Error ? error.message : String(error);
          line.note = `pending version not filed: ${message}`;
          stderr.push(`${c.key} (${c.file}): ${message}`);
          continue;
        }
        proposed.push(c.key);
        // --propose moves the tag to the text it filed, at the version that
        // text becomes once accepted (its base + 1): accepting it then needs
        // no commit. The next check asks Levr what became of the text
        // (pending, rejected, or accepted, possibly as a later version).
        // Never on --publish (its tree stays as committed), never for a
        // version already rejected, never without known hashes to read it.
        if (
          publishAt === null &&
          answer.outcome !== 'rejected' &&
          knownBy.get(c.rule.id) != null
        ) {
          const filedHash = deps.hash(c.block.title, c.block.body);
          if (
            shortRuleHash(filedHash) !== shortRuleHash(c.block.tagHash) ||
            c.block.version !== c.rule.version + 1
          ) {
            const tag = formatRuleTag({
              key: c.key,
              version: c.rule.version + 1,
              hash: filedHash,
            });
            tagMoves.push({ c, line, tag });
          }
        }
        const dec = answer.decision_identifier
          ? ` ${answer.decision_identifier}`
          : '';
        // The block's own `edited` line carries the note: one line per block
        // (round 3 F-087). A retry is answered by the version already filed.
        line.note =
          answer.outcome === 'open'
            ? `pending version already open${dec}`
            : answer.outcome === 'rejected'
              ? `this version was already rejected${dec}; reword it to file again`
              : `pending version filed${dec}${dirty && uncommitted !== null ? ' (uncommitted)' : change ? ` (git log: ${change.commit.slice(0, 12)} by ${change.author})` : ''}`;
      }
      // Each file once, its tags replaced from the last to the first so the
      // offsets stay true; a file that changed under the run is left alone.
      const byFile = new Map<string, typeof tagMoves>();
      for (const m of tagMoves) {
        byFile.set(m.c.file, [...(byFile.get(m.c.file) ?? []), m]);
      }
      for (const [file, moves] of byFile) {
        const abs = path.join(root, file);
        try {
          let text = await deps.readFile(abs);
          const ordered = [...moves].sort(
            (a, b) => (b.c.block?.tagStart ?? 0) - (a.c.block?.tagStart ?? 0),
          );
          for (const m of ordered) {
            const b = m.c.block as RuleBlock;
            const was = text.slice(b.tagStart, b.tagEnd);
            if (
              !was.includes(`levr:rule ${b.key} `) ||
              !was.includes(shortRuleHash(b.tagHash))
            ) {
              throw new Error(`${file} changed while it was checked`);
            }
            text = text.slice(0, b.tagStart) + m.tag + text.slice(b.tagEnd);
          }
          await deps.writeFile(abs, text);
          for (const m of moves)
            m.line.note = `${m.line.note}; tag moved to the filed text`;
        } catch (error) {
          failed = true;
          const message =
            error instanceof Error ? error.message : String(error);
          stderr.push(`${file}: the tag was not moved: ${message}`);
        }
      }
      return failed;
    };

    if (publishAt === null) {
      const targets: Array<{ c: Compared; line: CheckLine }> = [];
      for (const c of compared) {
        const line: CheckLine = {
          status: c.shown,
          file: c.file,
          line: c.line,
          key: c.key,
        };
        lines.push(line);
        targets.push({ c, line });
      }
      // --propose (any branch): pending versions only, no placement.
      if (flags.propose) return done((await fileVersions(targets)) ? 2 : 0);
      return done(0);
    }

    // 3. --publish on the default branch: reconcile with stored placements.
    // `commit` is HEAD, the commit whose files were just read (checked
    // clean above).
    const { ref, head: commit } = publishAt;
    const repo = deps.env['GITHUB_REPOSITORY'] || deps.git.repoFullName();
    if (!repo) {
      stderr.push(
        'cannot tell the repository (owner/name) to publish placements for',
      );
      return done(2);
    }
    const stored = await api.listPlacements({
      repo_full_name: repo,
      ...(scope ? { file_path_prefix: scope } : {}),
    });
    const storedBy = new Map<string, RemotePlacement>();
    for (const p of stored) storedBy.set(`${p.rule_id}\u0000${p.file_path}`, p);

    // Missing detection (R3, C6): a stored placement under the scope whose
    // block was not found. A path-scoped run touches only its path.
    const seen = new Set(compared.map((c) => `${c.rule.id}\u0000${c.file}`));
    const missing = stored.filter(
      (p) =>
        underScope(p.file_path, scope) &&
        // A failed scan does not prove the block was removed.
        !unscanned.has(p.file_path) &&
        !seen.has(`${p.rule_id}\u0000${p.file_path}`),
    );
    const byId = new Map<string, RemoteRule | null>();
    for (const c of compared) byId.set(c.rule.id, c.rule);
    const ids = [...new Set(missing.map((p) => p.rule_id))].filter(
      (id) => !byId.has(id),
    );
    const byIdFetched = await mapLimit(ids, READ_CONCURRENCY, (id) =>
      api.getRuleById(id),
    );
    ids.forEach((id, i) => byId.set(id, byIdFetched[i] ?? null));
    for (const p of missing) {
      const rule = byId.get(p.rule_id) ?? null;
      if (!rule?.identifier) continue;
      compared.push({
        file: p.file_path,
        line: 0,
        key: rule.identifier,
        rule,
        block: null,
        propose: false,
        shown: compareRuleBlock(null, rule).status,
        item: {
          key: rule.identifier,
          file_path: p.file_path,
          status: placementStatusOf(compareRuleBlock(null, rule).status),
          rule_version: p.rule_version,
          content_hash: shortRuleHash(p.content_hash),
          // The block is gone from the file: no notice in it.
          notice: false,
        },
      });
    }

    // Ancestry (R4, C4/C14): never publish over a newer commit's report.
    // One git call per distinct stored commit (round 3 F-110).
    const descends = new Map<string, boolean | null>();
    const isNewer = (from: string, last: string): boolean => {
      if (last === from) return false;
      if (!descends.has(last)) {
        descends.set(last, deps.git.isAncestor(from, last));
      }
      return descends.get(last) === true;
    };
    const toPublish: Array<{ c: Compared; line: CheckLine }> = [];
    for (const c of compared) {
      const last = storedBy.get(
        `${c.rule.id}\u0000${c.file}`,
      )?.last_checked_commit;
      if (last && isNewer(commit, last)) {
        lines.push({
          status: 'skipped_older_commit',
          file: c.file,
          line: c.line,
          key: c.key,
          note: `stored ${last.slice(0, 12)} descends from ${commit.slice(0, 12)}`,
        });
        continue;
      }
      const line: CheckLine = {
        status: c.shown,
        file: c.file,
        line: c.line,
        key: c.key,
      };
      lines.push(line);
      toPublish.push({ c, line });
    }

    // Keys the server stored no placement for (round 3 F-203): never
    // counted as published, and never given a pending version.
    const unknownToServer = new Set<string>();
    if (toPublish.length > 0) {
      const result = await api.reportPlacements({
        ref,
        commit,
        repo_full_name: repo,
        source: deps.env['GITHUB_ACTIONS'] === 'true' ? 'ci' : 'user',
        placements: toPublish.map(({ c }) => c.item),
      });
      for (const key of result.unknown_keys) unknownToServer.add(key);
      published.push(
        ...toPublish
          .map(({ c }) => c.item)
          .filter((item) => !unknownToServer.has(item.key)),
      );
      for (const key of result.unknown_keys) {
        lines.push({ status: 'unknown_key', file: '(server)', line: 0, key });
      }
      if (result.unknown_keys.length > 0) {
        // A publish the server did not fully store fails the run, with
        // --report too (round 4 F-057).
        stderr.push(
          `the server stored no placement for: ${result.unknown_keys.join(', ')}`,
        );
      }
    }

    const proposeFailed = await fileVersions(toPublish, unknownToServer);
    return done(proposeFailed || unknownToServer.size > 0 ? 2 : 0);
  } catch (error) {
    // An API failure is never read as "nothing to report".
    stderr.push(error instanceof Error ? error.message : String(error));
    return done(2);
  }
}

export async function rulesCheckHandler(
  this: LocalContext,
  flags: CheckFlags,
  target?: string,
): Promise<void> {
  const cwd = this.process.cwd();
  const result = await executeCheck(flags, target, {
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
