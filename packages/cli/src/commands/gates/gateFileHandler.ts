/**
 * internal (plan internal D5) — the gate file authoring commands.
 *
 * `levr gates init | set-issue | validate | deploy | add | edit | remove |
 * pull | schema | render` author, check, deploy and edit gate files with no
 * model in the data path: a gate file is read and written here, and its raw
 * text is what reaches the server (`gate_file`), so no deploy payload is ever
 * composed by hand or printed for a model to re-emit.
 *
 * Every rule about the file itself lives in `@levr/shared/gate-files` (D1,
 * D2); registry checks (does this gate type exist, are its params valid) are
 * the server's, reached with `validate --online` (a `dry_run` deploy).
 *
 * Exit codes follow the REST deploy result, never the MCP wrapper's
 * `deployed` field (review R1 C8, C28): see `deployExitCode`.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { issueGateVerificationDeployGatesV1 } from '@levr-one/sdk';
import { isVerificationTechnique } from '@levr/shared';
import {
  addGate,
  editGate,
  GATE_FILE_DELIVERABLE_RE,
  GATE_FILE_ISSUE_RE,
  GATE_FILE_SCHEMA_ID,
  GATE_ID_RE,
  gateFileJsonSchema,
  parseGateFile,
  parseGateFileForEdit,
  parseLegacyGateTables,
  removeGate,
  renderGateFileMarkdown,
  resolveIssuePlaceholders,
  stringifyGateFile,
  validateGateFile,
  type GateEditResult,
  type GateEntryInput,
  type GateFile,
  type GateFileDiagnostic,
  type GatePatch,
} from '@levr/shared/gate-files';
import { isMap, isScalar, type Document } from 'yaml';

import type { LocalContext } from '../../context.js';
import { safeText } from '../../utils/safe-text.js';
import {
  FileExistsError,
  writeFileAtomic,
  writeFileExclusive,
} from './gate-file-io.js';

/**
 * The techniques `--require-techniques` asks for: the Tactician's floor,
 * `REQUIRED_TECHNIQUES` in gate-parser.py (state is checked by its own gate).
 */
export const REQUIRED_TECHNIQUES = [
  'presence',
  'pattern',
  'structure',
  'execution',
] as const;

// ---------------------------------------------------------------------------
// Output helpers
// ---------------------------------------------------------------------------

function out(ctx: LocalContext, line: string): void {
  ctx.process.stdout.write(`${line}\n`);
}

function err(ctx: LocalContext, line: string): void {
  ctx.process.stderr.write(`${line}\n`);
}

function fail(ctx: LocalContext, line?: string): void {
  if (line !== undefined) err(ctx, line);
  ctx.process.exitCode = 1;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** `file:line:col message`, or `file: message` when the position is unknown. */
function cite(file: string, d: GateFileDiagnostic): string {
  return d.line !== undefined
    ? `${file}:${d.line}:${d.column ?? 1} ${d.message}`
    : `${file}: ${d.message}`;
}

function readText(ctx: LocalContext, file: string): string | null {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    fail(ctx, `${file}: cannot be read (${errorMessage(error)})`);
    return null;
  }
}

type Loaded = { text: string; file: GateFile; doc: Document };

/**
 * [issue:internal] For edit and remove: also accepts a file whose YAML is
 * sound but whose fields fail the schema (a mistyped technique), so the
 * command can fix the field the error names. The edit helpers parse and
 * validate the result before anything is written.
 */
function loadGateFileForEdit(
  ctx: LocalContext,
  file: string,
): { doc: Document } | null {
  const text = readText(ctx, file);
  if (text === null) return null;
  const parsed = parseGateFileForEdit(text);
  if (parsed.ok) return { doc: parsed.doc };
  for (const e of parsed.errors) err(ctx, cite(file, e));
  fail(ctx);
  return null;
}

/** Read and parse a gate file; every error is cited and the exit code set. */
function loadGateFile(ctx: LocalContext, file: string): Loaded | null {
  const text = readText(ctx, file);
  if (text === null) return null;
  const parsed = parseGateFile(text);
  if (!parsed.ok) {
    for (const e of parsed.errors) err(ctx, cite(file, e));
    fail(ctx);
    return null;
  }
  return { text, file: parsed.file, doc: parsed.doc };
}

/** Write an edit's result atomically, or cite its errors. */
function writeEdit(
  ctx: LocalContext,
  file: string,
  result: GateEditResult,
  done: string,
): void {
  if (!result.ok) {
    for (const e of result.errors) err(ctx, cite(file, e));
    fail(ctx);
    return;
  }
  try {
    writeFileAtomic(file, result.text);
  } catch (error) {
    fail(ctx, `${file}: not written (${errorMessage(error)})`);
    return;
  }
  out(ctx, done);
  ctx.process.exitCode = 0;
}

// ---------------------------------------------------------------------------
// init / set-issue (D5.2)
// ---------------------------------------------------------------------------

export interface InitFlags {
  issue?: string;
  deliverable?: string;
}

/** A v1 skeleton. Never replaces an existing file, whatever is passed. */
export function initGateFile(
  this: LocalContext,
  flags: InitFlags,
  file: string,
): void {
  if (flags.issue !== undefined && !GATE_FILE_ISSUE_RE.test(flags.issue)) {
    fail(this, `--issue ${flags.issue}: an identifier (internal) or a UUID`);
    return;
  }
  if (
    flags.deliverable !== undefined &&
    !GATE_FILE_DELIVERABLE_RE.test(flags.deliverable)
  ) {
    fail(this, `--deliverable ${flags.deliverable}: D<n> (D3, D7a)`);
    return;
  }
  const lines = [
    `# yaml-language-server: $schema=${GATE_FILE_SCHEMA_ID}`,
    'version: 1',
  ];
  if (flags.issue !== undefined) lines.push(`issue: ${flags.issue}`);
  if (flags.deliverable !== undefined)
    lines.push(`deliverable: ${flags.deliverable}`);
  lines.push('gates: []', '');
  try {
    writeFileExclusive(file, lines.join('\n'));
  } catch (error) {
    if (error instanceof FileExistsError) {
      fail(
        this,
        `${file} already exists; init never replaces a file (edit it with levr gates add / edit / remove)`,
      );
      return;
    }
    fail(this, `${file}: not written (${errorMessage(error)})`);
    return;
  }
  out(this, `wrote ${file}`);
  this.process.exitCode = 0;
}

