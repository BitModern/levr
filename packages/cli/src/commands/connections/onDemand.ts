import { buildCommand, buildRouteMap } from '@stricli/core';
import type { LocalContext } from '../../context.js';
import type { ConnectionProvider } from './connections-api.js';
import type { OnDemandSetFlags } from './onDemandHandler.js';

/** [issue:internal] `levr jira|github on-demand show|enable|disable|set`. */

export const connectionFlags = {
  connection: {
    kind: 'parsed',
    parse: String,
    brief: "Connection ID (default: the workspace's only connection)",
    placeholder: 'id',
    optional: true,
  },
  'workspace-id': {
    kind: 'parsed',
    parse: String,
    brief: 'Workspace ID (for a login token with several workspaces)',
    placeholder: 'uuid',
    optional: true,
  },
} as const;

const localeFlag = {
  kind: 'parsed',
  parse: String,
  brief: 'Language of the consent text to show, e.g. es (default: yours)',
  placeholder: 'locale',
  optional: true,
} as const;

const onOff = (brief: string) =>
  ({ kind: 'enum', values: ['on', 'off'], brief, optional: true }) as const;

function parseMaxBytes(input: string): number {
  const bytes = Number(input);
  if (!Number.isSafeInteger(bytes) || bytes <= 0) {
    throw new SyntaxError('give a whole number of bytes, more than 0');
  }
  return bytes;
}

const settingFlags = {
  ...connectionFlags,
  direction: {
    kind: 'enum',
    values: ['both', 'inbound', 'outbound'],
    brief: 'Which way linked tickets sync',
    optional: true,
  },
  comments: onOff('Sync comments'),
  labels: onOff('Sync labels'),
  children: onOff('Bring child tickets along'),
  attachments: {
    kind: 'enum',
    values: ['lazy', 'eager', 'metadata_only'],
    brief: 'How attachments come across',
    optional: true,
  },
  'max-bytes': {
    kind: 'parsed',
    parse: parseMaxBytes,
    brief: 'Largest attachment to copy, in bytes',
    placeholder: 'bytes',
    optional: true,
  },
  pause: {
    kind: 'boolean',
    brief: "Pause the connection's linked tickets (on its own)",
    optional: true,
  },
  resume: {
    kind: 'boolean',
    brief: "Resume the connection's linked tickets (on its own)",
    optional: true,
  },
} as const;

const ADMIN = "Owner or Admin only; needs 'levr auth login --admin'.";

function showCommand(provider: ConnectionProvider) {
  return buildCommand({
    docs: {
      brief: "Show a connection's on-demand settings and the consent text",
    },
    parameters: { flags: { ...connectionFlags, locale: localeFlag } },
    loader: async () => {
      const { onDemandShow } = await import('./onDemandHandler.js');
      return function (this: LocalContext, flags) {
        return onDemandShow(this, provider, flags);
      };
    },
  });
}

function enableCommand(provider: ConnectionProvider) {
  return buildCommand({
    docs: {
      brief: 'Turn on-demand linking on, after you accept the consent text',
      fullDescription: `Turn on-demand linking on for a connection.

Shows what this allows and asks you to confirm. Without a terminal, read the
text with 'levr ${provider} on-demand show' and pass its hash with --consent.
If the text has changed since, nothing is turned on and the new text is shown.

${ADMIN}

Examples:
  levr ${provider} on-demand enable
  levr ${provider} on-demand enable --consent <sha256>`,
    },
    parameters: {
      flags: {
        ...connectionFlags,
        consent: {
          kind: 'parsed',
          parse: String,
          brief:
            'Accept the consent text with this hash, without being asked (--locale then has no effect)',
          placeholder: 'sha256',
          optional: true,
        },
        locale: localeFlag,
      },
    },
    loader: async () => {
      const { onDemandEnable } = await import('./onDemandHandler.js');
      return function (this: LocalContext, flags) {
        return onDemandEnable(this, provider, flags);
      };
    },
  });
}

function disableCommand(provider: ConnectionProvider) {
  return buildCommand({
    docs: {
      brief: 'Turn on-demand linking off',
      fullDescription: `Turn on-demand linking off for a connection. Tickets already linked keep
syncing; pause them with 'levr ${provider} on-demand set --pause'.

${ADMIN}`,
    },
    parameters: { flags: connectionFlags },
    loader: async () => {
      const { onDemandDisable } = await import('./onDemandHandler.js');
      return function (this: LocalContext, flags) {
        return onDemandDisable(this, provider, flags);
      };
    },
  });
}

function setDocs(provider: ConnectionProvider) {
  return {
    brief: "Change a connection's linked-ticket settings, or pause or resume",
    fullDescription: `Change the settings of a connection's linked tickets. Only the settings you
pass change. --pause and --resume each go on their own.

${ADMIN}

Examples:
  levr ${provider} on-demand set --comments off --direction inbound
  levr ${provider} on-demand set --pause`,
  };
}

const setLoader =
  <FLAGS extends OnDemandSetFlags>(provider: ConnectionProvider) =>
  async () => {
    const { onDemandSet } = await import('./onDemandHandler.js');
    return function (this: LocalContext, flags: FLAGS) {
      return onDemandSet(this, provider, flags);
    };
  };

export const jiraOnDemandRoutes = buildRouteMap({
  routes: {
    show: showCommand('jira'),
    enable: enableCommand('jira'),
    disable: disableCommand('jira'),
    set: buildCommand({
      docs: setDocs('jira'),
      parameters: { flags: settingFlags },
      loader: setLoader<Omit<OnDemandSetFlags, 'priority'>>('jira'),
    }),
  },
  docs: { brief: "Manage a Jira connection's on-demand linking" },
});

export const githubOnDemandRoutes = buildRouteMap({
  routes: {
    show: showCommand('github'),
    enable: enableCommand('github'),
    disable: disableCommand('github'),
    set: buildCommand({
      docs: setDocs('github'),
      parameters: {
        flags: {
          ...settingFlags,
          priority: onOff(
            'Sync priority (no effect yet: priority is not synced with GitHub)',
          ),
        },
      },
      loader: setLoader<OnDemandSetFlags>('github'),
    }),
  },
  docs: { brief: "Manage a GitHub connection's on-demand linking" },
});
