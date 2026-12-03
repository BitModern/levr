/**
 * internal D7.1, D7.4: `levr rules import`, driven through injected fakes.
 * Evidence comes only from the lessons doc or git; a bullet with neither is
 * skipped with no proposal and no tag; each proposed rule's tag is one inline
 * comment at the end of its bullet; the lesson text never changes; failures
 * leave the file (or the bullet) as it was.
 */
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { formatRuleBlock, parseRuleTags } from '@levr/shared';
import { computeRuleContentHash } from '@levr/shared/text';
import { format } from 'prettier';
import { describe, expect, it, vi } from 'vitest';

import {
  ImportGitError,
  ImportProposalError,
  bindingMismatch,
  createImportGit,
  executeImport,
  lessonsSections,
  readToolCall,
  resolveEvidence,
  writeImportFile,
  type ImportApi,
  type ImportDeps,
  type ImportFlags,
  type ImportProposal,
  type ImportRemoteRule,
  type ImportedRule,
} from './importHandler.js';

const ROOT = '/repo';
const CLAUDE = `${ROOT}/CLAUDE.md`;
const LESSONS = `${ROOT}/docs/dev/lessons-learned.md`;
const short = (hash: string) => hash.slice(0, 12);

const LESSONS_DOC = `# Lessons

<a id="promise-queue"></a>

## Async Operations Must Use Promise Queue Pattern (CRITICAL)

Found in internal and fixed by internal (see internal again).

<a id="merge-before-cap"></a>

## Merge Before Cap (internal F-001)

Story.
`;

const BULLET_QUEUE =
  '- **Async operations that can overlap MUST use a module-level promise queue**, never a boolean guard. See [#promise-queue](docs/dev/lessons-learned.md#promise-queue).';
const BULLET_CAP =
  '- **Capping a multi-source list: merge + sort ALL sources BEFORE the cap.** [→ story](docs/dev/lessons-learned.md#merge-before-cap).';
const BULLET_GIT = '- **Always use yarn**, never npm.';
const BULLET_NONE = '- **Prefer small PRs**, they review faster.';
const BULLET_MISSING_ANCHOR =
  '- **Ghost lesson** text. [→ story](docs/dev/lessons-learned.md#no-such-anchor).';

function claudeMd(bullets: string[]): string {
  return [
    '# Project',
    '',
    '## Lessons Learned (stubs)',
    '',
    'These rules cost hours. Full stories in [docs/dev/lessons-learned.md](docs/dev/lessons-learned.md).',
    '',
    ...bullets,
    '',
    '## Sync Engine',
    '',
    '- **Not a lesson**, never imported.',
    '',
  ].join('\n');
}

const FLAGS: ImportFlags = {
  file: 'CLAUDE.md',
  section: 'Lessons Learned (stubs)',
};

function setup(opts: {
  file: string | null;
  lessons?: string | null;
  commits?: Record<string, string>;
  propose?: (
    p: ImportProposal,
    n: number,
    store: Map<string, string>,
  ) => Promise<ImportedRule>;
  existing?: ImportRemoteRule | null;
  getRuleById?: (id: string) => Promise<ImportRemoteRule | null>;
  connect?: boolean;
  writeFails?: boolean;
  /** The lessons document exists but cannot be read (EACCES). */
  lessonsUnreadable?: boolean;
  /** Replaces the content hash; `n` counts its calls from 1. */
  hash?: (title: string, body: string, n: number) => string;
  appendTag?: ImportDeps['appendTag'];
  renderBlock?: ImportDeps['renderBlock'];
  gitFails?: boolean;
}) {
  const store = new Map<string, string>();
  if (opts.file !== null) store.set(CLAUDE, opts.file);
  if (opts.lessons !== null) store.set(LESSONS, opts.lessons ?? LESSONS_DOC);
  let n = 0;
  const proposals: ImportProposal[] = [];
  const api = {
    propose: vi.fn((p: ImportProposal) => {
      proposals.push(p);
      n += 1;
      if (opts.propose) return opts.propose(p, n, store);
      return Promise.resolve({
        id: `id-${n}`,
        identifier: `RULE-${40 + n}`,
        version: 1,
        content_hash: computeRuleContentHash(p.title, p.body),
      });
    }),
    getRuleById: vi.fn((id: string) =>
      opts.getRuleById
        ? opts.getRuleById(id)
        : Promise.resolve(opts.existing ?? null),
    ),
  } satisfies ImportApi;
  const connect = vi.fn(() =>
    Promise.resolve(opts.connect === false ? null : api),
  );
  const writeFile = vi.fn((p: string, text: string) => {
    if (opts.writeFails) return Promise.reject(new Error('disk full'));
    store.set(p, text);
    return Promise.resolve();
  });
  const introducingCommit = vi.fn((needle: string) => {
    if (opts.gitFails) throw new ImportGitError('git log failed: timed out');
    return opts.commits?.[needle] ?? null;
  });
  let hashes = 0;
  const deps: ImportDeps = {
    cwd: ROOT,
    git: {
      root: () => ROOT,
      repoFullName: () => 'BitModern/tq-llm-eval',
      introducingCommit,
    },
    readFile: (p) => {
      const text = store.get(p);
      if (p.endsWith(LESSONS) && opts.lessonsUnreadable) {
        return Promise.reject(
          Object.assign(new Error('EACCES: permission denied'), {
            code: 'EACCES',
          }),
        );
      }
      return text === undefined
        ? Promise.reject(
            Object.assign(new Error(`ENOENT ${path.basename(p)}`), {
              code: 'ENOENT',
            }),
          )
        : Promise.resolve(text);
    },
    writeFile,
    // The fake filesystem has no links: every path is its own real path.
    realpath: (p) => Promise.resolve(p),
    connect,
    hash: (title, body) => {
      hashes += 1;
      return opts.hash
        ? opts.hash(title, body, hashes)
        : computeRuleContentHash(title, body);
    },
    ...(opts.appendTag ? { appendTag: opts.appendTag } : {}),
    ...(opts.renderBlock ? { renderBlock: opts.renderBlock } : {}),
  };
  return { store, api, deps, proposals, connect, writeFile, introducingCommit };
}

/** The G1 count of a file: tagged bullets in the section, and stray tags. */
function g1(text: string) {
  const start = text.indexOf('## Lessons Learned');
  const rest = text.slice(start + 3);
  const end = rest.indexOf('\n## ');
  const sec = rest.slice(0, end < 0 ? rest.length : end);
  const tags = (
    sec.match(/ <!-- levr:rule RULE-\d+ v\d+ [0-9a-f]{12} -->$/gm) ?? []
  ).length;
  const stray = (sec.match(/<!-- \/?levr:rule/g) ?? []).length - tags;
  return { tags, stray };
}

const strip = (s: string) =>
  s.replace(/ <!-- levr:rule RULE-\d+ v\d+ [0-9a-f]{12} -->/g, '');

const REPO = 'BitModern/tq-llm-eval';
/** The binding the import proposes. */
const IMPORT_SCOPE = {
  agent: { any: true },
  repo: { value: REPO, repository_id: null },
  paths: { any: true },
};
const CAP_TITLE =
  'Capping a multi-source list: merge + sort ALL sources BEFORE the cap.';
const CAP_HASH = computeRuleContentHash(CAP_TITLE, '');