export interface SetIssueFlags {
  issue: string;
}

/**
 * `set-issue`: set or replace the file-level `issue` through the document
 * API (comments and key order kept; a new key goes right after `version`),
 * re-validate, and write atomically.
 */
export function setGateFileIssue(
  this: LocalContext,
  flags: SetIssueFlags,
  ...files: string[]
): void {
  if (!GATE_FILE_ISSUE_RE.test(flags.issue)) {
    fail(this, `--issue ${flags.issue}: an identifier (internal) or a UUID`);
    return;
  }
  if (files.length === 0) {
    fail(this, 'set-issue needs at least one gate file');
    return;
  }
  let failed = false;
  for (const file of files) {
    const loaded = loadGateFile(this, file);
    if (!loaded) {
      failed = true;
      continue;
    }
    const doc = loaded.doc.clone();
    const root = doc.contents;
    if (!isMap(root)) {
      failed = true;
      err(this, `${file}: the gate file root is not a mapping`);
      continue;
    }
    const current = root.get('issue', true);
    if (isScalar(current)) {
      current.value = flags.issue;
    } else {
      const pair = doc.createPair('issue', flags.issue);
      const at = root.items.findIndex(
        (p) => isScalar(p.key) && p.key.value === 'version',
      );
      root.items.splice(at + 1, 0, pair);
    }
    const text = doc.toString();
    const reparsed = parseGateFile(text);
    const errors = reparsed.ok
      ? validateGateFile(reparsed.file)
      : reparsed.errors;
    if (errors.length > 0) {
      failed = true;
      for (const e of errors) err(this, cite(file, e));
      continue;
    }
    try {
      writeFileAtomic(file, text);
      out(this, `${file}: issue ${flags.issue}`);
    } catch (error) {
      failed = true;
      err(this, `${file}: not written (${errorMessage(error)})`);
    }
  }
  this.process.exitCode = failed ? 1 : 0;
}

// ---------------------------------------------------------------------------
// The deploy request and its exit rule (D5.3, D5.4)
// ---------------------------------------------------------------------------

/** The part of the server's `UnconfiguredRemedy` the CLI prints. */
interface UnconfiguredRemedy {
  /** [issue:internal] The gate type the remedy configures. */
  gate_key?: string;
  /**
   * [issue:internal] The repository tier of the row the configure call
   * writes, as the row is stored: a repository key, null for the
   * workspace-wide row, absent when the server does not know it.
   */
  repo_key?: string | null;
  /**
   * [issue:internal] review internal: what the server knows of that row:
   * `none` (no row), `exists` (the remedy's config is the row's own with
   * the placeholders laid over it), `unknown` (the scope or the row could
   * not be read). Absent from a server that predates it.
   */
  binding_state?: string;
  /** [issue:internal] The config holds a placeholder to fill in. */
  has_placeholders?: boolean;
  configure?: {
    args?: { config?: unknown };
  };
  cli?: { command?: string };
}

/**
 * [issue:internal] The tier the remedy's row is at, or `undefined` when a
 * `set` there is not known to be safe. `levr gates bindings set` REPLACES
 * the stored row, so it is offered only when the server read that row
 * (`binding_state` `none` or `exists`, review internal) and named its tier
 * (`repo_key`, as the row is stored, review internal). A scope or row the
 * server could not read, or a server that does not say, gets
 * `levr gates setup` alone: never a `set` that could overwrite an existing
 * row with an example config, or fall back to the workspace-wide binding
 * (review F-006, internal).
 */
function remedyTier(
  remedy: UnconfiguredRemedy,
): { repo: string | null } | undefined {
  if (remedy.binding_state !== 'none' && remedy.binding_state !== 'exists') {
    return undefined;
  }
  if (remedy.repo_key === null) return { repo: null };
  if (typeof remedy.repo_key === 'string' && remedy.repo_key) {
    return { repo: remedy.repo_key };
  }
  return undefined;
}

/**
 * [issue:internal] The `levr gates bindings set` for a remedy: its gate
 * key and config, single-quoted for the shell, and the repository its row
 * is at (`remedyTier`), escaped for the terminal (`safeText`). The scope
 * never carries a path (deploy resolves with none), so neither does the
 * command. Null when the server sent no gate key or no config, or the
 * row's tier or state is not known: then only `levr gates setup` is
 * offered.
 */
function bindingsSetCommand(remedy: UnconfiguredRemedy): string | null {
  const config = remedy.configure?.args?.config;
  if (!remedy.gate_key || config === undefined) return null;
  // [issue:internal] review internal: for a stored row (`exists`) the
  // remedy's config is that row's own, values and all, and a command can
  // hold a credential that would land in the CI log. Only a row that does
  // not exist yet gets a runnable `set`; a stored one gets
  // `storedRowFix` (slot names, never values).
  if (remedy.binding_state !== 'none') return null;
  const tier = remedyTier(remedy);
  if (!tier) return null;
  const quote = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;
  return safeText(
    `levr gates bindings set ${remedy.gate_key} ${quote(JSON.stringify(config))}` +
      (tier.repo ? ` --repo-key ${quote(tier.repo)}` : ''),
  );
}

