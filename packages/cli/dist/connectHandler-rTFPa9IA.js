import "./formats-v_VTIIlk.js";
import "./package-BcTt3IwK.js";
import "./dist-B7I1oxhj.js";
import "./sdk-client-DLTVzF1f.js";
import { getSheetsInfo, printGoogleError } from "./transfer-api-ClwMqhHB.js";
import "./token-refresh-DW_zuWTM.js";
import { getApiUrl } from "./env-uauulv-y.js";
import "./resolve-token-BKpg5Cdj.js";
import "./workspace-store-jCQFiXsz.js";
import "./resolve-workspace-FIEzFdoh.js";
import "./dist-Cq3RR4n9.js";
import { connect } from "./connect-of4vsGC-.js";
import chalk from "chalk";

//#region src/commands/google/connectHandler.ts
/** The web app's Google Sheets settings page. */
const GOOGLE_SETTINGS_PATH = "/settings/google-sheets";
/** API host → web app origin, for the known Levr environments. */
const KNOWN_APP_URLS = {
	"api.levr.one": "https://ai.levr.one",
	"api.levr.now": "https://ai.levr.now"
};
/** The configured Levr app URL: LEVR_APP_URL, else derived from the API URL. */
function appUrl(env = process.env, apiUrl = getApiUrl()) {
	const explicit = env["LEVR_APP_URL"];
	if (explicit) return explicit.replace(/\/+$/, "");
	try {
		return KNOWN_APP_URLS[new URL(apiUrl).host] ?? null;
	} catch {
		return null;
	}
}
/** The settings page to open (the un-prefixed path resolves the workspace). */
function fallbackConnectUrl(base) {
	return base ? `${base}${GOOGLE_SETTINGS_PATH}` : null;
}
async function googleConnectHandler(flags) {
	if (!await connect(this, flags["workspace-id"])) return;
	let info = null;
	try {
		info = await getSheetsInfo();
	} catch (err) {
		this.logger.debug(`sheets-info failed: ${err instanceof Error ? err.message : String(err)}`);
	}
	if (info && !info.available) {
		printGoogleError({
			code: "GOOGLE_NOT_CONFIGURED",
			message: "Google Sheets is not configured on this Levr server."
		}, this);
		return;
	}
	if (info?.connected && !info.needs_reconnect) this.logger.info(`Google is connected as ${info.google_email ?? "your account"}. The page lets you switch or disconnect it.`);
	else if (info?.needs_reconnect) this.logger.info("Google needs to be reconnected.");
	const url = info?.connect_url ?? fallbackConnectUrl(appUrl());
	if (!url) {
		this.logger.error("Cannot tell the Levr web app URL for this API. Set LEVR_APP_URL (e.g. http://localhost:3020) and run this again.");
		this.process.exitCode = 1;
		return;
	}
	this.process.stdout.write(`Opening Settings → Google Sheets in your browser…\n  If it does not open, visit:\n  ${chalk.cyan(url)}\n`);
	try {
		await (await import("open")).default(url);
	} catch {
		this.logger.warning(`Could not open a browser. Open ${url} to connect.`);
	}
}

//#endregion
export { googleConnectHandler };