/** A stored rule repeating BULLET_CAP, adoptable unless overridden. */
function capRule(over: Partial<ImportRemoteRule> = {}): ImportRemoteRule {
  return {
    id: 'id-7',
    identifier: 'RULE-7',
    status: 'proposed',
    version: 1,
    content_hash: CAP_HASH,
    title: CAP_TITLE,
    body: '',
    kind: 'convention',
    scope: IMPORT_SCOPE,
    ...over,
  };
}

const duplicateOf = (id: string) => () =>
  Promise.reject(
    new ImportProposalError(
      409,
      'RULE_DUPLICATE_PROPOSAL',
      `RULE_DUPLICATE_PROPOSAL: repeats ${id}`,
      { id },
    ),
  );

describe('evidence resolution', () => {
  const lessons = lessonsSections(LESSONS_DOC);

  it('reads each anchor the lessons doc defines, with its section ENG ids', () => {
    expect(lessons.get('promise-queue')).toEqual(['internal', 'internal']);
    expect(lessons.get('merge-before-cap')).toEqual(['internal']);
  });

  it('takes the anchor and its ENG ids from the lessons doc', () => {
    const git = vi.fn(() => 'a'.repeat(40));
    expect(resolveEvidence(BULLET_QUEUE, 'x', lessons, git)).toEqual([
      expect.objectContaining({
        kind: 'doc',
        ref: 'docs/dev/lessons-learned.md#promise-queue',
      }),
      expect.objectContaining({ kind: 'issue', ref: 'internal' }),
      expect.objectContaining({ kind: 'issue', ref: 'internal' }),
    ]);
    // The doc is enough: git is never asked.
    expect(git).not.toHaveBeenCalled();
  });

  it('an anchor the doc does not define is not evidence: git is asked', () => {
    const sha = 'b'.repeat(40);
    expect(
      resolveEvidence(
        BULLET_MISSING_ANCHOR,
        'Ghost lesson',
        lessons,
        () => sha,
      ),
    ).toEqual([expect.objectContaining({ kind: 'commit', ref: sha })]);
  });

  it('a bullet with neither has no evidence', () => {
    expect(
      resolveEvidence(BULLET_NONE, 'Prefer small PRs', lessons, () => null),
    ).toBeNull();
  });
});

