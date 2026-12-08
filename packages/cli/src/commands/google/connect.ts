import { buildCommand } from '@stricli/core';

export interface GoogleConnectFlags {
  'workspace-id'?: string;
}

/**
 * `levr google connect` (internal D8, DD26): opens the Levr web app's
 * Settings → Google Sheets page for the current workspace, where you connect
 * your Google account. The CLI itself never talks to Google.
 */
export const googleConnectCommand = buildCommand({
  docs: {
    brief: 'Connect your Google account for Sheets imports and exports',
    fullDescription: `Opens the Levr web app's Settings → Google Sheets page for the current
workspace in your browser. Connect (or reconnect) Google there; levr import
--sheets-url and levr export --sheets-new / --sheets-url then use that
connection. The CLI never asks for or stores a Google credential.

If the browser does not open, the page's URL is printed instead.

Examples:
  levr google connect
  levr google connect --workspace-id <uuid>`,
  },
  parameters: {
    flags: {
      'workspace-id': {
        kind: 'parsed',
        parse: String,
        brief: 'Workspace ID: needed with a login token and several workspaces',
        placeholder: 'uuid',
        optional: true,
      },
    },
    aliases: { w: 'workspace-id' },
  },
  loader: async () => {
    const { googleConnectHandler } = await import('./connectHandler.js');
    return googleConnectHandler;
  },
});
