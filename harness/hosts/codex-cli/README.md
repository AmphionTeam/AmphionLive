# AmphionLive plugin for Codex CLI

`amphionlive-codex` installs AmphionLive into the official Codex CLI as a plugin: an MCP server,
seven lifecycle hooks and the `live` skill. You type `$live start` and talk, and Codex CLI
does the spoken work in the same conversation with its usual tools and approvals. It shares
AmphionLive's controller, voice frontends, audio sidecar, recordings and exports with the Pi
and Claude Code adapters, and never patches, bundles or replaces Codex CLI.

## Status

- **Published** on GitHub Packages, like the other AmphionLive packages:
  `npm install -g @amphionteam/amphionlive-codex`, then `amphionlive-codex install`
  ([install](https://github.com/AmphionTeam/AmphionLive/blob/main/docs/get-started/install.md#codex-cli)),
  or [from source](https://github.com/AmphionTeam/AmphionLive/blob/main/docs/get-started/from-source.md#codex-cli).
- **Checked with** Codex CLI 0.165.0, 0.166.0 and 0.167.0-alpha.4.1 (plugin registration, MCP
  discovery, hook context, status and shutdown in `pnpm package:check`).
- **Outside the plugin interface:** draft mode, a talk key, terminal captions and spoken
  approvals ([known limitations](https://github.com/AmphionTeam/AmphionLive/blob/main/docs/get-started/hosts/codex-cli.md#known-limitations)).

| Topic | Page |
| --- | --- |
| Commands, tools, what you see, where files go, environment variables | [Codex CLI guide](https://github.com/AmphionTeam/AmphionLive/blob/main/docs/get-started/hosts/codex-cli.md) |
| The hooks, the cooperative hand-off and the adapter contract | [hosts architecture](https://github.com/AmphionTeam/AmphionLive/blob/main/docs/architecture/hosts.md#codex-cli-mcp-server-hooks-and-the-live-skill) |

## How it works

The published package root is the plugin; in a checkout the plugin files are in `plugin/`
and the code in `src/`.

| Part | Role |
| --- | --- |
| `.codex-plugin/plugin.json` | The plugin manifest: names the skills, the MCP configuration and the hooks |
| `.agents/plugins/marketplace.json` | The `amphionlive` marketplace that `amphionlive-codex install` adds |
| `.mcp.json` | Starts `amphionlive-codex-host` and lists the environment variables Codex CLI passes it |
| `hooks/hooks.json` | The seven hooks, each running `amphionlive-codex-hook` |
| `skills/live/SKILL.md` | The `live` skill: how Codex CLI's model drives the tools |
| `amphionlive-codex` (`src/install.ts`) | `install` runs `codex plugin marketplace add` and `codex plugin add amphionlive-codex@amphionlive`; `doctor [--test]` checks the installation and optionally probes MCP discovery and hooks; `uninstall` runs `codex plugin remove amphionlive-codex@amphionlive`. None of them touches hook trust |
| `amphionlive-codex-host` (`src/host.ts`) | The MCP stdio server, with the tools `live`, `listen`, `task_result` and `say` |
| `amphionlive-codex-hook` (`src/hook.ts`) | The hook command |

Keep no `plugin.json` at the plugin root: Codex CLI then reads it instead of
`.codex-plugin/plugin.json` and finds none of the hooks. `pnpm package:check` rejects one.

Every tool requires the exact `sessionId` the SessionStart hook supplies and returns a
snapshot of the session: `running`, `status`, `switches`, waiting `instructions` and
`messages`, and the `caption`. `live` with `input` sends text and base64 images to the
running frontend and fails when it does not accept them; `task_result` refuses a pending
redirect unless `aborted` is true. PreToolUse and PostToolUse feed tool calls other than
AmphionLive's own to the progress reporter and the recorder, and they and UserPromptSubmit
hand waiting instructions to the model as `additionalContext`.

The skill writes a task's substantive result in normal Codex output before calling
`task_result`. That tool supplies the spoken result to AmphionLive but does not render a
terminal result card; an agent must not claim that details are on screen unless it wrote
them there.

## Build and verify

From the repository root:

```bash
pnpm typecheck               # exits 0
pnpm test                    # every test file passes
pnpm build                   # builds every workspace package
pnpm lint                    # exits 0
pnpm check:startup-imports   # exits 0
pnpm package:check           # ends with "Installed … from a scoped registry; …"
```

- `pnpm package:check` needs Rust. It installs every staged package from a local registry,
  then runs `scripts/codex-cli-host-smoke.mjs`: with `codex` on the `PATH` (or
  `AMPHIONLIVE_TEST_CODEX` naming one) it registers and removes the plugin in an isolated
  `CODEX_HOME` and checks MCP discovery, the hook context, `live status` and shutdown;
  without Codex CLI it checks the MCP server alone.
- `pnpm check:startup-imports` loads only the package's `index`, not `host.js`, so it does
  not guard what the MCP server imports at startup.
- New tests go where
  [testing.md](https://github.com/AmphionTeam/AmphionLive/blob/main/docs/contributing/testing.md#where-tests-go)
  says.