describe('levr rules import', () => {
  it('proposes one convention rule per bullet with evidence and tags each inline', async () => {
    const original = claudeMd([BULLET_QUEUE, BULLET_CAP]);
    const t = setup({ file: original });
    const out = await executeImport(FLAGS, t.deps);
    expect(out.stderr).toBe('');
    expect(out.exitCode).toBe(0);
    expect(t.api.propose).toHaveBeenCalledTimes(2);
    const { evidence, ...rest } = t.proposals[0] ?? { evidence: [] };
    expect(rest).toEqual({
      kind: 'convention',
      title:
        'Async operations that can overlap MUST use a module-level promise queue',
      body: ', never a boolean guard.',
      scope: {
        agent: { any: true },
        repo: { value: 'BitModern/tq-llm-eval', repository_id: null },
        paths: { any: true },
      },
    });
    expect(evidence.map((e) => e.ref)).toEqual([
      'docs/dev/lessons-learned.md#promise-queue',
      'internal',
      'internal',
    ]);
    const written = t.store.get(CLAUDE) as string;
    // One inline tag at the end of each bullet's last line; nothing else.
    expect(g1(written)).toEqual({ tags: 2, stray: 0 });
    expect(strip(written)).toBe(original);
    const scan = parseRuleTags(written);
    expect(scan.malformed).toEqual([]);
    for (const block of scan.blocks) {
      // The tag's hash IS the block's content hash.
      expect(
        short(computeRuleContentHash(block.title ?? '', block.body ?? '')),
      ).toBe(block.tagHash);
    }
    expect(out.report?.proposed.map((p) => p.key)).toEqual([
      'RULE-41',
      'RULE-42',
    ]);
    // Bullets outside the section are never imported.
    expect(written).toContain('- **Not a lesson**, never imported.\n');
  });

  it('binds the repository id when given', async () => {
    const t = setup({ file: claudeMd([BULLET_QUEUE]) });
    await executeImport({ ...FLAGS, 'repository-id': 'repo-uuid' }, t.deps);
    expect(t.proposals[0]?.scope.repo).toEqual({
      value: 'BitModern/tq-llm-eval',
      repository_id: 'repo-uuid',
    });
  });

  it('a bullet without evidence is skipped: no proposal call, no tag, reported', async () => {
    const original = claudeMd([BULLET_QUEUE, BULLET_NONE]);
    const t = setup({ file: original });
    const out = await executeImport(FLAGS, t.deps);
    expect(out.exitCode).toBe(0);
    expect(t.api.propose).toHaveBeenCalledTimes(1);
    expect(t.proposals[0]?.title).not.toContain('Prefer small PRs');
    expect(out.report?.skipped_no_evidence).toEqual([
      { line: 8, title: 'Prefer small PRs' },
    ]);
    expect(out.stdout).toContain('skipped_no_evidence line 8');
    const written = t.store.get(CLAUDE) as string;
    expect(written).toContain(`${BULLET_NONE}\n`);
    expect(g1(written).tags).toBe(1);
  });

  it('takes git log -S evidence when the bullet links no lesson', async () => {
    const sha = 'c'.repeat(40);
    const t = setup({
      file: claudeMd([BULLET_GIT]),
      commits: { 'Always use yarn': sha },
    });
    const out = await executeImport(FLAGS, t.deps);
    expect(out.exitCode).toBe(0);
    expect(t.introducingCommit).toHaveBeenCalledWith(
      'Always use yarn',
      'CLAUDE.md',
    );
    expect(t.proposals[0]?.evidence).toEqual([
      expect.objectContaining({ kind: 'commit', ref: sha }),
    ]);
  });

  it('a re-run proposes nothing and leaves the file as it is', async () => {
    const t = setup({ file: claudeMd([BULLET_QUEUE, BULLET_CAP]) });
    await executeImport(FLAGS, t.deps);
    const once = t.store.get(CLAUDE) as string;
    t.api.propose.mockClear();
    t.writeFile.mockClear();
    const again = await executeImport(FLAGS, t.deps);
    expect(again.exitCode).toBe(0);
    expect(t.api.propose).not.toHaveBeenCalled();
    expect(t.writeFile).not.toHaveBeenCalled();
    expect(t.store.get(CLAUDE)).toBe(once);
    expect(again.report?.already_tagged.map((a) => a.key)).toEqual([
      'RULE-41',
      'RULE-42',
    ]);
  });

  it('adopts the rule a duplicate refusal names when it holds the same content', async () => {
    const original = claudeMd([BULLET_CAP]);
    const title =
      'Capping a multi-source list: merge + sort ALL sources BEFORE the cap.';
    const hash = computeRuleContentHash(title, '');
    const t = setup({
      file: original,
      propose: () =>
        Promise.reject(
          new ImportProposalError(409, 'RULE_DUPLICATE_PROPOSAL', 'duplicate', {
            id: 'id-7',
          }),
        ),
      existing: capRule({ content_hash: hash, title }),
    });
    const out = await executeImport(FLAGS, t.deps);
    expect(out.exitCode).toBe(0);
    expect(out.report?.proposed).toEqual([
      expect.objectContaining({ key: 'RULE-7', how: 'adopted' }),
    ]);
    expect(t.store.get(CLAUDE)).toContain(
      `<!-- levr:rule RULE-7 v1 ${short(hash)} -->`,
    );
  });

  it('a duplicate of a rule with other content is a named failure', async () => {
    const original = claudeMd([BULLET_CAP]);
    const t = setup({
      file: original,
      propose: () =>
        Promise.reject(
          new ImportProposalError(
            409,
            'RULE_DUPLICATE_PROPOSAL',
            'HTTP 409 RULE_DUPLICATE_PROPOSAL: repeats RULE-7',
            { id: 'id-7' },
          ),
        ),
      existing: capRule({
        status: 'active',
        version: 2,
        content_hash: 'f'.repeat(64),
        title: 'Other',
        body: 'other',
      }),
    });
    const out = await executeImport(FLAGS, t.deps);
    expect(out.exitCode).toBe(1);
    expect(out.report?.failed[0]?.error).toContain('RULE_DUPLICATE_PROPOSAL');
    expect(t.writeFile).not.toHaveBeenCalled();
    expect(t.store.get(CLAUDE)).toBe(original);
  });

  it('a failed proposal leaves that bullet untouched, tags the others and exits non-zero', async () => {
    const original = claudeMd([BULLET_QUEUE, BULLET_CAP]);
    const t = setup({
      file: original,
      propose: (p, n) =>
        n === 1
          ? Promise.reject(
              new ImportProposalError(400, 'RULE_INVALID_PROPOSAL', 'too long'),
            )
          : Promise.resolve({
              id: 'id-2',
              identifier: 'RULE-50',
              version: 1,
              content_hash: computeRuleContentHash(p.title, p.body),
            }),
    });
    const out = await executeImport(FLAGS, t.deps);
    expect(out.exitCode).toBe(1);
    expect(out.report?.failed).toEqual([
      expect.objectContaining({ line: 7, error: 'too long' }),
    ]);
    expect(out.stderr).toContain('line 7');
    const written = t.store.get(CLAUDE) as string;
    expect(written).toContain(`${BULLET_QUEUE}\n`);
    expect(written).toContain('RULE-50');
    expect(strip(written)).toBe(original);
  });

  it('a rule whose hash differs from the bullet is not tagged', async () => {
    const original = claudeMd([BULLET_QUEUE]);
    const t = setup({
      file: original,
      propose: () =>
        Promise.resolve({
          id: 'id-1',
          identifier: 'RULE-9',
          version: 1,
          content_hash: '0'.repeat(64),
        }),
    });
    const out = await executeImport(FLAGS, t.deps);
    expect(out.exitCode).toBe(1);
    expect(out.report?.failed[0]?.error).toMatch(/content hash/);
    expect(t.writeFile).not.toHaveBeenCalled();
  });

  it('a malformed tag refuses the whole file before any proposal', async () => {
    const original = claudeMd([
      BULLET_QUEUE,
      '- **Bad tag** text. <!-- levr:rule RULE-3 v1 nothex -->',
    ]);
    const t = setup({ file: original });
    const out = await executeImport(FLAGS, t.deps);
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toMatch(/malformed rule tag/);
    expect(t.api.propose).not.toHaveBeenCalled();
    expect(t.connect).not.toHaveBeenCalled();
    expect(t.store.get(CLAUDE)).toBe(original);
  });

  it('an unreadable file or lessons doc is refused, nothing proposed', async () => {
    const missing = setup({ file: null });
    const out = await executeImport(FLAGS, missing.deps);
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toMatch(/cannot read CLAUDE.md/);
    expect(missing.api.propose).not.toHaveBeenCalled();

    const unreadable = setup({
      file: claudeMd([BULLET_QUEUE]),
      lessonsUnreadable: true,
    });
    const out2 = await executeImport(FLAGS, unreadable.deps);
    expect(out2.exitCode).toBe(1);
    expect(out2.stderr).toMatch(
      /cannot read docs\/dev\/lessons-learned.md: EACCES/,
    );
    expect(unreadable.api.propose).not.toHaveBeenCalled();
  });

  it('a repository without the lessons doc still imports with commit evidence (internal)', async () => {
    const sha = 'd'.repeat(40);
    const t = setup({
      file: claudeMd([BULLET_GIT]),
      lessons: null,
      commits: { 'Always use yarn': sha },
    });
    const out = await executeImport(FLAGS, t.deps);
    expect(out.exitCode).toBe(0);
    expect(t.proposals[0]?.evidence).toEqual([
      expect.objectContaining({ kind: 'commit', ref: sha }),
    ]);
  });

  it('a failed write leaves the file as it was and exits non-zero', async () => {
    const original = claudeMd([BULLET_QUEUE]);
    const t = setup({ file: original, writeFails: true });
    const out = await executeImport(FLAGS, t.deps);
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toMatch(/writing CLAUDE.md failed/);
    expect(t.store.get(CLAUDE)).toBe(original);
  });

  it('a section that is missing is refused', async () => {
    const t = setup({ file: claudeMd([BULLET_QUEUE]) });
    const out = await executeImport(
      { ...FLAGS, section: 'No Such Section' },
      t.deps,
    );
    expect(out.exitCode).toBe(2);
    expect(t.api.propose).not.toHaveBeenCalled();
  });

  // internal: each refusal before the file is read exits 2 and never
  // connects, proposes or writes.
  it.each<{
    name: string;
    flags: Partial<ImportFlags>;
    git?: Partial<ImportDeps['git']>;
    message: RegExp;
  }>([
    {
      name: 'a file outside the repository',
      flags: { file: '../elsewhere/CLAUDE.md' },
      message: /\.\.\/elsewhere\/CLAUDE\.md is outside the repository/,
    },
    {
      name: 'a file that is not an md file',
      flags: { file: 'CLAUDE.txt' },
      message: /CLAUDE\.txt is not an md file/,
    },
    {
      name: 'no git root',
      flags: {},
      git: { root: () => null },
      message: /not inside a git repository/,
    },
    {
      name: 'no repository name and no --repo',
      flags: {},
      git: { repoFullName: () => null },
      message: /cannot tell the repository: pass --repo owner\/name/,
    },
  ])(
    '$name is refused with exit 2 before anything is proposed or written',
    async ({ flags, git, message }) => {
      const original = claudeMd([BULLET_QUEUE]);
      const t = setup({ file: original });
      const deps: ImportDeps = { ...t.deps, git: { ...t.deps.git, ...git } };
      const out = await executeImport({ ...FLAGS, ...flags }, deps);
      expect(out.exitCode).toBe(2);
      expect(out.stderr).toMatch(message);
      expect(t.connect).not.toHaveBeenCalled();
      expect(t.api.propose).not.toHaveBeenCalled();
      expect(t.writeFile).not.toHaveBeenCalled();
      expect(t.store.get(CLAUDE)).toBe(original);
    },
  );

  // internal: a section bullet with no bold title is not a rule block: it is
  // reported as skipped_not_a_rule, never proposed, and left as it was.
  it('reports a plain bullet with no bold title as skipped_not_a_rule and leaves it untouched', async () => {
    const PLAIN = '- plain bullet, no bold title';
    const original = claudeMd([BULLET_QUEUE, PLAIN]);
    const t = setup({ file: original });
    const out = await executeImport(FLAGS, t.deps);
    expect(out.exitCode).toBe(0);
    const plainLine = original.split('\n').indexOf(PLAIN) + 1;
    expect(out.report?.skipped_not_a_rule).toEqual([
      { line: plainLine, text: 'plain bullet, no bold title' },
    ]);
    expect(t.api.propose).toHaveBeenCalledTimes(1);
    expect(t.api.propose).not.toHaveBeenCalledWith(
      expect.objectContaining({
        title: expect.stringContaining('plain bullet') as unknown,
      }),
    );
    const written = t.store.get(CLAUDE) ?? '';
    expect(written).toContain(`\n${PLAIN}\n`);
    expect(strip(written)).toBe(original);
  });

  // internal: no connection is a refusal with exit 2 and nothing written.
  it('a failed connection is refused with exit 2: nothing proposed or written', async () => {
    const original = claudeMd([BULLET_QUEUE]);
    const t = setup({ file: original, connect: false });
    const out = await executeImport(FLAGS, t.deps);
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toMatch(/could not connect to Levr/);
    expect(t.connect).toHaveBeenCalledTimes(1);
    expect(t.api.propose).not.toHaveBeenCalled();
    expect(t.writeFile).not.toHaveBeenCalled();
    expect(t.store.get(CLAUDE)).toBe(original);
  });

  // internal: a re-read that fails before writing refuses, names the
  // proposed rules and writes nothing.
  it('a failed re-read before writing is refused: nothing written, the proposed rules named', async () => {
    const t = setup({
      file: claudeMd([BULLET_QUEUE]),
      propose: (p, n, store) => {
        store.delete(CLAUDE);
        return Promise.resolve({
          id: `id-${n}`,
          identifier: `RULE-${40 + n}`,
          version: 1,
          content_hash: computeRuleContentHash(p.title, p.body),
        });
      },
    });
    const out = await executeImport(FLAGS, t.deps);
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toMatch(
      /cannot re-read CLAUDE\.md before writing: ENOENT CLAUDE\.md/,
    );
    expect(out.stderr).toMatch(/not tagged in the file: RULE-41; re-run/);
    expect(out.report?.proposed_untagged.map((b) => b.key)).toEqual([
      'RULE-41',
    ]);
    expect(t.api.propose).toHaveBeenCalledTimes(1);
    expect(t.writeFile).not.toHaveBeenCalled();
    expect(t.store.has(CLAUDE)).toBe(false);
  });

  it('--dry-run proposes nothing, writes nothing and never connects', async () => {
    const original = claudeMd([BULLET_QUEUE, BULLET_NONE]);
    const t = setup({ file: original });
    const out = await executeImport({ ...FLAGS, 'dry-run': true }, t.deps);
    expect(out.exitCode).toBe(0);
    expect(t.connect).not.toHaveBeenCalled();
    expect(t.writeFile).not.toHaveBeenCalled();
    expect(out.report?.would_propose).toHaveLength(1);
    expect(out.report?.skipped_no_evidence).toHaveLength(1);
  });

  it('the lesson text is unchanged once tags are stripped, also after prettier', async () => {
    const original = await format(claudeMd([BULLET_QUEUE, BULLET_CAP]), {
      parser: 'markdown',
    });
    const t = setup({ file: original });
    await executeImport(FLAGS, t.deps);
    const written = t.store.get(CLAUDE) as string;
    const formatted = await format(written, { parser: 'markdown' });
    expect(strip(formatted)).toBe(original);
    expect(g1(formatted)).toEqual({ tags: 2, stray: 0 });
    expect(parseRuleTags(formatted).malformed).toEqual([]);
  });
});

