# Coding style

How code here is written: principles for every language, then TypeScript, Rust and Python
rules. The formatter and linter settle layout; this page covers what they cannot check.
Match the code around you first; where it has no convention, follow this page.

## Principles

- **Simplicity first.** Fewer files, functions and layers; a readable 60-line function
  beats three helpers that are each called once.
- **No abstraction without a second implementation.** No interface, base class, registry,
  option or plugin hook until a second concrete user exists; a pull request that adds a
  seam or optional capability names it.
- **No speculative helpers.** A helper needs two call sites today that read better for it.
  Do not wrap what Node, the standard library or a dependency already provides.
- **English in code**: comments, log messages, command help. Only text the user sees (the
  DSH pet's buttons and menu) may use another language; recognized phrases such as the
  Chinese stop words in `harness/core/src/prompt.ts` are data.
- **Sparse comments.** One line, only for what the code cannot say: a constraint, a
  reason, a unit. The longer why goes in the commit, the pull request or a design doc.
- **No process markers**: no `TODO` or `FIXME` without an issue link, no status markers
  (`[FIX]`, `P1`, `step 3`), no hand-written level prefixes in log text.
- **No provenance.** Code does not name the tool, agent, session or ticket that wrote it,
  or where a snippet came from. A contract kept in step with another repository names its
  source (`harness/provider/amphionlive1/src/contract.ts` and `model_serving/config/`).
- **No dead code**: no unreachable branches, unused parameters, commented-out blocks or
  stubs kept for later. Git keeps the history.
- **Fail loudly.** A failure the user can act on reaches them with its reason; one nobody
  can act on goes to the diagnostic log; nothing disappears silently ([Errors](#errors)).
- **Configuration over magic values.** A value someone may change is a config key or a
  `AMPHIONLIVE_*` variable; a fixed value is a named constant
  ([Configuration and constants](#configuration-and-constants)).

## TypeScript

### Formatting and lint

[gts](https://github.com/google/gts) 5: ESLint and Prettier with Google's rules.

| File | Sets |
| --- | --- |
| `.eslintrc.json` | Extends gts; ignores `dist/`, `crate/` and `npm/*/bin/` |
| `.prettierrc.cjs` | gts Prettier settings (single quotes, no bracket spacing, ES5 trailing commas, no parentheses around a single arrow parameter) with `printWidth` 100 |
| `config/tsconfig.base.json` | `strict`, `target` ES2022, `module` and `moduleResolution` Node16, `composite`, declarations and source maps; extends gts's `tsconfig-google.json`, which adds `noImplicitReturns`, `noFallthroughCasesInSwitch` and `allowUnreachableCode: false` |

`pnpm lint` skips `tests/` and `scripts/`; format those by the same rules.
`pnpm -r run fix` runs `gts fix` in every package.

### Naming

| Kind | Form | Example |
| --- | --- | --- |
| Functions, methods, variables | camelCase | `startLiveSession`, `failureReason` |
| Classes, interfaces, type aliases | PascalCase, no `I` prefix | `AmphionLiveController`, `HarnessAdapter` |
| Module constants | UPPER_SNAKE_CASE | `LONG_PASTE_CHARS`, `PROTOCOL_VERSION` |
| Files | kebab-case; React components in PascalCase | `session-host.ts`, `MicButton.tsx` |
| Workspace packages | `@amphionlive/<name>`; host packages `@amphionlive/host-<host>`, frontends `@amphionlive/provider-<name>` | `@amphionlive/core`, `@amphionlive/host-dsh` |
| Private members | The `private` and `readonly` modifiers, not a leading `_` or `#` | |

Names say what a thing is, not how it is computed; single letters only for loop indices
and math.

### Modules and imports

- **ESM with Node16 resolution.** Every workspace package (`harness/*`, `harness/hosts/*`,
  `harness/provider/*`) has `"type": "module"` (the sidecar platform packages hold only a
  binary). Relative imports carry `.js`, even from `.ts` (`from './actions.js'`); Node
  built-ins use `node:` (`node:fs`).
- **Import another package by its name**, never by a relative path into its `src/`. Each
  package has a `src/index.ts` barrel of named exports; the only default export is the Pi
  extension entry, which Pi requires.
- **Type-only imports stay type-only** (`import type`, erased by TypeScript), so startup
  code can name types from a package that must not load yet, as
  `harness/controller/src/controller.ts` does with `@amphionlive/core`.
- **Heavy code loads on first use** with `await import()`, usually at `/live start`: the
  audio engine, the root of `@amphionlive/core`, the frontends, the lab, and Pi's own
  package, whose static import loads a second copy of Pi (about 25 s on a WSL `/mnt`
  checkout). TypeBox never loads. What loads when and the checks that enforce it:
  [hosts.md](../architecture/hosts.md#startup-and-lazy-loading).
- **Startup-safe helpers are subpath exports** that import nothing heavy, listed in
  [overview.md](../architecture/overview.md#packages) and as `allowedSpecifiers` in
  `scripts/startup-import-check.mjs`. `@amphionlive/provider-amphionlive1` is a subpath so the
  controller can `await import()` the AmphionLive-1.0 frontends without the rest of the lab. A new
  subpath follows [overview.md](../architecture/overview.md#constraints-learned-the-hard-way).
- **No work at import time in library modules.** Process-level effects (redirecting the
  console, reading stdin) belong to entry points (`harness/hosts/codex-cli/src/host.ts`).
  The one exception is a frontend registering itself: `openai-realtime` in
  `@amphionlive/provider-realtime`, the AmphionLive-1.0 frontends in `@amphionlive/provider-amphionlive1`.
- **`@amphionlive/core` has no npm dependencies**: Node built-ins only, never a host,
  frontend or UI package.

### Types

- `strict` is on, and `harness/**/src` has no `any`; outside data is `unknown` until
  checked.
- Closed sets are string literal unions or `as const` arrays, never `enum`.
- Contracts between layers are interfaces in `harness/core/src/types.ts`; an optional
  capability is an optional method (`showDraft?`) that the caller checks for.
- Exported functions and public methods declare their return type.

### Validation at process boundaries

- Validate anything from another process (a socket, stdio, the desktop helper, a file
  another program wrote) before use, with size limits where a peer could send too much.
- Use what the package already uses: zod in the DSH adapter
  (`harness/hosts/dsh/src/voice-protocol.ts`); small guards and the 32 MiB
  `MAX_RPC_BYTES` in the Codex CLI adapter (`harness/hosts/codex-cli/src/bridge.ts`). No
  schema library in core.

### Errors

- **Throw an `Error` a person can act on.** Notices show it whole through
  `failureReason(error)`, often with the fix at the end: `Could not start audio engine: …`.
- **Subclass `Error` only when a caller branches on the type** (`MicrophoneBusyError`). A
  retryable failure carries a delay instead: `transientError(message, retryAfterMs)`, read
  with `startRetryDelay`.
- **Catch at the edge of every host callback** (command handler, shortcut, event hook,
  tool) and report, so nothing reaches the host's editor or event loop; inside, let errors
  propagate. `AmphionLiveController.run` never throws; the Pi extension wraps each handler in
  `runSafely`.
- **A catch does something defined**: report (a notice or a log line), return the
  caller's fallback (`undefined` for "not found"), or retry. One that drops an error says
  why in one line: `// Diagnostics never break a session.`
- **`.catch(() => undefined)`** is for a promise whose failure is reported elsewhere (a
  voice start that set the unavailable status) and for best-effort cleanup on an ending
  path (`audio?.close()` in a `finally`).
- **Remove scaffolding as code matures.** For each `try`/`catch` and defensive `if`, ask
  what breaks without it; if nothing, delete it.

### Output and diagnostics

- **Library code never writes to the console.** The Codex CLI and Claude Code host
  processes keep stdout for their protocol and send `console.log` and `console.info` to
  stderr at the top of `src/host.ts`. Only entry points print (the `amphionlive-codex`
  installer, the Codex CLI hook). Known DSH exceptions: `console.error` in
  `harness/hosts/dsh/src/controller.ts`, `console.warn` in `voice-runtime.ts`; add no more.
- **Messages for the person go through the host's `notify`** (`HarnessUi.notify(message,
  level)`). A notice answers something the person did; it is not a progress log. A failure
  notice may end with `DETAILS_HINT`, which points at `AMPHIONLIVE_LOG`.
- **Diagnostics go through an injected `DiagnosticLogger`**, called as `log?.(message)`:
  lines in the `AMPHIONLIVE_LOG` file in Pi, Claude Code and DSH, `diagnostic` session-log
  entries in Codex CLI. Terse English, lowercase, no level prefix: `session export failed: …`.
- **A component that shares the log tags its lines**: `[amphionlive:core]` (the orchestrator)
  and `[amphionlive:codex]` (the ChatGPT voice login frontend) in one private `log` method;
  `harness/audio-io/src/sidecar.ts` writes `[amphionlive:audio]` at each call.

### Configuration and constants

- No server addresses, hostnames, IPs or absolute paths in source, except binding to
  loopback (the DSH desktop bridge). The public endpoints a frontend exists to reach are
  named constants in its module.
- A fixed value is a named constant at the top of its module, with a one-line comment on
  what it means or, when measured or tuned, what it guards.
- One configuration mechanism: the AmphionLive config file (`AMPHIONLIVE_CONFIG`,
  `./.amphionlive.json` or `~/.config/amphionlive/config.json`, API keys in the `.env` beside it)
  plus `AMPHIONLIVE_*` variables. A new setting is listed in
  [configuration.md](../reference/configuration.md).

### Files and size

- No line limit (`orchestrator.ts`, the Pi adapter and the controller each pass 1000
  lines). Split a file when a part has its own concern and readers, not for length.
- A long class may group members under one-line dividers (`// ---- Push-to-talk ----`); a
  divider names a group, never a status.
- A file opens with a short comment only when its name does not make its role clear; an
  exported symbol gets a one-line `/** … */` when its name does not say enough.

### Tests

- New logic gets a test where [testing.md](testing.md#where-tests-go) says, with no
  microphone, account, network or GPU.
- A test name is a sentence about behavior:
  `it('closes both transports when startup fails', …)`.
- File kinds, type-check projects and `// @vitest-environment jsdom`:
  [testing.md](testing.md#where-tests-go).

## Rust (the audio sidecar)

The crate `amphionlive-voice` in `harness/audio-io/crate`: edition 2021, `rust-version`
1.82, no `rustfmt.toml` or clippy configuration.

- **Format and lint** with `cargo fmt` and `cargo clippy -- -D warnings`. CI runs only
  `cargo test --locked`; run the other two before a pull request that touches the crate.
- **Errors.** Return `anyhow::Result`; add context with `.context("…")` or
  `.with_context(|| format!(…))`; refuse with `bail!`. Messages start lowercase (except
  names such as `IPC` or `Opus`), have no trailing period and say what failed.
- **A request error never ends the sidecar.** `main.rs` puts it in the response's `error`
  field, formatted `{error:#}` so the whole cause chain reaches TypeScript. An audio-thread
  failure is printed and recorded with `AudioHealth::report_failure`; the next
  `inspectLevels` request returns it as an error.
- **Panics.** `unwrap()` only in tests. `expect("…")` is for an invariant that cannot fail,
  and its message names it: `"input samples can only be consumed by one capture worker"`.
- **stdout is the IPC channel** (length-prefixed JSON), so nothing else writes to it.
  Diagnostics go to stderr with `eprintln!`; status lines carry `[amphionlive:audio]`
  (`main.rs`, `peer.rs`, `audio.rs`), the audio threads' failure lines
  (`input stream error: …`, `capture pipeline stopped: …`) do not. The hosts drop sidecar
  stderr ([development.md](development.md#logs-and-diagnostics)).
- **Tuning values** are named constants at the top of their module, with a one-line
  comment when measured.
- **`PROTOCOL_VERSION`** changes in all four places in one commit
  ([overview.md](../architecture/overview.md#public-surfaces)).
- **Tests** live in a `#[cfg(test)] mod tests` at the bottom of their module, with
  `#[tokio::test]` for async code.

## Python (model serving)

Python is the model server's language (`model_serving/`); the harness has none.

- The server's dependencies are pinned in `model_serving/requirements.txt`, `requirements-nemo.txt`
  and `constraints.txt`; `model_serving/scripts/setup_env.sh` installs them.
- Code that runs on a CPU gets a pytest test in `model_serving/tests/`.
- Python follows its own conventions (snake_case, a module docstring) and the principles
  above.
