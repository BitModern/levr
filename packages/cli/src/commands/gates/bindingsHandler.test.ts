/**
 * [issue:internal D8.3] `levr gates bindings export|import`, driven through
 * injected dependencies so every assertion is on what would reach the
 * server: which call, with which file, with or without dry_run.
 *
 * Carries the CLI half of the deleted apply-gate-bindings.test.ts ("exits 1
 * on a missing lane file", "a dry run writes nothing").
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  generateHelpTextForAllCommands,
  type Application,
  type CommandContext,
} from '@stricli/core';
import { parsePayload, planBindingImport } from '@levr/shared';
import { describe, expect, it, vi } from 'vitest';

import { app } from '../../app.js';
import {
  buildSingleBinding,
  configTextFor,
  executeBindingsExport,
  executeBindingsImport,
  executeBindingsSet as executeBuiltSet,
  importQuery,
  testSlotsMissingTestFile,
  type BindingsDeps,
  type BindingsReply,
  type BindingsSetFlags,
  type BindingsSetMode,
  type ImportOpts,
} from './bindingsHandler.js';

/**
 * `add` / `set` as the handler runs them: build the binding (a refusal
 * ends there, nothing sent), then send it.
 */
function executeBindingsSet(
  mode: BindingsSetMode,
  flags: BindingsSetFlags,
  gateKey: string,
  configJson: string | undefined,
  d: BindingsDeps,
) {
  const built = buildSingleBinding(mode, gateKey, configJson, flags);
  if ('exitCode' in built) return Promise.resolve(built);
  return executeBuiltSet(mode, flags, built, d);
}

// [issue:internal] review internal: the query flag that authorises
// overwriting stored bindings is sent only when asked for.
describe('importQuery', () => {
  it('replace: true sends replace=true', () => {
    expect(importQuery(false, { replace: true })).toEqual({ replace: 'true' });
  });

  it('replace absent or false sends no replace key', () => {
    expect(importQuery(false)).toEqual({});
    expect(importQuery(false, { replace: false })).not.toHaveProperty(
      'replace',
    );
  });

  it('dry run and replace_judge are their own flags', () => {
    expect(importQuery(true, { replaceJudge: true })).toEqual({
      dry_run: 'true',
      replace_judge: 'true',
    });
  });
});

const AGV = readFileSync(
  fileURLToPath(
    new URL(
      '../../../../../scripts/gates/bindings/lansweeper-agv.json',
      import.meta.url,
    ),
  ),
  'utf8',
);

const row = (
  gate_key: string,
  action: string,
  applied: boolean,
  extra: object = {},
) => ({
  gate_key,
  repo_key: null,
  path_prefix: null,
  action,
  applied,
  ...extra,
});

function deps(
  over: {
    files?: Record<string, string>;
    present?: string[];
    importReply?: (file: unknown, dryRun: boolean) => BindingsReply;
    exportReply?: BindingsReply;
  } = {},
): BindingsDeps & {
  importConfig: ReturnType<typeof vi.fn>;
  exportConfig: ReturnType<typeof vi.fn>;
  writeFile: ReturnType<typeof vi.fn>;
} {
  const files: Record<string, string> = { 'agv.json': AGV, ...over.files };
  const present = new Set(over.present ?? []);
  return {
    exportConfig: vi.fn(() =>
      Promise.resolve(
        over.exportReply ?? {
          status: 200,
          body: { definitions: [], bindings: [] },
        },
      ),
    ),
    importConfig: vi.fn((file: unknown, dryRun: boolean) =>
      Promise.resolve(
        over.importReply?.(file, dryRun) ?? {
          status: 200,
          body: {
            dry_run: dryRun,
            definitions: [],
            bindings: [
              row('typecheck', 'create', !dryRun),
              row('lint', 'update', !dryRun, { note: 'off until clippy' }),
            ],
          },
        },
      ),
    ),
    readFile: (f: string) => {
      if (!(f in files)) throw new Error(`ENOENT: ${f}`);
      return files[f]!;
    },
    writeFile: vi.fn<(file: string, content: string) => void>(),
    exists: (_root: string, rel: string) => present.has(rel),
  };
}

const IMPORT = { 'dry-run': false } as const;

/**
 * The help `levr gates bindings <name> --help` prints: the whole text with
 * its line breaks folded, and the line of one flag.
 */
function helpOf(name: 'import' | 'export' | 'add' | 'set') {
  const route = `levr gates bindings ${name}`;
  // Stricli types this for the base context, but it only reads the docs: it
  // never runs a command, so no command sees a context without a logger.
  const documented = app as unknown as Application<CommandContext>;
  const printed = generateHelpTextForAllCommands(documented).find(
    ([command]) => command === route,
  )?.[1];
  if (!printed) throw new Error(`no help printed for ${route}`);
  return {
    text: printed.replace(/\s+/g, ' '),
    // An optional switch prints as `[--flag/--noFlag]  what it does`.
    flag: (flag: string) =>
      printed.split('\n').find((l) => l.trim().startsWith(`[--${flag}/`)) ?? '',
  };
}

