#!/usr/bin/env node
import { buildContext } from "./context-DM60OOvm.js";
import { COMPLETION_SHELLS } from "./completionHandler-CQMdpN_f.js";
import { DEFAULT_TRANSFER_LIMITS, TABULAR_FORMATS, TABULAR_IMPORT_FORMATS, TRANSFER_ENTITIES } from "./formats-v_VTIIlk.js";
import { COVERAGE_DEFAULT_EXCLUDES } from "./coverage-defaults-CqNyOzFe.js";
import "./gate-op-Dq1Xue2z.js";
import { gatesInspectCommand } from "./inspect-B-QcJVcR.js";
import { gatesWaitCommand } from "./wait-D-f9Lh-M.js";
import { version } from "./package-hiWw4AOk.js";
import { buildApplication, buildCommand, buildRouteMap, numberParser, proposeCompletions, run, text_en } from "@stricli/core";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { parse } from "dotenv";

//#region src/commands/completion.ts
const completionCommand = buildCommand({
	docs: {
		brief: "Print the shell completion script for bash or zsh",
		fullDescription: `Prints a shell completion script to stdout. You decide where it goes —
this command never edits your shell config.

Load it for the current session:
  eval "$(levr completion bash)"
  eval "$(levr completion zsh)"

Or persist it:
  levr completion bash >> ~/.bashrc
  levr completion zsh  >> ~/.zshrc
  levr completion bash > /etc/bash_completion.d/levr   # system-wide

The shell is detected from $SHELL when omitted; pass it explicitly in scripts
or when generating a script for a shell other than the one you are running.`
	},
	parameters: {
		positional: {
			kind: "tuple",
			parameters: [{
				parse: String,
				proposeCompletions: (partial) => COMPLETION_SHELLS.filter((shell) => shell.startsWith(partial)),
				brief: `Shell to emit (${COMPLETION_SHELLS.join("|")}); detected from $SHELL if omitted`,
				placeholder: "shell",
				optional: true
			}]
		},
		flags: {}
	},
	loader: async () => {
		const { completionHandler } = await import("./completionHandler-DesikJ6_.js");
		return completionHandler;
	}
});

//#endregion
//#region src/commands/mcp/add.ts
const SCOPES = [
	"user",
	"project",
	"local"
];
/** Validate `--scope` at parse time so a typo fails before anything is read. */
function parseScope(raw) {
	const value = raw.trim().toLowerCase();
	const match = SCOPES.find((s) => s === value);
	if (!match) throw new Error(`invalid --scope "${raw}" (expected one of: ${SCOPES.join(", ")})`);
	return match;
}
const mcpAddCommand = buildCommand({
	docs: {
		brief: "Add the Levr MCP server to installed AI clients",
		fullDescription: `Detect MCP-capable clients on this machine (Claude Desktop,
Claude Code, Codex CLI, Grok Build, Antigravity, Gemini CLI, Cursor, Windsurf,
Zed, VS Code) and write the Levr MCP server into each one's config. The entry is credential-free — the client opens a browser to
authorize with Levr the first time it connects.

--scope decides where the entry lands:
  user     every project you open (the default)
  project  this repository, shared with everyone who checks it out
  local    this repository, only you (Claude Code only)

Not every client supports every scope — Claude Desktop and Windsurf are user-only.
A client you name with --client fails if it cannot honor the
scope you asked for; one picked up by --all or interactively falls back to
the scope it does support, and the report says so.

--workspace pins the entry to one workspace (its MCP URL ends in
/w/<url_key>). Pass the workspace's url_key or its name. Without it, an
interactive run with several workspaces asks which one; a non-interactive run
writes the unpinned URL and lists the --workspace choices.

The entry is called "levr" unless you pass --name. When an entry of that name
already points somewhere else, the interactive picker asks whether to switch
it, add a second one beside it, or leave it. A non-interactive run leaves it
alone and exits 1: re-run with --replace to switch it to the new URL, or pick
another --name to keep both side by side. Two entries
means every Levr tool appears twice in that client, once per workspace.

Interactive by default; non-interactive when --all/--client/--yes is passed
or when not running in a terminal (CI). Config edits preserve existing
servers and comments, and re-running is a no-op.

Tool pre-approval (opt-in): for a client whose permission file has a
documented per-tool allow key (Claude Code, Cursor, Zed), the installer can
add entries that let your agent call Levr's non-destructive tools without
asking each time. It prints the exact file and every entry first, and asks
(default No). Non-interactively it writes them only with --preapprove-tools.
With --dry-run it prints what it would add and writes nothing. If a write
asked for with --preapprove-tools fails, the command exits 1.

Examples:
  npx @levr-one/cli@latest mcp add     # detect clients and pick interactively
  levr mcp add --all                   # set up every detected client
  levr mcp add --client cursor --yes
  levr mcp add --scope project         # commit the config to this repo
  levr mcp add --dry-run               # preview without writing
  levr mcp add --client claude-code --yes --preapprove-tools
  levr mcp add --workspace acme        # pin the entry to one workspace
  levr mcp add --workspace beta --replace          # switch it to another
  levr mcp add --workspace beta --name levr-beta   # add a second, side by side
  levr mcp add --url <mcp-url>         # target a non-default MCP server`
	},
	parameters: {
		flags: {
			client: {
				kind: "parsed",
				parse: String,
				brief: "Set up these client ids (comma-separated or repeated)",
				placeholder: "id[,id]",
				variadic: true,
				optional: true
			},
			all: {
				kind: "boolean",
				default: false,
				brief: "Set up every detected, installable client"
			},
			yes: {
				kind: "boolean",
				default: false,
				brief: "Non-interactive; auto-select detected clients"
			},
			"dry-run": {
				kind: "boolean",
				default: false,
				brief: "Show changes without writing"
			},
			scope: {
				kind: "parsed",
				parse: parseScope,
				brief: "Where to install: user (default), project, or local",
				placeholder: "user|project|local",
				optional: true
			},
			url: {
				kind: "parsed",
				parse: String,
				brief: "MCP server URL (default derived from the API server)",
				placeholder: "url",
				optional: true
			},
			workspace: {
				kind: "parsed",
				parse: String,
				brief: "Pin the entry to this workspace (url_key or name)",
				placeholder: "url_key|name",
				optional: true
			},
			name: {
				kind: "parsed",
				parse: String,
				brief: "Name of the client entry (default: levr)",
				placeholder: "entry",
				optional: true
			},
			replace: {
				kind: "boolean",
				optional: true,
				brief: "Switch an existing entry of this name to the new URL"
			},
			"preapprove-tools": {
				kind: "boolean",
				optional: true,
				brief: "Non-interactive: also pre-approve Levr's non-destructive tools in the client's permission file"
			}
		},
		aliases: { y: "yes" }
	},
	loader: async () => {
		const { mcpAddHandler } = await import("./addHandler-DhKN4mk_.js");
		return mcpAddHandler;
	}
});

//#endregion
//#region src/commands/auth/login.ts
const loginCommand = buildCommand({
	docs: {
		brief: "Authenticate with Levr",
		fullDescription: `Authenticate with Levr using OAuth.

By default, opens a browser for PKCE-based authentication and prints
the link too. When no browser can be opened (SSH, containers, no
display) it uses a device code instead; while waiting, press d to switch
to a device code. --device-code skips the browser altogether.

With --signup, the browser opens on the signup page; the new account's
token comes back to the CLI the same way (same as 'levr auth signup').

With --workspace, the login selects that workspace for the CLI, and a
url_key also skips the workspace picker in the browser.

With --admin, the login also requests workspace administration
(workspace:admin), which connecting integrations, changing on-demand
sharing and managing members need. It is never granted by default.

Examples:
  levr auth login                   # Browser-based PKCE login
  levr auth login --device-code     # Device flow for SSH/headless
  levr auth login --signup          # Create an account, then log in
  levr auth login --workspace acme  # Skip the picker; select acme
  levr auth login --admin           # Also request workspace administration`
	},
	parameters: {
		flags: {
			"device-code": {
				kind: "boolean",
				default: false,
				brief: "Use device code flow (for SSH/headless environments)"
			},
			signup: {
				kind: "boolean",
				default: false,
				brief: "Open the signup page instead of sign-in"
			},
			admin: {
				kind: "boolean",
				default: false,
				brief: "Also request workspace administration (workspace:admin): needed to connect integrations, change on-demand sharing, or manage members"
			},
			url: {
				kind: "parsed",
				parse: String,
				brief: "API base URL (default: https://api.levr.one)",
				placeholder: "url",
				optional: true
			},
			workspace: {
				kind: "parsed",
				parse: String,
				brief: "Workspace to select, by url_key or name (a url_key also skips the workspace picker)",
				placeholder: "url_key|name",
				optional: true
			}
		},
		aliases: { d: "device-code" }
	},
	loader: async () => {
		const { loginHandler } = await import("./loginHandler-CLw-km7W.js");
		return loginHandler;
	}
});
/** `levr auth signup` (ENG-8226): the login flow, opened on signup. */
const signupCommand = buildCommand({
	docs: {
		brief: "Create a Levr account and log in",
		fullDescription: `Create a Levr account, then log the CLI in to it.

Opens the browser on the signup page and prints the link too. Once the
account exists, the token comes back to the CLI. When no browser can be
opened it uses a device code instead; while waiting, press d to switch to
a device code.

Examples:
  levr auth signup                  # Browser signup, token to the CLI
  levr auth signup --device-code    # Device flow for SSH/headless`
	},
	parameters: {
		flags: {
			"device-code": {
				kind: "boolean",
				default: false,
				brief: "Use device code flow (for SSH/headless environments)"
			},
			url: {
				kind: "parsed",
				parse: String,
				brief: "API base URL (default: https://api.levr.one)",
				placeholder: "url",
				optional: true
			},
			workspace: {
				kind: "parsed",
				parse: String,
				brief: "Workspace to select, by url_key or name (a url_key also skips the workspace picker)",
				placeholder: "url_key|name",
				optional: true
			}
		},
		aliases: { d: "device-code" }
	},
	loader: async () => {
		const { signupHandler } = await import("./loginHandler-CLw-km7W.js");
		return signupHandler;
	}
});

//#endregion
//#region src/commands/auth/logout.ts
const logoutCommand = buildCommand({
	docs: {
		brief: "Log out of Levr",
		fullDescription: `Remove stored credentials.

Note: If using LEVR_TOKEN environment variable, it will remain set.

Examples:
  levr auth logout`
	},
	parameters: {},
	loader: async () => {
		const { logoutHandler } = await import("./logoutHandler-CePk5C_J.js");
		return logoutHandler;
	}
});

//#endregion
//#region src/commands/auth/status.ts
const statusCommand = buildCommand({
	docs: {
		brief: "Check authentication status",
		fullDescription: `Check the current authentication status.

Shows whether you are authenticated, the auth method (PAT or JWT),
and tests API reachability.

Examples:
  levr auth status`
	},
	parameters: {},
	loader: async () => {
		const { statusHandler } = await import("./statusHandler-D7S_q7NJ.js");
		return statusHandler;
	}
});

//#endregion
//#region src/commands/push.ts
const pushCommand = buildCommand({
	docs: {
		brief: "Push test results to Levr",
		fullDescription: `Upload a test result file to Levr.

The backend auto-detects the file format (JUnit XML, Gherkin, Cucumber JSON, CTRF JSON).
In CI environments, the automation source name and CI metadata are auto-detected.

An automation source is required: a name (--source, LEVR_SOURCE, or CI
auto-detection; created on first use) or the UUID of an existing source
(--automation-source or LEVR_AUTOMATION_SOURCE_ID). The UUID wins if both are set.

Team ID is optional. When omitted, the server resolves the team from:
  1. The existing automation source's team (if --source matches a known source)
  2. The workspace's default team
With --automation-source the team is always that source's team.

Examples:
  levr push ./results.xml --source "backend-unit-tests"
  levr push ./results.xml --automation-source <uuid>
  levr push ./report.json --source e2e --team-id <uuid>   # explicit team
  levr push ./test-results.xml   # in CI: source auto-detected
  levr push ./results.xml -s e2e --wait --wait-timeout 300   # exit 1 if the import fails
  levr push e2e-report.xml -s e2e --artifacts e2e-reports --output-results results.json

--artifacts <dir> uploads the screenshots, traces and videos the report
references (JUnit [[ATTACHMENT|path]], CTRF attachments[]) to their results.
Paths resolve against <dir> (then the report's directory) and must stay
inside the working directory. Files over 50 MiB are skipped. An artifact
problem prints a summary and never changes the push exit code.

--output-results <file> writes every imported result (id, name, suite,
classname, status, test_key, attempts, attachments) as JSON, for
levr attach --manifest or later uploads.

Levr queues the file and imports it in the background. By default levr push
prints the import job ID and its status URL, and exits 0 without waiting: an
import that fails later does not change the exit code.

--wait waits for the import to end, prints its counts, and exits 1 if it
failed. --artifacts and --output-results imply --wait.

--wait-timeout <seconds> limits the wait (default 900, counted from the start
of the upload). If the import is still running then, levr push prints the job
ID and status URL and exits 3: the import goes on in Levr, but no artifacts
are uploaded and no results file is written. In CI, set it below the time
limit of the step.`
	},
	parameters: {
		positional: {
			kind: "tuple",
			parameters: [{
				parse: String,
				brief: "Path to test result file (.xml, .feature, .json)",
				placeholder: "file",
				optional: false
			}]
		},
		flags: {
			"workspace-id": {
				kind: "parsed",
				parse: String,
				brief: "Workspace ID: needed with a login token and several workspaces; a personal access token is bound to its own",
				placeholder: "uuid",
				optional: true
			},
			"team-id": {
				kind: "parsed",
				parse: String,
				brief: "Team ID (optional; server resolves default if omitted)",
				placeholder: "uuid",
				optional: true
			},
			source: {
				kind: "parsed",
				parse: String,
				brief: "Automation source name (auto-detected in CI)",
				placeholder: "name",
				optional: true
			},
			"automation-source": {
				kind: "parsed",
				parse: String,
				brief: "UUID of an existing automation source (never creates one). Used instead of --source.",
				placeholder: "uuid",
				optional: true
			},
			"run-name": {
				kind: "parsed",
				parse: String,
				brief: "Name for the test run",
				placeholder: "name",
				optional: true
			},
			format: {
				kind: "enum",
				values: [
					"junit",
					"gherkin",
					"cucumber-json",
					"ctrf-json"
				],
				brief: "File format (auto-detected if omitted)",
				optional: true
			},
			artifacts: {
				kind: "parsed",
				parse: String,
				brief: "Upload the artifacts the report references, resolved against this directory",
				placeholder: "dir",
				optional: true
			},
			"output-results": {
				kind: "parsed",
				parse: String,
				brief: "Write the imported results (ids, test_key, attachments) to a JSON file",
				placeholder: "file",
				optional: true
			},
			wait: {
				kind: "boolean",
				optional: true,
				brief: "Wait for the import to end, and exit 1 if it failed (implied by --artifacts and --output-results)"
			},
			"wait-timeout": {
				kind: "parsed",
				parse: Number,
				brief: "Seconds to wait before exiting 3 with the import still running (default 900)",
				placeholder: "seconds",
				optional: true
			},
			verbose: {
				kind: "boolean",
				default: false,
				brief: "Show detailed output"
			}
		},
		aliases: {
			w: "workspace-id",
			t: "team-id",
			s: "source",
			a: "automation-source",
			r: "run-name",
			f: "format",
			v: "verbose"
		}
	},
	loader: async () => {
		const { pushHandler } = await import("./pushHandler-B5-j64mF.js");
		return pushHandler;
	}
});

