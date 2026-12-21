import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseGateFile } from '@levr/shared/gate-files';

const sdk = vi.hoisted(() => ({
  issueFindAllV1: vi.fn(),
  issueGateVerificationDeployGatesV1: vi.fn(),
  issueGateVerificationGateFileV1: vi.fn(),
  client: { setConfig: vi.fn(), getConfig: vi.fn(() => ({})) },
}));
vi.mock('@levr-one/sdk', () => sdk);
vi.mock('../../auth/resolve-token.js', () => ({
  resolveToken: vi.fn(() =>
    Promise.resolve({ type: 'pat', token: 't', source: 'env' }),
  ),
}));
vi.mock('../../utils/sdk-client.js', () => ({ configureClient: vi.fn() }));

import type { LocalContext } from '../../context.js';
import {
  addGateToFile,
  deployGateFiles,
  diffGateFile,
  editGateInFile,
  gatesDeployHandler,
  initGateFile,
  printGateFileSchema,
  pullGateFile,
  removeGateFromFile,
  renderGateFile,
  setGateFileIssue,
  validateGateFiles,
  type DeployFlags,
} from './gateFileHandler.js';

const REPO_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));
const LEGACY_FIXTURE = path.join(
  REPO_ROOT,
  'scripts/gates/__fixtures__/technique-table-plan.md',
);

const UUID_1 = '01a23e18-0000-7000-8000-000000000001';
const UUID_2 = '01a23e18-0000-7000-8000-000000000002';

function context() {
  const out: string[] = [];
  const err: string[] = [];
  const ctx = {
    process: {
      stdout: { write: (s: string) => out.push(s) },
      stderr: { write: (s: string) => err.push(s) },
      exitCode: undefined as number | undefined,
    },
    logger: {
      setVerbose: vi.fn(),
      error: vi.fn((m: string) => err.push(`error ${m}\n`)),
      info: vi.fn(),
      debug: vi.fn(),
      warning: vi.fn(),
      success: vi.fn(),
    },
  } as unknown as LocalContext & { process: { exitCode?: number } };
  return {
    ctx,
    stdout: () => out.join(''),
    stderr: () => err.join(''),
    all: () => out.join('') + err.join(''),
  };
}

function tempDir(): string {
  return mkdtempSync(path.join(tmpdir(), 'levr-gates-'));
}

const VALID = `# yaml-language-server: $schema=https://api.levr.one/v1/schemas/gate-file.v1.json
version: 1
issue: internal
gates:
  # the service gate
  - id: g01
    name: Service file created
    technique: presence
    type: file_exists
    params: { path: apps/x/x.service.ts }
`;

const DUPLICATE = `version: 1
issue: internal
gates:
  - id: g01
    name: Fine
    technique: presence
    type: file_exists
    params: { path: a.ts }
  - id: g01
    name: Duplicate id, otherwise valid
    technique: pattern
    type: file_contains
    params: { path: a.ts, keywords: [x] }
`;

function writeTemp(name: string, text: string, dir = tempDir()): string {
  const file = path.join(dir, name);
  writeFileSync(file, text);
  return file;
}

const DEPLOY_FLAGS: DeployFlags = {
  sync: false,
  'dry-run': false,
  'remove-all': false,
};

function committed(extra: Record<string, unknown> = {}) {
  return {
    data: {
      committed: true,
      tests_created: 1,
      tests_updated_in_place: 0,
      tests_unchanged: 0,
      links_created: 1,
      tests_by_deliverable: { 'internal': 1 },
      ...extra,
    },
    response: { status: 201 },
  };
}

function lookupByIdentifier(map: Record<string, string>) {
  sdk.issueFindAllV1.mockImplementation(
    (opts: { query: { 'filter.identifier': string[] } }) => {
      const ident = opts.query['filter.identifier'][0]?.replace('$eq:', '');
      const id = ident ? map[ident] : undefined;
      return Promise.resolve({
        data: { data: id ? [{ id }] : [] },
      });
    },
  );
}

function sentBody(call = 0): {
  gate_file: string[];
  dry_run?: boolean;
  sync_plan?: boolean;
  change_reason?: string;
  change_reason_code?: string;
  change_ref?: string;
  validate?: boolean;
  rename_reused?: boolean;
} {
  const args = sdk.issueGateVerificationDeployGatesV1.mock.calls[call] as [
    { body: never },
  ];
  return args[0].body;
}

beforeEach(() => {
  vi.clearAllMocks();
  sdk.issueGateVerificationDeployGatesV1.mockReset();
  sdk.issueGateVerificationGateFileV1.mockReset();
  sdk.issueFindAllV1.mockReset();
});

describe('levr gates init / set-issue (D5.2)', () => {
  it('init writes a v1 skeleton with the schema comment', () => {
    const dir = tempDir();
    const file = path.join(dir, 'D1.gates.yaml');
    const { ctx } = context();
    initGateFile.call(ctx, { issue: 'internal', deliverable: 'D1' }, file);
    expect(ctx.process.exitCode ?? 0).toBe(0);
    const text = readFileSync(file, 'utf8');
    expect(text).toMatch(/^# yaml-language-server: \$schema=https:\/\//);
    const parsed = parseGateFile(text);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.file.issue).toBe('internal');
      expect(parsed.file.deliverable).toBe('D1');
      expect(parsed.file.gates).toEqual([]);
    }
  });

  it('init refuses to overwrite an existing file (no flag overrides it)', () => {
    const file = writeTemp('D1.gates.yaml', 'mine\n');
    const { ctx, stderr } = context();
    initGateFile.call(ctx, {}, file);
    expect(ctx.process.exitCode).toBe(1);
    expect(readFileSync(file, 'utf8')).toBe('mine\n');
    expect(stderr()).toMatch(/already exists/);
  });

  it('set-issue stamps the issue and keeps comments', () => {
    const dir = tempDir();
    const a = writeTemp(
      'D1.gates.yaml',
      VALID.replace('issue: internal\n', ''),
      dir,
    );
    const b = writeTemp('D2.gates.yaml', VALID, dir);
    const { ctx } = context();
    setGateFileIssue.call(ctx, { issue: 'internal' }, a, b);
    expect(ctx.process.exitCode ?? 0).toBe(0);
    for (const f of [a, b]) {
      const text = readFileSync(f, 'utf8');
      expect(text).toContain('# the service gate');
      expect(text).toMatch(/^# yaml-language-server/);
      const parsed = parseGateFile(text);
      expect(parsed.ok && parsed.file.issue).toBe('internal');
      // The issue sits right after version.
      expect(text).toMatch(/version: 1\nissue: internal\n/);
    }
  });

  it('set-issue refuses a malformed identifier and writes nothing', () => {
    const file = writeTemp('D1.gates.yaml', VALID);
    const { ctx } = context();
    setGateFileIssue.call(ctx, { issue: 'not an issue' }, file);
    expect(ctx.process.exitCode).toBe(1);
    expect(readFileSync(file, 'utf8')).toBe(VALID);
  });
});

describe('levr gates validate (D5.3)', () => {
  // Review F-009: the count in the ok line agrees with its noun.
  it('says "1 gate" for one gate and "N gates" for several', async () => {
    const dir = tempDir();
    const one = writeTemp('one.gates.yaml', VALID, dir);
    const two = writeTemp(
      'two.gates.yaml',
      `${VALID}  - id: g02
    name: Second file created
    technique: presence
    type: file_exists
    params: { path: apps/x/y.ts }
`,
      dir,
    );
    const { ctx, all } = context();
    await validateGateFiles.call(
      ctx,
      { online: false, 'require-techniques': false },
      one,
      two,
    );
    expect(ctx.process.exitCode ?? 0).toBe(0);
    expect(all()).toContain(`${one}: ok (1 gate)\n`);
    expect(all()).toContain(`${two}: ok (2 gates)\n`);
  });

  it('a valid file exits 0', async () => {
    const file = writeTemp('ok.gates.yaml', VALID);
    const { ctx } = context();
    await validateGateFiles.call(
      ctx,
      { online: false, 'require-techniques': false },
      file,
    );
    expect(ctx.process.exitCode ?? 0).toBe(0);
  });

  it('validate cites file:line:col for each error', async () => {
    const file = writeTemp('bad.gates.yaml', DUPLICATE);
    const { ctx, all } = context();
    await validateGateFiles.call(
      ctx,
      { online: false, 'require-techniques': false },
      file,
    );
    expect(ctx.process.exitCode).toBe(1);
    expect(all()).toMatch(
      new RegExp(`${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:9:\\d+ `),
    );
    expect(all()).toMatch(/:9:5 /);
  });

  it('validate exits 1 on any error, across several files', async () => {
    const dir = tempDir();
    const ok = writeTemp('ok.gates.yaml', VALID, dir);
    const bad = writeTemp('bad.gates.yaml', DUPLICATE, dir);
    const { ctx } = context();
    await validateGateFiles.call(
      ctx,
      { online: false, 'require-techniques': false },
      ok,
      bad,
    );
    expect(ctx.process.exitCode).toBe(1);
  });

  it('min-gates and require-techniques floors are enforced', async () => {
    const file = writeTemp('ok.gates.yaml', VALID);
    const { ctx, all } = context();
    await validateGateFiles.call(
      ctx,
      { online: false, 'min-gates': 3, 'require-techniques': true },
      file,
    );
    expect(ctx.process.exitCode).toBe(1);
    expect(all()).toMatch(/3/);
    expect(all()).toMatch(/pattern/);
    expect(all()).not.toMatch(/semantic/);
  });

  it('require-techniques passes with no semantic gate (internal)', async () => {
    const gate = (
      id: string,
      technique: string,
      type: string,
      params: string,
    ) =>
      `  - id: ${id}\n    name: ${id}\n    technique: ${technique}\n    type: ${type}\n    params: ${params}\n`;
    const file = writeTemp(
      'four.gates.yaml',
      VALID +
        gate(
          'g02',
          'pattern',
          'file_contains',
          '{ path: a.ts, keywords: [x] }',
        ) +
        gate('g03', 'structure', 'shell', '{ command: "true" }') +
        gate('g04', 'execution', 'shell', '{ command: "true" }'),
    );
    const { ctx, all } = context();
    await validateGateFiles.call(
      ctx,
      { online: false, 'require-techniques': true },
      file,
    );
    expect(all()).not.toMatch(/semantic/);
    expect(ctx.process.exitCode ?? 0).toBe(0);
  });

  it('validate --online sends dry_run true to deployGates', async () => {
    const file = writeTemp('ok.gates.yaml', VALID);
    sdk.issueGateVerificationDeployGatesV1.mockResolvedValue({
      data: { committed: false, dry_run: true, tests_created: 1 },
      response: { status: 201 },
    });
    const { ctx } = context();
    await validateGateFiles.call(
      ctx,
      { online: true, 'require-techniques': false },
      file,
    );
    expect(sdk.issueGateVerificationDeployGatesV1).toHaveBeenCalledTimes(1);
    for (const call of sdk.issueGateVerificationDeployGatesV1.mock.calls) {
      const body = (call[0] as { body: { dry_run?: boolean } }).body;
      expect(body.dry_run).toBe(true);
    }
    expect(sentBody().gate_file).toEqual([VALID]);
    expect(ctx.process.exitCode ?? 0).toBe(0);
  });

  it('validate --online never calls the server when the file fails offline', async () => {
    const file = writeTemp('bad.gates.yaml', DUPLICATE);
    const { ctx } = context();
    await validateGateFiles.call(
      ctx,
      { online: true, 'require-techniques': false },
      file,
    );
    expect(sdk.issueGateVerificationDeployGatesV1).not.toHaveBeenCalled();
    expect(ctx.process.exitCode).toBe(1);
  });

  it('validate --online prints the server refusal and exits 1', async () => {
    const file = writeTemp('ok.gates.yaml', VALID);
    sdk.issueGateVerificationDeployGatesV1.mockResolvedValue({
      error: {
        statusCode: 400,
        message: ['gate_file[0] 6:5 unknown gate type'],
      },
      response: { status: 400 },
    });
    const { ctx, all } = context();
    await validateGateFiles.call(
      ctx,
      { online: true, 'require-techniques': false },
      file,
    );
    expect(ctx.process.exitCode).toBe(1);
    expect(all()).toContain('unknown gate type');
  });
});