/**
 * [issue:internal] review internal: the dotted paths in a remedy config
 * that hold a placeholder to fill in (`<command to run>`): the slot names,
 * never a value.
 */
export function placeholderSlots(config: unknown, path = ''): string[] {
  if (typeof config === 'string') {
    return /<[^<>]+>/.test(config) ? [path] : [];
  }
  if (config === null || typeof config !== 'object') return [];
  if (Array.isArray(config)) {
    return config.some((v) => placeholderSlots(v).length > 0) ? [path] : [];
  }
  return Object.entries(config).flatMap(([k, v]) =>
    placeholderSlots(v, path ? `${path}.${k}` : k),
  );
}

/**
 * [issue:internal] review internal: the fix for a gate whose binding is
 * stored (`exists`) but lacks the command: which slots to fill and where
 * to see the stored binding, never its config values. Null when the
 * row's tier is not known (then `levr gates setup` alone).
 */
function storedRowFix(remedy: UnconfiguredRemedy): string | null {
  if (remedy.binding_state !== 'exists' || !remedy.gate_key) return null;
  const tier = remedyTier(remedy);
  if (!tier) return null;
  const slots = placeholderSlots(remedy.configure?.args?.config);
  const what =
    slots.length > 0 ? slots.join(', ') : 'the command it is missing';
  const where = tier.repo
    ? `the ${remedy.gate_key} binding stored for ${tier.repo}`
    : `the workspace-wide ${remedy.gate_key} binding`;
  return safeText(
    `add ${what} to ${where} (\`levr gates bindings export\` shows it; \`levr gates bindings set\` replaces it)`,
  );
}

/**
 * Where a person learns to bind a gate's command slots: the public docs
 * site (`doc.levr.one`, the help-docs deploy), which serves each help
 * page at its slug with no `/help` prefix.
 */
export const BINDING_HELP_URL =
  'https://doc.levr.one/gates/gate-workflow#binding-your-toolchain';

interface DeployRow {
  remedy?: UnconfiguredRemedy;
  remedies?: UnconfiguredRemedy[];
  deliverable?: string;
  test_name?: string;
  name?: string;
  reason?: string;
  detail?: string;
  warning?: string;
  command?: string;
  expected?: string;
  actual?: string;
}

/** One required ↔ advisory flip, as the server reports it. */
interface PolicyChange {
  deliverable?: string;
  gate?: string;
  from?: string;
  to?: string;
  advisory_reason?: string | null;
}

/** The fields of the REST `DeployGatesResult` this command reads. */
interface DeployResult {
  committed?: unknown;
  dry_run?: unknown;
  tests_created?: number;
  tests_reused?: number;
  tests_updated_in_place?: number;
  tests_unchanged?: number;
  links_created?: number;
  /** Required ↔ advisory flips: a policy change is not a checks change, so it is never counted in tests_updated_in_place. */
  policies_changed?: PolicyChange[];
  removed_rows?: DeployRow[];
  undeclared_gates?: DeployRow[];
  skipped_rows?: DeployRow[];
  unconfigured_rows?: DeployRow[];
  validation_warnings?: DeployRow[];
  expectation_warnings?: unknown[];
  integrity_warnings?: unknown[];
  /**
   * Gates whose checks changed on a Done or Canceled issue, on a test other
   * issues share: left as they were until that issue reopens.
   */
  forks_deferred?: DeployRow[];
  /** Waivers and overrides revoked because the checks under them changed. */
  excuses_revoked?: number;
  error?: unknown;
}

/** The codes the deploy op takes for `change_reason_code`. */
export type ChangeReasonCode = NonNullable<
  NonNullable<
    Parameters<typeof issueGateVerificationDeployGatesV1>[0]['body']
  >['change_reason_code']
>;

export interface DeployRequestOptions {
  dryRun: boolean;
  sync: boolean;
  changeReason?: string;
  changeReasonCode?: ChangeReasonCode;
  changeRef?: string;
  workspaceId?: string;
}

/**
 * One server message as printed lines: the first after `head: `, each later
 * line of a multi-line message (a per-gate list) on its own line, indented.
 * Every line is escaped on its own (`safeText`), so a newline is a line
 * break, never a literal `\u000a` (PR #5036 review).
 */
function messageLines(head: string, message: string): string[] {
  const [first = '', ...rest] = message.split(/\r?\n/);
  return [
    `${head}: ${safeText(first)}`,
    ...rest
      .filter((line) => line.trim() !== '')
      .map((line) => `  ${safeText(line.trim())}`),
  ];
}

/**
 * The server's own words for a failed call: `HTTP 409: message`, escaped
 * (`safeText`, review internal).
 */
function refusalLines(error: unknown, status: number | undefined): string[] {
  const prefix = status !== undefined ? `HTTP ${status}` : 'request refused';
  if (typeof error === 'string') return messageLines(prefix, error);
  if (!error || typeof error !== 'object') return [prefix];
  const e = error as {
    message?: unknown;
    error?: unknown;
    statusCode?: unknown;
  };
  const code =
    typeof e.statusCode === 'number' ? `HTTP ${e.statusCode}` : prefix;
  const messages = Array.isArray(e.message)
    ? e.message.map(String)
    : typeof e.message === 'string'
      ? [e.message]
      : typeof e.error === 'string'
        ? [e.error]
        : [];
  return messages.length > 0
    ? messages.flatMap((m) => messageLines(code, m))
    : [code];
}

/** `refusalLines` as printed: `refused ` before each head line, not before its indented continuation lines. */
function refusedLines(error: unknown, status: number | undefined): string[] {
  return refusalLines(error, status).map((line) =>
    line.startsWith('  ') ? line : `refused ${line}`,
  );
}