//#endregion
//#region src/commands/import.ts
/** A positive whole number, or the flag is refused (never NaN into a clamp). */
function parseBatchSize(raw) {
	const n = Number(raw);
	if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1) throw new SyntaxError(`--batch-size must be a whole number of rows, got "${raw}"`);
	return n;
}
const importCommand = buildCommand({
	docs: {
		brief: "Import tests, issues, runs or data sets from csv, xlsx, json, ndjson, jsonl, yaml, a bundle (.zip), Google Sheets or (tests only) a Zephyr Scale xml export",
		fullDescription: `Reads the file on this machine and streams it to Levr in batches through an
import session, so there is no size limit: the browser's ${DEFAULT_TRANSFER_LIMITS.import_max_rows}-row /
${Math.round(DEFAULT_TRANSFER_LIMITS.import_max_bytes / (1024 * 1024))} MB limit applies only to the web app.

Levr proposes a column mapping from the headers and a sample of rows. Confirm
it interactively, or pin it with --map, --mapping-file, --value-map or --yes.
Known vendor exports (Testmo, Levr, Zephyr Scale) are detected from their headers.
A Zephyr Scale XML export (.xml, tests only) is read whole, so it is limited
to 64 MiB; split a larger export, or export Excel or CSV instead.
A mapping file (YAML or JSON) holds only what that cannot work out:

  columns: { Severity: test_priority, Internal ID: ~ }
  values:  { test_priority: { Blocker: Highest } }
  options: { encoding: windows-1251, key_column: Case ID }
Rows are matched to existing items (id, identifier, linked Jira/GitHub key,
a key recorded by an earlier import of the same --source, then name) and
updated or created; an ambiguous match is skipped and reported, never guessed.

--dry-run plans every batch and writes nothing. An interrupted import is
continued with --resume <session_id> on the same file (any --batch-size).
A .zip bundle (from levr export --attachments bundle) uploads its attachments
(not on --dry-run, which uploads nothing).

Exit codes: 0 imported (or dry run finished); 1 failed or refused; 2 a
committed import finished but some rows failed or were skipped, or a bundle
attachment was not uploaded.

Examples:
  levr import ./cases.csv --team-key ENG
  levr import ./zephyr-export.xml --team-key ENG
  levr import ./issues.ndjson --entity issue --team-key ENG --source jira:ENG --dry-run
  levr import ./results.csv --entity run --team-key QA --run TR-12
  levr import ./rows.csv --entity data_set --data-set-name "Login matrix" --key-column case_id
  levr import ./cases.zip --team-key ENG --yes
  levr import ./big.csv --team-key ENG --resume <session_id>
  levr import --sheets-url "https://docs.google.com/spreadsheets/d/..." --team-key ENG --yes`
	},
	parameters: {
		positional: {
			kind: "tuple",
			parameters: [{
				parse: String,
				brief: "Path to the source file (.csv, .xlsx, .json, .ndjson, .jsonl, .yaml, .yml or a .zip bundle)",
				placeholder: "file",
				optional: true
			}]
		},
		flags: {
			"workspace-id": {
				kind: "parsed",
				parse: String,
				brief: "Workspace ID: needed with a login token and several workspaces; a personal access token is bound to its own",
				placeholder: "uuid",
				optional: true
			},
			"team-id": {
				kind: "parsed",
				parse: String,
				brief: "Team imported into (tests, issues, runs), by UUID. Optional: use --team-key, or omit both when the workspace has one team",
				placeholder: "uuid",
				optional: true
			},
			"team-key": {
				kind: "parsed",
				parse: String,
				brief: "Team imported into, by key (e.g. ENG). Case-insensitive. Alternative to --team-id",
				placeholder: "key",
				optional: true
			},
			"sheets-url": {
				kind: "parsed",
				parse: String,
				brief: "A Google Sheets URL instead of a file (read by the server: a public link, or a private sheet through your Google connection)",
				placeholder: "url",
				optional: true
			},
			entity: {
				kind: "enum",
				values: TRANSFER_ENTITIES,
				brief: "What the rows are",
				default: "test"
			},
			format: {
				kind: "enum",
				values: TABULAR_IMPORT_FORMATS,
				brief: "Source format (detected from the file name if omitted)",
				optional: true
			},
			map: {
				kind: "parsed",
				parse: String,
				brief: "Column override (repeatable): \"Column=target_field\", \"Column=\" to drop, or \"Column=labels:prefix\" (tests)",
				placeholder: "pair",
				variadic: true,
				optional: true
			},
			"mapping-file": {
				kind: "parsed",
				parse: String,
				brief: "A mapping file (.yaml/.yml or .json): column overrides, value maps and options (encoding, key_column, ...) auto-detection cannot work out. --map overrides it",
				placeholder: "path",
				optional: true
			},
			"value-map": {
				kind: "parsed",
				parse: String,
				brief: "JSON file mapping file values to Levr values, e.g. {\"status\":{\"ok\":\"Passed\"},\"environment\":{\"stg\":\"Staging\"}}",
				placeholder: "path",
				optional: true
			},
			"save-mapping": {
				kind: "parsed",
				parse: String,
				brief: "Write a mapping file of what differs from the proposal (YAML for .yaml/.yml, else JSON), for --mapping-file",
				placeholder: "path",
				optional: true
			},
			"batch-size": {
				kind: "parsed",
				parse: parseBatchSize,
				brief: "Rows per batch (default 500, at most 1000)",
				placeholder: "n",
				optional: true
			},
			"dry-run": {
				kind: "boolean",
				default: false,
				brief: "Plan every row and print the totals, conflicts and linked-item writes; write nothing"
			},
			resume: {
				kind: "parsed",
				parse: String,
				brief: "Continue an interrupted import session on the same file",
				placeholder: "session_id",
				optional: true
			},
			source: {
				kind: "parsed",
				parse: String,
				brief: "The system the file came from, kind:scope (e.g. jira:ENG, github:org/repo, file:nightly); re-imports match by it",
				placeholder: "kind:scope",
				optional: true
			},
			"match-by-title": {
				kind: "boolean",
				default: false,
				brief: "Issues: also match an existing issue by its exact title"
			},
			"key-column": {
				kind: "parsed",
				parse: String,
				brief: "Data sets: the column whose value identifies each row",
				placeholder: "column",
				optional: true
			},
			run: {
				kind: "parsed",
				parse: String,
				brief: "Runs: the run to update, by TR-n, key or UUID (a name creates or matches by name)",
				placeholder: "run",
				optional: true
			},
			"data-set": {
				kind: "parsed",
				parse: String,
				brief: "Data sets: the data set to import into, by UUID",
				placeholder: "uuid",
				optional: true
			},
			"data-set-name": {
				kind: "parsed",
				parse: String,
				brief: "Data sets: the data set to import into by name; a new one is created when none has it",
				placeholder: "name",
				optional: true
			},
			force: {
				kind: "boolean",
				default: false,
				brief: "Apply rows over a newer edit in Levr (otherwise they are reported as conflicts)"
			},
			"confirm-vendor-writes": {
				kind: "boolean",
				default: false,
				brief: "Accept the updates this import makes to linked Jira and GitHub items without asking"
			},
			yes: {
				kind: "boolean",
				default: false,
				brief: "Accept the proposed mapping without prompts"
			},
			verbose: {
				kind: "boolean",
				default: false,
				brief: "Show detailed output"
			}
		},
		aliases: {
			w: "workspace-id",
			t: "team-id",
			k: "team-key",
			e: "entity",
			f: "format",
			m: "map",
			y: "yes",
			v: "verbose"
		}
	},
	loader: async () => {
		const { importHandler } = await import("./importHandler-ByTRSnUS.js");
		return importHandler;
	}
});

//#endregion
//#region src/commands/export.ts
const exportCommand = buildCommand({
	docs: {
		brief: "Export tests, issues, runs or data sets to csv, xlsx, json, ndjson, jsonl, yaml or Google Sheets",
		fullDescription: `Streams the export to a file with no row limit (the web app's export cap does
not apply). The file is written to <out>.partial and renamed to <out> only
when the export ends cleanly; a failed export deletes the partial file and
exits 1, and is re-run (there is no resume). --out - writes to stdout.

Select with --ids, --filter (JSON, the get_issues filter grammar for issues),
or the shortcuts --team-key, --project, --run and --data-set, which add to
the filter. For issues, --filter '{}' exports every issue you can see that is
not archived. To filter issues by label ids, use label_id ("$in:<uuid>,<uuid>"):
label also matches label names, so a label named like an id would match too.
initiative_id selects issues put in an initiative directly ($eq, $not, $null,
$in); an issue in the initiative only through its project needs project_id.
--sheets-new or --sheets-url writes to Google Sheets through your
Google connection in the Levr web app (run \`levr google connect\` first).

Examples:
  levr export --entity issue --team-key ENG --out issues.csv
  levr export --entity issue --filter '{"priority":"$in:1,2"}' --include-descendants --out p1.ndjson
  levr export --entity test --ids 01a0…,01a1… --attachments bundle --out tests.zip
  levr export --entity run --run TR-12 --out run.xlsx
  levr export --entity data_set --data-set <uuid> --format json --out -
  levr export --entity issue --team-key ENG --sheets-new --sheets-title "ENG issues"`
	},
	parameters: {
		positional: {
			kind: "tuple",
			parameters: []
		},
		flags: {
			"workspace-id": {
				kind: "parsed",
				parse: String,
				brief: "Workspace ID: needed with a login token and several workspaces; a personal access token is bound to its own",
				placeholder: "uuid",
				optional: true
			},
			entity: {
				kind: "enum",
				values: TRANSFER_ENTITIES,
				brief: "What to export",
				default: "test"
			},
			format: {
				kind: "enum",
				values: TABULAR_FORMATS,
				brief: "Output format (inferred from the --out extension; csv when it cannot be)",
				optional: true
			},
			out: {
				kind: "parsed",
				parse: String,
				brief: "Where to write the file; - for stdout",
				placeholder: "path",
				optional: true
			},
			"sheets-new": {
				kind: "boolean",
				default: false,
				brief: "Export to a new Google spreadsheet in your Drive"
			},
			"sheets-title": {
				kind: "parsed",
				parse: String,
				brief: "The title of the --sheets-new spreadsheet",
				placeholder: "title",
				optional: true
			},
			"sheets-url": {
				kind: "parsed",
				parse: String,
				brief: "Export into a new tab of this Google spreadsheet (one you picked or created with Levr)",
				placeholder: "url",
				optional: true
			},
			ids: {
				kind: "parsed",
				parse: String,
				brief: "Comma-separated ids (UUIDs) to export",
				placeholder: "id,id,…",
				optional: true
			},
			filter: {
				kind: "parsed",
				parse: String,
				brief: "A JSON filter, e.g. {\"team_id\":\"<uuid>\",\"priority\":\"$in:1,2\"} (unknown fields are refused)",
				placeholder: "json",
				optional: true
			},
			"team-id": {
				kind: "parsed",
				parse: String,
				brief: "Only this team (tests, issues, runs), by UUID",
				placeholder: "uuid",
				optional: true
			},
			"team-key": {
				kind: "parsed",
				parse: String,
				brief: "Only this team (tests, issues, runs), by key (e.g. ENG)",
				placeholder: "key",
				optional: true
			},
			project: {
				kind: "parsed",
				parse: String,
				brief: "Only this project (issues, runs), by UUID",
				placeholder: "uuid",
				optional: true
			},
			run: {
				kind: "parsed",
				parse: String,
				brief: "Runs: the run to export, by UUID or TR-n",
				placeholder: "run",
				optional: true
			},
			"data-set": {
				kind: "parsed",
				parse: String,
				brief: "Data sets: the data set to export, by UUID",
				placeholder: "uuid",
				optional: true
			},
			"include-descendants": {
				kind: "boolean",
				default: false,
				brief: "Issues: also export each selected issue's sub-issues"
			},
			"no-attachments": {
				kind: "boolean",
				default: false,
				brief: "Tests and issues: leave the attachment column blank"
			},
			attachments: {
				kind: "enum",
				values: ["bundle", "urls"],
				brief: "Tests and issues: bundle = a .zip with every attachment; urls = signed links (valid 1 hour) in the file",
				optional: true
			},
			verbose: {
				kind: "boolean",
				default: false,
				brief: "Show detailed output"
			}
		},
		aliases: {
			w: "workspace-id",
			e: "entity",
			f: "format",
			o: "out",
			k: "team-key",
			v: "verbose"
		}
	},
	loader: async () => {
		const { exportHandler } = await import("./exportHandler-CfkuksYw.js");
		return exportHandler;
	}
});

//#endregion
//#region src/commands/google/connect.ts
/**
* `levr google connect` (ENG-5783 D8, DD26): opens the Levr web app's
* Settings → Google Sheets page for the current workspace, where you connect
* your Google account. The CLI itself never talks to Google.
*/
const googleConnectCommand = buildCommand({
	docs: {
		brief: "Connect your Google account for Sheets imports and exports",
		fullDescription: `Opens the Levr web app's Settings → Google Sheets page for the current
workspace in your browser. Connect (or reconnect) Google there; levr import
--sheets-url and levr export --sheets-new / --sheets-url then use that
connection. The CLI never asks for or stores a Google credential.

If the browser does not open, the page's URL is printed instead.

Examples:
  levr google connect
  levr google connect --workspace-id <uuid>`
	},
	parameters: {
		flags: { "workspace-id": {
			kind: "parsed",
			parse: String,
			brief: "Workspace ID: needed with a login token and several workspaces",
			placeholder: "uuid",
			optional: true
		} },
		aliases: { w: "workspace-id" }
	},
	loader: async () => {
		const { googleConnectHandler } = await import("./connectHandler-BrG5ZtEP.js");
		return googleConnectHandler;
	}
});

//#endregion
//#region src/commands/workspace/list.ts
const listCommand = buildCommand({
	docs: {
		brief: "List available workspaces",
		fullDescription: `List all workspaces you have access to.

The current workspace (if selected) is marked with an asterisk (*).

Requires JWT authentication (levr auth login).

Examples:
  levr workspace list`
	},
	parameters: {},
	loader: async () => {
		const { listHandler } = await import("./listHandler-BUswZAvZ.js");
		return listHandler;
	}
});

//#endregion
//#region src/commands/workspace/select.ts
const selectCommand = buildCommand({
	docs: {
		brief: "Select the CLI workspace (MCP client configs are unchanged)",
		fullDescription: `Select a workspace by ID.

The selected workspace is used for all subsequent levr commands.
Use 'levr workspace list' to see available workspaces.

It does not change MCP client configs: each AI client keeps using the
workspace its MCP URL names. To point a client at a workspace, run
'levr mcp add --workspace <url_key>' (add --replace to switch an existing
entry).

Requires JWT authentication (levr auth login).

Examples:
  levr workspace select <workspace-id>`
	},
	parameters: {
		positional: {
			kind: "tuple",
			parameters: [{
				parse: String,
				brief: "Workspace ID",
				placeholder: "workspace-id",
				optional: false
			}]
		},
		flags: {}
	},
	loader: async () => {
		const { selectHandler } = await import("./selectHandler-Btd0rn_z.js");
		return selectHandler;
	}
});

//#endregion
//#region src/commands/workspace/current.ts
const currentCommand = buildCommand({
	docs: {
		brief: "Show current workspace",
		fullDescription: `Show the currently selected workspace.

Examples:
  levr workspace current`
	},
	parameters: {},
	loader: async () => {
		const { currentHandler } = await import("./currentHandler-EbNQ1xpQ.js");
		return currentHandler;
	}
});

//#endregion
//#region src/commands/gates/bindings-export.ts
const gatesBindingsExportCommand = buildCommand({
	docs: {
		brief: "Export the workspace's gate configuration as JSON",
		fullDescription: `Write the workspace's own gate bindings (every tier) and the gate
definitions people in the workspace authored, as one JSON file: the format
\`levr gates bindings import\` reads. Sorted, so exporting an unchanged
workspace twice gives the same bytes.

Owner or Admin only: the file holds every command the workspace's gates run.

Writes to stdout unless --out is given.

Exit code 0 on success, 1 when the server refuses (a Member gets 403) or the
request fails, 2 for a usage error.

Examples:
  levr gates bindings export > gates.json
  levr gates bindings export --out gates.json --workspace-id <uuid>`
	},
	parameters: {
		flags: {
			"workspace-id": {
				kind: "parsed",
				parse: String,
				brief: "Workspace ID: needed with a login token and several workspaces; a personal access token is bound to its own",
				placeholder: "uuid",
				optional: true
			},
			out: {
				kind: "parsed",
				parse: String,
				brief: "Write the file here instead of stdout",
				placeholder: "file",
				optional: true
			}
		},
		aliases: {
			w: "workspace-id",
			o: "out"
		}
	},
	loader: async () => {
		const { gatesBindingsExportHandler } = await import("./bindingsHandler-2gPbX8rU.js");
		return gatesBindingsExportHandler;
	}
});