describe('levr gates deploy (D5.4)', () => {
  it('gate file texts reach the SDK byte for byte', async () => {
    const odd = `# keep me\nversion:   1\nissue: internal   # trailing\n\ngates:\n  -   id: g01\n      name: Odd spacing\n      technique: presence\n      type: file_exists\n      params: {path: a.ts}\n`;
    const dir = tempDir();
    const a = writeTemp('a.gates.yaml', odd, dir);
    const b = writeTemp('b.gates.yaml', VALID.replace('internal', 'internal'), dir);
    sdk.issueGateVerificationDeployGatesV1.mockResolvedValue(committed());
    const { ctx } = context();
    await deployGateFiles.call(ctx, DEPLOY_FLAGS, [a, b]);
    expect(sentBody().gate_file).toEqual([
      readFileSync(a, 'utf8'),
      readFileSync(b, 'utf8'),
    ]);
    expect(sentBody().gate_file[0]).toBe(odd);
    expect(sentBody()).not.toHaveProperty('gates_by_issue');
    expect(ctx.process.exitCode).toBe(0);
  });

  it('deploy never prints the payload', async () => {
    const file = writeTemp('ok.gates.yaml', VALID);
    sdk.issueGateVerificationDeployGatesV1.mockResolvedValue(committed());
    const { ctx, all } = context();
    await deployGateFiles.call(ctx, DEPLOY_FLAGS, [file]);
    const printed = all();
    expect(printed).not.toContain('Service file created');
    expect(printed).not.toContain('apps/x/x.service.ts');
    expect(printed).not.toContain('gates_by_issue');
    expect(printed).not.toContain('gate_file');
    expect(printed).not.toContain(VALID);
  });

  it('deploy prints counts, warnings, refusals and validation commands', async () => {
    const file = writeTemp('ok.gates.yaml', VALID);
    sdk.issueGateVerificationDeployGatesV1.mockResolvedValue(
      committed({
        tests_created: 3,
        validation_warnings: [
          {
            deliverable: 'internal',
            test_name: 'Wc gate',
            step_type: 'shell',
            expected: 'exit 0',
            actual: 'exit 1',
            command: 'false',
          },
        ],
        skipped_rows: [
          {
            deliverable: 'internal',
            test_name: 'Needs browser',
            gate_type: 'e2e',
            reason: 'capability_absent',
            detail: 'no browser capability',
            remedies: [],
          },
        ],
      }),
    );
    const { ctx, all } = context();
    await deployGateFiles.call(ctx, DEPLOY_FLAGS, [file]);
    const printed = all();
    expect(printed).toMatch(/created 3/);
    expect(printed).toMatch(/warning.*Wc gate/);
    expect(printed).toMatch(/refused.*Needs browser.*capability_absent/);
  });

  it('a required/advisory flip is printed as a policy change, not as unchanged', async () => {
    const file = writeTemp('ok.gates.yaml', VALID);
    sdk.issueGateVerificationDeployGatesV1.mockResolvedValue(
      committed({
        tests_unchanged: 3,
        policies_changed: [
          {
            deliverable: 'internal',
            gate: 'No TODO markers',
            from: 'advisory',
            to: 'required',
            advisory_reason: null,
          },
        ],
      }),
    );
    const { ctx, all } = context();
    await deployGateFiles.call(ctx, DEPLOY_FLAGS, [file]);
    const printed = all();
    expect(printed).toMatch(/policy changed 1,/);
    expect(printed).toMatch(
      /policy changed No TODO markers \(internal\): advisory -> required/,
    );
  });

  it('an unconfigured gate prints how to configure it and where to read more', async () => {
    const file = writeTemp('ok.gates.yaml', VALID);
    sdk.issueGateVerificationDeployGatesV1.mockResolvedValue(
      committed({
        unconfigured_rows: [
          {
            deliverable: 'internal',
            test_name: 'Unit tests',
            warning: 'Gate deployed, but cannot run.',
            remedy: {
              gate_key: 'unit_test_pass',
              repo_key: null,
              binding_state: 'none',
              has_placeholders: true,
              configure: {
                args: {
                  gate_key: 'unit_test_pass',
                  config: { cmd: { test: { unit: '<command to run>' } } },
                },
              },
              cli: { command: 'levr gates setup' },
            },
          },
        ],
      }),
    );
    const { ctx, all } = context();
    await deployGateFiles.call(ctx, DEPLOY_FLAGS, [file]);
    const printed = all();
    expect(printed).toMatch(
      /warning Unit tests: Gate deployed, but cannot run\./,
    );
    // [issue:internal] The command to run, not a bare config; review
    // internal: its placeholder is named as one to fill in first.
    expect(printed).toContain(
      '  fix: run `levr gates setup` in the repository, or `levr gates bindings set unit_test_pass \'{"cmd":{"test":{"unit":"<command to run>"}}}\'` (replace each <...> placeholder with your own value first)',
    );
    // Review F-004: the public docs host, page at its slug.
    expect(printed).toContain(
      '  help: https://doc.levr.one/gates/gate-workflow#binding-your-toolchain',
    );
    expect(printed).not.toContain('levr.one/help');
  });

  // [issue:internal] review internal, internal: `set` REPLACES the
  // stored row, so it is offered only when the server read that row
  // (binding_state none/exists) and named its tier as stored (repo_key).
  // An unknown scope or row, or a remedy without either field, offers
  // `levr gates setup` alone.
  it('offers `set` only when the binding row was read and its tier is named', async () => {
    const file = writeTemp('ok.gates.yaml', VALID);
    const remedy = (fields: object) => ({
      gate_key: 'unit_test_pass',
      has_placeholders: true,
      configure: {
        args: { config: { cmd: { test: { unit: '<command to run>' } } } },
      },
      ...fields,
    });
    const row = (name: string, fields: object) => ({
      deliverable: 'internal',
      test_name: name,
      warning: 'Gate deployed, but cannot run.',
      remedy: remedy(fields),
    });
    sdk.issueGateVerificationDeployGatesV1.mockResolvedValue(
      committed({
        unconfigured_rows: [
          row('Stored repo row', {
            binding_state: 'exists',
            repo_key: 'Acme/Web',
          }),
          row('No row yet', { binding_state: 'none', repo_key: null }),
          row('Scope unread', { binding_state: 'unknown' }),
          row('Row unread', { binding_state: 'unknown', repo_key: 'acme/web' }),
          row('Older server', { repo_key: null }),
          row('Tier not named', { binding_state: 'exists' }),
          // Review internal: an empty repo_key names no tier; a `set`
          // there would fall back to the workspace-wide row.
          row('Empty repo exists', { binding_state: 'exists', repo_key: '' }),
          row('Empty repo none', { binding_state: 'none', repo_key: '' }),
        ],
      }),
    );
    const { ctx, all } = context();
    await deployGateFiles.call(ctx, DEPLOY_FLAGS, [file]);
    const lines = all().split('\n');
    const fixAfter = (name: string) =>
      lines[lines.findIndex((l) => l.includes(`warning ${name}:`)) + 1];
    const setupOnly = '  fix: run `levr gates setup` in the repository';
    // Review internal: a stored row gets the slot to fill, never a `set`
    // that prints its config.
    expect(fixAfter('Stored repo row')).toBe(
      `${setupOnly}, or add cmd.test.unit to the unit_test_pass binding stored for Acme/Web (\`levr gates bindings export\` shows it; \`levr gates bindings set\` replaces it)`,
    );
    expect(fixAfter('No row yet')).toBe(
      `${setupOnly}, or \`levr gates bindings set unit_test_pass '{"cmd":{"test":{"unit":"<command to run>"}}}'\` (replace each <...> placeholder with your own value first)`,
    );
    expect(fixAfter('Scope unread')).toBe(setupOnly);
    expect(fixAfter('Row unread')).toBe(setupOnly);
    expect(fixAfter('Older server')).toBe(setupOnly);
    expect(fixAfter('Tier not named')).toBe(setupOnly);
    expect(fixAfter('Empty repo exists')).toBe(setupOnly);
    expect(fixAfter('Empty repo none')).toBe(setupOnly);
  });

  // [issue:internal] review internal (internal residual): with several
  // repositories each hiding repo row gets an update remedy. The server's
  // repo_key names that row's tier.
  it('a multi-repo update remedy carries --repo-key from the remedy tier; a workspace row none', async () => {
    const file = writeTemp('ok.gates.yaml', VALID);
    const update = (id: string, repo_key: string | null) => ({
      gate_key: 'unit_test_pass',
      repo_key,
      binding_state: 'exists',
      has_placeholders: true,
      configure: {
        action: 'update',
        id,
        args: {
          id,
          config: { cmd: { test: { unit: '<command to run>' } } },
        },
      },
    });
    sdk.issueGateVerificationDeployGatesV1.mockResolvedValue(
      committed({
        unconfigured_rows: [
          {
            deliverable: 'internal',
            test_name: 'Multi tests',
            warning: 'Gate deployed, but cannot run.',
            remedies: [update('b-web', 'acme/web'), update('b-ws', null)],
          },
        ],
      }),
    );
    const { ctx, all } = context();
    await deployGateFiles.call(ctx, DEPLOY_FLAGS, [file]);
    const fixes = all()
      .split('\n')
      .filter((l) => l.startsWith('  fix:'));
    expect(fixes).toHaveLength(2);
    expect(fixes[0]).toContain(
      'add cmd.test.unit to the unit_test_pass binding stored for acme/web',
    );
    expect(fixes[1]).toContain(
      'add cmd.test.unit to the workspace-wide unit_test_pass binding',
    );
    for (const f of fixes) expect(f).not.toContain('<command to run>');
  });

  // [issue:internal] review internal: a stored binding's config values
  // (a command can hold a credential) never reach the deploy output, which
  // lands in CI logs.
  it("a stored binding's config values are never printed in the fix line", async () => {
    const file = writeTemp('ok.gates.yaml', VALID);
    const secret = 'curl -H "Authorization: Bearer sk_live_123" https://x'; // gitleaks:allow
    sdk.issueGateVerificationDeployGatesV1.mockResolvedValue(
      committed({
        unconfigured_rows: [
          {
            deliverable: 'internal',
            test_name: 'Unit tests',
            warning: 'Gate deployed, but cannot run.',
            remedy: {
              gate_key: 'unit_test_pass',
              repo_key: 'acme/web',
              binding_state: 'exists',
              has_placeholders: true,
              configure: {
                args: {
                  config: {
                    cmd: {
                      typecheck: secret,
                      test: { unit: '<command to run>' },
                    },
                  },
                },
              },
            },
          },
        ],
      }),
    );
    const { ctx, all } = context();
    await deployGateFiles.call(ctx, DEPLOY_FLAGS, [file]);
    const printed = all();
    expect(printed).not.toContain('sk_live_123');
    expect(printed).not.toContain('Authorization');
    expect(printed).toContain(
      'add cmd.test.unit to the unit_test_pass binding stored for acme/web',
    );
  });

  // [issue:internal] review internal: a server that does not say
  // `has_placeholders` still gets the note when the config holds a `<...>`.
  it('the placeholder note fires from the config itself when has_placeholders is absent', async () => {
    const file = writeTemp('ok.gates.yaml', VALID);
    sdk.issueGateVerificationDeployGatesV1.mockResolvedValue(
      committed({
        unconfigured_rows: [
          {
            deliverable: 'internal',
            test_name: 'Unit tests',
            warning: 'Gate deployed, but cannot run.',
            remedy: {
              gate_key: 'unit_test_pass',
              repo_key: null,
              binding_state: 'none',
              configure: {
                args: {
                  config: { cmd: { test: { unit: '<command to run>' } } },
                },
              },
            },
          },
        ],
      }),
    );
    const { ctx, all } = context();
    await deployGateFiles.call(ctx, DEPLOY_FLAGS, [file]);
    const fix = all()
      .split('\n')
      .find((l) => l.startsWith('  fix:'));
    expect(fix).toMatch(
      / \(replace each <\.\.\.> placeholder with your own value first\)$/,
    );
  });

  // [issue:internal] review internal: the placeholder note fires only for
  // a templated config: never for a runnable one, and the server's
  // `has_placeholders: false` wins over a `<...>` in the config.
  it('the placeholder note is not appended to a runnable config', async () => {
    const file = writeTemp('ok.gates.yaml', VALID);
    const row = (name: string, fields: object) => ({
      deliverable: 'internal',
      test_name: name,
      warning: 'Gate deployed, but cannot run.',
      remedy: {
        gate_key: 'lint',
        repo_key: null,
        binding_state: 'none',
        ...fields,
      },
    });
    sdk.issueGateVerificationDeployGatesV1.mockResolvedValue(
      committed({
        unconfigured_rows: [
          row('Runnable', {
            configure: { args: { config: { cmd: { lint: 'eslint .' } } } },
          }),
          row('Server says runnable', {
            has_placeholders: false,
            configure: { args: { config: { cmd: { lint: 'cat <in>' } } } },
          }),
        ],
      }),
    );
    const { ctx, all } = context();
    await deployGateFiles.call(ctx, DEPLOY_FLAGS, [file]);
    const lines = all().split('\n');
    const fixAfter = (name: string) =>
      lines[lines.findIndex((l) => l.includes(`warning ${name}:`)) + 1];
    expect(fixAfter('Runnable')).toBe(
      `  fix: run \`levr gates setup\` in the repository, or \`levr gates bindings set lint '{"cmd":{"lint":"eslint ."}}'\``,
    );
    expect(fixAfter('Server says runnable')).toBe(
      `  fix: run \`levr gates setup\` in the repository, or \`levr gates bindings set lint '{"cmd":{"lint":"cat <in>"}}'\``,
    );
  });

  // [issue:internal] review internal: every line of the deploy result
  // escapes the server text it prints, not only the policy line.
  it('every deploy result line prints server text with control characters escaped', async () => {
    const file = writeTemp('ok.gates.yaml', VALID);
    const evil = 'x\u001b[2K‮y';
    const shown = 'x\\u001b[2K\\u202ey';
    const row = {
      deliverable: evil,
      test_name: evil,
      warning: evil,
      reason: evil,
      detail: evil,
      expected: evil,
      actual: evil,
      command: evil,
    };
    sdk.issueGateVerificationDeployGatesV1.mockResolvedValue(
      committed({
        removed_rows: [row],
        undeclared_gates: [row],
        validation_warnings: [row],
        expectation_warnings: [evil],
        integrity_warnings: [{ message: evil }],
        unconfigured_rows: [
          {
            ...row,
            remedy: {
              gate_key: evil,
              repo_key: evil,
              binding_state: 'none',
              configure: { args: { config: { cmd: { lint: evil } } } },
              cli: { command: evil },
            },
          },
        ],
        skipped_rows: [row],
        forks_deferred: [row],
      }),
    );
    const { ctx, all } = context();
    await deployGateFiles.call(ctx, DEPLOY_FLAGS, [file]);
    const printed = all();
    expect(printed).not.toContain('\u001b');
    expect(printed).not.toContain('‮');
    expect(printed).toContain(`removed ${shown} (${shown})`);
    expect(printed).toContain(
      `undeclared (kept; --sync would remove it) ${shown} (${shown})`,
    );
    expect(printed).toContain(
      `warning ${shown}: expected ${shown}, got ${shown}`,
    );
    expect(printed).toContain(`warning ${shown}\n`);
    expect(printed).toContain(`warning ${shown}: ${shown}\n`);
    expect(printed).toContain(
      `  fix: run \`${shown}\` in the repository, or \`levr gates bindings set ${shown}`,
    );
    expect(printed).toContain(`refused ${shown} (${shown}): ${shown} ${shown}`);
    expect(printed).toContain(`deferred ${shown} (${shown}): `);
  });

  it('a refusal prints the server message with control characters escaped', async () => {
    const file = writeTemp('ok.gates.yaml', VALID);
    sdk.issueGateVerificationDeployGatesV1.mockResolvedValue({
      error: { statusCode: 409, message: 'no\u001b[2K​pe' },
      response: { status: 409 },
    });
    const { ctx, all } = context();
    await deployGateFiles.call(ctx, DEPLOY_FLAGS, [file]);
    const printed = all();
    expect(printed).not.toContain('\u001b');
    expect(printed).toContain('HTTP 409: no\\u001b[2K\\u200bpe');
  });

  // [issue:internal] review internal: a policy line's server text is
  // printed with its control characters escaped.
  it('a policy change prints its gate name and advisory reason with control characters escaped', async () => {
    const file = writeTemp('ok.gates.yaml', VALID);
    sdk.issueGateVerificationDeployGatesV1.mockResolvedValue(
      committed({
        policies_changed: [
          {
            deliverable: 'internal',
            gate: 'a\u001b[2Kb',
            from: 'required',
            to: 'advisory',
            advisory_reason: 'why\u0007',
          },
        ],
      }),
    );
    const { ctx, all } = context();
    await deployGateFiles.call(ctx, DEPLOY_FLAGS, [file]);
    const printed = all();
    expect(printed).not.toContain('\u001b');
    expect(printed).not.toContain('\u0007');
    expect(printed).toContain(
      'policy changed a\\u001b[2Kb (internal): required -> advisory (why\\u0007)',
    );
  });

  // [issue:internal] A repo remedy names the repository; a quote in the
  // config is escaped for the shell; no gate_key offers setup only.
  it('the fix line names the repository, escapes quotes, and falls back to setup alone', async () => {
    const file = writeTemp('ok.gates.yaml', VALID);
    const rowWith = (remedy: object) => ({
      deliverable: 'internal',
      test_name: 'Lint',
      warning: 'Gate deployed, but cannot run.',
      remedy,
    });
    sdk.issueGateVerificationDeployGatesV1.mockResolvedValue(
      committed({
        unconfigured_rows: [
          rowWith({
            gate_key: 'lint',
            repo_key: 'web',
            binding_state: 'none',
            configure: {
              args: {
                gate_key: 'lint',
                repo_key: 'web',
                config: { cmd: { lint: "echo 'x'" } },
              },
            },
          }),
          rowWith({ configure: { args: { config: { cmd: { lint: 'x' } } } } }),
        ],
      }),
    );
    const { ctx, all } = context();
    await deployGateFiles.call(ctx, DEPLOY_FLAGS, [file]);
    const printed = all();
    expect(printed).toContain(
      `levr gates bindings set lint '{"cmd":{"lint":"echo '\\''x'\\''"}}' --repo-key 'web'\``,
    );
    expect(printed).toContain(
      '  fix: run `levr gates setup` in the repository\n',
    );
  });

  it('change reason is forwarded as change_reason', async () => {
    const file = writeTemp('ok.gates.yaml', VALID);
    sdk.issueGateVerificationDeployGatesV1.mockResolvedValue(committed());
    const { ctx } = context();
    await deployGateFiles.call(
      ctx,
      { ...DEPLOY_FLAGS, 'change-reason': 'gate was wrong' },
      [file],
    );
    expect(sentBody().change_reason).toBe('gate was wrong');
    expect(sentBody()).not.toHaveProperty('change_reason_code');
    expect(sentBody()).not.toHaveProperty('change_ref');
  });

  // [issue:internal] The server refuses a governed change with no code.
  it('the change reason code and ref are forwarded', async () => {
    const file = writeTemp('ok.gates.yaml', VALID);
    sdk.issueGateVerificationDeployGatesV1.mockResolvedValue(committed());
    const { ctx } = context();
    await deployGateFiles.call(
      ctx,
      {
        ...DEPLOY_FLAGS,
        'change-reason': 'gate was wrong',
        'change-reason-code': 'mis_authored',
        'change-ref': 'AC-D1-2',
      },
      [file],
    );
    expect(sentBody()).toMatchObject({
      change_reason: 'gate was wrong',
      change_reason_code: 'mis_authored',
      change_ref: 'AC-D1-2',
    });
  });

  it('--sync and --dry-run reach the body', async () => {
    const file = writeTemp('ok.gates.yaml', VALID);
    sdk.issueGateVerificationDeployGatesV1.mockResolvedValue({
      data: { committed: false, dry_run: true },
      response: { status: 201 },
    });
    const { ctx } = context();
    await deployGateFiles.call(
      ctx,
      { ...DEPLOY_FLAGS, sync: true, 'dry-run': true },
      [file],
    );
    expect(sentBody().sync_plan).toBe(true);
    expect(sentBody().dry_run).toBe(true);
  });

  // PR #5036 review: changes the server did not apply, or undid, are said.
  it('a deferred check change and revoked waivers are printed', async () => {
    const file = writeTemp('ok.gates.yaml', VALID);
    sdk.issueGateVerificationDeployGatesV1.mockResolvedValue(
      committed({
        forks_deferred: [
          {
            deliverable: 'internal',
            name: 'Shared check',
            link_id: 'l',
            test_id: 't',
          },
        ],
        excuses_revoked: 2,
      }),
    );
    const { ctx, stdout } = context();
    await deployGateFiles.call(ctx, DEPLOY_FLAGS, [file]);
    expect(stdout()).toContain('deferred Shared check (internal): ');
    expect(stdout()).toContain('waivers revoked 2: ');
  });

  it('nothing deferred or revoked prints neither line', async () => {
    const file = writeTemp('ok.gates.yaml', VALID);
    sdk.issueGateVerificationDeployGatesV1.mockResolvedValue(
      committed({ excuses_revoked: 0 }),
    );
    const { ctx, stdout } = context();
    await deployGateFiles.call(ctx, DEPLOY_FLAGS, [file]);
    expect(stdout()).not.toContain('deferred');
    expect(stdout()).not.toContain('waivers revoked');
  });

  it('a multi-line refusal prints one line per gate, never an escaped newline', async () => {
    const file = writeTemp('ok.gates.yaml', VALID);
    sdk.issueGateVerificationDeployGatesV1.mockResolvedValue({
      error: {
        statusCode: 400,
        message: 'refused\n  - internal: A\n  - internal: B',
      },
      response: { status: 400 },
    });
    const { ctx, stderr } = context();
    await deployGateFiles.call(ctx, DEPLOY_FLAGS, [file]);
    expect(ctx.process.exitCode).toBe(1);
    expect(stderr()).not.toContain('\\u000a');
    expect(stderr()).toContain(
      'refused HTTP 400: refused\n  - internal: A\n  - internal: B\n',
    );
  });

  describe('--sync with a file that has no gates', () => {
    const EMPTY = 'version: 1\nissue: internal\ngates: []\n';

    it('is refused before any request', async () => {
      const file = writeTemp('empty.gates.yaml', EMPTY);
      const { ctx, stderr } = context();
      await deployGateFiles.call(ctx, { ...DEPLOY_FLAGS, sync: true }, [file]);
      expect(ctx.process.exitCode).toBe(1);
      expect(stderr()).toContain('--remove-all');
      expect(sdk.issueGateVerificationDeployGatesV1).not.toHaveBeenCalled();
    });

    it('is sent with --remove-all, or as a --dry-run', async () => {
      for (const extra of [{ 'remove-all': true }, { 'dry-run': true }]) {
        sdk.issueGateVerificationDeployGatesV1.mockReset();
        sdk.issueGateVerificationDeployGatesV1.mockResolvedValue(committed());
        const file = writeTemp('empty.gates.yaml', EMPTY);
        const { ctx } = context();
        await deployGateFiles.call(
          ctx,
          { ...DEPLOY_FLAGS, sync: true, ...extra },
          [file],
        );
        expect(sentBody().sync_plan).toBe(true);
      }
    });

    it('without --sync is sent as is', async () => {
      sdk.issueGateVerificationDeployGatesV1.mockResolvedValue(committed());
      const file = writeTemp('empty.gates.yaml', EMPTY);
      const { ctx } = context();
      await deployGateFiles.call(ctx, DEPLOY_FLAGS, [file]);
      expect(sdk.issueGateVerificationDeployGatesV1).toHaveBeenCalled();
    });
  });

  describe('exit rule on the REST result', () => {
    it('dry run success exits 0', async () => {
      const file = writeTemp('ok.gates.yaml', VALID);
      sdk.issueGateVerificationDeployGatesV1.mockResolvedValue({
        data: { committed: false, dry_run: true, tests_created: 1 },
        response: { status: 201 },
      });
      const { ctx } = context();
      await deployGateFiles.call(ctx, { ...DEPLOY_FLAGS, 'dry-run': true }, [
        file,
      ]);
      expect(ctx.process.exitCode).toBe(0);
    });

    it('real deploy not committed exits 1', async () => {
      const file = writeTemp('ok.gates.yaml', VALID);
      sdk.issueGateVerificationDeployGatesV1.mockResolvedValue({
        data: { committed: false, tests_created: 0 },
        response: { status: 201 },
      });
      const { ctx, all } = context();
      await deployGateFiles.call(ctx, DEPLOY_FLAGS, [file]);
      expect(ctx.process.exitCode).toBe(1);
      expect(all()).toMatch(/not committed/);
    });

    it('a dry run that comes back committed exits 1', async () => {
      const file = writeTemp('ok.gates.yaml', VALID);
      sdk.issueGateVerificationDeployGatesV1.mockResolvedValue(committed());
      const { ctx } = context();
      await deployGateFiles.call(ctx, { ...DEPLOY_FLAGS, 'dry-run': true }, [
        file,
      ]);
      expect(ctx.process.exitCode).toBe(1);
    });

    it('warnings do not fail deploy', async () => {
      const file = writeTemp('ok.gates.yaml', VALID);
      sdk.issueGateVerificationDeployGatesV1.mockResolvedValue(
        committed({
          expectation_warnings: ['expected EXISTS reads oddly'],
          unconfigured_rows: [
            {
              deliverable: 'internal',
              test_name: 'Lint',
              gate_type: 'lint',
              missing_slots: ['cmd.lint'],
              required: true,
              warning: 'Gate deployed, but cannot run: no lint command',
            },
          ],
        }),
      );
      const { ctx, all } = context();
      await deployGateFiles.call(ctx, DEPLOY_FLAGS, [file]);
      expect(ctx.process.exitCode).toBe(0);
      expect(all()).toContain('expected EXISTS reads oddly');
      expect(all()).toContain('cannot run: no lint command');
    });

    it('skipped rows exit 1', async () => {
      const file = writeTemp('ok.gates.yaml', VALID);
      sdk.issueGateVerificationDeployGatesV1.mockResolvedValue(
        committed({
          skipped_rows: [
            {
              deliverable: 'internal',
              test_name: 'Needs browser',
              gate_type: 'e2e',
              reason: 'capability_absent',
              detail: 'no browser',
              remedies: [],
            },
          ],
        }),
      );
      const { ctx } = context();
      await deployGateFiles.call(ctx, DEPLOY_FLAGS, [file]);
      expect(ctx.process.exitCode).toBe(1);
    });

    it('api refusal exits 1', async () => {
      const file = writeTemp('ok.gates.yaml', VALID);
      sdk.issueGateVerificationDeployGatesV1.mockResolvedValue({
        error: {
          statusCode: 409,
          message: 'GATE_NAME_DUPLICATE: two gates named Service file created',
        },
        response: { status: 409 },
      });
      const { ctx, all } = context();
      await deployGateFiles.call(ctx, DEPLOY_FLAGS, [file]);
      expect(ctx.process.exitCode).toBe(1);
      expect(all()).toMatch(/HTTP 409.*GATE_NAME_DUPLICATE/);
    });

    it('api refusal exits 1 when a 2xx body carries an error', async () => {
      const file = writeTemp('ok.gates.yaml', VALID);
      sdk.issueGateVerificationDeployGatesV1.mockResolvedValue({
        data: { error: 'refused', message: 'nope' },
        response: { status: 200 },
      });
      const { ctx } = context();
      await deployGateFiles.call(ctx, DEPLOY_FLAGS, [file]);
      expect(ctx.process.exitCode).toBe(1);
    });

    it('network error exits 1', async () => {
      const file = writeTemp('ok.gates.yaml', VALID);
      sdk.issueGateVerificationDeployGatesV1.mockRejectedValue(
        new Error('fetch failed: ECONNREFUSED'),
      );
      const { ctx, all } = context();
      await deployGateFiles.call(ctx, DEPLOY_FLAGS, [file]);
      expect(ctx.process.exitCode).toBe(1);
      expect(all()).toContain('ECONNREFUSED');
    });
  });

  it('deploy refuses a file that does not parse, before any request', async () => {
    const file = writeTemp('bad.gates.yaml', DUPLICATE);
    const { ctx, all } = context();
    await deployGateFiles.call(ctx, DEPLOY_FLAGS, [file]);
    expect(ctx.process.exitCode).toBe(1);
    expect(all()).toMatch(/:9:5 /);
    expect(sdk.issueGateVerificationDeployGatesV1).not.toHaveBeenCalled();
  });
});