const SHA = 'd'.repeat(40);
const BULLET_FENCE = [
  '- **Run the matcher** when a config drives it:',
  '',
  '  ```sh',
  '  yarn lint',
  '  ```',
].join('\n');
const BULLET_LIST = [
  '- **Keep both sides in step**:',
  '  - the client',
  '  - the server',
].join('\n');

/** The import's tag grammar: any prefix appendRuleTag writes (internal). */
const stripAny = (s: string) =>
  s.replace(
    /(?: |\n\n?[ \t]*)<!-- levr:rule RULE-\d+ v\d+ [0-9a-f]{12}(?: suspended)? -->/g,
    '',
  );

describe('the checks before the file is written (internal)', () => {
  it('a rule whose rendered block does not round-trip is not tagged; nothing is written', async () => {
    const original = claudeMd([BULLET_QUEUE]);
    const t = setup({
      file: original,
      // The bullet's hash, then a rendered block that reads back otherwise.
      hash: (title, body, n) =>
        n === 1 ? computeRuleContentHash(title, body) : 'e'.repeat(64),
    });
    const out = await executeImport(FLAGS, t.deps);
    expect(out.exitCode).toBe(1);
    expect(out.report?.failed[0]?.error).toMatch(
      /does not round-trip through the rule block grammar/,
    );
    expect(t.writeFile).not.toHaveBeenCalled();
    expect(t.store.get(CLAUDE)).toBe(original);
  });

  // internal: the round trip runs before the proposal, so a bullet that
  // cannot round-trip leaves no proposal in Levr the file never tags.
  it('a bullet whose rendered block does not round-trip is never proposed', async () => {
    const t = setup({
      file: claudeMd([BULLET_QUEUE]),
      hash: (title, body, n) =>
        n === 1 ? computeRuleContentHash(title, body) : 'e'.repeat(64),
    });
    const out = await executeImport(FLAGS, t.deps);
    expect(out.exitCode).toBe(1);
    expect(out.report?.failed[0]?.error).toMatch(
      /does not round-trip through the rule block grammar/,
    );
    expect(t.api.propose).not.toHaveBeenCalled();
    expect(out.report?.proposed_untagged).toEqual([]);
  });

  it('a tagged file whose new tag does not read back as its rule is refused', async () => {
    const original = claudeMd([BULLET_QUEUE]);
    const t = setup({
      file: original,
      // Proposal and round trip agree; the re-parse of the tagged file not.
      hash: (title, body, n) =>
        n <= 2 ? computeRuleContentHash(title, body) : 'e'.repeat(64),
    });
    const out = await executeImport(FLAGS, t.deps);
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toContain('RULE-41 does not read back as its rule');
    expect(t.writeFile).not.toHaveBeenCalled();
    expect(t.store.get(CLAUDE)).toBe(original);
  });

  it('a tag that would change the lesson text is refused', async () => {
    const original = claudeMd([BULLET_QUEUE]);
    const t = setup({
      file: original,
      // A blank continuation line before the tag: the text would change.
      appendTag: (text, tag, indent = '  ') =>
        `${text}\n${indent}\n${indent}${tag}`,
    });
    const out = await executeImport(FLAGS, t.deps);
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toContain('the lesson text would change');
    expect(t.writeFile).not.toHaveBeenCalled();
    expect(t.store.get(CLAUDE)).toBe(original);
  });
});

describe('a refusal after proposing names the untagged rules (internal)', () => {
  it('a re-check refusal names each RULE-n now in Levr and says a re-run adopts it', async () => {
    const t = setup({
      file: claudeMd([BULLET_QUEUE, BULLET_CAP]),
      hash: (title, body, n) =>
        n <= 4 ? computeRuleContentHash(title, body) : 'e'.repeat(64),
    });
    const out = await executeImport(FLAGS, t.deps);
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toMatch(
      /2 rule\(s\) are in Levr but not tagged in the file: RULE-41, RULE-42; re-run the import to adopt/,
    );
    expect(out.report?.proposed_untagged.map((b) => b.key)).toEqual([
      'RULE-41',
      'RULE-42',
    ]);
    expect(out.report?.proposed).toEqual([]);
  });

  it('a failed write names them too', async () => {
    const t = setup({ file: claudeMd([BULLET_QUEUE]), writeFails: true });
    const out = await executeImport(FLAGS, t.deps);
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toMatch(/writing CLAUDE.md failed/);
    expect(out.stderr).toMatch(/not tagged in the file: RULE-41; re-run/);
    expect(out.report?.proposed_untagged.map((b) => b.key)).toEqual([
      'RULE-41',
    ]);
  });

  // internal: the refusal still prints the report on stdout.
  it('--json: the refusal prints the report, the untagged rules in it', async () => {
    const t = setup({ file: claudeMd([BULLET_QUEUE]), writeFails: true });
    const out = await executeImport({ ...FLAGS, json: true }, t.deps);
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toMatch(/writing CLAUDE.md failed/);
    const printed = JSON.parse(out.stdout) as {
      proposed_untagged: Array<{ key: string }>;
      failed: unknown[];
    };
    expect(printed.proposed_untagged.map((b) => b.key)).toEqual(['RULE-41']);
    expect(printed.failed).toEqual([]);
  });

  it('text mode: the refusal renders the report with each untagged rule', async () => {
    const t = setup({ file: claudeMd([BULLET_QUEUE]), writeFails: true });
    const out = await executeImport(FLAGS, t.deps);
    expect(out.exitCode).toBe(1);
    expect(out.stdout).toMatch(/^rules import: CLAUDE\.md /);
    expect(out.stdout).toMatch(
      /UNTAGGED line \d+: RULE-41 v1 [0-9a-f]{12} ".*" \(in Levr, not tagged in the file\)/,
    );
  });
});