//#endregion
//#region src/commands/gates/bindings-import.ts
const gatesBindingsImportCommand = buildCommand({
	docs: {
		brief: "Import a gate configuration file into the workspace",
		fullDescription: `Apply a gate configuration file (the format \`levr gates bindings export\`
writes) to the workspace. The file is parsed and checked here first, so a
malformed file is refused before anything is sent.

The import APPLIES unless --dry-run is given; --dry-run previews the plan and
writes nothing. One line per entry:
  create   not stored yet; created
  exists   stored exactly as the file says; nothing to do
  differs  stored differently; reported and NOT overwritten
  update   the disabled placeholder a workspace starts with; filled in
  replace  with --replace: any differing binding the file names; with
           --replace-judge: a differing binding of a semantic code check
           (spec_conformance, behavioral_intent, edge_case_coverage) or
           of the UX flow check (ux_flow);
           replaced as the file says; what changed is printed (the
           enabled flag and the config keys, never a config value)
  delete   the entry says "delete": true; the stored binding is removed
  absent   the entry says "delete": true; nothing was stored
A binding the file does not mention is never touched: deletes are explicit.
Running the same import twice writes nothing the second time.

--replace-judge confirms that a differing binding of one of the three
semantic code checks, or of the UX flow check (ux_flow), is replaced (the dry
run shows "replace"). Without it such a row is "differs" and not written;
every other differing row is "differs" whatever the flag says.

--replace confirms that EVERY differing binding the file names is replaced,
whatever its gate type (it implies --replace-judge). A binding the file does
not name is still never touched. To change one binding, prefer
\`levr gates bindings set\`.

Owner or Admin only.

--repo-root checks that every file the lanes name (scripts, tests/<name>.rs
for --test <name>) exists in that checkout before sending.

Exit code 0 on success; 1 when the server refuses (403, 400), a lane file is
missing, a row differs, or the request fails; 2 for a usage error or a file
that does not parse.

Examples:
  levr gates bindings import gates.json --dry-run
  levr gates bindings import gates.json
  levr gates bindings import judges.json --replace-judge --dry-run
  levr gates bindings import gates.json --replace --dry-run
  levr gates bindings import scripts/gates/bindings/lansweeper-agv.json --repo-root ~/src/agv`
	},
	parameters: {
		positional: {
			kind: "tuple",
			parameters: [{
				parse: String,
				brief: "The gate configuration JSON file",
				placeholder: "file",
				optional: false
			}]
		},
		flags: {
			"workspace-id": {
				kind: "parsed",
				parse: String,
				brief: "Workspace ID: needed with a login token and several workspaces; a personal access token is bound to its own",
				placeholder: "uuid",
				optional: true
			},
			"repo-root": {
				kind: "parsed",
				parse: String,
				brief: "Check every file the lanes name exists under this checkout",
				placeholder: "path",
				optional: true
			},
			"dry-run": {
				kind: "boolean",
				default: false,
				brief: "Preview the plan; write nothing"
			},
			"replace-judge": {
				kind: "boolean",
				optional: true,
				brief: "Replace a differing judge binding (the three semantic code checks and the UX flow check only)"
			},
			replace: {
				kind: "boolean",
				optional: true,
				brief: "Replace every differing binding the file names (any gate type)"
			}
		},
		aliases: { w: "workspace-id" }
	},
	loader: async () => {
		const { gatesBindingsImportHandler } = await import("./bindingsHandler-2gPbX8rU.js");
		return gatesBindingsImportHandler;
	}
});

//#endregion
//#region src/commands/gates/bindings-set.ts
/**
* [issue:ENG-22455] `levr gates bindings add|set <gate_key> [config-json]`:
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
			kind: "tuple",
			parameters: [{
				parse: String,
				brief: "The gate type key (e.g. typecheck, unit_test_pass)",
				placeholder: "gate_key",
				optional: false
			}, {
				parse: String,
				brief: "The binding config as a JSON object, single-quoted: '{...}'",
				placeholder: "config-json",
				optional: true
			}]
		},
		flags: {
			"workspace-id": {
				kind: "parsed",
				parse: String,
				brief: "Workspace ID: needed with a login token and several workspaces; a personal access token is bound to its own",
				placeholder: "uuid",
				optional: true
			},
			"repo-key": {
				kind: "parsed",
				parse: String,
				brief: "Bind for this repository only (default: workspace-wide)",
				placeholder: "key",
				optional: true
			},
			"path-prefix": {
				kind: "parsed",
				parse: String,
				brief: "Bind for this path in the repository (needs --repo-key)",
				placeholder: "prefix",
				optional: true
			},
			"config-file": {
				kind: "parsed",
				parse: String,
				brief: "Read the config JSON from this file (- for stdin) instead of the argument",
				placeholder: "path",
				optional: true
			},
			disable: {
				kind: "boolean",
				optional: true,
				brief: "Switch the gate off for the scope (enabled false)"
			},
			"dry-run": {
				kind: "boolean",
				default: false,
				brief: "Preview the plan; write nothing"
			}
		},
		aliases: { w: "workspace-id" }
	};
}
const gatesBindingsAddCommand = buildCommand({
	docs: {
		brief: "Create one gate binding (never replaces a stored one)",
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
  levr gates bindings add secret_scan --config-file secret-scan.json`
	},
	parameters: parameters(),
	loader: async () => {
		const { gatesBindingsAddHandler } = await import("./bindingsHandler-2gPbX8rU.js");
		return gatesBindingsAddHandler;
	}
});
const gatesBindingsSetCommand = buildCommand({
	docs: {
		brief: "Create or replace one gate binding",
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
  levr gates bindings set lint --config-file - < lint-binding.json`
	},
	parameters: parameters(),
	loader: async () => {
		const { gatesBindingsSetHandler } = await import("./bindingsHandler-2gPbX8rU.js");
		return gatesBindingsSetHandler;
	}
});

//#endregion
//#region src/commands/gates/ci-run.ts
async function gatesCiRunHandler(flags, opJson) {
	if (flags.verbose) this.logger.setVerbose(true);
	const out = (s) => this.process.stdout.write(`${s}\n`);
	let raw;
	try {
		raw = JSON.parse(opJson);
	} catch {
		this.logger.error("fail_closed: the op is not JSON. Nothing was run.");
		this.process.exitCode = 1;
		return;
	}
	const { openGateSession, sdkCiGateApi, gatesRunDeps } = await import("./runHandler-CeC5pXFV.js");
	const { CiWorkflowError, describeOutcome, parseCiOp, runCiWorkflowOp } = await import("./ci-workflow-3B5Vg7H8.js");
	let op;
	try {
		op = parseCiOp(raw);
	} catch (error) {
		if (!(error instanceof CiWorkflowError)) throw error;
		this.logger.error(error.message);
		this.process.exitCode = 1;
		return;
	}
	const session = await openGateSession.call(this, flags["workspace-id"]);
	if (!session) return;
	const deps = gatesRunDeps.ciDeps(sdkCiGateApi(session.refreshAuth), out);
	try {
		const outcome = await runCiWorkflowOp(op, {
			deps,
			issueId: op.issue_id,
			background: true
		});
		out(describeOutcome(outcome));
		const { outcomeFails } = await import("./wait-C1v7zVV1.js");
		this.process.exitCode = outcomeFails(outcome) ? 1 : 0;
	} catch (error) {
		if (!(error instanceof CiWorkflowError)) throw error;
		this.logger.error(error.message);
		this.process.exitCode = 1;
	}
}
const gatesCiRunCommand = buildCommand({
	docs: {
		brief: "Dispatch or find a ci_workflow gate's GitHub Actions run",
		fullDescription: `Run one ci_workflow gate op (the command verify prints for the gate).

Claims the gate's issued attempt, then reuses a run of the workflow for the
same commit and gate (queued, in progress, or completed with success or
failure) or dispatches a new one with your gh login, files the begin report,
and prints in_progress. Follow it with levr gates status or levr gates wait;
never report the gate yourself.

Needs gh on PATH and logged in (gh auth login), and the commit pushed as the
head of its branch on the remote the dispatch goes to.

Example:
  levr gates ci-run '{"op":"ci_workflow","workflow":"levr.yml",...}'`
	},
	parameters: {
		positional: {
			kind: "tuple",
			parameters: [{
				parse: String,
				brief: "The ci_workflow op, as JSON",
				placeholder: "op-json",
				optional: false
			}]
		},
		flags: {
			"workspace-id": {
				kind: "parsed",
				parse: String,
				brief: "Workspace ID (see levr gates run --help)",
				placeholder: "uuid",
				optional: true
			},
			verbose: {
				kind: "boolean",
				default: false,
				brief: "Show detailed output"
			}
		},
		aliases: {
			w: "workspace-id",
			v: "verbose"
		}
	},
	func: gatesCiRunHandler
});

//#endregion
//#region src/commands/gates/changed-coverage.ts
const gatesChangedCoverageCommand = buildCommand({
	docs: {
		brief: "Check line coverage over only the lines the change added",
		fullDescription: `Read an lcov file and measure coverage over the lines this change added,
against the merge base. This is the command a changed_line_coverage gate runs.

The base is, first match wins: --base (empty or 'auto' counts as not given);
the CI provider's PR target branch (e.g. GITHUB_BASE_REF); origin/HEAD. The
working tree is compared with \`git merge-base HEAD <base>\`, so committed,
staged, unstaged and untracked files all count.

Only changed .ts, .tsx and .rs files are measured, and a line counts only
when the lcov file marks it executable. Every measured file must have an lcov
SF record: one without is reported and exits 2, never read as zero lines.

lcov SF paths are matched against repository paths: an absolute path is made
relative to the repository root, a relative one is resolved against
--lcov-root (e.g. apps/backender when the tests ran from that app).

Excluded by default (--exclude adds to this list):
  ${COVERAGE_DEFAULT_EXCLUDES.join("\n  ")}

Exit code 0 when coverage is at or above --min (default 80), or when fewer
than 20 changed lines are executable (reported as not enforced); 1 below
--min, printing every uncovered file:line; 2 for a usage error, no merge base,
no lcov file, a changed file with no lcov record, or a crash.

Examples:
  levr gates changed-coverage --lcov apps/backender/coverage/lcov.info --lcov-root apps/backender
  levr gates changed-coverage --lcov coverage/lcov.info --base origin/main --scope packages/cli --min 90`
	},
	parameters: { flags: {
		lcov: {
			kind: "parsed",
			parse: String,
			brief: "lcov file to read (e.g. coverage/lcov.info)",
			placeholder: "file"
		},
		min: {
			kind: "parsed",
			parse: String,
			brief: "Minimum percentage of changed executable lines covered",
			placeholder: "percent",
			default: "80"
		},
		base: {
			kind: "parsed",
			parse: String,
			brief: "Base ref to diff against; empty or 'auto' means auto-detect",
			placeholder: "ref",
			default: ""
		},
		scope: {
			kind: "parsed",
			parse: String,
			brief: "Only count changes under this path (repeatable)",
			placeholder: "path",
			variadic: true,
			optional: true
		},
		exclude: {
			kind: "parsed",
			parse: String,
			brief: "Also exclude changed files matching this glob (repeatable)",
			placeholder: "glob",
			variadic: true,
			optional: true
		},
		"lcov-root": {
			kind: "parsed",
			parse: String,
			brief: "Directory relative lcov SF paths are resolved against",
			placeholder: "dir",
			default: "."
		}
	} },
	loader: async () => {
		const { gatesChangedCoverageHandler } = await import("./changedCoverageHandler-C61pRM9i.js");
		return gatesChangedCoverageHandler;
	}
});

//#endregion
//#region src/commands/gates/dependency-audit.ts
const gatesDependencyAuditCommand = buildCommand({
	docs: {
		brief: "Audit only the dependencies the change added or upgraded",
		fullDescription: `Find the packages this change added or upgraded, by diffing each changed
lockfile (yarn.lock, package-lock.json, pnpm-lock.yaml, Cargo.lock) at the
merge base against the working tree, then run trivy and keep the findings that
name one of those packages. This is the command a dependency_audit gate runs.
A vulnerable dependency the change did not touch does not fail it.

The base is, first match wins: --base (empty or 'auto' counts as not given);
the CI provider's PR target branch (e.g. GITHUB_BASE_REF); origin/HEAD.

trivy runs offline against the database it already has
(trivy fs --scanners vuln,license --skip-db-update --offline-scan --format json)
and never downloads one. Warm its cache outside the gate, for example in a
scheduled CI job or once on a dev machine:
  trivy fs --download-db-only

Exit code 0 when no added or upgraded package has a finding at or above
--severity (default HIGH) or, with --allow-licenses, a license outside the
list; 1 when one does, naming package@version and the CVE or license; 2 for a
usage error, no merge base, trivy missing, an empty or missing database, or a
crash.

Examples:
  levr gates dependency-audit
  levr gates dependency-audit --base origin/main --severity CRITICAL
  levr gates dependency-audit --allow-licenses MIT,Apache-2.0,BSD-3-Clause,ISC`
	},
	parameters: { flags: {
		base: {
			kind: "parsed",
			parse: String,
			brief: "Base ref to diff against; empty or 'auto' means auto-detect",
			placeholder: "ref",
			default: ""
		},
		scope: {
			kind: "parsed",
			parse: String,
			brief: "Only count lockfiles under this path (repeatable)",
			placeholder: "path",
			variadic: true,
			optional: true
		},
		severity: {
			kind: "parsed",
			parse: String,
			brief: "Lowest severity that fails: UNKNOWN, LOW, MEDIUM, HIGH, CRITICAL",
			placeholder: "level",
			default: "HIGH"
		},
		"allow-licenses": {
			kind: "parsed",
			parse: String,
			brief: "Comma-separated SPDX licenses allowed; omit to skip the license check",
			placeholder: "list",
			optional: true
		}
	} },
	loader: async () => {
		const { gatesDependencyAuditHandler } = await import("./dependencyAuditHandler-50t3IY3M.js");
		return gatesDependencyAuditHandler;
	}
});

//#endregion
//#region src/commands/gates/fails-on-base.ts
const gatesFailsOnBaseCommand = buildCommand({
	docs: {
		brief: "Check a test fails at the merge base and passes at HEAD",
		fullDescription: `Run one test at the merge base and at HEAD, and pass only when it FAILS
at the merge base on an assertion and PASSES at HEAD: the test shows the
change. This is the command a fails_on_base gate runs.

The merge base is checked out into a temporary worktree (removed on every
path). The test, and any snapshot, fixture, mock, test helper or setup file
the change updated, are copied into it from the checkout (one the change
deleted is removed); production code never is. The workspace's own vitest
binary runs in CI mode with its unit config (vitest.config.unit.ts, else
vitest.config.ts) on both sides, on the named file only: other files
vitest's filter also picks for the absolute path (one whose path starts with
it, such as orders.spec.tsx, or whose relative path contains the test's, such
as nested/src/orders.spec.ts) are excluded. The workspace's dependencies on other workspaces are built once
at HEAD first (turbo run build --filter=<name>^...).

The base is, first match wins: --base (empty or 'auto' counts as not given);
the CI provider's PR target branch (e.g. GITHUB_BASE_REF); origin/HEAD.
--test and --workspace are relative to the current directory; --workspace
'auto' is the nearest directory above --test whose package.json has a name.

Exit code 0 when the test fails at the merge base on an assertion (expect,
node:assert, a custom matcher, a snapshot mismatch, .rejects/.resolves,
expect.assertions) and passes at HEAD; 1
when it passes at the merge base (does not discriminate), fails there only
with thrown errors such as a TypeError (also when a matcher such as
not.toThrow or .resolves reports it), or fails at HEAD; 2 when it cannot
judge: no merge base, the test missing, Windows, no vitest config, binary or
turbo, a failed dependency build, a collection or import error or no tests at
either side, a runner crash, the 13-minute time budget running out, an
interrupt, a change to a vitest or vite config in or above the test's
workspace or to a file that config loads (as vite reports it), or a change
to a workspace the test depends on.

Examples:
  levr gates fails-on-base --test apps/api/src/orders.spec.ts
  levr gates fails-on-base --test packages/core/src/x.test.ts --workspace packages/core --base origin/main`
	},
	parameters: { flags: {
		test: {
			kind: "parsed",
			parse: String,
			brief: "The test file to judge, relative to the current directory",
			placeholder: "path"
		},
		workspace: {
			kind: "parsed",
			parse: String,
			brief: "Workspace directory that runs the test; 'auto' finds it from --test",
			placeholder: "path",
			default: "auto"
		},
		base: {
			kind: "parsed",
			parse: String,
			brief: "Base ref to diff against; empty or 'auto' means auto-detect",
			placeholder: "ref",
			default: ""
		}
	} },
	loader: async () => {
		const { gatesFailsOnBaseHandler } = await import("./failsOnBaseHandler-v_zd4nFt.js");
		return gatesFailsOnBaseHandler;
	}
});

//#endregion
//#region src/commands/gates/judge.ts
/** [issue:ENG-16145] D6.1 — `levr gates judge`. */
const gatesJudgeCommand = buildCommand({
	docs: {
		brief: "Judge a walked UX flow recording and report the verdict",
		fullDescription: `Run after walking a ux_flow gate's task in Levr Browser with recording on:
the command levr gates run lists for the task, with the recording's id.

It fetches the judge input for the recording from the server, downloads the
evidence (the recording, or its frames) only from the API address this CLI
uses, whatever host the server's link names, runs the judge exactly as the
server rendered it (argv, never a shell, in a fresh evidence folder), and
reports one ux_flow result with the judge's raw answer and the evidence ids. The server derives the verdict and attaches the
recording, its trace and its frames to the result.

The judge sends what it reads (the recording or its frames, the list of
actions and the text that was typed) to its model provider. The command is
printed before the judge starts, on stderr with --json.

It prints the verdict the server recorded, the family note, the judge's
answer (every line as the judge wrote it, with access tokens masked) and
where the evidence is attached. --json prints one JSON object instead: the report response plus
judge_answer, the judge's whole answer.

A judge that is not installed or does not answer within 15 minutes, a download
that fails or is refused, a bad evidence bundle, or Ctrl-C exits 1 and reports
nothing: the check stays open. When the judge gives no verdict the server
records nothing; run the same command again to judge the same recording again.

Exit code 0 only when the server recorded PASS.

Examples:
  levr gates judge ENG-50 --link <link-uuid> --recording <recording-id>
  levr gates judge ENG-50 --link <link-uuid> --recording <recording-id> --dry-run`
	},
	parameters: {
		positional: {
			kind: "tuple",
			parameters: [{
				parse: String,
				brief: "Issue identifier (ENG-50) or UUID",
				placeholder: "issue",
				optional: false
			}]
		},
		flags: {
			link: {
				kind: "parsed",
				parse: String,
				brief: "The ux_flow gate's link id, as the task names it",
				placeholder: "uuid"
			},
			recording: {
				kind: "parsed",
				parse: String,
				brief: "The id of the recording made while walking the flow",
				placeholder: "id"
			},
			"workspace-id": {
				kind: "parsed",
				parse: String,
				brief: "Workspace ID: needed with a login token and several workspaces; a personal access token is bound to its own",
				placeholder: "uuid",
				optional: true
			},
			json: {
				kind: "boolean",
				default: false,
				brief: "Print the report response and the judge's answer (judge_answer) as one JSON object"
			},
			"dry-run": {
				kind: "boolean",
				default: false,
				brief: "Print the judge input plan (downloads, invocation with the size of the prompt but not its text, report shape); download, run and report nothing"
			}
		},
		aliases: { w: "workspace-id" }
	},
	loader: async () => {
		const { gatesJudgeHandler } = await import("./judgeHandler-Dze0-4FD.js");
		return gatesJudgeHandler;
	}
});