describe('levr gates pull (D5.7)', () => {
  const PULLED = `# yaml-language-server: $schema=https://api.levr.one/v1/schemas/gate-file.v1.json
version: 1
issue: internal
gates:
  - id: g01
    name: Single step
    technique: presence
    type: file_exists
    params:
      path: a.ts
`;
  const PULLED_PARTIAL = PULLED.replace(
    'issue: internal\n',
    'issue: internal\npartial: true\n',
  );

  function served(yaml: string, extra: Record<string, unknown> = {}) {
    sdk.issueGateVerificationGateFileV1.mockResolvedValue({
      data: { issue: 'internal', yaml, unexportable: [], split: [], ...extra },
      response: { status: 200 },
    });
  }

  it('pull writes the served file and resolves the identifier', async () => {
    lookupByIdentifier({ 'internal': UUID_1 });
    served(PULLED);
    const out = path.join(tempDir(), 'D5.gates.yaml');
    const { ctx } = context();
    await pullGateFile.call(
      ctx,
      { out, partial: false, force: false },
      'internal',
    );
    expect(ctx.process.exitCode ?? 0).toBe(0);
    expect(readFileSync(out, 'utf8')).toBe(PULLED);
    const call = sdk.issueGateVerificationGateFileV1.mock.calls[0] as [
      { path: { id: string } },
    ];
    expect(call[0].path.id).toBe(UUID_1);
  });

  it('pull without --out prints the YAML', async () => {
    served(PULLED);
    const { ctx, stdout } = context();
    await pullGateFile.call(ctx, { partial: false, force: false }, UUID_1);
    expect(stdout()).toBe(PULLED);
  });

  it('pull refuses to overwrite without --force', async () => {
    served(PULLED);
    const out = writeTemp('D5.gates.yaml', 'mine\n');
    const { ctx } = context();
    await pullGateFile.call(ctx, { out, partial: false, force: false }, UUID_1);
    expect(ctx.process.exitCode).toBe(1);
    expect(readFileSync(out, 'utf8')).toBe('mine\n');

    const second = context();
    await pullGateFile.call(
      second.ctx,
      { out, partial: false, force: true },
      UUID_1,
    );
    expect(second.ctx.process.exitCode ?? 0).toBe(0);
    expect(readFileSync(out, 'utf8')).toBe(PULLED);
  });

  it('pull refuses unexportable gates and writes nothing', async () => {
    served(PULLED_PARTIAL, {
      unexportable: [{ name: 'Two step', steps: 2, reason: 'two checks' }],
    });
    const dir = tempDir();
    const out = path.join(dir, 'D5.gates.yaml');
    const { ctx, all, stdout } = context();
    await pullGateFile.call(ctx, { out, partial: false, force: false }, UUID_1);
    expect(ctx.process.exitCode).toBe(1);
    expect(all()).toContain('Two step');
    expect(existsSync(out)).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
    expect(stdout()).not.toContain('version: 1');
  });

  it('pull --partial marks the file partial and names the omitted gate', async () => {
    served(PULLED_PARTIAL, {
      unexportable: [{ name: 'Two step', steps: 2, reason: 'two checks' }],
    });
    const out = path.join(tempDir(), 'D5.gates.yaml');
    const { ctx, all } = context();
    await pullGateFile.call(ctx, { out, partial: true, force: false }, UUID_1);
    expect(ctx.process.exitCode ?? 0).toBe(0);
    const parsed = parseGateFile(readFileSync(out, 'utf8'));
    expect(parsed.ok && parsed.file.partial).toBe(true);
    expect(all()).toContain('Two step');
  });

  it('pull --partial refuses a served file with omissions but no marker', async () => {
    served(PULLED, {
      unexportable: [{ name: 'Two step', steps: 2, reason: 'two checks' }],
    });
    const out = path.join(tempDir(), 'D5.gates.yaml');
    const { ctx } = context();
    await pullGateFile.call(ctx, { out, partial: true, force: false }, UUID_1);
    expect(ctx.process.exitCode).toBe(1);
    expect(existsSync(out)).toBe(false);
  });

  it('pull prints one line per split test', async () => {
    served(PULLED, { split: [{ name: 'Cluster', gates: ['a', 'b', 'c'] }] });
    const out = path.join(tempDir(), 'D5.gates.yaml');
    const { ctx, all } = context();
    await pullGateFile.call(ctx, { out, partial: false, force: false }, UUID_1);
    expect(all()).toMatch(/Cluster → 3 gates/);
    expect(all()).toMatch(
      /Cluster → 3 gates: still one clustered test on the server\..*deploy --sync also removes the cluster/,
    );
  });

  it('partial pull cannot feed sync', async () => {
    served(PULLED_PARTIAL, {
      unexportable: [{ name: 'Two step', steps: 2, reason: 'two checks' }],
    });
    const out = path.join(tempDir(), 'D5.gates.yaml');
    const pull = context();
    await pullGateFile.call(
      pull.ctx,
      { out, partial: true, force: false },
      UUID_1,
    );
    expect(pull.ctx.process.exitCode ?? 0).toBe(0);

    const deploy = context();
    await deployGateFiles.call(deploy.ctx, { ...DEPLOY_FLAGS, sync: true }, [
      out,
    ]);
    expect(deploy.ctx.process.exitCode).toBe(1);
    expect(deploy.all()).toContain(out);
    expect(deploy.all()).toMatch(/partial/);
    expect(sdk.issueGateVerificationDeployGatesV1).not.toHaveBeenCalled();
  });
});

