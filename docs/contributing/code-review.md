# Code review

What a reviewer checks on an AmphionLive pull request: where a change belongs, which surfaces
need a version bump, and what blocks a merge. The workflow is in
[CONTRIBUTING.md](../../.github/CONTRIBUTING.md), the code rules in [coding-style.md](coding-style.md)
and the checks in [testing.md](testing.md).

## How review works

### The author

- One change per pull request; unrelated fixes, renames and formatting get their own.
- Fill in the template: what changed, why, which hosts, how it was tested, startup impact,
  the docs and feature matrix updated.
- Run the [checks](../../.github/CONTRIBUTING.md#checks-before-a-pull-request) and review your diff
  against the checklist below before asking for review.
- Say how you tested, with host versions and platforms. Keep "verified" (you ran it) apart
  from "expected"; a voice change tested only on fakes says so.
- Answer every comment with a change or a reason; resolve a thread only when the reviewer
  agrees.

### The reviewer

- Read the description, then the tests, then the code; check the claims against the code.
- Go through the checklist; not every section applies to every pull request.
- Mark each comment a block or a nit, say what would resolve a block, and approve once no
  block is open.

### Blocks and nits

A **block** must be fixed before merge:

- CI fails, or a check from the pull request list fails locally.
- New logic has no test where [testing.md](testing.md#where-tests-go) puts it.
- The wrong layer, or a change that belongs nowhere in main ([Layering](#layering)).
- A versioned surface changed without its bump.
- Host startup made more expensive without a stated reason.
- A secret, credential, server address, account name or personal absolute path in the
  diff; user data written readable by others.
- Model behavior or wording that the AmphionLive-1.0 training data does not support.
- A user-visible change without the feature matrix or docs.
- A modified host (DSH, Codex CLI, Claude Code, Pi) instead of its official extension surface.

A **nit** (naming, comment wording, a small simplification, an ordering the linter does
not enforce) is prefixed `nit:`; the author may decline it, and it never holds up an
approval.

## Checklist

### Correctness and tests

- [ ] New logic has a test ([where](testing.md#where-tests-go)); a bug fix has a test that
  fails without it.
- [ ] A contract change in `harness/core/src/types.ts` updates every implementation in the
  same pull request: every adapter for `HarnessAdapter`; every frontend for
  `RealtimeProvider`.
- [ ] A change to the AmphionLive-1.0 contract changes `model_serving/config/` and
  `harness/provider/amphionlive1` together, and `tests/amphionlive1-contract.test.ts` passes.
- [ ] A new host covers every touch point in [hosts.md](../architecture/hosts.md).
- [ ] Every callback a host calls catches its own failures; each `catch` reports, falls back
  or retries, or says in one line why it drops the error.
- [ ] A path that starts voice also stops it: a failed start closes what it opened.
- [ ] Rust changes pass `cargo fmt --check`, `cargo clippy -- -D warnings`, and
  `cargo test` (CI runs `cargo test --locked` on Linux, but not `fmt` or `clippy`).

### Layering

Ask in this order:

| The change is about | It belongs in | Watch for |
| --- | --- | --- |
| Orchestration every host and frontend shares: the task slot, pacing, approvals, typed input, notices | core (`harness/core`) | No host, frontend or UI import; no npm dependencies |
| `/live` behavior shared by Pi, Claude Code and Codex CLI: actions, switches, dialogs, configuration, recording, the say tool | controller (`harness/controller`) | Nothing host-specific; differences go through `HostShell`. DSH gets a feature only when it is ported to its own controller |
| How one voice model is reached, or how it words a notice | the frontend: `harness/provider/codex`, `harness/provider/realtime`, `harness/provider/amphionlive1/src` | Cloud and AmphionLive-1.0 wording rules in [Model-facing behavior](#model-facing-behavior) |
| Translating one host's events or UI | that host's adapter (`harness/hosts/*`) | Text shared by hosts is not copied again; the four copies of `VOICE_AGENT_GUIDANCE` change together ([which](../architecture/voice-interaction.md#what-each-prompt-is-for)) |
| Recording sessions and exporting them | `harness/recording` | Its root loads only on demand (`/live start`, `/live export`); hosts load only its startup-safe subpaths |
| Serving AmphionLive-1.0 | `model_serving/` | Changes to what a session is told change the contract on both sides |
| A standalone research project or integration | `examples/<project>/` | Tests in `examples/<project>/tests/`, no example dependencies in the supported runtime |
| Training data and benchmarks | EmiliaDuplex | Not in this repository |
| Something for one business customer, model-facing behavior the training data lacks, a hosted feature loaded at host startup, or server addresses, credentials or account IDs | nowhere in main | Its own repository or deployment |

Two rules apply to every layer:

- **Second implementation.** A new seam, registry or optional capability names its second
  implementation in the pull request; without one, write the concrete code.
- **No modified hosts.** AmphionLive plugs in only through each host's official extension
  surface (a Pi extension, a Claude Code plugin, a Codex CLI plugin with MCP server, hooks
  and a skill, a DSH profile bundle) and never patches, rebuilds or redistributes a host.

### Public surfaces and versions

A versioned surface changed without a version bump is a block: the sidecar IPC, the
Claude Code mod and host wire, the DSH pet API, the DSH voice remote, the AmphionLive-1.0
frames and delegation contract, the Pi confirmation events, and the Codex CLI MCP tools
with their skill ([overview.md](../architecture/overview.md#public-surfaces) has each
version and rule). Workspace packages are unpublished; tests, not versions, hold their
contracts.

- [ ] A new config key or environment variable is in
  [configuration.md](../reference/configuration.md) with its default.
- [ ] A dataset or export format change updates [datasets.md](../recording/datasets.md).
- [ ] A release version change sets the same version in the four adapters and all three
  platform packages ([releasing.md](releasing.md)).

### Startup cost

- [ ] `pnpm check:startup-imports` passes. A new import in a host entry, the controller or a
  startup-safe subpath is type-only or deferred with `await import()`; a new startup-safe
  helper is a subpath export that imports nothing heavy
  ([coding-style.md](coding-style.md#modules-and-imports)).
- [ ] Nothing loads at host startup to serve a hosted or lab feature.

### Privacy and secrets

- [ ] No tokens, API keys, `auth.json` contents, server addresses, hostnames, IPs, account
  names or personal absolute paths in code, tests, fixtures, docs, logs or the pull request
  text; tests use placeholders. New diagnostics and export fields carry no credentials.
- [ ] A new file holding credentials, transcripts or agent logs is owner-only (`mode:
  0o600`, directories `0o700`), like the `.env` key file, the refreshed Codex `auth.json`
  and the Claude Code, Codex CLI and DSH session logs. Lab recordings and dataset files use
  the default mode.
- [ ] A project-level `.amphionlive.json` cannot set endpoint fields (`baseUrl`,
  `websocketUrl`, `apiKeyEnv`, `authHeader`) unless `AMPHIONLIVE_TRUST_PROJECT_CONFIG=1`
  (`ENDPOINT_FIELDS` in `harness/provider/realtime/src/config.ts`).
- [ ] Nothing opens the microphone unless the user started voice or turned on a switch that
  starts it (the talk key, or agent notices connecting when the agent has something to
  say), and nothing records unless the user turned recording on.

### Model-facing behavior

- [ ] The voice model gets no behavior, tool or wording AmphionLive-1.0's training data lacks; the
  session tools wired up are the trained ones, delegation and memory
  ([decisions.md](../project/decisions.md)).
- [ ] Changes to what AmphionLive-1.0 hears start in the training data. Update the
  [server and harness contracts](../architecture/frontends.md#changing-the-trained-contract)
  together.
- [ ] Cloud instructions change only in `harness/core/src/prompt.ts`, cloud notice wording
  only in `harness/core/src/cloud-notices.ts`.
- [ ] Approval text stays untrusted: the model treats titles and summaries as data, and only
  a whole-utterance `approve` or `deny` answers.
- [ ] Words the model or the user sees are quoted in the pull request, so a reviewer can
  read them as spoken.

### Docs and the feature matrix

- [ ] A [research example](../research/README.md#standalone-research-examples) has a README
  with reproduction steps and captions for visual demos. The
  [root README](../../README.md#research-built-on-amphionlive) links to the example and
  its paper, if available.
- [ ] A feature added, removed or changed in any host updates
  [features.md](../user-guide/features.md) in the same pull request; a host that lacks it
  is marked "No" until ported.
- [ ] The docs for the changed behavior are updated
  ([docs-style.md](docs-style.md#when-a-change-must-update-docs)), and `pnpm docs:check`
  passes.

### Commit hygiene

- [ ] Conventional Commits with the repository's types, one change per commit. The pull
  request title is one too and the description reads as a commit body, because a squash
  merge uses them on `main`.
- [ ] No build output or local files: `dist/`, `lib/`, `npm/*/bin/`, `artifacts/`, `.env`,
  `.amphionlive.json`, `AGENTS.md`, `CLAUDE.md`, `CHANGELOG.md`.
- [ ] No unrelated formatting churn, commented-out code or `TODO` without an issue link; no
  generated-by lines or co-author trailers for tools in commits or the description.
