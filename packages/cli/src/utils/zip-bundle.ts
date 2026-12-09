/**
 * Read an attachment bundle on the user's machine (internal D8; D7 req 3,
 * DD28).
 *
 * The server's ZIP reader is backend-only, and a streamed import session
 * never carries file bytes, so `levr import` opens a bundle here:
 *
 *   <entity>.<ext>                       the data file
 *   attachments/<row-key>/<filename>     each attachment
 *   manifest.json                        the last entry (absent ⇒ incomplete)
 *
 * The archive is read from its central directory through a file handle, so
 * the bundle is never loaded whole. It fails CLOSED, before any row is read,
 * like the server's reader (`adapters/bundle/bundle-reader.ts`): an entry
 * path that is absolute, has a drive letter, a `..` segment or a NUL
 * (`ZIP_SLIP`); a symlink entry; an encrypted, ZIP64 or malformed archive;
 * a central directory over MAX_CENTRAL_DIRECTORY_BYTES; attachment entries whose declared
 * uncompressed sizes sum to more than MAX_BUNDLE_BYTES (`BUNDLE_TOO_LARGE`,
 * the zip-bomb cap); no data file or more than one (F-225).
 *
 * The caps are the EXPORT's, not the server's in-memory import caps (F-310):
 * a bundle that `levr export` wrote is never refused. The export packs at
 * most MAX_BUNDLE_BYTES of attachments (each at most MAX_ATTACHMENT_BYTES)
 * but streams the data file and the manifest without a byte cap, and any
 * number of attachments. So the data file is bounded only by what a
 * non-ZIP64 entry can declare (4 GiB), is inflated to a temporary file and
 * read as a stream, exactly like a plain data file the CLI imports at any
 * size; the manifest is never inflated (only its presence is read).
 * Entries are inflated with `zlib` one at a time, each no further than its
 * declared size and refused unless it inflates to exactly that size and its
 * CRC-32 matches the directory's (`CRC_MISMATCH`, F-225). A
 * corrupt deflate stream is a `MALFORMED_ZIP` error on the entry's stream,
 * never an uncaught exception (F-013).
 */
import { createReadStream, createWriteStream } from 'node:fs';
import { open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { posix, win32 } from 'node:path';
import { Readable, pipeline as pipelineCb } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createInflateRaw } from 'node:zlib';
import { detectImportFormatFromName } from '@levr/tabular/formats';
import type { TabularImportFileFormat } from '@levr/tabular/formats';

/** The server's per-file attachment cap (50 MB). */
export const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;

/**
 * Largest central directory read into memory (64 MiB). There is no entry
 * count cap beyond the end record's own 16 bits (0xffff means ZIP64, which
 * is refused): the export writes one entry per attachment with no count cap,
 * so the server's 10 000 would refuse a bundle it wrote (F-310). An export's
 * entry header is under 1 KiB (`attachments/<uuid>/<name of at most 200
 * characters>`), so 65 534 of them fit; this cap bounds the memory.
 */
export const MAX_CENTRAL_DIRECTORY_BYTES = 64 * 1024 * 1024;

/**
 * The export's attachment cap (250 MB): the sum of a bundle's attachment
 * entries' declared uncompressed sizes (the zip-bomb cap, F-225). Only
 * `attachments/…` entries count: the export applies the cap to them alone
 * and streams the data file and the manifest uncapped (F-310).
 */
export const MAX_BUNDLE_BYTES = 250 * 1024 * 1024;

export const BUNDLE_ATTACHMENTS_DIR = 'attachments/';
export const BUNDLE_MANIFEST_NAME = 'manifest.json';

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const EOCD_MIN = 22;
const MAX_COMMENT = 0xffff;

/** Why a bundle was refused. */
export class BundleError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'BundleError';
  }
}

export interface BundleEntry {
  /** The normalised path inside the bundle. */
  path: string;
  method: number;
  compressedSize: number;
  size: number;
  /** The CRC-32 the central directory declares for the inflated bytes. */
  crc32: number;
  localHeaderOffset: number;
}

export interface OpenedBundle {
  path: string;
  /** Every file entry (no directories), by path. */
  entries: Map<string, BundleEntry>;
  dataFile: BundleEntry & { format: TabularImportFileFormat };
  /** Attachment entries (`attachments/…`), by path. */
  attachments: Map<string, BundleEntry>;
  /** False when the bundle has no manifest.json: it may be incomplete. */
  manifest: boolean;
}