describe('levr gates add / edit / remove (D5.5)', () => {
  // [issue:internal] found rehearsing the gate-files demo video.
  it('edit fixes a mistyped field in a file that does not validate', () => {
    const file = writeTemp(
      'D1.gates.yaml',
      VALID.replace(/technique: \w+/, 'technique: executon'),
    );
    const { ctx } = context();
    editGateInFile.call(ctx, { technique: 'presence' }, file, 'g01');
    expect(ctx.process.exitCode ?? 0).toBe(0);
    const parsed = parseGateFile(readFileSync(file, 'utf8'));
    expect(parsed.ok).toBe(true);
  });

  // [issue:internal] review internal: edit and remove load a file that
  // does not validate, so the result is checked before it is written: one
  // still invalid is refused and the file is left as it was.
  it('edit that leaves an invalid file invalid is refused and writes nothing', () => {
    const before = VALID.replace(/technique: \w+/, 'technique: executon');
    const file = writeTemp('D1.gates.yaml', before);
    const { ctx, all } = context();
    editGateInFile.call(ctx, { name: 'Renamed' }, file, 'g01');
    expect(ctx.process.exitCode).toBe(1);
    expect(all()).toContain('technique');
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('remove on an invalid file: refused while the bad gate stays, applied when it is the one removed', () => {
    const twoGates = `${VALID}  - id: g02
    name: Mistyped
    technique: executon
    type: file_exists
    params: { path: b.ts }
`;
    const keep = writeTemp('D1.gates.yaml', twoGates);
    const kept = context();
    removeGateFromFile.call(kept.ctx, {}, keep, 'g01');
    expect(kept.ctx.process.exitCode).toBe(1);
    expect(readFileSync(keep, 'utf8')).toBe(twoGates);

    const drop = writeTemp('D1.gates.yaml', twoGates);
    const dropped = context();
    removeGateFromFile.call(dropped.ctx, {}, drop, 'g02');
    expect(dropped.ctx.process.exitCode ?? 0).toBe(0);
    const parsed = parseGateFile(readFileSync(drop, 'utf8'));
    expect(parsed.ok && parsed.file.gates.map((g) => g.id)).toEqual(['g01']);
  });

  it('add appends a gate and keeps comments', () => {
    const file = writeTemp('D1.gates.yaml', VALID);
    const { ctx } = context();
    addGateToFile.call(
      ctx,
      {
        id: 'g02',
        name: 'Wired',
        technique: 'pattern',
        type: 'file_contains',
        params: '{"path":"a.ts","keywords":["X"]}',
        expected: '>= 1',
      },
      file,
    );
    expect(ctx.process.exitCode ?? 0).toBe(0);
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('# the service gate');
    const parsed = parseGateFile(text);
    expect(parsed.ok && parsed.file.gates.map((g) => g.id)).toEqual([
      'g01',
      'g02',
    ]);
  });

  it('add --advisory makes the gate advisory with its reason', () => {
    const file = writeTemp('D1.gates.yaml', VALID);
    const { ctx } = context();
    addGateToFile.call(
      ctx,
      {
        id: 'g02',
        name: 'Heuristic',
        technique: 'pattern',
        type: 'file_not_contains',
        params: '{"path":"a.ts","keywords":["x"]}',
        advisory: 'heuristic only',
      },
      file,
    );
    const parsed = parseGateFile(readFileSync(file, 'utf8'));
    const gate = parsed.ok ? parsed.file.gates[1] : undefined;
    expect(gate?.required).toBe(false);
    expect(gate?.advisory_reason).toBe('heuristic only');
  });

  it('add refuses a duplicate id and leaves the file unchanged', () => {
    const file = writeTemp('D1.gates.yaml', VALID);
    const { ctx } = context();
    addGateToFile.call(
      ctx,
      {
        id: 'g01',
        name: 'Again',
        technique: 'presence',
        type: 'file_exists',
        params: '{"path":"b.ts"}',
      },
      file,
    );
    expect(ctx.process.exitCode).toBe(1);
    expect(readFileSync(file, 'utf8')).toBe(VALID);
  });

  it('add refuses params that are not a JSON object', () => {
    const file = writeTemp('D1.gates.yaml', VALID);
    const { ctx } = context();
    addGateToFile.call(
      ctx,
      {
        id: 'g02',
        name: 'Bad',
        technique: 'presence',
        type: 'file_exists',
        params: '[1,2]',
      },
      file,
    );
    expect(ctx.process.exitCode).toBe(1);
    expect(readFileSync(file, 'utf8')).toBe(VALID);
  });

  it('edit keeps comments and changes only the named fields', () => {
    const file = writeTemp('D1.gates.yaml', VALID);
    const { ctx } = context();
    editGateInFile.call(ctx, { name: 'Service exists' }, file, 'g01');
    expect(ctx.process.exitCode ?? 0).toBe(0);
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('# the service gate');
    expect(text).toMatch(/^# yaml-language-server/);
    const parsed = parseGateFile(text);
    expect(parsed.ok && parsed.file.gates[0]?.name).toBe('Service exists');
    expect(parsed.ok && parsed.file.gates[0]?.type).toBe('file_exists');
  });

  it('edit of an unknown id exits 1 and leaves the file unchanged', () => {
    const file = writeTemp('D1.gates.yaml', VALID);
    const { ctx, all } = context();
    editGateInFile.call(ctx, { name: 'x' }, file, 'g99');
    expect(ctx.process.exitCode).toBe(1);
    expect(all()).toContain('g99');
    expect(readFileSync(file, 'utf8')).toBe(VALID);
  });

  it('edit --required clears the advisory reason', () => {
    const advisory = VALID.replace(
      '    params: { path: apps/x/x.service.ts }\n',
      '    params: { path: apps/x/x.service.ts }\n    required: false\n    advisory_reason: flaky\n',
    );
    const file = writeTemp('D1.gates.yaml', advisory);
    const { ctx } = context();
    editGateInFile.call(ctx, { required: true }, file, 'g01');
    expect(ctx.process.exitCode ?? 0).toBe(0);
    const parsed = parseGateFile(readFileSync(file, 'utf8'));
    const gate = parsed.ok ? parsed.file.gates[0] : undefined;
    expect(gate?.required).toBe(true);
    expect(gate?.advisory_reason).toBeUndefined();
  });

  it('remove drops the gate by id', () => {
    const file = writeTemp('D1.gates.yaml', VALID);
    const { ctx } = context();
    removeGateFromFile.call(ctx, {}, file, 'g01');
    expect(ctx.process.exitCode ?? 0).toBe(0);
    const parsed = parseGateFile(readFileSync(file, 'utf8'));
    expect(parsed.ok && parsed.file.gates).toEqual([]);
  });
});

describe('levr gates schema / render (D5.8)', () => {
  it('schema prints the JSON Schema', () => {
    const { ctx, stdout } = context();
    printGateFileSchema.call(ctx, {});
    const schema = JSON.parse(stdout()) as { $id: string };
    expect(schema.$id).toBe(
      'https://api.levr.one/v1/schemas/gate-file.v1.json',
    );
  });

  it('render prints the markdown table', () => {
    const file = writeTemp('D1.gates.yaml', VALID);
    const { ctx, stdout } = context();
    renderGateFile.call(ctx, {}, file);
    expect(stdout()).toContain('| Service file created |');
  });

  it('render of an invalid file cites the line and exits 1', () => {
    const file = writeTemp('bad.gates.yaml', DUPLICATE);
    const { ctx, all } = context();
    renderGateFile.call(ctx, {}, file);
    expect(ctx.process.exitCode).toBe(1);
    expect(all()).toMatch(/:9:5 /);
  });
});

describe('levr gates deploy --plan (D5.11)', () => {
  it('deploy reads a legacy plan', async () => {
    lookupByIdentifier({ 'internal': UUID_1 });
    sdk.issueGateVerificationDeployGatesV1.mockResolvedValue(committed());
    const { ctx, all } = context();
    await gatesDeployHandler.call(ctx, {
      ...DEPLOY_FLAGS,
      plan: LEGACY_FIXTURE,
      'issue-map': 'D1=internal',
    });
    // D11: the fixture judges src/foo.ts, which no checkout has. A missing
    // judge input is reported but does not block (the soft fail, internal).
    expect(all()).not.toMatch(/^error: /m);
    expect(all()).toMatch(
      /^error \(reported, not yet blocking\): .* gate 'g4' \[judge_input_not_found\]/m,
    );
    expect(ctx.process.exitCode).toBe(0);
    expect(sdk.issueGateVerificationDeployGatesV1).toHaveBeenCalledTimes(1);
    const texts = sentBody().gate_file;
    expect(texts).toHaveLength(1);
    const parsed = parseGateFile(texts[0] ?? '');
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.file.issue).toBe('internal');
      expect(parsed.file.deliverable).toBe('D1');
      expect(parsed.file.gates).toHaveLength(6);
    }
  });

  const PLACEHOLDER_PLAN = `# Placeholder plan

## D1: First

| # | Gate | Technique | Type | Params | Expected | Required |
|---|------|-----------|------|--------|----------|----------|
| G1 | Module exists | presence | file_exists | {"path": "src/a.ts"} | EXISTS | |
| G2 | Control plane | state | control_plane | {"issue_id": "{this_issue_uuid}", "expected_state": "Done"} | PASS | |
| G3 | Sibling state | state | control_plane | {"issue_id": "{d2_uuid}", "expected_state": "Done"} | PASS | |

## D2: Second

| # | Gate | Technique | Type | Params | Expected | Required |
|---|------|-----------|------|--------|----------|----------|
| G1 | Module exists | presence | file_exists | {"path": "src/b.ts"} | EXISTS | |
| G2 | Control plane | state | control_plane | {"issue_id": "{deliverable_issue_uuid}", "expected_state": "Done"} | PASS | |
`;

  it('legacy deploy resolves issue placeholders to UUIDs', async () => {
    const plan = writeTemp('plan.md', PLACEHOLDER_PLAN);
    lookupByIdentifier({ 'internal': UUID_1, 'internal': UUID_2 });
    sdk.issueGateVerificationDeployGatesV1.mockResolvedValue(committed());
    const { ctx, all } = context();
    await gatesDeployHandler.call(ctx, {
      ...DEPLOY_FLAGS,
      plan,
      'issue-map': 'D1=internal,D2=internal',
    });
    expect(all()).not.toMatch(/error/);
    expect(ctx.process.exitCode).toBe(0);
    const texts = sentBody().gate_file;
    expect(texts).toHaveLength(2);
    for (const text of texts) expect(text).not.toContain('_uuid}');
    const files = texts.map((t) => {
      const p = parseGateFile(t);
      if (!p.ok) throw new Error('unparseable');
      return p.file;
    });
    const d1 = files.find((f) => f.deliverable === 'D1');
    const d2 = files.find((f) => f.deliverable === 'D2');
    expect(d1?.issue).toBe('internal');
    expect(d2?.issue).toBe('internal');
    const issueIds = (f: typeof d1) =>
      (f?.gates ?? [])
        .filter((g) => g.type === 'control_plane')
        .map((g) => g.params['issue_id']);
    expect(issueIds(d1)).toEqual([UUID_1, UUID_2]);
    expect(issueIds(d2)).toEqual([UUID_2]);
  });

  it('unmapped dN placeholder is refused before any request', async () => {
    const plan = writeTemp(
      'plan.md',
      PLACEHOLDER_PLAN.replace('{d2_uuid}', '{d7_uuid}'),
    );
    const { ctx, all } = context();
    await gatesDeployHandler.call(ctx, {
      ...DEPLOY_FLAGS,
      plan,
      'issue-map': 'D1=internal,D2=internal',
    });
    expect(ctx.process.exitCode).toBe(1);
    expect(all()).toContain('{d7_uuid}');
    expect(all()).toContain('D1');
    expect(all()).toContain('Sibling state');
    expect(sdk.issueFindAllV1).not.toHaveBeenCalled();
    expect(sdk.issueGateVerificationDeployGatesV1).not.toHaveBeenCalled();
  });

  it('a deliverable missing from the issue map is an error naming it', async () => {
    const plan = writeTemp('plan.md', PLACEHOLDER_PLAN);
    const { ctx, all } = context();
    await gatesDeployHandler.call(ctx, {
      ...DEPLOY_FLAGS,
      plan,
      'issue-map': 'D1=internal',
    });
    expect(ctx.process.exitCode).toBe(1);
    expect(all()).toMatch(/D2/);
    expect(sdk.issueGateVerificationDeployGatesV1).not.toHaveBeenCalled();
  });

  it('a plan error prints the row with control characters escaped', async () => {
    const plan = writeTemp(
      'plan.md',
      PLACEHOLDER_PLAN.replace('| presence |', '| pre\u001b[2Ksence |'),
    );
    const { ctx, all } = context();
    await gatesDeployHandler.call(ctx, {
      ...DEPLOY_FLAGS,
      plan,
      'issue-map': 'D1=internal,D2=internal',
    });
    expect(ctx.process.exitCode).toBe(1);
    expect(all()).not.toContain('\u001b');
    expect(all()).toContain("unknown technique 'pre\\u001b[2Ksence'");
    expect(sdk.issueGateVerificationDeployGatesV1).not.toHaveBeenCalled();
  });

  it('a plan row that cites criteria stops a --sync deploy before any request', async () => {
    const plan = writeTemp(
      'plan.md',
      `## D1: First

| # | Gate | Technique | Type | Params | Expected | Required | Criterion |
|---|------|-----------|------|--------|----------|----------|-----------|
| G1 | Cites | presence | file_exists | {"path": "src/a.ts"} | EXISTS | | AC-D1-1 |
| G2 | Plain | presence | file_exists | {"path": "src/b.ts"} | EXISTS | | |
`,
    );
    const { ctx, all } = context();
    await gatesDeployHandler.call(ctx, {
      ...DEPLOY_FLAGS,
      plan,
      sync: true,
      'issue-map': 'D1=internal',
    });
    expect(ctx.process.exitCode).toBe(1);
    expect(all()).toContain('plan.md:5');
    expect(all()).toContain('AC-D1-1');
    expect(sdk.issueGateVerificationDeployGatesV1).not.toHaveBeenCalled();
  });

  it('a plan whose Criterion cells are all blank deploys with a warning', async () => {
    const plan = writeTemp(
      'plan.md',
      `## D1: First

| # | Gate | Technique | Type | Params | Expected | Required | Criterion |
|---|------|-----------|------|--------|----------|----------|-----------|
| G1 | Plain | presence | file_exists | {"path": "src/a.ts"} | EXISTS | | |
`,
    );
    lookupByIdentifier({ 'internal': UUID_1 });
    sdk.issueGateVerificationDeployGatesV1.mockResolvedValue(committed());
    const { ctx, stderr } = context();
    await gatesDeployHandler.call(ctx, {
      ...DEPLOY_FLAGS,
      plan,
      'issue-map': 'D1=internal',
    });
    expect(ctx.process.exitCode).toBe(0);
    expect(sdk.issueGateVerificationDeployGatesV1).toHaveBeenCalledTimes(1);
    expect(stderr()).toMatch(/warning: .*Criterion.*criterion_ids: \[\]/);
  });

  it('a plan with no Criterion column prints no criteria warning', async () => {
    const plan = writeTemp('plan.md', PLACEHOLDER_PLAN);
    lookupByIdentifier({ 'internal': UUID_1, 'internal': UUID_2 });
    sdk.issueGateVerificationDeployGatesV1.mockResolvedValue(committed());
    const { ctx, all } = context();
    await gatesDeployHandler.call(ctx, {
      ...DEPLOY_FLAGS,
      plan,
      'issue-map': 'D1=internal,D2=internal',
    });
    expect(ctx.process.exitCode).toBe(0);
    expect(all()).not.toContain('Criterion');
  });

  it('--plan with gate file arguments is refused', async () => {
    const file = writeTemp('ok.gates.yaml', VALID);
    const { ctx } = context();
    await gatesDeployHandler.call(
      ctx,
      { ...DEPLOY_FLAGS, plan: LEGACY_FIXTURE, 'issue-map': 'D1=internal' },
      file,
    );
    expect(ctx.process.exitCode).toBe(1);
    expect(sdk.issueGateVerificationDeployGatesV1).not.toHaveBeenCalled();
  });

  it("prints the plan reader's warnings, and still deploys", async () => {
    const plan = writeTemp(
      'plan.md',
      `## D1: First

## Runbook

| # | Gate | Technique | Type | Params | Expected | Required |
|---|------|-----------|------|--------|----------|----------|
| G1 | Plain | presence | file_exists | {"path": "src/a.ts"} | EXISTS | |
`,
    );
    lookupByIdentifier({ 'internal': UUID_1 });
    sdk.issueGateVerificationDeployGatesV1.mockResolvedValue(committed());
    const { ctx, stderr } = context();
    await gatesDeployHandler.call(ctx, {
      ...DEPLOY_FLAGS,
      plan,
      'issue-map': 'D1=internal',
    });
    expect(ctx.process.exitCode).toBe(0);
    expect(sdk.issueGateVerificationDeployGatesV1).toHaveBeenCalledTimes(1);
    expect(stderr()).toMatch(
      /warning: .*plan\.md:5 a gate table sits outside every deliverable section/,
    );
  });

  it('--plan in a bundle with x-levr-gates files is refused', async () => {
    const dir = tempDir();
    const plan = writeTemp('plan.md', PLACEHOLDER_PLAN, dir);
    const { mkdirSync } = await import('node:fs');
    mkdirSync(path.join(dir, 'deliverables'));
    writeTemp(
      'D1.md',
      '---\ntype: deliverable\nx-levr-gates: D1.gates.yaml\n---\n\n# D1: First\n',
      path.join(dir, 'deliverables'),
    );
    writeTemp('D1.gates.yaml', VALID, path.join(dir, 'deliverables'));
    const { ctx, all } = context();
    await gatesDeployHandler.call(ctx, {
      ...DEPLOY_FLAGS,
      plan,
      'issue-map': 'D1=internal,D2=internal',
    });
    expect(ctx.process.exitCode).toBe(1);
    expect(all()).toContain('x-levr-gates');
    expect(sdk.issueGateVerificationDeployGatesV1).not.toHaveBeenCalled();
  });
});

// internal (plan internal D11.1, D11.7): the judge preflight and wording
// lint run in validate, validate --plan and deploy --plan.
describe('judge preflight and wording lint (D11)', () => {
  /** A checkout (it has .git) with one judged file. */
  function checkout(): string {
    const dir = tempDir();
    mkdirSync(path.join(dir, '.git'));
    mkdirSync(path.join(dir, 'src'));
    writeFileSync(path.join(dir, 'src/a.ts'), 'export const a = 1;\n');
    writeFileSync(path.join(dir, 'src/b.ts'), 'export const b = 1;\n');
    return dir;
  }

  const judge = (judgePath: string, requirement: string) => `version: 1
issue: internal
gates:
  - id: g01
    name: Service file created
    technique: presence
    type: file_exists
    params: { path: src/a.ts }
  - id: g02
    name: The parser judges well
    technique: semantic
    type: spec_conformance
    params:
      path: ${judgePath}
      requirement: ${JSON.stringify(requirement)}
`;

  it('validate exits 1 on a lint error', async () => {
    const dir = checkout();
    const file = writeTemp(
      'd1.gates.yaml',
      judge('src/*.ts', 'Confirm the absence of hardcoded credentials'),
      dir,
    );
    const { ctx, stderr, stdout } = context();
    await validateGateFiles.call(
      ctx,
      { online: false, 'require-techniques': false },
      file,
    );
    expect(ctx.process.exitCode).toBe(1);
    // The preflight error blocks; the wording finding is reported with it.
    expect(stderr()).toMatch(
      /^error: .*d1\.gates\.yaml:\d+:\d+ judge preflight: gate 'g02' \[judge_input_ambiguous\] `src\/\*\.ts` matches 2 files/m,
    );
    expect(stderr()).toContain("gate 'g02' [judge_requirement_absence_check]");
    expect(stdout()).not.toContain('ok (');
    expect(sdk.issueGateVerificationDeployGatesV1).not.toHaveBeenCalled();
  });

  it('lint warnings print and exit 0', async () => {
    const dir = checkout();
    const file = writeTemp(
      'd1.gates.yaml',
      judge('src/a.ts', 'The parser uses a regex to split rows'),
      dir,
    );
    const { ctx, stderr, stdout } = context();
    await validateGateFiles.call(
      ctx,
      { online: false, 'require-techniques': false },
      file,
    );
    expect(ctx.process.exitCode ?? 0).toBe(0);
    expect(stderr()).toMatch(
      /^warning: .*d1\.gates\.yaml:\d+:\d+ wording lint: gate 'g02' \[judge_requirement_mechanism\]/m,
    );
    expect(stdout()).toContain(`${file}: ok (2 gates)`);
  });

  it('a wording error on a required judge is reported but does not block until the soft fail is removed', async () => {
    const dir = checkout();
    const file = writeTemp(
      'd1.gates.yaml',
      judge('src/a.ts', 'Confirm the absence of hardcoded credentials'),
      dir,
    );
    const { ctx, stderr } = context();
    await validateGateFiles.call(
      ctx,
      { online: false, 'require-techniques': false },
      file,
    );
    expect(ctx.process.exitCode ?? 0).toBe(0);
    expect(stderr()).toMatch(
      /^error \(reported, not yet blocking\): .* gate 'g02' \[judge_requirement_absence_check\]/m,
    );
  });

  it('empty gate file is an error', async () => {
    const file = writeTemp(
      'empty.gates.yaml',
      'version: 1\nissue: internal\ngates: []\n',
    );
    const { ctx, stderr } = context();
    await validateGateFiles.call(
      ctx,
      { online: false, 'require-techniques': false },
      file,
    );
    expect(ctx.process.exitCode).toBe(1);
    expect(stderr()).toContain(`${file}: has no gates`);
  });

  const LINT_PLAN = `# Lint plan

## D1: First

| # | Gate | Technique | Type | Params | Expected | Required |
|---|------|-----------|------|--------|----------|----------|
| G1 | Module exists | presence | file_exists | {"path": "src/a.ts"} | EXISTS | |
| G2 | Judged outside the checkout | semantic | spec_conformance | {"path": "../outside.ts", "requirement": "Confirm the absence of hardcoded credentials"} | PASS | |
| G3 | Judged once it exists | semantic | spec_conformance | {"path": "src/new.ts", "requirement": "returns not_found when the path is missing"} | PASS | | <!-- verify-post-impl -->
`;

  it('legacy deploy --plan runs lint and preflight', async () => {
    const dir = checkout();
    const plan = writeTemp('plan.md', LINT_PLAN, dir);
    const { ctx, stderr } = context();
    await gatesDeployHandler.call(ctx, {
      ...DEPLOY_FLAGS,
      plan,
      'issue-map': 'D1=internal',
    });
    expect(ctx.process.exitCode).toBe(1);
    expect(stderr()).toMatch(
      /^error: .*plan\.md D1 judge preflight: gate 'g2' \[judge_input_path_unsafe\]/m,
    );
    expect(stderr()).toContain("gate 'g2' [judge_requirement_absence_check]");
    // The declared future input is not reported missing.
    expect(stderr()).not.toContain("gate 'g3'");
    expect(sdk.issueFindAllV1).not.toHaveBeenCalled();
    expect(sdk.issueGateVerificationDeployGatesV1).not.toHaveBeenCalled();
  });

  it('validate --plan reports lint findings', async () => {
    const dir = checkout();
    const plan = writeTemp('plan.md', LINT_PLAN, dir);
    const { ctx, stderr } = context();
    await validateGateFiles.call(ctx, {
      online: false,
      'require-techniques': false,
      plan,
    });
    expect(ctx.process.exitCode).toBe(1);
    expect(stderr()).toMatch(
      /^error: .*plan\.md D1 judge preflight: gate 'g2' \[judge_input_path_unsafe\]/m,
    );
    expect(sdk.issueFindAllV1).not.toHaveBeenCalled();
    expect(sdk.issueGateVerificationDeployGatesV1).not.toHaveBeenCalled();

    // The same plan, fixed, validates clean.
    const fixed = writeTemp(
      'fixed.md',
      LINT_PLAN.replace('../outside.ts', 'src/b.ts').replace(
        'Confirm the absence of hardcoded credentials',
        'returns the parsed rows in document order',
      ),
      dir,
    );
    const second = context();
    await validateGateFiles.call(second.ctx, {
      online: false,
      'require-techniques': false,
      plan: fixed,
    });
    expect(second.stderr()).toBe('');
    expect(second.ctx.process.exitCode).toBe(0);
    expect(second.stdout()).toContain(`${fixed}: ok (1 deliverables, 3 gates)`);
  });
});

// internal: the deploy request, its printed result, and levr gates diff.
describe('deploy request and result (internal)', () => {
  it('every deploy sends validate: true; --rename-reused sends rename_reused', async () => {
    lookupByIdentifier({ 'internal': UUID_1 });
    sdk.issueGateVerificationDeployGatesV1.mockResolvedValue(committed());
    const file = writeTemp('d.gates.yaml', VALID);
    const first = context();
    await deployGateFiles.call(first.ctx, DEPLOY_FLAGS, [file]);
    expect(sentBody(0).validate).toBe(true);
    expect(sentBody(0).rename_reused).toBeUndefined();
    const second = context();
    await deployGateFiles.call(
      second.ctx,
      { ...DEPLOY_FLAGS, 'rename-reused': true },
      [file],
    );
    expect(sentBody(1).rename_reused).toBe(true);
  });

  it('validate --online sends the governed change fields with the dry run', async () => {
    lookupByIdentifier({ 'internal': UUID_1 });
    sdk.issueGateVerificationDeployGatesV1.mockResolvedValue(
      committed({ committed: false, dry_run: true }),
    );
    const file = writeTemp('d.gates.yaml', VALID);
    const { ctx } = context();
    await validateGateFiles.call(
      ctx,
      {
        online: true,
        'require-techniques': false,
        'change-reason': 'the path moved',
        'change-reason-code': 'mis_authored',
        'change-ref': 'AC-D1-2',
      },
      file,
    );
    expect(ctx.process.exitCode).toBe(0);
    expect(sentBody()).toMatchObject({
      dry_run: true,
      validate: true,
      change_reason: 'the path moved',
      change_reason_code: 'mis_authored',
      change_ref: 'AC-D1-2',
    });
  });

  it('prints per-issue counts, readable warnings, advice and kept names', async () => {
    lookupByIdentifier({ 'internal': UUID_1 });
    sdk.issueGateVerificationDeployGatesV1.mockResolvedValue(
      committed({
        tests_by_deliverable: { 'internal': 2, 'internal': 1 },
        links_by_deliverable: { 'internal': 2, 'internal': 0 },
        expectation_warnings: [
          {
            code: 'EXPECTED_PROSE',
            deliverable: 'internal',
            test_name: 'Service file created',
            message: 'the expected result is a sentence',
          },
        ],
        advisories: [
          {
            code: 'standard_category_missing',
            deliverable: 'internal',
            test_name: '',
            message: 'no unit test gate',
          },
        ],
        disabled_rows: [
          {
            deliverable: 'internal',
            test_name: 'Mutation score',
            gate_type: 'mutation_score',
            warning:
              'its type mutation_score is switched off for this workspace',
            remedy: {
              enable: { hint: 'manage_gate_bindings(action: "create", ...)' },
              cli: { hint: "levr gates bindings set mutation_score '{}'" },
            },
          },
        ],
        names_kept: [
          {
            deliverable: 'internal',
            declared_name: 'New name',
            kept_name: 'Old name',
            test_id: UUID_2,
          },
        ],
      }),
    );
    const file = writeTemp('d.gates.yaml', VALID);
    const { ctx, stdout } = context();
    await deployGateFiles.call(ctx, DEPLOY_FLAGS, [file]);
    expect(ctx.process.exitCode).toBe(0);
    const lines = stdout().split('\n');
    const head = lines.findIndex((l) => l.startsWith('deployed:'));
    expect(lines.slice(head + 1, head + 3)).toEqual([
      '  internal: 2 gates, links created 2',
      '  internal: 1 gate, links created 0',
    ]);
    expect(stdout()).toContain(
      'warning Service file created (internal): the expected result is a sentence [EXPECTED_PROSE]',
    );
    expect(stdout()).not.toContain('{"code"');
    expect(stdout()).toContain(
      'advice internal: no unit test gate [standard_category_missing]',
    );
    expect(stdout()).toMatch(
      /name kept Old name.*declared as New name.*--rename-reused/,
    );
    // Review round 3 F-001: the switched-off type, its fix and its other way.
    expect(stdout()).toContain(
      'warning Mutation score (internal): its type mutation_score is switched off for this workspace\n  fix: levr gates bindings set mutation_score \'{}\'\n  or: manage_gate_bindings(action: "create", ...)',
    );
  });
});

describe('levr gates diff (internal)', () => {
  const DEPLOYED = `version: 1
issue: internal
gates:
  - id: g01
    name: Service file created
    technique: presence
    type: file_exists
    params: { path: apps/x/x.service.ts }
  - id: g02
    name: Old gate
    technique: presence
    type: file_exists
    params: { path: old.ts }
  - id: g03
    name: Control plane
    technique: state
    type: control_plane
    params: { issue_id: ${UUID_1}, expected_state: Done }
    description: ''
`;

  function served(yaml: string, unexportable: unknown[] = []) {
    sdk.issueGateVerificationGateFileV1.mockResolvedValue({
      data: { issue: 'internal', yaml, unexportable, split: [] },
      response: { status: 200 },
    });
  }

  it('says the file matches when every gate agrees, placeholders resolved', async () => {
    lookupByIdentifier({ 'internal': UUID_1 });
    served(DEPLOYED);
    const file = writeTemp(
      'd.gates.yaml',
      `version: 1
issue: internal
gates:
  - id: a
    name: service file created
    technique: presence
    type: file_exists
    params: { path: apps/x/x.service.ts }
  - id: b
    name: Old gate
    technique: presence
    type: file_exists
    params: { path: old.ts }
  - id: c
    name: Control plane
    technique: state
    type: control_plane
    params: { issue_id: "{this_issue_uuid}", expected_state: Done }
`,
    );
    const { ctx, stdout } = context();
    await diffGateFile.call(ctx, {}, file);
    expect(stdout()).toContain(`${file}: matches internal (3 gates)`);
    expect(ctx.process.exitCode).toBe(0);
  });

  it('lists added, removed, changed and uncomparable gates and exits 1', async () => {
    lookupByIdentifier({ 'internal': UUID_1 });
    served(DEPLOYED, [{ name: 'Guided check', reason: 'no gate file field' }]);
    const file = writeTemp(
      'd.gates.yaml',
      `version: 1
issue: internal
gates:
  - id: a
    name: Service file created
    technique: presence
    type: file_exists
    params: { path: apps/x/renamed.service.ts }
    required: false
    advisory_reason: later
  - id: n
    name: Brand new
    technique: presence
    type: file_exists
    params: { path: new.ts }
  - id: c
    name: Control plane
    technique: state
    type: control_plane
    params: { issue_id: "{this_issue_uuid}", expected_state: Done }
`,
    );
    const { ctx, stdout } = context();
    await diffGateFile.call(ctx, {}, file);
    expect(ctx.process.exitCode).toBe(1);
    expect(stdout()).toBe(
      [
        `${file} differs from internal:`,
        '~ Service file created',
        '    params: deployed {"path":"apps/x/x.service.ts"}, file {"path":"apps/x/renamed.service.ts"}',
        '    required: deployed true, file false',
        '    advisory_reason: deployed undefined, file "later"',
        '+ Brand new (in the file, not deployed)',
        '- Old gate (deployed, not in the file)',
        '? Guided check (deployed, cannot be compared: no gate file field)',
        '',
      ].join('\n'),
    );
  });

  it('agrees with a served file that names its own issue by placeholder (review H2)', async () => {
    lookupByIdentifier({ 'internal': UUID_1 });
    served(
      DEPLOYED.replace(`issue_id: ${UUID_1}`, 'issue_id: "{this_issue_uuid}"'),
    );
    const file = writeTemp(
      'd.gates.yaml',
      DEPLOYED.replace("    description: ''\n", ''),
    );
    const { ctx, stdout } = context();
    await diffGateFile.call(ctx, {}, file);
    expect(stdout()).toContain(`${file}: matches internal (3 gates)`);
    expect(ctx.process.exitCode).toBe(0);
  });

  it('says a split cluster is still one clustered test on the server (review round 2 M-4)', async () => {
    lookupByIdentifier({ 'internal': UUID_1 });
    sdk.issueGateVerificationGateFileV1.mockResolvedValue({
      data: {
        issue: 'internal',
        yaml: DEPLOYED,
        unexportable: [],
        split: [{ name: 'Presence cluster', gates: ['a', 'b'] }],
      },
      response: { status: 200 },
    });
    const file = writeTemp('d.gates.yaml', DEPLOYED);
    const { ctx, stdout } = context();
    await diffGateFile.call(ctx, {}, file);
    expect(ctx.process.exitCode).toBe(1);
    expect(stdout()).toContain(
      '! Presence cluster (deployed as one clustered test; the export splits it into 2 gates',
    );
  });

  it("resolves the file's own placeholder even when a {dN_uuid} stays (review round 2 L-1)", async () => {
    lookupByIdentifier({ 'internal': UUID_1 });
    served(DEPLOYED);
    const file = writeTemp(
      'd.gates.yaml',
      `${DEPLOYED.replace(`issue_id: ${UUID_1}`, 'issue_id: "{this_issue_uuid}"')}  - id: g04
    name: Sibling
    technique: state
    type: control_plane
    params: { issue_id: "{d2_uuid}", expected_state: Done }
`,
    );
    const { ctx, stdout } = context();
    await diffGateFile.call(ctx, {}, file);
    expect(stdout()).not.toContain('~ Control plane');
    expect(stdout()).toContain('+ Sibling');
  });

  it('refuses a name used twice instead of comparing one of them (review round 3 F-004)', async () => {
    lookupByIdentifier({ 'internal': UUID_1 });
    served(DEPLOYED);
    const file = writeTemp(
      'd.gates.yaml',
      `${DEPLOYED}  - id: g09
    name: SERVICE FILE CREATED
    technique: presence
    type: file_exists
    params: { path: other.ts }
`,
    );
    const { ctx, stderr } = context();
    await diffGateFile.call(ctx, {}, file);
    expect(ctx.process.exitCode).toBe(1);
    expect(stderr()).toContain(
      "gate name 'Service file created' is used more than once",
    );
  });

  it('shows a rename that keeps its checks as one renamed gate, any case of placeholder (review round 3 F-048, F-047)', async () => {
    lookupByIdentifier({ 'internal': UUID_1 });
    served(DEPLOYED);
    const file = writeTemp(
      'd.gates.yaml',
      DEPLOYED.replace('name: Old gate', 'name: Renamed gate').replace(
        `issue_id: ${UUID_1}`,
        'issue_id: "{THIS_ISSUE_UUID}"',
      ),
    );
    const { ctx, stdout } = context();
    await diffGateFile.call(ctx, {}, file);
    expect(stdout()).toContain(
      '~ Renamed gate (renamed from Old gate; same checks)',
    );
    expect(stdout()).not.toContain('+ Renamed gate');
    expect(stdout()).not.toContain('- Old gate');
    expect(stdout()).not.toContain('Control plane');
  });

  // Review round 4 (M-2, M-3, M-6, L-3, L-6, L-10): renames as the deploy
  // matches them, one to one.
  const TWO_SAME = `version: 1
issue: internal
gates:
  - id: g01
    name: A
    technique: presence
    type: file_exists
    params: { path: same.ts }
  - id: g02
    name: B
    technique: presence
    type: file_exists
    params: { path: same.ts }
`;
  const gateYaml = (
    name: string,
    extra = '',
  ) => `  - id: x${name.length}${name.charCodeAt(0)}
    name: ${name}
    technique: presence
    type: file_exists
    params: { path: same.ts }
${extra}`;

  it('reports a rename two deployed gates could be as ambiguous (M-2)', async () => {
    lookupByIdentifier({ 'internal': UUID_1 });
    served(TWO_SAME);
    const file = writeTemp(
      'd.gates.yaml',
      `version: 1\nissue: internal\ngates:\n${gateYaml('C')}`,
    );
    const { ctx, stdout } = context();
    await diffGateFile.call(ctx, {}, file);
    expect(ctx.process.exitCode).toBe(1);
    expect(stdout()).toContain(
      '! C (its checks match 2 deployed gates: A, B; the deploy refuses this as ambiguous',
    );
    expect(stdout()).not.toContain('renamed from');
  });

  it('reports two file gates contesting one deployed gate as ambiguous (M-2)', async () => {
    lookupByIdentifier({ 'internal': UUID_1 });
    served(`version: 1\nissue: internal\ngates:\n${gateYaml('A')}`);
    const file = writeTemp(
      'd.gates.yaml',
      `version: 1\nissue: internal\ngates:\n${gateYaml('C')}${gateYaml('Dee')}`,
    );
    const { ctx, stdout } = context();
    await diffGateFile.call(ctx, {}, file);
    expect(stdout()).toContain(
      '! C (its checks match a deployed gate another gate in the file also matches: A',
    );
    expect(stdout()).toContain('! Dee (');
    expect(stdout()).not.toContain('renamed from');
  });

  it('shows a policy change made with a rename (M-3), a number expected as text (L-6)', async () => {
    lookupByIdentifier({ 'internal': UUID_1 });
    served(
      `version: 1\nissue: internal\ngates:\n  - id: a\n    name: Old\n    technique: pattern\n    type: file_contains\n    params: { path: a.ts, keywords: [x] }\n    expected: '>= 1'\n`,
    );
    const file = writeTemp(
      'd.gates.yaml',
      `version: 1\nissue: internal\ngates:\n  - id: a\n    name: New\n    technique: pattern\n    type: file_contains\n    params: { path: a.ts, keywords: [x] }\n    expected: '>= 1'\n    required: false\n    advisory_reason: flaky\n`,
    );
    const { ctx, stdout } = context();
    await diffGateFile.call(ctx, {}, file);
    expect(stdout()).toContain(
      '~ New (renamed from Old; same checks)\n    required: deployed true, file false\n    advisory_reason: deployed undefined, file "flaky"',
    );
  });

  it('never offers a gate split out of a cluster as a rename (M-6)', async () => {
    lookupByIdentifier({ 'internal': UUID_1 });
    sdk.issueGateVerificationGateFileV1.mockResolvedValue({
      data: {
        issue: 'internal',
        yaml: `version: 1\nissue: internal\ngates:\n${gateYaml('Cluster (1)')}`,
        unexportable: [],
        split: [{ name: 'Cluster', gates: ['Cluster (1)'] }],
      },
      response: { status: 200 },
    });
    const file = writeTemp(
      'd.gates.yaml',
      `version: 1\nissue: internal\ngates:\n${gateYaml('Renamed step')}`,
    );
    const { ctx, stdout } = context();
    await diffGateFile.call(ctx, {}, file);
    expect(stdout()).toContain('+ Renamed step (in the file, not deployed)');
    expect(stdout()).not.toContain('renamed from');
  });

  it('reports a name the issue already has twice and still compares the rest (L-3)', async () => {
    lookupByIdentifier({ 'internal': UUID_1 });
    served(`${TWO_SAME.replace('name: B', 'name: a')}${gateYaml('Other')}`);
    const file = writeTemp(
      'd.gates.yaml',
      `version: 1\nissue: internal\ngates:\n${gateYaml('Other')}${gateYaml('A')}`,
    );
    const { ctx, stdout } = context();
    await diffGateFile.call(ctx, {}, file);
    expect(ctx.process.exitCode).toBe(1);
    expect(stdout()).toContain(
      '! A (2 deployed gates share this name; a deploy is refused with GATE_NAME_DUPLICATE_EXISTING',
    );
    expect(stdout()).not.toContain('Other');
  });

  it('refuses a file with no issue before any request', async () => {
    const file = writeTemp('d.gates.yaml', VALID.replace('issue: internal\n', ''));
    const { ctx, stderr } = context();
    await diffGateFile.call(ctx, {}, file);
    expect(ctx.process.exitCode).toBe(1);
    expect(stderr()).toContain('has no issue');
    expect(sdk.issueGateVerificationGateFileV1).not.toHaveBeenCalled();
  });
});

// Review round 2 M-7: validate --plan applies the gate-count and technique floors.
describe('validate --plan floors', () => {
  it('--min-gates and --require-techniques apply to each deliverable', async () => {
    const dir = tempDir();
    mkdirSync(path.join(dir, '.git'));
    const plan = writeTemp(
      'plan.md',
      `# Floors

## D1: One gate

| # | Gate | Technique | Type | Params | Expected | Required |
|---|------|-----------|------|--------|----------|----------|
| G1 | Module exists | presence | file_exists | {"path": "src/a.ts"} | EXISTS | |
`,
      dir,
    );
    const { ctx, stderr } = context();
    await validateGateFiles.call(ctx, {
      online: false,
      'require-techniques': true,
      'min-gates': 3,
      plan,
    });
    expect(ctx.process.exitCode).toBe(1);
    expect(stderr()).toMatch(/plan\.md D1: .*3/);
    expect(stderr()).toMatch(/plan\.md D1: .*pattern/);
  });
});

describe('validate --plan, round 3', () => {
  it('a {dN_uuid} placeholder does not fail the floors (review round 3 F-003)', async () => {
    const dir = tempDir();
    mkdirSync(path.join(dir, '.git'));
    const plan = writeTemp(
      'plan.md',
      `# Placeholders

## D1: First

| # | Gate | Technique | Type | Params | Expected | Required |
|---|------|-----------|------|--------|----------|----------|
| G1 | Sibling state | state | control_plane | {"issue_id": "{d2_uuid}", "expected_state": "Done"} | PASS | |

## D2: Second

| # | Gate | Technique | Type | Params | Expected | Required |
|---|------|-----------|------|--------|----------|----------|
| G1 | Own state | state | control_plane | {"issue_id": "{this_issue_uuid}", "expected_state": "Done"} | PASS | |
`,
      dir,
    );
    const { ctx, stderr } = context();
    await validateGateFiles.call(ctx, {
      online: false,
      'require-techniques': false,
      'min-gates': 1,
      plan,
    });
    expect(stderr()).toBe('');
    expect(ctx.process.exitCode).toBe(0);
  });

  it('refuses a plan whose bundle names gate files, as deploy --plan does (review round 3 F-050)', async () => {
    const dir = tempDir();
    mkdirSync(path.join(dir, '.git'));
    mkdirSync(path.join(dir, 'deliverables'));
    writeFileSync(
      path.join(dir, 'deliverables/D1.md'),
      '---\nx-levr-gates: D1.gates.yaml\n---\n# D1\n',
    );
    writeFileSync(path.join(dir, 'deliverables/D1.gates.yaml'), VALID);
    const plan = writeTemp(
      'plan-internal.md',
      `# Plan

## D1: First

| # | Gate | Technique | Type | Params | Expected | Required |
|---|------|-----------|------|--------|----------|----------|
| G1 | Module exists | presence | file_exists | {"path": "src/a.ts"} | EXISTS | |
`,
      dir,
    );
    const { ctx, stderr } = context();
    await validateGateFiles.call(ctx, {
      online: false,
      'require-techniques': false,
      plan,
    });
    expect(ctx.process.exitCode).toBe(1);
    expect(stderr()).toContain('one gate source');
  });
});

// internal amendment B5: validate --plan reads the plan's Touches table.
describe('validate --plan reachability (B5)', () => {
  it('refuses a symbol_referenced gate whose consumer arrives in another deliverable', async () => {
    const dir = tempDir();
    mkdirSync(path.join(dir, '.git'));
    mkdirSync(path.join(dir, 'src'));
    writeFileSync(
      path.join(dir, 'src/helper.ts'),
      'export function helper() {}\n',
    );
    const plan = writeTemp(
      'plan.md',
      `# Reachability plan

## Touches

| Deliverable | Files |
|---|---|
| D1 | \`src/helper.ts\` + \`.test.ts\` |
| D2 | \`src/caller.ts\` |

## D1: The helper

| # | Gate | Technique | Type | Params | Expected | Required |
|---|------|-----------|------|--------|----------|----------|
| G1 | Helper exists | presence | file_exists | {"path": "src/helper.ts"} | EXISTS | |
| G2 | Helper is used | structure | symbol_referenced | {"symbol": "helper", "scope": "src"} | exit 0 | |
`,
      dir,
    );
    const { ctx, stderr } = context();
    await validateGateFiles.call(ctx, {
      online: false,
      'require-techniques': false,
      plan,
    });
    expect(ctx.process.exitCode).toBe(1);
    expect(stderr()).toMatch(
      /^error: .*plan\.md D1 gate lint: gate 'g2' \[symbol_referenced_no_consumer\]/m,
    );
  });
});
