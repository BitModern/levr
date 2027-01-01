import type { ResolvedAuth } from '../types/auth-types.js';
import { readCredentials } from './credentials.js';
import { resolveToken } from './resolve-token.js';
import { sameServer, TransientRefreshError } from './token-refresh.js';

/**
 * The pause after a failed renewal. The server allows 5 uses of one refresh
 * token in 10 minutes, and a login is renewed from 5 minutes before it
 * expires: this leaves room for 2 tries before then, and one quick retry, and
 * never uses up the 5.
 */
export const RENEWAL_RETRY_MS = 150_000;

/**
 * The pause after a first lost reply. The server may have spent the refresh
 * token, and answers the same one again only for 30 s, the 20 s of a request
 * that timed out included.
 */
export const LOST_REPLY_RETRY_MS = 3_000;

/** The user logged in as someone else, or to another server, meanwhile. */
class AnotherLoginError extends Error {}

/**
 * Keep the stored login of a long command alive. Call the returned function
 * before each request: it renews the login when it is about to expire, and
 * puts the new token on `session`, which the SDK client reads on every request.
 *
 * - A LEVR_TOKEN is never renewed.
 * - Concurrent calls share one renewal: a refresh token can be spent once.
 * - A login as another user, or for another server, that is stored meanwhile
 *   is not taken over: the command goes on as who it started as.
 * - A failed renewal rejects, and for RENEWAL_RETRY_MS after it (once
 *   LOST_REPLY_RETRY_MS) the function does nothing: the login held is still
 *   good for some minutes.
 * - A lost login rejects once, and again only when one that was gone (refused
 *   or removed) is then replaced by another one, or the reverse.
 */
export function loginRenewer(session: ResolvedAuth): () => Promise<void> {
  if (session.source === 'env') return () => Promise.resolve();

  const startedAs = readCredentials();
  const refuseAnotherLogin = () => {
    const stored = readCredentials();
    if (
      stored &&
      (startedAs?.user.id !== stored.user.id ||
        !sameServer(stored, startedAs.api_url))
    ) {
      throw new AnotherLoginError(
        'The stored login is now for another user or server.',
      );
    }
  };

  let renewing: Promise<void> | undefined;
  let retryAt = 0;
  let retriedSoon = false;
  let told: 'gone' | 'another' | undefined;

  const renew = async () => {
    try {
      refuseAnotherLogin();
      const { token } = await resolveToken();
      // Again, because a refresh can return a login stored while it ran.
      refuseAnotherLogin();
      session.token = token;
      told = undefined;
      retriedSoon = false;
    } catch (error) {
      const soon =
        !retriedSoon &&
        error instanceof TransientRefreshError &&
        error.replyLost;
      if (soon) retriedSoon = true;
      retryAt = Date.now() + (soon ? LOST_REPLY_RETRY_MS : RENEWAL_RETRY_MS);
      if (!(error instanceof TransientRefreshError)) {
        let lost: typeof told = readCredentials() ? undefined : 'gone';
        if (error instanceof AnotherLoginError) lost = 'another';
        if (lost && lost === told) return;
        told = lost;
      }
      throw error;
    }
  };

  return () => {
    if (renewing) return renewing;
    if (Date.now() < retryAt) return Promise.resolve();
    // Cleared out here: `renew` can fail before its first `await`, and would
    // then clear `renewing` before this line sets it.
    renewing = renew().finally(() => {
      renewing = undefined;
    });
    return renewing;
  };
}
