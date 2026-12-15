import { buildCommand } from '@stricli/core';

/**
 * [issue:internal] `levr gates bindings add|set <gate_key> [config-json]`:
 * one binding from the command line, sent through the same import as
 * `levr gates bindings import`. The two differ only in what they do to a
 * stored row that differs: `add` refuses it, `set` replaces it.
 */

const ROWS = `One line for the binding, as \`levr gates bindings import\` prints it:
  create   not stored yet; created
  exists   stored exactly so; nothing to do
  update   the disabled placeholder a workspace starts with; filled in
           (a binding a person switched off with \`set --disable\` is
           kept: it differs, and only \`set\` replaces it)`;

const SHARED = `The config is a JSON object, nested: {"cmd":{"test":{"unit":"..."}}},
never the flat {"cmd.test.unit":"..."} (refused). Single-quote it in the
shell so the shell leaves the quotes and braces alone. Without a config,
--disable switches the gate off for the scope (enabled false, config {}).

A config that holds a credential does not belong on the command line,
where the shell history, \`ps\` and a CI log with \`set -x\` keep it: give
it with --config-file <path>, or --config-file - to read it from stdin,
instead of the argument (not both). Better still, keep the secret in an
environment variable the command reads when it runs.

The binding is checked here first: bad JSON, a non-object, a flat dotted
key, or --path-prefix without --repo-key exits 2 and sends nothing.
--dry-run shows the plan and writes nothing.

A test command (cmd.test.unit, cmd.test.e2e) needs {test_file} where the
gate's test file goes, e.g. "npx vitest run {test_file}". Without it every
gate of that type runs the whole command, and a warning says so.

Owner or Admin only.`;

function parameters() {
  return {
    positional: {
      kind: 'tuple' as const,
      parameters: [
        {
          parse: String,
          brief: 'The gate type key (e.g. typecheck, unit_test_pass)',
          placeholder: 'gate_key',
          optional: false as const,
        },
        {
          parse: String,
          brief: "The binding config as a JSON object, single-quoted: '{...}'",
          placeholder: 'config-json',
          optional: true as const,
        },
      ] as const,
    },
    flags: {
      'workspace-id': {
        kind: 'parsed' as const,
        parse: String,
        brief:
          'Workspace ID: needed with a login token and several workspaces; a personal access token is bound to its own',
        placeholder: 'uuid',
        optional: true as const,
      },
      'repo-key': {
        kind: 'parsed' as const,
        parse: String,
        brief: 'Bind for this repository only (default: workspace-wide)',
        placeholder: 'key',
        optional: true as const,
      },
      'path-prefix': {
        kind: 'parsed' as const,
        parse: String,
        brief: 'Bind for this path in the repository (needs --repo-key)',
        placeholder: 'prefix',
        optional: true as const,
      },
      'config-file': {
        kind: 'parsed' as const,
        parse: String,
        brief:
          'Read the config JSON from this file (- for stdin) instead of the argument',
        placeholder: 'path',
        optional: true as const,
      },
      disable: {
        kind: 'boolean' as const,
        optional: true as const,
        brief: 'Switch the gate off for the scope (enabled false)',
      },
      'dry-run': {
        kind: 'boolean' as const,
        default: false,
        brief: 'Preview the plan; write nothing',
      },
    },
    aliases: { w: 'workspace-id' as const },
  };
}

export const gatesBindingsAddCommand = buildCommand({
  docs: {
    brief: 'Create one gate binding (never replaces a stored one)',
    fullDescription: `Create the workspace's binding of one gate type: the command its slots run,
for the whole workspace or for one repository (--repo-key) and path
(--path-prefix).

${ROWS}
A stored binding that differs is NOT changed: the command exits 1 and says
so. Use \`levr gates bindings set\` to replace it.

${SHARED}

Exit code 0 on success; 1 when a different binding is stored, the server
refuses (403, 400) or the request fails; 2 for a binding refused here.

Examples:
  levr gates bindings add typecheck '{"cmd":{"typecheck":"yarn typecheck"}}'
  levr gates bindings add unit_test_pass '{"cmd":{"test":{"unit":"yarn test {test_file}"}}}' --repo-key web --dry-run
  levr gates bindings add lint --disable --repo-key docs
  levr gates bindings add secret_scan --config-file secret-scan.json`,
  },
  parameters: parameters(),
  loader: async () => {
    const { gatesBindingsAddHandler } = await import('./bindingsHandler.js');
    return gatesBindingsAddHandler;
  },
});

export const gatesBindingsSetCommand = buildCommand({
  docs: {
    brief: 'Create or replace one gate binding',
    fullDescription: `Create the workspace's binding of one gate type, or replace the stored one
at the same scope: the whole workspace, or one repository (--repo-key) and
path (--path-prefix). Other bindings are never touched.

${ROWS}
  replace  stored differently; replaced. What changed is printed: the
           enabled flag, and the config keys added, removed or changed.
           Config values are never printed (a command can hold a
           credential); \`levr gates bindings export\` shows them.
           \`set --disable\` on a gate still off from the start is a
           replace too: nothing changes, but the switch-off is recorded as
           yours, so a later add, import or setup leaves it off.

${SHARED}

Exit code 0 on success; 1 when the server refuses (403, 400) or the request
fails; 2 for a binding refused here.

Examples:
  levr gates bindings set typecheck '{"cmd":{"typecheck":"yarn typecheck"}}'
  levr gates bindings set unit_test_pass '{"cmd":{"test":{"unit":"yarn vitest run {test_file}"}}}' --repo-key web
  levr gates bindings set spec_conformance '{"judge":"codex"}' --dry-run
  levr gates bindings set secret_scan --disable
  levr gates bindings set lint --config-file - < lint-binding.json`,
  },
  parameters: parameters(),
  loader: async () => {
    const { gatesBindingsSetHandler } = await import('./bindingsHandler.js');
    return gatesBindingsSetHandler;
  },
});
