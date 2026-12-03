/**
 * internal D9.3: `levr rules check`, driven through injected git, file and
 * API fakes, so every assertion is on what would reach Levr.
 */
import { computeRuleContentHash } from '@levr/shared/text';
import type { KnownRuleHash } from '@levr/shared';
import { describe, expect, it, vi } from 'vitest';

import {
  executeCheck,
  type CheckDeps,
  type CheckFlags,
} from './checkHandler.js';
import type {
  PlacementReport,
  RemotePlacement,
  RemoteRule,
  RulesApi,
} from './rules-api.js';
import type { RulesGit } from './rules-git.js';

const ROOT = '/repo';
const h = (title: string, body: string) => computeRuleContentHash(title, body);
const short = (hash: string) => hash.slice(0, 12);

const C_OLD = 'a'.repeat(40);
const C_NEW = 'b'.repeat(40);

function rule(
  n: number,
  body: string,
  over: Partial<RemoteRule> = {},
): RemoteRule {
  return {
    id: `id-${n}`,
    identifier: `RULE-${n}`,
    status: 'active',
    version: 1,
    content_hash: h('Title', body),
    title: 'Title',
    body,
    ...over,
  };
}

function tagged(n: number, body: string, tagBody = body, version = 1): string {
  return `- **Title** ${body} <!-- levr:rule RULE-${n} v${version} ${short(h('Title', tagBody))} -->`;
}

interface Setup {
  files?: Record<string, string>;
  rules?: RemoteRule[];
  placements?: RemotePlacement[];
  env?: NodeJS.ProcessEnv;
  ref?: string | null;
  /** HEAD; null when it cannot be read. */
  head?: string | null;
  /** owner/name of origin; null when it cannot be told. */
  repo?: string | null;
  /** connect() fails (the failure is already reported). */
  connectFails?: boolean;
  /** Pairs "ancestor>descendant" that are true; a sha in `unknown` is absent. */
  ancestors?: string[];
  unknown?: string[];
  /** origin/<default>'s commit; defaults to HEAD (the commit is pushed). */
  remoteTip?: string | null;
  unknownKeysFromServer?: string[];
  /** Tracked md files that differ from HEAD; null when git status failed. */
  changed?: string[] | null;
}