// [issue:internal] D7.5 — "semantic code check" is the customer name of
// the three code-reading gate types; "judge" is the program that answers.
describe('gates bindings wording', () => {
  it('user-facing binding messages say semantic code check', async () => {
    const help = helpOf('import');
    expect(help.text).toMatch(
      /semantic code check \(spec_conformance, behavioral_intent, edge_case_coverage\)/,
    );
    expect(help.flag('replace-judge')).toContain('semantic code checks');

    // What an import prints for a replaced and for a differing row.
    const d = deps({
      importReply: () => ({
        status: 200,
        body: {
          dry_run: true,
          definitions: [],
          bindings: [
            row('spec_conformance', 'replace', false),
            row('behavioral_intent', 'differs', false),
          ],
        },
      }),
    });
    const out = await executeBindingsImport(
      { 'dry-run': true, 'replace-judge': true },
      'agv.json',
      d,
    );
    expect(out.stdout).toContain('spec_conformance');
    for (const text of [
      help.text,
      helpOf('export').text,
      helpOf('add').text,
      helpOf('set').text,
      out.stdout,
      out.stderr,
    ]) {
      expect(text).not.toMatch(/judge gate/i);
    }
  });

  it('replace-judge help names the UX flow check', async () => {
    // The server's own planner answers, over a stored ux_flow binding that
    // differs from the file's and a typecheck binding that differs too.
    const file = {
      bindings: [
        { gate_key: 'ux_flow', config: { judge: 'gemini' } },
        { gate_key: 'typecheck', config: { cmd: { typecheck: 'make check' } } },
      ],
    };
    const stored = [
      { gate_key: 'ux_flow', config: { judge: 'claude' } },
      { gate_key: 'typecheck', config: { cmd: { typecheck: 'yarn check' } } },
    ].map((b, i) => ({
      ...b,
      id: `b-${i}`,
      repo_key: null,
      path_prefix: null,
      enabled: true,
    }));
    const d = {
      ...deps({ files: { 'judges.json': JSON.stringify(file) } }),
      importConfig: (raw: unknown, dryRun: boolean, opts?: ImportOpts) =>
        Promise.resolve({
          status: 200,
          body: {
            dry_run: dryRun,
            definitions: [],
            bindings: planBindingImport(
              parsePayload(raw),
              { bindings: stored, definitions: [] },
              opts,
            ).bindings.map((b) => ({
              ...b,
              applied: !dryRun && b.action === 'replace',
            })),
          },
        }),
    };
    const out = await executeBindingsImport(
      { 'dry-run': false, 'replace-judge': true },
      'judges.json',
      d,
    );
    expect(out.stdout).toContain(
      'replace  ux_flow [workspace-wide]  (the stored binding is replaced)',
    );
    expect(out.stdout).toContain('differs  typecheck [workspace-wide]');
    expect(out.stdout).toContain('# Applied: 1 row(s) written.');

    // So the help names it, in the text and on the flag itself.
    const help = helpOf('import');
    expect(help.text).toMatch(
      /--replace-judge confirms that [^.]*UX flow check \(ux_flow\)[^.]* is replaced/,
    );
    expect(help.flag('replace-judge')).toContain('UX flow check');
  });
});