/*
 * [issue:internal] review internal, internal: every piece of server text
 * printResult prints goes through these helpers, which escape it with
 * `safeText` once: a gate name, deliverable, warning or reason any member
 * can author never carries a terminal control sequence onto the terminal.
 */

/** A row's gate name, escaped. */
function rowName(row: DeployRow): string {
  return safeText(row.test_name ?? row.name ?? '(unnamed)');
}

/** ` (<deliverable>)` when the row names one, escaped; else nothing. */
function inDeliverable(row: { deliverable?: string }): string {
  return row.deliverable ? ` (${safeText(row.deliverable)})` : '';
}

/** Any server value as one escaped line: a string as is, else its JSON. */
function text(value: unknown): string {
  return safeText(
    typeof value === 'string' ? value : (JSON.stringify(value) ?? ''),
  );
}

/** An optional server string, escaped, or `fallback` when absent. */
function textOr(value: string | undefined, fallback: string): string {
  return value === undefined ? fallback : text(value);
}

/**
 * The exit rule on the REST result (review R1 C8, C28): 0 only when no row
 * was skipped and `committed` is true for a real deploy, false for a dry
 * run. Warnings and unconfigured rows never fail it.
 */
export function deployExitCode(result: DeployResult, dryRun: boolean): 0 | 1 {
  if ((result.skipped_rows ?? []).length > 0) return 1;
  if (typeof result.committed !== 'boolean') return 1;
  return result.committed === !dryRun ? 0 : 1;
}

/** The compact result: counts, warnings, refusals, deferred and revoked changes. */
function printResult(
  ctx: LocalContext,
  result: DeployResult,
  dryRun: boolean,
): void {
  const head = dryRun
    ? 'dry run (nothing written):'
    : result.committed === true
      ? 'deployed:'
      : 'not committed:';
  const removed = result.removed_rows ?? [];
  const policies = result.policies_changed ?? [];
  out(
    ctx,
    `${head} created ${result.tests_created ?? 0}, updated in place ${result.tests_updated_in_place ?? 0}, unchanged ${result.tests_unchanged ?? 0}, reused ${result.tests_reused ?? 0}, links created ${result.links_created ?? 0}, policy changed ${policies.length}, removed ${removed.length}`,
  );
  for (const p of policies)
    out(
      ctx,
      `policy changed ${textOr(p.gate, '(unnamed)')}${inDeliverable(p)}: ${textOr(p.from, '?')} -> ${textOr(p.to, '?')}${p.advisory_reason ? ` (${text(p.advisory_reason)})` : ''}`,
    );
  for (const row of removed)
    out(ctx, `removed ${rowName(row)}${inDeliverable(row)}`);
  for (const row of result.undeclared_gates ?? [])
    out(
      ctx,
      `undeclared (kept; --sync would remove it) ${rowName(row)}${inDeliverable(row)}`,
    );
  for (const row of result.validation_warnings ?? [])
    out(
      ctx,
      `warning ${rowName(row)}: expected ${textOr(row.expected, '?')}, got ${textOr(row.actual, '?')}`,
    );
  for (const w of result.expectation_warnings ?? [])
    out(ctx, `warning ${text(w)}`);
  for (const w of result.integrity_warnings ?? [])
    out(ctx, `warning ${text(w)}`);
  for (const row of result.unconfigured_rows ?? []) {
    out(ctx, `warning ${rowName(row)}: ${textOr(row.warning, 'unconfigured')}`);
    const remedies = row.remedies ?? (row.remedy ? [row.remedy] : []);
    for (const remedy of remedies) {
      const setup = textOr(remedy.cli?.command, 'levr gates setup');
      const set = bindingsSetCommand(remedy);
      // [issue:internal] review internal: a config with a placeholder is
      // a template; the line says so instead of offering it as runnable.
      // The server says which (`has_placeholders`); when it does not, any
      // `<...>` in the config counts.
      const templated =
        remedy.has_placeholders ??
        /<[^<>]+>/.test(JSON.stringify(remedy.configure?.args?.config ?? ''));
      const fill =
        set && templated
          ? ' (replace each <...> placeholder with your own value first)'
          : '';
      const stored = set ? null : storedRowFix(remedy);
      out(
        ctx,
        `  fix: run \`${setup}\` in the repository` +
          (set ? `, or \`${set}\`${fill}` : stored ? `, or ${stored}` : ''),
      );
    }
    out(ctx, `  help: ${BINDING_HELP_URL}`);
  }
  // PR #5036 review: changes the server did not apply, or undid, are said,
  // or a deferred check change and a revoked waiver look like success.
  for (const row of result.forks_deferred ?? [])
    out(
      ctx,
      `deferred ${rowName(row)}${inDeliverable(row)}: its issue is Done or Canceled and its test is shared with other issues, so the check change applies on a deploy after the issue reopens`,
    );
  const revoked = result.excuses_revoked ?? 0;
  if (revoked > 0)
    out(
      ctx,
      `waivers revoked ${revoked}: the checks under ${revoked === 1 ? 'a waiver or override' : 'these waivers or overrides'} changed, so ${revoked === 1 ? 'that gate has' : 'those gates have'} to pass again`,
    );
  for (const row of result.skipped_rows ?? [])
    err(
      ctx,
      `refused ${rowName(row)}${inDeliverable(row)}: ${textOr(row.reason, 'skipped')}${row.detail ? ` ${text(row.detail)}` : ''}`,
    );
}

/**
 * Send gate file texts through the authenticated SDK op and apply the exit
 * rule. Every failure (a rejected call, an HTTP error, a refusal body, a
 * result without `committed`) exits 1. The request body is never printed.
 */