//#endregion
//#region src/commands/gates/mutation-score.ts
const gatesMutationScoreCommand = buildCommand({
	docs: {
		brief: "Check the mutation score of the code the change touched",
		fullDescription: `Read a Stryker mutation-testing report (its json reporter's output) and
score only the code this change affects, against the merge base. This is
the command a mutation_score gate runs.

The score is Stryker's: (killed + timeout) / (killed + timeout + survived +
no coverage). A timed-out mutant counts as detected; compile-error,
runtime-error and ignored mutants are left out.

The base is, first match wins: --base (empty or 'auto' counts as not given);
the CI provider's PR target branch (e.g. GITHUB_BASE_REF); origin/HEAD.

Scored are every mutant in the files the report mutated that the change
touched, plus, in other files, the mutants a test in a changed test file
runs over (the report's testFiles and coveredBy, which Stryker writes with
coverageAnalysis "perTest"). A change that only strengthens tests therefore
scores the code those tests run. --scope (git pathspecs, relative to the
current directory) restricts the scored files to the paths it names.

Report paths are matched against repository paths: an absolute path is made
relative to the repository root, a relative one is resolved against
--report-root, itself relative to the repository root (e.g. apps/backender
when Stryker ran from that app). --report is relative to the current
directory.

The report must describe the current code. It is refused as stale when it
is older than HEAD's committer time or than any changed file, or when the
report's copy of a scored file or of a changed test differs from the file
on disk, or when it still lists a file the change deleted or renamed: run Stryker right
before this command. Changed source files the
report neither mutated nor ran are named in the output.

Exit code 0 when the score is at or above --min; 1 below it, printing every
surviving and uncovered mutant; 2 for a usage error (--min and --report have
no default), no merge base, a missing, malformed or stale report, nothing
to score (no changed mutated file and no changed test covering one), zero
valid mutants in the scored files, or a crash.

Examples:
  levr gates mutation-score --report apps/backender/reports/mutation/mutation.json --report-root apps/backender --min 70
  levr gates mutation-score --report reports/mutation/mutation.json --min 60 --scope src/parsers --base origin/main`
	},
	parameters: { flags: {
		report: {
			kind: "parsed",
			parse: String,
			brief: "Stryker mutation-testing report JSON to read",
			placeholder: "file",
			optional: true
		},
		min: {
			kind: "parsed",
			parse: String,
			brief: "Minimum mutation score in percent (required, no default)",
			placeholder: "percent",
			optional: true
		},
		base: {
			kind: "parsed",
			parse: String,
			brief: "Base ref to diff against; empty or 'auto' means auto-detect",
			placeholder: "ref",
			default: ""
		},
		scope: {
			kind: "parsed",
			parse: String,
			brief: "Only score files under this path (repeatable)",
			placeholder: "path",
			variadic: true,
			optional: true
		},
		"report-root": {
			kind: "parsed",
			parse: String,
			brief: "Directory, relative to the repository root, that relative report paths are resolved against",
			placeholder: "dir",
			default: "."
		}
	} },
	loader: async () => {
		const { gatesMutationScoreHandler } = await import("./mutationScoreHandler-Cz4VYBGQ.js");
		return gatesMutationScoreHandler;
	}
});

//#endregion
//#region src/commands/gates/refs.ts
const gatesRefsCommand = buildCommand({
	docs: {
		brief: "Check that a symbol is declared in a scope and referenced elsewhere",
		fullDescription: `Find where a symbol is declared under --scope and count the references to it
from other modules, through the language's own tooling. This is the command a
symbol_referenced gate runs.

Exit code 0 when the symbol is declared in the scope and referenced from
outside its declaring file, 1 when it is not referenced or not found, and 2 for
a usage, scope or toolchain error.

--scope must be a directory (or file) inside the repository, narrower than the
repository root. References from test code are not counted unless
--include-tests is set.

Class and interface methods (ts): write the symbol as Class.method to look it
up only as a member of the class or interface named before the dot, wherever
it is declared (inside a namespace too; an object literal of that name does
not count). A Class.method that cannot be found is exit 2 ("cannot resolve a member
symbol"), never a "not referenced" verdict. A plain name is looked up at top
level first; when every top-level declaration is in a test file (and
--include-tests is not set) its class, interface and object-literal members
are searched too.

Languages:
  ts    tsgo --lsp. Needs typescript and @typescript/native-preview installed
        in the checkout.
  rust  rust-analyzer. Needs \`rustup component add rust-analyzer\`; waits for
        indexing to finish (CODE_INTEL_RA_TIMEOUT_MS, default 300000).

Examples:
  levr gates refs --lang ts --symbol GateDefinitionSeeder --scope packages/db-core/src
  levr gates refs --lang ts --symbol ISQLiteClient.batchWriteDurable --scope apps/client/app/sqlite
  levr gates refs --lang rust --symbol used_helper --scope crates/core/src`
	},
	parameters: { flags: {
		lang: {
			kind: "parsed",
			parse: String,
			brief: "Language engine: ts or rust",
			placeholder: "lang"
		},
		symbol: {
			kind: "parsed",
			parse: String,
			brief: "Symbol name to resolve; Class.method for a member",
			placeholder: "name"
		},
		scope: {
			kind: "parsed",
			parse: String,
			brief: "Directory to search for the declaration, inside the repository",
			placeholder: "dir"
		},
		"include-tests": {
			kind: "boolean",
			default: false,
			brief: "Count references from test code"
		}
	} },
	loader: async () => {
		const { gatesRefsHandler } = await import("./refsHandler-DoJMrMgc.js");
		return gatesRefsHandler;
	}
});

//#endregion
//#region src/commands/gates/run.ts
const gatesRunCommand = buildCommand({
	docs: {
		brief: "Run an issue's gate commands and report the raw results",
		fullDescription: `Verify an issue's gates, run every local command from the current
directory (run it from the repo root), and report the raw exit code and output
tails so the server can derive each verdict.

File checks (inspect ops, printed as \`npx @levr-one/cli gates inspect '…'\`)
run inside this CLI and spawn nothing. Every other command runs EXACTLY as the
server returned it, in /bin/bash -c (or sh).

Each command is printed before it runs; use --dry-run to read them first. A
dry run runs nothing locally and shows, per command, where it would run
(\`runs\`) and the server's approval (\`approval\`). It still calls the
server's verify, which records state there. A \`confirm\` approval is not
prompted for yet: the command runs. The server validates every local command
before handing it out: a command that fails its check comes back as a
verification error, never as a command to run.

Guided gates are listed, not run: perform them and report what you observed
with report_gate_results step_results[].

ci_workflow gates (ENG-8389) run in the target repository's GitHub Actions
through your gh login: each is dispatched (or a reusable run for the same
commit is found), its begin report filed, and, without --background, waited
for until the run reports. Local gates always run to completion first.
  --background  dispatch or find the CI runs, report their begin, and return;
                follow up with levr gates wait or levr gates status
  --rerun       always dispatch a new CI run, even for a gate already
                in_progress (its old run is cancelled once the new one is
                bound). A run dispatched for another commit than HEAD is
                cancelled, reported, and replaced by a run for HEAD.

A gate in_progress on a run for another commit than HEAD (pushed since) is
refused HEAD_MOVED without --rerun (exit 1): the local gates still run and are
reported first, and nothing is dispatched for it.

Exit code 0 when every gate passes after the report, 1 otherwise. Under
--background, 0 also when nothing failed and the remaining gates are
in_progress. A --dry-run judges the gates as they stand: 0 only when every
listed gate is pass or not_applicable (or in_progress under --background),
so a dry run that lists a command to run, or no gate, exits 1. Advisory gates
never make it 1.

Examples:
  levr gates run ENG-50
  levr gates run ENG-50 --dry-run      # list the commands; run and report nothing
  levr gates run <issue-uuid> --json
  levr gates run ENG-50 --background   # leave CI gates running
  levr gates run ENG-50 --rerun        # dispatch fresh CI runs`
	},
	parameters: {
		positional: {
			kind: "tuple",
			parameters: [{
				parse: String,
				brief: "Issue identifier (ENG-50) or UUID",
				placeholder: "issue",
				optional: false
			}]
		},
		flags: {
			"workspace-id": {
				kind: "parsed",
				parse: String,
				brief: "Workspace ID: needed with a login token and several workspaces; a personal access token is bound to its own",
				placeholder: "uuid",
				optional: true
			},
			"dry-run": {
				kind: "boolean",
				default: false,
				brief: "List the commands and the report entries they would produce; run nothing"
			},
			json: {
				kind: "boolean",
				default: false,
				brief: "Print machine-readable JSON"
			},
			verbose: {
				kind: "boolean",
				default: false,
				brief: "Show detailed output"
			},
			background: {
				kind: "boolean",
				default: false,
				brief: "Dispatch or find ci_workflow gates, report their begin, and return with them in_progress; local gates still run in the foreground"
			},
			rerun: {
				kind: "boolean",
				default: false,
				brief: "Always dispatch a new run for ci_workflow gates, including one already in_progress"
			},
			ci: {
				kind: "boolean",
				default: false,
				brief: "Declare this run is CI. On GitHub Actions, attach an OIDC token (audience levr:<workspace_id>); without one the server records the run as unverified"
			}
		},
		aliases: {
			w: "workspace-id",
			v: "verbose"
		}
	},
	loader: async () => {
		const { gatesRunHandler } = await import("./runHandler-CeC5pXFV.js");
		return gatesRunHandler;
	}
});

//#endregion
//#region src/commands/gates/setup.ts
/**
* [issue:ENG-8225] `levr gates setup` (plan ENG-8199 D7): detect the
* repository, the judge CLIs and the toolchain, propose, confirm, write
* through `levr gates bindings import`'s endpoint, and read the result back.
*/
const gatesSetupCommand = buildCommand({
	docs: {
		brief: "Detect this repo's judge CLIs and commands and write its gate bindings",
		fullDescription: `Run inside one of your repositories. Setup:

  1. reads the git root and the origin remote (an ssh alias such as
     git@github-work:acme/api.git is resolved with \`ssh -G\` when you say it
     is one) and finds the repository in Levr, offering to add it;
  2. chooses the scope: this repository when the workspace already has
     bindings for it, or when you opt in; otherwise the whole workspace. The
     choice is always printed;
  3. looks for the judge CLIs (codex, claude, gemini, agy, grok) on PATH: one
     is used, several are offered with no default, none prints a prompt to
     paste into your coding agent to set a judge up over MCP;
  4. proposes typecheck, unit test, e2e test and lint commands from
     package.json, Cargo.toml, go.mod, pyproject.toml and composer.json, each
     unselected until you choose it;
  5. shows the dry run (create / exists / differs / replace), asks before it
     writes, then reads the bindings back and checks each one.

An existing judge binding that differs is replaced only after you confirm it.

Owner or Admin only: a Member is told so.

--yes asks nothing and accepts only what was passed: the judge from --judge,
no detected command, no new repository entry. --judge also sets the UX flow
judge when that judge reads images or video (otherwise the UX flow judge is
not written, and setup says so); --ux-flow-judge sets a different one. A UX
flow judge setting already stored is kept.

--ux-flow-judge answers the UX flow judge question, which is then not asked.
It must name a judge that reads images or video; any other exits 2 and
writes nothing.

Exit code 0 on success; 1 when the server refuses, a row differs, or the
read-back does not match; 2 outside a git repository or for a usage error;
130 when a prompt is cancelled (Ctrl+C).

Examples:
  levr gates setup
  levr gates setup --dry-run
  levr gates setup --yes --judge claude
  levr gates setup --yes --judge agy --ux-flow-judge gemini`
	},
	parameters: {
		flags: {
			"dry-run": {
				kind: "boolean",
				default: false,
				brief: "Show the plan; write nothing"
			},
			yes: {
				kind: "boolean",
				default: false,
				brief: "Ask nothing; accept only what was explicitly passed"
			},
			judge: {
				kind: "parsed",
				parse: String,
				brief: "The judge preset to bind (codex, claude, gemini, agy, grok)",
				placeholder: "id",
				optional: true
			},
			"ux-flow-judge": {
				kind: "parsed",
				parse: String,
				brief: "The UX flow judge preset to bind: one that reads images or video (codex, claude, gemini)",
				placeholder: "id",
				optional: true
			},
			"workspace-id": {
				kind: "parsed",
				parse: String,
				brief: "Workspace ID: needed with a login token and several workspaces; a personal access token is bound to its own",
				placeholder: "uuid",
				optional: true
			}
		},
		aliases: {
			y: "yes",
			w: "workspace-id"
		}
	},
	loader: async () => {
		const { gatesSetupHandler } = await import("./setupHandler-BbqfgWwx.js");
		return gatesSetupHandler;
	}
});

