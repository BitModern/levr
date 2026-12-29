/**
 * [issue:internal] `levr gates setup` (plan internal D7), driven through
 * injected dependencies: git and ssh are stubs, PATH is a predicate, the
 * prompts are scripted, and every assertion is on what would reach the
 * server: which call, with which payload, with or without dry_run and
 * replace_judge.
 */
import { buildJudgeSetupPrompt, JUDGE_GATE_KEYS } from '@levr/shared';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { LocalContext } from '../../context.js';
import { canRunJudge } from './judgeHandler.js';
import { gatesSetupCommand } from './setup.js';
import {
  executeGatesSetup,
  gatesSetupStatus,
  OWNER_ADMIN_MESSAGE,
  type SetupDeps,
  type SetupFlags,
  type SetupPrompts,
  type SetupReply,
} from './setupHandler.js';

const ROOT = '/work/api';

interface Stored {
  gate_key: string;
  repo_key?: string;
  path_prefix?: string;
  enabled: boolean;
  config: Record<string, unknown>;
}

interface PayloadEntry {
  gate_key: string;
  repo_key?: string | null;
  enabled?: boolean;
  config?: Record<string, unknown>;
}

interface Payload {
  bindings: PayloadEntry[];
}

interface ImportCall {
  payload: Payload;
  dryRun: boolean;
  replaceJudge: boolean;
}

type Answer = string | string[] | boolean | null;

/**
 * Scripted prompts: each call takes the next answer for its kind. A prompt
 * with no scripted answer fails the test, so an unexpected question is seen.
 */
function scripted(answers: {
  select?: Answer[];
  multiselect?: Answer[];
  confirm?: Answer[];
  text?: Answer[];
}) {
  const queue = {
    select: [...(answers.select ?? [])],
    multiselect: [...(answers.multiselect ?? [])],
    confirm: [...(answers.confirm ?? [])],
    text: [...(answers.text ?? [])],
  };
  const take = (kind: keyof typeof queue, message: string) => {
    if (queue[kind].length === 0) {
      throw new Error(`unexpected ${kind} prompt: ${message}`);
    }
    return queue[kind].shift();
  };
  const prompts = {
    select: vi.fn((o: { message: string }) =>
      Promise.resolve(take('select', o.message) as string | null),
    ),
    multiselect: vi.fn((o: { message: string }) =>
      Promise.resolve(take('multiselect', o.message) as string[] | null),
    ),
    confirm: vi.fn((o: { message: string }) =>
      Promise.resolve(take('confirm', o.message) as boolean | null),
    ),
    text: vi.fn((o: { message: string }) =>
      Promise.resolve(take('text', o.message) as string | null),
    ),
  };
  return prompts as unknown as SetupPrompts & typeof prompts;
}

/** What the planner would say for each row, as the server does. */
function plan(
  payload: Payload,
  stored: Stored[],
  dryRun: boolean,
  replaceJudge: boolean,
) {
  return {
    dry_run: dryRun,
    definitions: [],
    bindings: payload.bindings.map((b) => {
      const row = stored.find(
        (s) =>
          s.gate_key === b.gate_key &&
          (s.repo_key ?? null) === (b.repo_key ?? null),
      );
      let action = 'create';
      if (row) {
        const same =
          JSON.stringify(row.config) === JSON.stringify(b.config ?? {}) &&
          row.enabled === (b.enabled !== false);
        action = same
          ? 'exists'
          : replaceJudge &&
              (JUDGE_GATE_KEYS as readonly string[]).includes(b.gate_key)
            ? 'replace'
            : 'differs';
      }
      return {
        gate_key: b.gate_key,
        repo_key: b.repo_key ?? null,
        path_prefix: null,
        action,
        applied: !dryRun && ['create', 'replace'].includes(action),
        // [issue:internal] the server names each gate type's technique.
        ...((JUDGE_GATE_KEYS as readonly string[]).includes(b.gate_key)
          ? { technique: 'semantic' }
          : {}),
      };
    }),
  };
}

interface Fixture {
  remote?: string | null;
  inRepo?: boolean;
  onPath?: string[];
  /** What `levr gates judge` can run; every program on PATH unless set. */
  runsJudge?: (bin: string) => boolean;
  files?: Record<string, string>;
  stored?: Stored[];
  /** The resolve reply; the second call (the read-back) reuses it unless set. */
  resolve?: SetupReply;
  resolveAgain?: SetupReply;
  create?: SetupReply;
  importReply?: (call: ImportCall) => SetupReply | undefined;
  /** What export returns AFTER the write; defaults to stored + written. */
  readBack?: (written: Payload) => Stored[];
  exportStatus?: number;
  prompts?: SetupPrompts;
  ssh?: (args: readonly string[]) => { code: number; stdout: string };
}

function fixture(f: Fixture = {}) {
  const stored = f.stored ?? [];
  const imports: ImportCall[] = [];
  let written: Payload | null = null;
  let resolveCalls = 0;
  const remote =
    f.remote === undefined ? 'git@github.com:acme/api.git' : f.remote;
  const git = vi.fn((args: readonly string[]) => {
    if (f.inRepo === false) {
      return { code: 128, stdout: '' };
    }
    if (args.join(' ') === 'rev-parse --show-toplevel') {
      return { code: 0, stdout: `${ROOT}\n` };
    }
    if (args.join(' ') === 'remote get-url origin') {
      return remote
        ? { code: 0, stdout: `${remote}\n` }
        : { code: 2, stdout: '' };
    }
    return { code: 1, stdout: '' };
  });
  const onPath = new Set(f.onPath ?? []);
  const files = f.files ?? {};
  const deps: SetupDeps = {
    cwd: ROOT,
    git,
    ssh: vi.fn(f.ssh ?? (() => ({ code: 255, stdout: '' }))),
    which: (bin) => onPath.has(bin),
    runsJudge: f.runsJudge ?? ((bin) => onPath.has(bin)),
    readFile: (p) => files[p] ?? null,
    prompts: f.prompts ?? scripted({}),
    resolveRemote: vi.fn(() => {
      resolveCalls += 1;
      const first = f.resolve ?? { status: 200, body: { repository: null } };
      return Promise.resolve(
        resolveCalls > 1 && f.resolveAgain ? f.resolveAgain : first,
      );
    }),
    createRepository: vi.fn(() =>
      Promise.resolve(f.create ?? { status: 201, body: {} }),
    ),
    exportConfig: vi.fn(() => {
      if (f.exportStatus && f.exportStatus !== 200) {
        return Promise.resolve({
          status: f.exportStatus,
          body: { message: 'Forbidden' },
        });
      }
      const bindings = written
        ? (f.readBack?.(written) ?? [
            ...stored.filter(
              (s) =>
                !written!.bindings.some(
                  (w) =>
                    w.gate_key === s.gate_key &&
                    (w.repo_key ?? null) === (s.repo_key ?? null),
                ),
            ),
            ...written.bindings.map((w) => ({
              gate_key: w.gate_key,
              ...(w.repo_key ? { repo_key: w.repo_key } : {}),
              enabled: w.enabled !== false,
              config: w.config ?? {},
            })),
          ])
        : stored;
      return Promise.resolve({
        status: 200,
        body: { definitions: [], bindings },
      });
    }),
    importConfig: vi.fn(
      (payload: unknown, opts: { dryRun: boolean; replaceJudge: boolean }) => {
        const call: ImportCall = {
          payload: payload as Payload,
          dryRun: opts.dryRun,
          replaceJudge: opts.replaceJudge,
        };
        imports.push(call);
        const custom = f.importReply?.(call);
        // A custom reply that accepts a write stores it too, so the
        // read-back sees it.
        if (!opts.dryRun && (!custom || custom.status === 200)) {
          written = call.payload;
        }
        if (custom) return Promise.resolve(custom);
        return Promise.resolve({
          status: 200,
          body: plan(call.payload, stored, opts.dryRun, opts.replaceJudge),
        });
      },
    ),
  };
  return { deps, imports, git };
}

