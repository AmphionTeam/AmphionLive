# Browser client

Talk to AmphionLive-1.0 from a browser on a laptop or a phone, with nothing installed but
Node.js. The client lives in `harness/hosts/web`; it is plain HTML and JavaScript, with no
build step.

For a voice-only Q&A call, connect the browser to the model server. To work on files
by voice, turn on [local delegation](#delegation-on-this-computer) with Pi, Codex CLI, or DSH.

## Run it

1. Start the model server on a GPU node and open the tunnel to it, as in the
   [model guide](../../../model_serving/README.md#quick-start). The server listens on
   `ws://127.0.0.1:8765` by default.
2. On the machine with the browser:

   ```bash
   amphionlive
   ```

   The [source installer](../from-source.md#install-with-the-script) puts the command in
   `~/.local/bin`. From a checkout you can also run `node harness/hosts/web/serve.mjs` at the
   repository root, with no build step.

3. Open the web link printed in your terminal (`http://localhost:8790/app/` by default), tap
   the orb (or **Start conversation**) and allow the microphone.

## The page

The left sidebar (a tab bar at the bottom on a phone) has four parts; the **AmphionLive**
wordmark at the top left goes back to Chat. At the top right are **Language** and two chips:
- **Audio front end:** AmphionLive-1.0, and whether it answers.
- **Agent backend:** the computer, server agent or host on this computer that does delegated work.
  Only one backend is active at a time.

Each chip opens its part of Settings. A part that is down shows a red ✕; one that is not set up
shows a grey ✕ (**Not configured**).

| Part | What is there |
| --- | --- |
| **Chat** | One stream holds the replies, your captions, the tools the assistant used and the backend's task cards (steps, files, output) as they arrive; the box under it (**Paste code or text while speaking**) sends pasted text without reading it aloud. The **Delegation ability** switch hands tasks to a backend; it is off until one is connected |
| **Scenes** | **Demos** (web browsing, a game, voice cloning, a blank project), **Service calls** (a store drawn at random from the 80 in the conversation's language; **Draw another** changes it; the description says who you are and who the assistant is) and **My scenes** (folders on this computer). Each has a **Description**, and tabs for its page, its **Configuration** (each tool pretty-printed as the system prompt gives it, then the verbatim system prompt) and its source files |
| **Settings** | **Audio front end** (model, voice, voice clone, voice control, captions, audio; Local setup's model server when it is available; on this computer the Model card also picks the hosts' voice model, with their voice and prompt language) and **Agent backend** (connected computers, the server agent, the hosts on this computer). **Account** (keys, call history, memories, devices) is there only on the online service |
| **About** | What AmphionLive and each feature do; the voice model reads the same entries |

The orb is the call. On the Chat page it is large, and you tap it (or **Start conversation**) to
start. In a call it sits above the conversation and moves with the voice of either side. Mute and
**End** are under the text box. **Settings → Audio front end → Orb** picks its look:
- **Breathing disc** (the default): blue while you talk, violet while the assistant talks; four dots rest on it while
  no call is on.
- **Four bars:** a dark disc whose bars dance with speech and rest as dots.
- **Sky clouds** or **Dusk clouds:** clouds drifting in a sky, faster with speech.

On every other page the orb glides into the bottom-right corner:
- With no call, it is grey. On **Scenes**, tapping it starts a call with the picked scene. On
  **Settings**, **About** and the other pages it starts a plain voice call (no scene, no
  delegation) without leaving the page, to ask about the app: settings, About topics, what a
  full-duplex model is, which scenes there are. Settings can be changed by voice while they are in
  sight.
- In a call, a ring shows what is happening: breathing blue while it listens, green while it
  hears you, violet while the assistant speaks. Tapping the orb goes back to the call.

In preview mode the orb sits in the page's corner. While the audio front end cannot be reached,
the orb is grey and a single **Audio front end not ready** pill appears in the corner. Tapping
the pill checks again and opens the audio front end settings.

When a workspace has a page, or the backend builds one, the call switches to preview mode:
the page fills the call area with the conversation in a column on its right, and the
Preview, Configuration and Source tabs sit in the top bar. **Hide conversation** gives the page
the whole area: what the assistant says runs across its foot as subtitles, and the orb, Mute
and End stay in a strip below. **Show conversation** brings the column back.

In **Chat** with a coding agent, try “Please build me a game I can play. It's a snake game.”
The preview opens beside the conversation as soon as the coding agent writes the first page.
Try steering the snake, then ask by voice to change its color.
The agent edits the same project within that call. Each new Chat starts a fresh project, including
for returning visitors. The local web host keeps these folders under `~/AmphionLive/Call Projects/`.

Calls have no time limit by default, including on self-hosted deployments. The timer shows elapsed time.

With the call page focused, press **Ctrl+C** to hang up. On a touchscreen, tap **End**.
A soft chime plays when you start or end a call. Switching tabs keeps the call connected.
If your device suspends audio, returning to the page retries it on the same connection.

The first time you open **About** in a call, you hear a brief introduction. Returning to the page keeps it quiet. Ask about training data, models
or benchmarks to jump to that section and hear the short answer in the language of your
question. With app tools enabled, plain calls and website and coding scenes can use
`read_help` from the start. Games and ordering keep their own controls.

**Configuration** shows the system prompt the model reads, word for word with its tools
message, and each tool with its parameters. During a call it displays the exact copy
reported by the model server; before a call, the local web host builds a preview from the
serving prompt templates. Because the local web host cannot infer the remote model size
before connecting, pass `--prompt-profile training` for released 0.6B, 1.7B, and 4B
defaults, or `--prompt-profile 9b_reproduction` for the native 9B default (or whichever
profile the server runs).

**My scenes** needs the page served on your own computer by `serve.mjs`, opened with the
Local setup link. **Add a local folder** takes the folder, a name, what it is, what you can do
there, and its tools, each tool and parameter filled in as fields (name, kind of value,
choices, required, meaning). The voice model calls those tools during a call, and the
folder's page in the preview answers them over `postMessage` within 4 seconds (the
Configuration tab shows the snippet). The folders are kept in `workspaces.json` beside the
AmphionLive config; removing one leaves its files alone.

A page built in the **Blank project** gives itself tools the same way, from a `tools.json` beside
its `index.html` (`demos/workspaces/blank/README.md` shows the coding agent how). The preview
reads it again whenever the page changes. A call that is on takes the new tools without hanging
up where the model server supports live updates (the conversation says **The page's own tools
are on this call**); otherwise the next call starts with them. So "make a small game where a
robot walks on a grid" builds the game, and "move right three" plays it on the same call. A page
with its own tools can also be played with no computer attached.

During a call the voice model can also use the page itself (**Settings → Audio front end →
Voice control of this page**, on by default): open a part, read the settings, change the voice,
scene or delegation, and read an About entry. The voice changes on
the call itself where the model server can (from the next reply): `default`, the talker's own
voice, or `clone`. Paste or drop an audio file during a call (up to 6 s of speech is kept): the
assistant speaks in that voice from its next reply, and the clip becomes the voice clone, as one
uploaded in Settings would.
A scene changes at once: the assistant says so, then the call goes on in that scene as a new conversation (a
service call picks up as the store; the call's clock and captions carry on). Delegation applies to the next
conversation.

The page defaults to English. Opening **Web controls** from
[Desktop for macOS](desktop.md) uses the orb's language. The **Language** menu
at the top right saves your choice in the browser. In the local portal, the
idle orb also picks up this choice. The
model's prompt always follows the interface language, and so do the demo pages. Switching
reloads the page, so it is unavailable during a call. Product and host names (AmphionLive,
Pi, Claude Code, Codex CLI, DSH) are never translated.

Under **Scenes**, a source checkout includes **Web browsing** (4Hz),
**Robot Yard**, **Voice Cloning** and **Blank project**. You can preview all four as soon as the page starts.
With an AmphionLive model server, you can use voice to open, read and search the browsing scene's
32 pages of product information, pricing and API documentation. Try “Scroll down”,
“Scroll up”, “Go back” and “Go forward” in the preview. History stays inside
the browsing scene. You can also play Robot Yard. On Voice Cloning, ask for one of
its voices by name or by its place on the list ("use President A's voice", "the first one"): the call speaks in
it from the next reply, and "go back to your own voice" returns to the default. The blank project is a
working copy in `~/AmphionLive/blank`, made from the starter the first time it is shown: with Delegation
ability on and Pi, Codex or DSH as the backend, the agent builds in it while you talk, and the preview follows.
**Reset** beside the project puts the starter back (it needs the Local setup link); the project as it
was is kept in `~/AmphionLive/.reset/` (the last five).

| Option | Default | |
| --- | --- | --- |
| `--port` (or `PORT`) | `8790` | Where the page is served, on `127.0.0.1` only |
| `--model` (or `AMPHIONLIVE_MODEL_URL`) | the AmphionLive front end saved in Local setup, else `ws://127.0.0.1:8765` | The model server's WebSocket address (`ws://` or `wss://`); its key, if it takes one, in `AMPHIONLIVE_MODEL_KEY` |
| `--no-open` | off | Only print the links: by default the Local setup link (below) opens in the default browser, and a launch while AmphionLive already serves the port opens that page instead |
| `--prompt-profile` | `reproduction` | Prompt profile used for pre-call Configuration previews (`training`, `reproduction`, `9b_reproduction`, `9b_deployment`) |

## Use the free FourHz API

Use the hosted AmphionLive-1.0 model with your local browser client. You can skip the GPU
setup, model downloads and SSH tunnel.

1. Open the [live demo](https://amphionlive.github.io/) and select **API → Get your free API key**.
   No sign-in is required. Keep this tab open so you can use **Copy address** and **Copy SK**.
2. In a terminal on your computer, run `amphionlive` without `--model`. If you have the
   repository and Node.js, you can also run `node harness/hosts/web/serve.mjs` from the
   repository root. Open the local URL printed in your terminal.
3. On the **local** page, open **Settings → Audio front end → AmphionLive-1.0 → Edit**.
   Select the FourHz preset matching the WebSocket address from step 1. If the address
   differs, select **Another address…** and paste the full address.
4. Paste the SK into **Authorization key** and save. Keep the key private.
5. Open **Chat**, select **Start conversation**, allow microphone access and ask a question.
   You should hear the answer and see the reply text. If authentication fails, check that
   the address and SK came from the same demo site and that the SK has not expired.

For Pi, Claude Code, Codex CLI or DSH, open [Local setup](#set-up-every-host-with-local-setup)
to configure your installed clients. The demo's **API** tab also offers **Manual setup**
and **Set up with an agent**.

## Use a hosted front end from your own computer

For FourHz, follow the [free API steps](#use-the-free-fourhz-api). For a private server,
get its address and SK under **Settings → Account → API / SK**. Follow steps 2–5 above,
choosing **Another address…** for your server. A blank key keeps the saved key for the
same URL. The standalone server stores the connection in a private local file.

Use the **Local setup** link to apply the connection to terminal hosts. When those hosts use
AmphionLive, Local setup stores their key in `~/.config/amphionlive/.env` as
`AMPHIONLIVE_WEB_API_KEY`. The hosted page shows its own server's endpoint and sign-in.

For private servers that expose the realtime API, `api-guide.html` (Chinese: `api-guide.zh-CN.html`,
picked by the page's language switch) is the developer guide for calling the realtime API with an SK.
It shows the server's own address in its examples, and `realtime_client.py` beside it is the Python
example it uses. `device/` is where a signed-in user approves `/live login` from Pi on a computer.

The **OpenAI Realtime** and **ChatGPT voice login** cards are for the terminal hosts. A click makes
the hosts use one: OpenAI Realtime asks for its key (saved as `AMPHIONLIVE_REALTIME_API_KEY`) and
model first, and ChatGPT voice needs Codex CLI signed in with `codex login`. The page itself keeps
AmphionLive. Use the Local setup link to configure either terminal provider. The cards also
show their setup steps.

Tool-free Q&A uses the frontend tool instructions with the backend delegation rules removed.
Its tool list is empty. The prompt includes the AmphionLive name rule and guidance for submitted
text. When page tools are enabled without a connected backend, the browser registers the page
tools and omits `delegate`.

The Web voice preset **Amphion Female** uses the connected server's default reference recording.

A network that cannot reach the server directly can use a tunnel to the gateway, giving the
tunnel's local address (for example `ws://127.0.0.1:18765/v1/realtime`) instead. Calls made with
an SK have their own session allowance, so they never keep you off the hosted web page.

## Call history

When the account gateway offers personal records at `GET /auth/calls`, sign in with an
account and choose **Settings → Account → Call history**. The list can be filtered
by time, mode, and reported issues. Open a record to see the available transcript,
Agent steps, and timeline, or copy a link to that record. The gateway checks access
to each record. The standalone browser mode has no account call-history service.

## Set up every host with Local setup

`serve.mjs` also serves **Local setup**, the control center for the computer it runs on. It
lets you set up Pi, DSH, Codex CLI and Claude Code, check the model servers and choose
the voice model all four hosts use, under **Settings → Audio front end → Model**. The hosted page also shows installation and
first-call guides for each host. On the hosted page, a call delegates to a computer
connected to the account gateway (Pi or DSH with `/live remote on`); on the page
`serve.mjs` serves, it delegates to Pi, Codex CLI, or DSH on the same computer (below).

After the source install, start it with `amphionlive`. Saving settings uses the config validator
built during the install.

```bash
amphionlive
```

The startup output prints two links; the second one opens Local setup and is valid for this
launch only:

```text
AmphionLive web client: http://localhost:8790/app/  (model ws://127.0.0.1:8765)
Local setup (this launch only, keep it private): http://localhost:8790/app/#control=<token>
```

The second line is in Chinese when `AMPHIONLIVE_LANGUAGE` or the shell's locale is Chinese.

### Delegation on this computer

Opened from its Local setup link, the page `serve.mjs` serves hands the voice model's
delegated tasks to a coding agent on the same computer, with no account gateway: Pi,
Codex CLI (signed in with `codex login`), or DSH, whichever is installed. Turn on
**Delegation ability** in Chat; Settings › Agent backend picks the agent when more than one
is available. Each task shows as a card in the conversation, with its commands and changed
files, and its Stop button stops it; the agent's final answer is what the voice model
reads back.

- The agent works in the folder of a workspace you added from this computer, and
  otherwise in `~/AmphionLive`.
- Codex CLI runs through `codex app-server` in a workspace-write sandbox (writes only in
  that folder, no network for its commands), with approvals on request decided by Codex's
  own auto-review: never full access. Its hooks are off for these runs.
- Pi runs as `pi --mode rpc` with its extensions off. Pi has no sandbox: it runs with your
  user's rights, as it does in a terminal.
- DSH runs as `dsh --profile headless --json` in the task folder.
- One agent process serves a whole call, so a follow-up continues the same session; a new
  instruction while a task runs joins that task. After a call ends, a running task gets
  ten minutes to finish.

Opened from that link, the page goes straight to **Settings → Agent backend**, where the host
plugins and their interface language are; the model server and the hosts' voice model are under
**Settings → Audio front end**, in the same tab. The page opened without the link shows how to get it instead.

| Section | What it does |
| --- | --- |
| Host plugins | Detects Pi, Claude Code, DSH and Codex CLI (on `PATH`, version) and whether AmphionLive is installed and loaded in each, with its version. Only one host is the agent backend at a time: the radio on a set-up host makes it the active one (Launch does too), and the header shows that one. **Set up** on a row holds every way to install into that host: the one-click install where it is offered, and from source, as a prompt to paste into a coding agent or as the commands to run yourself. A row opens to its details: the program, where AmphionLive loads from, the model its coding agent runs on and where that is set, and the voice front end. For Pi, **Launch** opens it in a new terminal window in a folder with voice already on (`AMPHIONLIVE_AUTOSTART=start`); **Sign in & launch** signs the computer in to the AmphionLive account first (`/live login`, see [Pi](pi.md#signing-in-to-an-amphionlive-account)) |
| Model server | Probes `GET /healthz` of the model server `serve.mjs` forwards to and of the configured `frontend.websocketUrl`: ready, model not ready (503), needs a key (401) or unreachable, with the round-trip time. The ChatGPT voice login and cloud Realtime APIs are not probed |
| AmphionLive Desktop | Under **Audio front end → Local setup**, [register the desktop voice connection](desktop.md#start-a-voice-session) or [practice offline in Web browsing](desktop.md#practice-offline). The Mac app uses its own connection and key, separate from the browser's model server. |
| Interface language | Under **Configure hosts on this computer** (Backend): the top-level `language` of the user config, the interface language of Pi, Claude Code, Codex CLI and the DSH pet (**Follow the system** removes the key) |

### One config for every host

Desktop keeps its [connection and language](desktop.md#where-files-go) beside the
user config. Plugin settings are written to `~/.config/amphionlive/config.json` (or the file
`AMPHIONLIVE_CONFIG` names in the environment `serve.mjs` starts with). Pi, Claude Code,
Codex CLI and DSH read it at each voice start
([lookup order](../../reference/configuration.md#config-files-and-lookup-order)), so a
change applies to the next voice session in every host, without a restart. A project's
`.amphionlive.json` still wins in that project.

- The file is validated with the same code the hosts use, so Local setup cannot save what
  voice would refuse; the error is shown on the page and the file is left as it was. A file
  that is already unreadable is not overwritten.
- It is written through a temporary file and a rename, owner-only (`0600`). Other sections
  (`switches`, `draft`) are kept.
- The API key goes to `~/.config/amphionlive/.env` under the variable `frontend.apiKeyEnv`
  names (by default `AMPHIONLIVE_REALTIME_API_KEY`), owner-only, as `/live config apiKey`
  does. The page is only told whether a key is saved, never the key; credential-looking
  query values in a model address (`token`, `key`, ...) are shown masked, and sending the
  mask back keeps the saved value.

### One-click setup

| Host | Button | What it changes |
| --- | --- | --- |
| Pi | **One-click install** | Runs `pi install npm:@amphionteam/amphionlive-pi`. Restart Pi afterwards. Not offered when Pi already lists a AmphionLive package, published or from source |
| Claude Code | **One-click set up** | Runs `npm install -g @amphionteam/amphionlive-claude` if it is missing, then adds a marked three-line block to `~/.zshrc` (zsh) or `~/.bashrc` (`~/.bash_profile` on macOS) that sets `CLAUDE_CODE_PLUGIN_DIRS` to the package folder, so every Claude Code started from a new terminal loads AmphionLive without `--plugin-dir`. Delete the block to undo. Not offered for another shell, or when the profile already sets `CLAUDE_CODE_PLUGIN_DIRS` itself |
| DSH | **One-click install** | Only while DSH is quit (the process list shows no `DeepSeek Harness`): copies the profile manifest to `package.json.bak-amphionlive-<time>`, merges the two entries from [install.md](../install.md#dsh) (`amphionlive-dsh` dependency and bundle) keeping every other entry, runs `pnpm --dir <profile> install`, then downloads the pet's Electron runtime. If `pnpm install` fails the manifest is put back. Reopen DSH afterwards. Not offered when the profile already names `amphionlive-dsh` another way, such as a `link:` to a checkout |
| Codex CLI | **One-click set up** | Runs from this checkout after `pnpm build`. The [published Codex CLI package](../install.md#codex-cli) is a separate install option. Runs `pnpm --dir harness/hosts/codex-cli link --global` (on pnpm 11, which dropped that form, `pnpm add --global harness/hosts/codex-cli`) when `amphionlive-codex-host` is not on `PATH` (if pnpm has no global bin folder, it says to run `pnpm setup`), then `codex plugin marketplace add harness/hosts/codex-cli/plugin` and `codex plugin add amphionlive-codex@amphionlive`. You still review and enable AmphionLive's seven hooks in Codex CLI's `/hooks`; the page cannot do that for you. After pulling and rebuilding the checkout, click again to copy the current plugin |

Each button asks first, saying what it will run and change, and the card shows the result
read back from the computer afterwards. For buttons that install from GitHub Packages, set up the
[GitHub Packages token in `~/.npmrc`](../install.md#1-let-npm-read-the-scope) first.

### Security

The control API (`/control/*`) can install software and write files in your home folder,
so `serve.mjs` guards it on top of listening on `127.0.0.1` only:

- The `Host` header must be `localhost:<port>` or `127.0.0.1:<port>`, which a page using
  DNS rebinding cannot send.
- A request with an `Origin` must come from the page itself, a write must carry one, and a
  browser's `Sec-Fetch-Site` must be `same-origin`.
- Every request needs the per-launch random token from the startup link, sent in the
  `X-AmphionLive-Control` header. The page moves it from the address bar into this tab's
  `sessionStorage`. A custom header also makes any cross-site request need a CORS preflight,
  which `serve.mjs` never answers. Restarting `serve.mjs` makes a new token.
- Commands run without a shell (`execFile`), with fixed arguments and timeouts, one
  configuration at a time. Nothing logs request bodies, and command output shown on the
  page has registry tokens, GitHub tokens and Bearer values masked.

The hosted deployment has no `/control/*` API and never shows Local setup. Treat the
startup link like a password: anyone with it and access to this computer's localhost can
use Local setup.

### Updates

In **Check for updates**, click **Check**. The page asks npm for the newest version of each
published AmphionLive package a host uses (`@amphionteam/amphionlive-pi`, `-claude`, `-dsh`)
and compares it with the installed
one, and compares this checkout with `origin` `main` (`git ls-remote`, no fetch). It only
runs when clicked, since it goes to the network. When npm refuses (no `~/.npmrc` token),
the row says the newest version is unknown rather than up to date.

| Host | What **Update** runs | Then |
| --- | --- | --- |
| Pi | `pi update npm:@amphionteam/amphionlive-pi` | Restart Pi |
| Claude Code | `npm install -g @amphionteam/amphionlive-claude@latest` | Restart Claude Code |
| DSH | `pnpm --dir <profile> add amphionlive-dsh@npm:@amphionteam/amphionlive-dsh@^<newest>` (DSH quit; `pnpm update` would stay within the previous version range), and the Electron runtime if it is missing | Reopen DSH |

After the command the page reads the installed version again; if it is still older than
the newest (a version range, or a registry rule that holds back new releases), it says so
instead of **Updated**.

Hosts installed from a checkout (Codex CLI, and Pi or DSH linked to source) follow the
checkout: the page lists the [update steps](../from-source.md#update) instead of running
`git pull` for you.

## What `serve.mjs` does

- Serves the client at `/app/`.
- Lists the four bundled starter scenes at `/demo/workspaces` and serves their starter pages
  on a separate loopback port.
- Answers `GET /auth/methods` with `{"local": true, "control": true}`. The client then
  skips sign-in and connects without a credential, and offers Local setup.
- Serves the local control API at `/control/*` (`control.mjs`), described above.
- Forwards `GET /healthz` and every WebSocket to the model server unchanged. The only
  change is the subprotocol: the client offers `livecode.opus.v1` and `livecode.pcm.v1`, and
  `serve.mjs` answers `livecode.pcm.v1`. The client then sends 16 kHz PCM and plays 48 kHz
  PCM, which is what the model server speaks.
- Answers every other `/auth/*` call with 404. That hides the views that need an account
  service (personal keys, saved memories, remote delegation, voiceprints, admin).

## A phone on the same network

Browsers allow the microphone only on `https://` pages or on `localhost`. To use a phone,
serve the page over HTTPS: for example, put a TLS reverse proxy in front of `serve.mjs`, or
forward the port to the phone over USB (`adb reverse tcp:8790 tcp:8790` on Android) and
open `http://localhost:8790/app/` there.

## Limitations

- Local delegation requires Pi, Codex CLI, or DSH on the machine running `serve.mjs`. The bundled demos also have their own browser tools.
- Raw PCM only: Opus needs the account gateway, which is not part of this repository.
- One model server serves one call at a time with `amphionlive1.server`; use
  `amphionlive1.batched_server` for several ([batched engine](../../models/amphionlive1/batched-engine.md)).

### Hosted worker progress image

For hosted workers with voice delegation installed, build the progress-reporting overlay
from your worker image (schedules the first activity report after 3 s of quiet work and
forwards updates through the conversation runtime):

```bash
docker build -f model_serving/hosted/Dockerfile --target hosted-progress \
  --build-arg HOSTED_BASE_IMAGE=your-current-worker-image -t amphionlive-hosted:progress .
```
