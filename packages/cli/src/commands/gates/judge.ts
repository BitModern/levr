import { buildCommand } from '@stricli/core';

/** [issue:internal] D6.1 — `levr gates judge`. */
export const gatesJudgeCommand = buildCommand({
  docs: {
    brief: 'Judge a walked UX flow recording and report the verdict',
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
  levr gates judge internal --link <link-uuid> --recording <recording-id>
  levr gates judge internal --link <link-uuid> --recording <recording-id> --dry-run`,
  },
  parameters: {
    positional: {
      kind: 'tuple',
      parameters: [
        {
          parse: String,
          brief: 'Issue identifier (internal) or UUID',
          placeholder: 'issue',
          optional: false,
        },
      ] as const,
    },
    flags: {
      link: {
        kind: 'parsed',
        parse: String,
        brief: "The ux_flow gate's link id, as the task names it",
        placeholder: 'uuid',
      },
      recording: {
        kind: 'parsed',
        parse: String,
        brief: 'The id of the recording made while walking the flow',
        placeholder: 'id',
      },
      'workspace-id': {
        kind: 'parsed',
        parse: String,
        brief:
          'Workspace ID: needed with a login token and several workspaces; a personal access token is bound to its own',
        placeholder: 'uuid',
        optional: true,
      },
      json: {
        kind: 'boolean',
        default: false,
        brief:
          "Print the report response and the judge's answer (judge_answer) as one JSON object",
      },
      'dry-run': {
        kind: 'boolean',
        default: false,
        brief:
          'Print the judge input plan (downloads, invocation with the size of the prompt but not its text, report shape); download, run and report nothing',
      },
    },
    aliases: {
      w: 'workspace-id',
    },
  },
  loader: async () => {
    const { gatesJudgeHandler } = await import('./judgeHandler.js');
    return gatesJudgeHandler;
  },
});