/** An entry path made safe, or a ZIP_SLIP refusal. */
export function safeEntryPath(raw: string): string {
  const name = raw.replace(/\\/g, '/');
  if (
    name.length === 0 ||
    name.includes('\0') ||
    posix.isAbsolute(name) ||
    win32.isAbsolute(raw) ||
    /^[a-zA-Z]:/.test(name)
  ) {
    throw new BundleError(
      'ZIP_SLIP',
      `The bundle entry "${raw}" has an absolute path; the bundle is refused.`,
    );
  }
  if (name.split('/').some((segment) => segment === '..')) {
    throw new BundleError(
      'ZIP_SLIP',
      `The bundle entry "${raw}" climbs out of the bundle (..); the bundle is refused.`,
    );
  }
  return posix.normalize(name).replace(/^(\.\/)+/, '');
}

async function readAt(
  handle: FileHandle,
  position: number,
  length: number,
): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, position);
  if (bytesRead !== length) {
    throw new BundleError('MALFORMED_ZIP', 'The bundle is truncated.');
  }
  return buffer;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

/**
 * Fold `chunk` into a running CRC-32 (IEEE, the ZIP polynomial). Start from
 * 0; the result is unsigned. Hand-rolled because `zlib.crc32` needs Node
 * 20.15 / 22.2 and the CLI supports Node 18.
 */
export function crc32Update(crc: number, chunk: Uint8Array): number {
  let c = ~crc >>> 0;
  for (let i = 0; i < chunk.length; i++) {
    c = CRC_TABLE[(c ^ chunk[i]!) & 0xff]! ^ (c >>> 8);
  }
  return ~c >>> 0;
}

function isJunk(path: string): boolean {
  return path.startsWith('__MACOSX/') || posix.basename(path) === '.DS_Store';
}

/** List a ZIP's entries from its central directory. */
export async function listBundleEntries(
  zipPath: string,
): Promise<BundleEntry[]> {
  const handle = await open(zipPath, 'r');
  try {
    const { size } = await handle.stat();
    if (size < EOCD_MIN) {
      throw new BundleError('MALFORMED_ZIP', 'The file is not a ZIP bundle.');
    }
    const tailLength = Math.min(size, EOCD_MIN + MAX_COMMENT);
    const tail = await readAt(handle, size - tailLength, tailLength);
    // The EOCD whose comment length reaches exactly the end of the file; a
    // signature inside the comment (or other tail bytes) is skipped (F-093).
    // A tail with trailing bytes past the comment falls back to the last
    // signature found, as before.
    let eocd = -1;
    let loose = -1;
    for (let i = tail.length - EOCD_MIN; i >= 0; i--) {
      if (tail.readUInt32LE(i) !== EOCD_SIGNATURE) continue;
      if (tail.readUInt16LE(i + 20) === tail.length - i - EOCD_MIN) {
        eocd = i;
        break;
      }
      if (loose < 0) loose = i;
    }
    if (eocd < 0) eocd = loose;
    if (eocd < 0) {
      throw new BundleError('MALFORMED_ZIP', 'The file is not a ZIP bundle.');
    }
    const count = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOffset = tail.readUInt32LE(eocd + 16);
    if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      throw new BundleError(
        'ZIP64_NOT_SUPPORTED',
        'ZIP64 bundles are not supported.',
      );
    }
    if (cdOffset + cdSize > size) {
      throw new BundleError('MALFORMED_ZIP', 'The bundle is truncated.');
    }
    if (cdSize > MAX_CENTRAL_DIRECTORY_BYTES) {
      throw new BundleError(
        'BUNDLE_TOO_LARGE',
        `The bundle directory is larger than ${MAX_CENTRAL_DIRECTORY_BYTES} bytes.`,
      );
    }
    const cd = await readAt(handle, cdOffset, cdSize);
    const entries: BundleEntry[] = [];
    let declared = 0;
    let p = 0;
    for (let i = 0; i < count; i++) {
      if (p + 46 > cd.length || cd.readUInt32LE(p) !== CENTRAL_SIGNATURE) {
        throw new BundleError(
          'MALFORMED_ZIP',
          'The bundle directory is corrupt.',
        );
      }
      const flags = cd.readUInt16LE(p + 8);
      const method = cd.readUInt16LE(p + 10);
      const crc = cd.readUInt32LE(p + 16);
      const compressedSize = cd.readUInt32LE(p + 20);
      const uncompressed = cd.readUInt32LE(p + 24);
      const nameLength = cd.readUInt16LE(p + 28);
      const extraLength = cd.readUInt16LE(p + 30);
      const commentLength = cd.readUInt16LE(p + 32);
      const externalAttrs = cd.readUInt32LE(p + 38);
      const localHeaderOffset = cd.readUInt32LE(p + 42);
      const rawName = cd.toString('utf8', p + 46, p + 46 + nameLength);
      p += 46 + nameLength + extraLength + commentLength;
      if ((flags & 0x1) !== 0) {
        throw new BundleError(
          'ENCRYPTED_ZIP',
          'Encrypted bundles are not supported.',
        );
      }
      // Unix mode in the high 16 bits: S_IFLNK.
      if (((externalAttrs >>> 16) & 0o170000) === 0o120000) {
        throw new BundleError(
          'SYMLINK_ENTRY',
          `The bundle entry "${rawName}" is a symlink; the bundle is refused.`,
        );
      }
      const path = safeEntryPath(rawName);
      if (rawName.endsWith('/') || isJunk(path)) continue;
      // The attachments count toward the zip-bomb cap, as on the export
      // (F-310): the export packs at most MAX_BUNDLE_BYTES of them.
      if (path.startsWith(BUNDLE_ATTACHMENTS_DIR)) {
        declared += uncompressed;
        if (declared > MAX_BUNDLE_BYTES) {
          throw new BundleError(
            'BUNDLE_TOO_LARGE',
            `The bundle's attachments expand to more than ${MAX_BUNDLE_BYTES} bytes.`,
          );
        }
      }
      entries.push({
        path,
        method,
        compressedSize,
        size: uncompressed,
        crc32: crc,
        localHeaderOffset,
      });
    }
    return entries;
  } finally {
    await handle.close();
  }
}

