# Decision log

The decisions that shape AmphionLive, newest first, with why and the evidence. Read this
before reopening a settled question; the position they add up to is in
[vision.md](vision.md), and open proposals in [design/](../design/README.md). Unlike the
rest of the docs, this page is history: it names dates, commits and pull requests on
purpose.

## How to use this log

- Add an entry in the pull request that makes a decision a later contributor might undo or
  argue again: a seam, a public surface, a default, a model-facing rule, a host integration
  route, or a rule about what does not go into the repository.
- An entry has a date, the decision, why, and checkable evidence: pull requests, commits,
  doc or code paths (on `main` unless a commit is given; removed docs as
  `git show <hash>:<path>`).
- The date is the day of the decision where known, else its pull request's merge day
  (UTC), else the commit date.
- Entries are not rewritten: a replaced decision gets a new entry, the old one a
  "Superseded by" line.

## 2026-12-17: DSH gives the agent the request as the user's message and the call as a context row

- **Decision:** In DSH a delegation reaches the coding agent as two messages claimed in the
  same turn: an `amphionlive-voice-context` context row (`form: 'notice'`, folded in the
  chat) with the call transcript, "The next user message is the delegation, based on turn
  N.", the reply-language rule and any earlier paste the request does not name; then the
  user message, which is the request as the voice model worded it, with the pastes it names
  in place and unlabelled (`voiceDelegationParts`, `Submission.pasted`). DSH no longer sends
  "Handle turn N." in place of a request that repeats the user's last turn. When another
  turn could claim the context row first (the agent is busy, or a turn is already queued),
  it falls back to the one-message prompt with the shorthand. Pi, Claude Code, Codex CLI
  and the hosted worker (`formatHostedVoiceDelegation`) keep the one-message prompt.
- **Why:** DSH shows the user message as the user's bubble, so the chat read "Handle turn
  3." or the transcript template and "Pasted text #1:" labels instead of what the person
  asked. The shorthand only saved repeating one turn; the context row keeps the pointer
  ("based on turn N") without hiding the request, and the transcript stays visible to the
  model but folded for the person. The cost is that the request text also appears once in
  the quoted transcript, and the split depends on both messages landing in one turn, which
  is why it is skipped when another turn is queued.
- **Evidence:** #180; `voiceDelegationParts` in `harness/core/src/voice-delegation.ts`,
  `queueFollowup` in `harness/hosts/dsh/src/adapter.ts`; `tests/voice-delegation.test.ts`,
  `tests/adapter-dsh.test.ts`.

## 2026-12-05: A short `/live` list, and hints that say how to mute and hang up

- **Decision:** Completion and the usage line offer only `talk`, `mute`, `unmute`, `setup`,
  `devices`, `config`, `login` and `logout`, plus the lab's `record`, `export` and `mode`;
  the other forms (`start`, `stop`, `toggle`, `status`, `voice`, each switch with `on` or
  `off`, `qa`, `delegation`) still run. The status line says how to mute while the
  microphone is open and how to unmute while it is muted, and the first start a person
  makes in a session says how to mute, hang up and change settings, naming a host's
  shortcuts (`ActionShell.keys`) where it binds them. Codex CLI keeps its full action list
  in the model-facing tool description.
- **Why:** Completion offered 34 entries, many of them the same action twice or a switch
  `/live setup` already holds, while nothing on screen told a person how to mute, unmute
  or hang up once voice was on.
- **Evidence:** #86 (`b258852`); `liveActions` in `harness/controller/src/actions.ts`;
  `tests/live-actions.test.ts`, `tests/live-start-hint.test.ts`, `tests/locale.test.ts`.

## 2026-12-05: Claude Code shows AmphionLive's status line above the prompt

- **Decision:** The Claude Code mod draws AmphionLive's status line in the `AbovePrompt`
  band, just above the input box, instead of appending it to the prompt footer; a survey
  that holds the band takes precedence.
- **Why:** At the end of the footer, after Claude Code's own items, the state was easy to
  miss; above the prompt it sits with the conversation, as the project lead asked.