//#endregion
//#region src/commands/gates/status.ts
async function gatesStatusHandler(flags, issue) {
	if (flags.verbose) this.logger.setVerbose(true);
	const out = (s) => this.process.stdout.write(`${s}\n`);
	const { openGateSession, resolveIssueRef, sdkCiGateApi, gatesRunDeps } = await import("./runHandler-CeC5pXFV.js");
	const { checkIssueCiGates, CiWorkflowError } = await import("./ci-workflow-3B5Vg7H8.js");
	const session = await openGateSession.call(this, flags["workspace-id"]);
	if (!session) return;
	const resolved = await resolveIssueRef.call(this, issue, session.workspaceId);
	if (!resolved) return;
	const api = sdkCiGateApi(session.refreshAuth);
	const deps = gatesRunDeps.ciDeps(api, out);
	try {
		const before = await api.gateStatus(resolved.issueId);
		for (const gate of before.gates) {
			if (gate.in_progress) continue;
			out(`${gate.gate_name ?? gate.link_id}: ${gate.status}`);
		}
		const outcomes = await checkIssueCiGates(deps, resolved.issueId, void 0, /* @__PURE__ */ new Map(), 1);
		const { outcomeFails } = await import("./wait-C1v7zVV1.js");
		this.process.exitCode = outcomes.some(outcomeFails) ? 1 : 0;
	} catch (error) {
		if (!(error instanceof CiWorkflowError)) throw error;
		this.logger.error(error.message);
		this.process.exitCode = 1;
	}
}
const gatesStatusCommand = buildCommand({
	docs: {
		brief: "Show an issue's gates and check in on its CI runs",
		fullDescription: `Read an issue's gate status (never verify) and check each in_progress
ci_workflow gate's GitHub Actions run once: file a check-in, or the final
report when the run completed. A gate redeployed during its run is printed
superseded and its run cancelled, as is every run no attempt is bound to.
A gate waived during its run prints as waived and its run is cancelled; that
never fails the exit code.

Exit code 1 when a checked gate ended fail, superseded or refused (a gh or
API failure included: one pass never retries it); else 0.

Example:
  levr gates status ENG-50`
	},
	parameters: {
		positional: {
			kind: "tuple",
			parameters: [{
				parse: String,
				brief: "Issue identifier (ENG-50) or UUID",
				placeholder: "issue",
				optional: false
			}]
		},
		flags: {
			"workspace-id": {
				kind: "parsed",
				parse: String,
				brief: "Workspace ID (see levr gates run --help)",
				placeholder: "uuid",
				optional: true
			},
			verbose: {
				kind: "boolean",
				default: false,
				brief: "Show detailed output"
			}
		},
		aliases: {
			w: "workspace-id",
			v: "verbose"
		}
	},
	func: gatesStatusHandler
});

//#endregion
//#region src/commands/gates/add.ts
/** `levr gates add <file>` (ENG-20338, plan ENG-20287 D5.5). */
const gatesAddCommand = buildCommand({
	docs: {
		brief: "Add a gate to a gate file",
		fullDescription: `Append a gate to a gate file, keeping its comments, and write it
atomically. A duplicate id or an invalid gate is refused and the file is
left unchanged.

Example:
  levr gates add D1.gates.yaml --id g02 --name "Service wired" \\
    --technique pattern --type file_contains \\
    --params '{"path":"src/app.ts","keywords":["WidgetService"]}' --expected ">= 1"`
	},
	parameters: {
		positional: {
			kind: "tuple",
			parameters: [{
				parse: String,
				brief: "Gate file",
				placeholder: "file",
				optional: false
			}]
		},
		flags: {
			id: {
				kind: "parsed",
				parse: String,
				brief: "Gate id (g02)",
				placeholder: "id"
			},
			name: {
				kind: "parsed",
				parse: String,
				brief: "Gate name",
				placeholder: "name"
			},
			technique: {
				kind: "parsed",
				parse: String,
				brief: "presence | pattern | structure | semantic | execution | state",
				placeholder: "technique"
			},
			type: {
				kind: "parsed",
				parse: String,
				brief: "Gate type (file_exists)",
				placeholder: "type"
			},
			params: {
				kind: "parsed",
				parse: String,
				brief: "Params as a JSON object",
				placeholder: "json"
			},
			expected: {
				kind: "parsed",
				parse: String,
				brief: "Expected result",
				placeholder: "text",
				optional: true
			},
			description: {
				kind: "parsed",
				parse: String,
				brief: "Gate description",
				placeholder: "text",
				optional: true
			},
			advisory: {
				kind: "parsed",
				parse: String,
				brief: "Make the gate advisory (required: false) for this reason",
				placeholder: "reason",
				optional: true
			}
		}
	},
	func: async function(flags, file) {
		const { addGateToFile } = await import("./gateFileHandler-CxSyX1UL.js");
		addGateToFile.call(this, flags, file);
	}
});

//#endregion
//#region src/commands/gates/deploy.ts
/** Every code once: a code the API adds or drops fails the typecheck here. */
const CHANGE_REASON_CODES = Object.keys({
	mis_authored: true,
	decision: true,
	amendment: true,
	rename: true,
	admin: true
});
/**
* `levr gates deploy <file...>` (ENG-20338, plan ENG-20287 D5.4, D5.11):
* send gate files (or a legacy plan's gate tables) through the SDK deploy
* op. The request body is never printed.
*/
const gatesDeployCommand = buildCommand({
	docs: {
		brief: "Deploy gate files (or a legacy plan) to their issues",
		fullDescription: `Send each gate file's text, unchanged, to the deploy-gates API and
print the result: counts, warnings, refused rows, and changes the server
deferred or revoked. The request body is never printed. To run the gates
after a deploy, use levr gates run.

--sync removes the gates of each issue that no gate in its file matches
(a partial file, from pull --partial, is refused with --sync). A file with
no gates under --sync would remove every gate on its issue, so it is
refused unless --remove-all says that is meant (or --dry-run). --dry-run
plans everything and writes nothing. --change-reason and
--change-reason-code are required by the server to change, make advisory or
withdraw a gate that has been run, once work on its issue has started.

A gate whose test another issue also uses keeps that test's name when this
file declares another (the result says "name kept"); --rename-reused renames
the shared test everywhere instead. Every deploy also runs the server's own
checks (validate: true): an ambiguous pattern is refused, and advice such as
a missing standard gate category is printed.

--plan <plan.md> --issue-map D1=ENG-1,D2=ENG-2 deploys a legacy plan's
markdown gate tables, resolving {this_issue_uuid}, {deliverable_issue_uuid}
and {dN_uuid} from the issue map. On an issue the old gate parser deployed,
run with --dry-run --sync first: per-row gates replace its clustered tests.

Exit code 0 only when the deploy committed (or, with --dry-run, planned
without committing) and no row was skipped; else 1.

Examples:
  levr gates deploy deliverables/*.gates.yaml
  levr gates deploy --sync --dry-run deliverables/D1.gates.yaml
  levr gates deploy --plan plan.md --issue-map D1=ENG-1,D2=ENG-2`
	},
	parameters: {
		positional: {
			kind: "array",
			parameter: {
				parse: String,
				brief: "Gate files to deploy",
				placeholder: "file"
			}
		},
		flags: {
			sync: {
				kind: "boolean",
				default: false,
				brief: "Remove each issue's gates that its file no longer declares"
			},
			"dry-run": {
				kind: "boolean",
				default: false,
				brief: "Plan the deploy and write nothing"
			},
			"remove-all": {
				kind: "boolean",
				default: false,
				brief: "With --sync: allow a file with no gates, removing every gate on its issue"
			},
			"change-reason": {
				kind: "parsed",
				parse: String,
				brief: "Why a run or verified gate changes (sent as change_reason)",
				placeholder: "text",
				optional: true
			},
			"change-reason-code": {
				kind: "enum",
				values: CHANGE_REASON_CODES,
				brief: "The kind of change (sent as change_reason_code)",
				optional: true
			},
			"change-ref": {
				kind: "parsed",
				parse: String,
				brief: "The criterion (AC-D1-2) or decision behind the change (sent as change_ref)",
				placeholder: "id",
				optional: true
			},
			"rename-reused": {
				kind: "boolean",
				optional: true,
				brief: "Rename a test other issues share to the name this file declares"
			},
			plan: {
				kind: "parsed",
				parse: String,
				brief: "A legacy single-file plan whose markdown gate tables to deploy",
				placeholder: "plan.md",
				optional: true
			},
			"issue-map": {
				kind: "parsed",
				parse: String,
				brief: "With --plan: D1=ENG-1,D2=ENG-2,...",
				placeholder: "map",
				optional: true
			},
			"workspace-id": {
				kind: "parsed",
				parse: String,
				brief: "Workspace ID (see levr gates run --help)",
				placeholder: "uuid",
				optional: true
			}
		},
		aliases: { w: "workspace-id" }
	},
	func: async function(flags, ...files) {
		const { deployGateFiles, gatesDeployHandler } = await import("./gateFileHandler-CxSyX1UL.js");
		if (flags.plan === void 0 && flags["issue-map"] === void 0) {
			await deployGateFiles.call(this, flags, files);
			return;
		}
		await gatesDeployHandler.call(this, flags, ...files);
	}
});

//#endregion
//#region src/commands/gates/diff.ts
/**
* `levr gates diff <file>` (ENG-20344): compare a gate file with the gates
* deployed on its issue, without a hand-written read-back program.
*/
const gatesDiffCommand = buildCommand({
	docs: {
		brief: "Compare a gate file with its issue's deployed gates",
		fullDescription: `Read the gate file, fetch the gates deployed on its issue (as levr gates
pull does) and print, gate by gate, matched by name as a deploy matches
them:

  + name   in the file, not deployed (a deploy would create it)
  - name   deployed, not in the file (deploy --sync would remove it)
  ~ name   both, with each field that differs (deployed value, file value)
  ? name   deployed, but a gate file cannot hold it
  ! name   deployed as one clustered test the export splits into gates;
           deploy --sync of the file replaces it

A gate only in the file and one only deployed with the same checks are
shown as one renamed gate (~ new (renamed from old; same checks)), as a
deploy matches them. A gate name used twice on either side is an error.

Placeholders for the file's own issue ({this_issue_uuid}) are resolved
before comparing. Nothing is written.

Exit code 0 when the file and the deployed gates agree; 1 when they differ
or the check could not run.

Example:
  levr gates diff deliverables/D1.gates.yaml`
	},
	parameters: {
		positional: {
			kind: "tuple",
			parameters: [{
				parse: String,
				brief: "Gate file to compare",
				placeholder: "file",
				optional: false
			}]
		},
		flags: { "workspace-id": {
			kind: "parsed",
			parse: String,
			brief: "Workspace ID (see levr gates run --help)",
			placeholder: "uuid",
			optional: true
		} },
		aliases: { w: "workspace-id" }
	},
	func: async function(flags, file) {
		const { diffGateFile } = await import("./gateFileHandler-CxSyX1UL.js");
		await diffGateFile.call(this, flags, file);
	}
});

//#endregion
//#region src/commands/gates/edit.ts
/** `levr gates edit <file> <id>` (ENG-20338, plan ENG-20287 D5.5). */
const gatesEditCommand = buildCommand({
	docs: {
		brief: "Change fields of a gate in a gate file",
		fullDescription: `Change the named fields of the gate with <id>, keeping comments and
every other field, and write the file atomically. An unknown id or an
invalid result is refused and the file is left unchanged.

Example:
  levr gates edit D1.gates.yaml g02 --expected ">= 2"
  levr gates edit D1.gates.yaml g03 --advisory "heuristic only"`
	},
	parameters: {
		positional: {
			kind: "tuple",
			parameters: [{
				parse: String,
				brief: "Gate file",
				placeholder: "file",
				optional: false
			}, {
				parse: String,
				brief: "Gate id",
				placeholder: "id",
				optional: false
			}]
		},
		flags: {
			name: {
				kind: "parsed",
				parse: String,
				brief: "New name",
				placeholder: "name",
				optional: true
			},
			description: {
				kind: "parsed",
				parse: String,
				brief: "New description",
				placeholder: "text",
				optional: true
			},
			technique: {
				kind: "parsed",
				parse: String,
				brief: "New technique",
				placeholder: "technique",
				optional: true
			},
			type: {
				kind: "parsed",
				parse: String,
				brief: "New gate type",
				placeholder: "type",
				optional: true
			},
			params: {
				kind: "parsed",
				parse: String,
				brief: "New params (JSON object; replaces all params)",
				placeholder: "json",
				optional: true
			},
			expected: {
				kind: "parsed",
				parse: String,
				brief: "New expected result",
				placeholder: "text",
				optional: true
			},
			advisory: {
				kind: "parsed",
				parse: String,
				brief: "Make the gate advisory for this reason",
				placeholder: "reason",
				optional: true
			},
			required: {
				kind: "boolean",
				optional: true,
				brief: "Make the gate required (clears advisory_reason)"
			}
		}
	},
	func: async function(flags, file, id) {
		const { editGateInFile } = await import("./gateFileHandler-CxSyX1UL.js");
		editGateInFile.call(this, flags, file, id);
	}
});

//#endregion
//#region src/commands/gates/init.ts
/**
* `levr gates init <file>` (ENG-20338, plan ENG-20287 D5.2): a gate file v1
* skeleton. It refuses an existing file, always: no flag replaces one.
*/
const gatesInitCommand = buildCommand({
	docs: {
		brief: "Write a new gate file skeleton",
		fullDescription: `Write a gate file v1 skeleton (with the yaml-language-server schema
comment) at <file>. An existing file is never replaced: edit it with
levr gates add / edit / remove instead.

Example:
  levr gates init deliverables/D1.gates.yaml --issue ENG-50 --deliverable D1`
	},
	parameters: {
		positional: {
			kind: "tuple",
			parameters: [{
				parse: String,
				brief: "Gate file to create",
				placeholder: "file",
				optional: false
			}]
		},
		flags: {
			issue: {
				kind: "parsed",
				parse: String,
				brief: "Issue identifier (ENG-50) or UUID; set it later with set-issue",
				placeholder: "issue",
				optional: true
			},
			deliverable: {
				kind: "parsed",
				parse: String,
				brief: "Plan-local deliverable key (D1)",
				placeholder: "Dn",
				optional: true
			}
		}
	},
	func: async function(flags, file) {
		const { initGateFile } = await import("./gateFileHandler-CxSyX1UL.js");
		initGateFile.call(this, flags, file);
	}
});

