import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedAuth, StoredCredentials } from '../types/auth-types.js';

// The login file, never the one of whoever runs the tests.
const file = vi.hoisted(() => ({ login: null as unknown }));
vi.mock('./credentials.js', () => ({
  readCredentials: () => file.login,
  writeCredentials: (creds: unknown) => {
    file.login = creds;
  },
  deleteCredentials: () => {
    file.login = null;
    return true;
  },
}));

import {
  LOST_REPLY_RETRY_MS,
  loginRenewer,
  RENEWAL_RETRY_MS,
} from './login-renewer.js';
import { TransientRefreshError } from './token-refresh.js';

const HOUR = 60 * 60 * 1000;
const originalEnv = process.env;

const login = (
  token: string,
  options: { left?: number; user?: string; server?: string } = {},
): StoredCredentials => ({
  version: 1,
  api_url: options.server ?? 'https://levr.test',
  access_token: token,
  refresh_token: `${token}-refresh`,
  expires_at: new Date(Date.now() + (options.left ?? HOUR)).toISOString(),
  user: { id: options.user ?? 'me', email: 'e', workspace_id: 'ws' },
});

const lost = (): never => {
  throw new TypeError('fetch failed');
};
const down = () => new Response('', { status: 503 });
const refused = () =>
  Response.json({ error: 'invalid_grant' }, { status: 400 });
const renewed = () =>
  Response.json({
    access_token: 'new',
    refresh_token: 'new-refresh',
    expires_in: 3600,
  });

describe('loginRenewer', () => {
  let session: ResolvedAuth;
  let reply: () => Response;
  let requests: number;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    process.env = { HOME: originalEnv['HOME'] };
    file.login = login('old', { left: 60_000 });
    session = { token: 'old', type: 'jwt', source: 'stored' };
    reply = renewed;
    requests = 0;
    vi.stubGlobal('fetch', () => {
      requests++;
      return Promise.resolve().then(() => reply());
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    process.env = originalEnv;
  });

  const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

  it('puts the new token on the session, with one request for calls at the same time', async () => {
    const renew = loginRenewer(session);
    await Promise.all([renew(), renew(), renew()]);
    expect(session.token).toBe('new');
    expect(requests).toBe(1);
  });

  it('never renews a LEVR_TOKEN', async () => {
    session = { token: 'env', type: 'pat', source: 'env' };
    await loginRenewer(session)();
    expect(session.token).toBe('env');
    expect(requests).toBe(0);
  });

  it('pauses after a renewal that failed for now, then tries again', async () => {
    reply = down;
    const renew = loginRenewer(session);
    await expect(renew()).rejects.toBeInstanceOf(TransientRefreshError);
    later(RENEWAL_RETRY_MS - 1);
    await renew();
    expect(requests).toBe(1);

    later(1);
    await expect(renew()).rejects.toBeInstanceOf(TransientRefreshError);
    expect(requests).toBe(2);

    reply = renewed;
    later(RENEWAL_RETRY_MS);
    await renew();
    expect(session.token).toBe('new');
  });

  it('tries again soon, once, after a lost reply', async () => {
    reply = lost;
    const renew = loginRenewer(session);
    await expect(renew()).rejects.toBeInstanceOf(TransientRefreshError);
    later(LOST_REPLY_RETRY_MS);
    await expect(renew()).rejects.toBeInstanceOf(TransientRefreshError);
    later(LOST_REPLY_RETRY_MS);
    await renew();
    expect(requests).toBe(2);

    reply = renewed;
    later(RENEWAL_RETRY_MS);
    await renew();
    expect(session.token).toBe('new');
  });

  it('tries again soon after an unusable reply, and again after a success', async () => {
    // The body was cut short: the server may have spent the refresh token.
    reply = () => new Response('', { status: 200 });
    const renew = loginRenewer(session);
    await expect(renew()).rejects.toThrow('unusable response');
    reply = renewed;
    later(LOST_REPLY_RETRY_MS);
    await renew();
    expect(session.token).toBe('new');

    // An hour on, the renewed login runs out and a reply is lost again.
    later(HOUR);
    reply = lost;
    await expect(renew()).rejects.toThrow('fetch failed');
    later(LOST_REPLY_RETRY_MS);
    await expect(renew()).rejects.toThrow('fetch failed');
    expect(requests).toBe(4);
  });

  it.each([
    ['an error', down],
    ['no reply', lost],
  ])(
    'stays under the 5 uses in 10 minutes when it gets %s',
    async (_name, fail) => {
      reply = fail;
      const renew = loginRenewer(session);
      for (let second = 0; second < 10 * 60; second++) {
        await renew().catch(() => {});
        later(1000);
      }
      expect(requests).toBeGreaterThan(2);
      expect(requests).toBeLessThanOrEqual(5);
    },
  );

  it('says once that the login is lost, and takes a new login of the same user', async () => {
    reply = refused;
    const renew = loginRenewer(session);
    await expect(renew()).rejects.toThrow("Run 'levr auth login'");
    later(RENEWAL_RETRY_MS);
    await renew();
    expect(session.token).toBe('old');

    file.login = login('again');
    later(RENEWAL_RETRY_MS);
    await renew();
    expect(session.token).toBe('again');

    // Lost a second time.
    file.login = null;
    await expect(renew()).rejects.toThrow('Not authenticated');
  });

  it('says that the login is gone after one that could not be saved', async () => {
    // Read-only: the renewed login cannot replace this one.
    const old = file.login;
    Object.defineProperty(file, 'login', {
      configurable: true,
      get: () => old,
      set: () => {
        throw new Error('EACCES');
      },
    });
    const renew = loginRenewer(session);
    await expect(renew()).rejects.toThrow('EACCES');

    Object.defineProperty(file, 'login', { writable: true, value: old });
    reply = refused;
    later(RENEWAL_RETRY_MS);
    await expect(renew()).rejects.toThrow("Run 'levr auth login'");
  });

  it('says so when the login is lost for another reason', async () => {
    const renew = loginRenewer(session);
    file.login = login('other', { user: 'other' });
    await expect(renew()).rejects.toThrow('another user or server');

    file.login = login('mine', { left: 60_000 });
    reply = refused;
    later(RENEWAL_RETRY_MS);
    await expect(renew()).rejects.toThrow("Run 'levr auth login'");
  });

  it.each([
    ['another user', { user: 'other' }],
    ['another server', { server: 'https://other.test' }],
  ])('leaves a login of %s alone', async (_name, whose) => {
    const renew = loginRenewer(session);
    // About to expire, so that taking it over would also spend its token.
    const other = login('other', { ...whose, left: 60_000 });
    file.login = other;

    await expect(renew()).rejects.toThrow('another user or server');
    expect(session.token).toBe('old');
    expect(requests).toBe(0);
    expect(file.login).toBe(other);

    // Said once: not again during the pause, nor at the next try.
    await renew();
    later(RENEWAL_RETRY_MS);
    await renew();

    // The first user's login is back, so it is renewed again.
    file.login = login('mine', { left: 60_000 });
    later(RENEWAL_RETRY_MS);
    await renew();
    expect(session.token).toBe('new');
  });

  it('does not take over another user who logs in while the renewal runs', async () => {
    reply = () => {
      file.login = login('other', { user: 'other' });
      return refused();
    };
    await expect(loginRenewer(session)()).rejects.toThrow(
      'another user or server',
    );
    expect(session.token).toBe('old');
  });
});
