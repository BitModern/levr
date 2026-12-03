/**
 * internal D3.4 (R3, C2): a rule placed in a file is suspended in Levr, the
 * writer replaces it with the notice and the `suspended` marker, the checker
 * trusts the marker, and after a restore the writer writes the text back.
 * Driven through one in-memory file and one stubbed Levr shared by the
 * writer and the checker, the way their own tests stub them.
 */
import { computeRuleContentHash } from '@levr/shared/text';
import type { KnownRuleHash } from '@levr/shared';
import { describe, expect, it, vi } from 'vitest';

import { executeCheck, type CheckDeps } from './checkHandler.js';
import type { RemoteRule, RulesApi } from './rules-api.js';
import type { RulesGit } from './rules-git.js';
import { executeWrite, type WriteDeps } from './writeHandler.js';

const ROOT = '/repo';
const FILE = 'CLAUDE.md';
const h = (title: string, body: string) => computeRuleContentHash(title, body);
const short = (hash: string) => hash.slice(0, 12);

describe('rules suspension through the file (internal D3.4)', () => {
  it('suspend, check and restore round-trip through the file', async () => {
    const body = 'Run the gates before Done.';
    const levr: RemoteRule = {
      id: 'id-7',
      identifier: 'RULE-7',
      status: 'active',
      version: 2,
      content_hash: h('Gates first', body),
      title: 'Gates first',
      body,
    };
    const store = new Map<string, string>([
      [`${ROOT}/${FILE}`, '# Project\n\n## Rules\n'],
    ]);
    const read = () => store.get(`${ROOT}/${FILE}`) as string;

    const api = {
      getRuleByKey: vi.fn((key: string) =>
        Promise.resolve(key === 'RULE-7' ? { ...levr } : null),
      ),
      getRuleById: vi.fn((id: string) =>
        Promise.resolve(id === levr.id ? { ...levr } : null),
      ),
      listPlacements: vi.fn(() => Promise.resolve([])),
      reportPlacements: vi.fn(() => Promise.resolve({ unknown_keys: [] })),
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
      listMarkdown: () => [FILE],
      changedMarkdown: () => [],
      headCommit: () => 'c'.repeat(40),
      currentRef: () => 'refs/heads/main',
      defaultBranch: () => 'main',
      remoteBranchCommit: () => null,
      isAncestor: () => null,
      lastChange: () => null,
      repoFullName: () => 'owner/repo',
    };
    const io = {
      cwd: ROOT,
      env: {},
      git,
      readFile: (p: string) =>
        store.has(p)
          ? Promise.resolve(store.get(p) as string)
          : Promise.reject(new Error('ENOENT')),
      connect: () => Promise.resolve(api as RulesApi),
      hash: h,
    };
    const writeDeps: WriteDeps = {
      ...io,
      writeFile: (p, t) => {
        store.set(p, t);
        return Promise.resolve();
      },
    };
    const checkDeps: CheckDeps = {
      ...io,
      writeFile: (p, text) => {
        store.set(p, text);
        return Promise.resolve();
      },
    };
    const write = () =>
      executeWrite('RULE-7', { file: FILE, publish: false }, writeDeps);
    const check = () =>
      executeCheck(
        { report: false, publish: false, 'no-remote': false },
        undefined,
        checkDeps,
      );

    // 1. The rule is written into the file, tagged.
    expect((await write()).exitCode).toBe(0);
    const tagged = `- **Gates first** ${body} <!-- levr:rule RULE-7 v2 ${short(levr.content_hash as string)} -->`;
    expect(read()).toContain(tagged);
    expect((await check()).lines.map((l) => l.status)).toEqual(['in_sync']);

    // 2. Levr suspends it; the writer writes the notice and the marker,
    //    keeping the key, the version and the OLD hash.
    levr.status = 'suspended';
    const suspendedOut = await write();
    expect(suspendedOut.exitCode).toBe(0);
    const notice = `- Suspended in Levr: RULE-7 v2; do not apply. <!-- levr:rule RULE-7 v2 ${short(levr.content_hash as string)} suspended -->`;
    expect(read()).toBe(`# Project\n\n## Rules\n\n${notice}\n`);
    expect(read()).not.toContain(body);

    // 3. The checker trusts the marker: suspended, no grammar error, nothing
    //    filed.
    const whileSuspended = await check();
    expect(whileSuspended.lines).toEqual([
      expect.objectContaining({ status: 'suspended', key: 'RULE-7' }),
    ]);
    expect(whileSuspended.lines.some((l) => l.status === 'malformed')).toBe(
      false,
    );
    expect(whileSuspended.proposed).toEqual([]);
    expect(api.proposeVersion).not.toHaveBeenCalled();

    // 4. Levr restores it (with a newer text): the marked block reads
    //    stale_version, still never edited.
    const restoredBody = 'Run every required gate before Done.';
    levr.status = 'active';
    levr.version = 3;
    levr.body = restoredBody;
    levr.content_hash = h('Gates first', restoredBody);
    const afterRestore = await check();
    expect(afterRestore.lines.map((l) => l.status)).toEqual(['stale_version']);
    expect(afterRestore.proposed).toEqual([]);

    // 5. The writer clears the marker and writes the current text back.
    expect((await write()).exitCode).toBe(0);
    const restored = `- **Gates first** ${restoredBody} <!-- levr:rule RULE-7 v3 ${short(levr.content_hash)} -->`;
    expect(read()).toBe(`# Project\n\n## Rules\n\n${restored}\n`);
    expect(read()).not.toContain('suspended');

    // 6. In sync again.
    const final = await check();
    expect(final.lines.map((l) => l.status)).toEqual(['in_sync']);
    expect(final.exitCode).toBe(0);
    expect(api.proposeVersion).not.toHaveBeenCalled();
    expect(api.reportPlacements).not.toHaveBeenCalled();
  });
});
