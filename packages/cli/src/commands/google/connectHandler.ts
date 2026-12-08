/**
 * `levr google connect` (internal D8, DD26; internal q1).
 *
 * Opens the web Sheets connect page: Settings → Google Sheets in the current
 * workspace. The server builds that URL from the verified workspace
 * (`GET /v1/import/sheets-info` → `connect_url`); when that read fails, the
 * URL is built here from the configured Levr app URL (`LEVR_APP_URL`, else
 * the app host of a known API host).
 *
 * The CLI requests no Google permission and holds no Google credential:
 * consent happens in the browser, on the web app's dedicated Sheets client,
 * and the tokens stay on the server. The URL is opened with the `open`
 * package (the `levr auth login` pattern); when opening fails it is printed.
 */
import chalk from 'chalk';
import type { LocalContext } from '../../context.js';
import { connect } from '../../utils/connect.js';
import { getApiUrl } from '../../utils/env.js';
import { getSheetsInfo } from '../../utils/transfer-api.js';
import type { SheetsInfo } from '../../utils/transfer-api.js';
import { printGoogleError } from '../googleError.js';
import type { GoogleConnectFlags } from './connect.js';

/** The web app's Google Sheets settings page. */
export const GOOGLE_SETTINGS_PATH = '/settings/google-sheets';

/** API host → web app origin, for the known Levr environments. */
const KNOWN_APP_URLS: Record<string, string> = {
  'api.levr.one': 'https://ai.levr.one',
  'api.levr.now': 'https://ai.levr.now',
};

/** The configured Levr app URL: LEVR_APP_URL, else derived from the API URL. */
export function appUrl(
  env: NodeJS.ProcessEnv = process.env,
  apiUrl: string = getApiUrl(),
): string | null {
  const explicit = env['LEVR_APP_URL'];
  if (explicit) return explicit.replace(/\/+$/, '');
  try {
    return KNOWN_APP_URLS[new URL(apiUrl).host] ?? null;
  } catch {
    return null;
  }
}

/** The settings page to open (the un-prefixed path resolves the workspace). */
export function fallbackConnectUrl(base: string | null): string | null {
  return base ? `${base}${GOOGLE_SETTINGS_PATH}` : null;
}

export async function googleConnectHandler(
  this: LocalContext,
  flags: GoogleConnectFlags,
): Promise<void> {
  if (!(await connect(this, flags['workspace-id']))) return;

  let info: SheetsInfo | null = null;
  try {
    info = await getSheetsInfo();
  } catch (err) {
    this.logger.debug(
      `sheets-info failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (info && !info.available) {
    printGoogleError(
      {
        code: 'GOOGLE_NOT_CONFIGURED',
        message: 'Google Sheets is not configured on this Levr server.',
      },
      this,
    );
    return;
  }
  if (info?.connected && !info.needs_reconnect) {
    this.logger.info(
      `Google is connected as ${info.google_email ?? 'your account'}. The page lets you switch or disconnect it.`,
    );
  } else if (info?.needs_reconnect) {
    this.logger.info('Google needs to be reconnected.');
  }

  const url = info?.connect_url ?? fallbackConnectUrl(appUrl());
  if (!url) {
    this.logger.error(
      'Cannot tell the Levr web app URL for this API. Set LEVR_APP_URL (e.g. http://localhost:3020) and run this again.',
    );
    this.process.exitCode = 1;
    return;
  }

  this.process.stdout.write(
    `Opening Settings → Google Sheets in your browser…\n  If it does not open, visit:\n  ${chalk.cyan(url)}\n`,
  );
  try {
    const open = await import('open');
    await open.default(url);
  } catch {
    // The URL is printed above; the user opens it by hand.
    this.logger.warning(`Could not open a browser. Open ${url} to connect.`);
  }
}