const flags = (over: Partial<SetupFlags> = {}): SetupFlags => ({
  'dry-run': false,
  yes: false,
  ...over,
});

const judgeEntries = (p: Payload) =>
  p.bindings.filter((b) =>
    (JUDGE_GATE_KEYS as readonly string[]).includes(b.gate_key),
  );

describe('levr gates setup', () => {
  it('outside a git repo exits 2 with the cd message and calls nothing', async () => {
    const { deps } = fixture({ inRepo: false });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain('cd into one of your repos');
    expect(deps.exportConfig).not.toHaveBeenCalled();
    expect(deps.importConfig).not.toHaveBeenCalled();
  });

  it('offers AST pattern when ast-grep is on the PATH, unchecked, and writes its command with the repo language', async () => {
    const prompts = scripted({
      // Check AST pattern only; edit none. Create: no; apply: yes.
      multiselect: [['ast_pattern'], []],
      confirm: [false, true],
    });
    const { deps, imports } = fixture({
      files: { [`${ROOT}/go.mod`]: 'module x' },
      onPath: ['ast-grep', 'node'],
      prompts,
    });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode, out.stderr).toBe(0);
    const [ask] = prompts.multiselect.mock.calls[0]! as unknown as [
      {
        options: Array<{ value: string; label: string }>;
        initialValues?: unknown;
      },
    ];
    const ast = ask.options.find((o) => o.value === 'ast_pattern');
    expect(ast?.label).toContain('AST pattern (ast_pattern): ast-grep scan');
    expect(ask.initialValues).toEqual([]);
    const applied = imports.find((c) => !c.dryRun)!;
    const row = applied.payload.bindings.find(
      (b) => b.gate_key === 'ast_pattern',
    );
    const config = row?.config as
      | { cmd?: { ast_pattern?: string }; params?: unknown }
      | undefined;
    expect(config?.cmd?.ast_pattern).toMatch(
      /^ast-grep scan --inline-rules \{rule\}/,
    );
    expect(config?.params).toEqual({ ast_pattern: { language: 'Go' } });
  });

  it('without ast-grep, says AST pattern is not offered and how to install it', async () => {
    const prompts = scripted({ confirm: [false] });
    const { deps } = fixture({ onPath: ['node'], prompts });
    const out = await executeGatesSetup(flags({ 'dry-run': true }), deps);
    expect(out.stdout).toContain(
      'AST pattern: not offered, ast-grep is not installed',
    );
  });

  it('proposes the package.json scripts in a multiselect with nothing checked, and writes only the checked slot, nested', async () => {
    const prompts = scripted({
      // Check typecheck only; edit none. Create: no; apply: yes.
      multiselect: [['typecheck'], []],
      confirm: [false, true],
    });
    const { deps, imports } = fixture({
      files: {
        [`${ROOT}/package.json`]: JSON.stringify({
          scripts: { typecheck: 'tsc --noEmit', test: 'vitest run' },
        }),
      },
      prompts,
    });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode, out.stderr).toBe(0);
    expect(prompts.select).not.toHaveBeenCalled();

    // Exactly the two scripts are offered, and nothing is pre-selected.
    const [ask] = prompts.multiselect.mock.calls[0]! as unknown as [
      {
        options: Array<{ value: string; label: string }>;
        initialValues?: unknown;
        initialValue?: unknown;
        required?: unknown;
      },
    ];
    expect(ask.options.map((o) => o.value)).toEqual(['typecheck', 'test.unit']);
    expect(ask.options[0]!.label).toContain('npm run typecheck');
    expect(ask.options[1]!.label).toContain('npm run test');
    expect(ask.initialValues).toEqual([]);
    expect(ask).not.toHaveProperty('initialValue');
    expect(ask.required).toBe(false);

    const applied = imports.find((c) => !c.dryRun)!;
    expect(applied.payload.bindings).toEqual([
      {
        gate_key: 'typecheck',
        enabled: true,
        config: { cmd: { typecheck: 'npm run typecheck' } },
      },
    ]);
    // Never the flat dotted form.
    expect(JSON.stringify(applied.payload)).not.toContain('"cmd.typecheck"');
    // The unchecked slot is not in the payload at all.
    expect(JSON.stringify(applied.payload)).not.toContain('unit_test_pass');
  });

  it('detected slots: an immediate Enter (nothing checked) writes no slot', async () => {
    // Nothing checked; no edit question follows. Create: no.
    const prompts = scripted({ multiselect: [[]], confirm: [false] });
    const { deps } = fixture({
      onPath: [],
      files: {
        [`${ROOT}/package.json`]: JSON.stringify({
          scripts: { typecheck: 'tsc --noEmit', lint: 'eslint .' },
        }),
      },
      prompts,
    });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode, out.stderr).toBe(0);
    expect(prompts.multiselect).toHaveBeenCalledOnce();
    expect(out.stdout).toContain('Nothing to write');
    expect(deps.importConfig).not.toHaveBeenCalled();
  });

  it('detected slots: one checked slot is written, with a judge alongside', async () => {
    const prompts = scripted({
      // UX flow judge: none (internal); then the lint slot; edit none.
      multiselect: [[], ['lint'], []],
      confirm: [false, true],
    });
    const { deps, imports } = fixture({
      onPath: ['codex'],
      files: {
        [`${ROOT}/package.json`]: JSON.stringify({
          scripts: { typecheck: 'tsc --noEmit', lint: 'eslint .' },
        }),
      },
      prompts,
    });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode, out.stderr).toBe(0);
    const written = imports.find((c) => !c.dryRun)!.payload.bindings;
    expect(written.map((b) => b.gate_key)).toEqual([
      ...JUDGE_GATE_KEYS,
      'lint',
    ]);
    expect(written.at(-1)!.config).toEqual({ cmd: { lint: 'npm run lint' } });
  });

  it('a cancelled slot choice exits 130 with no bindings written', async () => {
    const prompts = scripted({ multiselect: [null], confirm: [false] });
    const { deps } = fixture({
      files: {
        [`${ROOT}/package.json`]: JSON.stringify({
          scripts: { lint: 'eslint .' },
        }),
      },
      prompts,
    });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode).toBe(130);
    expect(deps.importConfig).not.toHaveBeenCalled();
  });

  it('an edited slot writes the edited command', async () => {
    // Check typecheck; then explicitly choose to edit it, nothing pre-checked.
    const prompts = scripted({
      multiselect: [['typecheck'], ['typecheck']],
      text: ['npm run typecheck -- --pretty false'],
      confirm: [false, true],
    });
    const { deps, imports } = fixture({
      files: {
        [`${ROOT}/package.json`]: JSON.stringify({
          scripts: { typecheck: 'tsc --noEmit' },
        }),
      },
      prompts,
    });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode, out.stderr).toBe(0);
    const [, editAsk] = prompts.multiselect.mock.calls.map(
      ([o]) => o as unknown as { initialValues?: unknown; required?: unknown },
    );
    expect(editAsk!.initialValues).toEqual([]);
    expect(editAsk!.required).toBe(false);
    expect(imports.find((c) => !c.dryRun)!.payload.bindings[0]!.config).toEqual(
      { cmd: { typecheck: 'npm run typecheck -- --pretty false' } },
    );
  });

  it('one judge on PATH is used, and setup says so', async () => {
    // UX flow judge: none (internal). Create: no; apply: yes.
    const prompts = scripted({ multiselect: [[]], confirm: [false, true] });
    const { deps, imports } = fixture({ onPath: ['claude'], prompts });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode, out.stderr).toBe(0);
    expect(out.stdout).toContain('Judge: claude');
    expect(prompts.select).not.toHaveBeenCalled();
    const judges = judgeEntries(imports.find((c) => !c.dryRun)!.payload);
    expect(judges.map((b) => b.gate_key)).toEqual([...JUDGE_GATE_KEYS]);
    for (const b of judges) expect(b.config).toEqual({ judge: 'claude' });
  });

  it('two judges on PATH prompt with no default: a multiselect with nothing pre-selected', async () => {
    // Toggle codex, then Enter; UX flow judge: none. Create: no; apply: yes.
    const prompts = scripted({
      multiselect: [['codex'], []],
      confirm: [false, true],
    });
    const { deps, imports } = fixture({ onPath: ['codex', 'claude'], prompts });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode, out.stderr).toBe(0);
    expect(prompts.select).not.toHaveBeenCalled();
    const [ask] = prompts.multiselect.mock.calls[0]! as unknown as [
      {
        options: Array<{ value: string }>;
        initialValues?: unknown;
        initialValue?: unknown;
        required?: unknown;
      },
    ];
    // Every judge is listed, in the order found, and none is checked.
    expect(ask.options.map((o) => o.value)).toEqual(['codex', 'claude']);
    expect(ask.initialValues).toEqual([]);
    expect(ask).not.toHaveProperty('initialValue');
    expect(ask.required).toBe(false);
    const judges = judgeEntries(imports.find((c) => !c.dryRun)!.payload);
    expect(judges.map((b) => b.gate_key)).toEqual([...JUDGE_GATE_KEYS]);
    for (const b of judges) expect(b.config).toEqual({ judge: 'codex' });
  });

  it('several judges: an immediate Enter (nothing checked) writes no judge binding', async () => {
    // Enter with nothing toggled; UX flow judge: none. Then the lint slot:
    // use, so a payload is sent. Create: no; apply: yes.
    const prompts = scripted({
      multiselect: [[], [], ['lint'], []],
      confirm: [false, true],
    });
    const { deps, imports } = fixture({
      onPath: ['codex', 'claude'],
      files: {
        [`${ROOT}/package.json`]: JSON.stringify({
          scripts: { lint: 'eslint .' },
        }),
      },
      prompts,
    });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode, out.stderr).toBe(0);
    expect(out.stdout).toContain(
      buildJudgeSetupPrompt({ detected: ['codex', 'claude'] }),
    );
    expect(imports.length).toBeGreaterThan(0);
    for (const call of imports) {
      expect(judgeEntries(call.payload)).toEqual([]);
      expect(call.replaceJudge).toBe(false);
    }
  });

  // [issue:internal] D7.5 — the judge question and its result line.
  it('setup says semantic code checks', async () => {
    // Several judges, none toggled; UX flow judge: none; scope: workspace.
    const prompts = scripted({ multiselect: [[], []], confirm: [false] });
    const { deps } = fixture({ onPath: ['codex', 'claude'], prompts });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode, out.stderr).toBe(0);
    const question = prompts.multiselect.mock.calls[0]![0].message;
    expect(question).toContain('the semantic code checks should run');
    expect(out.stdout).toContain(
      'Judge: none chosen (the semantic code checks stay unconfigured)',
    );
    // The embedded setup prompt is @levr/shared's text, with its own spec.
    const own = out.stdout.replace(
      buildJudgeSetupPrompt({ detected: ['codex', 'claude'] }),
      '',
    );
    expect(`${question}\n${own}`).not.toMatch(/judge gate/i);
  });

  it('several judges: toggling one judge writes it', async () => {
    const prompts = scripted({
      // The code judge, then the UX flow judge: none.
      multiselect: [['claude'], []],
      confirm: [false, true],
    });
    const { deps, imports } = fixture({
      onPath: ['codex', 'claude', 'grok'],
      prompts,
    });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode, out.stderr).toBe(0);
    expect(out.stdout).toContain('Judge: claude (chosen)');
    for (const b of judgeEntries(imports.find((c) => !c.dryRun)!.payload)) {
      expect(b.config).toEqual({ judge: 'claude' });
    }
  });

  it('several judges: toggling two is refused and asked again', async () => {
    // Two checked: refused with a message, asked again; then one. Then the
    // UX flow judge: none.
    const prompts = scripted({
      multiselect: [['codex', 'claude'], ['claude'], []],
      confirm: [false, true],
    });
    const { deps, imports } = fixture({ onPath: ['codex', 'claude'], prompts });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode, out.stderr).toBe(0);
    // The code judge twice, then the UX flow judge once.
    expect(prompts.multiselect).toHaveBeenCalledTimes(3);
    expect(out.stdout).toContain('Choose one judge');
    for (const b of judgeEntries(imports.find((c) => !c.dryRun)!.payload)) {
      expect(b.config).toEqual({ judge: 'claude' });
    }
  });

  it('several judges: a cancelled choice exits 130 with no bindings written', async () => {
    const prompts = scripted({ multiselect: [null], confirm: [false] });
    const { deps } = fixture({ onPath: ['codex', 'claude'], prompts });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode).toBe(130);
    expect(out.stdout).toContain('Gate settings not written');
    expect(deps.importConfig).not.toHaveBeenCalled();
  });

  it('a cancel at the write question exits 130, the D9 wizard convention', async () => {
    // Create: no; UX flow judge: none; then cancel "Write these gate settings?".
    const prompts = scripted({ multiselect: [[]], confirm: [false, null] });
    const { deps, imports } = fixture({ onPath: ['codex'], prompts });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode).toBe(130);
    expect(imports.every((c) => c.dryRun)).toBe(true);
    expect(out.stdout).toContain('Cancelled. Gate settings not written.');
  });

  it('a cancel after adding the repository says only the bindings were not written', async () => {
    // Create the catalogue entry: yes; then cancel the scope question.
    const prompts = scripted({ confirm: [true, null] });
    const { deps } = fixture({
      onPath: ['codex'],
      create: { status: 201, body: { id: 'ref-9', repo_key: 'acme/api' } },
      prompts,
    });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode).toBe(130);
    expect(deps.createRepository).toHaveBeenCalledOnce();
    expect(out.stdout).toContain('Added the repository: acme/api');
    expect(out.stdout).toContain('Gate settings not written');
    expect(out.stdout).not.toContain('Nothing written');
    expect(deps.importConfig).not.toHaveBeenCalled();
  });

  it('streams the scope and the dry run before asking to write', async () => {
    const written: string[] = [];
    let seenAtWrite: string | null = null;
    const confirms = [false, true]; // create: no; write: yes
    const prompts: SetupPrompts = {
      select: () => Promise.reject(new Error('no select expected')),
      // Only the UX flow judge question (internal), answered "none".
      multiselect: <T extends string>(o: { message: string }) =>
        o.message.startsWith('UX flow checks')
          ? Promise.resolve([] as T[])
          : Promise.reject(new Error('no other multiselect expected')),
      text: () => Promise.reject(new Error('no text expected')),
      confirm: (o) => {
        if (o.message.startsWith('Write these gate settings')) {
          seenAtWrite = written.join('');
        }
        return Promise.resolve(confirms.shift() ?? null);
      },
    };
    const { deps } = fixture({ onPath: ['codex'], prompts });
    deps.write = (text) => written.push(text);
    deps.writeErr = (text) => written.push(text);
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode, out.stderr).toBe(0);
    expect(seenAtWrite).not.toBeNull();
    expect(seenAtWrite).toContain('Scope: workspace');
    expect(seenAtWrite).toContain('Judge: codex');
    expect(seenAtWrite).toContain('Dry run:');
    expect(seenAtWrite).toMatch(/create\s+spec_conformance/);
    // Streamed text is the whole output, in order, and nothing is lost.
    expect(written.join('')).toContain('Read back');
  });

  it('zero judges writes no judge binding', async () => {
    const prompts = scripted({
      multiselect: [['lint'], []],
      confirm: [false, true],
    });
    const { deps, imports } = fixture({
      onPath: [],
      files: {
        [`${ROOT}/package.json`]: JSON.stringify({
          scripts: { lint: 'eslint .' },
        }),
      },
      prompts,
    });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode, out.stderr).toBe(0);
    // The harness prompt is printed, exactly as the docs carry it.
    expect(out.stdout).toContain(buildJudgeSetupPrompt({ detected: [] }));
    // Every payload sent carries no judge root for any judge key.
    expect(imports.length).toBeGreaterThan(0);
    for (const call of imports) {
      expect(judgeEntries(call.payload)).toEqual([]);
      for (const b of call.payload.bindings) {
        expect(b.config ?? {}).not.toHaveProperty('judge');
      }
    }
  });

  it('a 403 from import prints the Owner/Admin message, not a stack trace', async () => {
    const prompts = scripted({ multiselect: [[]], confirm: [false] });
    const { deps } = fixture({
      onPath: ['codex'],
      prompts,
      importReply: () => ({ status: 403, body: { message: 'Forbidden' } }),
    });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toContain(OWNER_ADMIN_MESSAGE);
    expect(OWNER_ADMIN_MESSAGE).toContain(
      'Only workspace Owners/Admins can configure gates',
    );
    expect(out.stderr).not.toMatch(/\n\s+at /);
  });

  it('a 403 from export (a Member) prints the Owner/Admin message', async () => {
    const { deps } = fixture({ onPath: ['codex'], exportStatus: 403 });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toContain(OWNER_ADMIN_MESSAGE);
    expect(deps.importConfig).not.toHaveBeenCalled();
  });

  it('any other API failure prints the error and exits 1', async () => {
    const prompts = scripted({ multiselect: [[]], confirm: [false] });
    const { deps } = fixture({
      onPath: ['codex'],
      prompts,
      importReply: () => ({ status: 400, body: { message: 'row refused' } }),
    });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toContain('row refused');
  });

  it('--dry-run previews and writes nothing', async () => {
    const prompts = scripted({ multiselect: [[]], confirm: [false] });
    const { deps, imports } = fixture({ onPath: ['codex'], prompts });
    const out = await executeGatesSetup(flags({ 'dry-run': true }), deps);
    expect(out.exitCode, out.stderr).toBe(0);
    expect(imports.every((c) => c.dryRun)).toBe(true);
    expect(out.stdout).toContain('create');
    expect(out.stdout).toContain('Dry run');
  });

  // [issue:internal] setup writes through the same import, so it says
  // which deployed gates its write would make able to run.
  it('the preview says which gates would be able to run (can now run, on a dry run)', async () => {
    const prompts = scripted({ multiselect: [[]], confirm: [false] });
    const { deps } = fixture({
      onPath: ['codex'],
      prompts,
      importReply: (call) => ({
        status: 200,
        body: {
          ...plan(call.payload, [], call.dryRun, call.replaceJudge),
          now_configured: {
            total_gates: 1,
            issues: [
              {
                issue_id: 'i-2',
                identifier: 'internal',
                gates: [
                  {
                    link_id: 'l-1',
                    name: 'Spec conformance',
                    gate_key: 'spec_conformance',
                  },
                ],
              },
            ],
            issues_truncated: 0,
          },
          no_longer_configured: {
            total_gates: 0,
            issues: [],
            issues_truncated: 0,
          },
        },
      }),
    });
    const out = await executeGatesSetup(flags({ 'dry-run': true }), deps);
    expect(out.exitCode, out.stderr).toBe(0);
    expect(out.stdout).toContain(
      '# 1 gate would be able to run (it is unconfigured now):\n#   internal  Spec conformance',
    );
    expect(out.stdout).not.toContain('levr gates run');
  });

  // [issue:internal] review internal: after the write, setup says which
  // gates CAN now run, and how to run them.
  it('the applied write says which gates can now run, with the command to run them', async () => {
    const prompts = scripted({ multiselect: [[]], confirm: [false, true] });
    const nowConfigured = {
      total_gates: 1,
      issues: [
        {
          issue_id: 'i-2',
          identifier: 'internal',
          gates: [
            {
              link_id: 'l-1',
              name: 'Spec conformance',
              gate_key: 'spec_conformance',
            },
          ],
        },
      ],
      issues_truncated: 0,
    };
    const empty = { total_gates: 0, issues: [], issues_truncated: 0 };
    const { deps, imports } = fixture({
      onPath: ['codex'],
      prompts,
      importReply: (call) => ({
        status: 200,
        body: {
          ...plan(call.payload, [], call.dryRun, call.replaceJudge),
          // Only the write reports the gate: the line must come from it.
          now_configured: call.dryRun ? empty : nowConfigured,
          no_longer_configured: empty,
        },
      }),
    });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode, out.stderr).toBe(0);
    expect(imports.some((c) => !c.dryRun)).toBe(true);
    expect(out.stdout).toContain(
      [
        '# 1 gate can now run (it was unconfigured):',
        '#   internal  Spec conformance',
        '# Run it, one command per issue:',
        '#   levr gates run internal',
      ].join('\n'),
    );
    expect(out.stdout).not.toContain('would be able to run');
  });

  it("the preview names each row's technique and what it sets", async () => {
    const prompts = scripted({ multiselect: [[]], confirm: [false] });
    const { deps } = fixture({ onPath: ['codex'], prompts });
    const out = await executeGatesSetup(flags({ 'dry-run': true }), deps);
    expect(out.exitCode, out.stderr).toBe(0);
    expect(out.stdout).toMatch(
      /create\s+spec_conformance \(semantic\) \[workspace-wide\]\s+judge: codex/,
    );
  });

  it('confirmed judge replace: the dry run shows replace, the write replaces, the read-back shows judge: codex', async () => {
    const stored: Stored[] = JUDGE_GATE_KEYS.map((k) => ({
      gate_key: k,
      enabled: true,
      config: { judge: 'agy' },
    }));
    // Repo scope: no. Replace agy with codex: yes. UX flow judge: none.
    // Apply: yes.
    const prompts = scripted({
      multiselect: [[]],
      confirm: [false, true, true],
    });
    const { deps, imports } = fixture({ onPath: ['codex'], stored, prompts });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode, out.stderr).toBe(0);
    const replaceAsk = prompts.confirm.mock.calls[1]![0] as { message: string };
    expect(replaceAsk.message).toContain(
      'Replace the existing judge setting (agy) with codex?',
    );
    const preview = imports.find((c) => c.dryRun)!;
    expect(preview.replaceJudge).toBe(true);
    expect(out.stdout).toMatch(/replace\s+spec_conformance/);
    const applied = imports.find((c) => !c.dryRun)!;
    expect(applied.replaceJudge).toBe(true);
    expect(out.stdout).toContain('Read back');
    expect(out.stdout).toContain('judge: codex');
  });

  it('a declined judge replace sends no judge row and no replace_judge', async () => {
    const stored: Stored[] = JUDGE_GATE_KEYS.map((k) => ({
      gate_key: k,
      enabled: false,
      config: {},
    }));
    const prompts = scripted({
      multiselect: [[]],
      confirm: [false, false, true],
    });
    const { deps, imports } = fixture({ onPath: ['codex'], stored, prompts });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode, out.stderr).toBe(0);
    for (const call of imports) {
      expect(call.replaceJudge).toBe(false);
      expect(judgeEntries(call.payload)).toEqual([]);
    }
  });

  it('read-back mismatch exits 1 naming the slot', async () => {
    const prompts = scripted({
      multiselect: [['typecheck'], []],
      confirm: [false, true],
    });
    const { deps } = fixture({
      files: {
        [`${ROOT}/package.json`]: JSON.stringify({
          scripts: { typecheck: 'tsc --noEmit' },
        }),
      },
      prompts,
      readBack: () => [
        {
          gate_key: 'typecheck',
          enabled: true,
          config: { cmd: { typecheck: 'npm run something-else' } },
        },
      ],
    });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toContain('read-back mismatch');
    expect(out.stderr).toContain('typecheck');
  });

  it('repo-scoped writes use the repo_key the server returns', async () => {
    const prompts = scripted({ multiselect: [[]], confirm: [true] });
    const { deps, imports } = fixture({
      remote: 'git@github.com:Acme/API.git',
      onPath: ['codex'],
      resolve: {
        status: 200,
        body: {
          repository: {
            repository_ref_id: null,
            github_repository_id: 'gh-1',
            provider: 'github',
            host: null,
            name: 'acme/api',
            repo_key: 'acme/api',
          },
        },
      },
      // The workspace already has a repo-scoped binding for this repo.
      stored: [
        {
          gate_key: 'lint',
          repo_key: 'acme/api',
          enabled: false,
          config: {},
        },
      ],
      prompts,
    });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode, out.stderr).toBe(0);
    expect(out.stdout).toContain('Scope: repository acme/api');
    for (const b of imports.find((c) => !c.dryRun)!.payload.bindings) {
      expect(b.repo_key).toBe('acme/api');
    }
  });

  it('read-back fails when the key reaches no repository', async () => {
    const repository = {
      repository_ref_id: 'ref-1',
      github_repository_id: null,
      provider: 'other',
      host: 'github-work',
      name: 'acme/api',
      repo_key: 'github-work/acme/api',
    };
    // Repo scope: yes (opt in). UX flow judge: none. Apply: yes.
    const prompts = scripted({ multiselect: [[]], confirm: [true, true] });
    const { deps } = fixture({
      remote: 'https://github-work/acme/api.git',
      onPath: ['codex'],
      resolve: { status: 200, body: { repository } },
      resolveAgain: { status: 200, body: { repository: null } },
      prompts,
    });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode).toBe(1);
    expect(out.stderr).toContain('github-work/acme/api');
    expect(out.stderr).toContain('ssh alias');
  });

  it('an unknown remote offers to create a repository entry, asking the provider first', async () => {
    // Not an ssh remote, so no alias question. Provider: gitlab. Create: yes.
    // Repo scope: yes. Apply: yes.
    const prompts = scripted({
      select: ['gitlab'],
      multiselect: [[]],
      confirm: [true, true, true],
    });
    const { deps, imports } = fixture({
      remote: 'https://git.acme.dev/team/api.git',
      onPath: ['codex'],
      create: {
        status: 201,
        body: { id: 'ref-2', repo_key: 'git.acme.dev/team/api' },
      },
      resolveAgain: {
        status: 200,
        body: {
          repository: {
            repository_ref_id: 'ref-2',
            github_repository_id: null,
            provider: 'gitlab',
            host: 'git.acme.dev',
            name: 'team/api',
            repo_key: 'git.acme.dev/team/api',
          },
        },
      },
      prompts,
    });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode, out.stderr).toBe(0);
    expect(deps.createRepository).toHaveBeenCalledWith(
      'https://git.acme.dev/team/api.git',
      'gitlab',
    );
    for (const b of imports.find((c) => !c.dryRun)!.payload.bindings) {
      expect(b.repo_key).toBe('git.acme.dev/team/api');
    }
  });

  it('a 403 creating the repository entry prints the Owner/Admin message and continues at workspace tier', async () => {
    const prompts = scripted({ multiselect: [[]], confirm: [true, true] });
    const { deps, imports } = fixture({
      remote: 'git@github.com:acme/api.git',
      onPath: ['codex'],
      create: { status: 403, body: { message: 'Forbidden' } },
      prompts,
    });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode, out.stderr).toBe(0);
    expect(out.stderr).toContain(OWNER_ADMIN_MESSAGE);
    expect(out.stdout).toContain('Scope: workspace');
    for (const b of imports.find((c) => !c.dryRun)!.payload.bindings) {
      expect(b.repo_key ?? null).toBeNull();
    }
  });

  it('--yes accepts only what was passed: --judge, and no detected slot', async () => {
    const { deps, imports } = fixture({
      onPath: ['codex', 'claude'],
      files: {
        [`${ROOT}/package.json`]: JSON.stringify({
          scripts: { typecheck: 'tsc --noEmit' },
        }),
      },
    });
    const out = await executeGatesSetup(
      flags({ yes: true, judge: 'claude' }),
      deps,
    );
    expect(out.exitCode, out.stderr).toBe(0);
    const applied = imports.find((c) => !c.dryRun)!;
    // DEC-9909: claude reads images, so --judge also sets the UX flow judge.
    expect(applied.payload.bindings.map((b) => b.gate_key)).toEqual([
      ...JUDGE_GATE_KEYS,
      'ux_flow',
    ]);
    expect(
      applied.payload.bindings.find((b) => b.gate_key === 'ux_flow')?.config,
    ).toEqual({ judge: 'claude' });
    expect(out.stdout).toContain('npm run typecheck');
  });

  it('refuses a --judge that is not a preset id', async () => {
    const { deps } = fixture({ onPath: ['codex'] });
    const out = await executeGatesSetup(flags({ judge: 'Codex' }), deps);
    expect(out.exitCode).toBe(2);
    expect(deps.importConfig).not.toHaveBeenCalled();
  });

  // [issue:internal] D3.6 — the UX flow judge is its own question, and only
  // a judge that can read the recording's images or video is ever offered.
  it('never binds a UX flow judge that cannot read images', async () => {
    // agy and grok read neither images nor video. The code judge question
    // is asked (two judges); the UX flow one is NOT: scripted() fails on an
    // unexpected prompt. Create: no; apply: yes.
    const prompts = scripted({
      multiselect: [['agy']],
      confirm: [false, true],
    });
    const { deps, imports } = fixture({ onPath: ['agy', 'grok'], prompts });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode, out.stderr).toBe(0);
    expect(prompts.multiselect).toHaveBeenCalledOnce();
    expect(out.stdout).toContain(
      'No judge you have set up can read images or video, so UX flow checks will be reported as not configured',
    );
    expect(imports.length).toBeGreaterThan(0);
    for (const call of imports) {
      expect(call.payload.bindings.map((b) => b.gate_key)).not.toContain(
        'ux_flow',
      );
    }
    // The code-reading judge is still written.
    const judges = judgeEntries(imports.find((c) => !c.dryRun)!.payload);
    for (const b of judges) expect(b.config).toEqual({ judge: 'agy' });
  });

  it('offers only judges that read images or video for the UX flow judge, and binds the chosen one', async () => {
    // Code judge: agy. UX flow judge: codex, the only one that reads images.
    const prompts = scripted({
      multiselect: [['agy'], ['codex']],
      confirm: [false, true],
    });
    const { deps, imports } = fixture({ onPath: ['codex', 'agy'], prompts });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode, out.stderr).toBe(0);
    const [, uxAsk] = prompts.multiselect.mock.calls.map(
      ([o]) =>
        o as unknown as {
          message: string;
          options: Array<{ value: string }>;
          initialValues?: unknown;
        },
    );
    expect(uxAsk!.message).toContain('UX flow');
    expect(uxAsk!.options.map((o) => o.value)).toEqual(['codex']);
    expect(uxAsk!.initialValues).toEqual([]);
    const applied = imports.find((c) => !c.dryRun)!.payload.bindings;
    expect(applied.find((b) => b.gate_key === 'ux_flow')?.config).toEqual({
      judge: 'codex',
    });
    expect(out.stdout).toContain('UX flow judge: codex (chosen)');
    expect(out.stdout).not.toContain('cannot read images');
  });

  it('the UX flow judge: Enter with none checked binds nothing', async () => {
    const prompts = scripted({ multiselect: [[]], confirm: [false, true] });
    const { deps, imports } = fixture({ onPath: ['claude'], prompts });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode, out.stderr).toBe(0);
    for (const call of imports) {
      expect(call.payload.bindings.map((b) => b.gate_key)).not.toContain(
        'ux_flow',
      );
    }
  });

  it('a stored UX flow judge setting is kept, and the question is not asked', async () => {
    // No multiselect is scripted: a UX flow question would fail the test.
    const prompts = scripted({ confirm: [false, true] });
    const { deps, imports } = fixture({
      onPath: ['claude'],
      stored: [{ gate_key: 'ux_flow', enabled: false, config: {} }],
      prompts,
    });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode, out.stderr).toBe(0);
    expect(out.stdout).toContain(
      'UX flow judge: kept the existing setting (disabled).',
    );
    for (const call of imports) {
      expect(call.payload.bindings.map((b) => b.gate_key)).not.toContain(
        'ux_flow',
      );
    }
  });

  // [issue:internal] D6.7 DEC-9909 — setup sets the UX flow judge: under
  // --yes from --judge when that judge reads images or video, or from
  // --ux-flow-judge, which refuses a judge that reads neither.
  const uxFlowRows = (calls: ImportCall[]) =>
    calls.flatMap((c) =>
      c.payload.bindings.filter((b) => b.gate_key === 'ux_flow'),
    );

  it('with --yes the --judge choice also becomes the UX flow judge when it reads images or video', async () => {
    for (const judge of ['claude', 'codex']) {
      const { deps, imports } = fixture({ onPath: [judge] });
      const out = await executeGatesSetup(flags({ yes: true, judge }), deps);
      expect(out.exitCode, out.stderr).toBe(0);
      const applied = imports.find((c) => !c.dryRun);
      expect(applied, `${judge}: nothing written`).toBeDefined();
      expect(
        applied!.payload.bindings.find((b) => b.gate_key === 'ux_flow')?.config,
        `${judge}: the UX flow judge row`,
      ).toEqual({ judge });
      // The code-reading judge slots are still that judge.
      for (const b of judgeEntries(applied!.payload)) {
        expect(b.config).toEqual({ judge });
      }
      expect(out.stdout).toContain(
        `UX flow judge: ${judge} (from --judge; pass --ux-flow-judge to choose another)`,
      );
    }
  });

  it('with --yes a --judge that reads neither leaves the UX flow judge unset and says so', async () => {
    for (const judge of ['agy', 'grok']) {
      // claude, which can read the recording, is on PATH too: it is never
      // picked for the person.
      const { deps, imports } = fixture({ onPath: [judge, 'claude'] });
      const out = await executeGatesSetup(flags({ yes: true, judge }), deps);
      expect(out.exitCode, out.stderr).toBe(0);
      expect(imports.length, `${judge}: nothing sent`).toBeGreaterThan(0);
      expect(uxFlowRows(imports), judge).toEqual([]);
      expect(out.stdout).toContain(
        `UX flow judge: not written: ${judge} cannot read images or video. Pass --ux-flow-judge with one that can (codex, claude, gemini).`,
      );
    }
  });

  it('the --ux-flow-judge flag sets a different UX flow judge than --judge', async () => {
    const { deps, imports } = fixture({ onPath: ['codex', 'gemini'] });
    const out = await executeGatesSetup(
      flags({ yes: true, judge: 'codex', 'ux-flow-judge': 'gemini' }),
      deps,
    );
    expect(out.exitCode, out.stderr).toBe(0);
    const applied = imports.find((c) => !c.dryRun)!.payload;
    const judges = judgeEntries(applied);
    expect(judges.map((b) => b.gate_key)).toEqual([...JUDGE_GATE_KEYS]);
    for (const b of judges) expect(b.config).toEqual({ judge: 'codex' });
    expect(applied.bindings.filter((b) => b.gate_key === 'ux_flow')).toEqual([
      expect.objectContaining({ config: { judge: 'gemini' } }) as PayloadEntry,
    ]);
  });

  it('the --ux-flow-judge flag refuses a judge that reads neither and lists the ones that can', async () => {
    const { deps } = fixture({ onPath: ['codex', 'agy'] });
    const out = await executeGatesSetup(
      flags({ yes: true, judge: 'codex', 'ux-flow-judge': 'agy' }),
      deps,
    );
    expect(out.exitCode).toBe(2);
    expect(deps.importConfig).not.toHaveBeenCalled();
    expect(out.stderr).toContain(
      '--ux-flow-judge agy cannot read images or video. Judges that can: codex, claude, gemini.',
    );
  });

  it('warns when a UX flow judge named by a flag cannot run here', async () => {
    for (const named of [
      { judge: 'codex' },
      { judge: 'claude', 'ux-flow-judge': 'codex' },
    ]) {
      for (const runs of [false, true]) {
        const label = JSON.stringify([named, runs]);
        const { deps, imports } = fixture({
          onPath: ['codex', 'claude'],
          runsJudge: (bin) => runs || bin !== 'codex',
        });
        const out = await executeGatesSetup(
          flags({ yes: true, ...named }),
          deps,
        );
        expect(out.exitCode, out.stderr).toBe(0);
        // Written either way: another machine of the workspace may run it.
        const applied = imports.find((c) => !c.dryRun)!.payload;
        expect(
          applied.bindings.find((b) => b.gate_key === 'ux_flow')?.config,
          label,
        ).toEqual({ judge: 'codex' });
        expect(
          out.stdout.includes(
            'Warning: levr gates judge cannot run codex on this machine',
          ),
          label,
        ).toBe(!runs);
      }
    }
  });

  it('without --yes the --ux-flow-judge flag answers the UX flow question', async () => {
    // The code judge question is asked (two judges on PATH) and answered
    // codex. A second multiselect answer is scripted so that, if the UX flow
    // question were still asked, it would be answered codex and seen below.
    // Create: no; apply: yes.
    const prompts = scripted({
      multiselect: [['codex'], ['codex']],
      confirm: [false, true],
    });
    const { deps, imports } = fixture({
      onPath: ['codex', 'claude'],
      prompts,
    });
    const out = await executeGatesSetup(
      flags({ 'ux-flow-judge': 'claude' }),
      deps,
    );
    expect(out.exitCode, out.stderr).toBe(0);
    const asked = prompts.multiselect.mock.calls.map(
      ([o]) => (o as unknown as { message: string }).message,
    );
    expect(asked.filter((m) => m.includes('UX flow'))).toEqual([]);
    expect(prompts.multiselect).toHaveBeenCalledOnce();
    const applied = imports.find((c) => !c.dryRun)!.payload;
    expect(
      applied.bindings.find((b) => b.gate_key === 'ux_flow')?.config,
    ).toEqual({ judge: 'claude' });
  });

  it('the setup command declares the --ux-flow-judge flag', () => {
    const defs = gatesSetupCommand.parameters.flags as unknown as Record<
      string,
      { kind: string; optional?: boolean }
    >;
    expect(defs['ux-flow-judge']).toBeDefined();
    expect(defs['ux-flow-judge']).toMatchObject({
      kind: 'parsed',
      optional: true,
    });
  });

  it('nothing to write exits 0 and sends nothing', async () => {
    const prompts = scripted({ confirm: [false] });
    const { deps } = fixture({ onPath: [], prompts });
    const out = await executeGatesSetup(flags(), deps);
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toContain('Nothing to write');
    expect(deps.importConfig).not.toHaveBeenCalled();
  });
});

