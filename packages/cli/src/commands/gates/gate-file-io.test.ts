import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  FileExistsError,
  nodeWriteFs,
  SymlinkTargetError,
  type WriteFs,
  tempPathFor,
  writeFileAtomic,
  writeFileExclusive,
} from './gate-file-io.js';

function tempDir(): string {
  return mkdtempSync(path.join(tmpdir(), 'levr-gate-io-'));
}

describe('gate-file-io (internal D5.5)', () => {
  it('the temp file sits beside the target', () => {
    const target = path.join('/some/dir', 'D1.gates.yaml');
    const tmp = tempPathFor(target);
    expect(path.dirname(tmp)).toBe('/some/dir');
    expect(tmp.endsWith('.tmp')).toBe(true);
  });

  it('atomic write replaces the file and leaves no temp file', () => {
    const dir = tempDir();
    const target = path.join(dir, 'a.yaml');
    writeFileSync(target, 'old\n');
    writeFileAtomic(target, 'new\n');
    expect(readFileSync(target, 'utf8')).toBe('new\n');
    expect(readdirSync(dir)).toEqual(['a.yaml']);
  });

  it('atomic write keeps the original on failure', () => {
    const dir = tempDir();
    const target = path.join(dir, 'a.yaml');
    writeFileSync(target, 'original\n');
    const failing = {
      ...nodeWriteFs,
      renameSync: () => {
        throw new Error('disk full');
      },
    };
    expect(() => writeFileAtomic(target, 'half', failing)).toThrow(/disk full/);
    expect(readFileSync(target, 'utf8')).toBe('original\n');
    // The temp file is cleaned up.
    expect(readdirSync(dir)).toEqual(['a.yaml']);
  });

  it('exclusive write refuses an existing file and keeps it', () => {
    const dir = tempDir();
    const target = path.join(dir, 'a.yaml');
    writeFileSync(target, 'mine\n');
    expect(() => writeFileExclusive(target, 'theirs\n')).toThrow(
      FileExistsError,
    );
    expect(readFileSync(target, 'utf8')).toBe('mine\n');
    expect(readdirSync(dir)).toEqual(['a.yaml']);
  });

  it('exclusive write creates a new file', () => {
    const dir = tempDir();
    const target = path.join(dir, 'b.yaml');
    writeFileExclusive(target, 'fresh\n');
    expect(readFileSync(target, 'utf8')).toBe('fresh\n');
    expect(readdirSync(dir)).toEqual(['b.yaml']);
  });

  describe('permissions and symlinks (review F-007)', () => {
    it('an atomic edit keeps a private file private', () => {
      const dir = tempDir();
      const target = path.join(dir, 'a.yaml');
      writeFileSync(target, 'old\n');
      chmodSync(target, 0o600);
      writeFileAtomic(target, 'new\n');
      expect(readFileSync(target, 'utf8')).toBe('new\n');
      expect(statSync(target).mode & 0o777).toBe(0o600);
    });

    it('an atomic edit keeps a wider mode too', () => {
      const dir = tempDir();
      const target = path.join(dir, 'a.yaml');
      writeFileSync(target, 'old\n');
      chmodSync(target, 0o640);
      writeFileAtomic(target, 'new\n');
      expect(statSync(target).mode & 0o777).toBe(0o640);
    });

    it('the temp file is created 0600 and given the mode before the rename', () => {
      const dir = tempDir();
      const target = path.join(dir, 'a.yaml');
      writeFileSync(target, 'old\n');
      chmodSync(target, 0o644);
      const calls: string[] = [];
      const spy: WriteFs = {
        ...nodeWriteFs,
        writeFileSync: (file, data, options) => {
          calls.push(`write ${options.mode?.toString(8) ?? 'default'}`);
          nodeWriteFs.writeFileSync(file, data, options);
        },
        chmodSync: (file, mode) => {
          calls.push(`chmod ${mode.toString(8)}`);
          nodeWriteFs.chmodSync(file, mode);
        },
        renameSync: (from, to) => {
          calls.push('rename');
          nodeWriteFs.renameSync(from, to);
        },
      };
      writeFileAtomic(target, 'new\n', spy);
      expect(calls).toEqual(['write 600', 'chmod 644', 'rename']);
      expect(statSync(target).mode & 0o777).toBe(0o644);
    });

    it('a symlinked target is refused and the link and its file are kept', () => {
      const dir = tempDir();
      const real = path.join(dir, 'real.yaml');
      const link = path.join(dir, 'link.yaml');
      writeFileSync(real, 'real\n');
      symlinkSync(real, link);
      expect(() => writeFileAtomic(link, 'new\n')).toThrow(SymlinkTargetError);
      expect(readFileSync(real, 'utf8')).toBe('real\n');
      expect(readdirSync(dir).sort()).toEqual(['link.yaml', 'real.yaml']);
      expect(statSync(link).isFile()).toBe(true);
    });

    it('a dangling symlink target is refused too', () => {
      const dir = tempDir();
      const link = path.join(dir, 'link.yaml');
      symlinkSync(path.join(dir, 'missing.yaml'), link);
      expect(() => writeFileAtomic(link, 'new\n')).toThrow(SymlinkTargetError);
      expect(readdirSync(dir)).toEqual(['link.yaml']);
    });
  });

  describe('exclusive write without hard links (review F-086)', () => {
    function noLinks(code: string): WriteFs {
      return {
        ...nodeWriteFs,
        linkSync: () => {
          throw Object.assign(new Error(`link: ${code}`), { code });
        },
      };
    }

    for (const code of ['EPERM', 'ENOTSUP', 'EXDEV']) {
      it(`${code}: the fallback creates a new file and leaves no temp file`, () => {
        const dir = tempDir();
        const target = path.join(dir, 'b.yaml');
        writeFileExclusive(target, 'fresh\n', noLinks(code));
        expect(readFileSync(target, 'utf8')).toBe('fresh\n');
        expect(readdirSync(dir)).toEqual(['b.yaml']);
      });

      it(`${code}: the fallback refuses an existing file and keeps its bytes`, () => {
        const dir = tempDir();
        const target = path.join(dir, 'a.yaml');
        writeFileSync(target, 'mine\n');
        expect(() =>
          writeFileExclusive(target, 'theirs\n', noLinks(code)),
        ).toThrow(FileExistsError);
        expect(readFileSync(target, 'utf8')).toBe('mine\n');
        expect(readdirSync(dir)).toEqual(['a.yaml']);
      });
    }

    it('another link error is rethrown and the temp file removed', () => {
      const dir = tempDir();
      const target = path.join(dir, 'b.yaml');
      expect(() => writeFileExclusive(target, 'x\n', noLinks('EIO'))).toThrow(
        /link: EIO/,
      );
      expect(readdirSync(dir)).toEqual([]);
    });

    it('a non-EEXIST failure of the fallback create is rethrown', () => {
      const dir = tempDir();
      const target = path.join(dir, 'b.yaml');
      const fs: WriteFs = {
        ...noLinks('EPERM'),
        writeFileSync: (file, data, options) => {
          if (file === target) {
            throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
          }
          nodeWriteFs.writeFileSync(file, data, options);
        },
      };
      let thrown: unknown;
      try {
        writeFileExclusive(target, 'x\n', fs);
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect(thrown).not.toBeInstanceOf(FileExistsError);
      expect((thrown as Error).message).toBe('disk full');
      expect(readdirSync(dir)).toEqual([]);
    });

    it('a fallback create that fails midway removes the partly written target (review F-009)', () => {
      const dir = tempDir();
      const target = path.join(dir, 'b.yaml');
      const fs: WriteFs = {
        ...noLinks('EPERM'),
        writeFileSync: (file, data, options) => {
          if (file === target) {
            // Created exclusively, then the disk fills partway through.
            nodeWriteFs.writeFileSync(file, 'x', options);
            throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
          }
          nodeWriteFs.writeFileSync(file, data, options);
        },
      };
      let thrown: unknown;
      try {
        writeFileExclusive(target, 'xyz\n', fs);
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect(thrown).not.toBeInstanceOf(FileExistsError);
      expect((thrown as Error).message).toBe('disk full');
      expect(readdirSync(dir)).toEqual([]);
    });
  });

  it('a failed temp write in an atomic edit leaves the original', () => {
    const dir = tempDir();
    const target = path.join(dir, 'a.yaml');
    writeFileSync(target, 'original\n');
    const failing: WriteFs = {
      ...nodeWriteFs,
      writeFileSync: () => {
        throw new Error('no space');
      },
    };
    expect(() => writeFileAtomic(target, 'new\n', failing)).toThrow(/no space/);
    expect(readFileSync(target, 'utf8')).toBe('original\n');
    expect(readdirSync(dir)).toEqual(['a.yaml']);
  });
});
