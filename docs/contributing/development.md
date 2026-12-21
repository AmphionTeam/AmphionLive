# Development

The day-to-day loop in a checkout: layout, build, loading the checkout into a host, logs
and running one test. First-time setup (system packages, Node.js, Rust, the ChatGPT voice
login) is in [from-source.md](../get-started/from-source.md), every check in
[testing.md](testing.md), and the code rules in [coding-style.md](coding-style.md).

Commands run from the repository root unless stated.

## Repository layout

| Directory | Holds |
| --- | --- |
| `harness/` | The pnpm workspace packages: `core`, `controller`, `audio-io`, `recording`, `hosts/*` and `provider/*`; each one's npm name, role and load time is in [overview.md](../architecture/overview.md#packages) |
| `model_serving/` | The AmphionLive-1.0 and VoiceControl servers, in Python, with their tests in `model_serving/tests/` ([model_serving/README.md](../../model_serving/README.md)) |
| `mac/` | Pure-MLX Apple Silicon serving, CLI, and exporters ([mac/README.md](../../mac/README.md)) |
| `demos/` | Demo workspaces and launcher scripts ([demos/README.md](../../demos/README.md)) |
| `config/` | Shared TypeScript and Vitest configuration (`tsconfig.base.json`, `vitest.config.ts`) |
| `examples/` | Configuration examples (`amphionlive.json`, `dashscope.json`) and self-contained [research projects and integrations](../research/README.md#standalone-research-examples) in `examples/<project>/` |
| `tests/` | The Vitest suite ([testing.md](testing.md#where-tests-go)) |
| `scripts/` | Maintained Node scripts behind the root scripts and CI: sidecar and release staging, the installed-package check, the startup-import check, the docs check, account-free sidecar probes |
| `docs/` | This documentation; the map is [docs/README.md](../README.md) |
| `.github/` | CI and release workflows; pull request and issue templates |

Local and never committed: `node_modules/`, every `dist/`, `harness/hosts/dsh/lib/`
(the DSH client bundle), `harness/audio-io/crate/target/`,
`harness/audio-io/npm/*/bin/`, the root `data/` (dataset output), `model_serving/third_party/`,
`model_serving/weights/`, `model_serving/runs/`, and `.env`,
`.amphionlive.json`, `AGENTS.md`, `CLAUDE.md`, `CHANGELOG.md`.

## Build

```bash
pnpm install
pnpm build           # every package: tsc --build, plus the DSH client bundle
pnpm audio:package   # the Rust sidecar, in release mode
```

`pnpm audio:package` runs `cargo build --release --locked` and copies the binary into
`harness/audio-io/npm/<platform>-<arch>/bin/`, where the hosts find it. It uses
`~/.cargo/bin/cargo` whenever that file exists, even if another `cargo` is first on
`PATH`, and on Linux sets `PKG_CONFIG=/usr/bin/pkg-config` whenever that file exists.

| Root script | What it does |
| --- | --- |
| `pnpm build` | Each package's `build` (`tsc --build`; the DSH host also bundles its browser client with esbuild) |
| `pnpm test` | Vitest on `tests/` (`vitest run --config config/vitest.config.ts`) |
| `pnpm release:stage` | Stages published packages into `node_modules/.cache/amphionlive-release/` |
| `pnpm audio:package` | Builds the sidecar in release mode and stages it for this platform |
| `pnpm audio:doctor` | Builds a debug sidecar and serves a browser audio diagnostic on `127.0.0.1` |
| `pnpm dsh:install` | Installs, builds `@amphionlive/host-dsh` and its dependencies, runs `pnpm audio:package` |
| `pnpm clean` | Removes each package's `dist/` and build info (and the DSH host's `lib/`), then the root `node_modules/` |

The check scripts (`pnpm typecheck`, `lint`, `check:startup-imports`, `docs:check`,
`package:check`) are in
[testing.md](testing.md#checks). To build one package and the workspace packages it
depends on, filter with a trailing `...`, as the workflows do:

```bash
pnpm --filter '@amphionlive/host-claude-code...' build
```

### What to rerun after a change

| You changed | Run | Then |
| --- | --- | --- |
| TypeScript in any package | `pnpm build` | Restart the host (next section) |
| The Rust crate | `pnpm audio:package` | Start voice again; each `/live start` spawns a fresh sidecar |
| `package.json` dependencies, or after a pull or branch switch | `pnpm install`, `pnpm build`, `pnpm audio:package` | Restart the host |

Build output is not tracked by git, so a host loads stale code until you rebuild.

## Load your checkout into a host

Each host runs AmphionLive from the checkout, so a rebuild needs no reinstall; Codex CLI needs
one only when its plugin folder changes. First-time steps per host, with checks:
[from-source.md](../get-started/from-source.md).

| Host | Link once | After `pnpm build` |
| --- | --- | --- |
| Pi | `pi install ./harness/hosts/pi`; Pi loads `harness/hosts/pi/dist/index.js` | Restart Pi |
| Claude Code | `claude plugin marketplace add "$PWD/harness/hosts/claude-code/plugin"`, then `claude plugin install amphionlive@amphionlive` | Restart Claude Code |
| Codex CLI | `pnpm add --global ./harness/hosts/codex-cli` (pnpm 10 and older: `pnpm --dir harness/hosts/codex-cli link --global`), then `amphionlive-codex install`, then review the hooks in `/hooks` | Start Codex CLI again; also run `amphionlive-codex install` when files under `harness/hosts/codex-cli/plugin/` changed |
| DSH | Add `harness/hosts/dsh` as a `link:` dependency and a bundle in the DSH profile's `package.json`, then `pnpm --dir <profile> install` | Quit DSH fully and reopen it |

- **Claude Code.** The mod starts the host from `harness/hosts/claude-code/dist/src/host.js`
  ([hosts.md](../architecture/hosts.md#host-lifecycle)). A host that announces another
  `PROTOCOL_VERSION` is ended with a toast, and no other starts until the next Claude Code
  session. A mismatch means a stale build: run `pnpm build`.
- **Codex CLI.** The hooks and the MCP server run the linked `amphionlive-codex-hook` and
  `amphionlive-codex-host` from `dist/`. Codex CLI caches the plugin folder (skill, hook list,
  `.mcp.json`) under `$CODEX_HOME/plugins/cache/amphionlive/`, hence the reinstall. The MCP
  server sees only basic variables such as `HOME` and `PATH` plus those `.mcp.json` lists
  ([configuration.md](../reference/configuration.md#codex-cli-passes-only-listed-variables)).
- **DSH.** Never edit the DSH app. A DSH started from the desktop does not inherit your
  terminal's variables, so set `AMPHIONLIVE_LOG` and `CODEX_HOME` where DSH is launched.
  `pnpm dsh:install` builds only what DSH needs.

## Logs and diagnostics

| Host | Where diagnostics go |
| --- | --- |
| Pi, Claude Code | The file named by `AMPHIONLIVE_LOG`, set in the environment you start the host from |
| DSH | The file named by `AMPHIONLIVE_LOG` in the DSH app's environment |
| Codex CLI | `diagnostic` entries in the session log, `$CODEX_HOME/amphionlive/sessions/<thread id>.jsonl` (`AMPHIONLIVE_CODEX_DIR` overrides `$CODEX_HOME/amphionlive`) |

```bash
AMPHIONLIVE_LOG="$HOME/amphionlive.log" pi
tail -f "$HOME/amphionlive.log"   # timestamped lines appear after /live start
```

- An export failure notice ends with "Set AMPHIONLIVE_LOG to keep the details." without
  `AMPHIONLIVE_LOG` and "Details are in AMPHIONLIVE_LOG." with it (`detailsHint()` in
  `harness/controller/src/messages.ts`).
- `/live status` (`$live status` in Codex CLI) shows which frontend the controller will
  use, or why its configuration is invalid.
- Pi, Claude Code, and Codex CLI drop the sidecar's stderr (DSH forwards it to
  `AMPHIONLIVE_LOG`). For sidecar diagnostics anywhere, run `pnpm audio:doctor` or
  `node scripts/audio-engine-handshake.mjs [binary]`. See
  [testing.md](testing.md#checks) for requirements.

Per-host session logs, recordings and exports, and the variables that move them, are in
[configuration.md](../reference/configuration.md); common failures in
[troubleshooting.md](../get-started/troubleshooting.md).

## Tests while you work

`pnpm test` runs the Vitest suite against workspace sources: no build, microphone, account or
GPU. The model's tests run with pytest from the model's environment.

```bash
pnpm test tests/web-serve.test.ts                                           # one file
pnpm test tests/web-serve.test.ts -t "subprotocol"                          # matching test names
pnpm exec vitest --config config/vitest.config.ts                           # watch mode
python -m pytest model_serving/tests -k contract                            # the model's tests
```

Vitest strips types, and `pnpm typecheck` covers the packages, not `tests/`. Where a test
goes and the aliases a new subpath export needs are in [testing.md](testing.md#write-tests). The Claude Code mod's tests
(`harness/hosts/claude-code/plugin/tests/`) are excluded from Vitest; they and the Rust
checks run as listed in [CONTRIBUTING.md](../../.github/CONTRIBUTING.md#checks-before-a-pull-request).

## Toolchain versions

The declared versions disagree:

| Tool | Declared or used | Where |
| --- | --- | --- |
| Node.js | `>=22.19.0` | Root `package.json` `engines` and every workspace package; `undici` 8, which `@amphionlive/provider-codex`, `@amphionlive/provider-realtime` and `@amphionlive/provider-amphionlive1` depend on, requires it |
| Node.js | 22 and 24 | `ci.yml` test matrix |
| Node.js | 24 | The `docs` job in `ci.yml` and the release workflow |
| Node.js | `node22` | esbuild target of the published bundles (`scripts/stage-release.mjs`) |
| Node.js types | `@types/node` `^22.0.0` | Root `devDependencies` and every workspace package |
| pnpm | `>=9.0.0` (`engines`), `pnpm@11.28.5` (`packageManager`) | Root `package.json`, `ci.yml`, `release.yml` (`pnpm/action-setup@v4` reads `packageManager`) |
| TypeScript, gts, Vitest, esbuild | `^5.5.4`, `^5.3.1`, `^2.0.5`, `0.28.2` | Root `devDependencies` |
| Rust | `rust-version` 1.82, edition 2021 | `harness/audio-io/crate/Cargo.toml`; no `rust-toolchain` file; releases build with the current stable |
| Python | 3.12 | The model server (`model_serving/scripts/setup_env.sh`) and the `model` job in `ci.yml`; `tests/amphionlive1-contract.test.ts` runs `python3` with the standard library only |

In practice, use Node.js 22.19 or newer (CI tests 22 and 24) and the pnpm version pinned in
`package.json` (pnpm 11.28.5). The
sidecar ships for `linux-x64` (built against glibc 2.31) and `darwin-arm64`, and for
`win32-x64`, which only DSH uses.

## README screenshots and the setup animation

The README's pictures in `docs/assets` come in two languages: `README.md` shows the English
interface, `README.zh-CN.md` the files with `.zh-CN` in their names. After a change to the
browser client or Local setup that shows in them, capture both again from a built
checkout:

```bash
PLAYWRIGHT_MODULE=<folder of an installed playwright package> node scripts/capture-readme-assets.mjs
```

The script runs `serve.mjs` with a throwaway `HOME` (`/tmp/demo`, the path the pictures
show) and stand-in `pi`, `claude`, `npm`, `codex`, `pnpm` and `ps`, so it detects and
installs nothing real and needs no model server, then removes them. It needs Chrome
(`CAPTURE_BROWSER_CHANNEL` picks another Playwright channel) and `ffmpeg` for the GIF;
Playwright is not a dependency of this repository. `--lang en|zh-CN` and
`--only shots|gif` capture part of the set.

## Script output

Release staging writes under `node_modules/.cache/amphionlive-release/`. Benchmarks are not part
of this repository; they live with the data in EmiliaDuplex.