- **Evidence:** #85 (`82584d6`); the `AbovePrompt` hook in
  `harness/hosts/claude-code/plugin/hooks/register.tsx`;
  `harness/hosts/claude-code/plugin/tests/amphionlive.test.ts`.

## 2026-12-05: A delegation carries only the voice turns the agent has not seen

- **Decision:** The orchestrator remembers the text each voice turn had when a delegation
  carried it; a later delegation carries only turns no earlier one carried, or whose text
  changed since (a partial that settled), at most the last 12. The first delegation of a
  call still carries up to 12 turns. The hosted worker's `formatHostedVoiceDelegation`
  is unchanged.
- **Why:** Every delegation repeated the last 12 turns, so the coding agent read the same
  conversation again in each prompt; the agent's own history already holds what earlier
  delegations carried.
- **Evidence:** #85 (`462f498`); `delegatedTurns` in `harness/core/src/orchestrator.ts`;
  `tests/amphionlive1-contract.test.ts`.

## 2026-11-27: One interface language setting for every host, English and Chinese

- **Decision:** Every interface people see offers English and Simplified Chinese, chosen by
  one rule: `AMPHIONLIVE_LANGUAGE`, else the user config's `language`, else the system locale,
  else English. The browser client adds a header switch kept in the browser. Text a model
  reads, logs and saved history stay English.
- **Why:** The browser client and the DSH pet were Chinese only and `/live` English only, so
  every user met a language they might not read; model-facing text is fixed by the trained
  contract and is not interface text.
- **Evidence:** [interface-language.md](../design/interface-language.md),
  `harness/core/src/locale.ts`, `tests/locale.test.ts`.

## 2026-11-06: The Amphion distribution is developed apart from `main`

- **Decision:** The separate Amphion distribution (a hosted gateway with
  its deployment material, a remote executor in `packages/enterprise`, and extension
  points), does not merge back into `main`. `main` adds no seam, plan step or exit
  criterion for it; a fix found there comes to `main` as its own pull request.
- **Why:** The project lead set it apart. It had grown to 102 commits and 289 files past
  `main`, editing the controller, the frontend configuration, the audio crate and core
  types, so the plan to keep it an add-on to `main` no longer described it.
- **Evidence:** `git rev-list --left-right --count origin/main...origin/amphion-liveCode`
  (7 and 102 on 2026-11-06); [design/voice-platform.md](../design/voice-platform.md), whose
  Phase 5 ("the distribution branch only adds code") this drops.

## 2026-11-05: Two product lines, Voice Coding and Harness as a Service

- **Decision:** AmphionLive is built and shipped as two product lines that share one core,
  Voice Coding and Harness as a Service (HaaS) ([vision.md](vision.md)); neither may
  degrade the other, and the product keeps the name AmphionLive for now.
- **Why:** Both run the same `Orchestrator` over the same two seams and feed each other; a
  "coding first" ranking would have kept HaaS on branches indefinitely.
- **Evidence:** [design/voice-platform.md](../design/voice-platform.md); the hosted gateway
  and remote executor in the separate Amphion distribution; remote delegation #64; open voice API #67.

## 2026-11-05: AmphionLive keeps the saved memories itself, for every host

- **Decision:** The saved memories live in one user-editable file AmphionLive owns,
  `memories.json` beside the user's config file, which both controllers (the shared one
  and DSH's) pass as `OrchestratorOptions.memory`; a frontend with a memory tool edits it by
  exact text, as trained, with no receipt to the model and a notice to the user.
- **Why:** No host implemented the `HarnessAdapter.memory` port, so trained `memory` calls
  were dropped and the list was always empty; a store in core works in every host.
- **Evidence:** #81 (`ece5bf7`); `harness/core/src/memories.ts`; `OrchestratorOptions.memory`
  in `harness/core/src/orchestrator.ts`. Supersedes the optional `HarnessAdapter.memory`
  port added in #53.

## 2026-11-05: Retire the MiniCPM-o frontend

- **Decision:** The `vllm-duplex` frontend (AmphionLive-V1 on MiniCPM-o) and its unit
  protocol, `<tool_call>` parsing, window settings and prompt builder are removed, so
  `vllm-duplex` is no longer a valid `frontend.provider`. The remaining frontend kept the
  wording, delegate kinds, memory tool and pacing of the `livecode_v1` training protocol.
