/**
 * What the CI gate command tests share. Import this module before the command
 * under test: importing it mocks the SDK, its client and the login.
 */
import { vi } from 'vitest';

import type { LocalContext } from '../../context.js';

/** The SDK calls the CI gate commands make. */
export const sdk = {
  issueFindAllV1: vi.fn(),
  issueGateVerificationGateStatusV1: vi.fn(),
  issueGateVerificationClaimGateAttemptV1: vi.fn(),
  issueGateVerificationReportGateResultsV1: vi.fn(),
  client: { setConfig: vi.fn(), getConfig: vi.fn(() => ({})) },
};
vi.mock('@levr-one/sdk', () => sdk);
vi.mock('../../auth/resolve-token.js', () => ({
  resolveToken: vi.fn(() => Promise.resolve({ type: 'pat', token: 't' })),
}));
vi.mock('../../utils/sdk-client.js', () => ({ configureClient: vi.fn() }));

/** A context that keeps what the command prints. */
export function recordingContext() {
  const written: string[] = [];
  const ctx = {
    process: {
      stdout: { write: (s: string) => written.push(s) },
      stderr: { write: (s: string) => written.push(s) },
      exitCode: undefined as number | undefined,
    },
    logger: {
      setVerbose: vi.fn(),
      error: vi.fn((m: string) => written.push(`error ${m}`)),
      info: vi.fn(),
      debug: vi.fn(),
    },
  } as unknown as LocalContext & { process: { exitCode?: number } };
  return { ctx, written };
}