describe('a file edited while the import runs (internal)', () => {
  it('is never overwritten: the import refuses with a non-zero exit', async () => {
    const original = claudeMd([BULLET_QUEUE]);
    const edited = `${original}\nA line saved by an editor meanwhile.\n`;
    const t = setup({
      file: original,
      propose: (p, n, store) => {
        store.set(CLAUDE, edited);
        return Promise.resolve({
          id: `id-${n}`,
          identifier: `RULE-${40 + n}`,
          version: 1,
          content_hash: computeRuleContentHash(p.title, p.body),
        });
      },
    });
    const out = await executeImport(FLAGS, t.deps);
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toContain(
      'CLAUDE.md changed while the import ran; it was not overwritten',
    );
    expect(out.stderr).toContain('RULE-41');
    expect(t.writeFile).not.toHaveBeenCalled();
    expect(t.store.get(CLAUDE)).toBe(edited);
  });
});

describe('a bullet ending in a fence or a nested list (internal)', () => {
  it.each([
    ['a fenced code block', BULLET_FENCE, 'Run the matcher'],
    ['a nested list', BULLET_LIST, 'Keep both sides in step'],
  ])(
    'ending in %s is tagged and the lesson text kept',
    async (_, bullet, title) => {
      const original = claudeMd([bullet]);
      const t = setup({ file: original, commits: { [title]: SHA } });
      const out = await executeImport(FLAGS, t.deps);
      expect(out.stderr).toBe('');
      expect(out.exitCode).toBe(0);
      const written = t.store.get(CLAUDE) as string;
      expect(written).not.toBe(original);
      expect(written).toContain('<!-- levr:rule RULE-41 v1 ');
      expect(stripAny(written)).toBe(original);
      const scan = parseRuleTags(written);
      expect(scan.malformed).toEqual([]);
      expect(scan.blocks.map((b) => b.key)).toEqual(['RULE-41']);
    },
  );
});

describe('one RULE-n tags one bullet (internal)', () => {
  it('two identical bullets: the first is tagged, the second is a named failure', async () => {
    const t = setup({
      file: claudeMd([BULLET_CAP, BULLET_CAP]),
      propose: (p, n) =>
        n === 1
          ? Promise.resolve({
              id: 'id-7',
              identifier: 'RULE-7',
              version: 1,
              content_hash: computeRuleContentHash(p.title, p.body),
            })
          : duplicateOf('id-7')(),
      existing: capRule(),
    });
    const out = await executeImport(FLAGS, t.deps);
    expect(out.exitCode).toBe(1);
    expect(out.report?.proposed.map((p) => p.key)).toEqual(['RULE-7']);
    expect(out.report?.failed).toEqual([
      expect.objectContaining({
        line: 8,
        error: expect.stringContaining(
          'RULE-7 already tags another bullet in this file',
        ) as string,
      }),
    ]);
    const written = t.store.get(CLAUDE) as string;
    expect(parseRuleTags(written).malformed).toEqual([]);
    expect(written.match(/levr:rule RULE-7 /g)).toHaveLength(1);
  });

  it('a bullet repeating a rule already tagged in the file is a named failure', async () => {
    const original = claudeMd([
      `${BULLET_CAP} <!-- levr:rule RULE-7 v1 ${short(CAP_HASH)} -->`,
      BULLET_CAP,
    ]);
    const t = setup({
      file: original,
      propose: duplicateOf('id-7'),
      existing: capRule(),
    });
    const out = await executeImport(FLAGS, t.deps);
    expect(out.exitCode).toBe(1);
    expect(out.report?.already_tagged.map((a) => a.key)).toEqual(['RULE-7']);
    expect(out.report?.failed[0]?.error).toContain(
      'RULE-7 already tags another bullet',
    );
    expect(t.writeFile).not.toHaveBeenCalled();
    expect(t.store.get(CLAUDE)).toBe(original);
  });
});

describe('adopting a duplicate (internal, internal)', () => {
  it.each([
    ['rejected', { status: 'rejected' as const }, 'RULE-7 is rejected'],
    ['suspended', { status: 'suspended' as const }, 'RULE-7 is suspended'],
    ['retired', { status: 'retired' as const }, 'RULE-7 is retired'],
    ['of another kind', { kind: 'guidance' }, 'RULE-7 is a guidance'],
    [
      'bound to an agent',
      { scope: { ...IMPORT_SCOPE, agent: { value: 'operator' } } },
      'bound to an agent',
    ],
    [
      'bound to paths',
      { scope: { ...IMPORT_SCOPE, paths: { value: ['apps/**'] } } },
      'bound to paths',
    ],
    [
      'bound to another repo',
      { scope: { ...IMPORT_SCOPE, repo: { value: 'Other/repo' } } },
      'bound to Other/repo',
    ],
    [
      'bound to any repo',
      { scope: { ...IMPORT_SCOPE, repo: { any: true } } },
      `not bound to ${REPO}`,
    ],
    [
      'bound to another repository id',
      {
        scope: {
          ...IMPORT_SCOPE,
          repo: { value: REPO, repository_id: 'other-id' },
        },
      },
      'repository id other-id',
    ],
    ['with no binding', { scope: null }, 'it has no binding'],
  ])(
    'a same-content rule %s is not adopted: a named failure, nothing written',
    async (_, over: Partial<ImportRemoteRule>, why) => {
      const original = claudeMd([BULLET_CAP]);
      const t = setup({
        file: original,
        propose: duplicateOf('id-7'),
        existing: capRule(over),
      });
      const out = await executeImport(FLAGS, t.deps);
      expect(out.exitCode).toBe(1);
      expect(out.report?.failed[0]?.error).toContain('RULE_DUPLICATE_PROPOSAL');
      expect(out.report?.failed[0]?.error).toContain(why);
      expect(out.report?.proposed).toEqual([]);
      expect(t.writeFile).not.toHaveBeenCalled();
      expect(t.store.get(CLAUDE)).toBe(original);
    },
  );

  it('adopts a same-content active convention bound as proposed, the repo name in any case', async () => {
    const t = setup({
      file: claudeMd([BULLET_CAP]),
      propose: duplicateOf('id-7'),
      existing: capRule({
        status: 'active',
        scope: {
          ...IMPORT_SCOPE,
          repo: { value: REPO.toLowerCase(), repository_id: null },
        },
      }),
    });
    const out = await executeImport(FLAGS, t.deps);
    expect(out.exitCode).toBe(0);
    expect(out.report?.proposed).toEqual([
      expect.objectContaining({ key: 'RULE-7', how: 'adopted' }),
    ]);
  });

  it('a duplicate whose read fails is a named failure', async () => {
    const original = claudeMd([BULLET_CAP]);
    const t = setup({
      file: original,
      propose: duplicateOf('id-7'),
      getRuleById: () => Promise.reject(new Error('HTTP 500')),
    });
    const out = await executeImport(FLAGS, t.deps);
    expect(out.exitCode).toBe(1);
    expect(out.report?.failed[0]?.error).toContain(
      'reading the duplicate failed: HTTP 500',
    );
    expect(t.writeFile).not.toHaveBeenCalled();
    expect(t.store.get(CLAUDE)).toBe(original);
  });

  it('bindingMismatch: the import binding with a repository id', () => {
    const want = {
      agent: { any: true as const },
      repo: { value: REPO, repository_id: 'repo-uuid' },
      paths: { any: true as const },
    };
    expect(
      bindingMismatch(
        { ...IMPORT_SCOPE, repo: { value: REPO, repository_id: 'repo-uuid' } },
        want,
      ),
    ).toBeNull();
    expect(bindingMismatch(IMPORT_SCOPE, want)).toMatch(/repository id null/);
  });
});

