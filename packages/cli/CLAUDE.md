# levr-cli

The command-line interface for Levr. Designed for both local development and CI/CD pipelines.

See [arch.md](arch.md) for architecture, component diagrams, auth flows, and data flow details.

## Conventions

- **SDK for data, raw fetch for auth** — data API calls (import, etc.) go through `@levr-one/sdk` (the public SDK, `packages/sdk-public`, internal); auth requests (OAuth token exchange, device flow, token refresh) use raw `fetch` against the auth server since the SDK doesn't cover OAuth endpoints
- **Stricli context pattern** — handlers receive `this: LocalContext` for testability (process, logger are injectable)
- **Bundled workspaces** — `@levr-one/sdk`, `@levr/ci-env`, and `@levr/mcp-harnesses` are bundled into `dist/` at build time via tsdown `noExternal: [/^@testlm\//, /^@levr\/sdk(\/|$)/]` (D4/internal, internal, internal — REGEXES that also match subpaths, because mcp-harnesses is imported via its `/node` subpath and an exact-name match misses it; a missed `@levr-one/sdk/client` would stay external and crash the published CLI), so the published `@levr-one/cli` is self-contained (no `@levr/*` or `@levr-one/sdk` runtime deps, no shipped `.d.ts`). The CLI never resolves the internal SDK (`packages/sdk`): `@levr-one/sdk` carries only the operations in `apps/sdk-codegen/profiles/public.json`, so a new CLI endpoint means adding its operationId there and running `yarn gen:sdk`. They still must be built first (the bundler consumes their `dist/`). `@stricli/*`, `@clack/prompts`, `chalk`, `jsonc-parser`, `open`, `ora`, `zod` stay external runtime deps (deps of bundled packages MUST be declared here or rolldown half-inlines them — jsonc-parser's CJS internals broke at runtime when undeclared).
- **Colocated tests** — all test files live next to their source (e.g., `pushHandler.test.ts`, `resolve-token.test.ts`)
- **Context injection for tests** — test handlers by binding a mock `LocalContext` via `.call(mockContext, ...)`

## Bundle size ceiling (`MAX_CLI_BUNDLE_BYTES`)

`scripts/check-cli-bundle.ts` fails when the built `dist/` is larger than `MAX_CLI_BUNDLE_BYTES` (internal). The ceiling is a measured baseline plus 30% headroom, so normal CLI growth fits; it exists to catch the SDK becoming un-tree-shaken again. PR CI runs it in `e2e-tests` right after building the CLI, and export-levr runs it again before each release (internal). When a legitimate CLI change crosses it, bump it in the same PR:

1. Build: `yarn turbo run build --filter=@levr-one/cli...`
2. Measure: `find packages/cli/dist -type f -printf '%s\n' | awk '{s+=$1} END {print s}'`
3. Set `MAX_CLI_BUNDLE_BYTES` to that number plus 30%, rounded up to the next KB (1024 bytes).
4. Put the new baseline in bytes, the commit SHA you measured at, and one sentence on why the CLI grew in the commit message. Do not add them to the comment above the constant: a history kept there conflicted on every concurrent bump (internal). The current baseline is in the message of the last commit that changed the constant: `git log -1 -G'MAX_CLI_BUNDLE_BYTES = ' -- scripts/check-cli-bundle.ts`.

## `mcp add` flags

| Flag                 | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--client <id,…>`    | install into these harness ids (repeatable or comma-separated)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `--all`              | install into every detected, installable client                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `--yes`, `-y`        | non-interactive; auto-select detected clients                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `--dry-run`          | show the changes without writing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `--scope <s>`        | `user` (default) · `project` · `local` (internal)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `--url <url>`        | explicit MCP URL (overrides `LEVR_MCP_URL` / derivation)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `--preapprove-tools` | non-interactive opt-in: also add per-tool allow entries for Levr's non-destructive tools (`LEVR_PREAPPROVED_TOOLS`) to the client's permission file — Claude Code, Cursor, Zed only; disclosure (file, who it is shared with for `project`/`local`, entries, undo) printed to stderr first (internal). Interactive runs ask instead, default Yes; Ctrl+C stops the offer for every remaining client. A failed write exits 1 when this flag was passed (an interactive No and `--dry-run` never do). Cursor: only appends to an existing `mcpAllowlist` — never creates it (it would replace the Settings allowlist); reported as "permissions not added", exit 0. Claude Code's user file follows `CLAUDE_CONFIG_DIR` (`$CLAUDE_CONFIG_DIR/settings.json`) |

**`add.ts` must keep taking `HarnessScope` via the `import type` FORM.** Under
`verbatimModuleSyntax` an inline `import { type X }` still emits the import, so
`import { type HarnessScope }` would pull the harness catalog into the chunk
`app.ts` loads eagerly — costing `levr push` in CI the lazy-load property the
whole command layout exists to preserve. Only `import type { … }` is erased.

The unsupported-scope policy lives in `installSelected` (`src/mcp/run.ts`) and
keys on `namedIds`: a client the user typed with `--client` FAILS when it cannot
honor the requested scope, while one swept in by `--all` or a multiselect falls
back to `defaultScope(harness)` and records `fallbackFrom` so the report can say
so. Never make a fallback silent.

## Environment Variables

| Variable                    | Description                                                                                                                                                                                                                                              | Default                |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `LEVR_TOKEN`                | Personal access token or OAuth access token for CI / headless use, told apart by shape                                                                                                                                                                   |                        |
| `LEVR_URL`                  | API base URL. Resolution: `--url` flag > `LEVR_URL` > `api_url` stored at login > default (internal)                                                                                                                                                     | `https://api.levr.one` |
| `LEVR_AUTH_URL`             | Auth server URL (browser PKCE consent page only). Derived from the API URL for known hosts (`api.levr.one`/`api.levr.now`) when unset; unrecognized hosts (localhost stacks) require it explicitly                                                       | derived                |
| `LEVR_MCP_URL`              | MCP server URL written by `levr mcp add` (internal). Derived from the API URL when unset: known hosts map to the app-host OAuth resource (`ai.levr.<env>/api/v1/mcp` — NOT the bare api host, RFC 9728 resource-identity), others get `<api-url>/v1/mcp` | derived                |
| `LEVR_TEAM_ID`              | Default team ID (optional; server resolves from automation source or workspace default)                                                                                                                                                                  |                        |
| `LEVR_SOURCE`               | Default automation source name                                                                                                                                                                                                                           |                        |
| `LEVR_AUTOMATION_SOURCE_ID` | UUID of an existing automation source (`levr push -a`). Sent to `POST /v1/imports` as `automation_source_id` INSTEAD of the name — the server takes exactly one; never creates a source (internal)                                                       |                        |
| `LEVR_ENV_FILE`             | Path to a `.env` to read instead of `./.env` (absolute, or relative to cwd). Unlike the implicit `.env`, a path named here that does not exist is an ERROR, not a silent skip                                                                            | `.env`                 |

### `.env` loading

The CLI reads a `.env` from the working directory at startup
(`src/utils/load-env-file.ts`, called first in `src/bin/cli.ts` — every
`process.env` read in this package is inside a function, so a body statement
there beats all of them).

Two rules, both load-bearing and both mutation-tested:

- **Only `LEVR_`-prefixed keys are applied.** This parses with `dotenv.parse`
  rather than calling `dotenv.config()`, which would merge EVERY key into
  `process.env`. A checkout's `.env` routinely carries variables that change how
  Node itself behaves — `NODE_TLS_REJECT_UNAUTHORIZED`, `HTTP_PROXY`,
  `NODE_OPTIONS` — and none of those are ours to apply just because someone ran
  the CLI in that directory. The `LEVR_` namespace is what makes an unrelated
  project's `.env` inert here.
- **A real environment variable always wins.** An already-set key is left alone,
  so `LEVR_URL=… levr push` still overrides the file and CI variables are never
  shadowed by a checked-in `.env`. The file is a default, not an override.

A missing `.env` is normal and silent. A missing `LEVR_ENV_FILE` throws — naming
a file and getting silence hides a typo'd path, which is the one case where
quiet failure costs more than it saves.

**Worktree tip.** The CLI does NOT read `~/.tq/config.json` — that file belongs
to the `yarn tq:*` dev tooling and the stdio MCP servers (`@levr-one/auth`), a
separate config system with a different default. `dist/cli.js` defaults to
PRODUCTION (`https://api.levr.one`), so a dev running it from a worktree without
`LEVR_URL` set is talking to prod. Point it at the worktree with a `.env`:

```
LEVR_URL=http://localhost:8280       # apps/backender/.env API_BASE_URL
LEVR_AUTH_URL=http://localhost:3221  # apps/backender/.env AUTH_URL
```

Ports are assigned per worktree — read them from that worktree's
`apps/backender/.env` rather than copying the numbers above.

## ESLint Rules

Uses `typescript-eslint` with `recommendedTypeChecked` plus Prettier:

- `@typescript-eslint/no-floating-promises: warn`
- `@typescript-eslint/no-unsafe-argument: warn`
- `@typescript-eslint/no-unused-vars: error` (with `_` prefix ignored)

## Development

```bash
# Build — from the repo root. Turbo's `^build` builds the bundled workspaces
# (@levr-one/sdk, @levr/ci-env, @levr/mcp-harnesses, ...) first, cached.
# A bare `yarn build` in packages/cli bypasses that and bundles whatever
# (possibly stale) dist/ those workspaces already have.
yarn turbo run build --filter=@levr-one/cli

# Watch mode (in packages/cli, after the build above has built the deps)
yarn dev

# Run the dev build — set LEVR_URL first (see "Worktree tip"), else it hits prod
node packages/cli/dist/cli.js --help

# Run tests
yarn test

# Lint
yarn lint

# Format
yarn format

# Type check
yarn typecheck
```

## Known Issues

- **Zod file validation bypass** — The generated Zod schema defines `file` as `z.string()` instead of `z.instanceof(Blob)`, so the request validator is bypassed for the import endpoint. Tracked as a code-gen follow-up.

## Related Documentation

- [arch.md](arch.md) — architecture, component diagrams, auth flows, data flow
- [README.md](README.md) — user-facing documentation with usage examples and CI snippets
- [CLI Plan (Plan 3)](../../specs/plans/tq-cli/tq-cli-plan3-cli-tool.md) — implementation plan
- [CLI Overview](../../specs/plans/tq-cli/tq-cli-overview.md) — high-level project overview
