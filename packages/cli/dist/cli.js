#!/usr/bin/env node
import { buildContext } from "./context-DM60OOvm.js";
import { COMPLETION_SHELLS } from "./completionHandler-CQMdpN_f.js";
import { COVERAGE_DEFAULT_EXCLUDES } from "./coverage-defaults-SDxhaaeS.js";
import "./gate-op-CwdeSCdh.js";
import { gatesInspectCommand } from "./inspect-BWJwwaaR.js";
import { gatesWaitCommand } from "./wait-2_dX7KYt.js";
import { buildApplication, buildCommand, buildRouteMap, proposeCompletions, run, text_en } from "@stricli/core";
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
		const { mcpAddHandler } = await import("./addHandler-B8d3zMo4.js");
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
		const { loginHandler } = await import("./loginHandler-CmKW9oyT.js");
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
		const { signupHandler } = await import("./loginHandler-CmKW9oyT.js");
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
		const { logoutHandler } = await import("./logoutHandler-DkBb41Iz.js");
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
		const { statusHandler } = await import("./statusHandler-Cw8dJqVe.js");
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
  levr push e2e-report.xml -s e2e --artifacts e2e-reports --output-results results.json

--artifacts <dir> uploads the screenshots, traces and videos the report
references (JUnit [[ATTACHMENT|path]], CTRF attachments[]) to their results.
Paths resolve against <dir> (then the report's directory) and must stay
inside the working directory. Files over 50 MiB are skipped. An artifact
problem prints a summary and never changes the push exit code.

--output-results <file> writes every imported result (id, name, suite,
classname, status, test_key, attempts, attachments) as JSON, for
levr attach --manifest or later uploads.`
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
		const { pushHandler } = await import("./pushHandler-DhqCumi8.js");
		return pushHandler;
	}
});

//#endregion
//#region src/commands/import.ts
const importCommand = buildCommand({
	docs: {
		brief: "Import test cases from CSV, Excel, JSON, or Google Sheets",
		fullDescription: `Two-phase test-case import: preview proposes a column mapping to the
Levr test-case schema (exact/fuzzy matching with an LLM assist), you review
and adjust it, then commit writes folders, tests, steps, and preconditions.

Interactive mode (default in a terminal) walks unmapped and low-confidence
columns with a picker. For scripts/CI use --yes and/or --map.

Required-field rule: a column must map to test_name or the commit is
rejected — interactive mode will ask; non-interactive runs exit 1.

Examples:
  levr import ./testrail-export.csv --team-key ENG
  levr import ./cases.xlsx --team-key ENG --map "Title=test_name"
  levr import --sheets-url "https://docs.google.com/spreadsheets/d/..." --team-key ENG --yes
  levr import ./cases.csv --team-id <uuid> --save-mapping mapping.json
  levr import ./cases.csv --team-id <uuid> --mapping-file mapping.json --yes   # CI replay`
	},
	parameters: {
		positional: {
			kind: "tuple",
			parameters: [{
				parse: String,
				brief: "Path to the source file (.csv, .xlsx, .json)",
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
				brief: "Team doing the import, by UUID. Optional: use --team-key instead, or omit both when the workspace has one team",
				placeholder: "uuid",
				optional: true
			},
			"team-key": {
				kind: "parsed",
				parse: String,
				brief: "Team doing the import, by key (e.g. ENG). Case-insensitive. Alternative to --team-id",
				placeholder: "key",
				optional: true
			},
			"sheets-url": {
				kind: "parsed",
				parse: String,
				brief: "Public Google Sheets URL (instead of a file)",
				placeholder: "url",
				optional: true
			},
			format: {
				kind: "enum",
				values: [
					"csv",
					"xlsx",
					"json"
				],
				brief: "Source format (auto-detected from the filename if omitted)",
				optional: true
			},
			map: {
				kind: "parsed",
				parse: String,
				brief: "Column override (repeatable): \"Column=target_field\", \"Column=\" to drop, or \"Column=labels:prefix\"",
				placeholder: "pair",
				variadic: true,
				optional: true
			},
			"mapping-file": {
				kind: "parsed",
				parse: String,
				brief: "JSON file with a saved confirmed mapping (from --save-mapping)",
				placeholder: "path",
				optional: true
			},
			"save-mapping": {
				kind: "parsed",
				parse: String,
				brief: "Write the confirmed mapping to this JSON file for CI replay",
				placeholder: "path",
				optional: true
			},
			yes: {
				kind: "boolean",
				default: false,
				brief: "Accept the mapping without prompts (required for non-TTY runs)"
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
			f: "format",
			m: "map",
			y: "yes",
			v: "verbose"
		}
	},
	loader: async () => {
		const { importHandler } = await import("./importHandler-Bm-OHlRJ.js");
		return importHandler;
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
		const { listHandler } = await import("./listHandler-DUzYTldg.js");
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
		const { selectHandler } = await import("./selectHandler-7Dw2viy_.js");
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
		const { currentHandler } = await import("./currentHandler-CzAWaeB-.js");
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
		const { gatesBindingsExportHandler } = await import("./bindingsHandler-D-R1o-qy.js");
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
  replace  with --replace-judge only: a judge gate type's differing
           binding (spec_conformance, behavioral_intent,
           edge_case_coverage), replaced as the file says
  delete   the entry says "delete": true; the stored binding is removed
  absent   the entry says "delete": true; nothing was stored
A binding the file does not mention is never touched: deletes are explicit.
Running the same import twice writes nothing the second time.

--replace-judge confirms that a differing binding of one of the three
judge gate types is replaced (the dry run shows "replace"). Without it such
a row is "differs" and not written; every other differing row is "differs"
whatever the flag says.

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
				brief: "Replace a differing judge binding (the three judge gate types only)"
			}
		},
		aliases: { w: "workspace-id" }
	},
	loader: async () => {
		const { gatesBindingsImportHandler } = await import("./bindingsHandler-D-R1o-qy.js");
		return gatesBindingsImportHandler;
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
	const { openGateSession, sdkCiGateApi, gatesRunDeps } = await import("./runHandler-BHkzLnC8.js");
	const { CiWorkflowError, describeOutcome, parseCiOp, runCiWorkflowOp } = await import("./ci-workflow-Crn7vivw.js");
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
		const { outcomeFails } = await import("./wait-CXMMhvKZ.js");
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
		const { gatesChangedCoverageHandler } = await import("./changedCoverageHandler-BL-BSydU.js");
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
		const { gatesDependencyAuditHandler } = await import("./dependencyAuditHandler-CgjqZ6lO.js");
		return gatesDependencyAuditHandler;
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

Languages:
  ts    tsgo --lsp. Needs typescript and @typescript/native-preview installed
        in the checkout.
  rust  rust-analyzer. Needs \`rustup component add rust-analyzer\`; waits for
        indexing to finish (CODE_INTEL_RA_TIMEOUT_MS, default 300000).

Examples:
  levr gates refs --lang ts --symbol GateDefinitionSeeder --scope packages/db-core/src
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
			brief: "Symbol name to resolve",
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
		const { gatesRefsHandler } = await import("./refsHandler-BQ_vsMgF.js");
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
		const { gatesRunHandler } = await import("./runHandler-BHkzLnC8.js");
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
no detected command, no new repository entry.

Exit code 0 on success; 1 when the server refuses, a row differs, or the
read-back does not match; 2 outside a git repository or for a usage error;
130 when a prompt is cancelled (Ctrl+C).

Examples:
  levr gates setup
  levr gates setup --dry-run
  levr gates setup --yes --judge claude`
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
		const { gatesSetupHandler } = await import("./setupHandler-cnDgfgrv.js");
		return gatesSetupHandler;
	}
});