describe('a git failure is not "no evidence" (internal)', () => {
  it('the bullet fails with a non-zero exit; nothing is proposed for it', async () => {
    const original = claudeMd([BULLET_QUEUE, BULLET_GIT]);
    const t = setup({ file: original, gitFails: true });
    const out = await executeImport(FLAGS, t.deps);
    expect(out.exitCode).toBe(1);
    expect(out.report?.skipped_no_evidence).toEqual([]);
    expect(out.report?.failed).toEqual([
      expect.objectContaining({
        title: 'Always use yarn',
        error: expect.stringContaining('git log failed: timed out') as string,
      }),
    ]);
    // The bullet with lessons-doc evidence never asks git and is tagged.
    expect(t.proposals.map((p) => p.title)).toEqual([
      'Async operations that can overlap MUST use a module-level promise queue',
    ]);
    expect(out.stderr).toContain('line 8');
  });

  it('a dry run reports it and exits non-zero too', async () => {
    const t = setup({ file: claudeMd([BULLET_GIT]), gitFails: true });
    const out = await executeImport({ ...FLAGS, 'dry-run': true }, t.deps);
    expect(out.exitCode).toBe(1);
    expect(out.report?.failed).toHaveLength(1);
    expect(t.connect).not.toHaveBeenCalled();
  });
});

