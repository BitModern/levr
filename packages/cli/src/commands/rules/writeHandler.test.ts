/**
 * internal D9.4: `levr rules write`, driven through injected fakes. The
 * refusal table asserts, for every refusal before the write, that the file
 * was left byte-identical and nothing was published; the writer never
 * publishes a placement (round 4 F-002).
 */
import type { KnownRuleHash } from '@levr/shared';
import {
  chmod,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { parseRuleTags } from '@levr/shared';
import { computeRuleContentHash } from '@levr/shared/text';
import { describe, expect, it, vi } from 'vitest';

import type { RemoteRule, RulesApi } from './rules-api.js';
import type { RulesGit } from './rules-git.js';
import {
  executeWrite,
  writeFileAtomic,
  type WriteDeps,
  type WriteFlags,
} from './writeHandler.js';

const ROOT = '/repo';
const h = (title: string, body: string) => computeRuleContentHash(title, body);
const short = (hash: string) => hash.slice(0, 12);

function rule(body: string, over: Partial<RemoteRule> = {}): RemoteRule {
  return {
    id: 'id-1',
    identifier: 'RULE-1',
    status: 'active',
    version: 2,
    content_hash: h('Title', body),
    title: 'Title',
    body,
    ...over,
  };
}

const tag = (body: string, version = 1, title = 'Title') =>
  `<!-- levr:rule RULE-1 v${version} ${short(h(title, body))} -->`;

function setup(opts: {
  file?: string | null;
  remote?: RemoteRule | null;
  env?: NodeJS.ProcessEnv;
  writeFails?: boolean;
  root?: string | null;
}) {
  const store = new Map<string, string>();
  if (opts.file !== null && opts.file !== undefined)
    store.set(`${ROOT}/CLAUDE.md`, opts.file);
  const api = {
    getRuleByKey: vi.fn(() => Promise.resolve(opts.remote ?? null)),
    getRuleById: vi.fn(() => Promise.resolve(null)),
    listPlacements: vi.fn(() => Promise.resolve([])),
    reportPlacements: vi.fn(() =>
      Promise.resolve({ unknown_keys: [] as string[] }),
    ),
    knownHashes: vi.fn((_id: string) =>
      Promise.resolve([] as KnownRuleHash[] | null),
    ),
    proposeVersion: vi.fn(() =>
      Promise.resolve({
        outcome: 'filed' as 'filed' | 'open' | 'rejected' | null,
        decision_identifier: 'DEC-1' as string | null,
      }),
    ),
  } satisfies RulesApi;
  const git: RulesGit = {
    root: () => (opts.root === undefined ? ROOT : opts.root),
    listMarkdown: () => [],
    changedMarkdown: () => [],
    headCommit: () => 'c'.repeat(40),
    currentRef: () => 'refs/heads/main',
    defaultBranch: () => 'main',
    remoteBranchCommit: () => null,
    isAncestor: () => null,
    lastChange: () => null,
    repoFullName: () => 'owner/repo',
  };
  const writeFile = vi.fn((p: string, t: string) => {
    if (opts.writeFails) return Promise.reject(new Error('EACCES'));
    store.set(p, t);
    return Promise.resolve();
  });
  const readFile = vi.fn((p: string) =>
    store.has(p)
      ? Promise.resolve(store.get(p) as string)
      : Promise.reject(new Error('ENOENT')),
  );
  const connect = vi.fn(
    (): Promise<RulesApi | null> => Promise.resolve(api as RulesApi),
  );
  const deps: WriteDeps = {
    cwd: ROOT,
    env: opts.env ?? {},
    git,
    readFile,
    writeFile,
    connect,
    hash: h,
  };
  return {
    deps,
    api,
    writeFile,
    readFile,
    connect,
    read: () => store.get(`${ROOT}/CLAUDE.md`),
  };
}

const flags = (over: Partial<WriteFlags> = {}): WriteFlags => ({
  file: 'CLAUDE.md',
  publish: false,
  ...over,
});

describe('levr rules write (internal D9.4)', () => {
  it('rewrites a stale item from Levr and changes only that item', async () => {
    const before = [
      '# Rules',
      '',
      '- Untagged neighbour stays.',
      `- **Title** Old body. See [#a](docs/dev/lessons-learned.md#a). ${tag('Old body.')}`,
      '- Another neighbour.',
      '',
    ].join('\n');
    const s = setup({ file: before, remote: rule('New body.') });
    const out = await executeWrite('RULE-1', flags(), s.deps);
    expect(out.exitCode).toBe(0);
    const after = s.read() as string;
    // The evidence suffix is kept; the neighbours are untouched.
    expect(after).toBe(
      before.replace(
        `Old body. See [#a](docs/dev/lessons-learned.md#a). ${tag('Old body.')}`,
        `New body. See [#a](docs/dev/lessons-learned.md#a). ${tag('New body.', 2)}`,
      ),
    );
    expect(out.stdout).toContain(
      'placement to publish from the default branch',
    );
    expect(s.api.reportPlacements).not.toHaveBeenCalled();
  });

  it('a converged block gets a fresh tag and unchanged text', async () => {
    // The file already holds Levr's text (an accepted file edit); the tag is behind.
    const text = '- **Title** Accepted\n  edit. ';
    const before = `${text}${tag('Original.')}\n`;
    const s = setup({ file: before, remote: rule('Accepted edit.') });
    const out = await executeWrite('RULE-1', flags(), s.deps);
    expect(out.exitCode).toBe(0);
    const after = s.read() as string;
    expect(after.startsWith(text)).toBe(true);
    expect(after).toBe(`${text}${tag('Accepted edit.', 2)}\n`);
  });

  it('a conflict leaves the file byte-identical and writes nothing', async () => {
    const before = `- **Title** Edited here. ${tag('Original.')}\n`;
    const s = setup({ file: before, remote: rule('Changed in Levr.') });
    const out = await executeWrite('RULE-1', flags(), s.deps);
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toContain('conflict');
    expect(s.writeFile).not.toHaveBeenCalled();
    expect(s.read()).toBe(before);
    expect(s.api.reportPlacements).not.toHaveBeenCalled();
  });

  it('an edited block is never overwritten', async () => {
    const before = `- **Title** Edited here. ${tag('Original.', 2)}\n`;
    const s = setup({ file: before, remote: rule('Original.') });
    const out = await executeWrite('RULE-1', flags(), s.deps);
    expect(out.exitCode).toBe(1);
    expect(s.writeFile).not.toHaveBeenCalled();
  });

  it('refuses when the file cannot be read', async () => {
    const s = setup({ file: null, remote: rule('Body.') });
    const out = await executeWrite('RULE-1', flags(), s.deps);
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toContain('cannot read');
    expect(s.writeFile).not.toHaveBeenCalled();
    expect(s.api.getRuleByKey).not.toHaveBeenCalled();
  });

  it("refuses when the file's tags are malformed", async () => {
    const before = '- **x** y <!-- levr:rule RULE-2 v1 nothex -->\n';
    const s = setup({ file: before, remote: rule('Body.') });
    const out = await executeWrite('RULE-1', flags(), s.deps);
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toContain('malformed');
    expect(s.writeFile).not.toHaveBeenCalled();
  });

  it('inserts a new item under a section, after its last bullet', async () => {
    const before = '# A\n\n## Lessons\n\n- one\n- two\n\n## Next\n\ntext\n';
    const s = setup({ file: before, remote: rule('Body.') });
    const out = await executeWrite(
      'RULE-1',
      flags({ section: 'Lessons' }),
      s.deps,
    );
    expect(out.exitCode).toBe(0);
    expect(s.read()).toBe(
      `# A\n\n## Lessons\n\n- one\n- two\n- **Title** Body. ${tag('Body.', 2)}\n\n## Next\n\ntext\n`,
    );
  });

  it('never records a placement: --publish is refused before anything runs (round 4 F-002)', async () => {
    const s = setup({
      file: '# A\n',
      remote: rule('Body.'),
      env: { GITHUB_REF: 'refs/heads/main' },
    });
    const out = await executeWrite('RULE-1', flags({ publish: true }), s.deps);
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain(
      '--publish records a placement only for committed files',
    );
    expect(out.stderr).toContain('levr rules check --publish');
    // Nothing at all was read or written: not the file, not Levr.
    expect(s.readFile).not.toHaveBeenCalled();
    expect(s.connect).not.toHaveBeenCalled();
    expect(s.writeFile).not.toHaveBeenCalled();
    expect(s.api.reportPlacements).not.toHaveBeenCalled();
    expect(s.read()).toBe('# A\n');
  });

  it('a write prints the placement for a default-branch check to publish, and publishes nothing', async () => {
    const s = setup({ file: '# A\n', remote: rule('Body.') });
    const out = await executeWrite('RULE-1', flags(), s.deps);
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toBe(
      'inserted CLAUDE.md RULE-1 v2\n' +
        `placement to publish from the default branch: CLAUDE.md RULE-1 v2 ${short(h('Title', 'Body.'))} ` +
        '(commit, then run `levr rules check --publish` there)\n',
    );
    expect(s.api.reportPlacements).not.toHaveBeenCalled();
  });

  it('a failed write leaves the file as it was and prints no placement', async () => {
    const s = setup({ file: '# A\n', remote: rule('Body.'), writeFails: true });
    const out = await executeWrite('RULE-1', flags(), s.deps);
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toContain('writing CLAUDE.md failed: EACCES');
    expect(out.stdout).toBe('');
    expect(s.read()).toBe('# A\n');
    expect(s.api.reportPlacements).not.toHaveBeenCalled();
  });

  it.each<{
    name: string;
    key?: string;
    file?: string;
    publish?: boolean;
    root?: string | null;
    remote?: RemoteRule | null;
    arrange?: (s: ReturnType<typeof setup>) => void;
    code: 1 | 2;
    stderr: string;
  }>([
    {
      name: 'a key that is not RULE-n',
      key: 'bogus',
      code: 2,
      stderr: 'is not a RULE-n key',
    },
    {
      name: 'connect() failing',
      arrange: (s) => s.connect.mockResolvedValueOnce(null),
      code: 2,
      stderr: 'could not connect to Levr',
    },
    {
      name: 'the rule read failing',
      arrange: (s) =>
        s.api.getRuleByKey.mockRejectedValueOnce(new Error('boom')),
      code: 2,
      stderr: 'boom',
    },
    {
      name: 'a rule with no content hash',
      remote: rule('Body.', { content_hash: null }),
      code: 2,
      stderr: 'has no content hash in Levr',
    },
    {
      name: '--publish',
      publish: true,
      code: 2,
      stderr: 'only for committed files',
    },
    // Round 4 F-065: the checker scans only tracked .md files.
    {
      name: 'a file that is not .md',
      file: 'notes.txt',
      code: 1,
      stderr: 'is not an md file',
    },
    // Round 4 F-118: a placement path is always repo-relative.
    {
      name: 'a file outside the repository',
      file: '../other/CLAUDE.md',
      code: 1,
      stderr: 'is outside the repository',
    },
    {
      name: 'an absolute path outside the repository',
      file: '/elsewhere/CLAUDE.md',
      code: 1,
      stderr: 'is outside the repository',
    },
    {
      name: 'no git repository',
      root: null,
      code: 2,
      stderr: 'not inside a git repository',
    },
  ])(
    'refuses $name, leaving the file byte-identical (round 4 F-117)',
    async (row) => {
      const before = `- **Title** Old body. ${tag('Old body.')}\n`;
      const s = setup({
        file: before,
        remote: row.remote === undefined ? rule('New body.') : row.remote,
        root: row.root,
      });
      row.arrange?.(s);
      const out = await executeWrite(
        row.key ?? 'RULE-1',
        flags({ file: row.file ?? 'CLAUDE.md', publish: row.publish ?? false }),
        s.deps,
      );
      expect(out.exitCode).toBe(row.code);
      expect(out.stderr).toContain(row.stderr);
      expect(out.stderr).toContain('the file was not changed');
      expect(s.writeFile).not.toHaveBeenCalled();
      expect(s.read()).toBe(before);
      expect(s.api.reportPlacements).not.toHaveBeenCalled();
    },
  );

  it('an in-sync block is left alone', async () => {
    const before = `- **Title** Body. ${tag('Body.', 2)}\n`;
    const s = setup({ file: before, remote: rule('Body.') });
    const out = await executeWrite('RULE-1', flags(), s.deps);
    expect(out.exitCode).toBe(0);
    expect(s.writeFile).not.toHaveBeenCalled();
  });

  it('an unknown key is refused', async () => {
    const s = setup({ file: '# A\n', remote: null });
    const out = await executeWrite('RULE-1', flags(), s.deps);
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toContain('unknown_key');
  });
  it('a suspended rule is replaced by the notice and the tag gains the marker, keeping the old version and hash', async () => {
    const before = [
      '# Rules',
      '',
      '- Neighbour stays.',
      `- **Title** Old body. See [#a](docs/dev/lessons-learned.md#a). ${tag('Old body.')}`,
      '',
    ].join('\n');
    const s = setup({
      file: before,
      remote: rule('Old body.', { status: 'suspended', version: 3 }),
    });
    const out = await executeWrite('RULE-1', flags(), s.deps);
    expect(out.exitCode).toBe(0);
    const oldHash = short(h('Title', 'Old body.'));
    expect(s.read()).toBe(
      [
        '# Rules',
        '',
        '- Neighbour stays.',
        // The evidence suffix stays after the notice (round 3 F-033).
        `- Suspended in Levr: RULE-1 v1; do not apply. See [#a](docs/dev/lessons-learned.md#a). <!-- levr:rule RULE-1 v1 ${oldHash} suspended -->`,
        '',
      ].join('\n'),
    );
    // The placement to publish is the suspended block: the old version and hash.
    expect(out.stdout).toContain(
      `placement to publish from the default branch: CLAUDE.md RULE-1 v1 ${oldHash} `,
    );
    expect(s.api.reportPlacements).not.toHaveBeenCalled();
  });

  it('a suspended rule whose block was edited locally and never filed is refused as a conflict, and the edit is kept (PR #4858 review)', async () => {
    // The tag still names the old text; the file holds an edit nobody filed.
    const before = `- **Title** Edited here, not yet filed. ${tag('Old body.')}\n`;
    const s = setup({
      file: before,
      remote: rule('Old body.', { status: 'suspended', version: 3 }),
    });
    const out = await executeWrite('RULE-1', flags(), s.deps);
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toContain('RULE-1 at CLAUDE.md:1 is conflict');
    expect(s.writeFile).not.toHaveBeenCalled();
  });

  it('a marked block of a still-suspended rule is left alone', async () => {
    const oldHash = short(h('Title', 'Old body.'));
    const before = `- Suspended in Levr: RULE-1 v1; do not apply. <!-- levr:rule RULE-1 v1 ${oldHash} suspended -->\n`;
    const s = setup({
      file: before,
      remote: rule('Old body.', { status: 'suspended' }),
    });
    const out = await executeWrite('RULE-1', flags(), s.deps);
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toContain('suspended CLAUDE.md:1 RULE-1');
    expect(s.writeFile).not.toHaveBeenCalled();
  });

  it("a restored rule's marked block is rewritten with the current text, version and hash, marker cleared", async () => {
    const oldHash = short(h('Title', 'Old body.'));
    const before = `- Suspended in Levr: RULE-1 v1; do not apply. <!-- levr:rule RULE-1 v1 ${oldHash} suspended -->\n`;
    const s = setup({ file: before, remote: rule('Current body.') });
    const out = await executeWrite('RULE-1', flags(), s.deps);
    expect(out.exitCode).toBe(0);
    expect(s.read()).toBe(
      `- **Title** Current body. ${tag('Current body.', 2)}\n`,
    );
  });

  it('a suspended rule with no block in the file is not inserted', async () => {
    const s = setup({
      file: '# A\n',
      remote: rule('Body.', { status: 'suspended' }),
    });
    const out = await executeWrite('RULE-1', flags(), s.deps);
    expect(out.exitCode).toBe(1);
    expect(s.writeFile).not.toHaveBeenCalled();
  });

  it('rewrites a multi-paragraph, fenced rule into an item that parses back (internal)', async () => {
    const body = 'First para.\n\n```sh\nyarn test\n```';
    const before = `# Rules\n\n- **Title** Old body. ${tag('Old body.')}\n- Neighbour.\n`;
    const s = setup({ file: before, remote: rule(body) });
    const out = await executeWrite('RULE-1', flags(), s.deps);
    expect(out.exitCode).toBe(0);
    const after = s.read() as string;
    expect(after).toBe(
      `# Rules\n\n- **Title** First para.\n\n  \`\`\`sh\n  yarn test\n  \`\`\`\n  ${tag(body, 2)}\n- Neighbour.\n`,
    );
    const scan = parseRuleTags(after);
    expect(scan.malformed).toEqual([]);
    const [b] = scan.blocks;
    expect(b?.body).toBe(body);
    expect(computeRuleContentHash(b?.title, b?.body)).toBe(h('Title', body));
  });

  it('inserts a multi-paragraph rule as one parseable item', async () => {
    const body = 'One.\n\nTwo.';
    const s = setup({ file: '# A\n', remote: rule(body) });
    const out = await executeWrite('RULE-1', flags(), s.deps);
    expect(out.exitCode).toBe(0);
    const scan = parseRuleTags(s.read() as string);
    expect(scan.malformed).toEqual([]);
    expect(scan.blocks[0]?.body).toBe(body);
  });

  it('refuses to write an item that would not parse back', async () => {
    // A body that itself carries a rule tag can never be a clean block.
    const body = 'Mentions <!-- levr:rule RULE-9 v1 abcdef012345 --> inline.';
    const s = setup({ file: '# A\n', remote: rule(body) });
    const out = await executeWrite('RULE-1', flags(), s.deps);
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain('would not parse cleanly');
    expect(s.writeFile).not.toHaveBeenCalled();
  });

  it('rewriting a parent keeps its nested tagged rule as its own block (internal)', async () => {
    const child = `  - **Child** kept. <!-- levr:rule RULE-2 v1 ${short(h('Child', 'kept.'))} -->`;
    const before = `- **Title** Old body. ${tag('Old body.')}\n${child}\n`;
    const s = setup({ file: before, remote: rule('New body.') });
    const out = await executeWrite('RULE-1', flags(), s.deps);
    expect(out.exitCode).toBe(0);
    const after = s.read() as string;
    expect(after).toBe(
      `- **Title** New body. ${tag('New body.', 2)}\n${child}\n`,
    );
    expect(parseRuleTags(after).blocks.map((b) => b.key)).toEqual([
      'RULE-1',
      'RULE-2',
    ]);
  });

  it('a rule suspended then restored keeps its evidence suffix (round 3 F-033)', async () => {
    const evidence = 'See [#a](docs/dev/lessons-learned.md#a).';
    const before = `- **Title** Old body. ${evidence} ${tag('Old body.')}\n`;
    const s = setup({
      file: before,
      remote: rule('Old body.', { status: 'suspended' }),
    });
    expect((await executeWrite('RULE-1', flags(), s.deps)).exitCode).toBe(0);
    expect(s.read()).toContain(evidence);
    s.api.getRuleByKey.mockImplementation(() =>
      Promise.resolve(rule('New body.')),
    );
    expect((await executeWrite('RULE-1', flags(), s.deps)).exitCode).toBe(0);
    expect(s.read()).toBe(
      `- **Title** New body. ${evidence} ${tag('New body.', 2)}\n`,
    );
  });

  it('refuses a body that would parse back to other text than its tag hash (round 3 F-211)', async () => {
    // The trailing evidence link is read as the suffix and never hashed.
    const body = 'Do it. See [#a](docs/dev/lessons-learned.md#a).';
    const s = setup({ file: '# A\n', remote: rule(body) });
    const out = await executeWrite('RULE-1', flags(), s.deps);
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain('hash is not the one in its tag');
    expect(s.writeFile).not.toHaveBeenCalled();
  });

  it('refuses a body that would add a rule block of its own (round 3 F-211)', async () => {
    const body = `Intro.\n\n- **Other** x. <!-- levr:rule RULE-9 v1 ${short(h('Other', 'x.'))} -->`;
    const s = setup({ file: '# A\n', remote: rule(body) });
    const out = await executeWrite('RULE-1', flags(), s.deps);
    expect(out.exitCode).toBe(2);
    // The `added` arm names the block, never the mismatch text (round 4 F-034).
    expect(out.stderr).toContain('RULE-9 would appear');
    expect(s.writeFile).not.toHaveBeenCalled();
  });

  it('refuses a rewrite that would lose a neighbouring rule block (round 4 F-034)', async () => {
    // RULE-2's lone backtick pairs with one in RULE-1's new text: the code
    // span between them would swallow RULE-2's tag.
    const neighbour = `- **Other** a \` b. <!-- levr:rule RULE-2 v1 ${short(h('Other', 'a ` b.'))} -->`;
    const before = `${neighbour}\n- **Title** Old body. ${tag('Old body.')}\n`;
    expect(parseRuleTags(before).blocks.map((b) => b.key)).toEqual([
      'RULE-2',
      'RULE-1',
    ]);
    const s = setup({ file: before, remote: rule('New ` body.') });
    const out = await executeWrite('RULE-1', flags(), s.deps);
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain('RULE-2 would be lost');
    expect(s.writeFile).not.toHaveBeenCalled();
    expect(s.read()).toBe(before);
  });

  it('rewriting a parent whose tag follows a nested tagged rule keeps that rule (round 3 F-212)', async () => {
    const child = `  - **Child** kept. <!-- levr:rule RULE-2 v1 ${short(h('Child', 'kept.'))} -->`;
    const before = `- **Title** Old body.\n${child}\n\n  ${tag('Old body.')}\n- Neighbour.\n`;
    expect(parseRuleTags(before).blocks.map((b) => b.key)).toEqual([
      'RULE-1',
      'RULE-2',
    ]);
    const s = setup({ file: before, remote: rule('New body.') });
    const out = await executeWrite('RULE-1', flags(), s.deps);
    expect(out.exitCode).toBe(0);
    const after = s.read() as string;
    expect(after).toBe(
      `- **Title** New body.\n${child}\n\n  ${tag('New body.', 2)}\n- Neighbour.\n`,
    );
    const scan = parseRuleTags(after);
    expect(scan.malformed).toEqual([]);
    expect(scan.blocks.find((b) => b.key === 'RULE-1')?.body).toBe('New body.');
  });

  it('suspending a parent whose tag follows a nested tagged rule keeps that rule (round 3 F-212)', async () => {
    const child = `  - **Child** kept. <!-- levr:rule RULE-2 v1 ${short(h('Child', 'kept.'))} -->`;
    const before = `- **Title** Old body.\n${child}\n\n  ${tag('Old body.')}\n`;
    const s = setup({
      file: before,
      remote: rule('Old body.', { status: 'suspended' }),
    });
    const out = await executeWrite('RULE-1', flags(), s.deps);
    expect(out.exitCode).toBe(0);
    const scan = parseRuleTags(s.read() as string);
    expect(scan.malformed).toEqual([]);
    expect(scan.blocks.map((b) => [b.key, b.suspended])).toEqual([
      ['RULE-1', true],
      ['RULE-2', false],
    ]);
  });

  it('a section ends at a heading of its level, never at a # line in fenced code (round 3 F-210)', async () => {
    const before = [
      '## Lessons',
      '',
      '- one',
      '',
      '```sh',
      '# a shell comment, not a heading',
      '```',
      '',
      '- two',
      '',
      '### Detail',
      '',
      '- three',
      '',
      '## Next',
      '',
      '- other',
      '',
    ].join('\n');
    const s = setup({ file: before, remote: rule('Body.') });
    const out = await executeWrite(
      'RULE-1',
      flags({ section: 'Lessons' }),
      s.deps,
    );
    expect(out.exitCode).toBe(0);
    expect(s.read()).toBe(
      before.replace(
        '- three\n',
        `- three\n- **Title** Body. ${tag('Body.', 2)}\n`,
      ),
    );
    // A heading inside fenced code is never the section looked for.
    const fenced = setup({
      file: '```\n## Lessons\n```\n',
      remote: rule('Body.'),
    });
    const refused = await executeWrite(
      'RULE-1',
      flags({ section: 'Lessons' }),
      fenced.deps,
    );
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain('no heading');
  });

  it('the section scan is the one levr rules import uses (internal)', async () => {
    // A "```ts" line inside a fence is code, never the fence's close, and a
    // leading "## " in --section is ignored: import resolves the same way.
    const file = [
      '```md',
      '```ts',
      '## Lessons',
      '```',
      '',
      '## Lessons',
      '',
      '- one',
      '',
    ].join('\n');
    const s = setup({ file, remote: rule('Body.') });
    const out = await executeWrite(
      'RULE-1',
      flags({ section: '## Lessons' }),
      s.deps,
    );
    expect(out.exitCode).toBe(0);
    expect(s.read()).toBe(
      file.replace('- one\n', `- one\n- **Title** Body. ${tag('Body.', 2)}\n`),
    );
  });
});

describe('filed text and known hashes (PR #4858 manual test)', () => {
  const V2 = 'Original.';
  const MINE = 'Edited here.';
  const accepted = (body: string, version: number): KnownRuleHash => ({
    hash: h('Title', body),
    state: 'accepted',
    version,
  });
  const filed = (state: 'pending' | 'rejected'): KnownRuleHash => ({
    hash: h('Title', MINE),
    state,
    base_version: 2,
    decision_identifier: 'DEC-22',
    reason: state === 'rejected' ? 'not this wording' : null,
  });
  // check --propose moved the tag to the filed text at the version it
  // becomes once accepted: filed against v2, so v3.
  const proposed = `- **Title** ${MINE} ${tag(MINE, 3)}\n`;

  it('pending: left alone, naming the pending version', async () => {
    const s = setup({ file: proposed, remote: rule(V2, { version: 2 }) });
    s.api.knownHashes.mockResolvedValue([accepted(V2, 2), filed('pending')]);
    const out = await executeWrite('RULE-1', flags(), s.deps);
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toContain('pending CLAUDE.md:1 RULE-1');
    expect(out.stdout).toContain('pending version DEC-22');
    expect(s.writeFile).not.toHaveBeenCalled();
  });

  it('rejected: reverted to Levr, naming the rejection and its reason', async () => {
    const s = setup({ file: proposed, remote: rule(V2, { version: 2 }) });
    s.api.knownHashes.mockResolvedValue([accepted(V2, 2), filed('rejected')]);
    const out = await executeWrite('RULE-1', flags(), s.deps);
    expect(out.exitCode).toBe(0);
    expect(s.read()).toBe(`- **Title** ${V2} ${tag(V2, 2)}\n`);
    expect(out.stdout).toContain(
      "reverted to Levr's v2 (the filed version DEC-22 was rejected: not this wording)",
    );
  });

  it('accepted as v3: in sync, nothing to write (no commit for the tag)', async () => {
    const s = setup({ file: proposed, remote: rule(MINE, { version: 3 }) });
    s.api.knownHashes.mockResolvedValue([accepted(V2, 2), accepted(MINE, 3)]);
    const out = await executeWrite('RULE-1', flags(), s.deps);
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toContain('in_sync');
    expect(s.writeFile).not.toHaveBeenCalled();
  });

  it('an old tag over an accepted later version, Levr moved on: rewritten to the current version, never a conflict', async () => {
    const V4 = 'Changed in Levr.';
    const s = setup({
      file: `- **Title** ${MINE} ${tag(V2, 2)}\n`,
      remote: rule(V4, { version: 4 }),
    });
    s.api.knownHashes.mockResolvedValue([
      accepted(V2, 2),
      accepted(MINE, 3),
      accepted(V4, 4),
    ]);
    const out = await executeWrite('RULE-1', flags(), s.deps);
    expect(out.exitCode).toBe(0);
    expect(s.read()).toBe(`- **Title** ${V4} ${tag(V4, 4)}\n`);
  });

  it("a conflict is refused with its two ways out; --force takes Levr's text", async () => {
    const V3 = 'Changed in Levr.';
    const file = `- **Title** ${MINE} ${tag(V2, 2)}\n`;
    const refused = setup({ file, remote: rule(V3, { version: 3 }) });
    refused.api.knownHashes.mockResolvedValue([
      accepted(V2, 2),
      accepted(V3, 3),
    ]);
    const out = await executeWrite('RULE-1', flags(), refused.deps);
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toContain('is conflict');
    expect(out.stderr).toContain('levr rules check --propose');
    expect(out.stderr).toContain('--force');
    expect(refused.writeFile).not.toHaveBeenCalled();

    const forced = setup({ file, remote: rule(V3, { version: 3 }) });
    forced.api.knownHashes.mockResolvedValue([
      accepted(V2, 2),
      accepted(V3, 3),
    ]);
    const overwritten = await executeWrite(
      'RULE-1',
      flags({ force: true }),
      forced.deps,
    );
    expect(overwritten.exitCode).toBe(0);
    expect(forced.read()).toBe(`- **Title** ${V3} ${tag(V3, 3)}\n`);
    expect(overwritten.stdout).toContain(
      "overwritten with Levr's v3 (--force)",
    );
  });

  it('--force never touches an in-sync block', async () => {
    const s = setup({
      file: `- **Title** ${V2} ${tag(V2, 2)}\n`,
      remote: rule(V2, { version: 2 }),
    });
    const out = await executeWrite('RULE-1', flags({ force: true }), s.deps);
    expect(out.exitCode).toBe(0);
    expect(s.writeFile).not.toHaveBeenCalled();
  });
});

describe('--section that matches no heading', () => {
  const file = [
    '# Rules',
    '',
    '## Lessons Learned (stubs)',
    '',
    '- one',
    '',
    '## Sync Engine',
    '',
  ].join('\n');

  it('is refused, the file untouched, naming the close heading and --create-section', async () => {
    const s = setup({ file, remote: rule('Body.') });
    const out = await executeWrite(
      'RULE-1',
      flags({ section: 'Lessons Learned' }),
      s.deps,
    );
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toContain(
      'no heading "Lessons Learned" in CLAUDE.md; did you mean "Lessons Learned (stubs)"?',
    );
    expect(out.stderr).toContain('--create-section');
    expect(s.writeFile).not.toHaveBeenCalled();
  });

  it('with nothing close, lists the headings', async () => {
    const s = setup({ file, remote: rule('Body.') });
    const out = await executeWrite(
      'RULE-1',
      flags({ section: 'Deployment' }),
      s.deps,
    );
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toContain(
      'its headings are "Rules", "Lessons Learned (stubs)", "Sync Engine"',
    );
  });

  it('--create-section adds "## <section>" at the end holding the block', async () => {
    const s = setup({ file, remote: rule('Body.') });
    const out = await executeWrite(
      'RULE-1',
      flags({ section: 'Lessons Learned', 'create-section': true }),
      s.deps,
    );
    expect(out.exitCode).toBe(0);
    expect(s.read()).toBe(
      `${file.replace(/\n*$/, '')}\n\n## Lessons Learned\n\n- **Title** Body. ${tag('Body.', 2)}\n`,
    );
  });

  it('--create-section with an existing heading writes under it, adding none', async () => {
    const s = setup({ file, remote: rule('Body.') });
    const out = await executeWrite(
      'RULE-1',
      flags({ section: 'Lessons Learned (stubs)', 'create-section': true }),
      s.deps,
    );
    expect(out.exitCode).toBe(0);
    expect(s.read()).toBe(
      file.replace('- one\n', `- one\n- **Title** Body. ${tag('Body.', 2)}\n`),
    );
  });

  it('--create-section without --section is a usage error', async () => {
    const s = setup({ file, remote: rule('Body.') });
    const out = await executeWrite(
      'RULE-1',
      flags({ 'create-section': true }),
      s.deps,
    );
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain('--create-section needs --section');
  });
});

describe('writeFileAtomic (round 4 F-172)', () => {
  it('replaces the file and leaves no temporary file behind', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'levr-write-'));
    try {
      const file = path.join(dir, 'CLAUDE.md');
      await writeFile(file, 'old\n', 'utf-8');
      await writeFileAtomic(file, 'new\n');
      expect(await readFile(file, 'utf-8')).toBe('new\n');
      expect(await readdir(dir)).toEqual(['CLAUDE.md']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'a failed write leaves the original intact',
    async () => {
      const dir = await mkdtemp(path.join(tmpdir(), 'levr-write-'));
      const file = path.join(dir, 'CLAUDE.md');
      try {
        await writeFile(file, 'old\n', 'utf-8');
        // A read-only directory: the temporary file cannot be created.
        await chmod(dir, 0o500);
        await expect(writeFileAtomic(file, 'new\n')).rejects.toThrow();
        expect(await readFile(file, 'utf-8')).toBe('old\n');
        expect(await readdir(dir)).toEqual(['CLAUDE.md']);
      } finally {
        await chmod(dir, 0o700);
        await rm(dir, { recursive: true, force: true });
      }
    },
  );
});
