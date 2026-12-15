import * as fs from 'node:fs';
import * as path from 'node:path';

import {
  client,
  gateBindingTransferExportConfigV1,
  gateBindingTransferImportConfigV1,
} from '@levr-one/sdk';
import type { GateConfigFileDto } from '@levr-one/sdk';
import {
  bindingTierKey,
  jsonEqual,
  missingFiles,
  namedFiles,
  parsePayload,
  PayloadError,
  validatePayload,
  type BindingPayload,
} from '@levr/shared';
import type { BindingImportOptions, PlannedBinding } from '@levr/shared';

import type { LocalContext } from '../../context.js';
import { resolveToken } from '../../auth/resolve-token.js';
import { safeText } from '../../utils/safe-text.js';
import { configureClient } from '../../utils/sdk-client.js';
import { resolveWorkspaceFor } from '../../workspace/resolve-workspace.js';
import {
  configuredChangeLines,
  type ConfiguredChanges,
} from './configured-changes.js';

/**
 * `levr gates bindings export|import|add|set` (internal D8.3, supersedes
 * internal; add/set internal):
 * a workspace's gate configuration as one JSON file, through
 * `GET /v1/gate/bindings/export` and `POST /v1/gate/bindings/import`.
 *
 * Import parses and checks the file locally first with the shared parser
 * (`@levr/shared` `parsePayload` / `validatePayload`), so a malformed file
 * exits 2 before any request. It then APPLIES unless `--dry-run` is given,
 * which sends `dry_run=true` and writes nothing. The server re-plans and
 * re-checks every row; a stored row that differs is reported `differs` and
 * never overwritten (except a judge gate type's row with `--replace-judge`,
 * planned `replace`, internal), and a binding is deleted only when its
 * entry says `"delete": true`.
 *
 * `add` and `set` (internal) send a one-entry file built from the command
 * line through the same import: `add` only creates (a stored row that
 * differs is refused, exit 1), `set` creates or replaces (`replace=true`).
 *
 * Exit codes: 0 success; 1 refused by the server (403, 400), a lane file
 * missing under --repo-root, a `differs` row, or a failed request; 2 a usage
 * error or a file that does not parse.
 */
export interface BindingsExportFlags {
  'workspace-id'?: string;
  out?: string;
}

export interface BindingsImportFlags {
  'workspace-id'?: string;
  'repo-root'?: string;
  'dry-run': boolean;
  /**
   * [issue:internal] Sends `replace_judge=true`: a differing binding of a
   * judge gate type is planned `replace` and written. Default false.
   */
  'replace-judge'?: boolean;
  /**
   * [issue:internal] Sends `replace=true`: every differing binding the file
   * names is planned `replace` and written, any gate type. Default false.
   */
  replace?: boolean;
}

/** [issue:internal] `levr gates bindings add|set` flags. */
export interface BindingsSetFlags {
  'workspace-id'?: string;
  /**
   * [issue:internal] review internal: read the config JSON from this file,
   * or from stdin for `-`, instead of the positional argument, so a config
   * that holds a credential stays out of the shell history and `ps`.
   */
  'config-file'?: string;
  'repo-key'?: string;
  'path-prefix'?: string;
  /** Sends `enabled: false`; the only way to leave the config out. */
  disable?: boolean;
  'dry-run': boolean;
}

/** `add` creates only; `set` creates or replaces. */
export type BindingsSetMode = 'add' | 'set';

export interface BindingsOutcome {
  exitCode: 0 | 1 | 2;
  stdout: string;
  stderr: string;
}

/**
 * The replace flags a call sends: the shared planner's own options
 * (review internal), so an option added there reaches the CLI's type.
 */
export type ImportOpts = Pick<BindingImportOptions, 'replaceJudge' | 'replace'>;

/** A server reply: the HTTP status and the parsed body. */
export interface BindingsReply {
  status: number;
  body: unknown;
}

