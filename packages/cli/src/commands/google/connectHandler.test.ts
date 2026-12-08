import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import type { LocalContext } from '../../context.js';

vi.mock('open', () => ({ default: vi.fn() }));
vi.mock('../../utils/connect.js', () => ({
  connect: vi.fn().mockResolvedValue(true),
}));
vi.mock('../../utils/transfer-api.js', () => ({
  getSheetsInfo: vi.fn(),
}));

import open from 'open';
import { getSheetsInfo } from '../../utils/transfer-api.js';
import {
  appUrl,
  fallbackConnectUrl,
  googleConnectHandler,
} from './connectHandler.js';

const CONNECT = 'https://ai.levr.one/w/acme/settings/google-sheets';

function ctx() {
  const written: string[] = [];
  const errors: string[] = [];
  const lines: string[] = [];
  const c = {
    process: {
      exitCode: 0,
      stdout: { write: (s: string) => written.push(s) },
    },
    logger: {
      error: (m: string) => errors.push(m),
      info: (m: string) => lines.push(m),
      warning: (m: string) => lines.push(m),
      success: vi.fn(),
      debug: vi.fn(),
    },
  } as unknown as LocalContext;
  return { c, written, errors, lines };
}

const info = (extra: Record<string, unknown> = {}) => ({
  available: true,
  connected: false,
  google_email: null,
  needs_reconnect: false,
  connect_url: CONNECT,
  ...extra,
});

describe('levr google connect (internal D8, DD26)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("opens the server's connect URL for this workspace", async () => {
    vi.mocked(getSheetsInfo).mockResolvedValueOnce(info());
    const { c, written } = ctx();
    await googleConnectHandler.call(c, {});
    expect(vi.mocked(open)).toHaveBeenCalledWith(CONNECT);
    expect(written.join('')).toContain(CONNECT);
    expect(c.process.exitCode).toBe(0);
  });

  it('prints the URL when the browser cannot be opened', async () => {
    vi.mocked(getSheetsInfo).mockResolvedValueOnce(info());
    vi.mocked(open).mockRejectedValueOnce(new Error('no browser'));
    const { c, written, lines } = ctx();
    await googleConnectHandler.call(c, {});
    expect(written.join('')).toContain(CONNECT);
    expect(lines.join('\n')).toContain(CONNECT);
    expect(c.process.exitCode).toBe(0);
  });

  it('falls back to the configured app URL when sheets-info cannot be read', async () => {
    vi.mocked(getSheetsInfo).mockRejectedValueOnce(new Error('offline'));
    process.env['LEVR_APP_URL'] = 'http://localhost:3020/';
    try {
      const { c } = ctx();
      await googleConnectHandler.call(c, {});
      expect(vi.mocked(open)).toHaveBeenCalledWith(
        'http://localhost:3020/settings/google-sheets',
      );
    } finally {
      delete process.env['LEVR_APP_URL'];
    }
  });

  it('reports Google as not configured, exit 1, and opens nothing', async () => {
    vi.mocked(getSheetsInfo).mockResolvedValueOnce(
      info({ available: false, connect_url: null }),
    );
    const { c, errors } = ctx();
    await googleConnectHandler.call(c, {});
    expect(errors[0]).toContain('GOOGLE_NOT_CONFIGURED');
    expect(c.process.exitCode).toBe(1);
    expect(vi.mocked(open)).not.toHaveBeenCalled();
  });

  it('never sends or builds a Google scope: the URL it opens is a Levr page', async () => {
    vi.mocked(getSheetsInfo).mockResolvedValueOnce(info());
    await googleConnectHandler.call(ctx().c, {});
    const opened = String(vi.mocked(open).mock.calls[0]![0]);
    expect(opened).not.toMatch(/accounts\.google\.com|scope|googleapis/);
    const source = readFileSync(
      new URL('./connectHandler.ts', import.meta.url),
      'utf8',
    );
    expect(source).not.toMatch(/googleapis\.com\/auth|scope=|drive\.file/);
  });

  it('derives the app URL for known API hosts only', () => {
    expect(appUrl({}, 'https://api.levr.one')).toBe('https://ai.levr.one');
    expect(appUrl({}, 'https://api.levr.now')).toBe('https://ai.levr.now');
    expect(appUrl({}, 'http://localhost:8080')).toBeNull();
    expect(appUrl({ LEVR_APP_URL: 'https://x.test/' }, 'http://h')).toBe(
      'https://x.test',
    );
    expect(fallbackConnectUrl(null)).toBeNull();
  });
});