describe('gates bindings import', () => {
  it('applies by default: sends the file as chosen, without dry_run', async () => {
    const d = deps();
    const out = await executeBindingsImport(IMPORT, 'agv.json', d);
    expect(out.exitCode).toBe(0);
    expect(d.importConfig).toHaveBeenCalledOnce();
    expect(d.importConfig).toHaveBeenCalledWith(JSON.parse(AGV), false);
    expect(out.stdout).toContain('create   typecheck [workspace-wide]');
    expect(out.stdout).toContain(
      'update   lint [workspace-wide]  # off until clippy',
    );
    expect(out.stdout).toContain('# Applied: 2 row(s) written.');
  });

  it('--dry-run sends dry_run=true and says nothing was written', async () => {
    const d = deps();
    const out = await executeBindingsImport({ 'dry-run': true }, 'agv.json', d);
    expect(out.exitCode).toBe(0);
    expect(d.importConfig).toHaveBeenCalledWith(JSON.parse(AGV), true);
    expect(out.stdout).toContain('# Dry run: nothing written.');
  });

  // [issue:internal] Review R1 C12.
  it('without --replace-judge the request is unchanged: no replace_judge is sent', async () => {
    const d = deps();
    await executeBindingsImport(
      { 'dry-run': true, 'replace-judge': false },
      'agv.json',
      d,
    );
    expect(d.importConfig.mock.calls[0]).toEqual([JSON.parse(AGV), true]);
  });

  it('--replace-judge sends replace_judge and reports the replaced judge rows', async () => {
    const d = deps({
      importReply: (_file, dryRun) => ({
        status: 200,
        body: {
          dry_run: dryRun,
          definitions: [],
          bindings: [
            row('spec_conformance', 'replace', !dryRun, { stored_id: 'b-1' }),
            row('typecheck', 'exists', false),
          ],
        },
      }),
    });
    const out = await executeBindingsImport(
      { 'dry-run': true, 'replace-judge': true },
      'agv.json',
      d,
    );
    expect(out.exitCode).toBe(0);
    expect(d.importConfig).toHaveBeenCalledWith(JSON.parse(AGV), true, {
      replaceJudge: true,
    });
    expect(out.stdout).toContain(
      'replace  spec_conformance [workspace-wide]  (the stored binding is replaced)',
    );
  });

  // [issue:internal]
  it('--replace sends replace and reports every replaced row', async () => {
    const d = deps({
      importReply: (_file, dryRun) => ({
        status: 200,
        body: {
          dry_run: dryRun,
          definitions: [],
          bindings: [
            row('typecheck', 'replace', !dryRun, { stored_id: 'b-2' }),
          ],
        },
      }),
    });
    const out = await executeBindingsImport(
      { 'dry-run': true, replace: true },
      'agv.json',
      d,
    );
    expect(out.exitCode).toBe(0);
    expect(d.importConfig).toHaveBeenCalledWith(JSON.parse(AGV), true, {
      replace: true,
    });
    expect(out.stdout).toContain(
      'replace  typecheck [workspace-wide]  (the stored binding is replaced)',
    );
  });

  it('a file that is not JSON, or that the shared parser refuses, exits 2 and sends nothing', async () => {
    const d = deps({
      files: {
        'bad.json': '{ not json',
        'refused.json': JSON.stringify({
          bindings: [{ gate_key: 'lint', delete: true, config: {} }],
        }),
        'cmd.json': JSON.stringify({
          bindings: [
            {
              gate_key: 'typecheck',
              config: { cmd: { typecheck: 'rm -rf /' } },
            },
          ],
        }),
      },
    });
    for (const f of ['bad.json', 'refused.json', 'cmd.json', 'missing.json']) {
      const out = await executeBindingsImport(IMPORT, f, d);
      expect(out.exitCode, f).toBe(2);
    }
    expect(
      (await executeBindingsImport(IMPORT, 'refused.json', d)).stderr,
    ).toMatch(/nothing sent: .*remove "config"/);
    expect(d.importConfig).not.toHaveBeenCalled();
  });

  it('a differs row exits 1 and is reported as not applied', async () => {
    const d = deps({
      importReply: () => ({
        status: 200,
        body: {
          dry_run: false,
          definitions: [],
          bindings: [
            row('typecheck', 'differs', false, { stored_id: 'b-1' }),
            row('lint', 'exists', false),
          ],
        },
      }),
    });
    const out = await executeBindingsImport(IMPORT, 'agv.json', d);
    expect(out.exitCode).toBe(1);
    expect(out.stdout).toContain(
      'differs  typecheck [workspace-wide]  (NOT applied: the stored row differs)',
    );
    expect(out.stderr).toContain('1 row(s) differ');
  });

  it('a 403 prints the server message and exits 1', async () => {
    const message =
      'Importing the workspace gate configuration reads or writes the commands every gate in the workspace runs, so it requires the gate-impl capability (Owner or Admin). Ask an admin.';
    const d = deps({
      importReply: () => ({ status: 403, body: { statusCode: 403, message } }),
    });
    const out = await executeBindingsImport(IMPORT, 'agv.json', d);
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toContain(message);
  });

  it('a second run writes nothing: every row exists, delete rows absent, exit 0', async () => {
    const d = deps({
      importReply: (_f, dryRun) => ({
        status: 200,
        body: {
          dry_run: dryRun,
          definitions: [{ key: 'custom', action: 'exists', applied: false }],
          bindings: [
            row('typecheck', 'exists', false),
            row('security', 'absent', false),
          ],
        },
      }),
    });
    const out = await executeBindingsImport(IMPORT, 'agv.json', d);
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toContain('# Applied: 0 row(s) written.');
    expect(out.stdout).toContain('absent   security');
  });

  it('--repo-root: a missing lane file exits 1 before anything is sent', async () => {
    const d = deps({ present: ['scripts/tomdb_preflight.sh'] });
    const out = await executeBindingsImport(
      { ...IMPORT, 'repo-root': '/agv' },
      'agv.json',
      d,
    );
    expect(out.exitCode).toBe(1);
    expect(out.stdout).toContain('present  scripts/tomdb_preflight.sh');
    expect(out.stdout).toContain('MISSING  tests/architecture_guards.rs');
    expect(d.importConfig).not.toHaveBeenCalled();
  });

  it('a request that never answered says an import may have applied', async () => {
    const d = deps();
    d.importConfig.mockRejectedValueOnce(new Error('socket hang up'));
    const out = await executeBindingsImport(IMPORT, 'agv.json', d);
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toContain('may or may not have been applied');
  });
});

describe('gates bindings export', () => {
  const body = {
    definitions: [],
    bindings: [{ gate_key: 'lint', enabled: false, config: {} }],
  };

  it('prints the file on stdout', async () => {
    const out = await executeBindingsExport(
      {},
      deps({ exportReply: { status: 200, body } }),
    );
    expect(out.exitCode).toBe(0);
    expect(JSON.parse(out.stdout)).toEqual(body);
  });

  it('--out writes the file and reports the counts on stderr', async () => {
    const d = deps({ exportReply: { status: 200, body } });
    const out = await executeBindingsExport({ out: 'gates.json' }, d);
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toBe('');
    expect(d.writeFile).toHaveBeenCalledWith(
      'gates.json',
      `${JSON.stringify(body, null, 2)}\n`,
    );
    expect(out.stderr).toContain('1 binding(s), 0 definition(s)');
  });

  it('a 403 prints the server message and exits 1', async () => {
    const out = await executeBindingsExport(
      {},
      deps({
        exportReply: {
          status: 403,
          body: {
            message: 'requires the gate-impl capability (Owner or Admin)',
          },
        },
      }),
    );
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toContain('Owner or Admin');
  });
});