async function sendGateFiles(
  ctx: LocalContext,
  texts: string[],
  opts: DeployRequestOptions,
): Promise<void> {
  const { openGateSession } = await import('./runHandler.js');
  const session = await openGateSession.call(ctx, opts.workspaceId);
  if (!session) {
    ctx.process.exitCode = 1;
    return;
  }
  let res: { data?: unknown; error?: unknown; response?: { status?: number } };
  try {
    res = (await issueGateVerificationDeployGatesV1({
      body: {
        gate_file: texts,
        ...(opts.sync ? { sync_plan: true } : {}),
        ...(opts.dryRun ? { dry_run: true } : {}),
        ...(opts.changeReason !== undefined
          ? { change_reason: opts.changeReason }
          : {}),
        ...(opts.changeReasonCode !== undefined
          ? { change_reason_code: opts.changeReasonCode }
          : {}),
        ...(opts.changeRef !== undefined ? { change_ref: opts.changeRef } : {}),
      },
    })) as typeof res;
  } catch (error) {
    fail(ctx, `deploy request failed: ${errorMessage(error)}`);
    return;
  }
  const status = res.response?.status;
  if (res.error !== undefined || (status !== undefined && status >= 400)) {
    for (const line of refusedLines(res.error, status)) err(ctx, line);
    fail(ctx);
    return;
  }
  const data = res.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    fail(ctx, 'refused: the server answered without a deploy result');
    return;
  }
  const result = data as DeployResult;
  if (result.error !== undefined) {
    for (const line of refusedLines(data, status)) err(ctx, line);
    fail(ctx);
    return;
  }
  printResult(ctx, result, opts.dryRun);
  const code = deployExitCode(result, opts.dryRun);
  if (code !== 0 && (result.skipped_rows ?? []).length === 0) {
    err(
      ctx,
      opts.dryRun
        ? 'error: the dry run came back committed'
        : 'error: the deploy was not committed',
    );
  }
  ctx.process.exitCode = code;
}

// ---------------------------------------------------------------------------
// validate (D5.3)
// ---------------------------------------------------------------------------

export interface ValidateFlags {
  online: boolean;
  'min-gates'?: number;
  'require-techniques': boolean;
  'workspace-id'?: string;
}

/**
 * Offline: parse + validate each file, citing `file:line:col message`.
 * `--online` then sends every text as a `dry_run: true` deploy (never a
 * write) and applies the dry-run exit rule.
 */
export async function validateGateFiles(
  this: LocalContext,
  flags: ValidateFlags,
  ...files: string[]
): Promise<void> {
  if (files.length === 0) {
    fail(this, 'validate needs at least one gate file');
    return;
  }
  const minGates = flags['min-gates'];
  if (minGates !== undefined && (!Number.isFinite(minGates) || minGates < 0)) {
    fail(this, '--min-gates is a non-negative number');
    return;
  }
  const texts: string[] = [];
  let failed = false;
  for (const file of files) {
    const loaded = loadGateFile(this, file);
    if (!loaded) {
      failed = true;
      continue;
    }
    const errors = validateGateFile(loaded.file, {
      ...(minGates !== undefined ? { minGates } : {}),
      ...(flags['require-techniques']
        ? { requireTechniques: REQUIRED_TECHNIQUES }
        : {}),
    });
    if (errors.length > 0) {
      failed = true;
      for (const e of errors) err(this, cite(file, e));
      continue;
    }
    texts.push(loaded.text);
    out(
      this,
      `${file}: ok (${loaded.file.gates.length} ${loaded.file.gates.length === 1 ? 'gate' : 'gates'})`,
    );
  }
  if (failed) {
    fail(this);
    return;
  }
  if (!flags.online) {
    this.process.exitCode = 0;
    return;
  }
  await sendGateFiles(this, texts, {
    dryRun: true,
    sync: false,
    ...(flags['workspace-id'] ? { workspaceId: flags['workspace-id'] } : {}),
  });
}

// ---------------------------------------------------------------------------
// deploy (D5.4, D5.11)
// ---------------------------------------------------------------------------

export interface DeployFlags {
  sync: boolean;
  'dry-run': boolean;
  /** With `--sync`: a file with no gates is meant, and removes them all. */
  'remove-all': boolean;
  'change-reason'?: string;
  'change-reason-code'?: ChangeReasonCode;
  'change-ref'?: string;
  plan?: string;
  'issue-map'?: string;
  'workspace-id'?: string;
}

function requestOptions(flags: DeployFlags): DeployRequestOptions {
  return {
    dryRun: flags['dry-run'],
    sync: flags.sync,
    ...(flags['change-reason'] !== undefined
      ? { changeReason: flags['change-reason'] }
      : {}),
    ...(flags['change-reason-code'] !== undefined
      ? { changeReasonCode: flags['change-reason-code'] }
      : {}),
    ...(flags['change-ref'] !== undefined
      ? { changeRef: flags['change-ref'] }
      : {}),
    ...(flags['workspace-id'] ? { workspaceId: flags['workspace-id'] } : {}),
  };
}

/** `levr gates deploy`: gate files, or a legacy plan with `--plan`. */
export async function gatesDeployHandler(
  this: LocalContext,
  flags: DeployFlags,
  ...files: string[]
): Promise<void> {
  if (flags.plan !== undefined) {
    if (files.length > 0) {
      fail(
        this,
        "--plan deploys the plan's own gate tables; pass gate files OR --plan, not both",
      );
      return;
    }
    await deployLegacyPlan.call(this, flags);
    return;
  }
  if (flags['issue-map'] !== undefined) {
    fail(this, '--issue-map is only read with --plan');
    return;
  }
  await deployGateFiles.call(this, flags, files);
}

