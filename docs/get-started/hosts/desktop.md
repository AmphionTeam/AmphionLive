# AmphionLive Desktop for macOS

Say **“Open GitHub”** to the blue orb. Review the website and choose **Allow once**.
Desktop opens the site in Chrome. You can keep talking while it works and read
replies above the orb.

Start with [offline practice](#practice-offline) to try the interface, or
[connect a voice model](#start-a-voice-session) to control your Mac.

Keep **Manual approval** on while you learn what the model hears.

> [!WARNING]
> This research preview demonstrates low-latency voice control. We’ve tested the end-to-end demo only in Chrome.
> The model may mishear you.

## What do I need?

The demo uses [AmphionLive-VoiceControl-9B](https://huggingface.co/AmphionLive/AmphionLive-VoiceControl-9B)
for speech. It picks a tool for the app in front. Your Mac already knows how to
open a URL, find a tab or scroll, so those commands need no screenshot.
A question about what is on screen needs an extra step.

```mermaid
flowchart TD
    V["VoiceControl-9B hears your request"]
    V -->|"Open GitHub"| A["Mac checks the website and approval"]
    A --> B["Chrome opens GitHub"]
    V -->|"Which headphones cost less?"| C{"Share the screen for this task?"}
    C -->|Yes| D["Qwen3-VL-4B reads the visible prices"]
    D --> E["Read the answer in Screen result"]
    C -->|No| F["Stop without sending an image"]
```

For the Chrome walkthrough, set up only the voice model and **App control**.
For [visual tasks](#optional-visual-tasks), the demo also connects to
Qwen3-VL-4B-Instruct. See [how Desktop chooses a tool](../../architecture/desktop.md)
for the model design, supported actions and data flow.

## Install

This source preview needs macOS 14 or later and Node.js 22.19+ for **Web controls**.
If you have a local disk image, open **AmphionLive.dmg** and drag **AmphionLive** to
**Applications**. Eject the image and open the installed copy before requesting
permissions. Opening the app on a read-only image shows the install guide.
Local builds use an ad hoc signature. Rebuilding or moving an app can require
a fresh approval.

<p align="center"><img src="../../assets/desktop/install.png" width="338" alt="AmphionLive installation guide with a draggable app icon and Applications folder"></p>

Launching another copy of Desktop brings the running orb forward without
restarting voice. Quit the old version with its power button before switching
builds. Desktop's auto approval covers prompts inside AmphionLive. macOS app
permissions are separate.

To build from source, install Apple's Command Line Tools and Python 3. Run
these commands from the repository root.

```bash
git submodule sync -- harness/hosts/desktop/ThirdParty/OpenSkydive
git submodule update --init --depth 1 -- harness/hosts/desktop/ThirdParty/OpenSkydive
make -C harness/hosts/desktop run
```

The blue orb opens near the bottom right. Choose **EN** or **中文** for the
interface and voice prompt.

### Practice offline

Click **Web controls** on the orb. Desktop starts the local
[AmphionLive Web portal](web.md) on demand and opens it in your default
browser. The link goes to **Settings → Audio front end → Local setup →
AmphionLive Desktop**. Keep the private setup link on this Mac. Quitting
Desktop stops the portal it launched.

Choose **Practice offline in Web browsing**. In the 4Hz preview, try
**Open pricing**, **Scroll down**, **Scroll up**, **Go back** and **Go forward**. These
buttons exercise the preview without a voice model, microphone, screenshot
or control of your other windows. Return to the orb for live control.

<p align="center"><img src="../../assets/desktop/practice-controls.png" width="490" alt="Offline Web browsing practice with controls for pricing, scrolling and going back"></p>

### Set up app control

Choose **控制权限** or **App control** in the orb. This sends the standard macOS
request and shows a floating guide. On macOS 27.3, **Open Settings** goes to
**Privacy & Security → System & App Protection Override**. Click **+** and select
**AmphionLive** under **Recently Requested**. If it is missing, click **Choose App…**
and drag the app icon from the guide into the file picker. **Show in Finder**
reveals the running copy. On older systems, use the app list named in the guide.

<p align="center"><img src="../../assets/desktop/control-en.png" width="338" alt="App control guide showing the installed app, Open Settings and Show in Finder"></p>

Review the scope in macOS before approving. [Apple describes app-specific access](https://support.apple.com/en-us/149699).
Some system-wide shortcuts can be unavailable with limited access. The guide
does not approve any permission or turn on the microphone or screen capture.
The card closes automatically when macOS reports full Accessibility access.
Close it manually after choosing limited access or to defer setup.

### Build an installer

With Python 3 in a virtual environment, run the following from the project root.

```bash
python3 -m pip install dmgbuild==1.6.7
make -C harness/hosts/desktop dmg PYTHON=python3
```

The build produces `harness/hosts/desktop/.build/AmphionLive.dmg` locally. It
checks the Finder layout and verifies the signed app on the image and after a
copy into a temporary directory. This step does not install the app on your Mac.

## Start a voice session

To reproduce the demo, use the [native server settings](../../../model_serving/voice_control/README.md#start-the-server)
and the [spoken command replay](../../../harness/hosts/desktop/Tests/README.md#replay-the-desktop-comparison).
The model keeps its original coding assistant role by default. Add
`--identity amphionlive` on the GPU host for an AmphionLive introduction.

Choose a voice connection. The native model supports the full command set
and refreshes the available tools as you switch apps. The hosted option
uses a smaller, fixed tool list.

| Voice model | Start first | Default Desktop API endpoint |
| --- | --- | --- |
| [AmphionLive-VoiceControl-9B](https://huggingface.co/AmphionLive/AmphionLive-VoiceControl-9B) | [Native server and SSH tunnel](../../../model_serving/voice_control/README.md#start-the-server). Setup downloads the merged model and encoder. | `ws://127.0.0.1:8768/v1/voice-control` |
| AmphionLive-1.0 | [Local adapter](../../../model_serving/voice_control/HOSTED.md) for a compatible hosted service | `ws://127.0.0.1:8769/v1/voice-control` |

1. Open **Web controls**. In **AmphionLive Desktop**, select **Voice model**,
   enter the **Desktop API endpoint** and its local **Connection key**, then
   choose **Save connection**. The browser's own voice endpoint uses a
   different protocol. Keep the hosted provider key in the adapter.
2. Return to the orb. Confirm the language and [approval mode](#approval-modes).
   Every launch starts in **Manual approval**.
3. Click **Start voice**. The app opens the microphone after verifying the
   server. Desktop plays the same start and stop chimes as AmphionLive Web
   when the microphone turns on and off. The panel stays open to show progress,
   replies and errors. Use **Text only** to test commands with the microphone
   off. Click **Disconnect** to end the session.

<p align="center"><img src="../../assets/desktop/web-connection.png" width="570" alt="Web controls for choosing the Desktop voice model, API endpoint and connection key"></p>

The orb and local Web portal share the Desktop connection and language.
Opening **Web controls** uses the orb's language. A language change in the
local portal reaches the idle orb. Changes made during a session apply after
disconnecting. Approval mode, microphone use and screen sharing stay under
your control in Desktop.

### Try Chrome

Start in a separate Chrome window with a YouTube tab open. Grant
[app control](#set-up-app-control) for Chrome. Keep the page visible and
check what changes after each step.

| Say | Look for |
| --- | --- |
| “Open GitHub” | A new GitHub tab opens. |
| “Search GitHub for Amphion” | Search results appear. Wait for them to load. |
| “Open the first link” | The first visible content result opens. |
| “Scroll down once”, then “Go back” | The page moves, then the search results return. |
| “Switch to the YouTube tab” | Chrome selects an existing tab. |
| “Click on the first video”, then “Pause the video” and “Play the video” | With video results in view, the player opens. Check playback after each request. |

To try two requests in a row, say **“Open GitHub”** and then **“Open YouTube”**
while the first is waiting for approval. Review both destinations. The second
request should stay queued until the first is handled.

### Approval modes

| Start with Manual approval | Review the next request |
| :---: | :---: |
| <img src="../../assets/desktop/setup-en.png" width="309" alt="Blue orb with Start voice, Web controls and Manual approval selected"> | <img src="../../assets/desktop/queued-sites.png" width="309" alt="Review a GitHub website request with another request queued and Stop available"> |



| Mode | Native actions | After you approve screen sharing for a task |
| --- | --- | --- |
| **Manual approval** (default) | Review every action. | Review each action. |
| **Auto approval** | Run routine actions immediately, including verified Chrome and Finder closes. Review uncertain requests. | Review each action. |
| **Full access** (not recommended) | All supported actions run immediately, including verified closes. | Clicks and double-clicks run automatically for this task. Other actions still need review. |

**Allow once** approves only the displayed request. In Manual mode,
**Allow & switch to Auto** approves the displayed request and enables
Auto for subsequent routine actions. Freefall keeps manual review. A review
expires after 30 seconds. Every mode keeps local target checks, macOS
permissions and a separate screen-sharing decision for each visual task.
The mode is local to the app and resets when you quit.

In the same browser window, Desktop can queue up to three more distinct
website opens while one is running. A count appears beside the current
review or activity. Each recognized site goes through the current approval
mode in order. A voice interruption can end the robot’s reply while the
first open continues. Use **Stop** to cancel pending opens. Declining a
review, a timeout, a failed dispatch or changing the target window also
clears waiting opens. Clicks, searches and closes do not join this queue.

A red **Stop** button appears beside the robot while a task is active, even when
the panel is collapsed. It cancels pending work and keeps the voice connection
open. It cannot undo an action already sent to another app. If the microphone
was enabled, it stays on. Native VoiceControl also
clears queued replies by starting a fresh context. On static connections the
next operation requires approval. Choose **Disconnect** or the power button on
the idle robot to end the session. Pressing **Esc** twice within one second
also disconnects when macOS delivers the keystrokes.

For a smaller set of tools, launch the fixed English demo from the repository root.

~~~bash
AMPHION_QUICK_TOOLS=1 make -C harness/hosts/desktop run
~~~

This exposes six tools with no parameters. They open Chrome, open GitHub,
scroll down, switch to the next tab, go back or stop. The app checks the same
permissions and targets.
For comparable [synthetic tests](../../../harness/hosts/desktop/Tests/README.md)
pass the generated `fixed-tools.json` to the demo probe. Start normally to restore
the full tool set.

## Commands

The default provider uses the pinned [OpenSkydive driver (now Moss-glide)](https://github.com/obangw/Moss-glide/tree/2de93922ace80a3ff21c7ed04f5dfb50992c023f)
driver and native macOS controls. It targets the running browser, preserving
its active profile. A direct command needs no screenshot. The model chooses a
tool. Desktop checks its arguments and the current target before running it.

| Front app | Try saying |
| --- | --- |
| Any | “Open Chrome”, “Open Finder”, “Open Calculator”, “Stop the current task” |
| Chrome | “Search GitHub for Amphion”, “Open the first link”, “Click Documentation”, “Go back”, “Reload this page” |
| Chrome | “Switch to the YouTube tab”, “Click on the first video”, “Pause the video”, “Play the video” |
| Chrome | “Open a new tab”, “Switch to the next tab”, “Scroll to the bottom”, “Zoom in”, “Close this tab” |
| Safari and other supported browsers | “Open Wikipedia”, “Go forward”, “Open a new window”, “Close the window” |
| Finder | “Open the Applications folder”, “Switch to list view”, “Go back”, “Close the window” |
| Preview | “Go to the next page”, “Zoom out” |
| Notes or TextEdit | “Scroll down once”, “Open the find bar” |

App launches are limited to Chrome, Safari, Finder, Preview, Notes, TextEdit and
Calculator. Folder commands accept Applications, Utilities, Desktop, Downloads,
Documents or Home. In browsers, the model can choose from 32 home pages, a bare
public domain, or search on Google, GitHub, YouTube, Wikipedia, Bing, Reddit,
Amazon, Hacker News, Stack Overflow or arXiv. A search sends the query to the
chosen site. Choose **Manual approval** to review search text before sending it.

**Auto approval** covers app launches, known sites in a supported browser,
ordinary searches, supported same-site content links, navigation, scrolling,
opening tabs and windows, and Finder folder and view changes. For “open the
first link” or “open the second link,” Desktop favors visible content headings
over navigation, tags and bylines. For “open Issues,” it recognizes labels
such as “Issues (24)” and accepts a distinctive phrase from a longer title.
Multiple links to one address count as one result. If equally good labels
lead to different destinations, say a longer phrase.
Unfamiliar domains, sensitive-looking searches and cross-site links
require review. Unsupported or ambiguous targets can be blocked. macOS still
controls access to each app.

### Customize the prompt

If the model chooses the wrong action, first repeat the command in **Text only**
with the same app in front. Check the available [tools for that app](../../../harness/hosts/desktop/Sources/DesktopTools.swift).
A prompt can help the model choose an existing tool. Adding a new capability
also requires a tool definition and an executor on the Mac.

On the GPU host, edit the English or Chinese entry of `DESKTOP_PROMPT` in
[`runtime.py`](../../../model_serving/voice_control/runtime.py). For example, if
“go back” is confused with scrolling, try adding “Use browser_navigation with
direction back to return to the previous page.” Restart the native server
with `--desktop-prompt --fast-start` and rerun the
[spoken comparison](../../../harness/hosts/desktop/Tests/README.md#replay-the-desktop-comparison)
before trying live actions. Check both the command you changed and unrelated
commands. Prompt changes can affect either.

### Finding tabs and videos

Desktop looks for an exact title in the front Chrome window, then the first
tab matching the requested words in tab order. Tab titles stay on the Mac.
Video commands use visible,
supported video links in the accessibility tree. They skip unrelated links
and duplicates. A page can restrict playback after opening a video. For play
or pause, keep the current player visible so Desktop can identify its control.

If an action is blocked, expand the orb and open **Last issue**. The panel
explains whether to change the target or open **App control** for the exact
app copy that is running. Start a fresh command after fixing the problem.

### Closing tabs and windows

With **Stop** visible, Auto can close a verified Chrome tab, Chrome window
or ordinary Finder folder window immediately. Desktop checks Chrome's window,
selected tab and tab order before closing and verifies the result afterward.
It never repeats a close when the result is uncertain. In Finder it checks the focused window and folder.
Closing the last Chrome tab requires a separate window-close request. A window
close includes all its tabs. Desktop leaves save and leave-page dialogs to you.
It has no quit-app or file-deletion command.

Manual asks before closing. Auto also asks for other browsers, an unverified
Finder folder, a hidden Stop control or a pause in a possible close command.
That pause check uses only local audio levels. The model can still mishear
a negative instruction such as “don't close this tab”. Keep Manual enabled
when a mistake could lose work. Full access skips review. All modes recheck
the target immediately before dispatch.

### Switching apps

With native VoiceControl, changing apps refreshes the tools and starts a
fresh conversation over the same connection. Chrome gets browser actions,
Finder gets folder and view commands, and unknown apps get only app launch,
website opening and Stop. Pending reviews and replies expire. Hosted and
fixed-tool sessions keep the same tools with local target checks. See
[app context](../../architecture/desktop.md#what-changes-when-you-switch-apps)
for the protocol and privacy details.

### Optional visual tasks

For a request like “Which item on this page is cheaper?”, configure a trusted
vision model that accepts images and function calls through Chat Completions.
The demo uses **Qwen3-VL-4B-Instruct**. Before launch,
set `AMPHION_VISION_URL` to the full endpoint path, `AMPHION_VISION_MODEL` to the model
name and `AMPHION_VISION_KEY` if needed. Use HTTPS or loopback HTTP.

Turn on **Screen sharing permission** in the orb or the warning panel. If macOS
requires access, choose **Open Screen Recording settings** and enable AmphionLive.
Turning on the switch does not send a screenshot or retry a failed action. Repeat
the request and review the sharing prompt. Check the
destination and close sensitive windows before approving a task. Each step sends the
goal, recent observations and a fresh image of the **entire main display**, excluding
AmphionLive, to that endpoint. In Full access the sharing prompt also authorizes
clicks for this task. Manual and Auto ask before each visual action. All modes
check the screen again before acting. The voice model receives only a status
receipt. Screenshots and the visual answer stay out of its conversation.

### Optional Freefall MCP

Use [Freefall](https://github.com/walidboulanouar/freefall) to route app launches to
an existing local Freefall setup. The app uses its stateless HTTP endpoint. It does
not bundle or start Freefall. You can inspect the pinned source with this command.

```bash
git submodule update --init --depth 1 -- harness/hosts/desktop/ThirdParty/freefall
```

Check Freefall's own target, execution mode and screen sharing. Its safety checks
can send screen content to a cloud model. Configure both its brain and MCP process
with `FREEFALL_DECIDER=local` and a local `FREEFALL_PROVIDER`. Set the same random
`FREEFALL_MCP_TOKEN` (32–512 printable ASCII characters without spaces) in the MCP
and app environments. Start `freefall mcp --http 127.0.0.1:8766` and set
`AMPHION_FREEFALL_PORT=8766` before launching AmphionLive.

Choose **Freefall MCP · Review each action** to switch to Manual approval.
Only `open_app` and local `stop_action` are
available. Each launch requires approval. Check the result in Freefall since a dry
run can return a successful dispatch receipt.

## What you see

Drag the robot to move it. Click it to expand or collapse the panel. In a live
session, spoken-style text streams into the robot's speech bubble with no audio
playback. During computer use the bubble shows **Working…**. Tool calls, raw
arguments, execution receipts and planner answers stay out of the dialogue.
Click a long reply to read more. A visual answer opens separately under
**Screen result**. The voice model receives only a dispatch receipt. Desktop
hides the corresponding narration to avoid replacing the answer with a guess.
Review requests and blocked actions reopen the panel.

| On-screen reply | Action in progress |
| :---: | :---: |
| <img src="../../assets/desktop/compact.png" width="325" alt="A short text reply next to the blue orb"> | <img src="../../assets/desktop/compact-working.png" width="325" alt="Working status and Stop beside the orb during an action"> |
Check the target app to confirm an action succeeded.

## Where files go

The build writes the ad hoc signed `AmphionLive.app` under
`harness/hosts/desktop/.build/`. Tool exports are `desktop-tools.json` (native
catalog), `chrome-tools.json`, `hosted-tools.json` and `fixed-tools.json`. To
export another app profile, run the built executable with `--tools --app Finder`.

The local portal saves the Desktop model, endpoint and connection key in
`~/.config/amphionlive/.desktop-connection.json` by default (mode `0600`).
The language is stored alongside it in `.desktop-language.json`. Both follow
the host config directory if you set `AMPHIONLIVE_CONFIG` or `XDG_CONFIG_HOME`.
Keep the files private. The portal never shows a saved key. Enter a new key
when changing model or endpoint, or choose **Forget saved connection** to
remove the saved registration. With no saved connection, a launcher can set
`AMPHION_PORT` and `AMPHION_TOKEN` for that process only.

The voice server receives audio, typed input, tool definitions and status
receipts. For more detail, see [what leaves your Mac](../../architecture/desktop.md#when-does-desktop-send-a-screenshot).

## Known limitations

Use the primary display for scrolling and visual tasks. A changed window can
cancel an action. During a native launch or review, manual input can clear that
context while the voice connection stays open. During other active operations
manual takeover can disconnect the session. Stop cannot undo work already sent.
Voice routing and interruption can fail. Use **Stop** while a task is active.
Simple actions like scrolling can finish before you have time to press Stop.

### Troubleshooting

| Symptom | Try this |
| --- | --- |
| **Web controls** fails to open | Install Node.js 22.19+ in a standard Homebrew or `/usr/local/bin` location, then reopen Desktop. |
| Sites open but scrolling is blocked | Bring the target window forward. In **Last issue**, open **App control** and check access for the running copy of AmphionLive and the target app. |
| **Incomplete action** | The call did not run. Retry one command in **Text only** to separate microphone input from tool routing. |
| A named tab is missing | Check the front Chrome window. Use a distinctive part of the visible tab title. |
| A link cannot be verified | Focus the page and make sure the link is visible. Move the orb if it covers the target. You can also say a distinctive phrase from the title. A visual task requires [separate consent](#optional-visual-tasks). |
| The wrong model appears | Check **AmphionLive Desktop** in **Web controls**. Verify the endpoint and key, then disconnect and reconnect. |

## Verified on

Offline practice and local tests ran on Apple Silicon with macOS 27.3 and Swift 6.4.
The offline suites simulate desktop actions, vision and Freefall. They do not
verify real actions or operating system permissions on your Mac. For the test commands and synthetic speech probe,
see [VoiceControl checks](../../../model_serving/voice_control/README.md#checks).