// [issue:internal] One binding from the command line, through the import.
describe('gates bindings add / set', () => {
  const TC = '{"cmd":{"typecheck":"yarn typecheck"}}';
  const SET = { 'dry-run': false } as const;
  /** A reply with one row at the tier of the binding sent. */
  const replyWith =
    (action: string, extra: object = {}) =>
    (file: unknown, dryRun: boolean): BindingsReply => {
      const sent = (
        file as {
          bindings: Array<{
            gate_key: string;
            repo_key?: string;
            path_prefix?: string;
          }>;
        }
      ).bindings[0]!;
      return {
        status: 200,
        body: {
          dry_run: dryRun,
          definitions: [],
          bindings: [
            row(sent.gate_key, action, !dryRun && action !== 'differs', {
              repo_key: sent.repo_key ?? null,
              path_prefix: sent.path_prefix ?? null,
              ...extra,
            }),
          ],
        },
      };
    };

  it('add creates: a one-entry payload, no replace sent', async () => {
    const d = deps({ importReply: replyWith('create') });
    const out = await executeBindingsSet('add', SET, 'typecheck', TC, d);
    expect(out.exitCode).toBe(0);
    expect(d.importConfig.mock.calls[0]).toEqual([
      {
        bindings: [
          {
            gate_key: 'typecheck',
            enabled: true,
            config: { cmd: { typecheck: 'yarn typecheck' } },
          },
        ],
      },
      false,
    ]);
    expect(out.stdout).toContain('create   typecheck [workspace-wide]');
    expect(out.stdout).toContain('# Applied: 1 row(s) written.');
  });

  // [issue:internal] found rehearsing the gate-files demo video.
  it('set warns when a test command has no {test_file}, and still sends it', async () => {
    const d = deps({ importReply: replyWith('create') });
    const out = await executeBindingsSet(
      'set',
      SET,
      'unit_test_pass',
      '{"cmd":{"test":{"unit":"npx vitest run"}}}',
      d,
    );
    expect(out.exitCode).toBe(0);
    expect(d.importConfig).toHaveBeenCalledTimes(1);
    expect(out.stderr).toContain('cmd.test.unit has no {test_file}');
  });

  it('a test command with {test_file} gets no warning', async () => {
    const d = deps({ importReply: replyWith('create') });
    const out = await executeBindingsSet(
      'set',
      SET,
      'unit_test_pass',
      '{"cmd":{"test":{"unit":"npx vitest run {test_file}"}}}',
      d,
    );
    expect(out.stderr).not.toContain('{test_file}');
  });

  it.each([
    [{ cmd: { test: { unit: 'yarn test' } } }, ['cmd.test.unit']],
    [
      {
        cmd: {
          test: { e2e: { 'apps/': 'yarn e2e {test_file}', '': 'yarn e2e' } },
        },
      },
      ['cmd.test.e2e'],
    ],
    [{ cmd: { test: { unit: { argv: ['vitest', 'run'] } } } }, []],
    [{ cmd: { typecheck: 'yarn typecheck' } }, []],
  ])('testSlotsMissingTestFile(%j) is %j', (config, expected) => {
    expect(testSlotsMissingTestFile(config)).toEqual(expected);
  });

  it('add refuses a stored row that differs: exit 1, pointing at set', async () => {
    const d = deps({ importReply: replyWith('differs', { stored_id: 'b-1' }) });
    const out = await executeBindingsSet('add', SET, 'typecheck', TC, d);
    expect(out.exitCode).toBe(1);
    expect(out.stdout).toContain('differs  typecheck [workspace-wide]');
    expect(out.stderr).toContain(
      'already bound differently; use `levr gates bindings set` to replace it',
    );
  });

  // [issue:internal] review internal: a replace says what changed (the
  // switch, the config keys) and never prints a config value: a command
  // can carry a credential, and this output lands in CI logs.
  it('set sends replace and summarises what changed, printing no config value', async () => {
    const d = deps({
      importReply: replyWith('replace', {
        stored_id: 'b-1',
        repo_key: 'web',
        path_prefix: 'apps/web',
        previous: {
          enabled: false,
          config: {
            cmd: {
              typecheck: 'DATABASE_URL=postgres://u:secret@db tsc',
              lint: 'x',
            },
            judge: 'codex',
          },
        },
      }),
    });
    const out = await executeBindingsSet(
      'set',
      { 'dry-run': false, 'repo-key': 'web', 'path-prefix': 'apps/web' },
      'typecheck',
      '{"cmd":{"typecheck":"yarn typecheck","e2e":"yarn e2e"},"judge":"codex"}',
      d,
    );
    expect(out.exitCode).toBe(0);
    expect(d.importConfig.mock.calls[0]).toEqual([
      {
        bindings: [
          {
            gate_key: 'typecheck',
            repo_key: 'web',
            path_prefix: 'apps/web',
            enabled: true,
            config: {
              cmd: { typecheck: 'yarn typecheck', e2e: 'yarn e2e' },
              judge: 'codex',
            },
          },
        ],
      },
      false,
      { replace: true },
    ]);
    const lines = out.stdout.split('\n');
    const at = lines.indexOf(
      'replace  typecheck [web:apps/web]  (the stored binding is replaced)',
    );
    expect(at).toBeGreaterThanOrEqual(0);
    expect(lines.slice(at + 1, at + 3)).toEqual([
      '           enabled: was false, now true',
      '           config: changed cmd.typecheck; added cmd.e2e; removed cmd.lint',
    ]);
    expect(out.stdout).not.toContain('secret');
    expect(out.stdout).not.toContain('yarn typecheck');
  });

  it('a replace that changes only the switch says the config is unchanged', async () => {
    const d = deps({
      importReply: replyWith('replace', {
        previous: { enabled: true, config: {} },
      }),
    });
    const out = await executeBindingsSet(
      'set',
      { 'dry-run': false, disable: true },
      'typecheck',
      undefined,
      d,
    );
    expect(out.stdout).toContain(
      '           enabled: was true, now false\n           config: unchanged\n',
    );
  });

  // [issue:internal] review internal: each replaced row is described from
  // the file entry at its own tier, whatever order the reply lists rows in.
  it('import --replace pairs each replaced row with its own entry, not by position', async () => {
    const file = {
      bindings: [
        { gate_key: 'typecheck', config: { cmd: { typecheck: 'tsc' } } },
        {
          gate_key: 'lint',
          repo_key: 'web',
          config: { cmd: { lint: 'yarn lint' } },
        },
        { gate_key: 'lint', config: { cmd: { lint: 'npx biome check' } } },
      ],
    };
    const d = deps({
      files: { 'three.json': JSON.stringify(file) },
      importReply: (_f, dryRun) => ({
        status: 200,
        body: {
          dry_run: dryRun,
          definitions: [],
          // Reordered: the web lint row (file entry 2) comes last.
          bindings: [
            row('lint', 'exists', false),
            row('typecheck', 'create', !dryRun),
            row('lint', 'replace', !dryRun, {
              repo_key: 'web',
              previous: { enabled: true, config: { impl: { lint: 'x' } } },
            }),
          ],
        },
      }),
    });
    const out = await executeBindingsImport(
      { 'dry-run': false, replace: true },
      'three.json',
      d,
    );
    expect(out.exitCode).toBe(0);
    const lines = out.stdout.split('\n');
    const at = lines.indexOf(
      'replace  lint [web]  (the stored binding is replaced)',
    );
    expect(lines[at + 1]).toBe(
      '           config: added cmd.lint; removed impl.lint',
    );
    // Only the replaced row is described.
    expect(lines.filter((l) => l.includes('config:'))).toHaveLength(1);
  });

  // [issue:internal] review internal: server text in the import output is
  // printed with control and bidi characters escaped.
  it('import, add and set print server text with control characters escaped', async () => {
    const evil = 'x\u001b[2K‮y';
    const shown = 'x\\u001b[2K\\u202ey';
    const d = deps({
      files: {
        'one.json': JSON.stringify({
          bindings: [
            { gate_key: 'typecheck', config: { cmd: { typecheck: 'tsc' } } },
          ],
        }),
      },
      importReply: (_f, dryRun) => ({
        status: 200,
        body: {
          dry_run: dryRun,
          definitions: [{ key: evil, action: 'create', applied: true }],
          bindings: [
            row(evil, 'create', true, {
              repo_key: evil,
              note: evil,
            }),
          ],
        },
      }),
    });
    const out = await executeBindingsImport(IMPORT, 'one.json', d);
    expect(out.stdout).not.toContain('\u001b');
    expect(out.stdout).not.toContain('‮');
    expect(out.stdout).toContain(`create   definition ${shown}`);
    expect(out.stdout).toContain(`create   ${shown} [${shown}]  # ${shown}`);

    const added = await executeBindingsSet(
      'add',
      SET,
      'typecheck',
      TC,
      deps({ importReply: replyWith('create', { note: evil }) }),
    );
    expect(added.stdout).not.toContain('\u001b');
    expect(added.stdout).toContain(
      `create   typecheck [workspace-wide]  # ${shown}`,
    );

    const refused = deps({
      importReply: () => ({
        status: 403,
        body: { message: `no\u001b[31m${evil}` },
      }),
    });
    const err = await executeBindingsSet('set', SET, 'typecheck', TC, refused);
    expect(err.exitCode).toBe(1);
    expect(err.stderr).not.toContain('\u001b');
    expect(err.stderr).toContain(`no\\u001b[31m${shown}`);
  });

  it('--disable without a config sends enabled false and an empty config', async () => {
    const d = deps({ importReply: replyWith('create') });
    const out = await executeBindingsSet(
      'set',
      { 'dry-run': false, disable: true },
      'secret_scan',
      undefined,
      d,
    );
    expect(out.exitCode).toBe(0);
    expect(d.importConfig.mock.calls[0]![0]).toEqual({
      bindings: [{ gate_key: 'secret_scan', enabled: false, config: {} }],
    });
  });

  it('--dry-run sends dry_run and says nothing was written', async () => {
    const d = deps({ importReply: replyWith('replace') });
    const out = await executeBindingsSet(
      'set',
      { 'dry-run': true },
      'typecheck',
      TC,
      d,
    );
    expect(out.exitCode).toBe(0);
    expect(d.importConfig.mock.calls[0]!.slice(1)).toEqual([
      true,
      { replace: true },
    ]);
    expect(out.stdout).toContain('# Dry run: nothing written.');
  });

  it.each([
    ['invalid JSON', 'typecheck', '{cmd:', {}, /not valid JSON/],
    ['a non-object', 'typecheck', '["a"]', {}, /must be a JSON object/],
    ['a number', 'typecheck', '42', {}, /must be a JSON object/],
    ['no config without --disable', 'typecheck', undefined, {}, /--disable/],
    [
      '--path-prefix without --repo-key',
      'typecheck',
      TC,
      { 'path-prefix': 'apps/web' },
      /--path-prefix needs --repo-key/,
    ],
    [
      'a flat dotted key',
      'unit_test_pass',
      '{"cmd.test.unit":"yarn test"}',
      {},
      /flat form/,
    ],
  ] as const)(
    'refuses %s: exit 2, nothing sent',
    async (_name, gateKey, config, extra, message) => {
      for (const mode of ['add', 'set'] as const) {
        const d = deps();
        const out = await executeBindingsSet(
          mode,
          { 'dry-run': false, ...extra },
          gateKey,
          config,
          d,
        );
        expect(out.exitCode).toBe(2);
        expect(out.stderr).toMatch(message);
        expect(out.stderr).toContain('nothing sent');
        expect(d.importConfig).not.toHaveBeenCalled();
      }
    },
  );
});

