# Recording

Recording voice sessions and exporting them as data (`harness/recording`), for research
rather than for the person talking to their coding agent. Its formats follow what the
models train on, so they change with the research; they are not a stable interface.

File formats and per-host commands are in [datasets.md](datasets.md). How a frontend talks
to AmphionLive-1.0 is in [architecture/frontends.md](../architecture/frontends.md); generators
of synthetic sessions and the benchmarks live with the training data in EmiliaDuplex.

## What it is

`harness/recording` (`@amphionlive/recording`) is a workspace package, not published on its
own: the release build bundles it into each host plugin as separate chunks that load only
when needed.

| Kept apart for | Because |
| --- | --- |
| Cost | Recording and FLAC encoding are heavy; a host that never uses them must not pay for them at startup |
| Scope | Dataset and fine-tuning formats follow what the models train on, not what a user needs; product code (`core`, the `controller`) stays free of them |
| Stability | Its formats and commands change with the research; at startup product code may load only four narrow subpaths ([Boundary rules](#boundary-rules)) |

### When it loads

| Moment | What loads |
| --- | --- |
| Host startup | At most the pure subpaths `@amphionlive/recording/voice-log`, `/export-format`, `/live-recording` and `/delegation-tracker`. They load only Node built-ins, each other, the AmphionLive-1.0 contract constants (`@amphionlive/provider-amphionlive1/contract`) and `@amphionlive/core/user-input`, and do no I/O when loaded |
| `/live export` | The host's export writer, which uses `@amphionlive/recording/export-format` |
| End of a recorded session | The package root: dataset builders and the FLAC writers |

### What it holds

| Part | Files | What it does |
| --- | --- | --- |
| Voice log | `src/voice-log.ts` | `withVoiceLog` wraps the frontend of every voice session, recorded or not, and hands each item (session setup, both sides' speech, delegations, memory calls, context) to the host's session log; `/live export` reads it back |
| Recording | `src/live-recording.ts`, `src/delegation-tracker.ts` | Collects transcripts, playback spans, delegations, tool calls and notices on the recording's clock while the sidecar records both audio tracks |
| Datasets | `src/dataset.ts`, `src/live-dataset.ts`, `src/writer.ts` | Builds `sessions.jsonl` records, splices the tracks and encodes 16 kHz FLAC through the sidecar |
| Exports and fine-tuning formats | `src/export-format.ts` | The session export type (`AmphionLiveExport`) and the pure builders for the voice and agent training formats; each host's writer is its adapter's `export.ts` |

## Boundary rules

1. **Hosts import only the pure subpaths at startup.** The four in
   [When it loads](#when-it-loads) are the only recording imports allowed while a host
   loads. `scripts/startup-import-check.mjs` lists them, and `pnpm check:startup-imports`
   (in CI) fails when loading the Pi extension or the Codex CLI adapter pulls in any other
   part. Keep those modules free of I/O at load and of heavy imports.
2. **Host-specific code stays in the adapters.** Each adapter owns its recorder
   (`harness/hosts/*/src/recording.ts`) and export writer (`export.ts`); this package holds
   only host-neutral formats and builders.
3. **The trained contract is changed on both sides together.** The export describes memory
   calls with the AmphionLive-1.0 contract, which changes as
   [Changing the trained contract](../architecture/frontends.md#changing-the-trained-contract)
   describes. Wire up only what the training data has (the `delegate` and `memory` tools;
   [why](../project/decisions.md#2026-11-04-wire-up-only-what-the-training-data-has-delegate-and-memory)).
4. **A format change updates its doc.** A new `sessions.jsonl` field goes into
   `DatasetEvent` or `DatasetSession` (`harness/recording/src/dataset.ts`) and
   [datasets.md](datasets.md); a new host name goes into `HarnessName` (`dataset.ts`).
5. **Research actions stay marked.** `record`, `export`, `mode`, `qa` and `delegation` carry
   `lab: true` in `harness/controller/src/actions.ts`; `/live` usage lists them after the
   product actions, and user docs mark them "(internal)".

## Data governance

A recording is personal data: a person's voice, whatever else the microphone heard, and the
coding agent's view of a codebase. Treat every recording, export and session log as
confidential.

### What a recording contains

`/live record on` writes, for each later voice session, a dataset, a session export with
full-length audio and fine-tuning samples, and raw tracks until they are written up
([files](datasets.md#directory-layout),
[directories](../reference/configuration.md#where-amphionlive-stores-data)). Together they hold:

| Data | What it includes |
| --- | --- |
| Microphone audio | Anything the microphone picked up while open, other people in the room included |
| The voice model's side | Its audio as the speaker played it, transcripts of both sides, its instructions, initial context and saved memories |
| The coding agent's conversation | System prompt and tools, the user's messages with pasted text and images, reasoning, and every tool call and result: file contents, command output and anything secret the agent read. In Pi, Claude Code and DSH, also the session's earlier conversation |
| Metadata | Working directories, session ids, model names and timestamps |

What each track holds and what each host keeps are in [datasets.md](datasets.md).

### What every voice session keeps

Recording or not, every voice session writes its voice log (text, no audio) to the host's
session log, and `/live export` turns it into export files. The paths are in
[configuration.md](../reference/configuration.md#where-amphionlive-stores-data).

| Host | Where the voice log goes |
| --- | --- |
| Pi | `amphionlive-voice`, `livecode-agent-setup`, `livecode-mark` and `livecode-exchange` entries in Pi's own session file |
| Claude Code | AmphionLive's `<session-id>.jsonl`, created on first voice use; the agent's system prompt and tools are added whenever they change |
| Codex CLI | AmphionLive's `<thread-id>.jsonl`. At every Codex CLI session start, voice or not, the SessionStart hook also writes its input to `plugin/context/<session-id>.json`, and nothing deletes it |
| DSH | The conversation's own event log, through the log-only `/live-export-log` command. Once a conversation has used AmphionLive, every later model request of its agent is captured with its full input (system prompt, messages, tools) whenever the plugin is loaded, recording or not |

### Consent and who may record

- Recording is for the AmphionLive team's research. Record only yourself, or people who agreed
  beforehand and know what the files above contain.
- AmphionLive asks nobody for consent. Only the person at the host sees the recording switch
  and the notices when a recorded session starts and ends. Tell anyone within range of the
  microphone.
- Do not record work on code or data you may not share: the agent side of an export carries
  file contents and command output.
- Recording changes nothing about what leaves the machine: the audio goes to the frontend's
  service in every session ([voice.md](../user-guide/voice.md#what-is-sent-where)). Whether a
  AmphionLive-1.0 server keeps audio is up to its operators; AmphionLive cannot see it.

### File permissions

AmphionLive makes some files owner-only and leaves the rest to the process umask; with the
common umask `022` those are `0644`, readable by other local users.

| Host | Owner-only | Left to the umask |
| --- | --- | --- |
| Pi | Nothing | Recordings and exports |
| Claude Code | The session log (`0600`) | Recordings and exports |
| Codex CLI | Session log (`0600`, directory `0700`), hook context, export JSON and JSONL, including a recording's (`0600`) | Dataset files, FLAC and raw tracks |
| DSH | Export JSON and JSONL and every `.dsh-session.jsonl`, including a recording's (`0600`) | Dataset files, FLAC and raw tracks |

On a shared machine, run `umask 077` before you start the host, or keep the recording and
export directories inside a directory only you can read, set in the environment the host
starts from:

```bash
mkdir -p ~/amphionlive-private && chmod 700 ~/amphionlive-private
export AMPHIONLIVE_RECORD_DIR=~/amphionlive-private/recordings
export AMPHIONLIVE_EXPORT_DIR=~/amphionlive-private/exports   # Pi ignores this variable
ls -ld ~/amphionlive-private   # drwx------
```

### Retention and sharing

Retention is yours. AmphionLive deletes only the raw tracks once a recording is written; it
never deletes recordings or session logs, and session logs keep growing. A later
`/live export` of the same session replaces the earlier export in Pi, Claude Code and DSH;
Codex CLI writes a separate file each time. A Pi or DSH voice log lives inside that
session's own log, so it goes when the session does.

Never commit recordings. The default recording and export directories are outside any
checkout; if you point `AMPHIONLIVE_RECORD_DIR` or a synthetic run's `--out` into the
repository, use `data/` at the root, which `.gitignore` excludes (`/data/`). Never attach
recordings, exports or session logs to issues, pull requests or chats; share them only with
people covered by the same consent.

<a id="flexislm"></a>

## AmphionLive-1.0

The [frontend](../architecture/frontends.md#the-amphionlive-1-runtime) uses delegation
in coding hosts. For voice-only Q&A, use the [browser client](../get-started/hosts/web.md#run-it).

### Access

Follow the [GPU quick start](../../model_serving/README.md#quick-start) to download the
weights and run the server. Set `frontend.websocketUrl` to its address or the local end
of an SSH tunnel. The [frontend guide](../user-guide/voice-frontends.md#amphionlive-10)
shows the configuration and the `/live status` check.

| Failure | Message |
| --- | --- |
| No `frontend.websocketUrl` | `amphionlive-1 needs frontend.websocketUrl` |
| The server refuses the start | `AmphionLive-1.0 server refused the session: …` with the server's reason |
| The server is not ready within the 40 s every host gives a start (`START_TIMEOUT_MS`, `harness/core/src/session-host.ts`) | `voice did not start within 40 s` |
| The same in a driver that builds the `Orchestrator` directly: the frontend's own 60 s (`READY_TIMEOUT_MS`) runs out | `AmphionLive-1.0 server did not get ready in time` |

### What the server receives

The server gets the microphone audio (16 kHz PCM, silence while the microphone is closed),
the mode, the voice name, and, in delegation mode, the saved memories, typed text and what
AmphionLive tells the voice model about the task. Any API key that resolves for the frontend
(such as `AMPHIONLIVE_REALTIME_API_KEY` set for OpenAI in the environment or a `.env`) goes
along as `authorization: Bearer <key>`: unset it before you connect to AmphionLive-1.0.

### Server recording

On real devices, the sidecar records WebRTC audio only. AmphionLive-1.0 uses a raw PCM
WebSocket, so `/live record` records nothing locally even when the server saved the call:
DSH says so when the session starts, and the other hosts report "Nothing was recorded".

- The native single-session server records calls under `model_serving/runs/recordings/`
  by default. Start it with `--record-dir ''` to turn recording off.
- The batched server starts with recording off. Point `--record-dir PATH` at an existing
  writable directory to enable it.
  Once enabled, the server refuses new calls with `recording_unavailable` if it cannot
  write a recording or free space falls below `--record-min-free-gb` (100 GB by default).
- On either server, `--user-asr` enables live user transcripts independently of recording.

For pacing, session modes and the frame protocol, see
[architecture/frontends.md](../architecture/frontends.md#the-amphionlive-1-runtime).