//#endregion
//#region src/commands/gates/pull.ts
/** `levr gates pull <issue>` (ENG-20338, plan ENG-20287 D5.7). */
const gatesPullCommand = buildCommand({
	docs: {
		brief: "Write an issue's deployed gates as a gate file",
		fullDescription: `Read an issue's deployed gates as a gate file v1 and write it to --out
(or print it). When some gates cannot be held by a gate file, they are
listed and nothing is written, unless --partial: then the rest is written
marked partial: true, which deploy --sync refuses. A clustered test the
server exports one gate per step is listed as "<name> → N gates": it stays
one clustered test on the server until a deploy --sync of the file removes
it (a plain deploy adds the N gates beside it).

--out is never replaced without --force.

Example:
  levr gates pull ENG-50 --out deliverables/D1.gates.yaml`
	},
	parameters: {
		positional: {
			kind: "tuple",
			parameters: [{
				parse: String,
				brief: "Issue identifier (ENG-50) or UUID",
				placeholder: "issue",
				optional: false
			}]
		},
		flags: {
			out: {
				kind: "parsed",
				parse: String,
				brief: "File to write (default: print to stdout)",
				placeholder: "file",
				optional: true
			},
			partial: {
				kind: "boolean",
				default: false,
				brief: "Write the exportable gates, marked partial: true"
			},
			force: {
				kind: "boolean",
				default: false,
				brief: "Replace an existing --out file"
			},
			"workspace-id": {
				kind: "parsed",
				parse: String,
				brief: "Workspace ID (see levr gates run --help)",
				placeholder: "uuid",
				optional: true
			}
		},
		aliases: { w: "workspace-id" }
	},
	func: async function(flags, issue) {
		const { pullGateFile } = await import("./gateFileHandler-CxSyX1UL.js");
		await pullGateFile.call(this, flags, issue);
	}
});

//#endregion
//#region src/commands/gates/remove.ts
/** `levr gates remove <file> <id>` (ENG-20338, plan ENG-20287 D5.5). */
const gatesRemoveCommand = buildCommand({
	docs: {
		brief: "Remove a gate from a gate file",
		fullDescription: `Remove the gate with <id> from the file and write it atomically. It is
removed from the issue at the next levr gates deploy --sync.

Example:
  levr gates remove D1.gates.yaml g04`
	},
	parameters: {
		positional: {
			kind: "tuple",
			parameters: [{
				parse: String,
				brief: "Gate file",
				placeholder: "file",
				optional: false
			}, {
				parse: String,
				brief: "Gate id",
				placeholder: "id",
				optional: false
			}]
		},
		flags: {}
	},
	func: async function(_flags, file, id) {
		const { removeGateFromFile } = await import("./gateFileHandler-CxSyX1UL.js");
		removeGateFromFile.call(this, {}, file, id);
	}
});

//#endregion
//#region src/commands/gates/render.ts
/** `levr gates render <file>` (ENG-20338, plan ENG-20287 D5.8). */
const gatesRenderCommand = buildCommand({
	docs: { brief: "Print a gate file as a markdown gate table" },
	parameters: {
		positional: {
			kind: "tuple",
			parameters: [{
				parse: String,
				brief: "Gate file",
				placeholder: "file",
				optional: false
			}]
		},
		flags: {}
	},
	func: async function(_flags, file) {
		const { renderGateFile } = await import("./gateFileHandler-CxSyX1UL.js");
		renderGateFile.call(this, {}, file);
	}
});

//#endregion
//#region src/commands/gates/schema.ts
/** `levr gates schema` (ENG-20338, plan ENG-20287 D5.8). */
const gatesSchemaCommand = buildCommand({
	docs: { brief: "Print the gate file v1 JSON Schema" },
	parameters: {
		positional: {
			kind: "tuple",
			parameters: []
		},
		flags: {}
	},
	func: async function() {
		const { printGateFileSchema } = await import("./gateFileHandler-CxSyX1UL.js");
		printGateFileSchema.call(this, {});
	}
});

//#endregion
//#region src/commands/gates/set-issue.ts
/**
* `levr gates set-issue <file...> --issue ENG-n` (ENG-20338, plan ENG-20287
* D5.2, review R1 C27): stamp gate files written before their issue existed.
*/
const gatesSetIssueCommand = buildCommand({
	docs: {
		brief: "Set the issue of one or more gate files",
		fullDescription: `Set or replace the file-level issue of each gate file, keeping its
comments and key order, and write it atomically.

Example:
  levr gates set-issue deliverables/D1.gates.yaml --issue ENG-50`
	},
	parameters: {
		positional: {
			kind: "array",
			parameter: {
				parse: String,
				brief: "Gate files to stamp",
				placeholder: "file"
			}
		},
		flags: { issue: {
			kind: "parsed",
			parse: String,
			brief: "Issue identifier (ENG-50) or UUID",
			placeholder: "issue"
		} }
	},
	func: async function(flags, ...files) {
		const { setGateFileIssue } = await import("./gateFileHandler-CxSyX1UL.js");
		setGateFileIssue.call(this, flags, ...files);
	}
});

//#endregion
//#region src/commands/gates/validate.ts
/**
* `levr gates validate <file...>` (ENG-20338, plan ENG-20287 D5.3): check
* gate files offline, and with `--online` against the server's registry as
* a dry-run deploy that writes nothing.
*/
const gatesValidateCommand = buildCommand({
	docs: {
		brief: "Check gate files (offline, or against the server with --online)",
		fullDescription: `Parse and validate each gate file offline and print every error as
file:line:col message. --online then sends the files to the server as a
dry-run deploy (dry_run: true, nothing is written) and prints its warnings
and refusals. A governed change (a gate that has run, on an issue whose work
has started) needs --change-reason and --change-reason-code here too, as it
does on deploy.

Each semantic code check (spec_conformance, behavioral_intent,
edge_case_coverage) is also checked offline: its path must name exactly one
readable file in the checkout, and its question is linted for wording a judge
reads badly. A blocking finding exits 1; warnings print and the file still
passes. A file with no gates is an error.

--plan <plan.md> checks a legacy plan's markdown gate tables the same way,
without deploying (the checks levr gates deploy --plan runs first).

Exit code 1 on any error or refusal; else 0.

Examples:
  levr gates validate deliverables/*.gates.yaml
  levr gates validate --online --min-gates 12 --require-techniques D1.gates.yaml
  levr gates validate --plan specs/plans/x/plan.md`
	},
	parameters: {
		positional: {
			kind: "array",
			parameter: {
				parse: String,
				brief: "Gate files to check",
				placeholder: "file"
			}
		},
		flags: {
			online: {
				kind: "boolean",
				default: false,
				brief: "Also check against the server (a dry-run deploy)"
			},
			"min-gates": {
				kind: "parsed",
				parse: numberParser,
				brief: "Fewest gates each file must carry",
				placeholder: "n",
				optional: true
			},
			"require-techniques": {
				kind: "boolean",
				default: false,
				brief: "Require presence, pattern, structure and execution gates"
			},
			"change-reason": {
				kind: "parsed",
				parse: String,
				brief: "With --online: why a run or verified gate changes (sent as change_reason)",
				placeholder: "text",
				optional: true
			},
			"change-reason-code": {
				kind: "enum",
				values: CHANGE_REASON_CODES,
				brief: "With --online: the kind of change (sent as change_reason_code)",
				optional: true
			},
			"change-ref": {
				kind: "parsed",
				parse: String,
				brief: "With --online: the criterion or decision behind the change (sent as change_ref)",
				placeholder: "id",
				optional: true
			},
			plan: {
				kind: "parsed",
				parse: String,
				brief: "Check a legacy plan's markdown gate tables instead of gate files",
				placeholder: "plan.md",
				optional: true
			},
			"workspace-id": {
				kind: "parsed",
				parse: String,
				brief: "Workspace ID for --online (see levr gates run --help)",
				placeholder: "uuid",
				optional: true
			}
		},
		aliases: { w: "workspace-id" }
	},
	func: async function(flags, ...files) {
		const { validateGateFiles } = await import("./gateFileHandler-CxSyX1UL.js");
		await validateGateFiles.call(this, flags, ...files);
	}
});

//#endregion
//#region src/commands/plan/index-command.ts
/** `levr plan index <dir> [--check]` (ENG-20338, plan ENG-20287 D5.9). */
const planIndexCommand = buildCommand({
	docs: {
		brief: "Regenerate a plan bundle's index files",
		fullDescription: `Write index.md and deliverables/index.md of a plan bundle from its
overview and deliverables (OKF v0.3). An output that would land outside the
bundle (a symlinked deliverables/ or index.md) is refused and nothing is
written.

--check writes nothing and exits 1 when either file differs from what would
be written, when a deliverable's x-levr-issue differs from its gate
file's issue, when its x-levr-gates file does not exist, or when that gate
file has no issue while x-levr-issue is declared.

Examples:
  levr plan index specs/plans/my-plan
  levr plan index --check specs/plans/my-plan`
	},
	parameters: {
		positional: {
			kind: "tuple",
			parameters: [{
				parse: String,
				brief: "Plan bundle directory",
				placeholder: "dir",
				optional: false
			}]
		},
		flags: { check: {
			kind: "boolean",
			default: false,
			brief: "Exit 1 when the index files are stale; write nothing"
		} }
	},
	func: async function(flags, dir) {
		const { planIndex } = await import("./planIndexHandler-Cx7jB_d0.js");
		planIndex.call(this, flags, dir);
	}
});

//#endregion
//#region src/commands/attach.ts
const ATTACHMENT_KINDS = [
	"screenshot",
	"video",
	"trace",
	"stdout_log",
	"stderr_log",
	"har",
	"report",
	"attachment",
	"other"
];
const attachCommand = buildCommand({
	docs: {
		brief: "Attach local files to a Levr entity",
		fullDescription: `Upload local files (screenshots, trace.zip, videos, logs) and attach them to
an issue, test, run or execution result, without passing base64 through an
MCP call.

Targets:
  ENG-42                         an issue, by identifier
  TC-5                           a test case
  TR-3                           a run
  <related_type>:<uuid>          any entity with attachments, e.g.
                                 run_result_variant:<uuid>
                                 automation_run_result:<uuid>
  <related_type>:<identifier>    an explicit type, e.g. issue:TC-12 for a
                                 team whose key is TC or TR
An older three-part identifier (ENG-JP-5) is accepted in every form, and
resolves only where a row still holds it.

Files are private: only signed-in workspace members can open them. --embed
also adds a link to the entity so they render there: a new comment on an
issue, test or run, or an append to an execution result's actual result.
Files over 50 MiB are skipped.

--manifest <json> attaches a batch: [{ "target": "...", "files": ["..."],
"kind": "trace", "attempt": 1 }]. --kind and --attempt apply to
automation_run_result targets only.

Exit code 1 when any file fails, is skipped, or an embed write fails.

Examples:
  levr attach ENG-42 screenshot.png
  levr attach run_result_variant:<uuid> shot.png --embed
  levr attach automation_run_result:<uuid> trace.zip --kind trace --attempt 0
  levr attach --manifest extra-artifacts.json`
	},
	parameters: {
		positional: {
			kind: "array",
			parameter: {
				parse: String,
				brief: "Target, then the files to attach",
				placeholder: "target|file"
			}
		},
		flags: {
			"workspace-id": {
				kind: "parsed",
				parse: String,
				brief: "Workspace ID: needed with a login token and several workspaces; a personal access token is bound to its own",
				placeholder: "uuid",
				optional: true
			},
			kind: {
				kind: "enum",
				values: ATTACHMENT_KINDS,
				brief: "Artifact kind (automation_run_result targets only)",
				optional: true
			},
			attempt: {
				kind: "parsed",
				parse: (v) => {
					if (!/^\d+$/.test(v)) throw new Error("--attempt must be >= 0");
					return Number(v);
				},
				brief: "Index of the earlier attempt (automation_run_result only; omit for the final attempt)",
				placeholder: "n",
				optional: true
			},
			embed: {
				kind: "boolean",
				default: false,
				brief: "Also add a markdown link (comment, or actual-result append)"
			},
			manifest: {
				kind: "parsed",
				parse: String,
				brief: "JSON file listing [{ target, files, kind?, attempt? }]",
				placeholder: "file",
				optional: true
			},
			verbose: {
				kind: "boolean",
				default: false,
				brief: "Show detailed output"
			}
		},
		aliases: {
			w: "workspace-id",
			k: "kind",
			e: "embed",
			m: "manifest",
			v: "verbose"
		}
	},
	loader: async () => {
		const { attachHandler } = await import("./attachHandler-C3OvSJK4.js");
		return attachHandler;
	}
});

//#endregion
//#region src/commands/result/append.ts
const resultAppendCommand = buildCommand({
	docs: {
		brief: "Append to an execution result's actual result",
		fullDescription: `Append text to an execution result's actual result, server-side (no
read-modify-write), optionally with local files attached first and embedded
as markdown links. Attached files are private: the links open for signed-in
workspace members.

The target is run_result_variant:<uuid> — the execution result id the levr
MCP tools and levr-browser return.

Examples:
  levr result append run_result_variant:<uuid> --text "Checkout returns 500"
  levr result append run_result_variant:<uuid> --file observed.md --attach shot.png trace.zip`
	},
	parameters: {
		positional: {
			kind: "tuple",
			parameters: [{
				parse: String,
				brief: "run_result_variant:<uuid>",
				placeholder: "target"
			}]
		},
		flags: {
			"workspace-id": {
				kind: "parsed",
				parse: String,
				brief: "Workspace ID: needed with a login token and several workspaces; a personal access token is bound to its own",
				placeholder: "uuid",
				optional: true
			},
			text: {
				kind: "parsed",
				parse: String,
				brief: "Text to append",
				placeholder: "text",
				optional: true
			},
			file: {
				kind: "parsed",
				parse: String,
				brief: "Read the text to append from a file",
				placeholder: "path",
				optional: true
			},
			attach: {
				kind: "parsed",
				parse: String,
				brief: "Files to attach and embed (repeatable)",
				placeholder: "file",
				variadic: true,
				optional: true
			},
			verbose: {
				kind: "boolean",
				default: false,
				brief: "Show detailed output"
			}
		},
		aliases: {
			w: "workspace-id",
			t: "text",
			f: "file",
			a: "attach",
			v: "verbose"
		}
	},
	loader: async () => {
		const { resultAppendHandler } = await import("./appendHandler-BdNOUQkr.js");
		return resultAppendHandler;
	}
});

