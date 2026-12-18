import { describe, it, expect, vi } from 'vitest';

vi.mock('@levr-one/sdk', () => ({
  client: { post: vi.fn(), get: vi.fn() },
  issueFindAllV1: vi.fn(),
}));

import { client } from '@levr-one/sdk';
import { publishProof } from './proofApi.js';
import { ProofApiError, isProofRefusal } from './proofApiError.js';

const mockPost = vi.mocked(client.post);

describe('proofApi (internal)', () => {
  it('a refusal carries the Levr code from the body, so publish can tell session_already_published apart', async () => {
    mockPost.mockResolvedValue({
      ok: false,
      response: { status: 409 },
      error: {
        statusCode: 409,
        error: 'session_already_published',
        message: 'This proof session is already published.',
      },
    } as never);

    const err = await publishProof('01a10000-0000-7000-8000-0000000000aa', {
      mode: 'replace',
      script_hash: 'a'.repeat(64),
      duration_ms: 1000,
      assets: [],
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ProofApiError);
    expect(isProofRefusal(err, 409, 'session_already_published')).toBe(true);
    expect((err as ProofApiError).message).toBe(
      'This proof session is already published.',
    );
  });

  it('a body without a code leaves code null', async () => {
    mockPost.mockResolvedValue({
      ok: false,
      response: { status: 500 },
      error: 'boom',
    } as never);

    const err = await publishProof('01a10000-0000-7000-8000-0000000000aa', {
      mode: 'replace',
      script_hash: 'a'.repeat(64),
      duration_ms: 1000,
      assets: [],
    }).catch((e: unknown) => e);

    expect((err as ProofApiError).code).toBeNull();
    expect(isProofRefusal(err, 409, 'session_already_published')).toBe(false);
  });
});