//#endregion
//#region src/commands/gates/status.ts
async function gatesStatusHandler(flags, issue) {
	if (flags.verbose) this.logger.setVerbose(true);
	const out = (s) => this.process.stdout.write(`${s}\n`);
	const { openGateSession, resolveIssueRef, sdkCiGateApi, gatesRunDeps } = await import("./runHandler-BHkzLnC8.js");
	const { checkIssueCiGates, CiWorkflowError } = await import("./ci-workflow-Crn7vivw.js");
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
		const { outcomeFails } = await import("./wait-CXMMhvKZ.js");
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
		const { attachHandler } = await import("./attachHandler-e11xxBwZ.js");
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
		const { resultAppendHandler } = await import("./appendHandler-5xW993Y_.js");
		return resultAppendHandler;
	}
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
		const { rulesCheckHandler } = await import("./checkHandler-CmuiAtdS.js");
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
		const { rulesImportHandler } = await import("./importHandler-BzoQKnGy.js");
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
		const { rulesWriteHandler } = await import("./writeHandler-Bo0kp7Ic.js");
		return rulesWriteHandler;
	}
});

//#endregion
//#region package.json
var version = "0.13.5";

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
const gatesRoutes = buildRouteMap({
	routes: {
		bindings: buildRouteMap({
			routes: {
				export: gatesBindingsExportCommand,
				import: gatesBindingsImportCommand
			},
			docs: { brief: "Export or import the workspace's gate configuration" }
		}),
		"changed-coverage": gatesChangedCoverageCommand,
		"ci-run": gatesCiRunCommand,
		"dependency-audit": gatesDependencyAuditCommand,
		inspect: gatesInspectCommand,
		refs: gatesRefsCommand,
		run: gatesRunCommand,
		setup: gatesSetupCommand,
		status: gatesStatusCommand,
		wait: gatesWaitCommand
	},
	docs: { brief: "Run an issue's gates and report the raw results" }
});
const resultRoutes = buildRouteMap({
	routes: { append: resultAppendCommand },
	docs: { brief: "Work with execution results" }
});
const rulesRoutes = buildRouteMap({
	routes: {
		check: rulesCheckCommand,
		write: rulesWriteCommand,
		import: rulesImportCommand
	},
	docs: { brief: "Check, write and import the rule tags in md files" }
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
		push: pushCommand,
		import: importCommand,
		attach: attachCommand,
		result: resultRoutes,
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
	const { liveOnboardingDeps, runOnboarding } = await import("./onboarding-flow-CuRKVmBR.js");
	process.exitCode = await runOnboarding(await liveOnboardingDeps(process));
} else {
	let savedExitCode;
	const processProxy = new Proxy(process, { set(target, prop, value) {
		if (prop === "exitCode" && typeof value === "number" && value !== 0) savedExitCode = value;
		return Reflect.set(target, prop, value);
	} });
	await run(app, isBareInvocation(argv) ? [] : argv, buildContext(processProxy));
	if (savedExitCode !== void 0) process.exitCode = savedExitCode;
}

//#endregion
export {  };