export interface BindingsDeps {
  exportConfig: () => Promise<BindingsReply>;
  /**
   * POST the file as chosen; `dryRun` sends `dry_run=true`,
   * `opts.replaceJudge` sends `replace_judge=true` (internal) and
   * `opts.replace` sends `replace=true` (internal).
   */
  importConfig: (
    file: unknown,
    dryRun: boolean,
    opts?: ImportOpts,
  ) => Promise<BindingsReply>;
  readFile: (file: string) => string;
  writeFile: (file: string, content: string) => void;
  /** `relativePath` exists under `root`. */
  exists: (root: string, relativePath: string) => boolean;
}

interface ImportRow {
  action: string;
  applied: boolean;
  note?: string;
  /** A `replace` row: the stored row it replaced (internal). */
  previous?: PlannedBinding['previous'];
}

interface ImportResult extends ConfiguredChanges {
  dry_run: boolean;
  definitions: Array<ImportRow & { key: string }>;
  bindings: Array<
    ImportRow & {
      gate_key: string;
      repo_key: string | null;
      path_prefix: string | null;
    }
  >;
}

function fail(code: 1 | 2, cmd: string, message: string): BindingsOutcome {
  return {
    exitCode: code,
    stdout: '',
    stderr: `gates bindings ${cmd}: ${message}\n`,
  };
}

/**
 * The server's own message for a refusal (Nest puts it in `message`),
 * escaped (`safeText`, review internal) like every server text printed.
 */
function serverMessage(body: unknown, status: number): string {
  if (body && typeof body === 'object') {
    const m = (body as { message?: unknown }).message;
    if (typeof m === 'string') return safeText(m);
    if (Array.isArray(m)) return safeText(m.map(String).join('; '));
  }
  if (typeof body === 'string' && body.trim()) return safeText(body.trim());
  return `HTTP ${status}`;
}

/** A binding's tier as printed, escaped. */
function tierLabel(b: {
  repo_key: string | null;
  path_prefix: string | null;
}): string {
  if (b.repo_key == null) return 'workspace-wide';
  return safeText(
    b.path_prefix ? `${b.repo_key}:${b.path_prefix}` : b.repo_key,
  );
}

