# Long-session continuation and user transcription

> The `tools/` evaluation scripts, `docs/bench/long/` raw logs, and legacy CPU harnesses
> referenced in evaluation notes live outside this repository (in EmiliaDuplex).

Both `amphionlive1.batched_server` and single-session `amphionlive1.server` implement two
opt-in extensions:

1. **User transcription (`--user-asr`):** transcribes user speech on the server and emits
   streaming `user.text` events for live captions and continuation history.
2. **Long-session continuation (`--continuation`, off by default):** when the Thinker KV
   cache (`--max-slots`, default `16384` ≈ 21 min) nears capacity, seamlessly resets and
   re-primes the session in place over the same WebSocket and emits `session.continued`.

## Protocol additions

All additions are backward-compatible (older clients ignore unknown event types):

```jsonc
// Streaming user captions: deltas assemble a line; final closes it with the full text
{"type": "user.text", "delta": "帮我看一下", "final": false}
{"type": "user.text", "delta": "这个函数", "final": false}
{"type": "user.text", "delta": "", "final": true, "text": "帮我看一下这个函数为什么会返回空列表"}

// In-place continuation (frame keeps incrementing; context_tokens is history prefilled)
{"type": "session.continued", "reason": "context_limit", "frame": 897, "context_tokens": 258}

// Emitted only when the hard limit forces a handoff mid-reply
{"type": "reply.done", "frame": 949, "reason": "context_limit", "text": "..."}
```

- A caption line finalizes after `--asr-final-ms` (default `800` ms) without new tokens, on
  continuation, or on session close. Language-tag-only outputs emit nothing.
- `final: true` carries the authoritative full `text` (in rare non-prefix-stable
  SentencePiece cases, `text` overrides concatenated deltas).

## User transcription (`amphionlive1/user_asr.py`)

The streaming encoder comes from `nemotron-3.5-asr-streaming-0.6b`
(`EncDecRNNTBPEModelWithPrompt`: encoder → concat 128-dim language one-hot → `prompt_kernel`
1152→2048→1024 → 2-layer 640-dim LSTM RNNT predictor + 13,088-class joint). The duplex model
reads encoder frames before `prompt_kernel`.

- **Priming interaction:** with `encoder_prime_frames: 0`, transcription reuses the duplex
  encoder frames directly. Under the default 76-frame silence priming
  (`encoder_prime_frames: 76`), `--user-asr` runs a second cold streaming encoder pass with
  the same weights to keep captions accurate—include that cost when sizing capacity.
- **`RnntHead` cache:** pure-PyTorch RNNT head folded with the constant language one-hot.
  Loading the 2.5 GB `.nemo` archive takes ~75 s once; the 80 MB head is cached to
  `$XDG_CACHE_HOME/amphionlive-serve/rnnt_head_*.pt` (~0.6 s thereafter).
- **`UserTranscriber`:** pools per-session predictor state and runs CUDA-graphed batched
  greedy decoding (`max_symbols = 6` masked iterations, one host sync per call), matching
  NeMo's greedy rule token-for-token. Controlled by `--asr-language` (default `auto`).

**H20 latency** (1 encoder chunk = 2 frames = 160 ms audio, 50-run median):

| Sessions (`B`) | 1 | 8 | 32 | 64 |
| ---: | ---: | ---: | ---: | ---: |
| p50 / p99 per chunk (ms) | 1.36 / 1.38 | 2.12 / 2.15 | 3.33 / 3.35 | 4.41 / 4.45 |

That adds ~0.7 ms per 80 ms frame at `B = 1` up to ~2.2 ms at `B = 64` (total across all
rows). Disable with `--no-user-asr` when captions are not needed.

**Synthetic accuracy notes** (macOS `say`, 0.5 s leading silence; live human speech and
code-switching were not measured):

| `--asr-language` | Chinese CER (6 utterances, 4 voices) | English WER (6 utterances, 5 voices) |
| --- | ---: | ---: |
| `auto` (default) | 19.8% | 9.9% |
| `zh-CN` | 18.2% | 100% (drops English) |
| `en-US` | 100%+ | 10.1% |

Standard voices (Tingting, Samantha) scored 0–4% error; errors concentrated on novelty
voices dropping the opening clause (reproduced in NeMo offline `transcribe`, inherent to the
`[56, 1]` 80 ms lookahead) and Chinese homophones (for example `缩进` → `缩紧`,
`制表符` → `治表服`).

## Continuation design (`amphionlive1/long_session.py`)

**Why in-place reopen instead of KV eviction.** Dropping middle KV slots in the 8
full-attention layers while keeping the 24 linear-attention recurrent states intact puts the
Thinker in an out-of-distribution hybrid state, pushes RoPE positions past fine-tuned
lengths, and still loses facts outside the retained window (confirmed in H20 `evict` trials).

