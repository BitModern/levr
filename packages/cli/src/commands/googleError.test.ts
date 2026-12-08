import { describe, it, expect, vi } from 'vitest';
import { GOOGLE_ERROR_CODES } from '@levr/tabular/formats';
import type { GoogleErrorCode } from '@levr/tabular/formats';
import type { LocalContext } from '../context.js';
import { printGoogleError } from './googleError.js';

function ctx() {
  const lines: string[] = [];
  const errors: string[] = [];
  const c = {
    process: { exitCode: 0 },
    logger: {
      info: (m: string) => lines.push(m),
      error: (m: string) => errors.push(m),
      warning: vi.fn(),
      success: vi.fn(),
      debug: vi.fn(),
    },
  } as unknown as LocalContext;
  return { c, lines, errors };
}

const CONNECT = 'https://ai.levr.one/w/acme/settings/google-sheets';

describe('printGoogleError (R3-13)', () => {
  it.each(GOOGLE_ERROR_CODES)(
    '%s prints the message and a hint, and exits non-zero',
    (code) => {
      const { c, lines, errors } = ctx();
      printGoogleError({ code, message: `server says ${code}` }, c);
      expect(errors).toEqual([`${code}: server says ${code}`]);
      expect(lines.length).toBeGreaterThan(0);
      expect(c.process.exitCode).toBe(1);
    },
  );

  it.each(['GOOGLE_NOT_CONNECTED', 'GOOGLE_RECONNECT_REQUIRED'] as const)(
    '%s prints the connect link and the levr google connect hint',
    (code) => {
      const { c, lines } = ctx();
      printGoogleError({ code, message: 'm', connect_url: CONNECT }, c);
      expect(lines).toContain(`Connect Google: ${CONNECT}`);
      expect(lines.join('\n')).toContain('levr google connect');
    },
  );

  it('still points at levr google connect when the body has no connect_url', () => {
    const { c, lines } = ctx();
    printGoogleError({ code: 'GOOGLE_NOT_CONNECTED', message: 'm' }, c);
    expect(lines.join('\n')).toContain('levr google connect');
    expect(lines.join('\n')).not.toContain('Connect Google:');
  });

  it.each([
    ['SHEET_NOT_GRANTED', 'anyone with the link'],
    ['SHEET_READ_ONLY', '--sheets-new'],
    ['GOOGLE_NOT_CONFIGURED', 'not configured'],
    ['GOOGLE_UNAVAILABLE', 'try again'],
  ] as Array<[GoogleErrorCode, string]>)(
    '%s prints its fixed hint and no connect link',
    (code, hint) => {
      const { c, lines } = ctx();
      printGoogleError({ code, message: 'm', connect_url: CONNECT }, c);
      expect(lines.join('\n')).toContain(hint);
      expect(lines.join('\n')).not.toContain('levr google connect');
      expect(c.process.exitCode).toBe(1);
    },
  );
});
