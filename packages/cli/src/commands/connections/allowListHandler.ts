import type { LocalContext } from '../../context.js';
import { safeText } from '../../utils/safe-text.js';
import { CONNECTIONS_ROUTES, callRoute, fieldsOf } from './connections-api.js';
import {
  fail,
  openConnection,
  printLine,
  reportRefusal,
  type ConnectionFlags,
} from './onDemandHandler.js';

/** [issue:internal] `levr jira allow-list list|allow|deny`. */

export interface AllowanceFlags extends ConnectionFlags {
  'project-key'?: string;
  'project-name'?: string;
}

/** One project as a printed line; null when the answer is not a project. */
function projectLine(raw: unknown): string | null {
  const row = fieldsOf(raw);
  if (
    typeof row['jira_project_id'] !== 'string' ||
    typeof row['allowed'] !== 'boolean' ||
    typeof row['blocked'] !== 'boolean'
  ) {
    return null;
  }
  const status = row['blocked']
    ? 'blocked by a Jira admin'
    : row['allowed']
      ? 'allowed'
      : 'not allowed';
  return [row['jira_project_id'], row['project_key'], row['project_name']]
    .filter((part) => typeof part === 'string')
    .map(safeText)
    .concat(status)
    .join('  ');
}

export async function allowListList(
  ctx: LocalContext,
  flags: ConnectionFlags,
): Promise<void> {
  const path = await openConnection(ctx, 'jira', flags);
  if (!path) return;
  const answer = await callRoute(CONNECTIONS_ROUTES.allowList, { path });
  if (!answer.ok) return reportRefusal(ctx, answer);
  const lines = Array.isArray(answer.data)
    ? answer.data.map(projectLine)
    : [null];
  if (!lines.every((line) => line !== null)) {
    return fail(ctx, "The server's answer is not an allow-list.");
  }
  if (lines.length === 0) {
    ctx.logger.info("No project is on this connection's allow-list.");
  }
  for (const line of lines) printLine(ctx, line);
}

export async function allowListSet(
  ctx: LocalContext,
  allowed: boolean,
  flags: AllowanceFlags,
  jiraProjectId: string,
): Promise<void> {
  const path = await openConnection(ctx, 'jira', flags);
  if (!path) return;
  const answer = await callRoute(CONNECTIONS_ROUTES.setAllowance, {
    path: { ...path, jiraProjectId },
    body: {
      allowed,
      ...(flags['project-key'] !== undefined && {
        project_key: flags['project-key'],
      }),
      ...(flags['project-name'] !== undefined && {
        project_name: flags['project-name'],
      }),
    },
  });
  if (!answer.ok) {
    if (fieldsOf(answer.error)['code'] === 'project_not_listed') {
      return fail(
        ctx,
        allowed
          ? 'This project is not on the list yet. Pass --project-key and --project-name to add it.'
          : 'This project is not on the list, so there is nothing to stop.',
      );
    }
    return reportRefusal(ctx, answer);
  }
  const line = projectLine(answer.data);
  if (line === null) {
    return fail(
      ctx,
      "The server's answer is not a project. Run 'levr jira allow-list list' to check the list.",
    );
  }
  ctx.logger.success(line);
}