**Implemented reopen flow (`--continue-method reopen`):**

- **`ConversationLog`:** records finalized user captions, `input.text` inserts
  (`[USER TEXT #n]`, `<tool_response>`), `reply.done` text, and raw tool calls ordered by
  start frame.
- **Quiet-point trigger:** once slots pass `--continue-at` (default `0.9`), waits for no
  active reply, no active tool call, no pending inserts, finalized user caption, and user
  silence (≥ 6 frames after a reply, or ≥ 40 frames otherwise).
- **Hard limit:** `max_len - min(600, max(16, (max_len - soft) / 2))` (`15784` at `16384`,
  leaving room to finish an in-progress tool call). Forces handoff, ends any speaking reply
  with `reply.done reason="context_limit"`, and never cuts mid-tool-call.
- **Reset and prefill:** resets Thinker state (`reset_row` on batched, `GraphedThinker.reset`
  on single-session), restores the system prompt, and prefills recent history up to
  `--continue-budget` (default `2000` tokens, capped at `0.4 × soft - prompt_len`, 1,200
  chars per entry). Frame counter, encoder, Talker voice, and reply IDs continue
  uninterrupted; `session.continued` is emitted.
- **History format (`--continue-format`):** `typed` (default; formats user speech as
  `[USER TEXT #n]`), `turns` (plain user/assistant turns), `system` (appended to system
  prompt), or `none` (reset without history). `--continue-trim` (on by default) drops
  truncated tail turns on forced handoff.

## Evaluation summary and why continuation defaults off

Tested on NVIDIA H20 (`--max-slots 1024`, Q&A mode, 1 Talker, `say` playback asking recall
questions after handoff):

| Condition | English recall | Chinese recall |
| --- | --- | --- |
| `turns` (quiet handoff) | 6/6 correct | Silent (0/3) |
| `turns` + forced handoff + `--continue-trim` | 2/2 correct (0/1 untrimmed) | Spoke old reply, then silent |
| `typed` (`[USER TEXT #n]`, default format) | 2/2 correct | Spoke using history, but swapped user/assistant identity (for example *"我叫王晓明，喜欢绿色..."*) |
| `none` (reset without history) | Spoke, no memory | Spoke, no memory |
| `evict` (327-slot ≈ 26 s window) | Lost earlier facts | Lost earlier facts |

- **Mechanics work:** zero disconnects, backlog ≤ 1 frame, input lag ≤ 52 ms across handoff.
- **Quality gate not yet met:** formatting user speech as `[USER TEXT #n]` (`typed`) fixes
  Chinese silence and `--continue-trim` fixes English forced handoffs, but Chinese identity
  attribution (also seen intermittently on uncontinued baseline calls) needs larger-sample
  validation and speaker framing before enabling by default.

## Coverage, flags, and files

| Capability | Batched server | Single-session server |
| --- | --- | --- |
| `user.text` | Implemented, GPU-verified | Implemented |
| `session.continued` | Implemented, GPU-verified | Implemented (`SingleLongSession`) |
| Talker child exit on parent death | `TalkerPool` parent check + Linux `PR_SET_PDEATHSIG` | `ProcessTalker` `PR_SET_PDEATHSIG` + idle check |
| Recording (`--record-dir`) | Off by default ([batched engine](batched-engine.md)) | On by default (`runs/recordings/`; `--record-dir ''` disables) |

If a client or gateway enforces a call time limit, align it with `--max-slots` and
`--continue-at` so sessions reach continuation before disconnect.

**Flags:** `--user-asr` / `--no-user-asr` (default off), `--asr-language auto`,
`--asr-final-ms 800`, `--continuation` / `--no-continuation` (default off),
`--continue-at 0.9`, `--continue-format typed|turns|system|none`,
`--continue-trim` / `--no-continue-trim` (default on), `--continue-method reopen|evict`,
`--evict-window`, `--continue-budget 2000`, and `--allow-long-overrides` (batched only).
`/status` exposes `long: {continued, user_asr_ms_p50, user_asr_ms_p99}`.

| File | Role |
| --- | --- |
| `amphionlive1/user_asr.py` | RNNT head, CUDA-graphed batched greedy decoder, caption events |
| `amphionlive1/long_session.py` | `ConversationLog`, history formatting, handoff policy, `BatchedLongSessions`, `SingleLongSession`, CLI flags |
| `amphionlive1/batched_engine.py` | Engine hooks (`self.long`) and `/status` metrics |
| `amphionlive1/batched_server.py`, `server.py` | CLI wiring and protocol documentation |

Run server flag and recording tests from the repository root:

```bash
python -m pytest -q model_serving/tests/test_server_flags.py model_serving/tests/test_recording.py
```