// [issue:internal] npm installs a judge on Windows as a script for other
// shells and a .cmd, and `levr gates judge` runs neither.
describe('a judge npm installed on Windows', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  let bin = '';

  const installOnWindows = () => {
    bin = mkdtempSync(join(tmpdir(), 'levr-setup-test-'));
    for (const file of ['codex', 'codex.CMD']) install(file);
    // Not the host's PATH, where a native judge may be installed: only git's
    // folder is kept, which the live status runs.
    const git = (process.env['PATH'] ?? '')
      .split(delimiter)
      .find((dir) =>
        ['git', 'git.exe'].some((name) => existsSync(join(dir, name))),
      );
    vi.stubEnv('PATH', [bin, ...(git ? [git] : [])].join(delimiter));
    vi.stubEnv('PATHEXT', '.EXE;.CMD');
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
  };
  const install = (file: string) =>
    writeFileSync(join(bin, file), '', { mode: 0o755 });

  afterEach(() => {
    Object.defineProperty(process, 'platform', platform);
    vi.unstubAllEnvs();
    vi.doUnmock('@levr-one/sdk');
    vi.doUnmock('../../auth/resolve-token.js');
    vi.doUnmock('../../workspace/resolve-workspace.js');
    vi.resetModules();
    rmSync(bin, { recursive: true, force: true });
  });

  it('is not offered as the UX flow judge until a native one is there', async () => {
    installOnWindows();
    const run = async (multiselect: string[][]) => {
      const prompts = scripted({ multiselect, confirm: [false, true] });
      const { deps, imports } = fixture({
        onPath: ['codex'],
        runsJudge: canRunJudge,
        prompts,
      });
      const out = await executeGatesSetup(flags(), deps);
      expect(out.exitCode, out.stderr).toBe(0);
      const applied = imports.find((c) => !c.dryRun)!.payload.bindings;
      return {
        stdout: out.stdout,
        uxFlow: applied.find((b) => b.gate_key === 'ux_flow')?.config,
      };
    };
    // No multiselect is scripted: a UX flow question would fail the test.
    const shims = await run([]);
    expect(shims.uxFlow).toBeUndefined();
    expect(shims.stdout).toContain('levr gates judge cannot run codex');
    install('codex.EXE');
    expect((await run([['codex']])).uxFlow).toEqual({ judge: 'codex' });
  });

  it('is not reported by the live status as a setting still to make', async () => {
    installOnWindows();
    vi.resetModules();
    const reply = (data: unknown) => () =>
      Promise.resolve({ ok: true, data, response: { status: 200 } });
    vi.doMock('@levr-one/sdk', async (original) => ({
      ...(await original<Record<string, unknown>>()),
      gateBindingTransferExportConfigV1: reply({ bindings: [] }),
      repositoryRefCatalogResolveByRemoteV1: reply({ repository: null }),
    }));
    vi.doMock('../../auth/resolve-token.js', () => ({
      resolveToken: () =>
        Promise.resolve({ token: 't', type: 'pat', source: 'env' }),
    }));
    vi.doMock('../../workspace/resolve-workspace.js', () => ({
      resolveWorkspaceFor: () => Promise.resolve(null),
    }));
    const { liveGatesSetupStatus } = await import('./setupHandler.js');
    const ctx = { process } as unknown as LocalContext;
    const shims = await liveGatesSetupStatus(ctx);
    expect(shims?.missing).toContain('judge');
    expect(shims?.missing).not.toContain('UX flow judge');
    install('codex.EXE');
    expect((await liveGatesSetupStatus(ctx))?.missing).toContain(
      'UX flow judge',
    );
  });
});

