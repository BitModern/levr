/**
 * The one printer of a Google error for `levr import`, `levr export` and the
 * import session client (internal D8, R3-13).
 *
 * Every Google failure crosses the API as a `GoogleErrorBody`
 * (`@levr/tabular/formats`). The CLI holds no Google credential: a Google
 * token lives only on the server, in the caller's own web connection, so
 * every fix this prints is either "connect in the browser" or a fixed hint.
 * It always sets `process.exitCode = 1`.
 */
import type { GoogleErrorBody, GoogleErrorCode } from '@levr/tabular/formats';
import type { LocalContext } from '../context.js';

/** The fixed hint for each code; the connect codes add the connect link. */
const HINTS: Readonly<Record<GoogleErrorCode, string>> = {
  GOOGLE_NOT_CONNECTED:
    'Connect your Google account to Levr in the browser, then run the command again.',
  GOOGLE_RECONNECT_REQUIRED:
    'Google no longer accepts Levr’s access for your account. Reconnect it in the browser, then run the command again.',
  SHEET_NOT_GRANTED:
    'Levr can only open spreadsheets you picked or created with Levr. Pick the sheet in the Levr web app (Import → Google Sheets), or share it as "anyone with the link" and pass that URL.',
  SHEET_READ_ONLY:
    'You can view this spreadsheet but not edit it. Export to a new spreadsheet with --sheets-new, or ask its owner for edit access.',
  GOOGLE_NOT_CONFIGURED:
    'Google Sheets is not configured on this Levr server. Import or export a file instead (csv, xlsx, json, ndjson, jsonl or yaml).',
  GOOGLE_UNAVAILABLE:
    'Google did not answer. Nothing was changed; try again in a minute.',
};

/** The codes a browser (re)connect fixes. */
const CONNECT_CODES: ReadonlySet<GoogleErrorCode> = new Set([
  'GOOGLE_NOT_CONNECTED',
  'GOOGLE_RECONNECT_REQUIRED',
]);

/**
 * Print a Google error: the server's message, the fixed hint for its code,
 * and for GOOGLE_NOT_CONNECTED / GOOGLE_RECONNECT_REQUIRED the `connect_url`
 * plus "Run `levr google connect`". Exits non-zero.
 */
export function printGoogleError(
  body: GoogleErrorBody,
  ctx: Pick<LocalContext, 'logger' | 'process'>,
): void {
  ctx.logger.error(`${body.code}: ${body.message}`);
  ctx.logger.info(HINTS[body.code]);
  if (CONNECT_CODES.has(body.code)) {
    if (body.connect_url) {
      ctx.logger.info(`Connect Google: ${body.connect_url}`);
    }
    ctx.logger.info('Run `levr google connect` to open that page.');
  }
  ctx.process.exitCode = 1;
}