//#endregion
//#region src/commands/proof/proof.ts
const PROFILES = [
	"short",
	"standard",
	"deep"
];
const dirFlag = {
	kind: "parsed",
	parse: String,
	brief: "Working directory of the proof (default .levr/proof)",
	placeholder: "path",
	optional: true
};
const workspaceFlag = {
	kind: "parsed",
	parse: String,
	brief: "Workspace ID: needed with a login token and several workspaces; a personal access token is bound to its own",
	placeholder: "uuid",
	optional: true
};
const proofStartCommand = buildCommand({
	docs: {
		brief: "Open a proof video session for an issue",
		fullDescription: `Open a narrated proof video session for an issue and draft script.json in
the working directory (default .levr/proof).

Profiles: short (120 s, 1,600 script characters), standard (the default,
240 s, 3,200) and deep (480 s, 6,400).

--add opens the session to add its video beside the issue's current proof
video. Publishing still replaces the current proof video unless
\`levr proof publish\` is given --add too.

--tab-capture records this video with tab capture (sharper on any display,
one Allow tab capture click per recording); --no-tab-capture records a
screencast (no click). Without either, your tab capture preference in
Settings > Proof > Your preferences decides; it is off unless you turned it
on. --voice picks the narration voice for this recording; without it, your
preference, then the workspace default, is used.

Examples:
  levr proof start ENG-42
  levr proof start ENG-42 --profile short
  levr proof start ENG-42 --tab-capture --voice <uuid>`
	},
	parameters: {
		positional: {
			kind: "tuple",
			parameters: [{
				parse: String,
				brief: "Issue identifier or id",
				placeholder: "ISSUE"
			}]
		},
		flags: {
			profile: {
				kind: "enum",
				values: PROFILES,
				brief: "Length profile (default standard)",
				optional: true
			},
			language: {
				kind: "parsed",
				parse: String,
				brief: "Narration language code (default en)",
				placeholder: "code",
				optional: true
			},
			add: {
				kind: "boolean",
				default: false,
				brief: "Open the session to add beside the issue's current proof video"
			},
			"tab-capture": {
				kind: "boolean",
				optional: true,
				brief: "Record with tab capture. Default: your preference"
			},
			"no-tab-capture": {
				kind: "boolean",
				optional: true,
				brief: "Record a screencast (no click). Default: your preference"
			},
			voice: {
				kind: "parsed",
				parse: String,
				brief: "Narration voice id for this recording",
				placeholder: "uuid",
				optional: true
			},
			dir: dirFlag,
			"workspace-id": workspaceFlag
		},
		aliases: {
			p: "profile",
			w: "workspace-id"
		}
	},
	loader: async () => {
		const { proofHandler } = await import("./proofHandler-DLcViOiZ.js");
		return proofHandler.start;
	}
});
const proofApproveScriptCommand = buildCommand({
	docs: {
		brief: "Approve script.json: check it against the profile cap and bind its hash",
		fullDescription: `Check script.json against the session's profile (at most 600 characters a
beat, and the profile's script cap in total) and bind the session to its
hash. A script over the cap is refused, with exit code 1, before anything
is sent. Edit the script afterwards and you must approve it again.`
	},
	parameters: {
		flags: {
			dir: dirFlag,
			"workspace-id": workspaceFlag
		},
		aliases: { w: "workspace-id" }
	},
	loader: async () => {
		const { proofHandler } = await import("./proofHandler-DLcViOiZ.js");
		return proofHandler.approveScript;
	}
});
const proofVoiceCommand = buildCommand({
	docs: {
		brief: "Narrate the beats that changed, through Levr",
		fullDescription: `Narrate the approved script. Only the beats whose text or voice changed
since the last run are sent: script text leaves this machine at this step,
sent to Levr for narration. Levr stores hashes and counts, never the text
or the audio. Each voiced beat is saved in beats/ at once, so after a
network failure a second run sends only the beats still missing.

--voice takes a voice id from your workspace's narration voices; without it
the voice chosen at \`levr proof start --voice\`, then your preference, then
the workspace default, is used.`
	},
	parameters: {
		flags: {
			voice: {
				kind: "parsed",
				parse: String,
				brief: "Narration voice id",
				placeholder: "uuid",
				optional: true
			},
			dir: dirFlag,
			"workspace-id": workspaceFlag
		},
		aliases: { w: "workspace-id" }
	},
	loader: async () => {
		const { proofHandler } = await import("./proofHandler-DLcViOiZ.js");
		return proofHandler.voice;
	}
});
const proofCaptureCommand = buildCommand({
	docs: {
		brief: "Record the screen with Levr Browser, or add a recording",
		fullDescription: `Without --file: print how to record the screen with Levr Browser, in the
session's recording mode (screencast, or tabcapture when the session was
started with tab capture).
With --file: copy a .webm, .mp4, .mov or .mkv recording into the working
directory as the capture the narration plays over.`
	},
	parameters: { flags: {
		file: {
			kind: "parsed",
			parse: String,
			brief: "A screen recording to use as the capture",
			placeholder: "file",
			optional: true
		},
		dir: dirFlag
	} },
	loader: async () => {
		const { proofHandler } = await import("./proofHandler-DLcViOiZ.js");
		return proofHandler.capture;
	}
});
const proofRenderCommand = buildCommand({
	docs: {
		brief: "Render proof.mp4 and its captions with ffmpeg",
		fullDescription: `Render the capture with the voiced narration into proof.mp4 (under the
50 MiB attachment cap) and proof.vtt captions. Needs ffmpeg and ffprobe on
the PATH. A narration longer than the profile's maximum is refused, with
exit code 1, before ffmpeg runs.`
	},
	parameters: { flags: { dir: dirFlag } },
	loader: async () => {
		const { proofHandler } = await import("./proofHandler-DLcViOiZ.js");
		return proofHandler.render;
	}
});
const proofReviewCommand = buildCommand({
	docs: { brief: "Open the rendered MP4 to review it" },
	parameters: { flags: {
		open: {
			kind: "boolean",
			default: true,
			brief: "Open the video in the default player (--no-open to only print its path)"
		},
		dir: dirFlag
	} },
	loader: async () => {
		const { proofHandler } = await import("./proofHandler-DLcViOiZ.js");
		return proofHandler.review;
	}
});
const proofApproveCommand = buildCommand({
	docs: {
		brief: "Approve the reviewed video for publishing",
		fullDescription: `Record the hashes of the reviewed video and captions. \`levr proof publish\`
publishes only these files: anything rendered or changed afterwards must be
reviewed and approved again.`
	},
	parameters: { flags: { dir: dirFlag } },
	loader: async () => {
		const { proofHandler } = await import("./proofHandler-DLcViOiZ.js");
		return proofHandler.approve;
	}
});
const proofPublishCommand = buildCommand({
	docs: {
		brief: "Publish the approved video onto the issue as proof",
		fullDescription: `Upload the approved video and captions and attach them to the issue as its
proof video. Refused, with exit code 1, unless \`levr proof approve\` ran on
exactly these files.

By default publishing replaces the current proof video: it soft-deletes the
current proof video of the issue (it can be restored from the issue). Pass
--add to keep it and add this video beside it.

Examples:
  levr proof publish
  levr proof publish --add`
	},
	parameters: {
		flags: {
			add: {
				kind: "boolean",
				default: false,
				brief: "Keep the issue's current proof video and add this one"
			},
			dir: dirFlag,
			"workspace-id": workspaceFlag
		},
		aliases: { w: "workspace-id" }
	},
	loader: async () => {
		const { proofHandler } = await import("./proofHandler-DLcViOiZ.js");
		return proofHandler.publish;
	}
});
const proofRoutes = buildRouteMap({
	routes: {
		start: proofStartCommand,
		"approve-script": proofApproveScriptCommand,
		voice: proofVoiceCommand,
		capture: proofCaptureCommand,
		render: proofRenderCommand,
		review: proofReviewCommand,
		approve: proofApproveCommand,
		publish: proofPublishCommand
	},
	docs: {
		brief: "Make a narrated proof video for an issue and publish it as proof",
		fullDescription: `Stages: start <ISSUE>, approve-script, voice, capture, render, review,
approve, publish. Script text leaves this machine only at the voice step,
sent to Levr for narration.`
	}
});

//#endregion
//#region src/commands/connections/onDemand.ts
/** [issue:ENG-28523] `levr jira|github on-demand show|enable|disable|set`. */
const connectionFlags = {
	connection: {
		kind: "parsed",
		parse: String,
		brief: "Connection ID (default: the workspace's only connection)",
		placeholder: "id",
		optional: true
	},
	"workspace-id": {
		kind: "parsed",
		parse: String,
		brief: "Workspace ID (for a login token with several workspaces)",
		placeholder: "uuid",
		optional: true
	}
};
const localeFlag = {
	kind: "parsed",
	parse: String,
	brief: "Language of the consent text to show, e.g. es (default: yours)",
	placeholder: "locale",
	optional: true
};
const onOff = (brief) => ({
	kind: "enum",
	values: ["on", "off"],
	brief,
	optional: true
});
function parseMaxBytes(input) {
	const bytes = Number(input);
	if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new SyntaxError("give a whole number of bytes, more than 0");
	return bytes;
}
const settingFlags = {
	...connectionFlags,
	direction: {
		kind: "enum",
		values: [
			"both",
			"inbound",
			"outbound"
		],
		brief: "Which way linked tickets sync",
		optional: true
	},
	comments: onOff("Sync comments"),
	labels: onOff("Sync labels"),
	children: onOff("Bring child tickets along"),
	attachments: {
		kind: "enum",
		values: [
			"lazy",
			"eager",
			"metadata_only"
		],
		brief: "How attachments come across",
		optional: true
	},
	"max-bytes": {
		kind: "parsed",
		parse: parseMaxBytes,
		brief: "Largest attachment to copy, in bytes",
		placeholder: "bytes",
		optional: true
	},
	pause: {
		kind: "boolean",
		brief: "Pause the connection's linked tickets (on its own)",
		optional: true
	},
	resume: {
		kind: "boolean",
		brief: "Resume the connection's linked tickets (on its own)",
		optional: true
	}
};
const ADMIN = "Owner or Admin only; needs 'levr auth login --admin'.";
function showCommand(provider) {
	return buildCommand({
		docs: { brief: "Show a connection's on-demand settings and the consent text" },
		parameters: { flags: {
			...connectionFlags,
			locale: localeFlag
		} },
		loader: async () => {
			const { onDemandShow } = await import("./onDemandHandler-CZwrpWkV.js");
			return function(flags) {
				return onDemandShow(this, provider, flags);
			};
		}
	});
}
function enableCommand(provider) {
	return buildCommand({
		docs: {
			brief: "Turn on-demand linking on, after you accept the consent text",
			fullDescription: `Turn on-demand linking on for a connection.

Shows what this allows and asks you to confirm. Without a terminal, read the
text with 'levr ${provider} on-demand show' and pass its hash with --consent.
If the text has changed since, nothing is turned on and the new text is shown.

${ADMIN}

Examples:
  levr ${provider} on-demand enable
  levr ${provider} on-demand enable --consent <sha256>`
		},
		parameters: { flags: {
			...connectionFlags,
			consent: {
				kind: "parsed",
				parse: String,
				brief: "Accept the consent text with this hash, without being asked (--locale then has no effect)",
				placeholder: "sha256",
				optional: true
			},
			locale: localeFlag
		} },
		loader: async () => {
			const { onDemandEnable } = await import("./onDemandHandler-CZwrpWkV.js");
			return function(flags) {
				return onDemandEnable(this, provider, flags);
			};
		}
	});
}
function disableCommand(provider) {
	return buildCommand({
		docs: {
			brief: "Turn on-demand linking off",
			fullDescription: `Turn on-demand linking off for a connection. Tickets already linked keep
syncing; pause them with 'levr ${provider} on-demand set --pause'.

${ADMIN}`
		},
		parameters: { flags: connectionFlags },
		loader: async () => {
			const { onDemandDisable } = await import("./onDemandHandler-CZwrpWkV.js");
			return function(flags) {
				return onDemandDisable(this, provider, flags);
			};
		}
	});
}
function setDocs(provider) {
	return {
		brief: "Change a connection's linked-ticket settings, or pause or resume",
		fullDescription: `Change the settings of a connection's linked tickets. Only the settings you
pass change. --pause and --resume each go on their own.

${ADMIN}

Examples:
  levr ${provider} on-demand set --comments off --direction inbound
  levr ${provider} on-demand set --pause`
	};
}
const setLoader = (provider) => async () => {
	const { onDemandSet } = await import("./onDemandHandler-CZwrpWkV.js");
	return function(flags) {
		return onDemandSet(this, provider, flags);
	};
};
const jiraOnDemandRoutes = buildRouteMap({
	routes: {
		show: showCommand("jira"),
		enable: enableCommand("jira"),
		disable: disableCommand("jira"),
		set: buildCommand({
			docs: setDocs("jira"),
			parameters: { flags: settingFlags },
			loader: setLoader("jira")
		})
	},
	docs: { brief: "Manage a Jira connection's on-demand linking" }
});
const githubOnDemandRoutes = buildRouteMap({
	routes: {
		show: showCommand("github"),
		enable: enableCommand("github"),
		disable: disableCommand("github"),
		set: buildCommand({
			docs: setDocs("github"),
			parameters: { flags: {
				...settingFlags,
				priority: onOff("Sync priority (no effect yet: priority is not synced with GitHub)")
			} },
			loader: setLoader("github")
		})
	},
	docs: { brief: "Manage a GitHub connection's on-demand linking" }
});

//#endregion
//#region src/commands/connections/allowList.ts
/** [issue:ENG-28523] `levr jira allow-list list|allow|deny`. */
const PROJECT_ID = {
	kind: "tuple",
	parameters: [{
		parse: String,
		brief: "The Jira project's ID (not its key)",
		placeholder: "project-id"
	}]
};
const listCommand$1 = buildCommand({
	docs: { brief: "List the projects on a Jira connection's allow-list" },
	parameters: { flags: connectionFlags },
	loader: async () => {
		const { allowListList } = await import("./allowListHandler-BVGzge7K.js");
		return function(flags) {
			return allowListList(this, flags);
		};
	}
});
const allowCommand = buildCommand({
	docs: {
		brief: "Allow a Jira project for on-demand linking",
		fullDescription: `Allow a Jira project for on-demand linking.

A project that is not on the list yet needs --project-key and
--project-name. A project a Jira admin blocked cannot be allowed from Levr.

Owner or Admin only; needs 'levr auth login --admin'.

Examples:
  levr jira allow-list allow 10001
  levr jira allow-list allow 10002 --project-key OPS --project-name Operations`
	},
	parameters: {
		positional: PROJECT_ID,
		flags: {
			...connectionFlags,
			"project-key": {
				kind: "parsed",
				parse: String,
				brief: "Project key; needed when the project is not on the list yet, ignored once the project is on the list",
				placeholder: "key",
				optional: true
			},
			"project-name": {
				kind: "parsed",
				parse: String,
				brief: "Project name; needed when the project is not on the list yet, ignored once the project is on the list",
				placeholder: "name",
				optional: true
			}
		}
	},
	loader: async () => {
		const { allowListSet } = await import("./allowListHandler-BVGzge7K.js");
		return function(flags, projectId) {
			return allowListSet(this, true, flags, projectId);
		};
	}
});
const denyCommand = buildCommand({
	docs: {
		brief: "Stop allowing a Jira project for on-demand linking",
		fullDescription: `Stop allowing a Jira project that is on the allow-list.

Owner or Admin only; needs 'levr auth login --admin'.

Example:
  levr jira allow-list deny 10001`
	},
	parameters: {
		positional: PROJECT_ID,
		flags: connectionFlags
	},
	loader: async () => {
		const { allowListSet } = await import("./allowListHandler-BVGzge7K.js");
		return function(flags, projectId) {
			return allowListSet(this, false, flags, projectId);
		};
	}
});
const allowListRoutes = buildRouteMap({
	routes: {
		list: listCommand$1,
		allow: allowCommand,
		deny: denyCommand
	},
	docs: { brief: "Choose the Jira projects on-demand linking may use" }
});

//#endregion
//#region src/commands/rules/check.ts
const rulesCheckCommand = buildCommand({
	docs: {
		brief: "Compare the rule tags in md files with Levr",
		fullDescription: `Find every rule tag (<!-- levr:rule RULE-n vN <hash> -->) in the tracked .md
files, or under [path], parse and hash each tagged list item, and compare it
with the rule in Levr: in_sync, stale_version, edited, conflict, missing or
orphaned. Untagged bullets beside tagged ones are reported as
untagged_candidate; a key Levr does not know as unknown_key.

Read-only unless --propose or --publish is given. --propose, from any branch,
files a pending version for each edited block of an active rule (and for a
conflict, against Levr's current version), records no placement, and moves
the block's tag to the text it filed, at the version it becomes once
accepted (the current version + 1), so accepting it needs no commit. A later check
asks Levr what became of that text: pending (left alone), rejected
(rejected_version: \`levr rules write\` reverts it) or accepted (in_sync, no
commit needed). A file merely behind an accepted version reads stale_version,
never conflict. --publish runs only on the repository's
default branch (refused elsewhere with PUBLISH_DEFAULT_BRANCH_ONLY, before any
API call): it records the placements in Levr and files a pending version for
each edited block of an active rule. Outside GitHub Actions it also needs HEAD
to be on origin's default branch already, and it ignores GITHUB_REF.

Exit code: 0 when every block is in sync, 1 otherwise; with --report, 0 except
on a malformed tag. 2 for a usage, connection or API error.

Examples:
  levr rules check --report
  levr rules check docs --report
  levr rules check --report --no-remote
  levr rules check --report --publish
  levr rules check CLAUDE.md --propose`
	},
	parameters: {
		positional: {
			kind: "tuple",
			parameters: [{
				parse: String,
				brief: "File or directory to check (default: the whole repository)",
				placeholder: "path",
				optional: true
			}]
		},
		flags: {
			report: {
				kind: "boolean",
				default: false,
				brief: "Exit 0 unless a tag is malformed"
			},
			propose: {
				kind: "boolean",
				optional: true,
				brief: "File a pending version for each edited block of an active rule (any branch; records no placement)"
			},
			publish: {
				kind: "boolean",
				default: false,
				brief: "Record placements and file pending versions (default branch only)"
			},
			"no-remote": {
				kind: "boolean",
				default: false,
				brief: "Check tag syntax only: no Levr call (for runs without a credential)"
			},
			"workspace-id": {
				kind: "parsed",
				parse: String,
				brief: "Workspace ID (for a login token with several workspaces)",
				placeholder: "uuid",
				optional: true
			}
		}
	},
	loader: async () => {
		const { rulesCheckHandler } = await import("./checkHandler-CdDQ1cXb.js");
		return rulesCheckHandler;
	}
});