/** `export`: the file on stdout, or written to `--out`. */
export async function executeBindingsExport(
  flags: BindingsExportFlags,
  deps: BindingsDeps,
): Promise<BindingsOutcome> {
  let reply: BindingsReply;
  try {
    reply = await deps.exportConfig();
  } catch (err) {
    return fail(
      1,
      'export',
      `request failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (reply.status !== 200) {
    return fail(1, 'export', serverMessage(reply.body, reply.status));
  }
  const text = `${JSON.stringify(reply.body, null, 2)}\n`;
  if (!flags.out) return { exitCode: 0, stdout: text, stderr: '' };
  try {
    deps.writeFile(flags.out, text);
  } catch (err) {
    return fail(
      2,
      'export',
      `cannot write ${flags.out}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const body = reply.body as { bindings?: unknown[]; definitions?: unknown[] };
  return {
    exitCode: 0,
    stdout: '',
    stderr: `Wrote ${flags.out}: ${body.bindings?.length ?? 0} binding(s), ${body.definitions?.length ?? 0} definition(s).\n`,
  };
}

/** `import <file>`: check locally, then apply (or preview with --dry-run). */
export async function executeBindingsImport(
  flags: BindingsImportFlags,
  file: string,
  deps: BindingsDeps,
): Promise<BindingsOutcome> {
  let raw: unknown;
  try {
    raw = JSON.parse(deps.readFile(file));
  } catch (err) {
    return fail(
      2,
      'import',
      `cannot read ${file} as JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  let payload: BindingPayload;
  try {
    payload = parsePayload(raw);
    validatePayload(payload);
  } catch (err) {
    if (err instanceof PayloadError) {
      return fail(2, 'import', `${file} refused, nothing sent: ${err.message}`);
    }
    throw err;
  }

  const out: string[] = [];
  if (flags['repo-root']) {
    const root = flags['repo-root'];
    const missing = missingFiles(payload, (rel) => deps.exists(root, rel));
    for (const f of namedFiles(payload)) {
      out.push(`${missing.includes(f) ? 'MISSING' : 'present'}  ${f}`);
    }
    if (missing.length > 0) {
      return {
        exitCode: 1,
        stdout: `${out.join('\n')}\n`,
        stderr: `gates bindings import: ${missing.length} file(s) the lanes name are missing under ${root}; nothing sent\n`,
      };
    }
  }

  // replace / replace_judge are sent only when asked for, so an import
  // without either flag is the same request it always was.
  const outcome = await sendPayload(
    'import',
    raw,
    payload,
    flags['dry-run'],
    flags.replace
      ? { replace: true }
      : flags['replace-judge']
        ? { replaceJudge: true }
        : undefined,
    deps,
    out,
  );
  return stripResult(outcome);
}

/**
 * Send a checked payload through the import route and report each row.
 * Shared by `import`, `add` and `set` (internal): one request, one output
 * format, one exit-code rule.
 */
async function sendPayload(
  cmd: 'import' | BindingsSetMode,
  raw: unknown,
  payload: BindingPayload,
  dryRun: boolean,
  opts: ImportOpts | undefined,
  deps: BindingsDeps,
  out: string[] = [],
): Promise<BindingsOutcome & { result?: ImportResult }> {
  let reply: BindingsReply;
  try {
    // The payload exactly as chosen: the server parses it with the same rules.
    reply = opts
      ? await deps.importConfig(raw, dryRun, opts)
      : await deps.importConfig(raw, dryRun);
  } catch (err) {
    return fail(
      1,
      cmd,
      `request failed: ${err instanceof Error ? err.message : String(err)}` +
        (dryRun
          ? ''
          : ` (the ${cmd === 'import' ? 'import' : 'binding'} may or may not have been applied; run it with --dry-run to see)`),
    );
  }
  if (reply.status !== 200) {
    return fail(1, cmd, serverMessage(reply.body, reply.status));
  }

  const result = reply.body as ImportResult;
  // [issue:internal] review internal: add and set send one binding, so a
  // reply that does not carry exactly one row for it (at its own tier) is
  // not an answer to what was sent: exit 1 rather than report success.
  if (cmd !== 'import') {
    const sent = bindingTierKey(payload.bindings[0]!);
    const rows = Array.isArray(result?.bindings) ? result.bindings : [];
    if (rows.length !== 1 || bindingTierKey(rows[0]!) !== sent) {
      return fail(
        1,
        cmd,
        'the server reported no row for the binding; run `levr gates bindings export` to see what is stored',
      );
    }
  }
  for (const d of result.definitions ?? []) {
    out.push(`${safeText(d.action).padEnd(8)} definition ${safeText(d.key)}`);
  }
  // [issue:internal] review internal: a replaced row is paired with the
  // file entry at its own tier, never by position in the reply.
  const entries = new Map(payload.bindings.map((e) => [bindingTierKey(e), e]));
  for (const b of result.bindings ?? []) {
    const differs =
      b.action === 'differs'
        ? '  (NOT applied: the stored row differs)'
        : b.action === 'replace'
          ? '  (the stored binding is replaced)'
          : '';
    const note = b.note ? `  # ${safeText(b.note)}` : '';
    out.push(
      `${safeText(b.action).padEnd(8)} ${safeText(b.gate_key)} [${tierLabel(b)}]${differs}${note}`,
    );
    // [issue:internal] What a replace changed. Review internal: the
    // config's values are never printed (a command can carry a credential,
    // and this output lands in CI logs): only the switch and the config
    // keys that changed. `levr gates bindings export` shows the values.
    const entry = entries.get(bindingTierKey(b));
    if (b.previous && entry) {
      out.push(
        ...replaceSummary(b.previous, {
          enabled: entry.enabled,
          config: entry.config,
        }),
      );
    }
  }
  const rows = [...(result.definitions ?? []), ...(result.bindings ?? [])];
  const written = rows.filter((r) => r.applied).length;
  out.push(
    result.dry_run
      ? '# Dry run: nothing written. Run again without --dry-run to apply.'
      : `# Applied: ${written} row(s) written.`,
  );
  // [issue:internal] Which deployed gates this made runnable, or stopped.
  out.push(...configuredChangeLines(result));
  const differs = rows.filter((r) => r.action === 'differs').length;
  return {
    result,
    exitCode: differs > 0 ? 1 : 0,
    stdout: `${out.join('\n')}\n`,
    stderr:
      differs === 0
        ? ''
        : cmd === 'add'
          ? `gates bindings add: already bound differently; use \`levr gates bindings set\` to replace it.\n`
          : `gates bindings ${cmd}: ${differs} row(s) differ from what the workspace stores and were not applied; change them in the workspace on purpose, or delete them and import again.\n`,
  };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * The dotted paths of the config values a replace adds, removes or
 * changes. Plain objects are walked; anything else (a string, an array, an
 * argv leaf's list) is one value at its path.
 */
function configKeyChanges(
  was: Record<string, unknown>,
  now: Record<string, unknown>,
): { added: string[]; removed: string[]; changed: string[] } {
  const out = {
    added: [] as string[],
    removed: [] as string[],
    changed: [] as string[],
  };
  // An object added or removed whole is walked too, so each of its
  // values is named at its own path.
  const asObject = (v: unknown) =>
    isPlainObject(v) ? v : v === undefined ? {} : null;
  const walk = (a: unknown, b: unknown, path: string) => {
    const oa = asObject(a);
    const ob = asObject(b);
    if (oa && ob && (isPlainObject(a) || isPlainObject(b))) {
      for (const k of new Set([...Object.keys(oa), ...Object.keys(ob)])) {
        walk(oa[k], ob[k], path ? `${path}.${k}` : k);
      }
      return;
    }
    if (a === undefined && b !== undefined) out.added.push(path);
    else if (a !== undefined && b === undefined) out.removed.push(path);
    else if (!jsonEqual(a, b)) out.changed.push(path);
  };
  walk(was, now, '');
  return out;
}

/**
 * [issue:internal] review internal: what a replace changed, as the
 * switch and the config keys, never the config values.
 */
function replaceSummary(
  was: { enabled: boolean; config: Record<string, unknown> },
  now: { enabled: boolean; config: Record<string, unknown> },
): string[] {
  const pad = '           ';
  const lines =
    was.enabled === now.enabled
      ? []
      : [`${pad}enabled: was ${was.enabled}, now ${now.enabled}`];
  const { added, removed, changed } = configKeyChanges(was.config, now.config);
  // [issue:internal] review internal: `set --disable` on a gate still off
  // from the start changes nothing but is written, so the switch-off is
  // recorded as the person's own.
  if (
    lines.length === 0 &&
    added.length === 0 &&
    removed.length === 0 &&
    changed.length === 0
  ) {
    return [
      `${pad}unchanged; recorded as set on purpose, so a later add, import or setup leaves it as it is`,
    ];
  }
  const parts = [
    ...(changed.length > 0 ? [`changed ${changed.join(', ')}`] : []),
    ...(added.length > 0 ? [`added ${added.join(', ')}`] : []),
    ...(removed.length > 0 ? [`removed ${removed.join(', ')}`] : []),
  ];
  lines.push(
    `${pad}config: ${parts.length > 0 ? safeText(parts.join('; ')) : 'unchanged'}`,
  );
  return lines;
}

/**
 * Where `JSON.parse` stopped, as " (at position N)", or "" when its message
 * names no position. Never any of the text itself.
 */
export function jsonErrorPosition(err: unknown): string {
  const message = err instanceof Error ? err.message : '';
  const at = /\bposition (\d+)/.exec(message);
  return at ? ` (at position ${at[1]})` : '';
}

/**
 * [issue:internal] review internal: the config text `add` / `set` use: the
 * positional JSON, or the file `--config-file` names (`-` is stdin). Both
 * at once is a usage error (exit 2, nothing sent), as is a file that cannot
 * be read. `read` is the reader (the disk; stdin for `-`).
 */
export function configTextFor(
  cmd: BindingsSetMode,
  configJson: string | undefined,
  flags: Pick<BindingsSetFlags, 'config-file'>,
  read: (file: string) => string,
): { text: string | undefined } | BindingsOutcome {
  const file = flags['config-file'];
  if (file === undefined) return { text: configJson };
  if (configJson !== undefined) {
    return fail(
      2,
      cmd,
      'give the config once: as the argument or with --config-file, not both; nothing sent',
    );
  }
  try {
    return { text: read(file) };
  } catch (err) {
    return fail(
      2,
      cmd,
      `cannot read the config from ${file === '-' ? 'stdin' : safeText(file)} (${err instanceof Error ? safeText(err.message) : 'read failed'}); nothing sent`,
    );
  }
}

/** One binding as `add`/`set` sends it: the file, and its parsed payload. */
export interface BuiltBinding {
  raw: unknown;
  payload: BindingPayload;
}

/**
 * [issue:internal] The one-entry payload `add` / `set` send, checked here
 * with the shared parser and validator: a refusal (bad JSON, not an object,
 * a flat dotted key, --path-prefix without --repo-key, no config without
 * --disable) is exit 2 with nothing sent.
 */
export function buildSingleBinding(
  cmd: BindingsSetMode,
  gateKey: string,
  configJson: string | undefined,
  flags: BindingsSetFlags,
): BuiltBinding | BindingsOutcome {
  const refuse = (message: string) =>
    fail(2, cmd, `${message.replace(/\.$/, '')}; nothing sent`);
  if (flags['path-prefix'] !== undefined && flags['repo-key'] === undefined) {
    return refuse('--path-prefix needs --repo-key');
  }
  let config: unknown = {};
  if (configJson === undefined) {
    if (!flags.disable) {
      return refuse(
        'give the config as a JSON object (e.g. \'{"cmd":{"typecheck":"yarn typecheck"}}\'), or --disable to switch the gate off',
      );
    }
  } else {
    try {
      config = JSON.parse(configJson);
    } catch (err) {
      // [issue:internal] review internal: the parser's message quotes the
      // text around the bad token, which can be part of a credential; only
      // where it broke is printed.
      return refuse(
        `the config is not valid JSON${jsonErrorPosition(err)}; single-quote it in the shell`,
      );
    }
    if (config == null || typeof config !== 'object' || Array.isArray(config)) {
      return refuse('the config must be a JSON object');
    }
  }
  const raw = {
    bindings: [
      {
        gate_key: gateKey,
        ...(flags['repo-key'] !== undefined
          ? { repo_key: flags['repo-key'] }
          : {}),
        ...(flags['path-prefix'] !== undefined
          ? { path_prefix: flags['path-prefix'] }
          : {}),
        enabled: !flags.disable,
        config,
      },
    ],
  };
  try {
    const payload = parsePayload(raw);
    validatePayload(payload);
    return { raw, payload };
  } catch (err) {
    if (err instanceof PayloadError) return refuse(`refused: ${err.message}`);
    throw err;
  }
}

/**
 * [issue:internal] The test slots (`cmd.test.unit`, `cmd.test.e2e`) whose
 * command text has no `{test_file}`. The resolver puts each gate's test file
 * where `{test_file}` is; a command without it runs the whole suite for every
 * gate, so a gate can pass for the wrong reason. A path-prefix map is checked
 * value by value; an argv binding (an object with `argv`) is not command text
 * and is skipped.
 */
export function testSlotsMissingTestFile(config: unknown): string[] {
  const missing: string[] = [];
  const cmd = (config as { cmd?: unknown } | null)?.cmd;
  const test = (cmd as { test?: unknown } | null | undefined)?.test;
  if (test === null || typeof test !== 'object') return missing;
  for (const kind of ['unit', 'e2e'] as const) {
    const value = (test as Record<string, unknown>)[kind];
    const texts =
      typeof value === 'string'
        ? [value]
        : value !== null &&
            typeof value === 'object' &&
            !Array.isArray(value) &&
            !('argv' in value)
          ? Object.values(value).filter(
              (v): v is string => typeof v === 'string',
            )
          : [];
    if (texts.some((t) => !t.includes('{test_file}')))
      missing.push(`cmd.test.${kind}`);
  }
  return missing;
}

/**
 * [issue:internal] `add <gate_key> [config]` creates one binding (a stored
 * row that differs is refused); `set` creates or replaces it. `built` is
 * the binding `buildSingleBinding` made, before logging in, so a bad one is
 * refused with nothing sent and it is never built twice (review F-014).
 */
export async function executeBindingsSet(
  mode: BindingsSetMode,
  flags: BindingsSetFlags,
  built: BuiltBinding,
  deps: BindingsDeps,
): Promise<BindingsOutcome> {
  const outcome = await sendPayload(
    mode,
    built.raw,
    built.payload,
    flags['dry-run'],
    mode === 'set' ? { replace: true } : undefined,
    deps,
  );
  // [issue:internal] review internal: the warning is about the binding
  // the command wrote (or, with --dry-run, would write); after a refusal or
  // a row that was not written there is nothing to warn about.
  const row = outcome.result?.bindings[0];
  const writes =
    outcome.exitCode === 0 &&
    row !== undefined &&
    (row.applied ||
      (outcome.result?.dry_run === true && WRITES.has(row.action)));
  if (!writes) return stripResult(outcome);
  const missing = testSlotsMissingTestFile(built.payload.bindings[0]?.config);
  if (missing.length === 0) return stripResult(outcome);
  const warning = missing
    .map(
      (slot) =>
        `gates bindings ${mode}: warning: ${slot} has no {test_file}, so every gate of this type runs the whole command instead of its own test file. Put {test_file} where the file goes, e.g. "npx vitest run {test_file}".\n`,
    )
    .join('');
  return { ...stripResult(outcome), stderr: outcome.stderr + warning };
}

/** The actions that write a binding row. */
const WRITES: ReadonlySet<string> = new Set(['create', 'update', 'replace']);

/** The outcome alone, without the reply it was read from. */
function stripResult(
  outcome: BindingsOutcome & { result?: unknown },
): BindingsOutcome {
  const { exitCode, stdout, stderr } = outcome;
  return { exitCode, stdout, stderr };
}

/**
 * [issue:internal] The import route's query for a call: only a flag that
 * is set is sent, as the string "true". `replace` is what authorises the
 * server to overwrite stored bindings, so it is tested on its own.
 */
export function importQuery(
  dryRun: boolean,
  opts?: ImportOpts,
): { dry_run?: 'true'; replace_judge?: 'true'; replace?: 'true' } {
  return {
    ...(dryRun ? { dry_run: 'true' as const } : {}),
    ...(opts?.replaceJudge ? { replace_judge: 'true' as const } : {}),
    ...(opts?.replace ? { replace: 'true' as const } : {}),
  };
}

/** The real dependencies: the logged-in backend (the public SDK), the disk. */
async function liveDeps(
  workspaceFlag: string | undefined,
): Promise<BindingsDeps | BindingsOutcome> {
  let auth;
  try {
    auth = await resolveToken();
  } catch (err) {
    return fail(
      1,
      'auth',
      err instanceof Error ? err.message : 'Authentication failed.',
    );
  }
  configureClient(auth);
  // As `levr gates run`: a JWT looks the workspace up; a PAT sends an
  // explicit one as given, else its own applies (internal).
  try {
    const ws = await resolveWorkspaceFor(auth, workspaceFlag);
    if (ws)
      client.setConfig({ ...client.getConfig(), workspaceId: ws.workspaceId });
  } catch (err) {
    return fail(
      1,
      'workspace',
      err instanceof Error ? err.message : 'Workspace resolution failed.',
    );
  }
  const reply = (r: {
    ok: boolean;
    data?: unknown;
    error?: unknown;
    response: Response;
  }) => ({
    status: r.response.status,
    body: r.ok ? r.data : r.error,
  });
  return {
    exportConfig: async () => reply(await gateBindingTransferExportConfigV1()),
    importConfig: async (file, dryRun, opts) => {
      const query = importQuery(dryRun, opts);
      return reply(
        await gateBindingTransferImportConfigV1({
          body: file as GateConfigFileDto,
          ...(Object.keys(query).length > 0 ? { query } : {}),
        }),
      );
    },
    readFile: (file) => fs.readFileSync(file, 'utf8'),
    writeFile: (file, content) => fs.writeFileSync(file, content),
    exists: (root, rel) => fs.existsSync(path.join(root, rel)),
  };
}

function emit(ctx: LocalContext, outcome: BindingsOutcome): void {
  if (outcome.stdout) ctx.process.stdout.write(outcome.stdout);
  if (outcome.stderr) ctx.process.stderr.write(outcome.stderr);
  ctx.process.exitCode = outcome.exitCode;
}

export async function gatesBindingsExportHandler(
  this: LocalContext,
  flags: BindingsExportFlags,
): Promise<void> {
  const deps = await liveDeps(flags['workspace-id']);
  if ('exitCode' in deps) return emit(this, deps);
  emit(this, await executeBindingsExport(flags, deps));
}

export async function gatesBindingsImportHandler(
  this: LocalContext,
  flags: BindingsImportFlags,
  file: string,
): Promise<void> {
  // A file that does not parse is refused before logging in or calling out.
  let preflight: BindingsOutcome | null = null;
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    validatePayload(parsePayload(raw));
  } catch (err) {
    preflight = fail(
      2,
      'import',
      err instanceof PayloadError
        ? `${file} refused, nothing sent: ${err.message}`
        : `cannot read ${file} as JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (preflight) return emit(this, preflight);
  const deps = await liveDeps(flags['workspace-id']);
  if ('exitCode' in deps) return emit(this, deps);
  emit(this, await executeBindingsImport(flags, file, deps));
}

async function bindingsSetHandler(
  mode: BindingsSetMode,
  ctx: LocalContext,
  flags: BindingsSetFlags,
  gateKey: string,
  configJson: string | undefined,
): Promise<void> {
  // A refused binding is refused before logging in or calling out.
  const config = configTextFor(mode, configJson, flags, (file) =>
    fs.readFileSync(file === '-' ? 0 : file, 'utf8'),
  );
  if ('exitCode' in config) return emit(ctx, config);
  const built = buildSingleBinding(mode, gateKey, config.text, flags);
  if ('exitCode' in built) return emit(ctx, built);
  const deps = await liveDeps(flags['workspace-id']);
  if ('exitCode' in deps) return emit(ctx, deps);
  emit(ctx, await executeBindingsSet(mode, flags, built, deps));
}

/** [issue:internal] `levr gates bindings add`. */
export async function gatesBindingsAddHandler(
  this: LocalContext,
  flags: BindingsSetFlags,
  gateKey: string,
  configJson?: string,
): Promise<void> {
  return bindingsSetHandler('add', this, flags, gateKey, configJson);
}

/** [issue:internal] `levr gates bindings set`. */
export async function gatesBindingsSetHandler(
  this: LocalContext,
  flags: BindingsSetFlags,
  gateKey: string,
  configJson?: string,
): Promise<void> {
  return bindingsSetHandler('set', this, flags, gateKey, configJson);
}
