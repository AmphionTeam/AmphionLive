# Vision

What AmphionLive is, who it is for, what it will not become, and where it is going: the
position design and code reviews start from. The reasons are in the
[decision log](decisions.md), the architecture direction in
[design/voice-platform.md](../design/voice-platform.md), and the code layout in
[architecture/overview.md](../architecture/overview.md).

## What AmphionLive is

AmphionLive is the voice interface between people and agent harnesses. A person talks to a
realtime voice model; AmphionLive carries what they say, with everything the voice holds (the
request, corrections, urgency, timing), to an agent harness, and brings back what the
agent did in a sentence or two. The harness keeps doing the work with its own model, tools
and permissions.

It has two product lines that share one core:

| | Voice Coding | Harness as a Service (HaaS) |
| --- | --- | --- |
| For | Developers who work with a coding agent | Teams and companies that run their own agents |
| What | Talk to the coding agent you already use | Make any agent harness reachable and drivable by voice, as a service |
| Shape | One plugin per host: Pi, Claude Code, Codex CLI and DSH (the DeepSeek Harness desktop app), running on the user's machine | A hosted voice service in front (AmphionLive-1.0 or a cloud voice model, with sign-in) and an executor beside the customer's harness, with AmphionLive's core in between |
| Status | [Published packages](../get-started/install.md) for Pi, Claude Code, Codex CLI and DSH | Prototyped on branches: the hosted AmphionLive-1.0 gateway and mobile web client, and remote delegation; the open voice API is proposed ([design/voice-platform.md](../design/voice-platform.md)) |

## How the two lines relate

- **One interaction core.** Word-for-word hand-off, steering, interrupting and cancelling,
  approvals, pacing what gets spoken and barge-in are the product in both lines. The same
  `Orchestrator` runs inside a host plugin for Voice Coding and inside an executor beside a
  remote harness for HaaS.
- **The same two seams.** `HarnessAdapter` is the harness side: each host adapter is a
  harness integration, and a customer's agent joins the same way. The frontend seam is the
  voice side: cloud voice models for individual users, AmphionLive-1.0 as a service for teams.
- **Voice Coding is the flagship harness and the proving ground.** Coding is the hardest
  harness to drive by voice (long tasks, exact identifiers, approvals, changes of course
  mid-task). Voice Coding sessions recorded with consent provide training data for
  AmphionLive-1.0, the model the hosted service runs.
- **HaaS gives back to Voice Coding**: driving a desktop coding agent from a phone (remote
  delegation), memory that follows the user across sessions and devices, and a voice model
  that needs no ChatGPT account.

## Who it is for

| Audience | What they need | Where they start |
| --- | --- | --- |
| Coding users (Voice Coding) | Voice for the agent they already use, one plugin per host, nothing else in their setup changing | [Install](../get-started/install.md), then [Pi](../get-started/hosts/pi.md), [Claude Code](../get-started/hosts/claude-code.md), [Codex CLI](../get-started/hosts/codex-cli.md) or [DSH](../get-started/hosts/dsh.md) |
| Teams and companies (HaaS) | Their own agent reachable by voice without building a voice stack: sign-in, a voice model, the interaction, an executor next to the agent | [design/voice-platform.md](../design/voice-platform.md) |
| Integrators | A small, tested contract for adding a harness or a voice frontend, and the few public surfaces: the DSH pet API and the voice-session driver | [hosts.md](../architecture/hosts.md), [frontends.md](../architecture/frontends.md), [dsh-pet-api.md](../reference/dsh-pet-api.md) |
| Researchers | Recorded sessions, datasets and exports, the AmphionLive-1.0 frontend, a voice benchmark that drives real sessions | [Recording](../recording/README.md) |

## Neither line may degrade the other

- **Voice Coding stays cheap and local.** Nothing a service needs loads at host startup,
  and a coding user's setup works with no account other than the voice model's.
- **No silent switch to a service.** A coding user's default voice model never becomes a
  shared service unless the user signs in on purpose and `/live status` says so.
- **The core stays harness-agnostic.** A coding-only assumption in a shared contract is
  removed when a second harness needs it; coding wording stays in the coding hosts and the
  cloud instructions.
- **Service operations stay out of `main`.** Server addresses, credentials, deployment and
  operations material live with the service.
- **What users are told matches what is recorded**, on the user's machine and on any
  service.

## What it is not

- **Not an agent framework.** AmphionLive delegates: the harness plans the work and runs the
  tools.
- **Not a published SDK, yet.** The workspace packages are not published; each host's
  package bundles them, and the contracts in `harness/core/src/types.ts` change often with
  no semver promise. HaaS starts as a service and an executor; an SDK waits for a customer
  who needs one.
- **Not a multi-tenant core.** One voice session per process holds the microphone
  (`microphoneLock` in `harness/core/src/host-support.ts`). Sign-in, quotas and many users
  belong to the hosted service, which runs one executor per session.
