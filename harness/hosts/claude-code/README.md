# AmphionLive plugin for Claude Code

`amphionlive-claude` adds AmphionLive voice to Claude Code as a plugin. You run `/live` and talk,
a voice model answers, and real work goes to Claude in the same conversation with its usual
tools and approvals. It shares AmphionLive's controller, voice frontends, audio sidecar,
recordings and exports with the Pi and Codex CLI adapters, and never patches, bundles or
replaces Claude Code.

## Status

- **Published** on GitHub Packages, like the other AmphionLive packages:
  `npm install -g @amphionteam/amphionlive-claude`, then
  `claude --plugin-dir "$(npm root -g)/@amphionteam/amphionlive-claude"`
  ([install](https://github.com/AmphionTeam/AmphionLive/blob/main/docs/get-started/install.md#claude-code)),
  or [from source](https://github.com/AmphionTeam/AmphionLive/blob/main/docs/get-started/from-source.md#claude-code).
- **Checked with** `claude plugin validate` in `pnpm package:check`, and by hand in voice
  sessions ([verified on](https://github.com/AmphionTeam/AmphionLive/blob/main/docs/get-started/hosts/claude-code.md#verified-on)).
- **Outside the plugin interface:** spoken approvals, since Claude Code answers them in its
  own dialog, and a talk key: with push-to-talk on, `/live talk` takes one utterance.

| Topic | Page |
| --- | --- |
| Commands, what you see, where files go, environment variables | [Claude Code guide](https://github.com/AmphionTeam/AmphionLive/blob/main/docs/get-started/hosts/claude-code.md) |
| The mod, the host and the adapter contract | [hosts architecture](https://github.com/AmphionTeam/AmphionLive/blob/main/docs/architecture/hosts.md#claude-code-mod-and-host) |

## How it works

The published package root is the plugin; in a checkout the plugin files are in `plugin/`
and the code in `src/`.

| Part | Role |
| --- | --- |
| `.claude-plugin/plugin.json` | The plugin manifest |
| `hooks/hooks.json` | Names the hooks module, `register.tsx` |
| `hooks/register.tsx` | The mod: `/live` and its completions, AmphionLive's status line above the prompt and the `say` tool. It starts the host on the first `/live` or `say` call, or at session start when the `autostart` file is present |
| `hooks/protocol.ts`, `hooks/messages.ts` | The wire between the mod and the host, and the mod's English and Chinese words |
| `amphionlive-claude-host` (`src/host.ts`) | The host process: the microphone, the speaker, the voice model and the shared controller |

Every hook hands the event to Claude Code first and adds to what comes back. The mod relays
the conversation to the host only while voice is on or the agent may speak, and takes over
the composer only with typed input on; with voice off, Claude Code works as it does without
the plugin.

## Build and verify

From the repository root:

```bash
pnpm build             # builds the host into dist/
pnpm test              # every test file passes
pnpm package:check     # ends with "Installed … from a scoped registry; …"
claude plugin marketplace add "$PWD/harness/hosts/claude-code/plugin"   # once
claude plugin install amphionlive@amphionlive                           # once; then in claude, /live is a command
```