/**
 * Open a bundle and find its data file (`<entity>.<ext>`, else the one data
 * file), of any import format: `.xml` included (F-017).
 */
export async function openBundle(
  zipPath: string,
  entity: string,
): Promise<OpenedBundle> {
  const list = await listBundleEntries(zipPath);
  const entries = new Map(list.map((e) => [e.path, e]));
  const attachments = new Map<string, BundleEntry>();
  const candidates: Array<BundleEntry & { format: TabularImportFileFormat }> =
    [];
  let manifest = false;
  for (const entry of list) {
    if (entry.path === BUNDLE_MANIFEST_NAME) {
      manifest = true;
    } else if (entry.path.startsWith(BUNDLE_ATTACHMENTS_DIR)) {
      attachments.set(entry.path, entry);
    } else {
      // The IMPORT formats, an XML export too, as the web import reads a
      // bundle (F-017); the caller refuses XML for any entity but tests.
      const format = detectImportFormatFromName(entry.path);
      if (format && format !== 'sheets') candidates.push({ ...entry, format });
    }
  }
  const named = candidates.filter(
    (c) => posix.basename(c.path).split('.')[0] === entity,
  );
  const pick = named.length === 1 ? named : candidates;
  if (pick.length === 0) {
    throw new BundleError(
      'NO_DATA_FILE',
      `The bundle has no data file (${entity}.csv, .xlsx, .json, .ndjson, .jsonl, .yaml or .xml).`,
    );
  }
  if (pick.length > 1) {
    throw new BundleError(
      'AMBIGUOUS_DATA_FILE',
      `The bundle has ${pick.length} data files (${pick.map((c) => c.path).join(', ')}); expected one.`,
    );
  }
  const dataFile = pick[0]!;
  return { path: zipPath, entries, dataFile, attachments, manifest };
}

function sizeMismatch(entry: BundleEntry): BundleError {
  return new BundleError(
    'ENTRY_SIZE_MISMATCH',
    `The bundle entry "${entry.path}" does not match the size its header says.`,
  );
}

function crcMismatch(entry: BundleEntry): BundleError {
  return new BundleError(
    'CRC_MISMATCH',
    `The bundle entry "${entry.path}" fails its CRC check; the bundle is corrupt.`,
  );
}

async function dataStart(zipPath: string, entry: BundleEntry): Promise<number> {
  const handle = await open(zipPath, 'r');
  try {
    const header = await readAt(handle, entry.localHeaderOffset, 30);
    if (header.readUInt32LE(0) !== LOCAL_SIGNATURE) {
      throw new BundleError(
        'MALFORMED_ZIP',
        `The bundle entry "${entry.path}" is corrupt.`,
      );
    }
    return (
      entry.localHeaderOffset +
      30 +
      header.readUInt16LE(26) +
      header.readUInt16LE(28)
    );
  } finally {
    await handle.close();
  }
}

/**
 * The inflated bytes of one entry, as a stream (stored or deflated only).
 *
 * Every stage's error reaches the returned stream (F-013): the read and the
 * inflate are joined with `stream.pipeline`, which destroys the inflater with
 * any read error, and the result is consumed by an async generator, so a zlib
 * error rejects the consumer's `for await` / `pipeline` instead of being
 * emitted on a stream nobody listens to. A zlib or read error is
 * `MALFORMED_ZIP`; more or fewer bytes than the header declares is
 * `ENTRY_SIZE_MISMATCH`; bytes whose CRC-32 differs from the directory's are
 * `CRC_MISMATCH` (F-225), raised after the last chunk, so a consumer must not
 * treat the output as good until the stream ends cleanly.
 */
