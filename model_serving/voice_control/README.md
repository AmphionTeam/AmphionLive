# AmphionLive-VoiceControl-9B server

Run a 9B VoiceControl checkpoint for [AmphionLive Desktop](../../docs/get-started/hosts/desktop.md)
to stream on-screen replies and tool requests over a loopback WebSocket.

See the [Desktop architecture diagrams](../../docs/architecture/desktop.md)
for tool routing, app switching and optional screen sharing. For a hosted
speech checkpoint, [start the local adapter](HOSTED.md).

## Start the server

On a Linux GPU host with Conda and a CUDA 12.8-compatible driver, run this from the
repository root. The setup script prepares `model_serving/.env` and downloads
the model and its encoder. You can skip setup if you already have the native
AmphionLive Python environment. The server downloads missing files on first use.

```bash
bash model_serving/scripts/setup_env.sh --voice-control
```

Allow about 20 GiB for the two downloads, in addition to the Python environment.
The default revisions are the [merged BF16 VoiceControl model, step 10,000](https://huggingface.co/AmphionLive/AmphionLive-VoiceControl-9B/tree/c9e7efd04bef5c6a69b753a654c8b7f01a749700)
and the [Nemotron streaming encoder](https://huggingface.co/nvidia/nemotron-3.5-asr-streaming-0.6b/tree/ea30d66debe3740a08b573244286791d423d6b3e).
Set `HF_HOME` before setup and serving to move the Hugging Face cache.
The native `amphionlive1` runtime feeds audio features directly to the Thinker.
It runs without a separate transcription service, a training directory or a Talker.
The release already includes the LoRA updates.

Set `AMPHION_TOKEN` to the same random secret on both machines (24–256 printable
ASCII characters without spaces). On the Mac, open **Web controls** and save
the loopback endpoint and key under [AmphionLive Desktop](../../docs/get-started/hosts/desktop.md#start-a-voice-session).
A local launcher can also supply the secret in a private environment. Keep the
key out of command lines and logs.

From the repository root on the GPU host, start the server with the key in the environment.

```bash
model_serving/.env/bin/python model_serving/voice_control/server.py \
  --device cuda:0 --port 8768 --desktop-prompt --fast-start
```

Wait for the server to print its model name, step and port. The first connection
can take up to three minutes while CUDA kernels initialize. These are the demo
settings. The default `--identity original` keeps the checkpoint's coding
assistant role. Add `--identity amphionlive` to opt into the AmphionLive
introduction in English and Chinese. The identity changes only the first
line of the prompt. `--desktop-prompt` adds tool routing instructions
independently. Omit both options for the original training prompt.
Start with **Manual approval** and verify each target, especially
when testing a command that could close a tab or window.

### Which files does the server load?

- Use `--download-only` to populate the cache and check release metadata and
  required files without opening a socket, initializing CUDA or setting a key.
  Use `--local-files-only` to require a populated cache. You can combine the flags.
- Use `--revision COMMIT` to select another compatible merged BF16 export of the
  same model. The encoder stays pinned.
- For a self-contained local copy, pass `--checkpoint /path/to/merged-export` and
  `--encoder /path/to/nemotron-3.5-asr-streaming-0.6b.nemo`. If you omit either
  path, the server resolves that component through the Hub cache.
- For a trusted unmerged V4.3 training run, pass `--run /path/to/run` and
  `--checkpoint /path/to/run/checkpoints/checkpoint-10000` in its training
  environment. This path still uses the run's original encoder and base weights.

The adapter checks the step, tool-first format, frontend contract hash and
learned null yield state. An AmphionLive-1.0 speech checkpoint uses a different
output format. See the [hosted adapter](HOSTED.md) for that option.

The streaming encoder and single-row BatchedThinker use CUDA graphs, fused
normalization (set `AMPHION_FUSED_NORM=0` to disable) and a cache of the
three most recently used system prompts. Only clean system states are cached,
before user input or generated text. The Thinker writes the entire reply and XML continuation at decoder
speed. A parallel audio yield head reads the learned null state while writing,
and the real hidden state on idle frames. Replaying held audio into the Thinker
does not score it a second time.

VoiceControl uses the native Silero speech detector on the model host. Two
speech-positive blocks out of three 80 ms blocks, or a typed message, let
the model start a response within two seconds. Starting a response consumes
that opportunity. A tool receipt can trigger a text acknowledgment but cannot
authorize a new tool call. The detector does not transcribe speech or identify
the speaker. Nearby voices can still trigger a response. Only one session can
own the model at a time.

### Connect from the Mac

On the Mac, set `GPU_HOST` to your SSH destination. Forward the loopback port and
leave the tunnel open while using Desktop.

```bash
ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:8768:127.0.0.1:8768 "$GPU_HOST"
```

## Session protocol

Connect to `ws://127.0.0.1:8768/v1/voice-control` with a Bearer token in
`Authorization`. The server rejects browser requests with an `Origin` header.
The server owns inference. The client owns permissions and execution.

1. Send `session.start` with `model` set to `AmphionLive-VoiceControl-9B`, `lang`
   set to `zh` or `en`, and `session_tools` from the selected provider. Check the
   model, checkpoint `step` and ordered tool names in `session.ready`.
2. Stream 20 ms binary packets (640 bytes of 16 kHz mono signed PCM16 little-endian).
   Keep the clock running with silence for typed input. Send `input.text` with
   `role` set to `user` and a `text` field.
3. Display `reply.text` deltas until `reply.done`. Handle `yield` during generation.
   Only a complete `tool_call` with valid `name`, `arguments` and `call_id` requests
   an action. A rejected call produces a warning and `tool_call.rejected`.
   Native clients may opt into `tool_progress: true` in `session.start`.
   A `tool_call.started` event signals a recognized function header. It
   contains no call ID, name or arguments. Use it only to show progress.
   Clear it on a complete or rejected call, a reply, an interruption or a
   context change. Never execute or acknowledge this event.
4. Return one `tool.result` per call with the same `call_id`, a `status` of `done`,
   `failed` or `stopped`, and optional `detail`. The bridge inserts direct feedback
   as JSON and delegated feedback in the training run's `result` format.

### App context

The native client can include `context_tools` alongside the full `session_tools`
in `session.start`. This is a subset with matching names and parameters. Only
descriptions may change. Check for `context_id: 0` in `session.ready` and include
the current integer ID in all subsequent JSON events. Binary PCM is unchanged.

On a foreground change, send `session.context` with the next consecutive
`context_id` and a new `context_tools` subset. Wait for `session.updated` and
validate the returned tool names. Keep the same socket. The previous decoder
and pending work are retired. Ignore older replies and receipts. A new app
gets a fresh prompt with no prior conversation or audio. A client that omits
`context_tools` uses its fixed `session_tools` throughout the session. The hosted
adapter uses this fixed mode.

### Tool definitions

A provider supplies 1–24 unwrapped function definitions on native VoiceControl
or 1–16 on the hosted adapter. Each has `name`, `description` and `parameters`.
Use strict objects with `additionalProperties: false` and up to four required
string fields. The compact JSON list is limited to 8 KiB. Enums accept 1–32
unique values. Native VoiceControl also permits these bounded string fields.

| Tool | Field | Required `maxLength` |
| --- | --- | --- |
| `search_web` | `query` | 128 |
| `open_domain` | `domain` | 128 |
| `open_named_link` | `label` | 96 |
| `switch_to_tab` | `title` | 96 |

The training template supplies `delegate` and `memory`. Memory is inactive.
No entries are read or written.

The decoder generates text and tool calls independently of the 80 ms audio grid.
The yield head scores incoming frames with the learned null state during generation
and the contextual state when idle. Reconnect before 10 minutes of audio or 16,384
decoder slots, whichever comes first.

The example uses `--fast-start` for English desktop requests.
This uses the same optimized Thinker and encoder. After at least
four voiced packets it favors START over PAD by 8.5 logits during 340–880 ms
of quiet. Natural starts remain possible outside this window. The change
applies only to frame decisions. It resets on typed input and generation,
leaves the learned yield state intact and does not bias tool or text tokens.
Short pauses can still be mistaken for the end of a request. Test with Manual
approval before trying Auto. Omit this flag for the original policy.


## Checks

To reproduce the desktop demo routing results, follow the
[spoken replay instructions](../../harness/hosts/desktop/Tests/README.md#replay-the-desktop-comparison).

Use Python 3.12 with `websockets` 15–17 and `PyYAML` 6. The CPU tests use an
ephemeral loopback port and simulated inference.

```bash
python3 -m unittest discover -s model_serving/voice_control -p 'test_*.py'
```

On macOS, initialize the [desktop dependency](../../docs/get-started/hosts/desktop.md#install).
Run the Swift and Python tests and export the default tool schemas.

```bash
host=harness/hosts/desktop
PYTHON=python3 make -C "$host" test
make -C "$host" build
python3 "$host/Tests/voice_probe.py" --prepare-only --lang zh
```

To measure routing on a running checkpoint, disconnect the app and set `AMPHION_TOKEN`
for the probe. Choose `zh` (Tingting) or `en` (Samantha). Both use macOS speech synthesis.

```bash
python3 "$host/Tests/voice_probe.py" --chrome --demo \
  --catalog "$host/.build/desktop-tools.json" --schema "$host/.build/chrome-tools.json"
```

The [English demo probe](../../harness/hosts/desktop/Tests/README.md) supports
fresh and continuous sessions and simulated receipts with `--demo`. By default,
the probe sends synthetic speech without opening a microphone, executing tools or
returning results. Timing starts at the last voiced PCM window and includes transport.
Negative times indicate an event arrived before the end of speech. A correct call
measures routing only. It does not establish desktop task success.
