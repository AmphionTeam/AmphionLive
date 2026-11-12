# AmphionLive

[English](README.md) | [简体中文](README.zh-CN.md)

**Full-duplex voice for natural conversation and real-time interaction.**

AmphionLive is a framework for building full-duplex voice experiences. It brings together
speech models, streaming audio and an extensible interaction layer so an assistant can
listen while speaking, respond to interruptions and keep a conversation flowing.

Use it for voice conversations, connect it to tools and agent workflows, or build new
voice applications. It integrates seamlessly with coding agents you already use, letting
you discuss, steer and follow their work through voice. For example:

```text
You:          The deploy keeps failing on staging. Find out why and fix it.
AmphionLive:  On it.
              (the agent reads logs, traces the error, edits a file, runs the tests)
AmphionLive:  A stale lock file from a cancelled run was blocking it.
              I cleared it, and the deploy is green again.
```

The repository holds both halves:

- **The harness** (`harness/`): an extensible interaction layer, audio engine and host
  integrations, including a browser client and coding-agent plugins. The shared core is
  independent of the host and voice model; connected agents retain their own models,
  tools, permissions and plugins.
- **Model serving** (`model_serving/`): the server for AmphionLive-V1, our own full-duplex speech
  model, which you run on your own GPU.

The training code for AmphionLive-V1 will be published on a dedicated training branch of this
repository (in preparation).

## Models

Support is organized by service and wire protocol. These integrations can select different
models through configuration; the table is not a fixed list of individual model IDs.

| Supported service or model | Connection | Support status |
| --- | --- | --- |
| OpenAI Realtime API | WebRTC / WebSocket | Implemented: realtime speech, interruption and tool delegation |
| Azure OpenAI Realtime API | Shared Realtime adapter | Implemented: Azure protocol option, deployment routing and API-key authentication; live Azure validation remains outstanding |
| Qwen Audio Realtime (DashScope) | WebSocket | Implemented: dedicated protocol handling for audio streaming, server-side VAD and tool delegation |
| Self-hosted `amphionlive-1` | Custom full-duplex WebSocket | Implemented: task delegation and voice-only Q&A (`amphionlive-1-qa`) |
| Other Realtime-compatible model services | Configurable endpoint, model and authentication | Configurable through the existing adapter; each service still needs compatibility validation |
| Other custom speech models | Register a frontend provider | Extension interface available; the model's protocol adapter must be implemented |

Without a frontend configuration, the default is `gpt-live-1-codex` through the ChatGPT
voice login. [Models](docs/models/README.md) explains the integration options and how to add one.

## Hosts

| Host | Guide |
| --- | --- |
| Pi | [docs/get-started/hosts/pi.md](docs/get-started/hosts/pi.md) |
| Claude Code | [docs/get-started/hosts/claude-code.md](docs/get-started/hosts/claude-code.md) |
| Codex CLI | [docs/get-started/hosts/codex-cli.md](docs/get-started/hosts/codex-cli.md) |
| DSH (DeepSeek Harness desktop app) | [docs/get-started/hosts/dsh.md](docs/get-started/hosts/dsh.md) |
| Browser (phone or laptop, Q&A with AmphionLive-V1) | [docs/get-started/hosts/web.md](docs/get-started/hosts/web.md) |

Each guide covers installing, configuring and checking that host. The audio sidecar is
built for Linux x64 and macOS arm64; on Windows, run a terminal host in WSL 2 with WSLg.
[features.md](docs/user-guide/features.md) compares the hosts feature by feature.

## Quick start

From source, with Node.js 22.19+ (or 24+), pnpm 9+ and Rust:

```bash
git clone https://github.com/AmphionTeam/AmphionLive.git && cd AmphionLive
pnpm install && pnpm build
pnpm audio:package          # builds the audio sidecar for this machine
```

Then load the harness into your host as its guide says, and run `/live` to start talking.
[from-source.md](docs/get-started/from-source.md) has every step, including a prompt that
lets a coding agent do the setup for you. To use AmphionLive-V1, start its server first
([model_serving/README.md](model_serving/README.md#quick-start)) and point the `frontend` at it:

```json
{"frontend": {"provider": "amphionlive-1", "websocketUrl": "ws://127.0.0.1:8765", "voice": "serena"}}
```

## Talking to it

| You want to | Say or do |
| --- | --- |
| Start work | "Add a retry to the upload function." |
| Add to the running task | "Also log each retry." |
| Change course | "No, I meant the download function." |
| Stop the task | "Cancel.", "Stop.", "Never mind.", "算了，别做了" |
| Check progress | "What are you doing right now?" |
| Cut the voice off | Start talking; it stops speaking. |

Push-to-talk, typed input, agent notices and the other switches are in
[switches.md](docs/user-guide/switches.md).

## Repository layout

```text
harness/
  core/            session logic every host shares: hand-off, steering, pacing, notices, memories
  controller/      the /live command for the terminal hosts
  hosts/           pi/  claude-code/  codex-cli/  dsh/  web/
  provider/        realtime/ (OpenAI, Azure, Qwen)  amphionlive1/ (our model)  codex/
  audio-io/        the Rust audio sidecar: capture, echo cancellation, playback, devices
  recording/       session recording, voice logs, export of sessions as datasets
model_serving/
  amphionlive1/    the AmphionLive-V1 server: streaming engine, batched engine
  conversation/    server-side conversation handling
  config/          the trained frontend contracts and base-model paths
docs/              get-started/  user-guide/  models/  architecture/  research/  contributing/
tests/             harness tests; model_serving/tests/ holds the model's
```

## Research built on AmphionLive

AmphionLive is a base for research on full-duplex voice agents, from our group and the
community: harness changes that should hold across models, and model changes that make
full-duplex conversation more capable and more natural. Data and benchmarks live in the
sibling project EmiliaDuplex. [docs/research](docs/research/README.md) explains where your
work fits and how to send it back.

| Paper | Authors | What it adds to AmphionLive |
| --- | --- | --- |
| *Yours here*: add a row in the pull request that brings your work in | | |

## Documentation

| You want to | Start with |
| --- | --- |
| Use it | [Install](docs/get-started/install.md), [your host's guide](#hosts), [talking to AmphionLive](docs/user-guide/voice.md), [troubleshooting](docs/get-started/troubleshooting.md) |
| Configure it | [Switches](docs/user-guide/switches.md), [voice frontends](docs/user-guide/voice-frontends.md), [configuration reference](docs/reference/configuration.md) |
| Serve the model | [model_serving/README.md](model_serving/README.md), [models](docs/models/README.md) |
| Build on it | [Architecture overview](docs/architecture/overview.md), [hosts](docs/architecture/hosts.md), [frontends](docs/architecture/frontends.md), [research](docs/research/README.md) |
| Contribute | [CONTRIBUTING.md](.github/CONTRIBUTING.md), [development](docs/contributing/development.md), [testing](docs/contributing/testing.md) |
| Find any doc or term | [Documentation map](docs/README.md), [glossary](docs/glossary.md) |

## Contributing

Start with [CONTRIBUTING.md](.github/CONTRIBUTING.md).

## License

AmphionLive is licensed under the [MIT License](LICENSE).
Third-party components retain their respective licenses, including the DSH pet
animations' `LICENSE.dsh-pet` in `harness/hosts/dsh/assets/pet/`.