// [issue:internal] After the row lines: which deployed gates the import
// made runnable (`now_configured`) or stopped (`no_longer_configured`).
describe('gates bindings: which gates can now run', () => {
  const UNIT = '{"cmd":{"test":{"unit":"yarn test {test_file}"}}}';
  const list = (
    issues: Array<[string, string[]]>,
    truncated = 0,
    total?: number,
  ) => ({
    total_gates: total ?? issues.reduce((n, [, g]) => n + g.length, 0),
    issues: issues.map(([identifier, names]) => ({
      issue_id: `id-${identifier}`,
      identifier,
      gates: names.map((name, i) => ({
        link_id: `${identifier}-${i}`,
        name,
        gate_key: 'unit_test_pass',
      })),
    })),
    issues_truncated: truncated,
  });
  const EMPTY = list([]);
  const replyWith =
    (now: object, gone: object = EMPTY, action = 'create') =>
    (_file: unknown, dryRun: boolean): BindingsReply => ({
      status: 200,
      body: {
        dry_run: dryRun,
        definitions: [],
        bindings: [row('unit_test_pass', action, !dryRun)],
        now_configured: now,
        no_longer_configured: gone,
      },
    });

  it('set: one gate can now run, with its issue and the command to run it', async () => {
    const d = deps({
      importReply: replyWith(
        list([['internal', ['Parser unit test file passes']]]),
      ),
    });
    const out = await executeBindingsSet(
      'set',
      { 'dry-run': false },
      'unit_test_pass',
      UNIT,
      d,
    );
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toContain(
      [
        '# Applied: 1 row(s) written.',
        '# 1 gate can now run (it was unconfigured):',
        '#   internal  Parser unit test file passes',
        '# Run it, one command per issue:',
        '#   levr gates run internal',
      ].join('\n'),
    );
  });

  it('add: several gates can now run, pluralised, one run command per issue', async () => {
    const d = deps({
      importReply: replyWith(
        list([
          ['internal', ['Parser test', 'Lexer test']],
          ['internal', ['Api test']],
        ]),
      ),
    });
    const out = await executeBindingsSet(
      'add',
      { 'dry-run': false },
      'unit_test_pass',
      UNIT,
      d,
    );
    expect(out.stdout).toContain(
      '# 3 gates can now run (they were unconfigured):',
    );
    expect(out.stdout).toContain(
      '#   internal   Parser test\n#   internal   Lexer test\n#   internal  Api test',
    );
    expect(out.stdout).toContain(
      '# Run them, one command per issue:\n#   levr gates run internal\n#   levr gates run internal',
    );
    expect(out.stdout).not.toContain('&&');
  });

  it('import: past the cap, the list says how many more issues can now run', async () => {
    const d = deps({
      importReply: () => ({
        status: 200,
        body: {
          dry_run: false,
          definitions: [],
          bindings: [row('typecheck', 'create', true)],
          now_configured: list([['internal', ['A']]], 5, 6),
          no_longer_configured: EMPTY,
        },
      }),
    });
    const out = await executeBindingsImport(
      { 'dry-run': false },
      'agv.json',
      d,
    );
    expect(out.stdout).toContain('# 6 gates can now run');
    expect(out.stdout).toContain('#   ... and 5 more issues');
    // [issue:internal] review internal: the run lines say what they leave out.
    expect(out.stdout).toContain(
      '#   levr gates run internal\n#   (and the 5 more issues not listed: `levr gates run <issue>` for each)',
    );
  });

  it('set --disable: gates that can no longer run are listed, and none can now run', async () => {
    const d = deps({
      importReply: replyWith(EMPTY, list([['internal', ['Parser test']]])),
    });
    const out = await executeBindingsSet(
      'set',
      { 'dry-run': false, disable: true },
      'unit_test_pass',
      undefined,
      d,
    );
    expect(out.stdout).toContain(
      '# 1 gate can no longer run (no binding supplies its command now):\n#   internal  Parser test',
    );
    expect(out.stdout).not.toContain('can now run');
    expect(out.stdout).not.toContain('Run it');
  });

  it('--dry-run: says which gates would be able to run, with no run command', async () => {
    const d = deps({
      importReply: replyWith(
        list([['internal', ['Parser test']]]),
        list([['internal', ['Old test']]]),
      ),
    });
    const out = await executeBindingsSet(
      'set',
      { 'dry-run': true },
      'unit_test_pass',
      UNIT,
      d,
    );
    expect(out.stdout).toContain(
      '# 1 gate would be able to run (it is unconfigured now):',
    );
    expect(out.stdout).toContain(
      '# 1 gate would no longer run (no binding would supply its command):',
    );
    expect(out.stdout).not.toContain('can now run');
    expect(out.stdout).not.toContain('levr gates run');
  });

  // Review F-018: a failed impact read must not look like "no gate affected".
  it('says the impact is unknown when the server could not work it out, on a write and a dry run', async () => {
    for (const dryRun of [false, true]) {
      const d = deps({
        importReply: (_f: unknown, dr: boolean): BindingsReply => ({
          status: 200,
          body: {
            dry_run: dr,
            definitions: [],
            bindings: [row('unit_test_pass', 'create', !dr)],
            impact_unavailable_reason: 'The read failed.',
          },
        }),
      });
      const out = await executeBindingsSet(
        'set',
        { 'dry-run': dryRun },
        'unit_test_pass',
        UNIT,
        d,
      );
      expect(out.exitCode).toBe(0);
      expect(out.stdout.trimEnd().split('\n').at(-1)).toBe(
        dryRun
          ? '# Could not tell which deployed gates this would make able to run, or stop: The read failed.'
          : '# Could not tell which deployed gates this made able to run, or stopped: The read failed.',
      );
    }
  });

  it('prints nothing extra when no gate can now run or stops', async () => {
    const d = deps({ importReply: replyWith(EMPTY, EMPTY) });
    const out = await executeBindingsSet(
      'set',
      { 'dry-run': false },
      'unit_test_pass',
      UNIT,
      d,
    );
    expect(out.stdout.trimEnd().split('\n').at(-1)).toBe(
      '# Applied: 1 row(s) written.',
    );
  });

  // [issue:internal] review internal: a server that predates the impact
  // lists sends neither them nor a reason; that is never "no gate affected".
  it('says the impact was not reported when the server sends no lists and no reason', async () => {
    for (const dryRun of [false, true]) {
      const d = deps({
        importReply: (_f: unknown, dr: boolean): BindingsReply => ({
          status: 200,
          body: {
            dry_run: dr,
            definitions: [],
            bindings: [row('unit_test_pass', 'create', !dr)],
          },
        }),
      });
      const out = await executeBindingsSet(
        'set',
        { 'dry-run': dryRun },
        'unit_test_pass',
        UNIT,
        d,
      );
      expect(out.exitCode).toBe(0);
      expect(out.stdout.trimEnd().split('\n').at(-1)).toBe(
        dryRun
          ? '# The server did not report which deployed gates this would make able to run, or stop.'
          : '# The server did not report which deployed gates this made able to run, or stopped.',
      );
    }
  });

  // [issue:internal] review internal: server text never reaches the
  // terminal with a control sequence in it.
  it('prints a gate name and an issue key with their control characters escaped', async () => {
    const d = deps({
      importReply: replyWith(list([['internal\u001b[2K', ['a\u001b[2Kb']]])),
    });
    const out = await executeBindingsSet(
      'set',
      { 'dry-run': false },
      'unit_test_pass',
      UNIT,
      d,
    );
    expect(out.stdout).not.toContain('\u001b');
    expect(out.stdout).toContain('a\\u001b[2Kb');
    expect(out.stdout).toContain('#   levr gates run internal\\u001b[2K');
  });
});

