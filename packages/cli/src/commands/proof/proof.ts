/**
 * internal D9 (internal) — `levr proof`: the narrated proof video commands.
 * The handlers load lazily, so `levr push` in CI never pays for them.
 */
import { buildCommand, buildRouteMap } from '@stricli/core';
const PROFILES = ['short', 'standard', 'deep'] as const;

const dirFlag = {
  kind: 'parsed',
  parse: String,
  brief: 'Working directory of the proof (default .levr/proof)',
  placeholder: 'path',
  optional: true,
} as const;

const workspaceFlag = {
  kind: 'parsed',
  parse: String,
  brief:
    'Workspace ID: needed with a login token and several workspaces; a personal access token is bound to its own',
  placeholder: 'uuid',
  optional: true,
} as const;

export const proofStartCommand = buildCommand({
  docs: {
    brief: 'Open a proof video session for an issue',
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
  levr proof start internal
  levr proof start internal --profile short
  levr proof start internal --tab-capture --voice <uuid>`,
  },
  parameters: {
    positional: {
      kind: 'tuple',
      parameters: [
        {
          parse: String,
          brief: 'Issue identifier or id',
          placeholder: 'ISSUE',
        },
      ],
    },
    flags: {
      profile: {
        kind: 'enum',
        values: PROFILES,
        brief: 'Length profile (default standard)',
        optional: true,
      },
      language: {
        kind: 'parsed',
        parse: String,
        brief: 'Narration language code (default en)',
        placeholder: 'code',
        optional: true,
      },
      add: {
        kind: 'boolean',
        default: false,
        brief: "Open the session to add beside the issue's current proof video",
      },
      // Two flags, not one negatable boolean: stricli 1.2.0 cannot negate a
      // kebab-case flag under the app's default case style (internal).
      'tab-capture': {
        kind: 'boolean',
        optional: true,
        brief: 'Record with tab capture. Default: your preference',
      },
      'no-tab-capture': {
        kind: 'boolean',
        optional: true,
        brief: 'Record a screencast (no click). Default: your preference',
      },
      voice: {
        kind: 'parsed',
        parse: String,
        brief: 'Narration voice id for this recording',
        placeholder: 'uuid',
        optional: true,
      },
      dir: dirFlag,
      'workspace-id': workspaceFlag,
    },
    aliases: { p: 'profile', w: 'workspace-id' },
  },
  loader: async () => {
    const { proofHandler } = await import('./proofHandler.js');
    return proofHandler.start;
  },
});

export const proofApproveScriptCommand = buildCommand({
  docs: {
    brief:
      'Approve script.json: check it against the profile cap and bind its hash',
    fullDescription: `Check script.json against the session's profile (at most 600 characters a
beat, and the profile's script cap in total) and bind the session to its
hash. A script over the cap is refused, with exit code 1, before anything
is sent. Edit the script afterwards and you must approve it again.`,
  },
  parameters: {
    flags: { dir: dirFlag, 'workspace-id': workspaceFlag },
    aliases: { w: 'workspace-id' },
  },
  loader: async () => {
    const { proofHandler } = await import('./proofHandler.js');
    return proofHandler.approveScript;
  },
});

export const proofVoiceCommand = buildCommand({
  docs: {
    brief: 'Narrate the beats that changed, through Levr',
    fullDescription: `Narrate the approved script. Only the beats whose text or voice changed
since the last run are sent: script text leaves this machine at this step,
sent to Levr for narration. Levr stores hashes and counts, never the text
or the audio. Each voiced beat is saved in beats/ at once, so after a
network failure a second run sends only the beats still missing.

--voice takes a voice id from your workspace's narration voices; without it
the voice chosen at \`levr proof start --voice\`, then your preference, then
the workspace default, is used.`,
  },
  parameters: {
    flags: {
      voice: {
        kind: 'parsed',
        parse: String,
        brief: 'Narration voice id',
        placeholder: 'uuid',
        optional: true,
      },
      dir: dirFlag,
      'workspace-id': workspaceFlag,
    },
    aliases: { w: 'workspace-id' },
  },
  loader: async () => {
    const { proofHandler } = await import('./proofHandler.js');
    return proofHandler.voice;
  },
});