describe('createImportGit (internal, internal)', () => {
  const base = { root: () => ROOT, repoFullName: () => REPO };

  it('asks git log -S for the oldest commit of the needle in the file', () => {
    const run = vi.fn(() => `${SHA}\n${'e'.repeat(40)}\n`);
    const git = createImportGit(ROOT, run, base);
    expect(git.introducingCommit('Always use yarn', 'CLAUDE.md')).toBe(SHA);
    expect(run).toHaveBeenCalledWith(ROOT, [
      'log',
      '-SAlways use yarn',
      '--reverse',
      '--format=%H',
      '--',
      'CLAUDE.md',
    ]);
    expect(git.root()).toBe(ROOT);
    expect(git.repoFullName()).toBe(REPO);
  });

  it('an empty answer is "no commit"; a blank needle never runs git', () => {
    const run = vi.fn(() => '');
    const git = createImportGit(ROOT, run, base);
    expect(git.introducingCommit('Always use yarn', 'CLAUDE.md')).toBeNull();
    expect(git.introducingCommit('  ', 'CLAUDE.md')).toBeNull();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('a failing or garbled git throws ImportGitError, never "no commit"', () => {
    const failing = createImportGit(
      ROOT,
      () => {
        throw new Error('spawnSync git ETIMEDOUT');
      },
      base,
    );
    expect(() => failing.introducingCommit('x', 'CLAUDE.md')).toThrow(
      ImportGitError,
    );
    const garbled = createImportGit(ROOT, () => 'fatal: bad\n', base);
    expect(() => garbled.introducingCommit('x', 'CLAUDE.md')).toThrow(
      /not a commit/,
    );
  });

  it('the real runner throws on a non-zero git exit (a directory that is no repository)', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'levr-import-git-'));
    try {
      const git = createImportGit(dir, undefined, {
        root: () => dir,
        repoFullName: () => REPO,
      });
      expect(() => git.introducingCommit('x', 'CLAUDE.md')).toThrow(
        /git log failed/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('--section resolves as levr rules write resolves it (internal)', () => {
  it('a leading # run is ignored', async () => {
    const t = setup({ file: claudeMd([BULLET_QUEUE]) });
    const out = await executeImport(
      { ...FLAGS, section: '## Lessons Learned (stubs)' },
      t.deps,
    );
    expect(out.exitCode).toBe(0);
    expect(out.report?.proposed).toHaveLength(1);
  });

  it('a fence line with an info string inside a fence never closes it', async () => {
    const file = claudeMd([BULLET_QUEUE]).replace(
      '## Sync Engine',
      ['```md', '```ts', '## Not a heading', '```', '', '## Sync Engine'].join(
        '\n',
      ),
    );
    const t = setup({ file });
    const out = await executeImport(
      { ...FLAGS, section: 'Not a heading' },
      t.deps,
    );
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain('has no "Not a heading" heading');
  });
});

describe('the manage_rules answer (the propose adapter)', () => {
  const ok = {
    jsonrpc: '2.0',
    id: 1,
    result: {
      content: [{ type: 'text', text: 'Proposed rule' }],
      structuredContent: { id: 'rule-1', status: 'proposed' },
    },
  };

  it('reads a JSON body', () => {
    expect(readToolCall(JSON.stringify(ok))).toEqual({
      isError: false,
      text: 'Proposed rule',
      artifact: { id: 'rule-1', status: 'proposed' },
    });
  });

  it('reads an SSE body', () => {
    expect(
      readToolCall(`event: message\ndata: ${JSON.stringify(ok)}\n\n`)?.artifact,
    ).toEqual({ id: 'rule-1', status: 'proposed' });
  });

  it('reads a refusal with its code and duplicate', () => {
    const refused = {
      result: {
        isError: true,
        content: [{ text: 'RULE_DUPLICATE_PROPOSAL: repeats RULE-7' }],
        structuredContent: {
          error: true,
          code: 'RULE_DUPLICATE_PROPOSAL',
          duplicate_of: { id: 'id-7' },
        },
      },
    };
    expect(readToolCall(JSON.stringify(refused))).toMatchObject({
      isError: true,
      artifact: {
        code: 'RULE_DUPLICATE_PROPOSAL',
        duplicate_of: { id: 'id-7' },
      },
    });
  });

  it('an answer that is not a tool result reads as null, never as success', () => {
    expect(readToolCall('<html>bad gateway</html>')).toBeNull();
    expect(readToolCall(JSON.stringify({ jsonrpc: '2.0' }))).toBeNull();
  });
});

describe('a backtick line whose info string holds a backtick opens no fence (internal)', () => {
  it('the lesson bullets after a ```foo``` line are proposed and tagged', async () => {
    const original = claudeMd([
      '```foo``` is an inline span here, never a fence.',
      '',
      BULLET_QUEUE,
      BULLET_CAP,
    ]);
    const t = setup({ file: original });
    const out = await executeImport(FLAGS, t.deps);
    expect(out.stderr).toBe('');
    expect(out.exitCode).toBe(0);
    expect(t.proposals.map((p) => p.title)).toEqual([
      'Async operations that can overlap MUST use a module-level promise queue',
      CAP_TITLE,
    ]);
    const written = t.store.get(CLAUDE) as string;
    expect(strip(written)).toBe(original);
    expect(parseRuleTags(written).blocks.map((b) => b.key)).toEqual([
      'RULE-41',
      'RULE-42',
    ]);
  });
});

describe('the round trip with the real hash, before any connection (internal, internal)', () => {
  const H12 = 'abcdef012345';
  it.each<[string, NonNullable<ImportDeps['renderBlock']>]>([
    [
      'a malformed tag',
      (r) =>
        `${formatRuleBlock(r)}\n- **X** y <!-- levr:rule RULE-1 v1 nothex -->`,
    ],
    [
      'two blocks',
      (r) =>
        `${formatRuleBlock(r)}\n${formatRuleBlock({ ...r, key: 'RULE-99' })}`,
    ],
    [
      'a block with no title',
      () =>
        `- Suspended in Levr: RULE-0 v1; do not apply. <!-- levr:rule RULE-0 v1 ${H12} suspended -->`,
    ],
  ])(
    'a rendered block that reads back with %s is never proposed',
    async (_, renderBlock) => {
      const original = claudeMd([BULLET_QUEUE]);
      const t = setup({ file: original, renderBlock });
      const out = await executeImport(FLAGS, t.deps);
      expect(out.exitCode).toBe(1);
      expect(out.report?.failed).toEqual([
        expect.objectContaining({
          line: 7,
          error: expect.stringContaining(
            'does not round-trip through the rule block grammar',
          ) as string,
        }),
      ]);
      expect(t.api.propose).not.toHaveBeenCalled();
      // The check is pure: no connection is opened for it.
      expect(t.connect).not.toHaveBeenCalled();
      expect(t.writeFile).not.toHaveBeenCalled();
      expect(t.store.get(CLAUDE)).toBe(original);
    },
  );

  it('the default renderer round-trips the same bullet: it is proposed', async () => {
    const t = setup({ file: claudeMd([BULLET_QUEUE]) });
    const out = await executeImport(FLAGS, t.deps);
    expect(out.exitCode).toBe(0);
    expect(t.api.propose).toHaveBeenCalledTimes(1);
  });

  it('--dry-run reports a bullet that cannot round-trip as failed, not would_propose', async () => {
    const t = setup({
      file: claudeMd([BULLET_QUEUE, BULLET_CAP]),
      // Bullet 1 and its rendered block disagree; bullet 2 round-trips.
      hash: (title, body, n) =>
        n === 2 ? 'e'.repeat(64) : computeRuleContentHash(title, body),
    });
    const out = await executeImport({ ...FLAGS, 'dry-run': true }, t.deps);
    expect(out.exitCode).toBe(1);
    expect(out.report?.failed).toEqual([
      expect.objectContaining({
        line: 7,
        error: expect.stringContaining('does not round-trip') as string,
      }),
    ]);
    expect(out.report?.would_propose.map((p) => p.line)).toEqual([8]);
    expect(t.connect).not.toHaveBeenCalled();
  });
});

describe('adoptDuplicate names why it refuses (internal)', () => {
  it('a same-key rule with other content: "RULE-7 holds other content"', async () => {
    const original = claudeMd([BULLET_CAP]);
    const t = setup({
      file: original,
      propose: duplicateOf('id-7'),
      existing: capRule({ content_hash: 'f'.repeat(64) }),
    });
    const out = await executeImport(FLAGS, t.deps);
    expect(out.exitCode).toBe(1);
    expect(out.report?.failed[0]?.error).toContain(
      'not adopted: RULE-7 holds other content',
    );
    expect(t.writeFile).not.toHaveBeenCalled();
    expect(t.store.get(CLAUDE)).toBe(original);
  });

  it.each<[string, ImportRemoteRule | null]>([
    ['is not found', null],
    ['has no key', capRule({ identifier: null })],
    ['has no content hash', capRule({ content_hash: null })],
  ])(
    'a duplicate that %s: "cannot be read with its key"',
    async (_, existing) => {
      const original = claudeMd([BULLET_CAP]);
      const t = setup({
        file: original,
        propose: duplicateOf('id-7'),
        getRuleById: () => Promise.resolve(existing),
      });
      const out = await executeImport(FLAGS, t.deps);
      expect(out.exitCode).toBe(1);
      expect(out.report?.failed[0]?.error).toContain(
        'not adopted: the rule it repeats cannot be read with its key',
      );
      expect(out.report?.proposed).toEqual([]);
      expect(t.writeFile).not.toHaveBeenCalled();
      expect(t.store.get(CLAUDE)).toBe(original);
    },
  );
});

describe('git log -S in a shallow clone (internal)', () => {
  const base = { root: () => ROOT, repoFullName: () => REPO };
  function runner(opts: { shallow: string; parents: string }) {
    return vi.fn((_cwd: string, args: string[]) => {
      if (args[0] === 'log') return `${SHA}\n`;
      if (args[0] === 'rev-parse') return `${opts.shallow}\n`;
      if (args[0] === 'rev-list') return `${opts.parents}\n`;
      throw new Error(`unexpected git ${args.join(' ')}`);
    });
  }

  it('the graft boundary is never the introducing commit: a git failure naming the shallow clone', () => {
    const run = runner({ shallow: 'true', parents: SHA });
    const git = createImportGit(ROOT, run, base);
    expect(() => git.introducingCommit('Always use yarn', 'CLAUDE.md')).toThrow(
      ImportGitError,
    );
    expect(() => git.introducingCommit('Always use yarn', 'CLAUDE.md')).toThrow(
      /shallow clone.*--unshallow/,
    );
    expect(run).toHaveBeenCalledWith(ROOT, [
      'rev-parse',
      '--is-shallow-repository',
    ]);
    expect(run).toHaveBeenCalledWith(ROOT, [
      'rev-list',
      '--parents',
      '-n',
      '1',
      SHA,
    ]);
  });

  it('a commit with a parent inside a shallow clone is still the introducing commit', () => {
    const run = runner({
      shallow: 'true',
      parents: `${SHA} ${'e'.repeat(40)}`,
    });
    const git = createImportGit(ROOT, run, base);
    expect(git.introducingCommit('Always use yarn', 'CLAUDE.md')).toBe(SHA);
  });

  it('a root commit of a full clone is the introducing commit', () => {
    const run = runner({ shallow: 'false', parents: SHA });
    const git = createImportGit(ROOT, run, base);
    expect(git.introducingCommit('Always use yarn', 'CLAUDE.md')).toBe(SHA);
  });

  it('a commit with a parent never asks whether the clone is shallow', () => {
    const run = runner({
      shallow: 'true',
      parents: `${SHA} ${'e'.repeat(40)}`,
    });
    const git = createImportGit(ROOT, run, base);
    expect(git.introducingCommit('Always use yarn', 'CLAUDE.md')).toBe(SHA);
    expect(run).not.toHaveBeenCalledWith(
      ROOT,
      expect.arrayContaining(['rev-parse']),
    );
  });

  it('an answer that is neither true nor false is a git failure', () => {
    const run = runner({ shallow: '--is-shallow-repository', parents: SHA });
    const git = createImportGit(ROOT, run, base);
    expect(() => git.introducingCommit('Always use yarn', 'CLAUDE.md')).toThrow(
      ImportGitError,
    );
  });
});

/**
 * internal / internal: the outside-the-repository guard on a real
 * filesystem. A file whose real path leaves the repository root, whether
 * named by an absolute path or reached through an in-repo symlink, is refused
 * with exit 2 before anything is proposed, and the outside file is unchanged.
 */
describe.skipIf(process.platform === 'win32')(
  'import refuses a file outside the repository on a real filesystem (internal)',
  () => {
    function realRepo() {
      const repo = mkdtempSync(path.join(tmpdir(), 'levr-import-repo-'));
      const outside = mkdtempSync(path.join(tmpdir(), 'levr-import-outside-'));
      mkdirSync(path.join(repo, 'docs', 'dev'), { recursive: true });
      writeFileSync(
        path.join(repo, 'docs', 'dev', 'lessons-learned.md'),
        LESSONS_DOC,
      );
      const outsideFile = path.join(outside, 'outside.md');
      const original = claudeMd([BULLET_QUEUE]);
      writeFileSync(outsideFile, original);
      const propose = vi.fn((p: ImportProposal) =>
        Promise.resolve({
          id: 'id-1',
          identifier: 'RULE-41',
          version: 1,
          content_hash: computeRuleContentHash(p.title, p.body),
        }),
      );
      const api = {
        propose,
        getRuleById: vi.fn(() => Promise.resolve(null)),
      } satisfies ImportApi;
      const connect = vi.fn(() => Promise.resolve(api));
      const writeFile = vi.fn(writeImportFile);
      const deps: ImportDeps = {
        cwd: repo,
        git: {
          root: () => repo,
          repoFullName: () => REPO,
          introducingCommit: () => null,
        },
        readFile: (p) => readFile(p, 'utf-8'),
        writeFile,
        connect,
        hash: computeRuleContentHash,
      };
      const cleanup = () => {
        rmSync(repo, { recursive: true, force: true });
        rmSync(outside, { recursive: true, force: true });
      };
      return {
        repo,
        outsideFile,
        original,
        deps,
        api,
        connect,
        writeFile,
        cleanup,
      };
    }

    it.each<{ name: string; file: (r: ReturnType<typeof realRepo>) => string }>(
      [
        {
          name: 'an absolute path outside the root',
          file: (r) => r.outsideFile,
        },
        {
          name: 'an in-repo symlink to a .md outside the root',
          file: (r) => {
            symlinkSync(r.outsideFile, path.join(r.repo, 'LINKED.md'));
            return 'LINKED.md';
          },
        },
        {
          name: 'a path through an in-repo symlinked directory outside the root',
          file: (r) => {
            symlinkSync(
              path.dirname(r.outsideFile),
              path.join(r.repo, 'shared'),
            );
            return 'shared/outside.md';
          },
        },
      ],
    )(
      'refuses $name with exit 2: nothing proposed, the target unchanged (outside the repository)',
      async ({ file }) => {
        const r = realRepo();
        try {
          const name = file(r);
          const out = await executeImport({ ...FLAGS, file: name }, r.deps);
          expect(out.exitCode).toBe(2);
          expect(out.stderr).toMatch(/outside the repository/);
          expect(r.connect).not.toHaveBeenCalled();
          expect(r.api.propose).not.toHaveBeenCalled();
          expect(r.writeFile).not.toHaveBeenCalled();
          expect(readFileSync(r.outsideFile, 'utf-8')).toBe(r.original);
        } finally {
          r.cleanup();
        }
      },
    );

    it('still writes through an in-repo symlink to an in-repo target', async () => {
      const r = realRepo();
      try {
        const target = path.join(r.repo, 'AGENTS.md');
        writeFileSync(target, r.original);
        symlinkSync('AGENTS.md', path.join(r.repo, 'CLAUDE.md'));
        const out = await executeImport(FLAGS, r.deps);
        expect(out.stderr).toBe('');
        expect(out.exitCode).toBe(0);
        expect(r.api.propose).toHaveBeenCalledTimes(1);
        expect(lstatSync(path.join(r.repo, 'CLAUDE.md')).isSymbolicLink()).toBe(
          true,
        );
        expect(g1(readFileSync(target, 'utf-8'))).toEqual({
          tags: 1,
          stray: 0,
        });
        expect(readFileSync(r.outsideFile, 'utf-8')).toBe(r.original);
      } finally {
        r.cleanup();
      }
    });
  },
);

describe('writeImportFile keeps a symlink and the file mode (internal)', () => {
  it.skipIf(process.platform === 'win32')(
    'writes through a symlinked CLAUDE.md to its target, keeping the mode',
    async () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'levr-import-write-'));
      try {
        const target = path.join(dir, 'AGENTS.md');
        const link = path.join(dir, 'CLAUDE.md');
        writeFileSync(target, 'old\n');
        chmodSync(target, 0o640);
        symlinkSync('AGENTS.md', link);
        await writeImportFile(link, 'new\n', dir);
        expect(lstatSync(link).isSymbolicLink()).toBe(true);
        expect(readFileSync(target, 'utf-8')).toBe('new\n');
        expect(statSync(target).mode & 0o7777).toBe(0o640);
        // No temporary file is left behind.
        expect(readdirSync(dir).sort()).toEqual(['AGENTS.md', 'CLAUDE.md']);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === 'win32')(
    'refuses a symlink whose target is outside the repository, leaving the target unchanged',
    async () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'levr-import-write-'));
      const outside = mkdtempSync(path.join(tmpdir(), 'levr-import-outside-'));
      try {
        const target = path.join(outside, 'outside.md');
        writeFileSync(target, 'old\n');
        const link = path.join(dir, 'CLAUDE.md');
        symlinkSync(target, link);
        await expect(writeImportFile(link, 'new\n', dir)).rejects.toThrow(
          /outside the repository/,
        );
        expect(readFileSync(target, 'utf-8')).toBe('old\n');
        expect(readdirSync(outside)).toEqual(['outside.md']);
      } finally {
        rmSync(dir, { recursive: true, force: true });
        rmSync(outside, { recursive: true, force: true });
      }
    },
  );

  // internal: the temporary file is created exclusively at an unpredictable
  // name, so a link planted at the old predictable name is never followed.
  it.skipIf(process.platform === 'win32')(
    'never follows a link planted at a temporary name',
    async () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'levr-import-write-'));
      try {
        const file = path.join(dir, 'CLAUDE.md');
        const victim = path.join(dir, 'victim.txt');
        writeFileSync(file, 'old\n');
        writeFileSync(victim, 'keep\n');
        chmodSync(victim, 0o600);
        const planted = `${file}.levr-${process.pid}.tmp`;
        symlinkSync(victim, planted);
        await writeImportFile(file, 'new\n', dir);
        expect(readFileSync(file, 'utf-8')).toBe('new\n');
        expect(readFileSync(victim, 'utf-8')).toBe('keep\n');
        expect(statSync(victim).mode & 0o7777).toBe(0o600);
        expect(lstatSync(planted).isSymbolicLink()).toBe(true);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it('keeps the mode of a plain file', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'levr-import-write-'));
    try {
      const file = path.join(dir, 'CLAUDE.md');
      writeFileSync(file, 'old\n');
      chmodSync(file, 0o600);
      await writeImportFile(file, 'new\n', dir);
      expect(readFileSync(file, 'utf-8')).toBe('new\n');
      expect(statSync(file).mode & 0o7777).toBe(0o600);
      expect(readdirSync(dir)).toEqual(['CLAUDE.md']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
