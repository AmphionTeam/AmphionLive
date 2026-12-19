# Contributing to AmphionLive

How to get a change into AmphionLive; the linked pages hold the details. For scope, read
[vision.md](../docs/project/vision.md); for the code, [overview.md](../docs/architecture/overview.md);
for research, [docs/research](../docs/research/README.md).

## Set up a checkout

Follow [from-source.md](../docs/get-started/from-source.md); for the tests alone, `pnpm install`
is enough, since the tests need no build, host, account, microphone or GPU. The model's tests
need a Python with CPU torch ([testing.md](../docs/contributing/testing.md#checks)). The day-to-day loop
is in [development.md](../docs/contributing/development.md).

## Workflow

1. **Start from an issue** (the issue forms). A change to a seam, a public surface,
   model-facing behavior or behavior across hosts first needs an accepted
   [design doc](../docs/design/README.md).
2. **Branch from `main`**, one per change: `<type>/<topic>`, such as
   `fix/codex-plugin-hooks` or `feat/memory-store`.
3. **Commit one change per commit** as a
   [Conventional Commit](https://www.conventionalcommits.org/), `<type>(<scope>): <summary>`.
   Types: `feat`, `fix`, `perf`, `refactor`, `docs`, `test`, `ci`, `chore`, `style`.
   Optional scopes name the package, host or model part: `core`, `controller`, `recording`,
   `audio-io`, `provider-codex`, `provider-realtime`, `provider-amphionlive1`, `pi`,
   `claude`, `codex`, `dsh`, `web`, `desktop`, `model`, `serve`, `conversation`.
4. **Note each user-visible change** in a local `CHANGELOG.md` (it is in `.gitignore`).
5. **Open a pull request** against `main` with the template filled in. Merge commits are
   disabled; a squash merge makes the title the commit subject on `main` and the
   description its body, so title it as a Conventional Commit and delete the template's
   comments. A rebase merge keeps each commit.
6. **Pass CI**: lint, build, tests, typecheck and the startup-import check on Node.js 22
   and 24, the model's tests, the docs check, Claude Code plugin validation/tests, and the
   Rust sidecar tests ([what CI runs](../docs/contributing/testing.md#what-ci-runs)).
7. **Get a review** ([code-review.md](../docs/contributing/code-review.md)): each comment is a
   block or a nit, and the change merges once no block is open.

Releases are `v<version>` tags on `main` ([releasing.md](../docs/contributing/releasing.md)).
Benchmarks and training data live in EmiliaDuplex, never in CI or a pull request here.

## Checks before a pull request

```bash
pnpm build
pnpm typecheck
pnpm lint
pnpm test
pnpm check:startup-imports
pnpm docs:check
python -m pytest model_serving/tests   # in the model's environment, or any Python with CPU torch
```

`pnpm check:startup-imports` uses the built packages, so run `pnpm build` first
([what CI does not check](../docs/contributing/testing.md#what-ci-does-not-check)). Also run:

| When you change | Also run |
| --- | --- |
| The Rust crate in `harness/audio-io/crate` | `cargo fmt --check`, `cargo clippy -- -D warnings`, `cargo test` in that directory; then `pnpm audio:package` |
| The Claude Code mod in `harness/hosts/claude-code/plugin` | `claude plugin test harness/hosts/claude-code/plugin` |
| Packaging, dependencies or anything a published package loads | `pnpm package:check` |
| The model server's engine or serving path | A real call against a GPU server with the checkpoint you target ([model_serving/README.md](../model_serving/README.md)) |
| Anything the user hears or sees | A real voice session in each host you touched |

## What a pull request includes

- **Tests** for new logic, where [testing.md](../docs/contributing/testing.md#where-tests-go)
  says; a bug fix adds a test that fails without it.
- **[Standalone research examples](../docs/research/README.md#standalone-research-examples)**
  keep dependencies optional and tests in `examples/<project>/tests/`. Add a short entry
  to the [root README](../README.md#research-built-on-amphionlive) linking to the example
  and, if available, the paper.
- **Both halves of the AmphionLive-1.0 contract** when it changes: `model_serving/config/` and
  `harness/provider/amphionlive1` in the same pull request.
- **The touch points for a new host** in [hosts.md](../docs/architecture/hosts.md).
- **The feature matrix**: a feature added, removed or changed in any host updates
  [features.md](../docs/user-guide/features.md); a host without it says "No" until ported.
- **Docs** for the changed behavior ([docs-style.md](../docs/contributing/docs-style.md)).
- **A version bump** for a changed
  [versioned surface](../docs/contributing/code-review.md#public-surfaces-and-versions).
- **Nothing private or local**: no secrets, server addresses, personal paths, build output,
  `.env`, `.amphionlive.json`, `AGENTS.md`, `CLAUDE.md` or `CHANGELOG.md`.

## Where a change belongs

| The change is about | It goes in |
| --- | --- |
| Orchestration every host and frontend shares: the task slot, pacing, approvals, typed input, notices | core, `harness/core` |
| `/live` behavior shared by Pi, Claude Code and Codex CLI | controller, `harness/controller` |
| How one voice model is reached or how it words a notice | its frontend, `harness/provider/*`; cloud instructions in `harness/core/src/prompt.ts`; AmphionLive-1.0 wording in its trained contract first |
| Translating one host's events or UI | that host's adapter, `harness/hosts/*` |
| Recording sessions and exporting them | `harness/recording` |
| Serving AmphionLive-1.0: the engine, batching, long calls, server-side conversation handling | `model_serving/` |
| A standalone research project or integration built on AmphionLive | `examples/<project>/` |
| Training data and benchmarks | EmiliaDuplex, not this repository |
| Code for one business customer, model behavior AmphionLive-1.0 was not trained on, hosted features loaded at startup, server addresses or credentials | nowhere in main |

A new seam or optional capability names its second implementation, and the harness never
modifies a host itself ([layering rules](../docs/contributing/code-review.md#layering)).

## Contributor docs

| Page | Covers |
| --- | --- |
| [development.md](../docs/contributing/development.md) | Layout, building, loading a checkout into each host, logs, one test, toolchain versions |
| [coding-style.md](../docs/contributing/coding-style.md) | TypeScript, Rust and Python rules |
| [testing.md](../docs/contributing/testing.md) | Every check, writing tests, what CI does not check |
| [code-review.md](../docs/contributing/code-review.md) | The review checklist, layering, public surfaces, blocks and nits |
| [docs-style.md](../docs/contributing/docs-style.md) | How docs are written and which docs a change updates |
| [releasing.md](../docs/contributing/releasing.md) | The published packages, the package check, publishing |
| [overview.md](../docs/architecture/overview.md) | The architecture, starting point for every layer |
| [decisions.md](../docs/project/decisions.md) | Decisions already made, and why |