- **Not a clone of the OpenAI Realtime API.** AmphionLive-1.0's client streams audio and text, and
  the model decides on every 80 ms step whether to speak or yield (`FRAME_MS` in
  `harness/provider/amphionlive1/src/frontend.ts`); the client never asks for a response.

## What it will not do

- **Change the host.** AmphionLive uses each host's public plugin interfaces and never
  patches, rebuilds or redistributes Pi, Claude Code, Codex CLI or DSH; DSH is verified in
  the official desktop client.
- **Start the microphone on its own.** Voice starts on the user's command, key or a switch
  the user turned on (agent notices).
- **Answer a host's own approval dialog where the host keeps it.** Claude Code and Codex
  CLI keep their permission prompts. Voice answers approvals only in Pi and DSH, and only
  with a voice model that supports it (the cloud models); otherwise the host's own dialog
  answers.

## Product and lab

| | Product | Lab |
| --- | --- | --- |
| Packages | `harness/core`, `harness/controller`, `harness/provider/*`, `harness/audio-io`, the host adapters | `harness/recording` (`@amphionlive/recording`) |
| Holds | Everything a coding user runs | `/live record` and `/live export`, datasets and fine-tuning formats, the voice model's log |
| Loads | With the host plugin, kept cheap | On first use, such as `/live start` or `/live export`, through `import()`; only a few pure helper subpaths load earlier |
| Promise | Stable behavior for users of every host | Moves as fast as the research needs; marked "(internal)" in user docs |

The split keeps research-only code out of what every coding user installs and loads
([why](decisions.md#2026-10-24-research-code-moves-to-the-lab-package)). Recorded AmphionLive
sessions become AmphionLive-1.0's training data. Training data and benchmarks live in
EmiliaDuplex; AmphionLive does not start a benchmark from CI or a pull request. Recording
and data governance are in [recording/README.md](../recording/README.md).

## Product principles

- **It stays out of the way.** The agent keeps its model, tools, conversation and other
  plugins; AmphionLive adds a way to talk to it and a short note about the voice session in
  its instructions.
- **It is extensible.** Work goes to the agent, so every tool, skill and plugin in the
  harness, the user's own included, is reachable by voice. A request that is one of the
  host's slash commands runs as that command in Pi, Claude Code and DSH. Letting the voice
  model call the agent's tools directly is a V1 goal.
- **Verbatim hand-off.** The voice model passes the user's own words, never a rewrite;
  typed and pasted text goes as a `[paste #n]` reference. The one cleanup is draft mode, a
  switch the user turns on: a model fixes transcription errors in a draft the user checks
  and sends.
- **One assistant.** The voice model never says it is handing work to a background agent,
  and never claims a change it has not delegated.
- **Code is never read aloud.** The voice says what changed or was found in a sentence or
  two; code, diffs, paths and logs stay on screen.
- **Cheap to load.** A host session that never uses voice pays as little as possible.
  Heavy modules wait for the first `/live start`; the Claude Code host process starts on
  the first `/live`, `/live talk` or say tool call; CI compares every host's startup with
  and without AmphionLive.
- **No model-facing behavior the trained model lacks.** AmphionLive-1.0 gets exactly the tools,
  event wording and pacing in its training data. Update the training data before
  changing the [trained contract](../architecture/frontends.md#changing-the-trained-contract).
  AmphionLive wires up the two tools the data has, `delegate` and `memory`, and adds none. The
  cloud models' instructions in `harness/core/src/prompt.ts` are AmphionLive's own and change
  with those models.

The architecture principles behind these, including no abstraction without a second
implementation, are in [architecture/overview.md](../architecture/overview.md#engineering-principles).

## Direction

| Track | Goal |
| --- | --- |
| Voice Coding V0 (v0.1 to v0.3) | All four hosts in a release: v0.1.0 shipped Pi, DSH and Claude Code, and v0.2.2 added Codex CLI. Reach the robustness of Codex's realtime voice mode, with CI and benchmarks for startup time and turn-taking latency. |
| Voice Coding V1 | Listen to the right person: follow the user's voice, ignore side conversations and background chatter, and handle several speakers and a wake word. Mix screen and image input into the conversation, let the voice model call the agent's tools, and add more speech and voice-model providers. |
| HaaS | Label and version the surfaces a service speaks (the AmphionLive-1.0 frame protocol and the executor protocol), remove the coding-only assumptions from the shared contracts, offer a small local voice API (`say` and a non-destructive `events` stream, with consent per caller), and bring the hosted voice service and remote delegation from branches to a supported offering. |
| Model | Full-Duplex-Coding-Bench as the AmphionLive benchmark, and [AmphionLive-1.0](../../README.md#models) as the released voice model. Each capability is built in engineering first; AmphionLive sessions then provide the data to train it into the model. |

The HaaS phases and open questions are in
[design/voice-platform.md](../design/voice-platform.md). Milestones and issues are on the
roadmap project; this page
changes only when the position changes, with the reason in the
[decision log](decisions.md).
