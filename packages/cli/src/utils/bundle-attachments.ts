/**
 * Pre-upload a bundle's attachments for `levr import` (internal D8; D7 req 3,
 * DD28).
 *
 * A streamed import session never carries file bytes. For each row, every
 * `attachment_filenames` reference that names a file in the bundle is
 * uploaded on its own through `POST /v1/attachment/upload` as an UNLINKED
 * staged file (once per bundle path, however many rows name it), and the row
 * is sent with `attachment_staged_ids`: the staged ids, `|`-joined, paired BY
 * POSITION with `attachment_filenames`.
 *
 * The server drops empty `|` segments before it pairs the two cells, so a
 * blank staged id cannot hold a position. The rewritten filenames cell
 * therefore lists the uploaded references FIRST, in their original order,
 * then everything else (URLs, which the server fetches itself, and names the
 * bundle does not hold, which it reports as ATTACHMENT_MISSING).
 *
 * A dry run uploads NOTHING (F-014): an uploaded file is a staged_upload row
 * and a stored object that a dry run would leave behind. It resolves each
 * reference in the bundle and counts what a committed import would upload;
 * the rows go to the server unchanged.
 *
 * The references column is the one the confirmed mapping maps to
 * `attachment_filenames`; on --resume (no mapping is confirmed) it is found
 * in each row by name, so no extra pass over the file is needed (F-065).
 */
import { posix } from 'node:path';
import { uploadAttachment } from './sdk-client.js';
import {
  MAX_ATTACHMENT_BYTES,
  readEntry,
  resolveBundleReference,
} from './zip-bundle.js';
import type { BundleEntry, OpenedBundle } from './zip-bundle.js';

export const ATTACHMENT_FILENAMES_COLUMN = 'attachment_filenames';
const ATTACHMENT_STAGED_IDS_COLUMN = 'attachment_staged_ids';

export interface AttachmentUploadReport {
  uploaded: number;
  /** Dry run: the bundle files a committed import would upload. */
  wouldUpload: number;
  /** Bundle files over MAX_ATTACHMENT_BYTES, or refused by the server. */
  failed: Array<{ path: string; reason: string }>;
}

function splitCell(cell: unknown): string[] {
  if (Array.isArray(cell)) return cell.flatMap((v) => splitCell(v));
  if (typeof cell !== 'string') return [];
  return cell
    .split('|')
    .map((v) => v.trim())
    .filter((v) => v.length > 0);
}

/**
 * The row's references column: `attachment_filenames` exactly, else a
 * header that normalises to it (`Attachment Filenames`), else none.
 */
export function filenamesColumnOf(row: Record<string, unknown>): string | null {
  const keys = Object.keys(row);
  if (keys.includes(ATTACHMENT_FILENAMES_COLUMN)) {
    return ATTACHMENT_FILENAMES_COLUMN;
  }
  return (
    keys.find(
      (h) =>
        h.trim().toLowerCase().replace(/\s+/g, '_') ===
        ATTACHMENT_FILENAMES_COLUMN,
    ) ?? null
  );
}

/** Uploads each bundle file once and rewrites rows to reference the ids. */
export class BundleAttachmentUploader {
  private readonly staged = new Map<string, string | null>();
  readonly report: AttachmentUploadReport = {
    uploaded: 0,
    wouldUpload: 0,
    failed: [],
  };

  constructor(
    private readonly bundle: OpenedBundle,
    /** The file column that holds the references; null = find it per row. */
    private readonly filenamesHeader: string | null,
    private readonly upload: typeof uploadAttachment = uploadAttachment,
    /** Upload nothing; count what would be uploaded (F-014). */
    private readonly dryRun = false,
  ) {}

  /** The row with its references uploaded and `attachment_staged_ids` set. */
  async prepareRow(
    row: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const header = this.filenamesHeader ?? filenamesColumnOf(row);
    if (header === null) return row;
    const values = splitCell(row[header]);
    if (values.length === 0) return row;
    if (this.dryRun) {
      for (const value of values) {
        const entry = resolveBundleReference(this.bundle.attachments, value);
        if (entry) this.countDryRun(entry);
      }
      return row;
    }
    const uploaded: Array<{ value: string; id: string }> = [];
    const rest: string[] = [];
    for (const value of values) {
      const entry = resolveBundleReference(this.bundle.attachments, value);
      const id = entry ? await this.stagedIdOf(entry) : null;
      if (id) uploaded.push({ value, id });
      else rest.push(value);
    }
    if (uploaded.length === 0) return row;
    return {
      ...row,
      [header]: [...uploaded.map((u) => u.value), ...rest].join('|'),
      [ATTACHMENT_STAGED_IDS_COLUMN]: uploaded.map((u) => u.id).join('|'),
    };
  }

  private countDryRun(entry: BundleEntry): void {
    if (this.staged.has(entry.path)) return;
    this.staged.set(entry.path, null);
    if (entry.size > MAX_ATTACHMENT_BYTES) {
      this.report.failed.push({
        path: entry.path,
        reason: `larger than ${MAX_ATTACHMENT_BYTES} bytes`,
      });
    } else {
      this.report.wouldUpload += 1;
    }
  }

  private async stagedIdOf(entry: BundleEntry): Promise<string | null> {
    if (this.staged.has(entry.path)) return this.staged.get(entry.path)!;
    let id: string | null = null;
    if (entry.size > MAX_ATTACHMENT_BYTES) {
      this.report.failed.push({
        path: entry.path,
        reason: `larger than ${MAX_ATTACHMENT_BYTES} bytes`,
      });
    } else {
      try {
        const bytes = await readEntry(this.bundle.path, entry);
        const outcome = await this.upload({
          related_type: 'unlinked',
          file: new File([new Uint8Array(bytes)], posix.basename(entry.path)),
        });
        if (outcome.data?.id && outcome.status < 300) {
          id = outcome.data.id;
          this.report.uploaded += 1;
        } else {
          this.report.failed.push({
            path: entry.path,
            reason: `upload refused (HTTP ${outcome.status})`,
          });
        }
      } catch (err) {
        this.report.failed.push({
          path: entry.path,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }
    this.staged.set(entry.path, id);
    return id;
  }
}
