# Models

AmphionLive connects voice models through the frontend interface (`harness/provider/`).
A frontend is a protocol adapter, not a single model: `frontend.model` selects a model,
while Azure can route through `frontend.deployment`. Hosts share this interface.

## Supported integrations

| Supported service or model | Connection | Support status |
| --- | --- | --- |
| OpenAI Realtime API | WebRTC / WebSocket | Implemented: realtime speech, interruption and tool delegation |
| Azure OpenAI Realtime API | Shared Realtime adapter | Implemented: Azure protocol option, deployment routing and API-key authentication; live Azure validation remains outstanding |
| Qwen Audio Realtime (DashScope) | WebSocket | Implemented: dedicated protocol handling for audio streaming, server-side VAD and tool delegation |
| Self-hosted `amphionlive-1` | Custom full-duplex WebSocket | Task delegation in coding hosts and voice Q&A in the browser |
| Other Realtime-compatible model services | Configurable endpoint, model and authentication | Configurable through the existing adapter; each service still needs compatibility validation |
| Other custom speech models | Register a frontend provider | Extension interface available; the model's protocol adapter must be implemented |

The built-in frontend IDs are `openai-realtime`, `amphionlive-1` and `amphionlive-1-qa`.
They are not a count of supported models. The Realtime frontend selects OpenAI, Azure or
Qwen wire formats through `frontend.protocol`. Other services must implement the required
Realtime events and audio formats; an OpenAI-compatible text chat API alone is insufficient.

See [voice frontends](../user-guide/voice-frontends.md) for configuration recipes and
[configuration](../reference/configuration.md) for endpoint, model and authentication options.

<a id="amphionlive-v1"></a>

## AmphionLive-1.0

AmphionLive-1.0 listens while it speaks. Use `amphionlive-1` to delegate coding work
or the [browser client](../get-started/hosts/web.md#run-it) for voice Q&A.
Choose a [released checkpoint](../../README.md#models)
and run the native server on a GPU or use an [MLX bundle on Apple silicon](../../mac/README.md#quick-start).
The [SGLang-Omni exporter](amphionlive1/sglang-omni.md) takes native training checkpoints.

| Read | For |
| --- | --- |
| [model_serving/README.md](../../model_serving/README.md) | Serving it: GPU node, environment, checkpoint and base models, server settings, tunnel, connecting a host, recordings, troubleshooting |
| [amphionlive1/batched-engine.md](amphionlive1/batched-engine.md) | The batched server: several calls on one GPU, scheduling, hot swap, draining |
| [amphionlive1/sglang-omni.md](amphionlive1/sglang-omni.md) | Serving AmphionLive-1.0 on SGLang-Omni (9B, 4B, and 1.7B) |
| [amphionlive1/long-session.md](amphionlive1/long-session.md) | Calls longer than the context: user captions and in-place continuation |
| [amphionlive1/conversation-runtime.md](amphionlive1/conversation-runtime.md) | Server-side conversation handling: waiting lines, silence recovery, presenting results |
| [architecture/frontends.md](../architecture/frontends.md#the-amphionlive-1-runtime) | The harness side: the 80 ms frame protocol and the trained contract |

| Frontend | Mode |
| --- | --- |
| `amphionlive-1` | Delegation: the trained prompt and tools; hands work to the coding agent |
| `amphionlive-1-qa` | Q&A for direct frontend use. The four coding hosts map this ID to `amphionlive-1` for delegation. |

The model server and the harness each hold half of the contract the model was trained on:
`model_serving/config/frontend_contract*.json` and `harness/provider/amphionlive1`. A change to one
changes the other in the same pull request; `tests/amphionlive1-contract.test.ts` fails
when they drift.

## Open realtime APIs

Hosted realtime speech models, reached with your own account:

| Frontend | Model |
| --- | --- |
| `openai-realtime` with the ChatGPT voice login | `gpt-live-1-codex`, the default |
| `openai-realtime`, protocol `openai-realtime`, with an API key | OpenAI realtime models |
| `openai-realtime`, protocol `azure-openai-realtime` | Azure OpenAI realtime models |
| `openai-realtime`, protocol `qwen-audio-realtime`, with a DashScope key | Qwen Audio Realtime |

[voice-frontends.md](../user-guide/voice-frontends.md#vendor-recipes) has the configuration for each. A
model that speaks the OpenAI Realtime protocol usually needs only `websocketUrl`, `model` and
a key.

## Adding a model

A model using an existing supported protocol can use the existing frontend with a different
endpoint and model configuration. A model with a new wire protocol needs a new frontend: a `RealtimeFrontend` registered by name, in its own
package under `harness/provider/` when it brings its own protocol.
[frontends.md](../architecture/frontends.md) describes the contract, and
[research](../research/README.md) describes how to show that a change helps across models.
