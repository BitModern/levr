import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { renderPlanIndex } from '@levr/shared/gate-files/plan-bundle';

import type { LocalContext } from '../../context.js';
import { planIndex } from './planIndexHandler.js';

// Review F-096: a seam over mkdirSync so a test can make the directory the
// handler creates resolve outside the bundle (the post-mkdir recheck). Every
// other call passes through to the real filesystem.
const fsHooks = vi.hoisted(() => ({
  mkdir: null as null | ((p: string) => void),
}));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    mkdirSync: (
      p: string,
      options?: Parameters<typeof actual.mkdirSync>[1],
    ) => {
      if (fsHooks.mkdir) {
        fsHooks.mkdir(p);
        return undefined;
      }
      return actual.mkdirSync(p, options);
    },
  };
});

const FIXTURE = fileURLToPath(
  new URL(
    '../../../../shared/src/gate-files/__fixtures__/bundle/',
    import.meta.url,
  ),
);

function context() {
  const lines: string[] = [];
  const ctx = {
    process: {
      stdout: { write: (s: string) => lines.push(s) },
      stderr: { write: (s: string) => lines.push(s) },
      exitCode: undefined as number | undefined,
    },
    logger: { error: vi.fn(), info: vi.fn(), setVerbose: vi.fn() },
  } as unknown as LocalContext & { process: { exitCode?: number } };
  return { ctx, all: () => lines.join('') };
}

function copyBundle(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'levr-plan-'));
  const dir = path.join(root, 'bundle');
  cpSync(FIXTURE, dir, { recursive: true });
  return dir;
}

