/**
 * internal D9 (internal) — the error every non-2xx proof answer becomes.
 *
 * Its own module so the handler can tell refusals apart (`status`, and the
 * Levr `code` from the body's `error` field, e.g. `session_already_published`)
 * without importing the SDK-backed routes.
 */
export class ProofApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = 'ProofApiError';
  }
}

/** True when `err` is a proof answer with this status and Levr code. */
export function isProofRefusal(
  err: unknown,
  status: number,
  code: string,
): err is ProofApiError {
  return (
    err instanceof ProofApiError && err.status === status && err.code === code
  );
}