/**
 * Deploy gate files given on the command line. Each file's text is sent as
 * read from disk, unchanged, as one entry of `gate_file`: it is parsed only
 * to refuse a malformed file and a `partial: true` file under `--sync`
 * (review R1 C7) before any request, never re-serialized.
 */
export async function deployGateFiles(
  this: LocalContext,
  flags: DeployFlags,
  files: string[],
): Promise<void> {
  if (files.length === 0) {
    fail(this, 'deploy needs at least one gate file (or --plan)');
    return;
  }
  const texts: string[] = [];
  let failed = false;
  for (const file of files) {
    const loaded = loadGateFile(this, file);
    if (!loaded) {
      failed = true;
      continue;
    }
    if (flags.sync && loaded.file.partial) {
      failed = true;
      err(
        this,
        `${file} is a partial file (partial: true, written by levr gates pull --partial): it leaves gates out, so --sync would remove them. Deploy it without --sync.`,
      );
      continue;
    }
    // PR #5036 review: `levr gates init` writes `gates: []`, and under
    // --sync that asks the server to remove every gate on the issue. Said
    // out loud with --remove-all; a dry run writes nothing, so it may plan.
    if (
      flags.sync &&
      loaded.file.gates.length === 0 &&
      !flags['remove-all'] &&
      !flags['dry-run']
    ) {
      failed = true;
      err(
        this,
        `${file} has no gates, so --sync would remove every gate on its issue. Pass --remove-all if that is what you mean, or --dry-run to see what it would remove.`,
      );
      continue;
    }
    texts.push(loaded.text);
  }
  if (failed) {
    fail(this);
    return;
  }
  await sendGateFiles(this, texts, requestOptions(flags));
}

/** `D1=internal,D2=internal` to an ordered map; null (errors printed) when malformed. */
export function parseIssueMap(
  ctx: LocalContext,
  value: string,
): Map<string, string> | null {
  const map = new Map<string, string>();
  let ok = true;
  for (const raw of value.split(',')) {
    const entry = raw.trim();
    if (entry === '') continue;
    const eq = entry.indexOf('=');
    const key = eq > 0 ? entry.slice(0, eq).trim() : '';
    const issue = eq > 0 ? entry.slice(eq + 1).trim() : '';
    const deliverable = key.replace(/^d/, 'D');
    if (
      !GATE_FILE_DELIVERABLE_RE.test(deliverable) ||
      !GATE_FILE_ISSUE_RE.test(issue)
    ) {
      err(ctx, `--issue-map: "${entry}" is not D<n>=<issue> (D1=internal)`);
      ok = false;
      continue;
    }
    if (map.has(deliverable)) {
      err(ctx, `--issue-map: ${deliverable} is mapped twice`);
      ok = false;
      continue;
    }
    map.set(deliverable, issue);
  }
  if (ok && map.size === 0) {
    err(ctx, '--issue-map is empty');
    ok = false;
  }
  return ok ? map : null;
}

/** The `{dN_uuid}` key of a deliverable: `D7a` to `7a`. */
function deliverableKey(deliverable: string): string {
  return deliverable.slice(1);
}

/**
 * Resolve the issue placeholders of one file's gates. `self` replaces
 * `{this_issue_uuid}` / `{deliverable_issue_uuid}`, `deliverables` the
 * `{dN_uuid}` tokens. Returns the file with resolved params, or the tokens
 * that could not be resolved.
 */
function resolveFilePlaceholders(
  file: GateFile,
  self: string,
  deliverables: Record<string, string>,
):
  | { ok: true; file: GateFile }
  | {
      ok: false;
      unresolved: { gate: string; param: string; token: string }[];
    } {
  const shim = file.gates.map((g) => ({
    name: g.name,
    data: { steps: [{ params: g.params as unknown }] },
  }));
  const resolved = resolveIssuePlaceholders(shim, { self, deliverables });
  if (!resolved.ok) return { ok: false, unresolved: resolved.unresolved };
  const gates = file.gates.map((g, i) => {
    const params = resolved.gates[i]?.data.steps[0]?.params;
    return { ...g, params: (params ?? g.params) as Record<string, unknown> };
  });
  return { ok: true, file: { ...file, gates } };
}

/**
 * `deploy --plan <legacy plan.md> --issue-map D1=internal,...` (D5.11): read the
 * plan's markdown gate tables with D2's `parseLegacyGateTables`, set each
 * file's issue from the issue map, resolve every issue placeholder to a UUID
 * (review R4 C1, C16), render each file to gate file YAML and send the texts.
 * Any unmapped deliverable or unresolvable `{dN_uuid}` is refused before any
 * request.
 */