describe('levr plan index (internal D5.9, D5.12)', () => {
  it('writes both index files from renderPlanIndex', () => {
    const dir = copyBundle();
    rmSync(path.join(dir, 'index.md'));
    rmSync(path.join(dir, 'deliverables/index.md'));
    const { ctx } = context();
    planIndex.call(ctx, { check: false }, dir);
    expect(ctx.process.exitCode).toBe(0);
    const expected = renderPlanIndex(dir);
    expect(readFileSync(path.join(dir, 'index.md'), 'utf8')).toBe(
      expected.root,
    );
    expect(readFileSync(path.join(dir, 'deliverables/index.md'), 'utf8')).toBe(
      expected.deliverables,
    );
    // No temp file is left behind.
    expect(readdirSync(dir).some((n) => n.endsWith('.tmp'))).toBe(false);
  });

  it('check passes on an up-to-date bundle and writes nothing', () => {
    const dir = copyBundle();
    const { ctx: write } = context();
    planIndex.call(write, { check: false }, dir);
    const before = readFileSync(path.join(dir, 'index.md'), 'utf8');
    const { ctx } = context();
    planIndex.call(ctx, { check: true }, dir);
    expect(ctx.process.exitCode).toBe(0);
    expect(readFileSync(path.join(dir, 'index.md'), 'utf8')).toBe(before);
  });

  it('check reports a stale index', () => {
    const dir = copyBundle();
    const { ctx: write } = context();
    planIndex.call(write, { check: false }, dir);
    writeFileSync(
      path.join(dir, 'deliverables/index.md'),
      '# Deliverables\n\n* [D1: Old](D1.md)\n',
    );
    const { ctx, all } = context();
    planIndex.call(ctx, { check: true }, dir);
    expect(ctx.process.exitCode).toBe(1);
    expect(all()).toContain('deliverables/index.md');
    // --check never rewrites.
    expect(readFileSync(path.join(dir, 'deliverables/index.md'), 'utf8')).toBe(
      '# Deliverables\n\n* [D1: Old](D1.md)\n',
    );
  });

  it('check reports a missing index', () => {
    const dir = copyBundle();
    rmSync(path.join(dir, 'index.md'));
    const { ctx, all } = context();
    planIndex.call(ctx, { check: true }, dir);
    expect(ctx.process.exitCode).toBe(1);
    expect(all()).toContain('index.md');
  });

  it('check reports an issue mismatch', () => {
    const dir = copyBundle();
    const { ctx: write } = context();
    planIndex.call(write, { check: false }, dir);
    const d1 = path.join(dir, 'deliverables/D1.md');
    writeFileSync(
      d1,
      readFileSync(d1, 'utf8').replace(
        'x-levr-issue: internal',
        'x-levr-issue: internal',
      ),
    );
    // The index itself still matches renderPlanIndex.
    expect(readFileSync(path.join(dir, 'index.md'), 'utf8')).toBe(
      renderPlanIndex(dir).root,
    );
    const { ctx, all } = context();
    planIndex.call(ctx, { check: true }, dir);
    expect(ctx.process.exitCode).toBe(1);
    expect(all()).toContain('internal');
    expect(all()).toContain('internal');
    expect(all()).toContain('D1');
  });

  it('index output outside the bundle is refused', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'levr-plan-'));
    const dir = path.join(root, 'bundle');
    const outside = path.join(root, 'outside');
    mkdirSync(dir);
    mkdirSync(outside);
    writeFileSync(
      path.join(dir, 'plan-internal.md'),
      '---\ntype: plan\ndescription: x\n---\n\n# Plan\n',
    );
    // deliverables/ points out of the bundle and holds no Dn.md.
    symlinkSync(outside, path.join(dir, 'deliverables'), 'dir');
    const { ctx } = context();
    planIndex.call(ctx, { check: false }, dir);
    expect(ctx.process.exitCode).toBe(1);
    expect(readdirSync(outside)).toEqual([]);
    expect(existsSync(path.join(dir, 'index.md'))).toBe(false);
  });

  it('an index.md that links out of the bundle is refused and the target kept', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'levr-plan-'));
    const dir = path.join(root, 'bundle');
    mkdirSync(path.join(dir, 'deliverables'), { recursive: true });
    writeFileSync(
      path.join(dir, 'plan-internal.md'),
      '---\ntype: plan\ndescription: x\n---\n\n# Plan\n',
    );
    const target = path.join(root, 'elsewhere.md');
    writeFileSync(target, 'keep me\n');
    symlinkSync(target, path.join(dir, 'index.md'));
    const { ctx } = context();
    planIndex.call(ctx, { check: false }, dir);
    expect(ctx.process.exitCode).toBe(1);
    expect(readFileSync(target, 'utf8')).toBe('keep me\n');
    expect(existsSync(path.join(dir, 'deliverables/index.md'))).toBe(false);
  });

  it('a directory that is not a bundle is refused', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'levr-plan-'));
    const { ctx } = context();
    planIndex.call(ctx, { check: false }, dir);
    expect(ctx.process.exitCode).toBe(1);
  });

  describe('output containment refusals (review F-096)', () => {
    function bareBundle(): { root: string; dir: string } {
      const root = mkdtempSync(path.join(tmpdir(), 'levr-plan-'));
      const dir = path.join(root, 'bundle');
      mkdirSync(dir);
      writeFileSync(
        path.join(dir, 'plan-internal.md'),
        '---\ntype: plan\ndescription: x\n---\n\n# Plan\n',
      );
      return { root, dir };
    }

    it('an index.md symlink to a missing path is refused', () => {
      const { root, dir } = bareBundle();
      mkdirSync(path.join(dir, 'deliverables'));
      const missing = path.join(root, 'missing.md');
      symlinkSync(missing, path.join(dir, 'index.md'));
      const { ctx, all } = context();
      planIndex.call(ctx, { check: false }, dir);
      expect(ctx.process.exitCode).toBe(1);
      expect(all()).toContain('index.md is a dangling symlink and is refused');
      expect(existsSync(missing)).toBe(false);
      expect(lstatSync(path.join(dir, 'index.md')).isSymbolicLink()).toBe(true);
      expect(existsSync(path.join(dir, 'deliverables/index.md'))).toBe(false);
    });

    it('a dangling deliverables/ symlink is refused', () => {
      const { root, dir } = bareBundle();
      const missing = path.join(root, 'gone');
      symlinkSync(missing, path.join(dir, 'deliverables'), 'dir');
      const { ctx, all } = context();
      planIndex.call(ctx, { check: false }, dir);
      expect(ctx.process.exitCode).toBe(1);
      expect(all()).toContain(
        'deliverables/ is a dangling symlink and is refused',
      );
      expect(existsSync(missing)).toBe(false);
      expect(existsSync(path.join(dir, 'index.md'))).toBe(false);
    });

    it('a deliverables that is a regular file is refused', () => {
      const { dir } = bareBundle();
      writeFileSync(path.join(dir, 'deliverables'), 'not a dir\n');
      const { ctx, all } = context();
      planIndex.call(ctx, { check: false }, dir);
      expect(ctx.process.exitCode).toBe(1);
      expect(all()).toContain('deliverables is not a directory');
      expect(readFileSync(path.join(dir, 'deliverables'), 'utf8')).toBe(
        'not a dir\n',
      );
      expect(existsSync(path.join(dir, 'index.md'))).toBe(false);
    });

    it('an index.md that is a directory is refused', () => {
      const { dir } = bareBundle();
      mkdirSync(path.join(dir, 'deliverables'));
      mkdirSync(path.join(dir, 'index.md'));
      const { ctx, all } = context();
      planIndex.call(ctx, { check: false }, dir);
      expect(ctx.process.exitCode).toBe(1);
      expect(all()).toContain('index.md is not a regular file');
      expect(readdirSync(path.join(dir, 'index.md'))).toEqual([]);
      expect(existsSync(path.join(dir, 'deliverables/index.md'))).toBe(false);
    });

    it('a created directory that resolves outside the bundle is refused', () => {
      const { root, dir } = bareBundle();
      const outside = path.join(root, 'outside');
      mkdirSync(outside);
      // deliverables/ does not exist, so the handler creates it; the hook
      // swaps in a symlink out of the bundle between mkdir and the write.
      fsHooks.mkdir = (p) => symlinkSync(outside, p, 'dir');
      const { ctx, all } = context();
      try {
        planIndex.call(ctx, { check: false }, dir);
      } finally {
        fsHooks.mkdir = null;
      }
      expect(ctx.process.exitCode).toBe(1);
      expect(all()).toContain(
        'deliverables/index.md: its directory resolves outside the plan bundle',
      );
      expect(readdirSync(outside)).toEqual([]);
    });
  });

  describe('--check gate file drift (review F-081)', () => {
    function writtenBundle(): string {
      const dir = copyBundle();
      const { ctx } = context();
      planIndex.call(ctx, { check: false }, dir);
      expect(ctx.process.exitCode).toBe(0);
      return dir;
    }

    it('reports a deliverable whose x-levr-gates file is missing', () => {
      const dir = writtenBundle();
      rmSync(path.join(dir, 'deliverables/D2.gates.yaml'));
      const { ctx, all } = context();
      planIndex.call(ctx, { check: true }, dir);
      expect(ctx.process.exitCode).toBe(1);
      expect(all()).toContain('D2: x-levr-gates');
      expect(all()).toContain('does not exist');
      expect(all()).not.toContain('plan index is up to date');
    });

    it('reports a gate file with no issue while x-levr-issue is declared', () => {
      const dir = writtenBundle();
      const gates = path.join(dir, 'deliverables/D1.gates.yaml');
      writeFileSync(
        gates,
        readFileSync(gates, 'utf8').replace('issue: internal\n', ''),
      );
      const { ctx, all } = context();
      planIndex.call(ctx, { check: true }, dir);
      expect(ctx.process.exitCode).toBe(1);
      expect(all()).toContain('D1: D1.gates.yaml has no issue');
      expect(all()).toContain('levr gates set-issue');
      expect(all()).not.toContain('plan index is up to date');
    });
  });
});