- **Why:** The team focused training on the model later released as AmphionLive-1.0 (#81).
  Removing the MiniCPM-o integration kept the shared code in one place.
- **Evidence:** #81 (`ece5bf7`); `harness/provider/amphionlive1/src/contract.ts` and its
  [contract tests](../architecture/frontends.md#changing-the-trained-contract).

## 2026-11-04: Wire up only what the training data has: `delegate` and `memory`

- **Decision:** The voice model is connected to the tools its training data has, `delegate`
  (task, interrupt, cancel) and `memory` (add, remove), with no added tool, store or
  behavior; the proposed `livecode_note` session tool is dropped.
- **Why:** `livecode_note` is in no training data while `memory` was not connected at all
  (see the 2026-11-05 entry), and the model learned behavior from data, not rules; changes
  to model-facing behavior start in the training data.
- **Evidence:** #79 (closed unmerged for that reason; branch `docs/livecode-note-tool` keeps
  the generic session-tool plumbing); #81 ("only connects what the training data already
  has"); `DELEGATE_KINDS`, `MEMORY_OPS` in `harness/provider/amphionlive1/src/contract.ts`.

## 2026-11-04: The Codex CLI plugin carries only its Codex manifest

- **Decision:** The plugin ships `.codex-plugin/plugin.json`, which `amphionlive-codex install`
  finds it by, and no vendor-neutral root `plugin.json`, which `tests/adapter-codex.test.ts`
  and `pnpm package:check` reject; `plugin/.mcp.json` lists the MCP server's variables in
  `env_vars` ([configuration.md](../reference/configuration.md#codex-cli-passes-only-listed-variables)).
- **Why:** With a root `plugin.json`, Codex CLI 0.165.0 and 0.166.0 ignore the manifest's
  hooks, so none of AmphionLive's seven ran; Codex CLI also filters MCP servers' environment,
  so a custom `CODEX_HOME` split the hook context from the server.
- **Evidence:** #69 (`96ab70c`); #68 found it while measuring Codex CLI startup.

## 2026-11-04: Measure every host's startup in CI

- **Decision:** CI compares launch to first model request with and without AmphionLive for Pi,
  Claude Code and Codex CLI, and DSH's launch to a usable web UI, on pinned host versions
  (the startup comparisons, not carried into AmphionLive); overhead is
  report-only unless a manual run sets `max_overhead_ms`, and since #69 the Codex CLI job
  fails when Codex CLI does not discover every AmphionLive hook.
- **Why:** AmphionLive must not slow its host's startup (#24) and only DSH had a measurement;
  the Codex CLI comparison is what showed its hooks never loaded.
- **Evidence:** #68 (`d884b4f`); `.github/workflows/host-startup.yml`,
  `scripts/host-startup-benchmark.mjs`; `.github/workflows/dsh-startup.yml` (`005bc5d`).

## 2026-10-28: Codex CLI through its official plugin interfaces, with Codex unmodified

- **Decision:** AmphionLive reaches Codex CLI only as an official plugin (MCP tools, lifecycle
  hooks, a `live` skill) installed with Codex CLI's marketplace and plugin commands, with no
  Codex executable, source patch or replacement launcher; Codex CLI keeps the coding
  conversation, its tools and approval dialogs ([features.md](../user-guide/features.md)).
- **Why:** An earlier prototype shipped a modified Codex CLI for native terminal parity,
  making host extension permission the distribution contract; public plugin APIs keep
  AmphionLive installable into the user's Codex CLI and consistent with the other hosts.
- **Evidence:** #65 (`332e801`); `git show ece5bf7:docs/topics/codex-cli-adapter/progress.md`
  ("Issues and capability boundaries"); `harness/hosts/codex-cli/src/host.ts` (tools);
  `answerApproval` in `harness/hosts/codex-cli/src/adapter.ts`.

## 2026-10-25: Draft mode is an opt-in switch, with no talk-key binding

- **Decision:** With `switches.draft` on (off by default; Pi and Claude Code), a spoken
  request goes to the host's composer, one model completion outside the agent loop fixes
  transcription errors, the user's edits win, and **Enter** sends it. The configurable
  talk-key binding the same pull request first carried was reverted: push-to-talk stays
  **F8** or `AMPHIONLIVE_PTT_KEY`.
- **Why:** A misheard coding request costs an agent turn and another to undo it, and a
  switch keeps the default flow; DSH, and later Codex CLI (#65), expose neither the
  composer nor a one-shot model call to plugins.
- **Evidence:** #63 (`8fc9ce6`); `harness/core/src/draft.ts`.

## 2026-10-24: Research code moves to the lab package

- **Decision:** Recording and dataset building, the export and fine-tuning formats, the
  voice model's log and the experimental full-duplex frontends live in `harness/recording`
  (`@amphionlive/recording`). Product packages reach its index and frontends only through
  `import()`, apart from its [pure helper subpaths](../architecture/overview.md#packages);
  `provider-realtime` registers only the cloud frontend, and the lab its own when loaded.
- **Why:** The plugins, and so every install, carried as much research code as product
  code; a separate package bundles as its own chunk and could be published apart.
- **Evidence:** #62 (`891e184`); `scripts/startup-import-check.mjs` (deferred packages and the
  allowed pure subpaths).

## 2026-10-24: One `/live` controller for the terminal hosts; DSH keeps its own

- **Decision:** `harness/controller` (`@amphionlive/controller`) holds what each host's
  `/live` had copied (switches and where they are remembered, voice on and off,
  push-to-talk, agent notices, devices, frontend configuration, recording), and a host
  plugs in its adapter and a `HostShell`. It served Pi and Claude Code, then Codex CLI
  (#65); DSH keeps an agent-scoped controller and shares only the diagnostics and transport
  factories.
- **Why:** Pi and Claude Code carried the same controller twice (37 methods in common) and
  had started to drift; DSH's generation-cancelled starts, talk tokens and desktop pet have
  no counterpart in the terminal hosts.
- **Evidence:** #62 (`a8c9163`); `HostShell` in `harness/controller/src/controller.ts`;
  `harness/hosts/dsh/src/controller.ts`.

## 2026-10-24: The Claude Code host starts on demand

- **Decision:** The Claude Code mod no longer spawns a Node host per session: the host
  starts with the first `/live`, `/live talk` or say tool call, or with the session when
  remembered agent notices left an autostart file, and its `events` switch says when to
  relay the agent's turns, tools and drafts (mod protocol version 2).
- **Why:** A session that never uses voice should not pay for a second process or stream
  every turn to it.
- **Evidence:** #62 (`b9170f8`); `harness/hosts/claude-code/plugin/hooks/protocol.ts`.

## 2026-10-22: Release host packages to GitHub Packages with the shared code bundled

- **Decision:** Each host ships as one package under `@amphionteam`, plus one sidecar
  package per platform, with the unpublished workspace packages bundled in by
  `scripts/stage-release.mjs` (dynamic imports kept as separate chunks); GitHub Packages
  serves them to people with repository access, not the public npm registry. Package names
  and what has shipped: [releasing.md](../contributing/releasing.md).
- **Why:** Users install a host plugin without a clone or a Rust toolchain, while the
  internal contracts stay free to change.
- **Evidence:** #60 (`4e6f741`); tag `v0.1.0` (`552953d`); `.github/workflows/release.yml`.

## 2026-10-22: Claude Code keeps its own permission dialog

- **Decision:** Voice does not answer Claude Code permission prompts; Claude Code's own
  dialog does. The same rule later applied to Codex CLI.
- **Why:** In review, a voice approval held by the mod blocked every later mod event for up
  to 120 s; hosts that own their approval UI keep it.
- **Evidence:** #59 (`02a916a`, "Review fixes"); `answerApproval` in
  `harness/hosts/claude-code/src/adapter.ts` and `harness/hosts/codex-cli/src/adapter.ts`.

## 2026-10-21: The voice benchmark lives in its own repository

- **Decision:** The voice benchmark moved to its own repository, now
  Full-Duplex-Coding-Bench (a private repository),
  which picks the AmphionLive commit to measure and is never started from AmphionLive's CI or
  pull requests; `tools/lib/voice-session.mjs` stays as its driver, with additive-only
  exports.
- **Why:** It built the Rust sidecar and drove a small self-hosted runner into swap until it
  hung (#54), and real runs spend account usage; benchmark design and turn-taking
  measurement continue in its repository.
- **Evidence:** #54 (`6b5a77c`); #56 (`699f26e`); #57; header of `tools/lib/voice-session.mjs`.

## 2026-10-19: Agent notices keep voice connected; connecting on demand is opt-in

- **Decision:** `/live notify on` connects voice in push-to-talk and keeps it connected, so
  the agent is heard within a second or two; the opt-in "Connect only when needed"
  (`switches.ondemand`) connects when the agent has something to say and disconnects after
  30 s of quiet (`ON_DEMAND_IDLE_MS` in `harness/controller/src/controller.ts`).
- **Why:** Codex's own voice host keeps its realtime session open, sending silence while
  muted rather than reconnecting; a fresh connect took about 3.5 s.
- **Evidence:** `98623e2`; `fdefdbe` (the earlier on-demand default it replaced).

## 2026-10-18: DSH has one desktop presentation and a public pet API

- **Decision:** In DSH, AmphionLive shows one native desktop companion, an independent pet
  with a speech bubble and a floating voice window, and nothing in the DSH web page;
  third-party pets use the framework-free `amphionlive-dsh/pet-api` (`PET_API_VERSION = 1`:
  start, owned stop, talk mode, a state stream), not a tray or companion surface. DSH is
  never modified and is verified in the official desktop client.
- **Why:** The web and native pets showed one session twice with different state (the
  native helper ignored the embedded client's mode switch), a tray added unneeded controls,
  and an in-page pet hides when DSH is minimized while the native one stays; a versioned
  API lets an existing pet keep its own presentation.
- **Evidence:** `e998cf8`; `034c6d5`; `577b66f` (the ignored mode switch);
  `git show ece5bf7:docs/topics/dsh-external-pet/progress.md` ("Goal and decision");
  `git show ece5bf7:docs/topics/dsh-desktop-voice/progress.md`; `harness/hosts/dsh/src/pet-api.ts`.

## 2026-10-18: One seam for hosts and one for voice frontends

- **Decision:** The orchestrator emits `FrontendNotice` values instead of text, which each
  frontend words through `RealtimeProvider.deliver` (cloud wording in `cloud-notices.ts`),
  and a [`FrontendProtocol`](../architecture/frontends.md#frontendprotocol) declares what
  else differs. `TaskReporter` and
  `startLiveSession` replace per-host copies of progress reporting and startup,
  `HarnessAdapter.submit` takes one `Submission`, and `tests/harness-contract.test.ts` runs
  the same task semantics against every adapter.
- **Why:** The host and the voice frontend are what varies; each adapter copied progress
  logic and startup, and core worded every message for the cloud models, so a trained
  frontend or another host meant another copy.
- **Evidence:** #53 (`4d57880`); `harness/core/src/types.ts`; `tests/harness-contract.test.ts`.

## 2026-10-16: The voice frontend comes from the configuration

- **Decision:** A `frontend` section in the AmphionLive config chooses the voice frontend and
  its wire protocol (OpenAI, Azure or Qwen realtime), the ChatGPT voice login staying the
  default, and the audio engine gains a raw PCM transport for WebSocket frontends. An API
  key goes in a `.env` beside the config, never the JSON, and a project's `.amphionlive.json`
  cannot set the [endpoint fields](../reference/configuration.md#what-a-project-file-may-not-set)
  unless the user sets `AMPHIONLIVE_TRUST_PROJECT_CONFIG=1`.
- **Why:** The Codex realtime endpoint is private and may change, so the voice model must be
  replaceable; a cloned repository must not choose where the user's key is sent.
- **Evidence:** #50 (`261d174`); `83d8554`; `harness/provider/realtime/src/config.ts`
  (`ENDPOINT_FIELDS`, `projectConfigTrusted`).

## 2026-10-11: The voice stack loads on the first `/live start`

- **Decision:** The Pi extension imports the audio engine, the Codex provider and the
  orchestrator on first use, not when Pi loads it; `pnpm check:startup-imports` runs in CI
  and fails when the built extension pulls in a deferred package at startup.
- **Why:** On a WSL checkout on a Windows drive, AmphionLive's share of Pi startup fell from
  about 8.1 s to 0.7 s, with about 0.1 s on the first `/live start`; the check caught a
  top-level import that loaded a second copy of Pi.
- **Evidence:** #17 (`761cdce`, `67bda6d`, `d0174a8`); `scripts/startup-import-check.mjs`.

## 2026-10-10: Plans live on the roadmap project, history in commits

- **Decision:** Planning moved from `docs/ROADMAP.md` to the GitHub
  roadmap project, the docs
  describe the current state, and shipped changes live in the commit history; on
  2026-10-14 agent instructions and the changelog followed, local to each checkout and out
  of version control.
- **Why:** The in-repository roadmap and progress log fell behind the code (one commit had
  to bring the README and the progress log back in line); agent instructions and the
  changelog guide local agents and release notes, not the published source.
- **Evidence:** `4c36d68`; `cf25dea`; `.gitignore` (`AGENTS.md`, `CLAUDE.md`, `CHANGELOG.md`).

## 2026-10-09: A single task slot and whole-utterance control words

- **Decision:** The design review replaced the keyword `DelegationRouter` with the voice
  model's own delegations: one steers the running task or starts one when idle, and only a
  delegation that is exactly `cancel`, `approve` or `deny` is a control word. Progress is
  batched as commentary every 200 ms instead of streamed token by token; core holds one
  `task` slot and keeps the [invariants](../architecture/voice-interaction.md#invariants)
  (one spoken result per task, serial delegations, one context budget), and ends the
  session on transport or audio failure. The non-functional Codex voice-host fallback was
  removed.
- **Why:** The router misread ordinary sentences ("Stop using tabs" cancelled the task) and
  queued requests that never ran; token fragments made the voice model speak
  half-sentences; task state was stored four times; old tasks' output leaked into new
  delegations; a dead session looked alive.
- **Evidence:** `9f42b45`; `18d4510`; `git show 18d4510:docs/ROADMAP.md` (section 2.4); the
  [state machine](../architecture/overview.md#state-machine).

## 2026-10-09: Own the thin realtime protocol and keep the frontend replaceable

- **Decision:** AmphionLive implements the realtime wire protocol itself rather than depending
  on another plugin, and everything above `RealtimeProvider` stays independent of any one
  voice model.
- **Why:** The protocol is small (8 server and 5 client event types in
  `harness/provider/codex/src/provider.ts`) while the interaction state machine is the hard
  part and belongs in a host-independent core; the Codex realtime endpoint is private,
  reached by imitating Codex Desktop's requests, and may change or require attestation.
- **Evidence:** `git show 18d4510:docs/ROADMAP.md` (sections 1.2 and 1.5);
  `harness/core/src/types.ts` (`RealtimeProvider`).

## 2026-10-09: The audio engine is a Rust sidecar built from published crates

- **Decision:** `harness/audio-io` is a small Rust process, AmphionLive's glue over
  published crates (device I/O, echo cancellation, resampling, Opus, WebRTC), driven over
  stdio with length-prefixed JSON frames and shipped as one prebuilt binary package per
  platform: a separate process, not a Node native module, that does not depend on core.
- **Why:** Codex's voice host (432 MB unpacked per platform at the time, a private protocol
  that changes with Codex) and `@oh-my-pi/pi-natives` (383 MB, no echo cancellation) were
  too heavy, and copying Codex's or another plugin's audio source was ruled out; a separate
  process isolates native crashes from the host and works with any host.
- **Evidence:** `git show 18d4510:docs/ROADMAP.md` (section 1.6); `2e5208a`; `9f42b45`
  (removed `CodexVoiceHostEngine`); `harness/audio-io/crate/`.
