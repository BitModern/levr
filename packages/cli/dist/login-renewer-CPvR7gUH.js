import { TransientRefreshError, sameServer } from "./token-refresh-x5UWWHeY.js";
import { readCredentials } from "./env-uauulv-y.js";
import { resolveToken } from "./resolve-token-DzochwOb.js";

//#region src/auth/login-renewer.ts
/**
* The pause after a failed renewal. The server allows 5 uses of one refresh
* token in 10 minutes, and a login is renewed from 5 minutes before it
* expires: this leaves room for 2 tries before then, and one quick retry, and
* never uses up the 5.
*/
const RENEWAL_RETRY_MS = 15e4;
/**
* The pause after a first lost reply. The server may have spent the refresh
* token, and answers the same one again only for 30 s, the 20 s of a request
* that timed out included.
*/
const LOST_REPLY_RETRY_MS = 3e3;
/** The user logged in as someone else, or to another server, meanwhile. */
var AnotherLoginError = class extends Error {};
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
function loginRenewer(session) {
	if (session.source === "env") return () => Promise.resolve();
	const startedAs = readCredentials();
	const refuseAnotherLogin = () => {
		const stored = readCredentials();
		if (stored && (startedAs?.user.id !== stored.user.id || !sameServer(stored, startedAs.api_url))) throw new AnotherLoginError("The stored login is now for another user or server.");
	};
	let renewing;
	let retryAt = 0;
	let retriedSoon = false;
	let told;
	const renew = async () => {
		try {
			refuseAnotherLogin();
			const { token } = await resolveToken();
			refuseAnotherLogin();
			session.token = token;
			told = void 0;
			retriedSoon = false;
		} catch (error) {
			const soon = !retriedSoon && error instanceof TransientRefreshError && error.replyLost;
			if (soon) retriedSoon = true;
			retryAt = Date.now() + (soon ? LOST_REPLY_RETRY_MS : RENEWAL_RETRY_MS);
			if (!(error instanceof TransientRefreshError)) {
				let lost = readCredentials() ? void 0 : "gone";
				if (error instanceof AnotherLoginError) lost = "another";
				if (lost && lost === told) return;
				told = lost;
			}
			throw error;
		}
	};
	return () => {
		if (renewing) return renewing;
		if (Date.now() < retryAt) return Promise.resolve();
		renewing = renew().finally(() => {
			renewing = void 0;
		});
		return renewing;
	};
}

//#endregion
export { loginRenewer };