// [issue:internal] review round 4 (internal): add / set output and input.
describe('gates bindings add / set: round-4 review', () => {
  const SET = { 'dry-run': false } as const;
  const UNIT_NO_FILE = '{"cmd":{"test":{"unit":"npx vitest run"}}}';
  /** One reply row at the tier `add`/`set` sent (workspace-wide). */
  const reply =
    (gate_key: string, action: string, extra: object = {}) =>
    (_f: unknown, dryRun: boolean): BindingsReply => ({
      status: 200,
      body: {
        dry_run: dryRun,
        definitions: [],
        bindings: [
          row(
            gate_key,
            action,
            !dryRun && ['create', 'update', 'replace'].includes(action),
            extra,
          ),
        ],
      },
    });

  // internal: a 200 with no row for the binding is not a success.
  it.each([
    ['no bindings at all', { dry_run: false, definitions: [] }],
    ['an empty list', { dry_run: false, definitions: [], bindings: [] }],
    [
      'a row at another tier',
      {
        dry_run: false,
        definitions: [],
        bindings: [row('typecheck', 'create', true, { repo_key: 'web' })],
      },
    ],
    [
      'a row for another gate type',
      {
        dry_run: false,
        definitions: [],
        bindings: [row('lint', 'create', true)],
      },
    ],
    [
      'two rows',
      {
        dry_run: false,
        definitions: [],
        bindings: [
          row('typecheck', 'create', true),
          row('typecheck', 'create', true),
        ],
      },
    ],
  ])('a 200 reply with %s exits 1 for add and set', async (_name, body) => {
    for (const mode of ['add', 'set'] as const) {
      const out = await executeBindingsSet(
        mode,
        SET,
        'typecheck',
        '{"cmd":{"typecheck":"tsc"}}',
        deps({ importReply: () => ({ status: 200, body }) }),
      );
      expect(out.exitCode).toBe(1);
      expect(out.stderr).toContain(
        'the server reported no row for the binding',
      );
      expect(out.stdout).toBe('');
    }
  });

  // internal: the {test_file} warning only for a binding that was (or,
  // in a dry run, would be) written.
  it.each([
    ['a server refusal', () => ({ status: 403, body: { message: 'no' } })],
    ['a differs row (add)', reply('unit_test_pass', 'differs')],
    ['an exists row', reply('unit_test_pass', 'exists')],
  ])('no {test_file} warning after %s', async (_name, importReply) => {
    const out = await executeBindingsSet(
      'add',
      SET,
      'unit_test_pass',
      UNIT_NO_FILE,
      deps({ importReply }),
    );
    expect(out.stderr).not.toContain('{test_file}');
  });

  it('a failed request gets no {test_file} warning', async () => {
    const d = deps();
    d.importConfig.mockRejectedValueOnce(new Error('ECONNRESET'));
    const out = await executeBindingsSet(
      'set',
      SET,
      'unit_test_pass',
      UNIT_NO_FILE,
      d,
    );
    expect(out.exitCode).toBe(1);
    expect(out.stderr).not.toContain('{test_file}');
  });

  it('a dry run that would create the binding still warns', async () => {
    const out = await executeBindingsSet(
      'set',
      { 'dry-run': true },
      'unit_test_pass',
      UNIT_NO_FILE,
      deps({ importReply: reply('unit_test_pass', 'create') }),
    );
    expect(out.exitCode).toBe(0);
    expect(out.stderr).toContain('cmd.test.unit has no {test_file}');
  });

  // internal: the refusal names where the JSON broke, never its text.
  it('invalid config JSON is refused without echoing any of it', async () => {
    const secret = 'sk_live_abcdefghijklmnop'; // gitleaks:allow
    for (const bad of [
      `{"cmd":{"typecheck":"curl -H ${secret}" oops}}`,
      `{"cmd":{"typecheck":"${secret}`,
    ]) {
      const d = deps();
      const out = await executeBindingsSet('set', SET, 'typecheck', bad, d);
      expect(out.exitCode).toBe(2);
      expect(out.stderr).toMatch(/the config is not valid JSON/);
      expect(out.stderr).not.toContain('sk_live');
      expect(out.stderr).not.toContain('curl');
      expect(d.importConfig).not.toHaveBeenCalled();
    }
  });

  // PR #5036 review: a command the validator refuses is named by its slot and
  // reason only. The rendered command can hold a credential.
  it('a refused command never prints the command, so its credential stays out', async () => {
    const token = 'FAKE_TOKEN_abcdefghijklmnop'; // gitleaks:allow
    const config = JSON.stringify({
      cmd: {
        typecheck: `curl -H "Authorization: Bearer ${token}" https://x.test`, // gitleaks:allow
      },
    });
    for (const verb of ['add', 'set'] as const) {
      const d = deps();
      const out = await executeBindingsSet(verb, SET, 'typecheck', config, d);
      expect(out.exitCode).toBe(2);
      expect(out.stderr).toContain('slot cmd.typecheck');
      expect(out.stderr).toContain('disallowed binary "curl"');
      expect(out.stderr).not.toContain(token);
      expect(out.stderr).not.toContain('Authorization');
      expect(d.importConfig).not.toHaveBeenCalled();
    }
  });

  // internal: the config from a file or stdin instead of argv.
  describe('configTextFor (--config-file)', () => {
    const files: Record<string, string> = {
      'b.json': '{"cmd":{"lint":"yarn lint"}}',
      '-': '{"cmd":{"lint":"from stdin"}}',
    };
    const read = (f: string) => {
      if (!(f in files)) throw new Error(`ENOENT: no such file, open '${f}'`);
      return files[f]!;
    };

    it('without --config-file the argument is the config', () => {
      expect(configTextFor('set', '{"a":1}', {}, read)).toEqual({
        text: '{"a":1}',
      });
      expect(configTextFor('set', undefined, {}, read)).toEqual({
        text: undefined,
      });
    });

    it('reads the named file, and stdin for -', () => {
      expect(
        configTextFor('add', undefined, { 'config-file': 'b.json' }, read),
      ).toEqual({
        text: files['b.json'],
      });
      expect(
        configTextFor('set', undefined, { 'config-file': '-' }, read),
      ).toEqual({
        text: files['-'],
      });
    });

    it('the argument and --config-file together exit 2, nothing sent', () => {
      const out = configTextFor('set', '{}', { 'config-file': 'b.json' }, read);
      expect(out).toMatchObject({ exitCode: 2 });
      expect((out as { stderr: string }).stderr).toContain(
        'give the config once',
      );
    });

    it('a file that cannot be read exits 2, nothing sent', () => {
      const out = configTextFor(
        'set',
        undefined,
        { 'config-file': 'gone.json' },
        read,
      );
      expect(out).toMatchObject({ exitCode: 2 });
      expect((out as { stderr: string }).stderr).toContain(
        'cannot read the config from gone.json',
      );
    });

    it('the config read from a file is sent like the argument', async () => {
      const text = configTextFor(
        'set',
        undefined,
        { 'config-file': 'b.json' },
        read,
      ) as {
        text: string;
      };
      const d = deps({ importReply: reply('lint', 'create') });
      const out = await executeBindingsSet('set', SET, 'lint', text.text, d);
      expect(out.exitCode).toBe(0);
      expect(d.importConfig.mock.calls[0]![0]).toEqual({
        bindings: [
          {
            gate_key: 'lint',
            enabled: true,
            config: { cmd: { lint: 'yarn lint' } },
          },
        ],
      });
    });
  });

  // internal: an array leaf (an argv) is compared by value.
  it('a replace compares an argv array by value: equal is unchanged, different is changed', async () => {
    const argv = {
      cmd: {
        test: {
          unit: { cwd: '.', argv: ['yarn', 'vitest', 'run', '{test_file}'] },
        },
      },
    };
    const same = await executeBindingsSet(
      'set',
      { 'dry-run': false, disable: true },
      'unit_test_pass',
      JSON.stringify(argv),
      deps({
        importReply: reply('unit_test_pass', 'replace', {
          previous: { enabled: true, config: argv },
        }),
      }),
    );
    expect(same.stderr).toBe('');
    expect(same.stdout).toContain('           config: unchanged\n');
    const changed = await executeBindingsSet(
      'set',
      SET,
      'unit_test_pass',
      JSON.stringify(argv),
      deps({
        importReply: reply('unit_test_pass', 'replace', {
          previous: {
            enabled: true,
            config: {
              cmd: {
                test: {
                  unit: { cwd: '.', argv: ['npx', 'jest', '{test_file}'] },
                },
              },
            },
          },
        }),
      }),
    );
    expect(changed.stdout).toContain(
      '           config: changed cmd.test.unit.argv\n',
    );
    expect(changed.stdout).not.toContain('jest');
  });

  // internal: set --disable on a gate still off from the start is a
  // replace that changes nothing; it says the switch-off is recorded.
  it('a replace that changes nothing says the choice is recorded', async () => {
    const out = await executeBindingsSet(
      'set',
      { 'dry-run': false, disable: true },
      'secret_scan',
      undefined,
      deps({
        importReply: reply('secret_scan', 'replace', {
          previous: { enabled: false, config: {} },
        }),
      }),
    );
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toContain(
      'replace  secret_scan [workspace-wide]  (the stored binding is replaced)\n           unchanged; recorded as set on purpose',
    );
    expect(out.stdout).not.toContain('config:');
  });

  // internal: a replace row the file has no entry for prints its line and
  // no summary, and does not throw.
  it('import --replace: a replace row with no matching file entry prints no summary', async () => {
    const d = deps({
      files: {
        'one.json': JSON.stringify({
          bindings: [
            { gate_key: 'typecheck', config: { cmd: { typecheck: 'tsc' } } },
          ],
        }),
      },
      importReply: (_f, dryRun) => ({
        status: 200,
        body: {
          dry_run: dryRun,
          definitions: [],
          bindings: [
            row('typecheck', 'replace', !dryRun, {
              repo_key: 'other',
              previous: {
                enabled: true,
                config: { cmd: { typecheck: 'secret-cmd' } },
              },
            }),
          ],
        },
      }),
    });
    const out = await executeBindingsImport(
      { 'dry-run': false, replace: true },
      'one.json',
      d,
    );
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toContain(
      'replace  typecheck [other]  (the stored binding is replaced)',
    );
    expect(out.stdout).not.toContain('config:');
    expect(out.stdout).not.toContain('secret-cmd');
  });
});
