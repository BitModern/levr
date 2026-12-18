/**
 * internal D9 (internal) — the Levr routes `levr proof` calls.
 *
 * All through the `@levr-one/sdk` client (auth, Workspace-Id and base URL come
 * from `connect`). Narration goes through Levr's own proxy
 * (`/v1/proof/sessions/:id/beats`) only: the CLI holds no narration
 * provider name, key or endpoint.
 *
 * Every non-2xx answer becomes a `ProofApiError` carrying the server's own
 * message and its Levr code (the body's `error`, e.g.
 * `session_already_published`); a network failure is left as the fetch error
 * it is.
 */
import { client, issueFindAllV1 } from '@levr-one/sdk';
import { ProofApiError } from './proofApiError.js';

const BEARER = [{ scheme: 'bearer', type: 'http' }] as const;

export type ProofProfileName = 'short' | 'standard' | 'deep';
export type PublishMode = 'replace' | 'add';
/**
 * How the screen is recorded (internal, D15). The server stores it on the
 * session at open: the request's value, else the person's tab capture
 * preference. NULL on a session opened before D15, read as `screencast`.
 */
export type ProofCaptureMode = 'screencast' | 'tabcapture';

export interface ProofSessionView {
  readonly id: string;
  readonly issue_id: string;
  readonly status: string;
  readonly profile: ProofProfileName;
  readonly language: string | null;
  readonly publish_mode: PublishMode;
  readonly script_hash: string | null;
  readonly approved_characters: number | null;
  readonly characters_used: number;
  readonly retakes: number;
  readonly script_cap: number;
  readonly session_cap: number;
  readonly max_seconds: number;
  readonly published_at: string | null;
  /** The session's recording mode; NULL (pre-D15 session) reads as screencast. */
  readonly capture_mode: ProofCaptureMode | null;
  /** The voice chosen for this recording at open, if any. */
  readonly voice_id: string | null;
}

export interface VoicedBeat {
  readonly beat_index: number;
  readonly characters: number;
  readonly retake: boolean;
  readonly audio_base64: string;
  readonly mime_type: string;
  readonly duration_ms: number | null;
  readonly characters_used: number;
  readonly session_cap: number;
}

export interface PublishedAttachment {
  readonly id: string;
  readonly original_file_name?: string;
  readonly proof_kind?: string | null;
}

export interface PublishResult {
  readonly session_id: string;
  readonly issue_id: string;
  readonly mode: PublishMode;
  readonly attachments: readonly PublishedAttachment[];
  readonly replaced: readonly string[];
}

export interface OpenSessionBody {
  issue_id: string;
  profile?: ProofProfileName;
  language?: string;
  publish_mode: PublishMode;
  /** Omitted: the server uses the person's tab capture preference. */
  capture_mode?: ProofCaptureMode;
  /** Omitted: the server resolves the voice per beat as before. */
  voice_id?: string;
}

export interface ApproveScriptBody {
  script_hash: string;
  characters: number;
  profile: ProofProfileName;
}

export interface VoiceBeatBody {
  script_hash: string;
  beat_index: number;
  text: string;
  voice_id?: string;
}

export interface PublishBody {
  mode: PublishMode;
  script_hash: string;
  duration_ms: number;
  assets: { upload_id: string; sha256: string }[];
}

export { ProofApiError };

/** The server's message from an error body, else the HTTP status. */
function messageOf(status: number, error: unknown): string {
  if (error && typeof error === 'object') {
    const m = (error as { message?: unknown }).message;
    if (typeof m === 'string' && m) return m;
    if (Array.isArray(m) && m.length) return m.map(String).join('; ');
  }
  if (typeof error === 'string' && error) return error;
  return `HTTP ${status}`;
}

/** The Levr refusal code from an error body (`error`), if there is one. */
function codeOf(error: unknown): string | null {
  if (error && typeof error === 'object') {
    const c = (error as { error?: unknown }).error;
    if (typeof c === 'string' && c) return c;
  }
  return null;
}

async function call<T>(
  url: string,
  path: Record<string, string> | undefined,
  body: unknown,
  method: 'get' | 'post' = 'post',
): Promise<T> {
  const result = await client[method]<T>({
    url,
    ...(path ? { path } : {}),
    ...(body === undefined ? {} : { body }),
    security: BEARER,
  });
  if (!result.ok) {
    const status = result.response.status;
    throw new ProofApiError(
      status,
      messageOf(status, result.error),
      codeOf(result.error),
    );
  }
  return result.data as T;
}

/** An issue identifier (internal) or UUID → the issue's id. */
export async function resolveIssueId(issue: string): Promise<string> {
  if (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      issue,
    )
  ) {
    return issue;
  }
  const found = await issueFindAllV1({
    query: { 'filter.identifier': [`$eq:${issue}`], limit: 1 },
  });
  const row = (found.data as { data?: Array<{ id: string }> } | undefined)
    ?.data?.[0];
  if (found.error || !row) {
    throw new ProofApiError(
      found.response?.status ?? 404,
      `Issue ${issue} not found in this workspace.`,
    );
  }
  return row.id;
}

export function openProofSession(
  body: OpenSessionBody,
): Promise<ProofSessionView> {
  return call<ProofSessionView>('/v1/proof/sessions', undefined, body);
}

export function approveProofScript(
  sessionId: string,
  body: ApproveScriptBody,
): Promise<ProofSessionView> {
  return call<ProofSessionView>(
    '/v1/proof/sessions/{id}/approve-script',
    { id: sessionId },
    body,
  );
}

export function voiceProofBeat(
  sessionId: string,
  body: VoiceBeatBody,
): Promise<VoicedBeat> {
  return call<VoicedBeat>(
    '/v1/proof/sessions/{id}/beats',
    { id: sessionId },
    body,
  );
}

export function publishProof(
  sessionId: string,
  body: PublishBody,
): Promise<PublishResult> {
  return call<PublishResult>(
    '/v1/proof/sessions/{id}/publish',
    { id: sessionId },
    body,
  );
}

export interface StagedUpload {
  sessionId: string;
  fileName: string;
  mimeType: string;
  bytes: Uint8Array;
}

/**
 * Uploads one file as a staged upload bound to the proof session
 * (`related_type=staged`, `pending_entity_id` = the session id): publish
 * accepts only uploads bound to its own session.
 */
export async function uploadStagedProofFile(
  upload: StagedUpload,
): Promise<{ id: string }> {
  const form = new FormData();
  form.append('related_type', 'staged');
  form.append('pending_entity_id', upload.sessionId);
  form.append(
    'file',
    new Blob([upload.bytes], { type: upload.mimeType }),
    upload.fileName,
  );
  return call<{ id: string }>('/v1/attachment/upload', undefined, form);
}
