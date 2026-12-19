# Voice demo

A web demo where people build and change small web pages by voice. The web app lists the demo workspaces
(drwuz.com, fourhz.ai, AmphionTeam GitHub, To-do List, Robot Yard, Voice Cloning, Solar System, Blank project,
Sorting Visualizer, and Star Catcher) on its start screen. Pick one, start a call, and ask for
changes. The voice model hands them to a Pi coding agent working in that workspace.

The picked workspace shows in a viewer on the start screen and beside the conversation during a call: a **Preview** tab
with the rendered page, and a tab per file with line numbers. When files change, the page reloads, the changed
lines are highlighted, and the tabs of changed files you are not looking at get a dot. Its reset button puts the
workspace's starter files back.

## Voice-model tools

A workspace with `pages` in [workspaces.json](workspaces/workspaces.json) gives the voice model three page tools of its own
(`session_tools`), which the browser runs, so opening, reading and searching a site need no round trip to the coding agent:
`show_page` opens a page in the preview; `read_page` also returns its text (from the page, or from the file its
`text` names), which the model answers or summarizes from; `search_site` searches across all pages when no single page
obviously answers. On `fourhz.ai`, the preview also exposes `scroll`, `go_back` and `go_forward` for relative browsing.
The frontend contract asks the model to use such tools
when they fully do the job and to delegate the rest. The page picks Chinese text when the conversation is in
Chinese, and runs one page per request: a call before the user has spoken again gets no result, which stops the
model touring the site on its own. `voice` lines in the same entry go into the voice model's system prompt.

The **Delegation ability** switch picks how such a site's calls run. Off (the default): the page tools
only, with no computer attached, so nothing can be delegated (a `delegate` call is answered as failed). On: no page
tools, the workspace's Pi is attached, and `voice_delegate` lines tell the voice model to hand every request about
the site to it; the Pi opens pages with its `navigate` tool. Every tool call the model makes shows in **Chat**
with its arguments, state and result.

drwuz.com, fourhz.ai and AmphionTeam GitHub use this. fourhz.ai is a copied web app that needs a whole origin, so it is marked `root`
and the preview port serves it at `/`.

### Games

A workspace with `"kind": "game"` is played by the voice model itself. Its tools are the game's own `tools.json`,
offered as `session_tools`; the game page in the preview runs them: the web app posts each call into the preview
iframe (`{type: 'amphion.tool', id, name, arguments}`) and sends the page's answer (`amphion.tool.result`) back to
the model as the tool's result, which it speaks from. A game call never delegates (no computer is attached, and
the switch is hidden; a `delegate` is answered as failed). A request may take several calls, up to six, so "right
three, then down three" works; but a result that completes a challenge, and switching or restarting a challenge,
wait for the user to speak, since the model otherwise plays on by itself.
[Robot Yard](workspaces/robot-yard/) is the first: a robot on a grid, five challenges, moved with
`move_robot`, `go_to` and `look`. [Voice Cloning](workspaces/voice-cloning/) is a game in the same sense:
its one tool, `use_voice`, answers with a voice clip (`voice_clip`, a Blob), and the web app switches the call's
voice to it from the next reply, as with a pasted clip.

## How it fits together

- [workspaces/](workspaces/): the starter files, and `workspaces.json` with their order and display names.
- [server.mjs](server.mjs): the front door. It serves the web app ([harness/hosts/web](../harness/hosts/web/)),
  previews each live workspace on a second port, lists and reads workspace files, resets workspaces, and
  forwards everything else to the account gateway.
- [run-demo.sh](run-demo.sh): starts the account gateway, the demo server, and one Pi per workspace, each in a
  tmux session.
- The web app finds the demo through `GET /demo/workspaces`
  ([workspace-preview.js](../harness/hosts/web/workspace-preview.js)). The
  [standalone web server](../docs/get-started/hosts/web.md) ships fourhz.ai, Robot Yard,
  Voice Cloning and Blank project. Pi, Codex or DSH builds in `~/AmphionLive/blank`. **Reset**
  restores the starter.

A Pi reports its folder name as its workspace when it connects to the gateway, and the app matches computers
to demo workspaces by that name. Each Pi runs with its own `HOME`, so each gets its own agent id, and keeps
the user's Pi settings and model sign-ins through `PI_CODING_AGENT_DIR`.

## Running it

You need the account gateway and its Python dependencies, a model server, tmux and Pi.
Set `PI_EXTENSION` to a separate Pi adapter build that supports the `remote` config section
and `/live remote on`. The standard Pi plugin lacks those features. The demo uses the
`amphionlive-1` frontend by default. If your adapter expects a different provider ID, set
`DEMO_PROVIDER` in `demo.env`.

Create a folder for the demo's state and add a `demo.env` file there.

```bash
GATEWAY_DIR=/path/to/gateway
GATEWAY_PYTHON=/path/to/venv/bin/python
PI_EXTENSION=/path/to/adapter-pi/dist/index.js
MODEL_URL=ws://127.0.0.1:18842
```

Then:

```bash
demos/run-demo.sh start <demo-dir>   # also: stop, status
```

Open `http://127.0.0.1:18864/app/` and select **Advanced: enter an access key** on the
sign-in page. Paste the key from `<demo-dir>/pi-config/browser-key`. The first launch creates
a key for the demo account that the Pi agents also use. The browser saves the key.

To put the demo in front of a gateway that already runs, so people keep their usual address and sign-in, set
`EXTERNAL_GATEWAY`, `GATEWAY_STATE` (that gateway's state folder, where the key is made), `ACCOUNT_USER` (the
account people sign in with), `DEMO_PORT` and `DEMO_HOST` in `demo.env`; see the top of `run-demo.sh`.

Otherwise, use `127.0.0.1` rather than `localhost`: browsers share cookies between ports of one host name, and another
gateway on `localhost` would otherwise share this one's sign-in cookie. Previews are on port 18867.

## Limits

- The `/demo` endpoints and the previews have no sign-in of their own. Both ports listen on `127.0.0.1` only.
- The gateway allows one call at a time (`DUPLEX_UPSTREAM_CAPACITY=1`), and so does a typical model server.
- Pages may save JSON files at the top of their workspace (the to-do list's `todos.json`); those saves do not
  reload the preview, but an edit by the agent does.
- A reset also clears what pages saved in the browser (`localStorage`, such as the game's best score) the next time
  the page loads in the preview, for every workspace, since all previews share one origin.