export async function deployLegacyPlan(
  this: LocalContext,
  flags: DeployFlags,
): Promise<void> {
  const planPath = flags.plan ?? '';
  if (flags['issue-map'] === undefined) {
    fail(this, '--plan needs --issue-map D1=internal,D2=internal,...');
    return;
  }
  const issueMap = parseIssueMap(this, flags['issue-map']);
  if (!issueMap) {
    fail(this);
    return;
  }
  const base = path.basename(planPath);
  if (base === 'index.md' || /^D\d+[a-z]?\.md$/.test(base)) {
    fail(
      this,
      `${planPath} is a plan bundle file; deploy a bundle's gate files with levr gates deploy deliverables/*.gates.yaml`,
    );
    return;
  }
  const markdown = readText(this, planPath);
  if (markdown === null) return;

  // One gate source (D2.4): a plan whose bundle carries gate files is refused.
  try {
    const { listBundleDeliverables } = await import(
      '@levr/shared/gate-files/plan-bundle'
    );
    const withFiles = listBundleDeliverables(path.dirname(planPath)).filter(
      (d) => d.gateFile !== null,
    );
    if (withFiles.length > 0) {
      fail(
        this,
        `${planPath} sits in a plan bundle whose deliverables name gate files (x-levr-gates: ${withFiles
          .map((d) => d.relativePath)
          .join(
            ', ',
          )}); a deliverable has one gate source. Deploy the gate files instead.`,
      );
      return;
    }
  } catch (error) {
    fail(
      this,
      `${planPath}: its plan bundle could not be read (${errorMessage(error)})`,
    );
    return;
  }

  const legacy = parseLegacyGateTables(markdown);
  if (legacy.errors.length > 0) {
    for (const e of legacy.errors)
      err(this, safeText(`${planPath}:${e.line} ${e.message}`));
    fail(this);
    return;
  }
  for (const w of legacy.warnings)
    err(this, safeText(`warning: ${planPath}:${w.line} ${w.message}`));
  if (legacy.files.length === 0) {
    fail(this, `${planPath} has no gate tables under a ## Dn: heading`);
    return;
  }
  const missing = legacy.files
    .map((f) => f.deliverable ?? '')
    .filter((d) => !issueMap.has(d));
  if (missing.length > 0) {
    fail(
      this,
      `--issue-map has no issue for ${missing.join(', ')} (the plan's gate tables name them)`,
    );
    return;
  }

  // Before any request: every placeholder must be resolvable from the map.
  const keys = Object.fromEntries(
    [...issueMap.keys()].map((d) => [deliverableKey(d), d]),
  );
  let unresolvable = false;
  for (const file of legacy.files) {
    const check = resolveFilePlaceholders(file, 'self', keys);
    if (!check.ok) {
      unresolvable = true;
      for (const u of check.unresolved)
        err(
          this,
          `${file.deliverable ?? '?'} gate '${u.gate}' param ${u.param}: ${u.token} names a deliverable the --issue-map does not map`,
        );
    }
  }
  if (unresolvable) {
    fail(this);
    return;
  }

  const { openGateSession, resolveIssueRef } = await import('./runHandler.js');
  const session = await openGateSession.call(this, flags['workspace-id']);
  if (!session) {
    this.process.exitCode = 1;
    return;
  }
  const uuids: Record<string, string> = {};
  for (const [deliverable, issue] of issueMap) {
    const resolved = await resolveIssueRef.call(
      this,
      issue,
      session.workspaceId,
    );
    if (!resolved) {
      this.process.exitCode = 1;
      return;
    }
    uuids[deliverableKey(deliverable)] = resolved.issueId;
  }

  const texts: string[] = [];
  for (const file of legacy.files) {
    const deliverable = file.deliverable ?? '';
    const self = uuids[deliverableKey(deliverable)] ?? '';
    const resolved = resolveFilePlaceholders(file, self, uuids);
    if (!resolved.ok) {
      for (const u of resolved.unresolved)
        err(
          this,
          `${deliverable} gate '${u.gate}' param ${u.param}: ${u.token} is unresolved`,
        );
      fail(this);
      return;
    }
    texts.push(
      stringifyGateFile({
        ...resolved.file,
        issue: issueMap.get(deliverable),
      }),
    );
  }
  out(
    this,
    `${planPath}: ${legacy.files.length} deliverables, ${legacy.files.reduce((n, f) => n + f.gates.length, 0)} gates`,
  );
  await sendGateFiles(this, texts, requestOptions(flags));
}

// ---------------------------------------------------------------------------
// add / edit / remove (D5.5)
// ---------------------------------------------------------------------------

export interface AddFlags {
  id: string;
  name: string;
  technique: string;
  type: string;
  params: string;
  expected?: string;
  description?: string;
  advisory?: string;
}

function parseParams(
  ctx: LocalContext,
  value: string,
): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (error) {
    fail(ctx, `--params is not JSON (${errorMessage(error)})`);
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fail(ctx, '--params must be a JSON object');
    return null;
  }
  return parsed as Record<string, unknown>;
}

export function addGateToFile(
  this: LocalContext,
  flags: AddFlags,
  file: string,
): void {
  if (!GATE_ID_RE.test(flags.id)) {
    fail(
      this,
      `--id ${flags.id}: lowercase, starts with a letter, at most 32 characters`,
    );
    return;
  }
  if (!isVerificationTechnique(flags.technique)) {
    fail(
      this,
      `--technique ${flags.technique}: one of presence, pattern, structure, semantic, execution, state`,
    );
    return;
  }
  const params = parseParams(this, flags.params);
  if (!params) return;
  const loaded = loadGateFile(this, file);
  if (!loaded) return;
  const gate: GateEntryInput = {
    id: flags.id,
    name: flags.name,
    technique: flags.technique,
    type: flags.type,
    params,
  };
  if (flags.description !== undefined) gate.description = flags.description;
  if (flags.expected !== undefined) gate.expected = flags.expected;
  if (flags.advisory !== undefined) {
    gate.required = false;
    gate.advisory_reason = flags.advisory;
  }
  writeEdit(
    this,
    file,
    addGate(loaded.doc, gate),
    `${file}: added ${flags.id}`,
  );
}

export interface EditFlags {
  name?: string;
  description?: string;
  technique?: string;
  type?: string;
  params?: string;
  expected?: string;
  advisory?: string;
  required?: boolean;
}

