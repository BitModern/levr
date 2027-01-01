import type { LocalContext } from '../../context.js';
import { connect } from '../../utils/connect.js';
import { safeText } from '../../utils/safe-text.js';
import {
  CONNECTIONS_ROUTES,
  callRoute,
  fieldsOf,
  type ConnectionProvider,
  type RouteAnswer,
} from './connections-api.js';

/**
 * [issue:internal] `levr jira|github on-demand show|enable|disable|set`.
 * Everything the server sends is printed through `safeText`.
 */

export interface ConnectionFlags {
  connection?: string;
  'workspace-id'?: string;
}

type Switch = 'on' | 'off';

export interface OnDemandSetFlags extends ConnectionFlags {
  direction?: 'both' | 'inbound' | 'outbound';
  comments?: Switch;
  labels?: Switch;
  children?: Switch;
  attachments?: 'lazy' | 'eager' | 'metadata_only';
  'max-bytes'?: number;
  /** GitHub only. */
  priority?: Switch;
  pause?: boolean;
  resume?: boolean;
}

/** Each setting `set` changes: its flag, its field on the wire, its label. */
const SETTINGS = [
  ['direction', 'on_demand_direction', 'Direction'],
  ['comments', 'on_demand_sync_comments', 'Comments'],
  ['labels', 'on_demand_sync_labels', 'Labels'],
  ['children', 'on_demand_include_children', 'Children'],
  ['priority', 'on_demand_sync_priority', 'Priority'],
  ['attachments', 'attachment_policy', 'Attachments'],
  ['max-bytes', 'attachment_max_bytes', 'Max attachment bytes'],
] as const;

const PROVIDERS = {
  jira: {
    label: 'Jira',
    route: CONNECTIONS_ROUTES.jiraConnections,
    nameField: 'site_url',
  },
  github: {
    label: 'GitHub',
    route: CONNECTIONS_ROUTES.githubConnections,
    nameField: 'account_login',
  },
} as const;

export function fail(ctx: LocalContext, message: string): void {
  ctx.logger.error(message);
  ctx.process.exitCode = 1;
}

export function printLine(ctx: LocalContext, line: string): void {
  ctx.process.stdout.write(`${line}\n`);
}

function shown(value: unknown): string {
  if (typeof value === 'boolean') return value ? 'on' : 'off';
  return typeof value === 'string' || typeof value === 'number'
    ? safeText(String(value))
    : 'unknown';
}

/** The consent text the server issued, with the hash that accepts it. */
interface Consent {
  sentences: string[];
  sha256: string;
}

/** Null when the answer holds no complete consent text. */
function readConsent(answer: unknown): Consent | null {
  const { text, sha256 } = fieldsOf(fieldsOf(answer)['consent']);
  const sentences = Object.values(fieldsOf(text));
  if (
    typeof sha256 !== 'string' ||
    sentences.length === 0 ||
    !sentences.every((s): s is string => typeof s === 'string')
  ) {
    return null;
  }
  return { sentences, sha256 };
}

function printConsent(ctx: LocalContext, consent: Consent): void {
  printLine(ctx, '');
  for (const sentence of consent.sentences) printLine(ctx, safeText(sentence));
  printLine(ctx, `Consent sha256: ${safeText(consent.sha256)}`);
  printLine(ctx, '');
}

/** The permission guard's words for a role that cannot change workspace settings. */
const ROLE_REFUSAL = 'You do not have permission to write:all on workspace';

/** Prints why the server refused a call, with the current consent text when it sent one. */
export function reportRefusal(
  ctx: LocalContext,
  { status, error }: Extract<RouteAnswer, { ok: false }>,
): void {
  const refusal = fieldsOf(error);
  if (status === 403 && refusal['error'] === 'insufficient_scope') {
    return fail(
      ctx,
      "This needs a login with workspace administration (a personal access token cannot do it). Run 'levr auth login --admin', then try again.",
    );
  }
  const { message } = refusal;
  if (status === 403 && message === ROLE_REFUSAL) {
    return fail(
      ctx,
      'Only workspace Owners and Admins can change these settings.',
    );
  }
  const text = Array.isArray(message) ? message.join('; ') : message;
  fail(
    ctx,
    typeof text === 'string' && text
      ? safeText(text)
      : `The request failed (HTTP ${status}).`,
  );
  const consent = readConsent(error);
  if (consent) printConsent(ctx, consent);
}

