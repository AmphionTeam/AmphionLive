# LiveCode plugin for Codex CLI

`livecode-codex` installs LiveCode into the official Codex CLI as a plugin: an MCP server,
seven lifecycle hooks and the `live` skill. You type `$live start` and talk, and Codex CLI
does the spoken work in the same conversation with its usual tools and approvals. It shares
LiveCode's controller, voice frontends, audio sidecar, recordings and exports with the Pi
and Claude Code adapters, and never patches, bundles or replaces Codex CLI.

## Status

- **Not published.** The published 0.1.0 has no Codex CLI plugin, so
- **Checked with** Codex CLI 0.165.0 and 0.166.0; CI pins 0.166.0. A spoken session with a
  physical microphone has not been verified with the plugin.
- **Outside the plugin interface:** draft mode, a talk key, terminal captions and spoken

| Topic | Page |
| --- | --- |

## How it works

The published package root is the plugin; in a checkout the plugin files are in `plugin/`
and the code in `src/`.

| Part | Role |
| --- | --- |
| `.codex-plugin/plugin.json` | The plugin manifest: names the skills, the MCP configuration and the hooks |
| `.agents/plugins/marketplace.json` | The `livecode` marketplace that `livecode-codex install` adds |
| `.mcp.json` | Starts `livecode-codex-host` and lists the environment variables Codex CLI passes it |
| `hooks/hooks.json` | The seven hooks, each running `livecode-codex-hook` |
| `skills/live/SKILL.md` | The `live` skill: how Codex CLI's model drives the tools |
| `livecode-codex` (`src/install.ts`) | `install` runs `codex plugin marketplace add` and `codex plugin add livecode-codex@livecode`; `uninstall` runs `codex plugin remove livecode-codex@livecode`. Neither touches hook trust |
| `livecode-codex-host` (`src/host.ts`) | The MCP stdio server, with the tools `live`, `listen`, `task_result` and `say` |
| `livecode-codex-hook` (`src/hook.ts`) | The hook command |

Keep no `plugin.json` at the plugin root: Codex CLI then reads it instead of

Every tool requires the exact `sessionId` the SessionStart hook supplies and returns a
snapshot of the session: `running`, `status`, `switches`, waiting `instructions` and
`messages`, and the `caption`. `live` with `input` sends text and base64 images to the
running frontend and fails when it does not accept them; `task_result` refuses a pending
redirect unless `aborted` is true. PreToolUse and PostToolUse feed tool calls other than
LiveCode's own to the progress reporter and the recorder, and they and UserPromptSubmit
hand waiting instructions to the model as `additionalContext`.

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
  `LIVECODE_TEST_CODEX` naming one) it registers and removes the plugin in an isolated
  `CODEX_HOME` and checks MCP discovery, the hook context, `live status` and shutdown;
  without Codex CLI it checks the MCP server alone.
- `pnpm check:startup-imports` loads only the package's `index`, not `host.js`, so it does
  not guard what the MCP server imports at startup.
