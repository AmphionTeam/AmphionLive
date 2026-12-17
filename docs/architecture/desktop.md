# How AmphionLive Desktop controls a Mac

Say “Switch to the YouTube tab.” Chrome already knows the titles of your
open tabs. All the voice model needs to do is choose **switch to tab** and
supply **YouTube**. Your Mac can find the tab locally, check it and select it.
The titles of the other tabs stay on your Mac.

Now ask “Which of these headphones costs less?” The answer depends on the
prices on screen. Desktop can ask a vision model to compare them, with your
permission. This distinction shapes the demo. Common commands take the short
path, and you choose when to share the screen for a specific task.

[Install the macOS app](../get-started/hosts/desktop.md) · [Start the voice server](../../model_serving/voice_control/README.md#start-the-server) · [Try Chrome](../get-started/hosts/desktop.md#try-chrome)

> [!WARNING]
> This research preview demonstrates low-latency voice control. We’ve tested the end-to-end demo only in Chrome.
> The model may mishear you.

## Which model handles a request?

**AmphionLive-VoiceControl-9B** takes microphone audio directly. It writes a
reply, requests a named tool, or delegates a task that needs the screen. There
is no external speech recognizer or transcript router in the native path.
**[Qwen3-VL-4B-Instruct](https://huggingface.co/Qwen/Qwen3-VL-4B-Instruct)**
is the demo's optional vision backend. Connect it using an
[image-capable Chat Completions endpoint](../get-started/hosts/desktop.md#optional-visual-tasks).
It can read visible content, return an answer or propose the next action.
The Swift app checks the target and permissions and performs the action.
Only Chrome has been tested end to end. Other app profiles are experimental.

```mermaid
flowchart TD
    Orb["Desktop orb"] -->|Audio or text| Voice["VoiceControl-9B"]
    Voice -->|Reply| Bubble["Speech bubble"]
    Voice -->|Tool call| Mac["Swift session on Mac"]
    Mac -->|Direct tool| Check["Target and approval checks"]
    Mac -.->|After sharing consent| Vision["Qwen3-VL-4B-Instruct"]
    Vision -->|Action proposal| Check
    Vision -->|Answer| Result["Screen result"]
    Check -->|Local controls| Apps["Chrome, Finder and more"]
    classDef voice fill:#e0efff,stroke:#2572ce,color:#143a66
    classDef vision fill:#fff1d9,stroke:#b66914,color:#6a3700
    class Voice voice
    class Vision vision
```

| Say this | Expected route | What to check |
| --- | --- | --- |
| “Who are you?” | VoiceControl streams `reply.text` | The reply appears above the orb. |
| “Open GitHub.” | `open_website` with site `GitHub` | One tab opens at `https://github.com/` in the active browser. |
| “Switch to the YouTube tab.” | `switch_to_tab` with title `YouTube` | Chrome prefers an exact title, then the first matching tab in its front window. |
| “Open the first link.” | `open_link` with position `first` | Desktop looks for a visible content link in the accessibility tree. |
| “Click on the first video.” | `open_video` | A supported video link opens. The site controls autoplay. |
| “Pause the video.” | `video_playback` with action `pause` | Desktop checks the current player control before acting. |
| “Open the Applications folder.” | `open_folder` in Finder | Finder shows Applications in the active window when available. |
| “Close the window.” | `close_window` in Finder | Only the verified window closes. Finder keeps running. |
| “Which headphones are cheaper and by how much?” | `delegate` to the vision model after consent | With both prices visible, check **Screen result** against the page. |

These are expected tool choices. The model can choose a different tool or
produce an incomplete call. **Working…** means a call has started. A
`tool.result` with `done` can mean the Mac dispatched the action. To verify
success, check the selected tab, page, player or folder.

## Why the action can start before the reply

[VoiceControl-9B](https://huggingface.co/AmphionLive/AmphionLive-VoiceControl-9B)
shares the streaming encoder and 9B backbone of AmphionLive-1.0-9B. We
started a separate Stage 3 run from the final Stage 2 checkpoint. We used
[EmiliaDuplex-Compact](https://huggingface.co/datasets/AmphionLive/EmiliaDuplex-Compact)
and additional paired dialogues. On turns with both a tool call and a reply,
we put the call first. Text goes directly to the screen, so the model can
write it at decoder speed and skip speech synthesis.

```mermaid
sequenceDiagram
    participant U as You
    participant V as VoiceControl
    participant M as Mac
    U->>V: Open GitHub
    V->>M: Complete open_website call for GitHub
    M->>M: Validate target and check approval
    opt Manual approval
        M-->>U: Open github.com?
        U->>M: Allow once
    end
    M->>M: Send the browser request
    M-->>V: Tool result
    V-->>U: Short on-screen reply
```

In one [replay of “Open GitHub”](../../harness/hosts/desktop/Tests/README.md#replay-the-desktop-comparison),
the complete call arrived about **0.7 seconds** after speech ended. A person
reviewing the action, opening a browser and loading the page all add time.
A visual task also waits for image transfer and a separate model response.

## From speech to an existing Chrome tab

```mermaid
sequenceDiagram
    participant U as User
    participant D as Desktop
    participant V as VoiceControl
    participant C as Chrome
    U->>D: Switch to the YouTube tab
    D->>V: Stream microphone packets
    V-->>D: tool_call.started
    D-->>U: Working…
    V-->>D: switch_to_tab with title YouTube
    D->>C: Read tab titles locally
    alt Matching title
        opt Manual approval
            D->>U: Review the selected target
            U-->>D: Allow once
        end
        D->>C: Recheck target and select tab
        C-->>D: Confirm selection
        D-->>V: tool.result with done status
    else No matching title
        D-->>U: Show the issue
        D-->>V: tool.result with failed status
    end
```

The native client connects to `/v1/voice-control` on loopback, typically
through an SSH tunnel to a CUDA host. Desktop validates the server's model
and tool list before starting the mic. It streams 20 ms packets of 16 kHz
mono PCM. **Text only** sends silence and typed input.

The default prompt keeps the original coding assistant role. Add
`--identity amphionlive` for the optional introduction. The server uses
Silero for voice activity and sends audio features directly to the Thinker.
Each new generation needs recent speech, a typed message or an outstanding
tool result. A result can elicit a text reply only. Desktop independently drops
remote tool requests if four seconds have passed without local input. Stop
remains available. Speech detection cannot tell who is speaking.

The native server uses the repository's `amphionlive1` audio encoder and a
single-row `BatchedThinker` with CUDA graphs. It omits the Talker. Text and
XML tool calls run at decoder speed, independent of the 80 ms audio frames.
The yield head continues processing audio with a learned null state during
generation and the Thinker's state while idle.

Only a complete, validated `tool_call` can enter the local action provider.
A malformed call generates a server warning and `tool_call.rejected`. The
progress event alone never runs a tool. An interruption can cut a reply short
while a site is opening. **Stop** cancels pending work, including queued
site opens. It cannot reverse an action already sent to an app.

## What changes when you switch apps?

The Mac supplies a catalog of allowed functions in `session.start` and a
subset for the foreground app in `context_tools`. Chrome gets tab, link and
playback controls. Finder gets folder and view controls. Switching apps sends
`session.context` over the same WebSocket. Desktop waits for `session.updated`
with the new tool list. A fresh prompt replaces the previous conversation,
and stale calls, reviews and replies expire.

Two windows in the same app share a prompt. The provider still checks the
specific target before dispatch. The voice service receives a coarse app
profile. Desktop keeps the detected process IDs, tab titles, paths and page
URLs local. Anything you say or type goes to the selected voice service.
The native prompt includes the trained `memory` definition. This bridge
supplies no saved memories and writes none.

## When does Desktop send a screenshot?

A delegated screen task requires a configured vision endpoint, **Screen sharing
permission**, macOS screen capture permission and consent for that
task. An unresolved ordinal link can also take this path if no click has
occurred and the target has stayed the same. A missing tab or ambiguous
named link stops locally.

Each vision request includes a fresh image of the **entire main display**
except AmphionLive. The planner also receives the task and, for multi-step
work, recent observations. Close sensitive windows before sharing. A read-only
comparison lets the planner answer or report a blocker. For an action,
Desktop checks the latest screen and the [approval mode](../get-started/hosts/desktop.md#approval-modes)
before dispatch. The loop has a 16-step limit and a 120-second deadline.

Desktop shows the answer under **Screen result**. The voice model gets a
status receipt. It receives neither the screenshot nor the visual answer.

## Components and alternatives

| Component | Implementation |
| --- | --- |
| Web controls | [WebControls.swift](../../harness/hosts/desktop/Sources/WebControls.swift) opens the bundled [Web host](../../harness/hosts/web/serve.mjs) for [connection settings and practice](../get-started/hosts/desktop.md#practice-offline). Live microphone packets go directly from Desktop to the voice endpoint. |
| Native voice server | [VoiceControl setup and protocol](../../model_serving/voice_control/README.md) covers the Hugging Face release, streaming encoder, local WebSocket and SSH tunnel. |
| Hosted voice option | The [AmphionLive-1.0 adapter](../../model_serving/voice_control/HOSTED.md) forwards audio to a trusted service, discards speech output and uses a fixed tool list. The Mac still checks each target. |
| Local routing | [Session.swift](../../harness/hosts/desktop/Sources/Session.swift) handles events and reviews. [AppProfile.swift](../../harness/hosts/desktop/Sources/AppProfile.swift) filters [tool definitions](../../harness/hosts/desktop/Sources/DesktopTools.swift). |
| Native tools | [Providers.swift](../../harness/hosts/desktop/Sources/Providers.swift) selects the executor. [BrowserLinks.swift](../../harness/hosts/desktop/Sources/BrowserLinks.swift) resolves visible links. [NativeCommand.swift](../../harness/hosts/desktop/Sources/NativeCommand.swift) and [Navigation.swift](../../harness/hosts/desktop/Sources/Navigation.swift) handle app commands and navigation. |
| OpenSkydive | The [build script](../../harness/hosts/desktop/Scripts/provider.sh) compiles the macOS driver, semantic targeting, screen fingerprinting and input resampler from the [pinned submodule](../../.gitmodules). No separate OpenSkydive server is needed. |
| Optional vision | [VisualPlanner.swift](../../harness/hosts/desktop/Sources/VisualPlanner.swift) calls a [configured image-capable Chat Completions endpoint](../get-started/hosts/desktop.md#optional-visual-tasks). |
| Optional Freefall | [Freefall MCP](../get-started/hosts/desktop.md#optional-freefall-mcp) replaces the native provider with reviewed app launches and local stop only. Check Freefall's own screen and provider settings. |

For validation, run the [offline checks and speech probes](../../harness/hosts/desktop/Tests/README.md).
The probes measure model routing. Use the [live walkthrough](../get-started/hosts/desktop.md#try-chrome)
to verify the actual effects in Chrome.