/** The connection `--connection` names, else the provider's only one; null once the reason is printed. */
async function chooseConnection(
  ctx: LocalContext,
  provider: ConnectionProvider,
  given: string | undefined,
): Promise<string | null> {
  if (given !== undefined) return given;
  const { label, route, nameField } = PROVIDERS[provider];
  const answer = await callRoute(route);
  if (!answer.ok) {
    if (answer.status === 403) {
      fail(
        ctx,
        'Pass --connection <id>: this account cannot list connections.',
      );
    } else {
      reportRefusal(ctx, answer);
    }
    return null;
  }
  const rows = fieldsOf(answer.data)['data'];
  const connections = Array.isArray(rows) ? rows.map(fieldsOf) : null;
  if (!connections?.every((row) => typeof row['id'] === 'string')) {
    fail(ctx, 'Listing connections failed: the answer is not a list.');
    return null;
  }
  const [first, ...others] = connections;
  if (!first) {
    fail(ctx, `No ${label} connection in this workspace.`);
    return null;
  }
  if (others.length > 0) {
    fail(
      ctx,
      `This workspace has several ${label} connections. Pass --connection <id>:`,
    );
    for (const row of connections) {
      printLine(ctx, `${shown(row['id'])}  ${shown(row[nameField])}`);
    }
    return null;
  }
  return String(first['id']);
}

/** Logs in and picks the connection; null once the reason it cannot is printed. */
export async function openConnection(
  ctx: LocalContext,
  provider: ConnectionProvider,
  flags: ConnectionFlags,
): Promise<{ provider: ConnectionProvider; connectionId: string } | null> {
  if (!(await connect(ctx, flags['workspace-id']))) return null;
  const connectionId = await chooseConnection(ctx, provider, flags.connection);
  return connectionId === null ? null : { provider, connectionId };
}

/** Prints a connection's state; false, with the failure printed, when the answer is not one. */
function printState(ctx: LocalContext, answer: unknown): boolean {
  const state = fieldsOf(answer);
  const settings = fieldsOf(state['settings']);
  if (
    typeof settings['on_demand_enabled'] !== 'boolean' ||
    typeof state['paused'] !== 'boolean'
  ) {
    fail(
      ctx,
      "The server's answer does not hold the connection's settings. Run the show command to check them.",
    );
    return false;
  }
  printLine(ctx, `Connection: ${shown(state['connection_id'])}`);
  printLine(ctx, `On-demand linking: ${shown(settings['on_demand_enabled'])}`);
  printLine(
    ctx,
    `Linked tickets: ${state['paused'] ? 'paused' : 'not paused'}`,
  );
  for (const [, field, label] of SETTINGS) {
    if (field in settings)
      printLine(ctx, `${label}: ${shown(settings[field])}`);
  }
  return true;
}

function reportWrite(
  ctx: LocalContext,
  answer: RouteAnswer,
  done: string,
): void {
  if (!answer.ok) return reportRefusal(ctx, answer);
  if (printState(ctx, answer.data)) ctx.logger.success(done);
}

/** The server picks the locale unless `--locale` names one. */
function localeQuery(locale: string | undefined) {
  return locale === undefined ? {} : { query: { locale } };
}

