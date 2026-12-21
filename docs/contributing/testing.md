# Testing

Every check AmphionLive has, what CI runs, and where a new test goes. Commands run from the
repository root unless a row says otherwise.

## Checks

| Check | Needs | Covers |
| --- | --- | --- |
| `pnpm test` | `python3` on `PATH` (standard library only) | The Vitest suite in `tests/`: the adapter contract every host meets (`harness-contract`), the DSH and Codex CLI hosts (`adapter-dsh-*`, `adapter-codex*`), the AmphionLive-1.0 contract both halves share, the browser client's local server and local sign-in, and the workspace layout. No build, account, microphone or GPU |
| `python -m pytest model_serving/tests` | The [CI dependencies](../../.github/workflows/ci.yml) including CPU torch, `pytest`, `pyyaml`, `numpy`, `soundfile` and `safetensors`, or the serving environment | The model server's frontend contracts and their hashes, which contract a checkpoint gets, the prompt's saved memories, client tool names and wording, the server flags that decide what a deployment loads, and conversation routing, tool validation, cancellation, task correlation and result presentation |
| `pnpm typecheck` | Nothing more | The root TypeScript project references: every harness package |
| `pnpm lint` | Nothing more | `gts lint` in each workspace package with a `lint` script |
| `pnpm check:startup-imports` | `pnpm build` | Loading the built Pi extension, and importing the built Codex CLI adapter, pulls in none of the packages that wait for `/live start`. A short allowlist of side-effect-free subpaths in `scripts/startup-import-check.mjs` is exempt |
| `pnpm docs:check` | Node.js and git | Links, anchors, headings, code fences and personal absolute paths in the Markdown; see [Docs check](#docs-check) |
| `cargo test`, `cargo clippy -- -D warnings`, `cargo fmt --check`, run in `harness/audio-io/crate` | Rust 1.82 or newer and the system packages in [from-source.md](../get-started/from-source.md#1-system-packages) | The audio sidecar crate |
| `node scripts/audio-engine-handshake.mjs [binary]` | A built sidecar | Account-free IPC with the sidecar: hello, device lists, an SDP offer, levels and a clean exit |
| `pnpm audio:doctor [binary]` | Rust, unless you pass a binary; audio devices; a browser | An account-free two-way audio loop through the sidecar, with mute, suppression and echo-cancellation wiring |
| `pnpm package:check` | Rust; Linux x64 or macOS arm64; network access to the npm registry | Builds and stages the host packages and this machine's sidecar package, installs them from a local registry, loads each one and starts the sidecar once ([releasing.md](releasing.md#check-before-a-release)) |
| `claude plugin test harness/hosts/claude-code/plugin` | Claude Code | The Claude Code mod in Claude Code's own mod test environment |
| A real voice session | A host, a voice model (a cloud login or your own AmphionLive-1.0 server), audio devices | Everything a user hears or sees. Nothing automated replaces it |

## Write tests

A test checks behavior through a public surface, needs no account, network service, GPU or
audio device, and finishes in well under the 10 s `testTimeout` in `config/vitest.config.ts`. A bug
fix comes with the test that fails without it.

### Where tests go

| What it checks | Where |
| --- | --- |
| Harness code, the browser client, or something both halves of the repository must agree on | `tests/<topic>.test.ts`, importing workspace sources (aliased in `config/vitest.config.ts`), so no build is needed |
| Model server code that runs on a CPU | `model_serving/tests/test_<topic>.py` |
| A single [research example](../research/README.md#standalone-research-examples) | `examples/<project>/tests/` |
| The audio sidecar | Rust unit tests in `harness/audio-io/crate` |

Document the example's test command and optional dependencies in its README. Run those
tests separately so the harness and model test suites stay independent of the example.

A contract that lives in two languages gets one test that reads both:
`tests/amphionlive1-contract.test.ts` compares the harness's event wording and tools with
`model_serving/config/frontend_contract*.json` and runs the server's own Python for the memory block.

## What CI runs

`.github/workflows/ci.yml`, on every pull request and on `main`:

- **test** on Node.js 22 and 24: `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm build`,
  `pnpm test`, `pnpm check:startup-imports`, `pnpm typecheck`.
- **model**: `python -m pytest -q model_serving/tests` with CPU torch on Python 3.12.
- **docs**: `pnpm docs:check`.
- **claude-code-plugin**: `claude plugin validate` and `claude plugin test` on
  `harness/hosts/claude-code/plugin`, with Claude Code 2.1.337 from npm.
- **sidecar**: `cargo test --locked` in `harness/audio-io/crate` on Linux, so the crate
  builds against the committed `Cargo.lock`.

`.github/workflows/release.yml` builds the sidecar on each platform and runs the package
check before it publishes a tag ([releasing.md](releasing.md)).

## What CI does not check

Run these yourself when your change touches what they cover:

- `cargo clippy` and `cargo fmt`, and the crate on macOS and Windows, which only
  `release.yml` builds.
- The package check, which only `release.yml` runs, on Linux x64.
- Anything that needs a GPU, a built sidecar, a real account or audio devices: the model
  server itself, the handshake, `pnpm audio:doctor` and real voice sessions.
- Lint of `tests/` and `scripts/`.

## Docs check

`pnpm docs:check` (`scripts/check-docs.mjs`) reads every Markdown file git lists, except
the agent skills under `harness/hosts/*/plugin/skills/` and mirrored site docs under
`demos/workspaces/{fourhz,amphionteam}/` (other than `README.md` and `AGENTS.md`), and
prints `path:line: message` for a broken relative link or anchor, more than one H1, a
heading deeper than H3, a code fence without a language, or a personal absolute path.
