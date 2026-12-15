/**
 * internal (plan internal D5.5) — file writes for the gate file commands.
 *
 * Every write goes to a temp file in the SAME directory as its target and is
 * then moved into place, so an interrupted edit never leaves a truncated gate
 * file: either the old bytes or the new bytes are on disk.
 *
 * - `writeFileAtomic` replaces the target (rename over it). The replacement
 *   keeps the target's permission bits: the temp file is created 0600 and
 *   given the target's mode before the rename, so a restricted file never
 *   becomes readable by others (review F-007). A symlinked target is refused:
 *   renaming over it would replace the link, not the file it points at.
 * - `writeFileExclusive` never replaces anything: the temp file is hard-linked
 *   to the target name, which fails when the name exists (`init`, `pull`
 *   without its overwrite flag).
 */
import {
  chmodSync,
  linkSync,
  lstatSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

/** The filesystem calls a write uses; tests swap one to simulate a failure. */
export interface WriteFs {
  writeFileSync: (
    file: string,
    data: string,
    options: { flag: string; mode?: number },
  ) => void;
  renameSync: (from: string, to: string) => void;
  linkSync: (existing: string, link: string) => void;
  unlinkSync: (file: string) => void;
  /** The entry itself (never followed), or null when the name does not exist. */
  lstatSync: (file: string) => { mode: number; isSymbolicLink: boolean } | null;
  chmodSync: (file: string, mode: number) => void;
}

export const nodeWriteFs: WriteFs = {
  writeFileSync: (file, data, options) =>
    writeFileSync(file, data, {
      encoding: 'utf8',
      flag: options.flag,
      ...(options.mode === undefined ? {} : { mode: options.mode }),
    }),
  renameSync,
  linkSync,
  unlinkSync,
  lstatSync: (file) => {
    const st = lstatSync(file, { throwIfNoEntry: false });
    return st ? { mode: st.mode, isSymbolicLink: st.isSymbolicLink() } : null;
  },
  chmodSync,
};

/** The target is a symbolic link; replacing it would drop the link. */
export class SymlinkTargetError extends Error {
  readonly path: string;

  constructor(target: string) {
    super(`${target} is a symbolic link; it was left unchanged`);
    this.name = 'SymlinkTargetError';
    this.path = target;
  }
}

/** The target already exists and the write may not replace it. */
export class FileExistsError extends Error {
  readonly path: string;

  constructor(target: string) {
    super(`${target} already exists; it was left unchanged`);
    this.name = 'FileExistsError';
    this.path = target;
  }
}

/** A fresh temp path beside `target`: `.<name>.<pid>.<random>.tmp`. */
export function tempPathFor(target: string): string {
  const dir = path.dirname(target);
  const base = path.basename(target);
  const suffix = `${process.pid}.${randomBytes(6).toString('hex')}`;
  return path.join(dir, `.${base}.${suffix}.tmp`);
}

function removeQuietly(fs: WriteFs, file: string): void {
  try {
    fs.unlinkSync(file);
  } catch {
    // Already gone: nothing to clean up.
  }
}

/** Write `text` to `target` through a temp file and a rename into place. */
export function writeFileAtomic(
  target: string,
  text: string,
  fs: WriteFs = nodeWriteFs,
): void {
  const existing = fs.lstatSync(target);
  if (existing?.isSymbolicLink) throw new SymlinkTargetError(target);
  const tmp = tempPathFor(target);
  try {
    if (existing) {
      // Private until it carries the target's own permission bits.
      fs.writeFileSync(tmp, text, { flag: 'wx', mode: 0o600 });
      fs.chmodSync(tmp, existing.mode & 0o7777);
    } else {
      // A new file: the default mode (0666 less the umask), as any create.
      fs.writeFileSync(tmp, text, { flag: 'wx' });
    }
    fs.renameSync(tmp, target);
  } catch (err) {
    removeQuietly(fs, tmp);
    throw err;
  }
}

function errorCode(err: unknown): string | undefined {
  return err && typeof err === 'object' && 'code' in err
    ? String((err as { code: unknown }).code)
    : undefined;
}

/**
 * Create `target` with `text`; throws `FileExistsError` (and writes nothing)
 * when it exists. The content is complete before the name appears.
 */
export function writeFileExclusive(
  target: string,
  text: string,
  fs: WriteFs = nodeWriteFs,
): void {
  const tmp = tempPathFor(target);
  try {
    fs.writeFileSync(tmp, text, { flag: 'wx' });
  } catch (err) {
    removeQuietly(fs, tmp);
    throw err;
  }
  try {
    fs.linkSync(tmp, target);
  } catch (err) {
    const code = errorCode(err);
    if (code === 'EEXIST') {
      removeQuietly(fs, tmp);
      throw new FileExistsError(target);
    }
    if (code !== 'EPERM' && code !== 'ENOTSUP' && code !== 'EXDEV') {
      removeQuietly(fs, tmp);
      throw err;
    }
    // A filesystem without hard links: exclusive create of the name itself.
    removeQuietly(fs, tmp);
    try {
      fs.writeFileSync(target, text, { flag: 'wx' });
    } catch (inner) {
      if (errorCode(inner) === 'EEXIST') throw new FileExistsError(target);
      // 'wx' means this call created the name: a failure after that (ENOSPC,
      // EIO) must not leave a partial file where the complete one belongs.
      removeQuietly(fs, target);
      throw inner;
    }
    return;
  }
  removeQuietly(fs, tmp);
}