export async function onDemandShow(
  ctx: LocalContext,
  provider: ConnectionProvider,
  flags: ConnectionFlags & { locale?: string },
): Promise<void> {
  const path = await openConnection(ctx, provider, flags);
  if (!path) return;
  const answer = await callRoute(CONNECTIONS_ROUTES.settings, {
    path,
    ...localeQuery(flags.locale),
  });
  if (!answer.ok) return reportRefusal(ctx, answer);
  if (!printState(ctx, answer.data)) return;
  const consent = readConsent(answer.data);
  if (!consent) return fail(ctx, 'The server sent no consent text.');
  printConsent(ctx, consent);
}

export async function onDemandEnable(
  ctx: LocalContext,
  provider: ConnectionProvider,
  flags: ConnectionFlags & { consent?: string; locale?: string },
): Promise<void> {
  // The text and the question go to stdout: redirected, nobody would read them.
  if (
    flags.consent === undefined &&
    !(ctx.process.stdin.isTTY && ctx.process.stdout.isTTY)
  ) {
    return fail(
      ctx,
      `Turning on-demand linking on needs consent. Read the text with 'levr ${provider} on-demand show', then pass its hash with --consent <sha256>.`,
    );
  }
  const path = await openConnection(ctx, provider, flags);
  if (!path) return;

  // A supplied hash is sent as given: only the server says whether it is
  // still the current text's.
  const consent = flags.consent ?? (await askConsent(ctx, path, flags.locale));
  if (consent === null) return;
  reportWrite(
    ctx,
    await callRoute(CONNECTIONS_ROUTES.setOnDemandLinking, {
      path,
      body: { enabled: true, consent },
    }),
    'On-demand linking is on.',
  );
}

/** Shows the current consent text and asks; its sha256 on yes, else null. */
async function askConsent(
  ctx: LocalContext,
  path: { provider: ConnectionProvider; connectionId: string },
  locale: string | undefined,
): Promise<string | null> {
  const answer = await callRoute(CONNECTIONS_ROUTES.settings, {
    path,
    ...localeQuery(locale),
  });
  if (!answer.ok) {
    reportRefusal(ctx, answer);
    return null;
  }
  const consent = readConsent(answer.data);
  if (!consent) {
    fail(ctx, 'The server sent no consent text, so nothing was changed.');
    return null;
  }
  printConsent(ctx, consent);
  const { confirm } = await import('@clack/prompts');
  const agreed = await confirm({
    message: 'Turn on-demand linking on for this connection?',
    initialValue: false,
  });
  // A cancelled prompt answers a symbol, never true.
  if (agreed !== true) {
    ctx.logger.info('Nothing was changed.');
    return null;
  }
  return consent.sha256;
}

export async function onDemandDisable(
  ctx: LocalContext,
  provider: ConnectionProvider,
  flags: ConnectionFlags,
): Promise<void> {
  const path = await openConnection(ctx, provider, flags);
  if (!path) return;
  reportWrite(
    ctx,
    await callRoute(CONNECTIONS_ROUTES.setOnDemandLinking, {
      path,
      body: { enabled: false },
    }),
    'On-demand linking is off.',
  );
}

export async function onDemandSet(
  ctx: LocalContext,
  provider: ConnectionProvider,
  flags: OnDemandSetFlags,
): Promise<void> {
  const body: Record<string, unknown> = {};
  for (const [flag, field] of SETTINGS) {
    const value = flags[flag];
    if (value === undefined) continue;
    body[field] = value === 'on' ? true : value === 'off' ? false : value;
  }
  const changesSettings = Object.keys(body).length > 0;
  if ([flags.pause, flags.resume, changesSettings].filter(Boolean).length > 1) {
    return fail(
      ctx,
      'Pass --pause or --resume on its own, without any other setting.',
    );
  }
  if (flags.pause) body['paused'] = true;
  if (flags.resume) body['paused'] = false;
  if (Object.keys(body).length === 0) {
    return fail(ctx, 'Pass at least one setting to change.');
  }

  const path = await openConnection(ctx, provider, flags);
  if (!path) return;
  reportWrite(
    ctx,
    await callRoute(CONNECTIONS_ROUTES.updateSettings, { path, body }),
    'Settings saved.',
  );
}