export const proofCaptureCommand = buildCommand({
  docs: {
    brief: 'Record the screen with Levr Browser, or add a recording',
    fullDescription: `Without --file: print how to record the screen with Levr Browser, in the
session's recording mode (screencast, or tabcapture when the session was
started with tab capture).
With --file: copy a .webm, .mp4, .mov or .mkv recording into the working
directory as the capture the narration plays over.`,
  },
  parameters: {
    flags: {
      file: {
        kind: 'parsed',
        parse: String,
        brief: 'A screen recording to use as the capture',
        placeholder: 'file',
        optional: true,
      },
      dir: dirFlag,
    },
  },
  loader: async () => {
    const { proofHandler } = await import('./proofHandler.js');
    return proofHandler.capture;
  },
});

export const proofRenderCommand = buildCommand({
  docs: {
    brief: 'Render proof.mp4 and its captions with ffmpeg',
    fullDescription: `Render the capture with the voiced narration into proof.mp4 (under the
50 MiB attachment cap) and proof.vtt captions. Needs ffmpeg and ffprobe on
the PATH. A narration longer than the profile's maximum is refused, with
exit code 1, before ffmpeg runs.`,
  },
  parameters: {
    flags: { dir: dirFlag },
  },
  loader: async () => {
    const { proofHandler } = await import('./proofHandler.js');
    return proofHandler.render;
  },
});

export const proofReviewCommand = buildCommand({
  docs: {
    brief: 'Open the rendered MP4 to review it',
  },
  parameters: {
    flags: {
      open: {
        kind: 'boolean',
        default: true,
        brief:
          'Open the video in the default player (--no-open to only print its path)',
      },
      dir: dirFlag,
    },
  },
  loader: async () => {
    const { proofHandler } = await import('./proofHandler.js');
    return proofHandler.review;
  },
});

export const proofApproveCommand = buildCommand({
  docs: {
    brief: 'Approve the reviewed video for publishing',
    fullDescription: `Record the hashes of the reviewed video and captions. \`levr proof publish\`
publishes only these files: anything rendered or changed afterwards must be
reviewed and approved again.`,
  },
  parameters: {
    flags: { dir: dirFlag },
  },
  loader: async () => {
    const { proofHandler } = await import('./proofHandler.js');
    return proofHandler.approve;
  },
});

export const proofPublishCommand = buildCommand({
  docs: {
    brief: 'Publish the approved video onto the issue as proof',
    fullDescription: `Upload the approved video and captions and attach them to the issue as its
proof video. Refused, with exit code 1, unless \`levr proof approve\` ran on
exactly these files.

By default publishing replaces the current proof video: it soft-deletes the
current proof video of the issue (it can be restored from the issue). Pass
--add to keep it and add this video beside it.

Examples:
  levr proof publish
  levr proof publish --add`,
  },
  parameters: {
    flags: {
      add: {
        kind: 'boolean',
        default: false,
        brief: "Keep the issue's current proof video and add this one",
      },
      dir: dirFlag,
      'workspace-id': workspaceFlag,
    },
    aliases: { w: 'workspace-id' },
  },
  loader: async () => {
    const { proofHandler } = await import('./proofHandler.js');
    return proofHandler.publish;
  },
});

export const proofRoutes = buildRouteMap({
  routes: {
    start: proofStartCommand,
    'approve-script': proofApproveScriptCommand,
    voice: proofVoiceCommand,
    capture: proofCaptureCommand,
    render: proofRenderCommand,
    review: proofReviewCommand,
    approve: proofApproveCommand,
    publish: proofPublishCommand,
  },
  docs: {
    brief: 'Make a narrated proof video for an issue and publish it as proof',
    fullDescription: `Stages: start <ISSUE>, approve-script, voice, capture, render, review,
approve, publish. Script text leaves this machine only at the voice step,
sent to Levr for narration.`,
  },
});
