import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import JSZip from 'jszip';
import {
  BundleError,
  MAX_ATTACHMENT_BYTES,
  MAX_BUNDLE_BYTES,
  MAX_CENTRAL_DIRECTORY_BYTES,
  crc32Update,
  entryStream,
  extractEntry,
  listBundleEntries,
  openBundle,
  readEntry,
  resolveBundleReference,
  safeEntryPath,
} from './zip-bundle.js';

describe('zip-bundle (internal D8, D7 bundle layout)', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'levr-bundle-test-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function write(
    build: (zip: JSZip) => void,
    options: {
      platform?: 'UNIX' | 'DOS';
      compression?: 'STORE' | 'DEFLATE';
    } = {},
  ): Promise<string> {
    const zip = new JSZip();
    build(zip);
    const path = join(dir, `b${Math.random().toString(36).slice(2)}.zip`);
    writeFileSync(
      path,
      await zip.generateAsync({
        type: 'nodebuffer',
        compression: options.compression ?? 'DEFLATE',
        platform: options.platform ?? 'DOS',
      }),
    );
    return path;
  }

  it('finds <entity>.<ext>, the attachments and the manifest, and inflates entries', async () => {
    const big = 'x'.repeat(100_000);
    const path = await write((z) => {
      z.file('issue.csv', `title\n${big}\n`);
      z.file('attachments/01a/log.txt', 'hello');
      z.file('manifest.json', '{}');
    });
    const bundle = await openBundle(path, 'issue');
    expect(bundle.dataFile.path).toBe('issue.csv');
    expect(bundle.dataFile.format).toBe('csv');
    expect(bundle.manifest).toBe(true);
    expect([...bundle.attachments.keys()]).toEqual(['attachments/01a/log.txt']);
    const out = join(dir, 'issue.csv');
    await extractEntry(path, bundle.dataFile, out);
    expect(readFileSync(out, 'utf8')).toBe(`title\n${big}\n`);
    expect(
      (
        await readEntry(
          path,
          bundle.attachments.get('attachments/01a/log.txt')!,
        )
      ).toString(),
    ).toBe('hello');
  });

  it('reads stored (uncompressed) entries too, and notes a missing manifest', async () => {
    const path = await write(
      (z) => {
        z.file('data.ndjson', '{"a":1}\n');
      },
      { compression: 'STORE' },
    );
    const bundle = await openBundle(path, 'test');
    expect(bundle.manifest).toBe(false);
    const out = join(dir, 'd.ndjson');
    await extractEntry(path, bundle.dataFile, out);
    expect(readFileSync(out, 'utf8')).toBe('{"a":1}\n');
  });

  it('refuses a bundle with no data file, or two', async () => {
    const none = await write((z) => {
      z.file('attachments/x/a.png', 'p');
    });
    await expect(openBundle(none, 'test')).rejects.toMatchObject({
      code: 'NO_DATA_FILE',
    });
    const two = await write((z) => {
      z.file('a.csv', 'x\n');
      z.file('b.json', '[]');
    });
    await expect(openBundle(two, 'test')).rejects.toMatchObject({
      code: 'AMBIGUOUS_DATA_FILE',
    });
  });

  it('finds an .xml data file, as the web import does (F-017)', async () => {
    const path = await write((z) => {
      z.file('test.xml', '<project/>');
      z.file('manifest.json', '{}');
    });
    const bundle = await openBundle(path, 'test');
    expect(bundle.dataFile.path).toBe('test.xml');
    expect(bundle.dataFile.format).toBe('xml');
  });

  it('refuses a zip-slip entry before any row is read', async () => {
    const path = await write((z) => {
      z.file('test.csv', 'x\n');
      z.file('../escape.txt', 'boom');
    });
    await expect(openBundle(path, 'test')).rejects.toMatchObject({
      code: 'ZIP_SLIP',
    });
    expect(() => safeEntryPath('/etc/passwd')).toThrow(BundleError);
    expect(() => safeEntryPath('C:\\x.txt')).toThrow(BundleError);
    expect(safeEntryPath('./a/b.txt')).toBe('a/b.txt');
  });

  it('refuses a symlink entry', async () => {
    const path = await write(
      (z) => {
        z.file('test.csv', 'x\n');
        z.file('attachments/a/link', '/etc/passwd', {
          unixPermissions: 0o120777,
        });
      },
      { platform: 'UNIX' },
    );
    await expect(openBundle(path, 'test')).rejects.toMatchObject({
      code: 'SYMLINK_ENTRY',
    });
  });

  it('refuses a file that is not a zip', async () => {
    const path = join(dir, 'not.zip');
    writeFileSync(path, 'just text, long enough to have no end record at all');
    await expect(openBundle(path, 'test')).rejects.toMatchObject({
      code: 'MALFORMED_ZIP',
    });
  });

  it('resolves a reference by exact path, or by a unique bare name', async () => {
    const path = await write((z) => {
      z.file('test.csv', 'x\n');
      z.file('attachments/a/shot.png', '1');
      z.file('attachments/b/log.txt', '2');
      z.file('attachments/c/log.txt', '3');
    });
    const { attachments } = await openBundle(path, 'test');
    expect(
      resolveBundleReference(attachments, 'attachments/a/shot.png')?.path,
    ).toBe('attachments/a/shot.png');
    expect(resolveBundleReference(attachments, 'shot.png')?.path).toBe(
      'attachments/a/shot.png',
    );
    // Two entries share the name: never guessed.
    expect(resolveBundleReference(attachments, 'log.txt')).toBeNull();
    expect(
      resolveBundleReference(attachments, 'https://x/shot.png'),
    ).toBeNull();
    expect(resolveBundleReference(attachments, '../shot.png')).toBeNull();
  });

  // -------------------------------------------------------------------------
  // Fail-closed guards on byte-crafted archives (F-064, F-013, F-093)
  // -------------------------------------------------------------------------

  /** The offset of `name`'s central directory header in `buf`. */
  function centralHeader(buf: Buffer, name: string): number {
    for (let i = buf.length - 46; i >= 0; i--) {
      if (
        buf.readUInt32LE(i) === 0x02014b50 &&
        buf.toString('utf8', i + 46, i + 46 + buf.readUInt16LE(i + 28)) === name
      ) {
        return i;
      }
    }
    throw new Error(`no central header for ${name}`);
  }

  function eocdOf(buf: Buffer): number {
    for (let i = buf.length - 22; i >= 0; i--) {
      if (buf.readUInt32LE(i) === 0x06054b50) return i;
    }
    throw new Error('no EOCD');
  }

  interface RawEntry {
    name: string;
    /** The entry's stored bytes (compressed, for method 8). */
    bytes?: Buffer;
    /** Instead of `bytes`: this many zero bytes, left as a sparse hole. */
    holeBytes?: number;
    method?: 0 | 8;
    /** Uncompressed size; defaults to the stored length. */
    size?: number;
    crc?: number;
  }

  /**
   * Write a ZIP by hand, the way the export's archiver lays it out (local
   * headers, data, central directory, end record), seeking past hole bytes
   * so a bundle over 250 MB costs no disk.
   */
  function writeRawZip(path: string, entries: RawEntry[]): void {
    const fd = openSync(path, 'w');
    try {
      let pos = 0;
      const central: Buffer[] = [];
      for (const e of entries) {
        const name = Buffer.from(e.name);
        const stored = e.bytes?.length ?? e.holeBytes ?? 0;
        const size = e.size ?? stored;
        const crc = e.crc ?? (e.bytes ? crc32Update(0, e.bytes) : 0);
        const method = e.method ?? 0;
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(method, 8);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(stored, 18);
        local.writeUInt32LE(size, 22);
        local.writeUInt16LE(name.length, 26);
        const offset = pos;
        writeSync(fd, Buffer.concat([local, name]), 0, 30 + name.length, pos);
        pos += 30 + name.length;
        if (e.bytes) writeSync(fd, e.bytes, 0, e.bytes.length, pos);
        pos += stored;
        const cd = Buffer.alloc(46);
        cd.writeUInt32LE(0x02014b50, 0);
        cd.writeUInt16LE(20, 4);
        cd.writeUInt16LE(20, 6);
        cd.writeUInt16LE(method, 10);
        cd.writeUInt32LE(crc, 16);
        cd.writeUInt32LE(stored, 20);
        cd.writeUInt32LE(size, 24);
        cd.writeUInt16LE(name.length, 28);
        cd.writeUInt32LE(offset, 42);
        central.push(cd, name);
      }
      const cdBytes = Buffer.concat(central);
      writeSync(fd, cdBytes, 0, cdBytes.length, pos);
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(entries.length, 8);
      eocd.writeUInt16LE(entries.length, 10);
      eocd.writeUInt32LE(cdBytes.length, 12);
      eocd.writeUInt32LE(pos, 16);
      writeSync(fd, eocd, 0, 22, pos + cdBytes.length);
    } finally {
      closeSync(fd);
    }
  }

  /** A deflated bundle, patched in place before it is written. */
  async function crafted(
    patch: (buf: Buffer) => Buffer | void,
    content = 'hello world, hello world, hello world',
  ): Promise<string> {
    const zip = new JSZip();
    zip.file('test.csv', 'name\nx\n');
    zip.file('attachments/a/log.txt', content);
    const buf = await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
    });
    const out = patch(buf) ?? buf;
    const path = join(dir, `c${Math.random().toString(36).slice(2)}.zip`);
    writeFileSync(path, out);
    return path;
  }

  async function logEntry(path: string) {
    const bundle = await openBundle(path, 'test');
    return bundle.attachments.get('attachments/a/log.txt')!;
  }

  it('refuses an encrypted entry (ENCRYPTED_ZIP)', async () => {
    const path = await crafted((buf) => {
      const cd = centralHeader(buf, 'attachments/a/log.txt');
      buf.writeUInt16LE(buf.readUInt16LE(cd + 8) | 0x1, cd + 8);
    });
    await expect(openBundle(path, 'test')).rejects.toMatchObject({
      code: 'ENCRYPTED_ZIP',
    });
  });

  it('refuses a ZIP64 archive (ZIP64_NOT_SUPPORTED)', async () => {
    const path = await crafted((buf) => {
      buf.writeUInt16LE(0xffff, eocdOf(buf) + 10);
    });
    await expect(listBundleEntries(path)).rejects.toMatchObject({
      code: 'ZIP64_NOT_SUPPORTED',
    });
  });

  it("accepts more than the server's 10 000 entries: the export has no count cap (F-310)", async () => {
    const x = Buffer.from('x');
    const crc = crc32Update(0, x);
    const entries: RawEntry[] = [
      { name: 'test.csv', bytes: Buffer.from('name\nx\n') },
    ];
    for (let i = 0; i < 10_001; i++) {
      entries.push({ name: `attachments/${i}/f.txt`, bytes: x, crc });
    }
    const path = join(dir, 'many.zip');
    writeRawZip(path, entries);
    const bundle = await openBundle(path, 'test');
    expect(bundle.attachments.size).toBe(10_001);
  });

  it('refuses a central directory over MAX_CENTRAL_DIRECTORY_BYTES before reading it (F-310)', async () => {
    const path = join(dir, 'huge-cd.zip');
    const size = MAX_CENTRAL_DIRECTORY_BYTES + 1 + 22;
    writeFileSync(path, '');
    truncateSync(path, size); // sparse: nothing that size is written
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(1, 8);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(MAX_CENTRAL_DIRECTORY_BYTES + 1, 12);
    eocd.writeUInt32LE(0, 16);
    const fd = openSync(path, 'r+');
    try {
      writeSync(fd, eocd, 0, 22, size - 22);
    } finally {
      closeSync(fd);
    }
    await expect(listBundleEntries(path)).rejects.toMatchObject({
      code: 'BUNDLE_TOO_LARGE',
    });
  });

  it('refuses an unsupported compression method (UNSUPPORTED_COMPRESSION)', async () => {
    const path = await crafted((buf) => {
      buf.writeUInt16LE(99, centralHeader(buf, 'attachments/a/log.txt') + 10);
    });
    await expect(entryStream(path, await logEntry(path))).rejects.toMatchObject(
      { code: 'UNSUPPORTED_COMPRESSION' },
    );
  });

  it('refuses an entry that inflates past its declared size (ENTRY_SIZE_MISMATCH)', async () => {
    const path = await crafted((buf) => {
      buf.writeUInt32LE(5, centralHeader(buf, 'attachments/a/log.txt') + 24);
    });
    await expect(readEntry(path, await logEntry(path))).rejects.toMatchObject({
      code: 'ENTRY_SIZE_MISMATCH',
    });
  });

  it('refuses an entry that inflates SHORT of its declared size (ENTRY_SIZE_MISMATCH)', async () => {
    const path = await crafted((buf) => {
      const cd = centralHeader(buf, 'attachments/a/log.txt');
      buf.writeUInt32LE(buf.readUInt32LE(cd + 24) + 10, cd + 24);
    });
    await expect(readEntry(path, await logEntry(path))).rejects.toMatchObject({
      code: 'ENTRY_SIZE_MISMATCH',
    });
  });

  it('refuses an attachment declared over 50 MB (ATTACHMENT_TOO_LARGE)', async () => {
    const path = await crafted((buf) => {
      buf.writeUInt32LE(
        60 * 1024 * 1024,
        centralHeader(buf, 'attachments/a/log.txt') + 24,
      );
    });
    await expect(readEntry(path, await logEntry(path))).rejects.toMatchObject({
      code: 'ATTACHMENT_TOO_LARGE',
    });
  });

  it('a corrupt deflate stream is a MALFORMED_ZIP rejection, never an uncaught exception (F-013)', async () => {
    const path = await crafted((buf) => {
      const cd = centralHeader(buf, 'attachments/a/log.txt');
      const local = buf.readUInt32LE(cd + 42);
      const start =
        local +
        30 +
        buf.readUInt16LE(local + 26) +
        buf.readUInt16LE(local + 28);
      // BFINAL=1, BTYPE=11 (reserved): zlib fails on the first byte.
      buf.fill(0xff, start, start + buf.readUInt32LE(cd + 20));
    });
    const uncaught: unknown[] = [];
    const onUncaught = (err: unknown) => uncaught.push(err);
    process.on('uncaughtException', onUncaught);
    try {
      const entry = await logEntry(path);
      await expect(readEntry(path, entry)).rejects.toMatchObject({
        code: 'MALFORMED_ZIP',
      });
      const out = join(dir, 'out.txt');
      await expect(extractEntry(path, entry, out)).rejects.toMatchObject({
        code: 'MALFORMED_ZIP',
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
    } finally {
      process.off('uncaughtException', onUncaught);
    }
    expect(uncaught).toEqual([]);
  });

  it('computes the ZIP CRC-32 incrementally (F-225)', () => {
    const whole = crc32Update(0, Buffer.from('123456789'));
    expect(whole).toBe(0xcbf43926);
    const split = crc32Update(
      crc32Update(0, Buffer.from('1234')),
      Buffer.from('56789'),
    );
    expect(split).toBe(0xcbf43926);
    expect(crc32Update(0, Buffer.alloc(0))).toBe(0);
  });

  it('refuses an entry whose bytes fail the directory CRC-32 (CRC_MISMATCH, F-225)', async () => {
    const path = await crafted((buf) => {
      const cd = centralHeader(buf, 'attachments/a/log.txt');
      buf.writeUInt32LE((buf.readUInt32LE(cd + 16) ^ 0x1) >>> 0, cd + 16);
    });
    const entry = await logEntry(path);
    await expect(readEntry(path, entry)).rejects.toMatchObject({
      code: 'CRC_MISMATCH',
    });
    await expect(
      extractEntry(path, entry, join(dir, 'crc.txt')),
    ).rejects.toMatchObject({ code: 'CRC_MISMATCH' });
  });

  it('refuses a stored entry whose bytes were altered in place (CRC_MISMATCH, F-225)', async () => {
    const zip = new JSZip();
    zip.file('test.csv', 'name\nx\n');
    zip.file('attachments/a/log.txt', 'hello world');
    const buf = await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'STORE',
    });
    const cd = centralHeader(buf, 'attachments/a/log.txt');
    const local = buf.readUInt32LE(cd + 42);
    const start =
      local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    buf[start] = 'j'.charCodeAt(0); // same size, different bytes
    const path = join(dir, 'stored-crc.zip');
    writeFileSync(path, buf);
    await expect(readEntry(path, await logEntry(path))).rejects.toMatchObject({
      code: 'CRC_MISMATCH',
    });
  });

  it('refuses attachments whose declared uncompressed total is over 250 MB (BUNDLE_TOO_LARGE, F-225, F-310)', async () => {
    const path = await crafted((buf) => {
      // One attachment declared past the export's attachment cap: refused
      // from the directory before any entry inflates.
      buf.writeUInt32LE(
        MAX_BUNDLE_BYTES + 1,
        centralHeader(buf, 'attachments/a/log.txt') + 24,
      );
    });
    await expect(listBundleEntries(path)).rejects.toMatchObject({
      code: 'BUNDLE_TOO_LARGE',
    });
  });

  it('counts only attachments toward the 250 MB cap, as the export does (F-310)', async () => {
    const path = await crafted((buf) => {
      // A 3 GiB data file next to a 200 MB attachment: the export streams
      // its data file without a byte cap, so neither is refused here.
      buf.writeUInt32LE(3 * 1024 ** 3, centralHeader(buf, 'test.csv') + 24);
      buf.writeUInt32LE(
        200 * 1024 * 1024,
        centralHeader(buf, 'attachments/a/log.txt') + 24,
      );
    });
    const bundle = await openBundle(path, 'test');
    expect(bundle.dataFile.size).toBe(3 * 1024 ** 3);
  });

  it('round-trips an export-sized bundle: a 96 MiB data file and 250 MB of attachments in a zip over 250 MB (F-310)', async () => {
    // The server's export (bundle-writer.ts) streams the data file with no
    // byte cap and packs attachments up to MAX_BUNDLE_BYTES in all, each up
    // to MAX_ATTACHMENT_BYTES; incompressible attachments make the zip
    // itself larger than 250 MB. The old server-side import caps (64 MB
    // data file, 250 MB over every entry and over the zip) refused it.
    const MiB = 1024 * 1024;
    const rowChunk = Buffer.from(
      Array.from(
        { length: MiB / 64 },
        (_, i) => `Test ${String(i).padStart(8, '0')},${'d'.repeat(49)}\n`,
      ).join(''),
    );
    expect(rowChunk.length).toBe(MiB);
    const header = Buffer.from('name,description\n');
    const parts = [header];
    let dataCrc = crc32Update(0, header);
    for (let i = 0; i < 96; i++) {
      parts.push(rowChunk);
      dataCrc = crc32Update(dataCrc, rowChunk);
    }
    const dataBytes = Buffer.concat(parts);
    const dataSize = dataBytes.length;
    const dataDeflated = deflateRawSync(dataBytes);

    // Five attachments of MAX_ATTACHMENT_BYTES: MAX_BUNDLE_BYTES exactly,
    // the most the export packs. STORED, as incompressible files end up;
    // their bytes are left as holes in a sparse file (zeros).
    const attachmentCount = MAX_BUNDLE_BYTES / MAX_ATTACHMENT_BYTES;
    expect(attachmentCount).toBe(5);
    let zeroCrc = 0;
    const zeros = Buffer.alloc(MiB);
    for (let i = 0; i < MAX_ATTACHMENT_BYTES / MiB; i++) {
      zeroCrc = crc32Update(zeroCrc, zeros);
    }
    const manifest = Buffer.from(JSON.stringify({ complete: true }));
    const entries: RawEntry[] = [
      {
        name: 'test.csv',
        bytes: dataDeflated,
        method: 8,
        size: dataSize,
        crc: dataCrc,
      },
    ];
    for (let i = 0; i < attachmentCount; i++) {
      entries.push({
        name: `attachments/row${i}/shot.png`,
        holeBytes: MAX_ATTACHMENT_BYTES,
        crc: zeroCrc,
      });
    }
    entries.push({ name: 'manifest.json', bytes: manifest });
    const path = join(dir, 'export-sized.zip');
    writeRawZip(path, entries);
    expect(statSync(path).size).toBeGreaterThan(MAX_BUNDLE_BYTES);

    const bundle = await openBundle(path, 'test');
    expect(bundle.manifest).toBe(true);
    expect(bundle.dataFile.size).toBe(dataSize);
    expect(bundle.attachments.size).toBe(attachmentCount);

    const out = join(dir, 'test.csv');
    await extractEntry(path, bundle.dataFile, out);
    expect(statSync(out).size).toBe(dataSize);
    expect(readFileSync(out).subarray(0, 40).toString()).toBe(
      dataBytes.subarray(0, 40).toString(),
    );
    rmSync(out);
    for (const entry of bundle.attachments.values()) {
      const bytes = await readEntry(path, entry);
      expect(bytes.length).toBe(MAX_ATTACHMENT_BYTES);
    }
  }, 120_000);

  it('finds the real end record when the comment contains its signature (F-093)', async () => {
    const zip = new JSZip();
    zip.file('test.csv', 'name\nx\n');
    // PK\x05\x06 followed by 18 bytes: a fake end record inside the comment.
    const fake = 'PK\u0005\u0006' + 'z'.repeat(30);
    const buf = await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      comment: fake,
    });
    const path = join(dir, 'commented.zip');
    writeFileSync(path, buf);
    const entries = await listBundleEntries(path);
    expect(entries.map((e) => e.path)).toEqual(['test.csv']);
  });

  it('resolves a <row-key>/<filename> reference written without attachments/ (F-094)', async () => {
    const path = await write((z) => {
      z.file('test.csv', 'x\n');
      z.file('attachments/a/shot.png', '1');
    });
    const { attachments } = await openBundle(path, 'test');
    expect(resolveBundleReference(attachments, 'a/shot.png')?.path).toBe(
      'attachments/a/shot.png',
    );
    expect(resolveBundleReference(attachments, 'b/shot.png')).toBeNull();
  });
});