describe('gatesSetupStatus (internal: the wizard does not ask again)', () => {
  const pkg = {
    [`${ROOT}/package.json`]: JSON.stringify({
      scripts: { typecheck: 'tsc --noEmit', lint: 'eslint .' },
    }),
  };

  it('nothing missing when the judge and every detected slot have a setting here', async () => {
    const { deps } = fixture({
      files: pkg,
      stored: [
        {
          gate_key: 'spec_conformance',
          enabled: true,
          config: { judge: 'claude' },
        },
        {
          gate_key: 'typecheck',
          enabled: true,
          config: { cmd: { typecheck: 'x' } },
        },
        { gate_key: 'lint', enabled: true, config: { cmd: { lint: 'y' } } },
      ],
    });
    expect(await gatesSetupStatus(deps)).toEqual({
      missing: [],
      anyConfigured: true,
    });
  });

  it('names what is missing: a disabled placeholder and another repository do not count', async () => {
    const { deps } = fixture({
      files: pkg,
      onPath: ['ast-grep', 'node'],
      stored: [
        {
          gate_key: 'typecheck',
          enabled: true,
          config: { cmd: { typecheck: 'x' } },
        },
        { gate_key: 'lint', enabled: false, config: {} },
        {
          gate_key: 'spec_conformance',
          repo_key: 'other/repo',
          enabled: true,
          config: { judge: 'claude' },
        },
      ],
    });
    expect(await gatesSetupStatus(deps)).toEqual({
      missing: ['judge', 'Lint', 'AST pattern'],
      anyConfigured: true,
    });
  });

  // [issue:internal] D3.6 — the UX flow judge is its own setting.
  it('setup status reports an unbound UX flow judge', async () => {
    const codeJudge = {
      gate_key: 'spec_conformance',
      enabled: true,
      config: { judge: 'claude' },
    };
    // Only the UX flow judge is unbound, and a judge on PATH could fill it:
    // setup still has something to offer.
    const unbound = fixture({ onPath: ['claude'], stored: [codeJudge] });
    expect(await gatesSetupStatus(unbound.deps)).toEqual({
      missing: ['UX flow judge'],
      anyConfigured: true,
    });
    // Bound: nothing missing.
    const bound = fixture({
      onPath: ['claude'],
      stored: [
        codeJudge,
        { gate_key: 'ux_flow', enabled: true, config: { judge: 'claude' } },
      ],
    });
    expect(await gatesSetupStatus(bound.deps)).toEqual({
      missing: [],
      anyConfigured: true,
    });
    // Switched off on purpose: setup keeps that row and asks nothing, so the
    // wizard must not offer it again on every run.
    for (const repo_key of [undefined, 'acme/api']) {
      const off = fixture({
        onPath: ['claude'],
        resolve: {
          status: 200,
          body: {
            repository: {
              repository_ref_id: 'ref-1',
              github_repository_id: null,
              repo_key: 'acme/api',
            },
          },
        },
        stored: [
          codeJudge,
          { gate_key: 'ux_flow', repo_key, enabled: false, config: {} },
        ],
      });
      expect(await gatesSetupStatus(off.deps)).toEqual({
        missing: [],
        anyConfigured: true,
      });
    }
    // A row that is not for this repository says nothing about it.
    const elsewhere = fixture({
      onPath: ['claude'],
      stored: [
        codeJudge,
        {
          gate_key: 'ux_flow',
          repo_key: 'other/repo',
          enabled: false,
          config: {},
        },
      ],
    });
    expect((await gatesSetupStatus(elsewhere.deps))?.missing).toEqual([
      'UX flow judge',
    ]);
    // No judge here can read the recording: setup could not fill it, so it
    // is not reported (the wizard does not ask again on every run).
    const none = fixture({ onPath: ['agy', 'grok'], stored: [codeJudge] });
    expect(await gatesSetupStatus(none.deps)).toEqual({
      missing: [],
      anyConfigured: true,
    });
  });

  it('cannot tell (the read is refused): null, so the wizard asks as before', async () => {
    const { deps } = fixture({ files: pkg, exportStatus: 403 });
    expect(await gatesSetupStatus(deps)).toBeNull();
  });
});