//#endregion
//#region src/commands/rules/import.ts
const rulesImportCommand = buildCommand({
	docs: {
		brief: "Propose a rule for each lesson bullet of a section and tag it",
		fullDescription: `For each top-level bullet with a bold title under --section that carries no
rule tag yet, propose a convention rule in Levr and append its tag to the end
of the bullet's last line. The lesson text is never changed.

Evidence comes only from the bullet's docs/dev/lessons-learned.md#<anchor>
link (and the ENG ids in that anchor's section of the doc), else from the
commit that introduced the bullet. A bullet with neither is skipped and
reported as skipped_no_evidence: no proposal, no tag. A git failure is not
"no evidence": that bullet fails, and the command exits non-zero.

Rules are proposed, never activated: a person reviews and accepts them. The
import records no placement; commit the tags and the default-branch
\`levr rules check\` run records them. A re-run skips tagged bullets and
proposes no duplicate. A bullet whose proposal fails is left untagged and
named, and the command exits non-zero. The file is re-read before it is
written: if it changed meanwhile, nothing is written, and the RULE-n keys
already proposed are named (a re-run adopts and tags them).

Examples:
  levr rules import --file CLAUDE.md --section "Lessons Learned"
  levr rules import --file CLAUDE.md --section "Lessons Learned" --dry-run`
	},
	parameters: { flags: {
		file: {
			kind: "parsed",
			parse: String,
			brief: "The md file holding the lessons",
			placeholder: "path"
		},
		section: {
			kind: "parsed",
			parse: String,
			brief: "The heading whose bullets are imported",
			placeholder: "heading"
		},
		repo: {
			kind: "parsed",
			parse: String,
			brief: "owner/name the rules bind to (default: the origin remote)",
			placeholder: "owner/name",
			optional: true
		},
		"repository-id": {
			kind: "parsed",
			parse: String,
			brief: "The repository's id in Levr, bound with its name",
			placeholder: "uuid",
			optional: true
		},
		"dry-run": {
			kind: "boolean",
			optional: true,
			brief: "Resolve evidence and report; propose and write nothing"
		},
		json: {
			kind: "boolean",
			optional: true,
			brief: "Print the report as JSON"
		},
		"workspace-id": {
			kind: "parsed",
			parse: String,
			brief: "Workspace ID (for a login token with several workspaces)",
			placeholder: "uuid",
			optional: true
		}
	} },
	loader: async () => {
		const { rulesImportHandler } = await import("./importHandler-BDUoUTnE.js");
		return rulesImportHandler;
	}
});

//#endregion
//#region src/commands/rules/write.ts
const rulesWriteCommand = buildCommand({
	docs: {
		brief: "Write one rule into an md file as a tagged list item",
		fullDescription: `Insert or update the tagged list item for RULE-n in --file, from the rule as
Levr holds it. Only that item changes. A file that cannot be read, or whose
tags are malformed, is refused; a block that is conflict, edited or orphaned
is never written. A converged block gets a fresh tag and unchanged text.

The command never records the placement in Levr: it prints it. Commit the
write, then run \`levr rules check --publish\` on the default branch, which
records only committed files. --publish is refused. --file must be an .md
file inside the repository.

--section must match a heading exactly (case aside); a miss names the close
headings. --create-section adds a missing one at the end of the file.

A block whose text waits as a pending version is left alone; one whose filed
version was rejected is reverted to Levr's text. An edited or conflicting
block is refused unless --force, which takes Levr's text.

Examples:
  levr rules write RULE-12 --file CLAUDE.md --section "Lessons Learned"
  levr rules write RULE-12 --file AGENTS.md --section "Rules" --create-section`
	},
	parameters: {
		positional: {
			kind: "tuple",
			parameters: [{
				parse: String,
				brief: "The rule key, e.g. RULE-12",
				placeholder: "key"
			}]
		},
		flags: {
			file: {
				kind: "parsed",
				parse: String,
				brief: "The md file to write",
				placeholder: "path"
			},
			section: {
				kind: "parsed",
				parse: String,
				brief: "Heading to add a new item under (default: end of file)",
				placeholder: "heading",
				optional: true
			},
			force: {
				kind: "boolean",
				optional: true,
				brief: "Overwrite an edited or conflicting block with Levr's current text"
			},
			"create-section": {
				kind: "boolean",
				optional: true,
				brief: "Add \"## <section>\" at the end of the file when it has no such heading"
			},
			publish: {
				kind: "boolean",
				default: false,
				brief: "Refused: commit the write, then run `levr rules check --publish`"
			},
			"workspace-id": {
				kind: "parsed",
				parse: String,
				brief: "Workspace ID (for a login token with several workspaces)",
				placeholder: "uuid",
				optional: true
			}
		}
	},
	loader: async () => {
		const { rulesWriteHandler } = await import("./writeHandler-tzDiLRqd.js");
		return rulesWriteHandler;
	}
});

//#endregion
//#region src/app.ts
const authRoutes = buildRouteMap({
	routes: {
		login: loginCommand,
		signup: signupCommand,
		logout: logoutCommand,
		status: statusCommand
	},
	docs: { brief: "Manage authentication" }
});
const workspaceRoutes = buildRouteMap({
	routes: {
		list: listCommand,
		select: selectCommand,
		current: currentCommand
	},
	docs: { brief: "Manage workspace selection" }
});
const gatesBindingsRoutes = buildRouteMap({
	routes: {
		add: gatesBindingsAddCommand,
		export: gatesBindingsExportCommand,
		import: gatesBindingsImportCommand,
		set: gatesBindingsSetCommand
	},
	docs: { brief: "Export, import, add or set the workspace's gate configuration" }
});
const gatesRoutes = buildRouteMap({
	routes: {
		add: gatesAddCommand,
		deploy: gatesDeployCommand,
		diff: gatesDiffCommand,
		edit: gatesEditCommand,
		init: gatesInitCommand,
		pull: gatesPullCommand,
		remove: gatesRemoveCommand,
		render: gatesRenderCommand,
		schema: gatesSchemaCommand,
		"set-issue": gatesSetIssueCommand,
		validate: gatesValidateCommand,
		bindings: gatesBindingsRoutes,
		"changed-coverage": gatesChangedCoverageCommand,
		"ci-run": gatesCiRunCommand,
		"dependency-audit": gatesDependencyAuditCommand,
		"fails-on-base": gatesFailsOnBaseCommand,
		inspect: gatesInspectCommand,
		"mutation-score": gatesMutationScoreCommand,
		refs: gatesRefsCommand,
		run: gatesRunCommand,
		judge: gatesJudgeCommand,
		setup: gatesSetupCommand,
		status: gatesStatusCommand,
		wait: gatesWaitCommand
	},
	docs: { brief: "Author, deploy and run an issue's gates" }
});
const resultRoutes = buildRouteMap({
	routes: { append: resultAppendCommand },
	docs: { brief: "Work with execution results" }
});
const googleRoutes = buildRouteMap({
	routes: { connect: googleConnectCommand },
	docs: { brief: "Connect Google for Sheets imports and exports" }
});
const rulesRoutes = buildRouteMap({
	routes: {
		check: rulesCheckCommand,
		write: rulesWriteCommand,
		import: rulesImportCommand
	},
	docs: { brief: "Check, write and import the rule tags in md files" }
});
const planRoutes = buildRouteMap({
	routes: { index: planIndexCommand },
	docs: { brief: "Work with plan bundles" }
});
const routes = buildRouteMap({
	routes: {
		mcp: buildRouteMap({
			routes: { add: mcpAddCommand },
			docs: { brief: "Wire the Levr MCP server into installed AI clients" }
		}),
		auth: authRoutes,
		workspace: workspaceRoutes,
		gates: gatesRoutes,
		plan: planRoutes,
		push: pushCommand,
		import: importCommand,
		export: exportCommand,
		google: googleRoutes,
		jira: buildRouteMap({
			routes: {
				"on-demand": jiraOnDemandRoutes,
				"allow-list": allowListRoutes
			},
			docs: { brief: "Manage Jira connections" }
		}),
		github: buildRouteMap({
			routes: { "on-demand": githubOnDemandRoutes },
			docs: { brief: "Manage GitHub connections" }
		}),
		attach: attachCommand,
		result: resultRoutes,
		proof: proofRoutes,
		rules: rulesRoutes,
		completion: completionCommand
	},
	docs: { brief: "The command-line interface for Levr" }
});
const app = buildApplication(routes, {
	name: "levr",
	versionInfo: { currentVersion: version },
	localization: { loadText: () => ({
		...text_en,
		exceptionWhileParsingArguments: (exc, ansiColor) => {
			const base = text_en.exceptionWhileParsingArguments(exc, ansiColor);
			const hint = "Run `levr <command> --help` for usage information.";
			return ansiColor ? `${base}\n\x1b[2m${hint}\x1b[22m` : `${base}\n${hint}`;
		}
	}) }
});

//#endregion
//#region src/completion.ts
/**
* Compute shell tab-completion suggestions for the hidden `__complete` entrypoint
* (see src/bin/cli.ts). The scripts emitted by `levr completion bash|zsh`
* register a shell function that invokes `levr __complete <words…>` on each TAB,
* so `rawArgs` (process.argv.slice(2)) is
* `['__complete', <targetCommandName>, ...wordsBeingCompleted]` — note the
* command name is passed through and dropped here, which is why the shell
* scripts pass their FULL word array. A COMP_LINE ending in a space means the
* cursor is on a fresh (empty) word to complete.
*
* Never throws — completion must not surface an error to the user's shell.
*/
async function proposeCompletionLines(rawArgs, compLine, context) {
	const inputs = rawArgs.slice(2);
	if (compLine?.endsWith(" ")) inputs.push("");
	try {
		return (await proposeCompletions(app, inputs, context)).map(({ completion }) => completion);
	} catch {
		return [];
	}
}

//#endregion
//#region src/utils/load-env-file.ts
/**
* Only `LEVR_`-prefixed keys are taken from a `.env` file.
*
* `dotenv.config()` would merge EVERY key into `process.env`, which is more
* than this CLI needs and more than a user consents to by running it in a
* directory. A checkout's `.env` routinely carries things that change how Node
* itself behaves — `NODE_TLS_REJECT_UNAUTHORIZED`, `HTTP_PROXY`,
* `NODE_OPTIONS` — and none of them are ours to apply. Parsing and filtering
* means an unrelated project's `.env` cannot reach this process at all; only
* keys deliberately namespaced for this CLI have any effect.
*/
const LEVR_KEY = /^LEVR_[A-Z0-9_]*$/;
/**
* Where to look. `LEVR_ENV_FILE` names an explicit file (absolute, or relative
* to cwd); otherwise `.env` in the working directory.
*/
function envFilePath(cwd, env) {
	const explicit = env["LEVR_ENV_FILE"];
	if (explicit) return isAbsolute(explicit) ? explicit : resolve(cwd, explicit);
	return resolve(cwd, ".env");
}
/**
* Merge `LEVR_*` variables from a `.env` file into `process.env`.
*
* A real environment variable ALWAYS wins: an already-set key is left alone,
* so `LEVR_URL=… levr push` still overrides the file, and CI variables are
* never shadowed by a checked-in `.env`. This matches dotenv's own precedence
* and is the behaviour anyone who has used a `.env` expects — the file is a
* default, not an override.
*
* Missing or unreadable files are not an error: `.env` is optional by nature,
* and a CLI that refused to start because a directory has no `.env` would be
* broken for every user who does not use one. An explicitly requested
* `LEVR_ENV_FILE` that does not exist IS reported, because naming a file and
* getting silence is the one case where quiet failure hides a real mistake.
*/
function loadEnvFile(cwd = process.cwd(), env = process.env) {
	const path$1 = envFilePath(cwd, env);
	const explicitlyRequested = Boolean(env["LEVR_ENV_FILE"]);
	if (!existsSync(path$1)) {
		if (explicitlyRequested) throw new Error(`LEVR_ENV_FILE points at "${path$1}", which does not exist.`);
		return {
			path: null,
			applied: []
		};
	}
	let parsed;
	try {
		parsed = parse(readFileSync(path$1, "utf8"));
	} catch (error) {
		if (explicitlyRequested) throw error;
		return {
			path: null,
			applied: []
		};
	}
	const applied = [];
	for (const [key, value] of Object.entries(parsed)) {
		if (!LEVR_KEY.test(key)) continue;
		if (env[key] !== void 0 && env[key] !== "") continue;
		env[key] = value;
		applied.push(key);
	}
	return {
		path: path$1,
		applied
	};
}

//#endregion
//#region src/utils/sticky-exit-code.ts
function stickyExitCode(target) {
	let failed;
	return {
		process: new Proxy(target, { set(obj, prop, value) {
			if (prop === "exitCode" && typeof value === "number" && value !== 0) failed = value;
			return Reflect.set(obj, prop, value);
		} }),
		failed: () => failed
	};
}

//#endregion
//#region src/onboarding/interactive.ts
/**
* Does a bare `levr` run the onboarding wizard? (ENG-8227, plan ENG-8199 D9)
*
* Pure and import-free, so `bin/cli.ts` can ask before it loads the wizard.
* Only a person at a terminal is ever prompted: stdin AND stdout must be a
* TTY, and none of the opt-outs may be set. Anything else prints the Stricli
* help exactly as before.
*/
/** The one flag a bare `levr` may carry and still be "bare". */
const NON_INTERACTIVE_FLAG = "--non-interactive";
/**
* CI is detected by the exact `CI` variable, the convention every major CI
* provider sets. A `CI_*` prefix is NOT a signal: `CI_TOKEN` in a developer's
* shell must not silence the wizard. `CI=false` / `CI=0` / empty mean "not CI".
*/
function isCiEnv(env) {
	const value = env["CI"];
	if (value === void 0) return false;
	const v = value.trim().toLowerCase();
	return v !== "" && v !== "false" && v !== "0";
}
/** `LEVR_NO_PROMPT` set to anything but empty, `0` or `false`. */
function noPrompt(env) {
	const value = env["LEVR_NO_PROMPT"];
	if (value === void 0) return false;
	const v = value.trim().toLowerCase();
	return v !== "" && v !== "false" && v !== "0";
}
/** Is this argv a bare `levr` (optionally with `--non-interactive`)? */
function isBareInvocation(argv$1) {
	return argv$1.length === 0 || argv$1.length === 1 && argv$1[0] === NON_INTERACTIVE_FLAG;
}
function shouldRunOnboarding(entry) {
	if (entry.argv.length !== 0) return false;
	if (entry.stdinIsTTY !== true || entry.stdoutIsTTY !== true) return false;
	if (isCiEnv(entry.env)) return false;
	if (noPrompt(entry.env)) return false;
	return true;
}

//#endregion
//#region src/bin/cli.ts
const argv = process.argv.slice(2);
try {
	loadEnvFile();
} catch (err) {
	if (argv[0] !== "__complete") {
		process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
		process.exit(1);
	}
}
if (argv[0] === "__complete") for (const line of await proposeCompletionLines(argv, process.env["COMP_LINE"], buildContext(process))) process.stdout.write(`${line}\n`);
else if (argv.length === 0 && shouldRunOnboarding({
	argv,
	env: process.env,
	stdinIsTTY: process.stdin.isTTY,
	stdoutIsTTY: process.stdout.isTTY
})) {
	const { liveOnboardingDeps, runOnboarding } = await import("./onboarding-flow-CUCQfiXQ.js");
	process.exitCode = await runOnboarding(await liveOnboardingDeps(process));
} else {
	const sticky = stickyExitCode(process);
	await run(app, isBareInvocation(argv) ? [] : argv, buildContext(sticky.process));
	const failed = sticky.failed();
	if (failed !== void 0) process.exitCode = failed;
}

//#endregion
export {  };