export async function entryStream(
  zipPath: string,
  entry: BundleEntry,
): Promise<NodeJS.ReadableStream> {
  if (entry.method !== 0 && entry.method !== 8) {
    throw new BundleError(
      'UNSUPPORTED_COMPRESSION',
      `The bundle entry "${entry.path}" uses an unsupported compression method (${entry.method}).`,
    );
  }
  if (entry.compressedSize === 0) {
    if (entry.size !== 0) throw sizeMismatch(entry);
    if (entry.crc32 !== 0) throw crcMismatch(entry);
    return Readable.from([]);
  }
  const start = await dataStart(zipPath, entry);
  const raw = createReadStream(zipPath, {
    start,
    end: start + entry.compressedSize - 1,
  });
  const source: NodeJS.ReadableStream =
    entry.method === 0
      ? raw
      : pipelineCb(raw, createInflateRaw(), () => {
          // Errors surface through the returned inflater; nothing to do here.
        });
  async function* bytes(): AsyncGenerator<Buffer> {
    let seen = 0;
    let crc = 0;
    try {
      for await (const chunk of source) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        seen += buffer.length;
        if (seen > entry.size) throw sizeMismatch(entry);
        crc = crc32Update(crc, buffer);
        yield buffer;
      }
    } catch (err) {
      if (err instanceof BundleError) throw err;
      throw new BundleError(
        'MALFORMED_ZIP',
        `The bundle entry "${entry.path}" is corrupt (${err instanceof Error ? err.message : String(err)}).`,
      );
    }
    if (seen !== entry.size) throw sizeMismatch(entry);
    if (crc !== entry.crc32 >>> 0) throw crcMismatch(entry);
  }
  return Readable.from(bytes());
}

/** Inflate one entry to a file (the data file, read by the tabular readers). */
export async function extractEntry(
  zipPath: string,
  entry: BundleEntry,
  outPath: string,
): Promise<void> {
  await pipeline(await entryStream(zipPath, entry), createWriteStream(outPath));
}

/** One entry's bytes (attachments, each at most MAX_ATTACHMENT_BYTES). */
export async function readEntry(
  zipPath: string,
  entry: BundleEntry,
): Promise<Buffer> {
  if (entry.size > MAX_ATTACHMENT_BYTES) {
    throw new BundleError(
      'ATTACHMENT_TOO_LARGE',
      `"${entry.path}" is larger than ${MAX_ATTACHMENT_BYTES} bytes.`,
    );
  }
  const chunks: Buffer[] = [];
  for await (const chunk of await entryStream(zipPath, entry)) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/** The comparison key of a filename (the server's `attachmentNameKey`). */
export function attachmentNameKey(name: string): string {
  let safe = '';
  for (const ch of name.normalize('NFC')) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029) {
      continue;
    }
    safe += ch;
  }
  safe = safe.replace(/[\\/]/g, '_').trim();
  if (safe.startsWith('.')) safe = `_${safe.slice(1)}`;
  if (safe.length > 200) {
    const dot = safe.lastIndexOf('.');
    const ext = dot > 0 && safe.length - dot <= 16 ? safe.slice(dot) : '';
    safe = safe.slice(0, 200 - ext.length) + ext;
  }
  return safe || 'attachment';
}

/**
 * The attachment entry a row's value names: the exact path, else the same
 * path under `attachments/`, else (a bare name) the ONE attachment entry
 * with that file name. URLs and anything
 * unresolvable are null (the server handles URLs and warns on the rest).
 */
export function resolveBundleReference(
  attachments: ReadonlyMap<string, BundleEntry>,
  value: string,
): BundleEntry | null {
  const name = value.trim().replace(/\\/g, '/');
  if (!name || /^https?:\/\//i.test(name) || name.includes(';')) return null;
  if (name.includes('\0') || name.split('/').includes('..')) return null;
  const path = posix.normalize(name).replace(/^(\.\/)+|^\/+/g, '');
  const exact = attachments.get(path);
  if (exact) return exact;
  if (path.includes('/')) {
    // `<row-key>/<filename>`, written without the attachments/ prefix (F-094).
    return path.startsWith(BUNDLE_ATTACHMENTS_DIR)
      ? null
      : (attachments.get(`${BUNDLE_ATTACHMENTS_DIR}${path}`) ?? null);
  }
  const key = attachmentNameKey(path);
  const hits = [...attachments.values()].filter(
    (e) => attachmentNameKey(posix.basename(e.path)) === key,
  );
  return hits.length === 1 ? hits[0]! : null;
}
