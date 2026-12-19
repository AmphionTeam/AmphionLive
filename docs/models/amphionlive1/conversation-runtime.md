# Server-side conversation runtime

`model_serving/conversation/` is a pure Python standard-library module with no model weights
or GPU dependencies. It deploys in-process inside the hosted account gateway with zero extra
network hops, while model inference runs separately in `model_serving/amphionlive1/`. The
account gateway and hosted executor adapters live outside this repository.

## Responsibilities

| Component | Duty |
| --- | --- |
| `runtime.py` | Model action sequencing, call correlation, cancellation, and legacy waiting/silence recovery |
| `config.py` | Server mode and per-account rollout loaded at startup and fixed per attached session |
| `legacy.py` | Legacy keyword routing and argument completion (unused in `model_native`) |
| `presentation.py` | Spoken phrasing for completed results and waiting lines (never decides whether to call a tool) |
| `capabilities.py` | Capability summary for connected server agents so the model decides when to delegate |
| Gateway | Auth, tenant/session ownership, schema/size validation, dangerous-action approvals, transport |
| AmphionLive | Decides `delegate` / `memory` and arguments in `model_native`; DSH selects concrete tools |

## Modes

| Mode | Dispatch policy | Use case |
| --- | --- | --- |
| `legacy` | Compatibility rules dispatch proactively; native calls are constrained by legacy rules | Explicit compatibility mode; requires user ASR |
| `model_native` | Dispatches only schema-valid model calls verbatim without topic filtering | Executors supporting the correlation `conversation` envelope |
| `shadow` | Executes `legacy` only while logging native calls and divergences | Measuring missed calls and parity without double execution |

In `model_native`:

- Validated model calls dispatch immediately—no waiting on ASR, no ASR intent classification,
  and no re-injecting transcripts to prompt replies. Legacy hosted routing memory, voice
  gating, and waiting timers are not created.
- The server attaches a `conversation` envelope (`session_id`, `turn_id`, `call_id`, `origin`,
  `policy_version`). `turn_id` counts accepted model actions (not ASR utterances).
- Trusted model `frame` values must strictly increase; same-frame replays and late calls are
  rejected, while later frames may repeat identical arguments without a 64-call cap.
- Only executor results matching a registered call are accepted (forged, duplicate, and stale
  results are dropped). After an explicit user stop, one stop confirmation is allowed; the
  web stop button controls the executor directly.

## Deployment and configuration

Applies to gateway deployments embedding `conversation/`. Run the model server separately per
the [model serving guide](../../../model_serving/README.md).

```bash
DUPLEX_CONVERSATION_MODE=model_native
# Only needed for legacy mode or per-account rollout:
DUPLEX_DIRECT_REPLY_TIMEOUT=4
# DUPLEX_CONVERSATION_USERS_FILE=/path/to/conversation-users.json
```

Account override file (server UIDs, not display names):

```json
{"native-test-user": "model_native", "observe-test-user": "shadow"}
```

- Mode and account overrides load at startup (invalid config aborts startup; never let the
  browser choose the mode). Restart the gateway when idle after edits.
- The library defaults to `legacy`; configure `model_native` explicitly. Silence recovery
  timeout (`0.5`–`10` s, default `4` s) applies only to `legacy` and `shadow`.
- Never switch a no-ASR deployment to `legacy` without first enabling `--user-asr` and
  rolling the model server: legacy routing and silence recovery depend on transcripts.
- The standalone model server defaults to `--no-user-asr` (disables only the Nemotron RNNT
  head; the audio encoder still feeds the Thinker). Batched `session.ready` and `/status`
  report `user_asr` and `interruption=model_yield`. Interruption uses model yield plus native
  Silero speech gating (`amphionlive1/speech.py`); browser energy detection updates only the
  listening indicator and clears playback only on a server `yield`.

## Call transcript in delegations

The coding agent receives a chronological summary of recent call transcripts and the current
delegation (referencing the transcript when identical, or keeping both when wording differs
to preserve reply-language cues). Without ASR, only transcripts received by the gateway or
client appear.

All four AmphionLive-1.0 sizes keep the trained `delegate(text, kind)` schema and tag emitted
calls with `delegate_mode: steer`. The gateway preserves raw model frames for diagnostics and
normalizes dispatched copies to `kind: task` (so `interrupt` or `cancel` does not replace or
cancel an active task).

Web DSH workers build the same format from `conversation_context`. Build from a worker base
image that includes the call-snapshot callback and verify in an isolated workspace before
rolling worker pools:

```bash
pnpm --filter @amphionlive/core build
docker build -f model_serving/hosted/Dockerfile \
  --build-arg HOSTED_BASE_IMAGE=your-current-worker-image \
  -t amphionlive-dsh:voice-events .
```

## Spoken tool results and follow-up turns

- **Server-agent capabilities:** when a server agent is connected in `model_native`, its
  web/workspace capability description is added so the model answers general questions
  directly and delegates live lookups or workspace tasks without restoring keyword routing.
- **Direct spoken conclusions (`result_speech: true`):** when the batched server advertises
  `result_speech: true` in `session.ready`, a matching gateway may attach `spoken` (1–600
  chars) to terminal `input.text` (`role="tool"`, `done` / `failed` / `stopped` only). Short
  verified answers speak through the Thinker/Talker without being rewritten into generic
  "check the screen" filler, while normal `yield` clears unfinished speech and full sources /
  URLs remain in the task card.
- **User follow-ups (`tool_call_frame`):** after validating the executor's `conversation`
  envelope, the gateway calls `runtime.tool_input_origin(link, frame)` and attaches the
  originating integer `tool_call_frame` to `input.text` (`role="tool"`). Before reading a
  correlated result, the model checks microphone activity via Silero (3 consecutive quiet
  frames split turns; 8 voiced frames = 640 ms confirm a new utterance). If a new turn began
  after `tool_call_frame`, the model emits `input.deferred` (`tool_call_frame`,
  `reason="new_user_turn"`) while keeping the result on the task card. Because detection is
  acoustic, longer backchannels can occasionally trigger deferral.

## Diagnostics, limitations, and tests

Hosted automatic waiting phrases are not injected into the voice model (avoiding repeated
"still checking" filler); task-card progress, final results, and explicit user follow-ups
remain active.

- `conversation_policy`: active session mode and policy version.
- `conversation_invalid_call` / `conversation_duplicate_call`: schema rejection or stale-frame replay.
- `conversation_uncorrelated_result` / `conversation_stale_result`: executor mismatch or late result.
- `conversation_shadow_turn`: legacy classification vs observed native `delegate`.
- `voice_direct_reply_retry`: single silence recovery in `legacy` only (must never appear in `model_native`).

**Limitations:** the `conversation` envelope handles correlation only (not auth, tenant
isolation, or approvals); models still expose only `delegate` / `memory`; native missed calls
on live lookups (such as weather or directions) and occasional missed replies on overlapping
barge-ins remain known limitations. Before rolling back to `legacy`, enable `--user-asr`.

Run conversation tests from the repository root:

```bash
python -m pytest -q model_serving/tests/test_conversation.py
```
