# Voice frontends

A frontend is the code that connects AmphionLive to one voice model; this page is the contract
it implements, how a host picks one, the frontends in the tree, and how to write a new one.

Choosing and configuring an existing frontend is in
[voice-frontends.md](../user-guide/voice-frontends.md), every `frontend` key in
[configuration.md](../reference/configuration.md), the audio transports in
[audio-engine.md](audio-engine.md#transports), and how core routes what a frontend reports
in [voice-interaction.md](voice-interaction.md).

## Frontends in the tree

| Frontend (`frontend.provider`) | Class and package | Audio transport | Turn-taking | How it is told things |
| --- | --- | --- | --- | --- |
| ChatGPT voice login (no `frontend` section): `gpt-live-1-codex` | `CodexLiveProvider`, `@amphionlive/provider-codex` | WebRTC | The model decides when to speak; server-side client delegation | `cloud-notices`: `[BACKEND]` context, receipts, voice approvals |
| `openai-realtime` (OpenAI, Azure, Qwen) | `OpenAIRealtimeProvider`, `@amphionlive/provider-realtime` | WebRTC, or raw PCM over WebSocket (`websocket`, `qwen-websocket`) | Half duplex, server-side turn detection; a `delegate` tool | `cloud-notices` |
| `amphionlive-1`, `amphionlive-1-qa` | `FlexiSlmDuplexFrontend`, `@amphionlive/provider-amphionlive1` | Raw PCM over WebSocket (`duplex-websocket`) | Full duplex, one model step per 80 ms | Delegation mode: the trained event format (`flexislm-contract.ts`). Q&A mode: nothing |

## The contracts

All are in `harness/core/src/types.ts`, except `RealtimeFrontend` and `FrontendSetup`
(`harness/provider/realtime/src/registry.ts`).

### `RealtimeProvider`

| Member | What the frontend does |
| --- | --- |
| `protocol?: FrontendProtocol` | Says how core drives it. Omitted means a cloud model: voice approvals and correction repair |
| `connect(options, audio)` | Opens the session with `SessionOptions` (`model`, `voice`, `instructions`, `initialItems`, `savedMemories`) and the `AudioEngine`; resolves once the session runs, and emits `session.started`. `instructions` is always the cloud prompt `INSTRUCTIONS`; a trained model may ignore it |
| `onEvent(listener)` | Reports `RealtimeEvent`s: `session.started`, `input_transcript.added` and `output_transcript.added` (streamed deltas), `turn.done` (authoritative text when non-empty), `delegation.created`, `memory.requested`, `error`, and `closed` (with `cause`: `server`, `transport` or `error`) |
| `deliver(notice)` | Words a `FrontendNotice` for the model and returns a `Delivery` |
| `setInputPaused?(paused)` | Stops or resumes the model hearing input; its replies still play. Core calls it when the microphone gate closes or opens |
| `close()` | Releases the socket and the audio subscription |

### `FrontendNotice` and `Delivery`

Everything above `RealtimeProvider` is frontend-agnostic: a notice says what the voice model
must learn, not how to word it, and each frontend words it or leaves it out. Notices about
one delegation carry its `delegationId`, and `local: true` when core recovered the
delegation from the transcript.

| Notice | Core sends it when |
| --- | --- |
| `progress` (`source`, `activity`) | A paced progress update is due |
| `working` | Tool activity was batched (every 200 ms) |
| `accepted` (`as`: `steer` or `interrupt`) | A steer or interrupt reached a running task |
| `repeated` | A steer repeated the task's instruction, or the server echoed a recovered correction |
| `replied` | The agent answered earlier instructions and goes on with newer ones |
| `result` (`done`, `failed`, `stopped`) | The task ended |
| `rejected` (`empty`, `undeliverable`, `no-task`, `unknown-reference`) | Nothing reached the agent |
| `command` | A slash command ran outside the task slot |
| `approval` (a summary, or `null`) | An approval became the first pending one, or none is pending |
| `approval.answer` (`approved`, `denied`, `reprompt`, `unrecorded`) | A spoken approval answer was handled |
| `draft` (`shown`, `discarded`) | Draft mode put a request on screen, or it was dropped |
| `user.text`, `user.text.summary`, `user.image`, `user.typing` | Typed input arrived (only with `protocol.userInput`) |
| `agent.message` (`remind`, `report`, `result`) | The coding agent asked to tell the user something |

`deliver` returns `Delivery {spoken, context}`. `spoken: true` means the model is expected
to speak about it: core waits for that reply and, for a result, a failure or an agent
message, shows the text on screen if the user talks over it. `context` lists what was sent
(`{delegationId?, channel, text}`) for the voice log and recordings; a notice left out
returns `{spoken: false, context: []}`. The cloud wording is in
[voice-interaction.md](voice-interaction.md#where-backend-is-added), FlexiSLM's
[below](#how-flexislm-is-told-things). A new notice type is silent on every frontend until
it is added to `renderCloudNotice` and `FlexiSlmRuntime.deliver`.

### `FrontendProtocol`

| Field | Meaning | Cloud default | FlexiSLM |
| --- | --- | --- | --- |
| `voiceApproval` | The model answers approvals by voice; otherwise the host's own UI does | `true` | `false` |
| `repairsCorrections` | Core recovers corrections and stops the model only acknowledged | `true` | `false` |
| `userInput` | The model reads typed text, pastes and images, and names them `[paste #n]` and `[image #n]` | unset | delegation mode only |
| `memory` | The model keeps the user's saved memories with a memory tool | unset | delegation mode only |

### `RealtimeFrontend` and `FrontendSetup`

A registered frontend is a `RealtimeFrontend`: a `RealtimeProvider` plus
`frontend: FrontendMetadata` (`name`, a one-line `summary`, `implemented`) and an optional
`configure(): FrontendSetup`.

| `FrontendSetup` field | Meaning |
| --- | --- |
| `transportMode` | `webrtc`, `websocket` (24 kHz capture), `qwen-websocket` or `duplex-websocket` (16 kHz capture) |
| `outputSampleRate` | The rate the frontend's speech arrives at; omitted, 24 kHz |
| `inputSampleRate` | Declared, but nothing forwards it to the engine: choose the transport mode that captures at the rate the model needs |

A frontend with `implemented: false` shows as `reserved` in `/live status`. Its `connect`
should reject with a message naming what is missing, so selecting it fails clearly instead
of opening a microphone.

## Selecting a frontend

`selectFrontend` (`harness/provider/realtime/src/select.ts`) picks it the same way for
every host:

1. No `frontend` section and no host override: the host's `codex()` callback, the ChatGPT
   voice login (`gpt-live-1-codex`, voice `cove`). Even an empty `"frontend": {}` turns
   this off.
2. Otherwise `resolveRealtimeOptions` merges the config file, the `.env` files and the
   host's overrides (`/live mode`, `/live qa`, `/live delegation`, `/live voice`) into
   `RealtimeApiOptions`, and `createFrontend(frontend.provider)` builds the frontend from
   the registry; an unset `provider` means `openai-realtime`.
3. It calls `configure()` and returns a `FrontendChoice`: the provider, its model and voice,
   and the transport `{mode, outputSampleRate}`, where `frontend.outputSampleRate` wins over
   the frontend's own. The session host applies the transport before any device opens
   ([voice-interaction.md](voice-interaction.md#how-a-session-starts)).

**Registry** (`harness/provider/realtime/src/registry.ts`): maps names to factories; a later
`registerFrontend` replaces an earlier one. Loading `@amphionlive/provider-realtime`
registers `openai-realtime`, and loading `@amphionlive/provider-amphionlive1` registers the two
FlexiSLM names (`registerLabFrontends`). The shared controller imports both at the first
voice start, or at `/live status` or a `/live config` change with a frontend configured; the
DSH controller at `/live start`. Nothing loads them when a host starts.

**Validation** (`harness/provider/realtime/src/config.ts`) runs whenever a config file is
read, including at host startup to restore remembered switches, before the lab loads. It
accepts a `frontend.provider` in `BUILTIN_FRONTENDS` or already registered, and only the
`frontend` fields on its allow-list. A file that fails makes `/live status` report an
invalid configuration and leaves the switches at their defaults.

Three lists in `harness/provider/realtime/src/protocols.ts` decide the rest:

| List | Effect |
| --- | --- |
| `BUILTIN_FRONTENDS` | Names the validator accepts before the registry has them |
| `KEYLESS_FRONTENDS` | Names that need no API key. Every other frontend fails without one: "Realtime API key is missing. Set AMPHIONLIVE_REALTIME_API_KEY." (or the variable `frontend.apiKeyEnv` names) |
| `FRONTEND_MODEL_NAMES` | The model name a frontend gets when neither `frontend.model` nor `AMPHIONLIVE_REALTIME_MODEL` is set; status and logs show it. A name not in the list falls back to `gpt-realtime-2.1-mini` |

## Cloud frontends

Both word notices with `deliverCloudNotice` (`harness/core/src/cloud-notices.ts`) and get
the cloud prompt, voice approvals and correction repair.

### ChatGPT voice login: `gpt-live-1-codex`

`CodexLiveProvider` (`harness/provider/codex/src/provider.ts`) signs in with the ChatGPT
credential the host supplies (`HarnessAdapter.getCodexCredential`, per host in
[hosts.md](hosts.md)) and sets up one WebRTC call. It asks for server-side client delegation
(`delegation: {type: 'client', ack_filler: true}`) and sends the startup context as
`initial_items`.

| Behavior | Value | Constant in `provider.ts` |
| --- | --- | --- |
| Wait for the server's `session.started`, the only proof the session started | 15 s | `SESSION_START_TIMEOUT_MS` |
| Retry after a transient failure | after 1 s, or 15 s when the WebRTC peer never connected | `RETRY_AFTER_MS`, `RETRY_AFTER_LINGERING_CALL_MS` |
| Context piece size, never splitting a code point | at most 500 UTF-8 bytes | `CONTEXT_CHUNK_BYTES` |

- Transient, so the session host retries once: a `session.started` timeout, a network
  failure, and HTTP 5xx or 429 on call setup (a call that never connected lingers on the
  server and blocks an immediate retry). Any other HTTP status fails at once.
- Context goes over the `oai-events` data channel as `delegation.context.append` (with
  `delegation_item_id`, text prefixed `[BACKEND] `) or `session.context.append` (text as
  given).
- `setInputPaused` sends `input_audio.pause` and `input_audio.resume`, so the server ignores
  audio that still arrives; `close` sends `session.close` to free the call.
- It accepts only the nine voices in `AMPHIONLIVE_VOICES` (`harness/core/src/orchestrator.ts`)
  and rejects general realtime voices such as `marin`; `/live voice` picks one of them in
  every host ([switches.md](../user-guide/switches.md#voice)).

### `openai-realtime`

`OpenAIRealtimeProvider` (`harness/provider/realtime/src/provider.ts`) speaks three wire
protocols, chosen by `frontend.protocol`:

| Protocol | Notes |
| --- | --- |
| `openai-realtime` | WebRTC by default, or `frontend.transport: "websocket"` (raw PCM, 24 kHz in and out). Semantic turn detection that creates and interrupts responses; input transcription with `frontend.transcriptionModel` |
| `azure-openai-realtime` | The same, with `frontend.deployment` as the route value and `api-key` or bearer authentication (`frontend.authHeader`) |
| `qwen-audio-realtime` | With `frontend.transport: "websocket"`: raw PCM, 16 kHz in, 24 kHz out; `frontend.websocketUrl` or `frontend.baseUrl` is required. Server turn detection (threshold 0.5, 500 ms of silence), up to 50 history turns, and the header `x-dashscope-dataInspection: disable` |

- The prompt and the startup context are folded into the session instructions.
- The model delegates with the `delegate` function tool, `{text, mode}`
  ([modes](voice-interaction.md#how-a-delegation-arrives)); an invalid call is answered with
  a request for valid JSON.
- Every context message, sent whole, reads `[BACKEND] <channel>: <text>`. A speakable notice
  answers the open tool calls (or posts a message) and requests a response; a commentary
  notice on a `steer`, `interrupt` or `control` call answers that call.
- There is no `setInputPaused`: a closed microphone gate only mutes capture.
- On WebSocket, captured `audio.input` frames go out as `input_audio_buffer.append`, and
  `response.audio.delta` speech plays through `audio.play`.

## The amphionlive-1 runtime

Lab material (internal): access and data governance are in
[the lab README](../recording/README.md).

FlexiSLM is the team's full-duplex voice model, served by `flexislm_serve` from the Duplex
repository. The server runs one model step per 80 ms of microphone audio and streams the
reply back as speech and text, so the model listens while it speaks and decides for itself
when to talk. Reaching a server and configuring the frontend is in
[voice-frontends.md](../user-guide/voice-frontends.md#flexislm-lab).

| Name | Mode | What the model gets |
| --- | --- | --- |
| `amphionlive-1` | `delegation` | The trained delegation prompt and its two tools, `delegate` (`kind`: `task`, `interrupt`, `cancel`) and `memory` (`op`: `add`, `remove`), with the user's saved memories; backend events in the trained format |
| `amphionlive-1-qa` | `qa` | The plain spoken Q&A prompt: no tools, no notices, only the microphone |

The server builds the prompt and renders the tools for either mode. Every session starts
from an empty context, so in the shared controller `/live mode`, `/live qa` and
`/live delegation` switch between the two names by restarting voice as a new session.
`/live voice` picks one of the server's reference voices by lowercased name (listed in
[configuration.md](../reference/configuration.md#frontend)); the fallback to `marin` is in
the [frame protocol](#the-frame-protocol).

### What the frontend does

`FlexiSlmDuplexFrontend` (`harness/provider/amphionlive1/src/flexislm.ts`):

- Declares the protocol in the [`FrontendProtocol`](#frontendprotocol) table and asks for
  the `duplex-websocket` transport: 16 kHz capture, playout at `frontend.outputSampleRate`
  or 48 kHz.
- Sends microphone audio as it is captured. The microphone is the model's clock, so while
  input is paused it sends 80 ms of silence every 80 ms instead.
- Waits up to 60 s for `session.ready` (`READY_TIMEOUT_MS`), but the session host gives the
  whole start 40 s, so a cold server that needs longer fails the start.
- Sends `authorization: Bearer <key>` only when a key resolves.
- Turns `tool_call` frames into `delegation.created` (mode from `kind`) and
  `memory.requested`. A call that repeats the previous one's text (ignoring case) within
  30 s (`REPEAT_DELEGATION_MS`) is dropped, because the model sometimes says the same call
  again. `[USER TEXT #n]` in a delegation is read as `[paste #n]`.
- Suppresses the speaker on `yield` and restores it on the next `reply.started`.
- Reads `stats` only to log a backlog over 2 frames or an input lag over 300 ms, and only
  when constructed with a logger; `registerLabFrontends` passes none, so hosts log nothing
  from it.

The client receives no user transcript, so core's barge-in, correction repair and the
user's side of captions and exchanges do not apply; only the model's replies are shown.
For the same reason, and because the raw transport records no audio on real devices,
`/live record` yields nothing with FlexiSLM
([lab/README.md](../recording/README.md#flexislm-and-recording)).

### How FlexiSLM is told things

`FlexiSlmRuntime` (`harness/provider/amphionlive1/src/flexislm-runtime.ts`) words notices with the
functions in `flexislm-contract.ts` and decides when they may go. In Q&A mode `deliver`
drops everything. Each message goes to the server as `input.text` with the role in the last
column.

| Notice | What the model reads | Role |
| --- | --- | --- |
| `progress` | `progress`, then the text on the next line | `tool` |
| `progress` with `activity` | `progress`, then `Running <tool> (<n>s on this step)` or `Thinking (<n>s on this step)`; a repeated description is dropped | `tool` |
| `replied` | `progress`, then the reply | `tool` |
| `result` done | `result done`, then the reply, cut to 4000 characters with `...[middle omitted]...` | `tool` |
| `result` failed or stopped; `rejected` empty or undeliverable | `result failed` or `result stopped`, one line | `tool` |
| `approval` | `progress`, then `Waiting for you to confirm on screen: <title>` (not in the training data) | `tool` |
| `user.text` | `[USER TEXT #n]` and the text, or for text over 1500 characters `[USER TEXT #n] long paste: <lines> lines, <characters> characters` | `user` |
| `user.text.summary` | `[USER TEXT #n SUMMARY]` and the summary | `tool` |
| `user.image` | `[USER IMAGE #n]`; the picture itself does not reach the model | `user` |
| `user.typing` | `[USER TYPING]` | `user` |
| Everything else (`working`, `accepted`, `repeated`, `command`, `draft`, `approval.answer`, `agent.message`, the other rejections) | Nothing; the host shows agent messages instead | |

Pacing follows the training data:

- Microphone audio goes out as it is captured; typed text and backend events go out only on
  its one-second boundaries (`UNIT_MS`). Each time a second of audio completes, the frontend
  sends what may go with that second just before the audio, and the model reads it before
  its next frame.
- Progress and results wait while the user talks, judged by an energy detector over 20 ms
  frames (RMS of at least 0.02 of full scale, `VAD_THRESHOLD`, with an 800 ms hangover,
  `VAD_HANGOVER_MS`). A paste summary waits for nothing.
- At most one progress event waits, the newest, and progress goes out at least 8 s apart
  (`PROGRESS_GAP_MS`). A result replaces progress that was not sent.
- A quiet step is described once, after 12 s. That delay is core's `ACTIVITY_FIRST_MS`;
  `ACTIVITY_AFTER_MS` in the contract is checked only against the fixture, so changing
  core's value drifts from the trained pacing without a failing test.

### The frame protocol

JSON text messages carry control; binary messages carry audio. There is no version field:
the client in `flexislm.ts` and the server change together. The table lists what the client
sends and reads (`FlexiSlmClientFrame`, `FlexiSlmServerFrame`).

| Direction | Message | Fields and handling |
| --- | --- | --- |
| client to server | `session.start` | `mode` (`qa` or `delegation`), `memories` (the saved memories; empty in Q&A), `voice` (a `/live voice` choice, else `frontend.voice`, else `AMPHIONLIVE_REALTIME_VOICE`, else `marin`) |
| server to client | `session.ready` | Starts the session. Typed with `mode` and `output_sample_rate`; the client reads neither |
| server to client | `error` | Before `session.ready`, refuses the session; after it, reported as a frontend error |
| client to server | binary | Microphone audio, PCM16 LE mono 16 kHz, any packet size (the engine's 20 ms frames, or 80 ms of silence) |
| client to server | `input.text` | `role`: `user` for typed input or `tool` for backend events; `text` |
| server to client | binary | Speech, PCM16 LE mono, played at 48 kHz unless `frontend.outputSampleRate` says otherwise |
| server to client | `reply.started`, `reply.text`, `reply.done` | `frame`; `delta` (streamed as the model's transcript); `reason` and `text`. A new start or a done settles the model's turn |
| server to client | `yield` | `frame`, `prob`: the user cut in and the model stopped; queued speech is dropped |
| server to client | `tool_call` | `frame`, `text` (the raw call), `name` (`delegate`, `memory` or null), `arguments` (strings) |
| server to client | `stats` | `frame`, `backlog_frames`, `input_lag_ms` (optional), `frame_ms_p50`, `frame_ms_max` |
| server to client | `input.read` | `role`, `frame`; the client ignores it |
| client to server | `session.end` | Sent on close |

### Changing the trained contract

AmphionLive-V1 learned its behavior from data, so the runtime must send what the training
data holds, byte for byte. The contract has two halves in this repository:

- `model_serving/config/frontend_contract*.json`, one file per training protocol: the system prompt,
  the tool schemas and their hashes. The server builds each session's prompt and tools from
  the file the checkpoint names, and refuses a file whose hash does not match.
- `harness/provider/amphionlive1/src/flexislm-contract.ts`: the delegate kinds, the memory
  tool, every event template and the pacing numbers the harness sends.

`tests/amphionlive1-contract.test.ts` fails when the two halves disagree, and
`model_serving/tests/test_contracts.py` when a contract file and its hashes do. Change the contract
in this order:

1. Change the training data first, so the model and the contract agree.
2. Add or change the contract file in `model_serving/config/` with its new hashes.
3. Change `flexislm-contract.ts`, and `flexislm-runtime.ts` if the wording or pacing logic
   changes, in the same pull request.

```bash
pnpm exec vitest run tests/amphionlive1-contract.test.ts   # expect: every test passes
python -m pytest model_serving/tests/test_contracts.py
```

## Writing a frontend

A new frontend implements `RealtimeFrontend`, registers a factory, and becomes selectable
through `frontend.provider` with no change to core or the adapters.

### 1. Implement `RealtimeFrontend`

Return from `configure()` the `transportMode` whose capture rate your model takes, or
`webrtc` for a model that speaks WebRTC with the OpenAI realtime events
([audio-engine.md](audio-engine.md#transports)). The session host sets it, so never call
`audio.setTransportMode` yourself.

The example is a file you would create, `harness/provider/amphionlive1/src/line-voice.ts`: a
half-duplex model behind a local WebSocket that follows the cloud `INSTRUCTIONS` and so
reuses the cloud wording. It type-checks against `harness/core/src/types.ts` and
`harness/provider/realtime/src/registry.ts`, has the required members (`frontend`,
`connect`, `onEvent`, `deliver`, `close`) and `configure`, and leaves out the optional
`protocol` (so core treats it as a cloud model) and `setInputPaused`. Its server sends
`ready`, then AmphionLive's own `RealtimeEvent` objects; a real server needs a mapping.

```ts
import {WebSocket} from 'undici';
import type {
  AudioEngine,
  Delivery,
  Disposable,
  FrontendNotice,
  RealtimeEvent,
  SessionOptions,
} from '@amphionlive/core';
import {deliverCloudNotice} from '@amphionlive/core/cloud-notices';
import type {
  FrontendMetadata,
  FrontendSetup,
  RealtimeApiOptions,
  RealtimeFrontend,
} from '@amphionlive/provider-realtime';

export class LineVoiceFrontend implements RealtimeFrontend {
  readonly frontend: FrontendMetadata = {
    name: 'line-voice',
    summary: 'Example half-duplex model over a local WebSocket',
    implemented: true,
  };
  private readonly listeners = new Set<(event: RealtimeEvent) => void>();
  private socket: WebSocket | undefined;
  private microphone: Disposable | undefined;

  constructor(private readonly options: RealtimeApiOptions) {}

  configure(): FrontendSetup {
    return {transportMode: 'websocket', outputSampleRate: 24_000};
  }

  async connect(session: SessionOptions, audio: AudioEngine): Promise<void> {
    const url = this.options.websocketUrl;
    if (!url) throw new Error('line-voice needs frontend.websocketUrl');
    const socket = (this.socket = new WebSocket(url));
    socket.binaryType = 'arraybuffer';
    await new Promise<void>((resolve, reject) => {
      const {instructions, voice, initialItems} = session;
      socket.onopen = () => this.send({type: 'start', instructions, voice, initialItems});
      socket.onclose = () => reject(new Error(`line-voice: no session from ${url}`));
      socket.onmessage = event => {
        if (typeof event.data !== 'string') {
          const pcm = Buffer.from(event.data as ArrayBuffer).toString('base64');
          audio.sendData({type: 'audio.play', audio: pcm});
          return;
        }
        const message = JSON.parse(event.data) as RealtimeEvent | {type: 'ready'};
        if (message.type === 'ready') resolve();
        else this.emit(message);
      };
    });
    socket.onclose = () => {
      if (this.socket === socket) this.emit({type: 'closed', reason: 'server closed'});
    };
    // Each `audio.input` frame is 20 ms of capture, base64 PCM16.
    this.microphone = audio.onTransportEvent(event => {
      const frame = event.type === 'data' ? (event.message as {type?: string; audio?: string}) : {};
      if (frame.type === 'audio.input' && frame.audio) {
        socket.send(Buffer.from(frame.audio, 'base64'));
      }
    });
    this.emit({type: 'session.started'});
  }

  onEvent(listener: (event: RealtimeEvent) => void): Disposable {
    this.listeners.add(listener);
    return {dispose: () => this.listeners.delete(listener)};
  }

  deliver(notice: FrontendNotice): Delivery {
    return deliverCloudNotice(notice, {
      appendDelegationContext: (delegationId, channel, text) =>
        this.send({type: 'context', delegationId, channel, text: `[BACKEND] ${text}`}),
      appendSessionContext: (channel, text) => this.send({type: 'context', channel, text}),
    });
  }

  async close(): Promise<void> {
    this.microphone?.dispose();
    const socket = this.socket;
    this.socket = undefined;
    socket?.close();
  }

  private send(message: object): void {
    this.socket?.send(JSON.stringify(message));
  }

  private emit(event: RealtimeEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}
```

What core relies on beyond the types:

- **User transcripts.** Barge-in, captions, echo marking and correction repair read
  `input_transcript.added` and `turn.done`. A model that sends none must silence the speaker
  itself on a barge-in (`audio.setSpeakerSuppressed`), as FlexiSLM does.
- **Delegation modes.** A model that follows the cloud prompt sends `new`, `steer`,
  `interrupt`, `control` or no mode; one that only passes the user's words sends `task`,
  `interrupt` or `cancel` ([routing](voice-interaction.md#routing-in-handledelegation)).
- **Closing.** Emit `closed` once when the server ends the session, never from `close()`.
- **Pausing.** Without `setInputPaused`, a closed microphone gate only stops capture; a
  server whose clock runs on input audio needs silence instead, as FlexiSLM sends.

### 2. Register it and make it selectable

Register the factory in `registerLabFrontends()` in `harness/provider/amphionlive1/src/index.ts`,
where the hosts load frontends; a host never loads a module outside the lab that calls
`registerFrontend`.

```ts
import {LineVoiceFrontend} from './line-voice.js';

// inside registerLabFrontends(), after the FlexiSLM registrations:
registerFrontend('line-voice', options => new LineVoiceFrontend(options));
```

In `harness/provider/realtime/src/protocols.ts`, add `'line-voice'` to `BUILTIN_FRONTENDS`
(so a config naming it validates before the lab loads), to `KEYLESS_FRONTENDS` (the local
server takes no key), and to `FRONTEND_MODEL_NAMES`, for example `'line-voice':
'line-voice'` (so status does not name the OpenAI default model). Then select it in
`~/.config/amphionlive/config.json`:

```json
{"frontend": {"provider": "line-voice", "websocketUrl": "ws://127.0.0.1:9000"}}
```

A setting the configuration lacks goes into `RealtimeApiOptions` (`options.ts`),
`AmphionLiveFrontendConfig` and the `frontend` allow-list in `validateConfig` (with a type check
of its own unless it is a non-empty string, the only type the validator accepts by
default), and is mapped in `resolveFrontendConfig` (all three in
`harness/provider/realtime/src/config.ts`). For `/live config` to edit it too, see
[controller.md](controller.md#add-a-live-config-field).

### 3. Check it

Build the workspace, then run `/live status` in a host. It builds the frontend and reads
`configure()` without opening a microphone:

```bash
pnpm build   # expect: every package builds without errors
```

```text
AmphionLive · line-voice (configured) · openai-realtime · websocket · ws://127.0.0.1:9000
```

The protocol in the status line is `frontend.protocol` (default `openai-realtime`), which
this frontend ignores. A test of a new frontend goes where
[testing.md](../contributing/testing.md#where-tests-go) says.

Before you merge: the constructor opens nothing (`/live status` builds the frontend),
`deliver` never throws and returns what it sent, `connect` rejects with a message naming
what is missing (an address, a key) and fails within the 40 s start limit when the server
is unreachable, and a frontend not ready for use says `implemented: false`.
