# levr-cli Architecture

## Component Diagram

```
┌─────────────────────────────────────────────────────┐
│                    levr-cli                         │
│                                                     │
│  ┌─────────┐  ┌─────────────┐  ┌────────────────┐  │
│  │ Stricli │  │   Commands  │  │   Auth Layer   │  │
│  │  (app)  │→ │ push, auth  │  │ PKCE, device,  │  │
│  │         │  │   handlers  │  │ PAT, refresh   │  │
│  └─────────┘  └──────┬──────┘  └───────┬────────┘  │
│                      │                 │            │
│               ┌──────▼──────┐   ┌──────▼────────┐  │
│               │  @levr-one/sdk  │   │  raw fetch    │  │
│               │ (data API)  │   │  (OAuth API)  │  │
│               └──────┬──────┘   └──────┬────────┘  │
└──────────────────────┼─────────────────┼────────────┘
                       │                 │
              ┌────────▼────┐    ┌───────▼──────┐
              │  Backender  │    │  Backender   │
              │  /v1/       │    │  /v1/oauth/  │
              │  imports    │    │  token,      │
              │             │    │  device      │
              └─────────────┘    └──────┬───────┘
                                       │
                                ┌──────▼──────┐
                                │  Auth-Web   │
                                │  /oauth/    │
                                │  authorize  │
                                │  /device    │
                                └─────────────┘
```

## Directory Structure

```
src/
├── bin/
│   └── cli.ts              # Entry point: Stricli run + the hidden `__complete` tab-completion route
├── commands/
│   ├── push.ts             # Push command definition (flags, args)
│   ├── pushHandler.ts      # Push command handler
│   ├── pushHandler.test.ts # Push handler tests
│   └── auth/
│       ├── login.ts        # Login command definition
│       ├── loginHandler.ts # Login handler (PKCE + device flow)
│       ├── logout.ts       # Logout command definition
│       ├── logoutHandler.ts
│       ├── status.ts       # Auth status command definition
│       └── statusHandler.ts
├── auth/
│   ├── resolve-token.ts    # Auth resolution: LEVR_TOKEN > stored JWT
│   ├── credentials.ts      # Credential storage (~/.config/levr/)
│   ├── pkce.ts             # PKCE challenge generation
│   ├── localhost-server.ts # Localhost callback server for PKCE
│   ├── device-flow.ts      # Device code polling flow
│   ├── token-refresh.ts    # JWT token refresh logic
│   └── login-renewer.ts    # Keeps a stored login alive in push and gates commands
├── utils/
│   ├── env.ts              # Environment variable helpers (LEVR_URL, LEVR_TOKEN, etc.)
│   ├── sdk-client.ts       # SDK client config + uploadImport wrapper
│   ├── ci-detect.ts        # CI environment detection
│   ├── logger.ts           # Logger (info/success/error/warning/debug)
│   ├── sleep.ts            # Sleep utility
│   └── index.ts            # Re-exports
├── types/
│   ├── auth-types.ts       # ResolvedAuth, StoredCredentials, OAuthTokenResponse, DeviceAuthorizationResponse
│   └── push-types.ts       # PushCommandFlags, CiMetadata
├── app.ts                  # Stricli app config and command tree
├── completion.ts           # Shell tab-completion helper (levr __complete)
└── context.ts              # LocalContext interface and builder
```

## Auth Flow Diagrams

### PKCE Browser Flow (default: `levr auth login`)

```
CLI                         Browser               Auth-Web              Backender
 │                             │                     │                     │
 │  1. Generate PKCE pair      │                     │                     │
 │     (verifier + challenge)  │                     │                     │
 │  2. Generate state nonce    │                     │                     │
 │  3. Start localhost:random  │                     │                     │
 │                             │                     │                     │
 │  4. open(authorize URL)────▶│                     │                     │
 │                             │  GET /oauth/authorize?                    │
 │                             │  client_id=3&       │                     │
 │                             │  redirect_uri=      │                     │
 │                             │  http://127.0.0.1:  │                     │
 │                             │  {port}/callback&   │                     │
 │                             │  code_challenge=... │                     │
 │                             │  state=... ────────▶│                     │
 │                             │                     │  User logs in +     │
 │                             │                     │  grants consent     │
 │                             │                     │                     │
 │                             │  302 redirect ◀─────│                     │
 │                             │  → 127.0.0.1:{port} │                     │
 │                             │  /callback?code=    │                     │
 │  5. Receive callback ◀──────│  &state=...         │                     │
 │     (validate state)        │                     │                     │
 │                             │                     │                     │
 │  6. POST /v1/oauth/token ──────────────────────────────────────────────▶│
 │     grant_type=authorization_code                                       │
 │     code=..., code_verifier=...                                         │
 │                                                                         │
 │  7. { access_token, refresh_token, expires_in } ◀───────────────────────│
 │                                                                         │
 │  8. GET /v1/auth/profile (via SDK) ─────────────────────────────────────▶│
 │     → extract email                                                     │
 │                                                                         │
 │  9. Save credentials to                                                 │
 │     ~/.config/levr/credentials.json (0600)                              │
```