export function editGateInFile(
  this: LocalContext,
  flags: EditFlags,
  file: string,
  id: string,
): void {
  const patch: GatePatch = {};
  if (flags.name !== undefined) patch.name = flags.name;
  if (flags.description !== undefined) patch.description = flags.description;
  if (flags.type !== undefined) patch.type = flags.type;
  if (flags.expected !== undefined) patch.expected = flags.expected;
  if (flags.technique !== undefined) {
    if (!isVerificationTechnique(flags.technique)) {
      fail(
        this,
        `--technique ${flags.technique}: one of presence, pattern, structure, semantic, execution, state`,
      );
      return;
    }
    patch.technique = flags.technique;
  }
  if (flags.params !== undefined) {
    const params = parseParams(this, flags.params);
    if (!params) return;
    patch.params = params;
  }
  if (flags.advisory !== undefined && flags.required === true) {
    fail(this, '--advisory and --required contradict each other');
    return;
  }
  if (flags.advisory !== undefined) {
    patch.required = false;
    patch.advisory_reason = flags.advisory;
  } else if (flags.required === true) {
    patch.required = true;
    patch.advisory_reason = undefined;
  }
  if (Object.keys(patch).length === 0) {
    fail(this, 'edit: nothing to change (pass --name, --params, ...)');
    return;
  }
  const loaded = loadGateFileForEdit(this, file);
  if (!loaded) return;
  writeEdit(
    this,
    file,
    editGate(loaded.doc, id, patch),
    `${file}: edited ${id}`,
  );
}

export function removeGateFromFile(
  this: LocalContext,
  _flags: Record<string, never>,
  file: string,
  id: string,
): void {
  const loaded = loadGateFileForEdit(this, file);
  if (!loaded) return;
  writeEdit(this, file, removeGate(loaded.doc, id), `${file}: removed ${id}`);
}

// ---------------------------------------------------------------------------
// pull (D5.7)
// ---------------------------------------------------------------------------

export interface PullFlags {
  out?: string;
  partial: boolean;
  force: boolean;
  'workspace-id'?: string;
}

interface GateFileExportBody {
  issue?: unknown;
  yaml?: unknown;
  unexportable?: unknown;
  split?: unknown;
}

/**
 * `pull <issue>`: the issue's deployed gates as a gate file. Refuses (exit 1,
 * nothing written) when the server lists `unexportable` gates, unless
 * `--partial`, which writes the served file only when it carries the
 * `partial: true` marker. Never replaces `--out` without `--force`.
 */
export async function pullGateFile(
  this: LocalContext,
  flags: PullFlags,
  issue: string,
): Promise<void> {
  const { issueGateVerificationGateFileV1 } = await import('@levr-one/sdk');
  const { openGateSession, resolveIssueRef } = await import('./runHandler.js');
  const session = await openGateSession.call(this, flags['workspace-id']);
  if (!session) {
    this.process.exitCode = 1;
    return;
  }
  const resolved = await resolveIssueRef.call(this, issue, session.workspaceId);
  if (!resolved) {
    this.process.exitCode = 1;
    return;
  }
  let res: { data?: unknown; error?: unknown; response?: { status?: number } };
  try {
    res = (await issueGateVerificationGateFileV1({
      path: { id: resolved.issueId },
    })) as typeof res;
  } catch (error) {
    fail(this, `gate file request failed: ${errorMessage(error)}`);
    return;
  }
  const status = res.response?.status;
  if (res.error !== undefined || (status !== undefined && status >= 400)) {
    for (const line of refusedLines(res.error, status)) err(this, line);
    fail(this);
    return;
  }
  const body = (res.data ?? {}) as GateFileExportBody;
  if (
    typeof body.yaml !== 'string' ||
    !Array.isArray(body.unexportable) ||
    !Array.isArray(body.split)
  ) {
    fail(this, 'refused: the server answered without a gate file export');
    return;
  }
  const unexportable = body.unexportable as {
    name?: string;
    steps?: number;
    reason?: string;
  }[];
  const split = body.split as { name?: string; gates?: unknown[] }[];

  if (unexportable.length > 0) {
    for (const u of unexportable)
      err(
        this,
        `${flags.partial ? 'omitted' : 'unexportable'} ${u.name ?? '(unnamed)'}${u.reason ? `: ${u.reason}` : ''}`,
      );
    if (!flags.partial) {
      fail(
        this,
        `${unexportable.length} gate(s) cannot be held by a gate file; nothing was written. Pass --partial to write the rest (marked partial: true, which deploy --sync refuses).`,
      );
      return;
    }
    const parsed = parseGateFile(body.yaml);
    if (!parsed.ok || !parsed.file.partial) {
      fail(
        this,
        'refused: the served file leaves gates out but is not marked partial: true; nothing was written',
      );
      return;
    }
  }
  for (const s of split)
    err(this, `${s.name ?? '(unnamed)'} → ${(s.gates ?? []).length} gates`);

  if (flags.out === undefined) {
    this.process.stdout.write(body.yaml);
    this.process.exitCode = 0;
    return;
  }
  try {
    if (flags.force) writeFileAtomic(flags.out, body.yaml);
    else writeFileExclusive(flags.out, body.yaml);
  } catch (error) {
    if (error instanceof FileExistsError) {
      fail(this, `${flags.out} already exists; pass --force to replace it`);
      return;
    }
    fail(this, `${flags.out}: not written (${errorMessage(error)})`);
    return;
  }
  err(this, `wrote ${flags.out}`);
  this.process.exitCode = 0;
}

// ---------------------------------------------------------------------------
// schema / render (D5.8)
// ---------------------------------------------------------------------------

export function printGateFileSchema(
  this: LocalContext,
  _flags: Record<string, never>,
): void {
  out(this, JSON.stringify(gateFileJsonSchema(), null, 2));
  this.process.exitCode = 0;
}

export function renderGateFile(
  this: LocalContext,
  _flags: Record<string, never>,
  file: string,
): void {
  const loaded = loadGateFile(this, file);
  if (!loaded) return;
  this.process.stdout.write(renderGateFileMarkdown(loaded.file));
  this.process.exitCode = 0;
}