function setup(s: Setup = {}) {
  const files = s.files ?? {};
  const rules = s.rules ?? [];
  const api = {
    getRuleByKey: vi.fn((key: string) =>
      Promise.resolve(rules.find((r) => r.identifier === key) ?? null),
    ),
    getRuleById: vi.fn((id: string) =>
      Promise.resolve(rules.find((r) => r.id === id) ?? null),
    ),
    listPlacements: vi.fn(
      (q: { repo_full_name: string; file_path_prefix?: string }) =>
        Promise.resolve(
          (s.placements ?? []).filter(
            (p) =>
              !q.file_path_prefix || p.file_path.startsWith(q.file_path_prefix),
          ),
        ),
    ),
    reportPlacements: vi.fn((_report: PlacementReport) =>
      Promise.resolve({
        unknown_keys: s.unknownKeysFromServer ?? [],
      }),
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
    root: () => ROOT,
    listMarkdown: (path) =>
      Object.keys(files).filter(
        (f) => !path || f === path || f.startsWith(`${path}/`),
      ),
    changedMarkdown: () => (s.changed === undefined ? [] : s.changed),
    headCommit: () => (s.head === undefined ? C_NEW : s.head),
    currentRef: () => (s.ref === undefined ? 'refs/heads/main' : s.ref),
    defaultBranch: () => 'main',
    remoteBranchCommit: () =>
      s.remoteTip === undefined
        ? s.head === undefined
          ? C_NEW
          : s.head
        : s.remoteTip,
    isAncestor: (a, b) =>
      (s.unknown ?? []).includes(a) || (s.unknown ?? []).includes(b)
        ? null
        : (s.ancestors ?? []).includes(`${a}>${b}`),
    lastChange: () => ({ commit: C_NEW, author: 'Dev <dev@example.com>' }),
    repoFullName: () => (s.repo === undefined ? 'owner/repo' : s.repo),
  };
  const connect = vi.fn(() =>
    Promise.resolve(s.connectFails ? null : (api as RulesApi)),
  );
  const deps: CheckDeps = {
    cwd: ROOT,
    env: s.env ?? {},
    git,
    readFile: (abs) => {
      const rel = abs.slice(ROOT.length + 1);
      const text = files[rel];
      return text === undefined
        ? Promise.reject(new Error('ENOENT'))
        : Promise.resolve(text);
    },
    writeFile: (abs, text) => {
      files[abs.slice(ROOT.length + 1)] = text;
      return Promise.resolve();
    },
    connect,
    hash: h,
  };
  return { deps, api, connect, files };
}

const flags = (over: Partial<CheckFlags> = {}): CheckFlags => ({
  report: true,
  publish: false,
  'no-remote': false,
  ...over,
});

const statuses = (lines: { status: string; key?: string }[]) =>
  lines.map((l) => `${l.status}${l.key ? ` ${l.key}` : ''}`);

describe('levr rules check (internal D9.3)', () => {
  it('compares each tagged block with Levr and prints its status', async () => {
    const { deps } = setup({
      files: {
        'CLAUDE.md': [
          '## Lessons',
          '',
          tagged(1, 'Same.'),
          tagged(2, 'Edited in file.', 'Original.'),
          tagged(3, 'Original.'),
          '',
        ].join('\n'),
      },
      rules: [
        rule(1, 'Same.'),
        rule(2, 'Original.'),
        rule(3, 'Newer.', { version: 2 }),
      ],
    });
    const out = await executeCheck(flags(), undefined, deps);
    expect(statuses(out.lines)).toEqual([
      'in_sync RULE-1',
      'edited RULE-2',
      'stale_version RULE-3',
    ]);
    expect(out.exitCode).toBe(0); // --report
    expect(out.stdout).toContain('(read-only)');
  });

  it('a read-only run writes nothing to Levr', async () => {
    const { deps, api } = setup({
      files: { 'CLAUDE.md': `${tagged(2, 'Edited.', 'Original.')}\n` },
      rules: [rule(2, 'Original.')],
    });
    const out = await executeCheck(flags(), undefined, deps);
    expect(statuses(out.lines)).toEqual(['edited RULE-2']);
    expect(api.reportPlacements).not.toHaveBeenCalled();
    expect(api.proposeVersion).not.toHaveBeenCalled();
    expect(api.listPlacements).not.toHaveBeenCalled();
    expect(out.published).toEqual([]);
  });

  it('without --report a non-in_sync block fails the run', async () => {
    const { deps } = setup({
      files: { 'a.md': `${tagged(2, 'Edited.', 'Original.')}\n` },
      rules: [rule(2, 'Original.')],
    });
    expect(
      (await executeCheck(flags({ report: false }), undefined, deps)).exitCode,
    ).toBe(1);
  });

  it('a malformed tag fails even with --report, and is reported with its line', async () => {
    const { deps } = setup({
      files: {
        'a.md': '# T\n\n- **x** y <!-- levr:rule RULE-1 v1 nothex -->\n',
      },
    });
    const out = await executeCheck(flags(), undefined, deps);
    expect(out.exitCode).toBe(1);
    expect(out.lines[0]).toMatchObject({
      status: 'malformed',
      file: 'a.md',
      line: 3,
    });
  });

  it('reports an untagged bullet beside tagged ones as untagged_candidate', async () => {
    const { deps } = setup({
      files: { 'a.md': `## L\n\n${tagged(1, 'Same.')}\n- **New** bullet.\n` },
      rules: [rule(1, 'Same.')],
    });
    const out = await executeCheck(flags(), undefined, deps);
    expect(out.lines).toContainEqual(
      expect.objectContaining({ status: 'untagged_candidate', line: 4 }),
    );
    expect(out.exitCode).toBe(0);
  });

  it('--no-remote validates syntax without calling Levr', async () => {
    const good = setup({ files: { 'a.md': `${tagged(1, 'Same.')}\n` } });
    const out = await executeCheck(
      flags({ 'no-remote': true }),
      undefined,
      good.deps,
    );
    expect(out.exitCode).toBe(0);
    expect(good.connect).not.toHaveBeenCalled();

    const bad = setup({
      files: { 'a.md': '- **x** y <!-- levr:rule RULE-1 -->\n' },
    });
    const outBad = await executeCheck(
      flags({ 'no-remote': true }),
      undefined,
      bad.deps,
    );
    expect(outBad.exitCode).toBe(1);
    expect(bad.connect).not.toHaveBeenCalled();
  });

  describe('a local --publish (round 3 F-202, internal)', () => {
    it('ignores a leftover GITHUB_REF outside GitHub Actions', async () => {
      const { deps, connect } = setup({
        files: { 'a.md': `${tagged(1, 'Same.')}\n` },
        rules: [rule(1, 'Same.')],
        ref: 'refs/heads/feature-x',
        env: { GITHUB_REF: 'refs/heads/main' },
      });
      const out = await executeCheck(flags({ publish: true }), undefined, deps);
      expect(out.exitCode).not.toBe(0);
      expect(out.stderr).toContain('PUBLISH_DEFAULT_BRANCH_ONLY');
      expect(connect).not.toHaveBeenCalled();
    });

    it('refuses a HEAD the remote default branch does not have', async () => {
      const { deps, connect } = setup({
        files: { 'a.md': `${tagged(1, 'Same.')}\n` },
        rules: [rule(1, 'Same.')],
        remoteTip: C_OLD,
      });
      const out = await executeCheck(flags({ publish: true }), undefined, deps);
      expect(out.exitCode).toBe(2);
      expect(out.stderr).toContain('is not on origin/main');
      expect(connect).not.toHaveBeenCalled();
    });

    it('refuses when origin/<default> cannot be read', async () => {
      const { deps, connect } = setup({
        files: { 'a.md': `${tagged(1, 'Same.')}\n` },
        rules: [rule(1, 'Same.')],
        remoteTip: null,
      });
      const out = await executeCheck(flags({ publish: true }), undefined, deps);
      expect(out.exitCode).toBe(2);
      expect(out.stderr).toContain('cannot read origin/main');
      expect(connect).not.toHaveBeenCalled();
    });

    it('publishes a HEAD that is already on the remote default branch', async () => {
      const { deps, connect } = setup({
        files: { 'a.md': `${tagged(1, 'Same.')}\n` },
        rules: [rule(1, 'Same.')],
        remoteTip: C_OLD,
        ancestors: [`${C_NEW}>${C_OLD}`],
      });
      const out = await executeCheck(flags({ publish: true }), undefined, deps);
      expect(out.exitCode).toBe(0);
      expect(connect).toHaveBeenCalled();
    });
  });

  it('publish is refused off the default branch', async () => {
    const { deps, connect, api } = setup({
      files: { 'a.md': `${tagged(1, 'Same.')}\n` },
      rules: [rule(1, 'Same.')],
      env: { GITHUB_REF: 'refs/pull/7/merge', GITHUB_ACTIONS: 'true' },
    });
    const out = await executeCheck(flags({ publish: true }), undefined, deps);
    expect(out.exitCode).not.toBe(0);
    expect(out.stderr).toContain('PUBLISH_DEFAULT_BRANCH_ONLY');
    // Refused before any file was read: no summary, so never a misleading
    // "no rule tags found" over a file that has one.
    expect(out.stdout).toBe('');
    // No API call of any kind, not even the connect.
    expect(connect).not.toHaveBeenCalled();
    expect(api.getRuleByKey).not.toHaveBeenCalled();
  });

  it('publish is refused when the default branch cannot be told', async () => {
    const { deps, connect } = setup({
      files: { 'a.md': `${tagged(1, 'Same.')}\n` },
      ref: null,
    });
    const out = await executeCheck(flags({ publish: true }), undefined, deps);
    expect(out.exitCode).toBe(1);
    expect(connect).not.toHaveBeenCalled();
  });

  it('publishes placements and files a pending version from the default branch', async () => {
    const { deps, api } = setup({
      files: {
        'CLAUDE.md': `${tagged(1, 'Same.')}\n${tagged(2, 'Edited.', 'Original.')}\n`,
      },
      rules: [rule(1, 'Same.'), rule(2, 'Original.')],
      env: {
        GITHUB_REF: 'refs/heads/main',
        GITHUB_REPOSITORY: 'owner/repo',
        GITHUB_ACTIONS: 'true',
      },
    });
    const out = await executeCheck(flags({ publish: true }), undefined, deps);
    expect(out.exitCode).toBe(0);
    expect(api.reportPlacements).toHaveBeenCalledWith(
      expect.objectContaining({
        ref: 'refs/heads/main',
        commit: C_NEW,
        repo_full_name: 'owner/repo',
        source: 'ci',
        placements: [
          expect.objectContaining({
            key: 'RULE-1',
            status: 'in_sync',
            file_path: 'CLAUDE.md',
          }),
          expect.objectContaining({ key: 'RULE-2', status: 'edited' }),
        ],
      }),
    );
    expect(api.proposeVersion).toHaveBeenCalledWith('id-2', {
      title: 'Title',
      body: 'Edited.',
      base_version: 1,
    });
    expect(out.proposed).toEqual(['RULE-2']);
  });

  describe('--propose files pending versions from any branch, recording no placement', () => {
    const offMain = { GITHUB_REF: 'refs/heads/feature-x' };

    it('files a pending version for an edited active block off the default branch, records no placement, and moves the tag to the filed text', async () => {
      const { deps, api, files } = setup({
        files: { 'CLAUDE.md': `${tagged(2, 'Edited.', 'Original.')}\n` },
        rules: [rule(2, 'Original.')],
        env: offMain,
        // An uncommitted edit is fine: nothing records the commit.
        changed: ['CLAUDE.md'],
      });
      const out = await executeCheck(flags({ propose: true }), undefined, deps);
      expect(out.exitCode).toBe(0);
      expect(api.proposeVersion).toHaveBeenCalledWith('id-2', {
        title: 'Title',
        body: 'Edited.',
        base_version: 1,
      });
      expect(api.reportPlacements).not.toHaveBeenCalled();
      expect(api.listPlacements).not.toHaveBeenCalled();
      expect(out.proposed).toEqual(['RULE-2']);
      expect(out.lines).toEqual([
        expect.objectContaining({
          status: 'edited',
          key: 'RULE-2',
          note: expect.stringContaining(
            'pending version filed DEC-1',
          ) as unknown,
        }),
      ]);
      expect(out.stdout).not.toContain('(read-only)');
      // The edit is not committed: no git log naming someone else's commit.
      expect(out.lines[0]?.note).toBe(
        'pending version filed DEC-1 (uncommitted); tag moved to the filed text',
      );
      // Only the tag changed: the filed text's hash, at the version it becomes
      // once accepted (filed against v1, so v2).
      expect(files['CLAUDE.md']).toBe(
        `${tagged(2, 'Edited.', 'Edited.', 2)}\n`,
      );
    });

    it('a block already filed (pending) is left alone by --propose: nothing filed again, the tag untouched', async () => {
      // Filed earlier with the base version in the tag (v1 over 'Edited.').
      const { deps, api, files } = setup({
        files: { 'CLAUDE.md': `${tagged(2, 'Edited.', 'Edited.', 1)}\n` },
        rules: [rule(2, 'Original.')],
        env: offMain,
      });
      api.knownHashes.mockResolvedValue([
        { hash: h('Title', 'Original.'), state: 'accepted', version: 1 },
        {
          hash: h('Title', 'Edited.'),
          state: 'pending',
          base_version: 1,
          decision_identifier: 'DEC-1',
          reason: null,
        },
      ]);
      api.proposeVersion.mockResolvedValueOnce({
        outcome: 'open',
        decision_identifier: 'DEC-1',
      });
      const out = await executeCheck(flags({ propose: true }), undefined, deps);
      expect(out.lines[0]?.status).toBe('pending');
      expect(files['CLAUDE.md']).toBe(
        `${tagged(2, 'Edited.', 'Edited.', 1)}\n`,
      );
    });

    it('a server too old to list known hashes files the version but moves no tag', async () => {
      const { deps, api, files } = setup({
        files: { 'CLAUDE.md': `${tagged(2, 'Edited.', 'Original.')}\n` },
        rules: [rule(2, 'Original.')],
        env: offMain,
      });
      api.knownHashes.mockResolvedValue(null);
      const out = await executeCheck(flags({ propose: true }), undefined, deps);
      expect(out.exitCode).toBe(0);
      expect(api.proposeVersion).toHaveBeenCalled();
      expect(files['CLAUDE.md']).toBe(`${tagged(2, 'Edited.', 'Original.')}\n`);
    });

    it('a version already open or already rejected is answered, never filed twice', async () => {
      for (const [outcome, says] of [
        [
          'open',
          'pending version already open DEC-1; tag moved to the filed text',
        ],
        // A rejected answer moves no tag: the text is not on its way in.
        [
          'rejected',
          'this version was already rejected DEC-1; reword it to file again',
        ],
      ] as const) {
        const { deps, api } = setup({
          files: { 'CLAUDE.md': `${tagged(2, 'Edited.', 'Original.')}\n` },
          rules: [rule(2, 'Original.')],
          env: offMain,
        });
        api.proposeVersion.mockResolvedValueOnce({
          outcome,
          decision_identifier: 'DEC-1',
        });
        const out = await executeCheck(
          flags({ propose: true }),
          undefined,
          deps,
        );
        expect(out.exitCode).toBe(0);
        expect(out.lines[0]?.note).toBe(says);
      }
    });

    it('proposes nothing for an in-sync block or an edited PROPOSED rule', async () => {
      const { deps, api } = setup({
        files: {
          'CLAUDE.md': [
            tagged(1, 'Same.'),
            tagged(3, 'Edited.', 'Original.'),
            '',
          ].join('\n'),
        },
        rules: [rule(1, 'Same.'), rule(3, 'Original.', { status: 'proposed' })],
        env: offMain,
      });
      const out = await executeCheck(flags({ propose: true }), undefined, deps);
      expect(out.exitCode).toBe(0);
      expect(api.proposeVersion).not.toHaveBeenCalled();
      expect(out.proposed).toEqual([]);
    });

    it('a refused version fails the run after every block was tried', async () => {
      const { deps, api } = setup({
        files: { 'CLAUDE.md': `${tagged(2, 'Edited.', 'Original.')}\n` },
        rules: [rule(2, 'Original.')],
        env: offMain,
      });
      api.proposeVersion.mockRejectedValueOnce(new Error('STALE_BASE'));
      const out = await executeCheck(flags({ propose: true }), undefined, deps);
      expect(out.exitCode).toBe(2);
      expect(out.lines[0]?.note).toBe('pending version not filed: STALE_BASE');
    });

    it("a conflict is filed against Levr's CURRENT version, and the tag moves to it", async () => {
      // Tag v1 'Original.'; the file says 'Mine.'; Levr moved to v2 'Theirs.'.
      const { deps, api, files } = setup({
        files: { 'CLAUDE.md': `${tagged(2, 'Mine.', 'Original.')}\n` },
        rules: [rule(2, 'Theirs.', { version: 2 })],
        env: offMain,
      });
      const out = await executeCheck(flags({ propose: true }), undefined, deps);
      expect(out.lines[0]?.status).toBe('conflict');
      expect(api.proposeVersion).toHaveBeenCalledWith('id-2', {
        title: 'Title',
        body: 'Mine.',
        base_version: 2,
      });
      // Filed against v2, so the tag reads v3.
      expect(files['CLAUDE.md']).toBe(`${tagged(2, 'Mine.', 'Mine.', 3)}\n`);
    });

    it('without --propose a conflict files nothing', async () => {
      const { deps, api } = setup({
        files: { 'CLAUDE.md': `${tagged(2, 'Mine.', 'Original.')}\n` },
        rules: [rule(2, 'Theirs.', { version: 2 })],
        env: offMain,
      });
      await executeCheck(flags(), undefined, deps);
      expect(api.proposeVersion).not.toHaveBeenCalled();
    });

    it('a block whose filed text waits is reported pending, and published as edited', async () => {
      const filedText: KnownRuleHash = {
        hash: h('Title', 'Mine.'),
        state: 'pending',
        base_version: 1,
        decision_identifier: 'DEC-22',
        reason: null,
      };
      const reported = setup({
        files: { 'CLAUDE.md': `${tagged(2, 'Mine.', 'Mine.')}\n` },
        rules: [rule(2, 'Original.')],
        env: offMain,
      });
      reported.api.knownHashes.mockResolvedValue([filedText]);
      const out = await executeCheck(flags(), undefined, reported.deps);
      expect(statuses(out.lines)).toEqual(['pending RULE-2']);

      const published = setup({
        files: { 'CLAUDE.md': `${tagged(2, 'Mine.', 'Mine.')}\n` },
        rules: [rule(2, 'Original.')],
        env: { GITHUB_REF: 'refs/heads/main', GITHUB_ACTIONS: 'true' },
      });
      published.api.knownHashes.mockResolvedValue([filedText]);
      await executeCheck(flags({ publish: true }), undefined, published.deps);
      expect(published.api.reportPlacements).toHaveBeenCalledWith(
        expect.objectContaining({
          placements: [
            expect.objectContaining({ key: 'RULE-2', status: 'edited' }),
          ],
        }),
      );
    });

    it('--propose with --no-remote is a usage error', async () => {
      const { deps } = setup({ files: { 'a.md': `${tagged(1, 'Same.')}\n` } });
      const out = await executeCheck(
        flags({ propose: true, 'no-remote': true }),
        undefined,
        deps,
      );
      expect(out.exitCode).toBe(2);
      expect(out.stderr).toContain('--propose needs Levr');
    });
  });

  describe('--publish records only the commit whose files it read (round 3 F-202)', () => {
    const env = {
      GITHUB_REF: 'refs/heads/main',
      GITHUB_REPOSITORY: 'owner/repo',
    };
    const files = { 'CLAUDE.md': `${tagged(1, 'Same.')}\n` };

    it('refuses when a tracked md file differs from HEAD, before any API call', async () => {
      const { deps, connect } = setup({
        files,
        rules: [rule(1, 'Same.')],
        env,
        changed: ['CLAUDE.md'],
      });
      const out = await executeCheck(flags({ publish: true }), undefined, deps);
      expect(out.exitCode).toBe(2);
      expect(out.stderr).toContain('these differ: CLAUDE.md');
      expect(connect).not.toHaveBeenCalled();
    });

    it('refuses when git status fails', async () => {
      const { deps, connect } = setup({
        files,
        rules: [rule(1, 'Same.')],
        env,
        changed: null,
      });
      const out = await executeCheck(flags({ publish: true }), undefined, deps);
      expect(out.exitCode).toBe(2);
      expect(out.stderr).toContain('git status failed');
      expect(connect).not.toHaveBeenCalled();
    });

    it('refuses when GITHUB_SHA is not the checked-out commit', async () => {
      const { deps, connect } = setup({
        files,
        rules: [rule(1, 'Same.')],
        env: { ...env, GITHUB_SHA: 'f'.repeat(40) },
      });
      const out = await executeCheck(flags({ publish: true }), undefined, deps);
      expect(out.exitCode).toBe(2);
      expect(out.stderr).toContain('is not the checked-out commit');
      expect(connect).not.toHaveBeenCalled();
    });

    it('a clean tree publishes with HEAD as the commit', async () => {
      const { deps, api } = setup({
        files,
        rules: [rule(1, 'Same.')],
        env: { ...env, GITHUB_SHA: C_NEW },
      });
      const out = await executeCheck(flags({ publish: true }), undefined, deps);
      expect(out.exitCode).toBe(0);
      // Not in GitHub Actions: the placement is the user's (round 4 F-099).
      expect(api.reportPlacements).toHaveBeenCalledWith(
        expect.objectContaining({ commit: C_NEW, source: 'user' }),
      );
    });

    it('refuses when HEAD cannot be read, before any API call (round 4 F-079)', async () => {
      const { deps, api, connect } = setup({
        files,
        rules: [rule(1, 'Same.')],
        env,
        head: null,
      });
      const out = await executeCheck(flags({ publish: true }), undefined, deps);
      expect(out.exitCode).toBe(2);
      expect(out.stderr).toContain('cannot read HEAD');
      expect(connect).not.toHaveBeenCalled();
      expect(api.getRuleByKey).not.toHaveBeenCalled();
      expect(api.reportPlacements).not.toHaveBeenCalled();
      expect(api.proposeVersion).not.toHaveBeenCalled();
    });

    it('refuses when the repository cannot be told (round 4 F-079)', async () => {
      const { deps, api } = setup({
        files,
        rules: [rule(1, 'Same.')],
        env: { GITHUB_REF: 'refs/heads/main' },
        repo: null,
      });
      const out = await executeCheck(flags({ publish: true }), undefined, deps);
      expect(out.exitCode).toBe(2);
      expect(out.stderr).toContain('cannot tell the repository');
      expect(api.reportPlacements).not.toHaveBeenCalled();
      expect(api.proposeVersion).not.toHaveBeenCalled();
    });

    it('fails when Levr cannot be reached (round 4 F-079)', async () => {
      const { deps, api } = setup({
        files,
        rules: [rule(1, 'Same.')],
        env,
        connectFails: true,
      });
      const out = await executeCheck(flags({ publish: true }), undefined, deps);
      expect(out.exitCode).toBe(2);
      expect(out.stderr).toContain('could not connect to Levr');
      expect(api.getRuleByKey).not.toHaveBeenCalled();
      expect(api.reportPlacements).not.toHaveBeenCalled();
      expect(api.proposeVersion).not.toHaveBeenCalled();
    });

    it('--publish with --no-remote is refused before anything runs (round 4 F-009)', async () => {
      const { deps, connect } = setup({ files, env });
      const out = await executeCheck(
        flags({ publish: true, 'no-remote': true }),
        undefined,
        deps,
      );
      expect(out.exitCode).toBe(2);
      expect(out.stderr).toContain('cannot be combined with --no-remote');
      expect(connect).not.toHaveBeenCalled();
      expect(out.lines).toEqual([]);
    });

    it('a read-only run does not care about a dirty tree', async () => {
      const { deps } = setup({
        files,
        rules: [rule(1, 'Same.')],
        changed: ['CLAUDE.md'],
      });
      const out = await executeCheck(flags(), undefined, deps);
      expect(out.exitCode).toBe(0);
    });
  });

  it("records a suspended rule's blocks as suspended and files nothing for a marked block", async () => {
    const marked = `- Suspended in Levr: RULE-2 v1; do not apply. <!-- levr:rule RULE-2 v1 ${short(h('Title', 'Original.'))} suspended -->`;
    const { deps, api } = setup({
      files: {
        // RULE-1 unmarked (the writer has not run yet); RULE-2 marked, its
        // notice text differs from the rule and has no bold title.
        'CLAUDE.md': `${tagged(1, 'Same.')}\n${marked}\n`,
      },
      rules: [
        rule(1, 'Same.', { status: 'suspended' }),
        rule(2, 'Original.', { status: 'suspended' }),
      ],
      env: { GITHUB_REF: 'refs/heads/main', GITHUB_REPOSITORY: 'owner/repo' },
    });
    const out = await executeCheck(
      flags({ publish: true, report: false }),
      undefined,
      deps,
    );
    expect(statuses(out.lines)).toEqual([
      'suspended RULE-1',
      'suspended RULE-2',
    ]);
    expect(out.lines.some((l) => l.status === 'malformed')).toBe(false);
    // suspended never fails the run: the pre-push hook only warns.
    expect(out.exitCode).toBe(0);
    expect(api.reportPlacements).toHaveBeenCalledWith(
      expect.objectContaining({
        placements: [
          // F-022: the marker travels as `notice`, so the server never
          // reads an unmarked block's text as the notice, or the reverse.
          expect.objectContaining({
            key: 'RULE-1',
            status: 'suspended',
            notice: false,
          }),
          expect.objectContaining({
            key: 'RULE-2',
            status: 'suspended',
            notice: true,
          }),
        ],
      }),
    );
    expect(api.proposeVersion).not.toHaveBeenCalled();
    expect(out.proposed).toEqual([]);
  });

  it('a marked block of a restored rule reads stale_version and files nothing', async () => {
    const marked = `- Suspended in Levr: RULE-2 v1; do not apply. <!-- levr:rule RULE-2 v1 ${short(h('Title', 'Original.'))} suspended -->`;
    const { deps, api } = setup({
      files: { 'CLAUDE.md': `${marked}\n` },
      rules: [rule(2, 'Original.')],
      env: { GITHUB_REF: 'refs/heads/main', GITHUB_REPOSITORY: 'owner/repo' },
    });
    const out = await executeCheck(flags({ publish: true }), undefined, deps);
    expect(statuses(out.lines)).toEqual(['stale_version RULE-2']);
    expect(api.proposeVersion).not.toHaveBeenCalled();
    // F-022: reported as the notice, whatever version its tag names.
    expect(api.reportPlacements).toHaveBeenCalledWith(
      expect.objectContaining({
        placements: [
          expect.objectContaining({
            key: 'RULE-2',
            status: 'stale_version',
            notice: true,
          }),
        ],
      }),
    );
  });

  it('an edited block of a proposed rule files no pending version', async () => {
    const { deps, api } = setup({
      files: { 'a.md': `${tagged(2, 'Edited.', 'Original.')}\n` },
      rules: [rule(2, 'Original.', { status: 'proposed' })],
    });
    const out = await executeCheck(flags({ publish: true }), undefined, deps);
    expect(statuses(out.lines)).toEqual(['edited RULE-2']);
    expect(api.reportPlacements).toHaveBeenCalledTimes(1);
    expect(api.proposeVersion).not.toHaveBeenCalled();
  });

  it('a deleted file marks its placements missing', async () => {
    const { deps, api } = setup({
      files: { 'CLAUDE.md': `${tagged(1, 'Same.')}\n` },
      rules: [rule(1, 'Same.'), rule(5, 'Gone.')],
      placements: [
        {
          rule_id: 'id-5',
          rule_version: 1,
          content_hash: h('Title', 'Gone.'),
          repo_full_name: 'owner/repo',
          file_path: 'docs/deleted.md',
          status: 'in_sync',
          last_checked_commit: null,
        },
      ],
    });
    const out = await executeCheck(flags({ publish: true }), undefined, deps);
    expect(statuses(out.lines)).toContain('missing RULE-5');
    const sent = api.reportPlacements.mock.calls[0]?.[0] as {
      placements: { key: string; status: string; file_path: string }[];
    };
    expect(sent.placements).toContainEqual(
      expect.objectContaining({
        key: 'RULE-5',
        status: 'missing',
        file_path: 'docs/deleted.md',
      }),
    );
  });

  it('a path-scoped run marks nothing outside its path', async () => {
    const { deps, api } = setup({
      files: {
        'docs/a.md': `${tagged(1, 'Same.')}\n`,
        'CLAUDE.md': `${tagged(2, 'Two.')}\n`,
      },
      rules: [
        rule(1, 'Same.'),
        rule(2, 'Two.'),
        rule(6, 'Six.'),
        rule(9, 'Nine.'),
      ],
      placements: [
        // CLAUDE.md is outside docs/: never marked missing by a docs run.
        {
          rule_id: 'id-6',
          rule_version: 1,
          content_hash: h('Title', 'Six.'),
          repo_full_name: 'owner/repo',
          file_path: 'CLAUDE.md',
          status: 'in_sync',
          last_checked_commit: null,
        },
        // docs-old/ shares the string prefix `docs`, so the server's prefix
        // filter returns it: only the path-scope guard keeps it out of a
        // docs run (round 3 F-010).
        {
          rule_id: 'id-9',
          rule_version: 1,
          content_hash: h('Title', 'Nine.'),
          repo_full_name: 'owner/repo',
          file_path: 'docs-old/x.md',
          status: 'in_sync',
          last_checked_commit: null,
        },
      ],
    });
    const out = await executeCheck(flags({ publish: true }), 'docs', deps);
    expect(statuses(out.lines)).toEqual(['in_sync RULE-1']);
    const sent = api.reportPlacements.mock.calls[0]?.[0] as {
      placements: { file_path: string }[];
    };
    expect(sent.placements.map((p) => p.file_path)).toEqual(['docs/a.md']);
    expect(api.listPlacements).toHaveBeenCalledWith({
      repo_full_name: 'owner/repo',
      file_path_prefix: 'docs',
    });
  });

  it('a run on an ancestor of the stored commit publishes nothing', async () => {
    const { deps, api } = setup({
      files: { 'a.md': `${tagged(2, 'Edited.', 'Original.')}\n` },
      rules: [rule(2, 'Original.')],
      head: C_OLD,
      // The stored commit descends from ours: a newer run already reported.
      ancestors: [`${C_OLD}>${C_NEW}`],
      placements: [
        {
          rule_id: 'id-2',
          rule_version: 1,
          content_hash: h('Title', 'Original.'),
          repo_full_name: 'owner/repo',
          file_path: 'a.md',
          status: 'in_sync',
          last_checked_commit: C_NEW,
        },
      ],
    });
    const out = await executeCheck(flags({ publish: true }), undefined, deps);
    expect(out.exitCode).toBe(0);
    expect(statuses(out.lines)).toEqual(['skipped_older_commit RULE-2']);
    expect(api.reportPlacements).not.toHaveBeenCalled();
    expect(api.proposeVersion).not.toHaveBeenCalled();
  });

  it('a run on a descendant commit publishes', async () => {
    const { deps, api } = setup({
      files: { 'a.md': `${tagged(1, 'Same.')}\n` },
      rules: [rule(1, 'Same.')],
      head: C_NEW,
      ancestors: [`${C_OLD}>${C_NEW}`],
      placements: [
        {
          rule_id: 'id-1',
          rule_version: 1,
          content_hash: h('Title', 'Same.'),
          repo_full_name: 'owner/repo',
          file_path: 'a.md',
          status: 'in_sync',
          last_checked_commit: C_OLD,
        },
      ],
    });
    await executeCheck(flags({ publish: true }), undefined, deps);
    expect(api.reportPlacements).toHaveBeenCalledTimes(1);
  });

  it('a stored commit missing from the checkout does not block', async () => {
    const { deps, api } = setup({
      files: { 'a.md': `${tagged(1, 'Same.')}\n` },
      rules: [rule(1, 'Same.')],
      unknown: ['c'.repeat(40)],
      placements: [
        {
          rule_id: 'id-1',
          rule_version: 1,
          content_hash: h('Title', 'Same.'),
          repo_full_name: 'owner/repo',
          file_path: 'a.md',
          status: 'in_sync',
          last_checked_commit: 'c'.repeat(40),
        },
      ],
    });
    await executeCheck(flags({ publish: true }), undefined, deps);
    expect(api.reportPlacements).toHaveBeenCalledTimes(1);
  });

  it('an unknown key is reported and never written', async () => {
    const { deps, api } = setup({
      files: { 'a.md': `${tagged(1, 'Same.')}\n${tagged(99, 'Elsewhere.')}\n` },
      rules: [rule(1, 'Same.')],
    });
    const out = await executeCheck(flags({ publish: true }), undefined, deps);
    expect(statuses(out.lines)).toContain('unknown_key RULE-99');
    const sent = api.reportPlacements.mock.calls[0]?.[0] as {
      placements: { key: string }[];
    };
    expect(sent.placements.map((p) => p.key)).toEqual(['RULE-1']);
  });

  it('an API failure is an error, never a quiet pass', async () => {
    const { deps, api } = setup({
      files: { 'a.md': `${tagged(1, 'Same.')}\n` },
    });
    api.getRuleByKey.mockRejectedValueOnce(new Error('HTTP 500'));
    const out = await executeCheck(flags(), undefined, deps);
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain('HTTP 500');
  });

  it('a failed git ls-files fails loudly and reports nothing (internal)', async () => {
    const { deps, api, connect } = setup({
      files: { 'CLAUDE.md': `${tagged(1, 'Same.')}\n` },
      rules: [rule(1, 'Same.')],
      placements: [
        {
          rule_id: 'id-1',
          rule_version: 1,
          content_hash: h('Title', 'Same.'),
          repo_full_name: 'owner/repo',
          file_path: 'CLAUDE.md',
          status: 'in_sync',
          last_checked_commit: null,
        },
      ],
    });
    deps.git = { ...deps.git, listMarkdown: () => null };
    const out = await executeCheck(flags({ publish: true }), undefined, deps);
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain('cannot list tracked files');
    expect(out.lines).toEqual([]);
    expect(connect).not.toHaveBeenCalled();
    expect(api.listPlacements).not.toHaveBeenCalled();
    expect(api.reportPlacements).not.toHaveBeenCalled();
  });

  it('an edited multi-paragraph block files its body without the item indentation', async () => {
    const body = 'Do this:\n\n```ts\n  keep();\n```';
    const fileBody = 'Do this now:\n\n  ```ts\n    keep();\n  ```';
    const { deps, api } = setup({
      files: {
        'a.md': `- **Title** ${fileBody}\n  <!-- levr:rule RULE-2 v1 ${short(h('Title', body))} -->\n`,
      },
      // Levr is at v3 with the same text (a scope change put the tag
      // behind): the version is filed against v3, the one this run read
      // (round 3 F-002), never the tag's v1.
      rules: [rule(2, body, { version: 3 })],
    });
    const out = await executeCheck(flags({ publish: true }), undefined, deps);
    expect(out.exitCode).toBe(0);
    expect(api.proposeVersion).toHaveBeenCalledWith('id-2', {
      title: 'Title',
      body: 'Do this now:\n\n```ts\n  keep();\n```',
      base_version: 3,
    });
  });

  it('a file that failed to scan drives no missing placement (internal)', async () => {
    const { deps, api } = setup({
      files: {
        'ok.md': `${tagged(1, 'Same.')}\n`,
        'broken.md': '- **x** y <!-- levr:rule RULE-7 v1 nothex -->\n',
      },
      // Rule 8 is known to Levr, so only the unscanned-file guard keeps its
      // placement in unreadable.md from reading missing (round 3 F-005).
      rules: [rule(1, 'Same.'), rule(7, 'Seven.'), rule(8, 'Eight.')],
      placements: [
        {
          rule_id: 'id-7',
          rule_version: 1,
          content_hash: h('Title', 'Seven.'),
          repo_full_name: 'owner/repo',
          file_path: 'broken.md',
          status: 'in_sync',
          last_checked_commit: null,
        },
        {
          rule_id: 'id-8',
          rule_version: 1,
          content_hash: h('Title', 'Eight.'),
          repo_full_name: 'owner/repo',
          file_path: 'unreadable.md',
          status: 'in_sync',
          last_checked_commit: null,
        },
      ],
    });
    // unreadable.md is listed but cannot be read.
    deps.git = {
      ...deps.git,
      listMarkdown: () => ['ok.md', 'broken.md', 'unreadable.md'],
    };
    const out = await executeCheck(flags({ publish: true }), undefined, deps);
    expect(out.exitCode).toBe(1); // the malformed tag still fails the run
    const sent = api.reportPlacements.mock.calls[0]?.[0] as {
      placements: { key: string; status: string }[];
    };
    expect(sent.placements.map((p) => p.status)).toEqual(['in_sync']);
    expect(out.lines.filter((l) => l.status === 'missing')).toEqual([]);
    expect(out.lines).toContainEqual(
      expect.objectContaining({
        status: 'malformed',
        file: 'unreadable.md',
        note: 'cannot read: ENOENT',
      }),
    );
    expect(out.lines).toContainEqual(
      expect.objectContaining({ status: 'malformed', file: 'broken.md' }),
    );
  });

  it('an edited block of an active rule prints one line, with its note (round 3 F-087)', async () => {
    const { deps } = setup({
      files: { 'a.md': `${tagged(2, 'Edited.', 'Original.')}\n` },
      rules: [rule(2, 'Original.')],
    });
    const out = await executeCheck(flags({ publish: true }), undefined, deps);
    expect(out.lines).toEqual([
      expect.objectContaining({
        status: 'edited',
        key: 'RULE-2',
        note: expect.stringContaining('pending version filed') as unknown,
      }),
    ]);
  });

  it('one refused pending version does not stop the others, and fails the run (round 3 F-203)', async () => {
    const { deps, api } = setup({
      files: {
        'a.md': `${tagged(2, 'Edited.', 'Original.')}\n${tagged(3, 'Changed.', 'Three.')}\n`,
      },
      rules: [rule(2, 'Original.'), rule(3, 'Three.')],
    });
    api.proposeVersion.mockImplementationOnce(() =>
      Promise.reject(new Error('HTTP 409: STALE_BASE')),
    );
    const out = await executeCheck(flags({ publish: true }), undefined, deps);
    expect(api.proposeVersion).toHaveBeenCalledTimes(2);
    expect(out.proposed).toEqual(['RULE-3']);
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain('RULE-2 (a.md): HTTP 409: STALE_BASE');
    expect(out.lines.find((l) => l.key === 'RULE-2')?.note).toContain(
      'pending version not filed',
    );
  });

  it('a key the server did not store is not published and files no pending version (round 3 F-203)', async () => {
    const { deps, api } = setup({
      files: {
        'a.md': `${tagged(1, 'Same.')}\n${tagged(2, 'Edited.', 'Original.')}\n`,
      },
      rules: [rule(1, 'Same.'), rule(2, 'Original.')],
      unknownKeysFromServer: ['RULE-2'],
    });
    const out = await executeCheck(
      flags({ publish: true, report: false }),
      undefined,
      deps,
    );
    expect(api.proposeVersion).not.toHaveBeenCalled();
    expect(out.published.map((p) => p.key)).toEqual(['RULE-1']);
    expect(statuses(out.lines)).toContain('unknown_key RULE-2');
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain('the server stored no placement for: RULE-2');
  });

  it('a key the server did not store fails a --report publish too (round 4 F-057)', async () => {
    const { deps } = setup({
      files: { 'a.md': `${tagged(1, 'Same.')}\n${tagged(2, 'Two.')}\n` },
      rules: [rule(1, 'Same.'), rule(2, 'Two.')],
      unknownKeysFromServer: ['RULE-2'],
    });
    const out = await executeCheck(flags({ publish: true }), undefined, deps);
    expect(out.exitCode).toBe(2);
    expect(out.published.map((p) => p.key)).toEqual(['RULE-1']);
  });

  it('a tagged file whose path the server refuses is malformed and never published; the rest publishes (round 4 F-037)', async () => {
    const { deps, api } = setup({
      files: {
        'docs/Team Notes.md': `${tagged(1, 'Same.')}\n`,
        'a.md': `${tagged(2, 'Two.')}\n`,
      },
      rules: [rule(1, 'Same.'), rule(2, 'Two.')],
      placements: [
        {
          rule_id: 'id-1',
          rule_version: 1,
          content_hash: h('Title', 'Same.'),
          repo_full_name: 'owner/repo',
          file_path: 'docs/Team Notes.md',
          status: 'in_sync',
          last_checked_commit: null,
        },
      ],
    });
    const out = await executeCheck(flags({ publish: true }), undefined, deps);
    expect(out.lines).toContainEqual(
      expect.objectContaining({
        status: 'malformed',
        file: 'docs/Team Notes.md',
        key: 'RULE-1',
        note: expect.stringContaining('not a plain placement path') as string,
      }),
    );
    // Neither published nor called missing.
    expect(api.reportPlacements).toHaveBeenCalledTimes(1);
    const report = api.reportPlacements.mock.calls[0]?.[0];
    expect(report?.placements.map((p) => [p.key, p.file_path])).toEqual([
      ['RULE-2', 'a.md'],
    ]);
    expect(out.exitCode).toBe(1);
  });

  it('a stored placement in a file the checker never scans (not .md) reads missing on a full run (round 4 F-065)', async () => {
    const { deps, api } = setup({
      files: { 'a.md': '# nothing tagged\n' },
      rules: [rule(1, 'Same.')],
      placements: [
        {
          rule_id: 'id-1',
          rule_version: 1,
          content_hash: h('Title', 'Same.'),
          repo_full_name: 'owner/repo',
          file_path: 'x.txt',
          status: 'in_sync',
          last_checked_commit: null,
        },
      ],
    });
    await executeCheck(flags({ publish: true }), undefined, deps);
    expect(api.reportPlacements.mock.calls[0]?.[0].placements).toEqual([
      expect.objectContaining({
        key: 'RULE-1',
        file_path: 'x.txt',
        status: 'missing',
      }),
    ]);
  });

  it('asks git about each stored commit once (round 3 F-110)', async () => {
    const { deps } = setup({
      files: { 'a.md': `${tagged(1, 'Same.')}\n${tagged(2, 'Two.')}\n` },
      rules: [rule(1, 'Same.'), rule(2, 'Two.')],
      placements: [1, 2].map((n) => ({
        rule_id: `id-${n}`,
        rule_version: 1,
        content_hash: h('Title', n === 1 ? 'Same.' : 'Two.'),
        repo_full_name: 'owner/repo',
        file_path: 'a.md',
        status: 'in_sync',
        last_checked_commit: C_OLD,
      })),
    });
    const isAncestor = vi.fn(() => false);
    deps.git = { ...deps.git, isAncestor };
    await executeCheck(flags({ publish: true }), undefined, deps);
    expect(isAncestor).toHaveBeenCalledTimes(1);
  });

  it('reads each distinct key once (round 3 F-122)', async () => {
    const { deps, api } = setup({
      files: {
        'a.md': `${tagged(1, 'Same.')}\n`,
        'b.md': `${tagged(1, 'Same.')}\n${tagged(2, 'Two.')}\n`,
      },
      rules: [rule(1, 'Same.'), rule(2, 'Two.')],
    });
    const out = await executeCheck(flags(), undefined, deps);
    expect(out.exitCode).toBe(0);
    expect(api.getRuleByKey.mock.calls.map((c) => c[0]).sort()).toEqual([
      'RULE-1',
      'RULE-2',
    ]);
  });

  it('a path whose name starts with two dots is inside the repository (round 3 F-148)', async () => {
    const { deps } = setup({
      files: { '..notes/a.md': `${tagged(1, 'Same.')}\n` },
      rules: [rule(1, 'Same.')],
    });
    const inside = await executeCheck(flags(), '..notes', deps);
    expect(inside.stderr).toBe('');
    expect(statuses(inside.lines)).toEqual(['in_sync RULE-1']);
    const outside = await executeCheck(flags(), '../elsewhere', deps);
    expect(outside.exitCode).toBe(2);
    expect(outside.stderr).toContain('outside the repository');
  });
});