### Device Code Flow (`levr auth login --device-code`)

```
CLI                                Auth-Web              Backender
 │                                    │                     │
 │  1. POST /v1/oauth/device/authorize ────────────────────▶│
 │     client_id=3, scope=read:own write:own                │
 │                                                          │
 │  2. { device_code, user_code, ◀──────────────────────────│
 │       verification_uri,                                  │
 │       expires_in, interval }                             │
 │                                                          │
 │  3. Display to user:                                     │
 │     "Visit: {verification_uri}"                          │
 │     "Enter code: {user_code}"    │                       │
 │                                  │                       │
 │                           User visits URL,               │
 │                           enters code,                   │
 │                           approves ─────────────────────▶│
 │                                                          │
 │  4. Poll: POST /v1/oauth/token ─────────────────────────▶│
 │     grant_type=device_code                               │
 │     device_code=...                                      │
 │                                                          │
 │     ◀── 400 { error: "authorization_pending" } ─────────│
 │     (retry after interval)                               │
 │     ...                                                  │
 │     ◀── 200 { access_token, refresh_token } ────────────│
 │                                                          │
 │  5. Save credentials (same as PKCE step 9)              │
```

### PAT Path (`LEVR_TOKEN` env var)

```
CLI                                 Backender
 │                                     │
 │  resolveToken():                    │
 │    LEVR_TOKEN present → use directly│
 │                                     │
 │  SDK call with Bearer token ───────▶│
 │    (PAT validated by middleware)     │
 │                                     │
```

## Data Flow — `levr push`

```
                    CLI                                           Backender
┌──────────────────────────────────────────┐    ┌─────────────────────────────────────┐
│                                          │    │                                     │
│  1. resolveToken()                       │    │                                     │
│     → PAT or JWT                         │    │                                     │
│                                          │    │                                     │
│  2. Validate file                        │    │                                     │
│     → exists, ≤50MB                      │    │                                     │
│                                          │    │                                     │
│  3. Resolve team ID (optional)            │    │                                     │
│     → --team-id flag > LEVR_TEAM_ID env  │    │                                     │
│     → server fallback: automation source │    │                                     │
│       team > workspace default team      │    │                                     │
│                                          │    │                                     │
│  4. Resolve source (required)            │    │                                     │
│     → UUID: -a flag > LEVR_AUTOMATION_   │    │                                     │
│       SOURCE_ID env; else name: --source │    │                                     │
│       > LEVR_SOURCE > CI auto-detect     │    │                                     │
│                                          │    │                                     │
│  5. Collect CI metadata                  │    │                                     │
│     → getCiMetadata() from env vars      │    │                                     │
│                                          │    │                                     │
│  6. configureClient(auth)                │    │                                     │
│     → sets SDK baseUrl + auth header     │    │                                     │
│                                          │    │                                     │
│  7. uploadImport() via SDK ─────────────────▶│  POST /v1/imports                    │
│     multipart/form-data:                 │    │    (multipart/form-data)             │
│     - file (Blob)                        │    │                                     │
│     - team_id? (optional)                │    │  7b. Resolve team_id:                │
│     - format? (auto-detect if omitted)   │    │      explicit > automation source >  │
│     - run_name?                          │    │      workspace default               │
│     - automation_source (name) OR        │    │                                      │
│       automation_source_id (UUID)        │    │  8. Parse file (JUnit/Gherkin/       │
│     - import_metadata? (JSON string)     │    │     Cucumber JSON, CTRF)             │
│                                          │    │                                      │
│                                          │    │  8b. Resolve source: by id (must     │
│                                          │    │      exist), or find-or-create by    │
│                                          │    │      name only AFTER the parse       │
│                                          │    │                                      │
│                                          │    │  9. Build import:                    │
│                                          │    │     - Create/match suites + tests    │
│                                          │    │     - Create run + run_results       │
│                                          │    │     - Store import_metadata →        │
│                                          │    │       run.source JSONB               │
│                                          │    │                                     │
│      Prefer: respond-async               │    │  202 { job_id } once queued; steps   │
│                                          │    │  8 and 9 run in the background       │
│                                          │    │                                      │
│  10. Print job id + status URL           │    │                                      │
│      → without --wait: exit 0            │    │                                      │
│                                          │    │                                      │
│  11. --wait (implied by --artifacts and  │    │                                      │
│      --output-results): read             │    │                                      │
│      GET /v1/imports/:id until it ends   │    │                                      │
│      or --wait-timeout runs out (exit 3) │    │                                      │
│                                          │    │                                      │
│  12. Display results ◀──────────────────────│  { status, format, result: {          │
│      - Format detected                   │    │    run_id, stats, warnings } }       │
│      - Tests created/updated             │    │                                     │
│      - Run ID                            │    └─────────────────────────────────────┘
│      - Warnings (if any)                 │
│      - CI label                          │
│      - Verbose: full stats breakdown     │
│                                          │
└──────────────────────────────────────────┘
```

