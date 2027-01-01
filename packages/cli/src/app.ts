import { buildApplication, buildRouteMap, text_en } from '@stricli/core';
import { completionCommand } from './commands/completion.js';
import { mcpAddCommand } from './commands/mcp/add.js';
import { loginCommand, signupCommand } from './commands/auth/login.js';
import { logoutCommand } from './commands/auth/logout.js';
import { statusCommand } from './commands/auth/status.js';
import { pushCommand } from './commands/push.js';
import { importCommand } from './commands/import.js';
import { exportCommand } from './commands/export.js';
import { googleConnectCommand } from './commands/google/connect.js';
import { listCommand } from './commands/workspace/list.js';
import { selectCommand } from './commands/workspace/select.js';
import { currentCommand } from './commands/workspace/current.js';
import { gatesBindingsExportCommand } from './commands/gates/bindings-export.js';
import { gatesBindingsImportCommand } from './commands/gates/bindings-import.js';
import {
  gatesBindingsAddCommand,
  gatesBindingsSetCommand,
} from './commands/gates/bindings-set.js';
import { gatesCiRunCommand } from './commands/gates/ci-run.js';
import { gatesChangedCoverageCommand } from './commands/gates/changed-coverage.js';
import { gatesDependencyAuditCommand } from './commands/gates/dependency-audit.js';
import { gatesFailsOnBaseCommand } from './commands/gates/fails-on-base.js';
import { gatesInspectCommand } from './commands/gates/inspect.js';
import { gatesJudgeCommand } from './commands/gates/judge.js';
import { gatesMutationScoreCommand } from './commands/gates/mutation-score.js';
import { gatesRefsCommand } from './commands/gates/refs.js';
import { gatesRunCommand } from './commands/gates/run.js';
import { gatesSetupCommand } from './commands/gates/setup.js';
import { gatesStatusCommand } from './commands/gates/status.js';
import { gatesWaitCommand } from './commands/gates/wait.js';
import { gatesAddCommand } from './commands/gates/add.js';
import { gatesDeployCommand } from './commands/gates/deploy.js';
import { gatesDiffCommand } from './commands/gates/diff.js';
import { gatesEditCommand } from './commands/gates/edit.js';
import { gatesInitCommand } from './commands/gates/init.js';
import { gatesPullCommand } from './commands/gates/pull.js';
import { gatesRemoveCommand } from './commands/gates/remove.js';
import { gatesRenderCommand } from './commands/gates/render.js';
import { gatesSchemaCommand } from './commands/gates/schema.js';
import { gatesSetIssueCommand } from './commands/gates/set-issue.js';
import { gatesValidateCommand } from './commands/gates/validate.js';
import { planIndexCommand } from './commands/plan/index-command.js';
import { attachCommand } from './commands/attach.js';
import { resultAppendCommand } from './commands/result/append.js';
import { proofRoutes } from './commands/proof/proof.js';
import { allowListRoutes } from './commands/connections/allowList.js';
import {
  githubOnDemandRoutes,
  jiraOnDemandRoutes,
} from './commands/connections/onDemand.js';
import { rulesCheckCommand } from './commands/rules/check.js';
import { rulesImportCommand } from './commands/rules/import.js';
import { rulesWriteCommand } from './commands/rules/write.js';
import { version } from '../package.json' with { type: 'json' };

const authRoutes = buildRouteMap({
  routes: {
    login: loginCommand,
    signup: signupCommand,
    logout: logoutCommand,
    status: statusCommand,
  },
  docs: {
    brief: 'Manage authentication',
  },
});

const workspaceRoutes = buildRouteMap({
  routes: {
    list: listCommand,
    select: selectCommand,
    current: currentCommand,
  },
  docs: {
    brief: 'Manage workspace selection',
  },
});

// internal D8.3: a workspace's gate configuration as one JSON file.
const gatesBindingsRoutes = buildRouteMap({
  routes: {
    // internal: one binding from the command line.
    add: gatesBindingsAddCommand,
    export: gatesBindingsExportCommand,
    import: gatesBindingsImportCommand,
    set: gatesBindingsSetCommand,
  },
  docs: {
    brief: "Export, import, add or set the workspace's gate configuration",
  },
});

