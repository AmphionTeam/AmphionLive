# Datasets, recordings and exports

Internal: lab material for the LiveCode team, not part of the product.

every file format they write, and the dataset check. The `/live record` and `/live export`
commands are in [switches.md](../user-guide/switches.md#recording-internal) and the host
[configuration.md](../reference/configuration.md#where-livecode-stores-data), and the
handling rules in [README.md](README.md).


| Source | How | Writes |
| --- | --- | --- |
| Live recording | `/live record on` (`$live record on` in Codex CLI), then talk | `sessions.jsonl` with FLAC segments, plus a session export with full-length audio and fine-tuning JSONL |
| Export | `/live export` (`$live export` in Codex CLI) on a session that used voice | A session export and fine-tuning JSONL, without audio; DSH adds its native session log |


## Record live sessions

`/live record on` records every voice session started afterwards, including one that starts
on its own for an agent notice or a push-to-talk press. A remembered setting is read only
from the [user config](../reference/configuration.md#the-active-config-and-the-user-config),
so a repository cannot turn recording on.

A recorded session starts with "Recording this LiveCode session to `<dir>`"; on stop the
host reports the dataset sessions it wrote, encodes both full-length tracks, and reports the
session export in a second notice. A recording's id is
`livecode_live_<UTC stamp>` (DSH: `livecode_live_dsh_<UTC stamp>_<uuid>`), and its dataset
sessions are `<recording-id>_0000`, `<recording-id>_0001` and so on.

### What can be recorded

On real devices only WebRTC frontends record: the ChatGPT voice login, and
`openai-realtime` (OpenAI or Azure protocol) on the default `"transport": "webrtc"`. With a
raw PCM frontend (any `"transport": "websocket"` setup, and FlexiSLM) the start notice
still appears, but the session ends with "Nothing was recorded." (`openRawDevices` in
devices: unplugging a headset ends it with "Audio unavailable", where an unrecorded session

### How the tracks are made

The sidecar writes both tracks at 48 kHz
([mechanics](../architecture/audio-engine.md#recording-and-virtual-devices)); datasets and
exports are 16 kHz mono 16-bit FLAC.

- The user track is what the voice model hears: the microphone after echo cancellation,
  noise suppression and gain control, silent while muted or push-to-talk is not held.
- The assistant track is what the speaker played, so a reply cut off by barge-in is cut off
  in the recording too.
- The microphone sets the clock. Played audio is held back by a fixed delay, the larger of
  `LIVECODE_AEC_DELAY_MS` (by default 50 ms) and 60 ms, not by the delay the echo canceller
  measures, so where the real playout-plus-capture delay is much longer the assistant track
  sits early. Setting `LIVECODE_AEC_DELAY_MS` moves it, and also fixes the canceller's delay.

### How a live session becomes dataset sessions

- Utterances come from the user track: an energy detector over 20 ms frames (RMS at least
  0.01, pauses under 0.3 s bridged, spans under 0.15 s dropped), padded 0.05 s before and
- Each user transcript claims the speech that ended up to 0.5 s after it settled, with
  pauses of up to 1.5 s inside one utterance; its text is the event's `text`. Speech no
  transcript claims (residual echo, a cough) is left out, as is a transcript with no speech
  under it. Every other transcript is one event.
- Dataset sessions hold at most 120 s of speech and never split a turn; a single longer turn
  makes a session of its own (`MAX_SESSION_SECONDS` in each adapter's `recording.ts`,
  `groupTurns` in `live-dataset.ts`).
- A reply cut off by the next utterance is an `interrupt` event. A reply still playing when
  the session stops has its audio but may lack its transcript.
- A session with no user transcripts writes no dataset. Pi, Claude Code and Codex CLI then
  write nothing at all; DSH still writes the session export.

### When writing fails

| What failed | What you get |
| --- | --- |
| The dataset | "Recording failed: ... Raw audio kept in ..." naming the raw directory; the raw tracks stay under `raw/` |
| The session export, in Pi, Claude Code or Codex CLI | "Session export for `<id>` failed; the dataset is kept." The raw tracks are removed. |
| The session export, in DSH | "Session export failed: ... Raw audio kept in ..."; the raw tracks stay |

Details go to the `LIVECODE_LOG` file (Pi, Claude Code, DSH) or to `diagnostic` entries in
the Codex CLI session log.

## Export sessions

Every voice session leaves a voice log in its host's session log, recording or not, kept out
of the agent's prompt and the visible chat
([README.md](README.md#what-every-voice-session-keeps) lists where). `/live export` turns
that log and the coding agent's own log into a session export and fine-tuning JSONL, without
audio. A batch export goes on past a failed session and reports what it wrote, skipped (no
LiveCode voice) and failed.

| Host | Agent log it reads | Export name |
| --- | --- | --- |
| Pi | The Pi session file; a session whose voice mark is only on an abandoned branch is skipped | `<session-id>.json`, overwritten by a later export |
| Claude Code | The transcript path Claude Code reported, else `$CLAUDE_CONFIG_DIR/projects/*/<session-id>.jsonl` (by default under `~/.claude`); without it only the voice side is exported, with a warning | `<session-id>.json`, overwritten |
| Codex CLI | The native rollout whose path the SessionStart hook supplied; without it the export fails | `<thread-id>-<UTC stamp>.json`, never overwritten |
| DSH | Saved conversations, through DSH's session-query service; no agent is resumed | `<session-id>.json`, replaced |

## File formats

### Directory layout

A recording directory holds one `sessions.jsonl` and these files per recording (DSH adds
`<recording-id>.dsh-session.jsonl`, the conversation's whole native log):

```text
livecode-recordings/
  sessions.jsonl                     # one line per dataset session, appended
  <recording-id>_0000.user.flac      # dataset session audio, with .assistant.flac
  <recording-id>.json                # session export
  <recording-id>.user.flac           # full-length tracks from time 0, with .assistant.flac
  <recording-id>.voice.jsonl         # fine-tuning samples, with .agent.jsonl
  raw/<stamp>/user.pcm               # 48 kHz tracks, with assistant.pcm (DSH: raw/<stamp>_<uuid>/),
                                     # removed once written up unless writing fails
```

### sessions.jsonl

Each line is one dataset session (`DatasetSession` and `DatasetEvent` in
its first utterance; FLAC files cover exactly that axis.

| Field | Meaning |
| --- | --- |
| `id` | Session id; the FLAC files are `<id>.user.flac` and `<id>.assistant.flac` |
| `mode` | `synthetic` or `live` |
| `harness` | The host it ran under: `pi`, `claude`, `codex` or `dsh`. Without it, a Pi session |
| `recording` | Live only: `{id, start_seconds}`. Sessions split from one recording share `id`; add `start_seconds` to any time to place it on the recording's clock |
| `harness_log` | DSH only: `{file, first_seq, last_seq}`, the native session log beside the dataset and the seq range of its events that belong to this session |
| `sample_rate` | `16000` |
| `channels` | `{user, assistant}`: the FLAC file names |
| `duration` | Length of the session axis. Synthetic: from the first utterance to the last reply, each gap between turns cut to that turn's `wait_seconds` (both tracks are silent in a gap, so nothing said is lost). Live: as it happened, from the first utterance to the last recorded item; context, delegations and tool calls may sit after the last spoken audio, never past `duration` |
| `events` | One per utterance, in order |
| `seed`, `max_wait_seconds` | Synthetic runs: the pause seed and `--max-wait`; `null` when live |
| `max_session_seconds` | The session cap: `--max-session`, or 120 when live |
| `assistant_delay_seconds`, `interrupt_overlap_seconds`, `snr_db` | Always `null` at session level |
| `noise_probability`, `noise_applied` | `0` and `false`: no noise is added |

Each event:

| Field | Meaning |
| --- | --- |
| `source_id`, `source_tar`, `source_key` | Copied from the synthetic manifest; `null` when live |
| `user` | `{start, end, text}`: the utterance |
| `assistant` | `{start, end, text, original_duration, truncated, segments}`, or `null` when nothing was said. It covers all speech after the utterance: acknowledgement, progress notes and result. `segments` lists the separate spans; `text` joins their transcripts. `truncated` is true when any span was cut off, and `original_duration` is then `null` |
| `event_type` | `wait`; `interrupt` when the next utterance began while the reply was playing (live barge-in); `no_response` when nothing was said |
| `assistant_delay_seconds` | From the end of the utterance to the first assistant audio; negative when the reply began first; `null` without a reply |
| `user_cut_in_offset_seconds`, `assistant_stop_after_user_seconds` | For `interrupt`: when the next utterance began after the reply started, and how long the reply played on after it |
| `overlap_seconds` | For `interrupt`, the overlap with the next utterance; otherwise how long the reply overlapped this utterance; `0` without a reply |
| `wait_seconds` | Synthetic runs: the pause after this event's reply. `null` for the last event and every live event |
| `context` | `[{at, channel, delegation_id, text}]`: what LiveCode told the voice model while the event ran (progress notes and results, `speakable` or `commentary`), captured just before it was sent. `delegation_id` is `null` for session-level context. Delegation context lacks the `[BACKEND] ` prefix the ChatGPT voice login adds on the wire; session-level context already carries its prefix |
| `delegations` | `[{id, at, text, raw, tool_calls, reply, finished_at}]`: the work handed to the coding agent (below). A delegation belongs to the event that created it, even when its tool calls and result come in a later event or session |

| Delegation field | Meaning |
| --- | --- |
| `raw` | The `delegation.created` item exactly as the ChatGPT voice login's data channel carried it; `null` under other frontends and for a correction LiveCode recovered itself |
| `tool_calls` | `[{at, name, arguments, is_error, result}]`, with the result as the agent saw it |
| `reply`, `finished_at` | The agent's final reply and when it settled. A request a later one interrupted settles with `reply: null` at the interruption; an unfinished one has both `null`. Cancel, approval and command delegations settle on their own acknowledgement, not on the running task's result |

Playback spans have 10 ms resolution (the sidecar's 480-sample block at 48 kHz). Synthetic
utterances are exact to one sample; live utterances follow the 20 ms detector frames. Cuts
snap to the 16 kHz grid, and times are rounded to 1 µs.

### Session export JSON

session in two shapes: the events as they happened, and the message lists each model trains
on. A recording writes `<recording-id>.json` beside its full-length tracks; `/live export`
writes the same file without `recording` and without audio.

| Field | Meaning |
| --- | --- |
| `session` | `{id, harness, cwd, path, model, thinkingLevel, voice}`. `harness` is `claude`, `codex` or `dsh`; Pi exports leave it out. `voice` is `{model, startedAt, endedAt, exchanges, durationMs}`: the voice model, its start and end, and the number of exchanges |
| `session.model` | `{provider, id}` of the agent's model. Pi: from Pi. Claude Code: `anthropic` and the last model in the transcript. Codex CLI: `null`. DSH: the last captured request's model, else the session's configured one |
| `session.path` | The agent log it was read from. Pi: the Pi session file. Claude Code: Claude Code's transcript, else LiveCode's log. Codex CLI: the native rollout. DSH: `dsh:<session-id>` |
| `recording` | Recordings only: `{id, epochMs, startedAt, sampleRate, durationSeconds, audio: {user, assistant}, datasetSessions}`. `sampleRate` is `16000`. `epochMs` is the wall-clock time of the tracks' time 0, where both FLAC files in `audio` start. `datasetSessions` names the `sessions.jsonl` sessions cut from the same recording |
| `frontend.notices` | Recordings only: `[{at, t, notice}]`, every notice LiveCode gave the voice frontend before any frontend worded it, so a recording made with one frontend can be rendered for another, such as FlexiSLM's training format |
| `training.voice`, `training.agent` | The voice model's and the coding agent's conversations, in order (below) |
| `events` | Normalized events: `spoken` exchanges, `user` messages, `assistant` messages (thinking, text, tool calls with native ids, usage) and `tool_result`s |
| `warnings` | Missing inputs and conversion limits. Claude Code adds one when its transcript is missing; Codex CLI always notes that it projects the rollout; DSH explains omitted samples |

Every `training` message has `at` (ISO time); in a recording also `t`, seconds into the
tracks. A recording's `events` and `training` lists keep only what happened during it.

| List | `role` / `type` | Fields |
| --- | --- | --- |
| `voice` | `user` / `speech` | `text`, and in a recording `audio: {track: "user", start, end}` |
| `voice` | `assistant` / `speech` | `text`, and in a recording `audio: {track: "assistant", start, end, truncated}`, or `audio: null` when it never played |
| `voice` | `assistant` / `delegation` | `id`, `text`: the work it handed to the agent (recordings only) |
| `voice` | `system` / `context` | `channel`, `delegationId`, `text`: what LiveCode told the voice model (recordings only) |
| `agent` | `user` | `content` |
| `agent` | `assistant` | `thinking`, `content`, `toolCalls: [{id, name, arguments}]`, `usage`; `model` and `stopReason` when known |
| `agent` | `tool` | `toolCallId`, `name`, `isError`, `content` |

Without a recording, `training.voice` holds the settled spoken lines only. `echo` marks a
line that adds nothing to the host's transcript: `request` (it repeats the request),
`result` (it reads out a result the host already shows) or `filler` (a brief
acknowledgement while work runs). Agent ids are the host's own; a result is paired with its
call by id, or, in a log without ids, with the oldest open call of the same name. Codex CLI
reports `usage` as zeros: the rollout does not keep it.

### Fine-tuning JSONL

Beside each `<name>.json` the export writes model conversations in the OpenAI chat
fine-tuning format, one `{"messages": [...], "tools": [...]}` sample per line
(`FineTuneSample` in `export-format.ts`). Pi, Claude Code and DSH write a file only when it
has samples; Codex CLI always writes both, an empty one holding a single blank line.

`<name>.voice.jsonl` has one sample per voice session that has more than its system
messages, built the same way in every host (`buildVoiceSample`):

| Part | Built from |
| --- | --- |
| `system` messages | The voice instructions, then each initial context item, then `Saved memories:` with one `- ` line per memory when the frontend has a memory tool and memories exist |
| `user` and `assistant` messages | Both sides' speech, ordered by when each turn started (Codex CLI keeps the log's order) |
| A delegation | An assistant call to the `delegate` tool with arguments `{text}`, then a `tool` message. Context for that delegation, prefixed `[BACKEND] `, is appended to that `tool` message until the next spoken turn; later context becomes a `system` message. The delegation mode the voice model chose (such as steer or interrupt, or FlexiSLM's `task`, `interrupt`, `cancel`) is not in the voice log |
| A memory edit | An assistant call to the `memory` tool with `{op, text}` (`add` or `remove`) and no `tool` message, as the model was trained |
| `tools` | `delegate`, plus `memory` when the frontend has a memory tool |

The wording is the ChatGPT voice login's: `[BACKEND] ` on delegation context, initial items
as separate system messages. The `openai-realtime` frontend sends `[BACKEND] <channel>:
<text>` and folds initial items into the instructions, and FlexiSLM context has no
delegation id, so it lands as system messages.

`<name>.agent.jsonl` differs by host. Pi and Claude Code write a sample only when the
conversation holds at least one assistant message.

| Host | Samples |
| --- | --- |
| Pi | One sample: the agent's branch as Pi sent it to the model. The system prompt and tools come from the last `livecode-agent-setup` entry; then user messages (images as data URLs; custom messages included, such as `livecode-transcript`, the voice transcript that Pi hides in the chat but sends to the agent), assistant messages with `reasoning_content` and `tool_calls`, and `tool` results |
| Claude Code | One sample: the system prompt and tools from the last relayed agent setup, then Claude Code's transcript |
| Codex CLI | One sample projected from the rollout's `response_item` rows: developer and system text, user messages with images, assistant text, function calls with their raw argument strings (custom tool inputs wrapped as `{input}`) and their outputs. No `tools` and no reasoning |
| DSH | One sample per captured model request whose response committed: input context, system prompt, tools, reasoning, native tool ids and raw argument strings. Requests are captured at DSH's provider-neutral model-input hook, before any route converts them. Failed attempts and interrupted responses are left out, and so is a request with an unresolved attachment, a dynamic tool change or a deferred tool, which chat JSONL cannot represent faithfully (with a warning) |

A recording's agent samples stop at the recording's end. In Pi, Claude Code and DSH their
input may include the session's earlier conversation; Codex CLI keeps only rollout rows from
inside the recording.

Sessions from before capture still export what they have. Without a captured voice setup no
voice sample is made up; without a captured agent setup, Pi's agent sample has no system
prompt and no tools. DSH falls back to the current native conversation, says the exact
requests were not captured, and omits an agent sample whose history holds an interrupted
reply (the native log keeps it).

### DSH native session log

Every DSH export writes `<id>.dsh-session.jsonl`, DSH's own event log in the shape of DSH's
session export: a `{"type": "session", ...}` header line, then one event per line. It is the
agent's full trajectory: reasoning, intermediate assistant messages, tool calls and results
with their raw payloads, approvals, LiveCode's `/live-note` results and the injected voice
transcript. How a voice session appears in DSH's Trajectory tab is in
(`0600`), a recording's included.

A live recording's log covers the whole conversation. Each dataset session's `harness_log`
gives its seq range: from its first utterance (for the first session, from when recording
started) up to the next session's first utterance. Work crossing that boundary appears in
the later range, while its delegation record stays with the original request. DSH fixes the
stop time before it encodes, so agent work after the stop stays out of the recording's
training window; the native log keeps final log-only records that arrived while the last
notes drained.
