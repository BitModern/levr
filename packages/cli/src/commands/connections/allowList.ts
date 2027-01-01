import { buildCommand, buildRouteMap } from '@stricli/core';
import type { LocalContext } from '../../context.js';
import type { AllowanceFlags } from './allowListHandler.js';
import { connectionFlags } from './onDemand.js';
import type { ConnectionFlags } from './onDemandHandler.js';

/** [issue:internal] `levr jira allow-list list|allow|deny`. */

const PROJECT_ID = {
  kind: 'tuple',
  parameters: [
    {
      parse: String,
      brief: "The Jira project's ID (not its key)",
      placeholder: 'project-id',
    },
  ],
} as const;

const listCommand = buildCommand({
  docs: {
    brief: "List the projects on a Jira connection's allow-list",
  },
  parameters: { flags: connectionFlags },
  loader: async () => {
    const { allowListList } = await import('./allowListHandler.js');
    return function (this: LocalContext, flags) {
      return allowListList(this, flags);
    };
  },
});

const allowCommand = buildCommand({
  docs: {
    brief: 'Allow a Jira project for on-demand linking',
    fullDescription: `Allow a Jira project for on-demand linking.

A project that is not on the list yet needs --project-key and
--project-name. A project a Jira admin blocked cannot be allowed from Levr.

Owner or Admin only; needs 'levr auth login --admin'.

Examples:
  levr jira allow-list allow 10001
  levr jira allow-list allow 10002 --project-key OPS --project-name Operations`,
  },
  parameters: {
    positional: PROJECT_ID,
    flags: {
      ...connectionFlags,
      'project-key': {
        kind: 'parsed',
        parse: String,
        brief:
          'Project key; needed when the project is not on the list yet, ignored once the project is on the list',
        placeholder: 'key',
        optional: true,
      },
      'project-name': {
        kind: 'parsed',
        parse: String,
        brief:
          'Project name; needed when the project is not on the list yet, ignored once the project is on the list',
        placeholder: 'name',
        optional: true,
      },
    },
  },
  loader: async () => {
    const { allowListSet } = await import('./allowListHandler.js');
    return function (
      this: LocalContext,
      flags: AllowanceFlags,
      projectId: string,
    ) {
      return allowListSet(this, true, flags, projectId);
    };
  },
});

const denyCommand = buildCommand({
  docs: {
    brief: 'Stop allowing a Jira project for on-demand linking',
    fullDescription: `Stop allowing a Jira project that is on the allow-list.

Owner or Admin only; needs 'levr auth login --admin'.

Example:
  levr jira allow-list deny 10001`,
  },
  parameters: { positional: PROJECT_ID, flags: connectionFlags },
  loader: async () => {
    const { allowListSet } = await import('./allowListHandler.js');
    return function (
      this: LocalContext,
      flags: ConnectionFlags,
      projectId: string,
    ) {
      return allowListSet(this, false, flags, projectId);
    };
  },
});

export const allowListRoutes = buildRouteMap({
  routes: { list: listCommand, allow: allowCommand, deny: denyCommand },
  docs: { brief: 'Choose the Jira projects on-demand linking may use' },
});
