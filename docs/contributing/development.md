# Development

The day-to-day loop in a checkout: layout, build, loading the checkout into a host, logs
and running one test. First-time setup (system packages, Node.js, Rust, the ChatGPT voice
login) is in [from-source.md](../get-started/from-source.md), every check in
[testing.md](testing.md), and the code rules in [coding-style.md](coding-style.md).

Commands run from the repository root unless stated.

## Repository layout

| Directory | Holds |
| --- | --- |
| `docs/` | This documentation; the map is [docs/README.md](../README.md) |

`.livecode.json`, `AGENTS.md`, `CLAUDE.md`, `CHANGELOG.md`.

## Build

```bash
pnpm install
pnpm build           # every package: tsc --build, plus the DSH client bundle
pnpm audio:package   # the Rust sidecar, in release mode
```

`pnpm audio:package` runs `cargo build --release --locked` and copies the binary into
`~/.cargo/bin/cargo` whenever that file exists, even if another `cargo` is first on
`PATH`, and on Linux sets `PKG_CONFIG=/usr/bin/pkg-config` whenever that file exists.

| Root script | What it does |
| --- | --- |
| `pnpm test`, `pnpm test:watch` | Vitest on `tests/`; watch mode |
| `pnpm audio:package` | Builds the sidecar in release mode and stages it for this platform |
| `pnpm audio:doctor` | Builds a debug sidecar and serves a browser audio diagnostic on `127.0.0.1` |

The check scripts (`pnpm typecheck`, `lint`, `check:startup-imports`, `docs:check`,
[testing.md](testing.md#checks). To build one package and the workspace packages it
depends on, filter with a trailing `...`, as the workflows do:

```bash
```

### What to rerun after a change

| You changed | Run | Then |
| --- | --- | --- |
| TypeScript in any package | `pnpm build` | Restart the host (next section) |
| The Rust crate | `pnpm audio:package` | Start voice again; each `/live start` spawns a fresh sidecar |
| `package.json` dependencies, or after a pull or branch switch | `pnpm install`, `pnpm build`, `pnpm audio:package` | Restart the host |

Build output is not tracked by git, so a host loads stale code until you rebuild.

## Load your checkout into a host

Each host runs LiveCode from the checkout, so a rebuild needs no reinstall; Codex CLI needs
one only when its plugin folder changes. First-time steps per host, with checks:
[from-source.md](../get-started/from-source.md).

| Host | Link once | After `pnpm build` |
| --- | --- | --- |
| Claude Code | Start it with `claude --plugin-dir "$PWD/packages/adapter-claude/plugin"` each time | Restart Claude Code |

  ([hosts.md](../architecture/hosts.md#host-lifecycle)). A host that announces another
  `PROTOCOL_VERSION` is ended with a toast, and no other starts until the next Claude Code
  session. A mismatch means a stale build: run `pnpm build`.
- **Codex CLI.** The hooks and the MCP server run the linked `livecode-codex-hook` and
  `livecode-codex-host` from `dist/`. Codex CLI caches the plugin folder (skill, hook list,
  `.mcp.json`) under `$CODEX_HOME/plugins/cache/livecode/`, hence the reinstall. The MCP
  server sees only basic variables such as `HOME` and `PATH` plus those `.mcp.json` lists
  ([configuration.md](../reference/configuration.md#codex-cli-passes-only-listed-variables)).
- **DSH.** Never edit the DSH app. A DSH started from the desktop does not inherit your
  terminal's variables, so set `LIVECODE_LOG` and `CODEX_HOME` where DSH is launched.
  `pnpm dsh:install` builds only what DSH needs.

## Logs and diagnostics

| Host | Where diagnostics go |
| --- | --- |
| Pi, Claude Code | The file named by `LIVECODE_LOG`, set in the environment you start the host from |
| DSH | The file named by `LIVECODE_LOG` in the DSH app's environment |
| Codex CLI | `diagnostic` entries in the session log, `$CODEX_HOME/livecode/sessions/<thread id>.jsonl` (`LIVECODE_CODEX_DIR` overrides `$CODEX_HOME/livecode`) |

```bash
LIVECODE_LOG="$HOME/livecode.log" pi
tail -f "$HOME/livecode.log"   # timestamped lines appear after /live start
```

- An export failure notice ends with "Set LIVECODE_LOG to keep the details." without
  `LIVECODE_LOG` and "Details are in LIVECODE_LOG." with it (`DETAILS_HINT` in
- `/live status` (`$live status` in Codex CLI) shows which frontend the controller will
  use, or why its configuration is invalid.
- The hosts drop the sidecar's stderr: its `[livecode:audio]` status lines, such as the
  measured echo delay, and its audio threads' failure lines. To read it, run
  `/live start` in Pi on your account ([testing.md](testing.md#checks) lists what each
  needs).

Per-host session logs, recordings and exports, and the variables that move them, are in
[configuration.md](../reference/configuration.md); common failures in
[troubleshooting.md](../get-started/troubleshooting.md).

## Tests while you work


```bash
```

checks run as listed in [CONTRIBUTING.md](../../CONTRIBUTING.md#checks-before-a-pull-request).

## Toolchain versions

The declared versions disagree:

| Tool | Declared or used | Where |
| --- | --- | --- |
| Node.js | 22 and 24 | `ci.yml` test matrix |
| Node.js types | `@types/node` `^20.0.0` | Root `devDependencies` |
| pnpm | `>=9.0.0` | Root `engines`; there is no `packageManager` field |
| pnpm | 9 | `ci.yml`, `release.yml` |
| TypeScript, gts, Vitest, esbuild | `^5.5.4`, `^5.3.1`, `^2.0.5`, `0.28.2` | Root `devDependencies` |

In practice, use Node.js 22.19 or newer (CI tests 22 and 24) and pnpm 9 or newer. The
sidecar ships only for `linux-x64` (built against glibc 2.31) and `darwin-arm64`.