// internal F — the supported runner for a deliverable's gate local_commands.
const gatesRoutes = buildRouteMap({
  routes: {
    // internal (plan internal D5): author, check, deploy and edit gate files.
    add: gatesAddCommand,
    deploy: gatesDeployCommand,
    diff: gatesDiffCommand,
    edit: gatesEditCommand,
    init: gatesInitCommand,
    pull: gatesPullCommand,
    remove: gatesRemoveCommand,
    render: gatesRenderCommand,
    schema: gatesSchemaCommand,
    'set-issue': gatesSetIssueCommand,
    validate: gatesValidateCommand,
    bindings: gatesBindingsRoutes,
    // internal D4: the changed_line_coverage and dependency_audit runners.
    'changed-coverage': gatesChangedCoverageCommand,
    // internal: the ci_workflow gate's display command and its watchers.
    'ci-run': gatesCiRunCommand,
    'dependency-audit': gatesDependencyAuditCommand,
    // internal: the fails_on_base gate's runner.
    'fails-on-base': gatesFailsOnBaseCommand,
    inspect: gatesInspectCommand,
    // internal: the mutation_score gate's runner.
    'mutation-score': gatesMutationScoreCommand,
    // internal D5: the symbol_referenced gate's runner.
    refs: gatesRefsCommand,
    run: gatesRunCommand,
    // internal D6: walk, judge and report a ux_flow gate in one command.
    judge: gatesJudgeCommand,
    // internal (plan internal D7): detect, propose, confirm, write, read back.
    setup: gatesSetupCommand,
    status: gatesStatusCommand,
    wait: gatesWaitCommand,
  },
  docs: {
    brief: "Author, deploy and run an issue's gates",
  },
});

// internal: execution-result evidence from the CLI.
const resultRoutes = buildRouteMap({
  routes: {
    append: resultAppendCommand,
  },
  docs: {
    brief: 'Work with execution results',
  },
});

// internal D8 (DD26): the per-user Google connection Sheets transfers use.
const googleRoutes = buildRouteMap({
  routes: {
    connect: googleConnectCommand,
  },
  docs: {
    brief: 'Connect Google for Sheets imports and exports',
  },
});

// internal D9: rule tags in md files, checked against and written from Levr.
const rulesRoutes = buildRouteMap({
  routes: {
    check: rulesCheckCommand,
    write: rulesWriteCommand,
    // internal D7.1: propose rules for a section's lessons and tag them.
    import: rulesImportCommand,
  },
  docs: {
    brief: 'Check, write and import the rule tags in md files',
  },
});

// internal (plan internal D5.9): plan bundle tooling.
const planRoutes = buildRouteMap({
  routes: {
    index: planIndexCommand,
  },
  docs: {
    brief: 'Work with plan bundles',
  },
});

const mcpRoutes = buildRouteMap({
  routes: {
    add: mcpAddCommand,
  },
  docs: {
    brief: 'Wire the Levr MCP server into installed AI clients',
  },
});

// internal (plan internal D6): a connection's on-demand linking settings.
const jiraRoutes = buildRouteMap({
  routes: {
    'on-demand': jiraOnDemandRoutes,
    'allow-list': allowListRoutes,
  },
  docs: {
    brief: 'Manage Jira connections',
  },
});

const githubRoutes = buildRouteMap({
  routes: {
    'on-demand': githubOnDemandRoutes,
  },
  docs: {
    brief: 'Manage GitHub connections',
  },
});

const routes = buildRouteMap({
  routes: {
    mcp: mcpRoutes,
    auth: authRoutes,
    workspace: workspaceRoutes,
    gates: gatesRoutes,
    plan: planRoutes,
    push: pushCommand,
    import: importCommand,
    // internal D8: streamed export of tests, issues, runs and data sets.
    export: exportCommand,
    google: googleRoutes,
    jira: jiraRoutes,
    github: githubRoutes,
    attach: attachCommand,
    result: resultRoutes,
    // internal D9 (internal): narrated proof videos for an issue.
    proof: proofRoutes,
    rules: rulesRoutes,
    // Visible on purpose (internal). This replaced hidden `install`/`uninstall`
    // commands that rewrote the user's ~/.bashrc — a shape with almost no
    // precedent (19 of 25 surveyed CLIs print to stdout instead) and one that
    // silently no-opped on any non-bash shell.
    completion: completionCommand,
  },
  docs: {
    brief: 'The command-line interface for Levr',
  },
});

export const app = buildApplication(routes, {
  name: 'levr',
  versionInfo: {
    // Single source of truth: read the version from package.json (inlined at
    // build time) instead of duplicating the literal here.
    currentVersion: version,
  },
  localization: {
    loadText: () => ({
      ...text_en,
      exceptionWhileParsingArguments: (exc, ansiColor) => {
        const base = text_en.exceptionWhileParsingArguments(exc, ansiColor);
        const hint = 'Run `levr <command> --help` for usage information.';
        return ansiColor
          ? `${base}\n\x1b[2m${hint}\x1b[22m`
          : `${base}\n${hint}`;
      },
    }),
  },
});