## Token Lifecycle

```
JWT (from PKCE or device flow):
  ├── access_token  — 1 day TTL
  ├── refresh_token — 30 day TTL
  └── Stored at: ~/.config/levr/credentials.json (mode 0600)

Refresh logic (resolve-token.ts → token-refresh.ts):
  1. Read stored credentials
  2. If expires_at - 5min < now → refresh
  3. POST /v1/oauth/token { grant_type: refresh_token }
  4. On success → update credentials file, unless a login or logout changed
     it while the request ran
  5. 400/401 `invalid_grant` (the refresh token is dead) → delete
     credentials, return null (resolve-token asks for `levr auth login`)
  6. Anything else (5xx, 429, another error code, a proxy's page, a
     network error, an unusable success body) → keep credentials, throw
     (the next command retries). Same rule as the web client.
  7. A request that gets no reply in 20 s is given up, as in 6

During a long command (login-renewer.ts; push, gates run/wait/status/judge):
  - The stored login is renewed before a request when step 2 says so, and the
    new token goes on the session the SDK client reads
  - After a failed renewal `push`, `gates run` and `gates judge` go on with the
    token they hold. In `gates status`, `gates wait` and `gates ci-run` the
    call that asked for the renewal fails (`gates wait` counts it as one failed
    poll)
  - A failed renewal is tried again after 2.5 minutes (the server allows 5
    uses of one refresh token in 10 minutes), or once after 3 s when no reply
    came: the server takes a spent refresh token again for 30 s only
  - A login stored meanwhile for another user or server is not taken over
  - LEVR_TOKEN is never renewed
  - `levr push` starts no renewal in the last 20 s before --wait-timeout

PAT (from LEVR_TOKEN env var):
  ├── No expiry management by CLI (server-side validation)
  └── No local storage needed

Credentials file format:
  {
    version: 1,
    api_url: "https://api.levr.one",
    access_token: "eyJ...",
    refresh_token: "...",
    expires_at: "2026-02-14T...",
    user: { id: "uuid", email: "user@...", workspace_id: "uuid" }
  }
```

## CI Detection

Lightweight detection via environment variables (no runtime dependency). Supports:

| Provider        | Detection env var     | Source name derivation                                           |
| --------------- | --------------------- | ---------------------------------------------------------------- |
| GitHub Actions  | `GITHUB_ACTIONS=true` | `GITHUB_REPOSITORY` + `GITHUB_WORKFLOW`                          |
| GitLab CI       | `GITLAB_CI=true`      | `CI_PROJECT_PATH` + `CI_JOB_NAME`                                |
| CircleCI        | `CIRCLECI=true`       | `CIRCLE_PROJECT_USERNAME/CIRCLE_PROJECT_REPONAME` + `CIRCLE_JOB` |
| Jenkins         | `JENKINS_URL` set     | `JOB_NAME`                                                       |
| Azure Pipelines | `TF_BUILD=True`       | `BUILD_REPOSITORY_URI` + `BUILD_DEFINITIONNAME`                  |
| Generic         | `CI=true` or `CI=1`   | "CI"                                                             |

Source resolution: a UUID (`--automation-source` flag > `LEVR_AUTOMATION_SOURCE_ID` env) is sent as `automation_source_id` and wins; otherwise the name (`--source` flag > `LEVR_SOURCE` env > CI auto-detect) is sent as `automation_source`. With neither, `levr push` exits 1 before uploading (internal R2, internal). Both go to `POST /v1/imports`; the old `POST /v1/automation-run/ingest` is a deprecated server-side adapter the CLI no longer calls.

CI metadata (`CiMetadata`) is sent as `import_metadata` (JSON string) and stored on `run.source` JSONB in the database.

## Security Model

- **PKCE** — SHA-256 code challenge (86-char verifier from 64 random bytes); prevents authorization code interception
- **State parameter** — random 32-hex nonce validated on callback; prevents CSRF
- **Localhost binding** — callback server binds to `127.0.0.1` only (not `0.0.0.0`)
- **File permissions** — credentials stored with `0600` (owner read/write only)
- **No secrets in binary** — OAuth client is public (client_id=3, no client_secret); all secrets are server-side
- **Refresh token handling** — only an `invalid_grant` refusal deletes the credentials and forces re-login; any other failure keeps them, so a server or network hiccup never signs the user out (internal)
