# H20 web release (online, livecode.amphiondev.com)

This branch holds what only the online service runs. The shared browser client is `harness/hosts/web` on
`main`, used as it is. This layer goes on top of it and stays off `main`. Nothing here is served yet. The release
below is built and tried locally; the nginx switch on H20 has not been made.

## What runs where on H20

| Path | Served by | From |
| --- | --- | --- |
| `/app/` | nginx, static | the release folder (`location ^~ /app/ { alias … }`) |
| `/demo/workspaces`, `/demo/service-calls`, `/demo/prompt-template` | nginx, static | `workspaces-catalog.json`, `service-calls-scenarios.json`, `prompt-template.json` in the release |
| `/demo/…`, `/demo-preview/…` | `workspace_service.py` (:18869) | each account's copies of the demos |
| `/`, `/auth/…`, `/admin/…`, WebSocket | the gateway (`auth_gateway.py`, :8765) | the gateway release |

On 2026-11-30 the live client was `/var/www/amphionlive-1-web-toolturns-20261128/`. That is a separate fork of the
browser client, Chinese only. Its `app.js` (3,185 lines) has diverged from `main`'s (3,698) almost everywhere.
`/demo/prompt-template` is new. The others exist today and only change folders.

## The online layer (`web/`)

| File | What |
| --- | --- |
| `h20.js` | Loaded just before `app.js`. For account workspaces, `POST /demo/session` gives a bearer for the files and a ticket per preview (`/demo-preview/<ticket>/`). On a server-agent call to a demo, it sends `demo_workspace` and the live client's note on where that copy is (`/workspace/amphion-demo-workspaces/<name>`). It also registers the console's icons. It uses `main`'s hooks: `configureWorkspaces`, `onSessionStart` (`extras`, `memories`) and `registerIcons` |
| `h20-icons.js` | The 23 Lucide icons the admin console uses that the shared set lacks |
| `admin.js`, `admin-*.js`, `calls.js`, `theme.js`, `admin.css`, `admin-pages.css` | The online admin console, unchanged from the live release: overview, live sessions, models and services, settings, themes, people, invites, audit. `main`'s Settings › Account › Admin opens it |
| `device.js`, `device/` | Device approval for `/live login` |
| `api-guide.*`, `api-usage.md`, `realtime_client.py` | The developer guide and Python example linked from API / SK |
| `prompt-lab/` | The prompt debugging page, standalone |

The online pages say AmphionLive-1.0 where the live ones said AmphionLive-1. Nothing else in them changed.

The online catalog (`workspaces-catalog.online.json`, from the live release) keeps its own fields: blurbs,
thumbnails, prompts and site summaries. The build adds three things:

- each demo's `titles` and `about` from `demos/workspaces/workspaces.json`, so names and descriptions follow the
  interface language;
- `live`, because every account has its own copy, so previews follow file changes and can be reset;
- `read_only`, because a demo is picked on its own rather than through a computer of its own.

With delegation on and the server agent as the backend, the agent works in the account's copy of the picked demo.
A site demo can also delegate there when its switch is on. Without the server agent, a build project says what to
turn on.

## Build and try

```bash
node deploy/h20/build-web.mjs /tmp/amphionlive-1.0-web-20261130      # the release folder
node harness/hosts/web/mock_server.mjs --port 18930 --invites LC-ADMIN-0001,LC-TEST-0001 &   # a stand-in gateway
node deploy/h20/try-release.mjs /tmp/amphionlive-1.0-web-20261130 --port 18940
# open http://localhost:18940/app/  (an invite with ADMIN in it makes an admin account, for the console)
```

`try-release.mjs` serves the release the way nginx and `workspace_service.py` do:

- the static catalogs;
- `/demo/session` tickets;
- `/demo-preview/<ticket>/`, from the mock's starters.

Everything else, WebSockets included, goes to the mock gateway with the page's own Host, as nginx does.

### Tried on 2026-11-30, no page errors

- **Sign-in:** works.
- **Workspaces:** the 9 online demos show with their titles in both languages. Previews load through tickets.
- **Blank project (空白项目), delegation on:** `session.start` carried the server agent's `agent_id`,
  `demo_workspace: "blank"` and the folder note. The Configuration tab shows the note.
- **Blank project, delegation off:** no call starts; the page says what to turn on.
- **AmphionTeam:** runs on its page tools (`show_page`, `read_page`, `search_site`) and the page's own tools.
- **Admin console:** opens inside Settings › Account › Admin.
- **Device page:** loads at `/app/device/`.
- **Local mode:** `serve.mjs` is unchanged; a bundled starter there is still only a preview.

Not exercised, because the mock does not have them:

- the real gateway's `/demo/session`;
- the admin APIs behind each console page;
- what the gateway does with `demo_workspace`.

These need a staged check on H20 before the switch.

## Switch (not done yet)

1. Build at the commit to release and copy the folder to H20 next to the live one:
   `rsync -a /tmp/amphionlive-1.0-web-<date>/ <h20>:/var/www/amphionlive-1.0-web-<date>/`
2. Back up `/etc/nginx/conf.d/livecode-https.conf`. Replace its `location ^~ /app/`, `location = /demo/service-calls`
   and `location = /demo/workspaces` blocks with those in `nginx-web.conf`, with `RELEASE` set to the new folder.
   Add `location = /demo/prompt-template`.
3. Run `sudo nginx -t && sudo systemctl reload nginx`. The service worker goes to the network first and its cache
   name ends in `-h20`, so phones take the new client on their next load.

To roll back, restore the backup and reload nginx. The old folder stays in `/var/www`.

## Not carried over yet

The live client has these, and this release does not:

| Feature | In the live client | Where it should go |
| --- | --- | --- |
| Interface themes (界面模板) | `theme-boot.js`, `themes/` (stage, studio, wave), applied by `theme.js` | Online. The themes restyle the old page and need redoing for the new shell. Until then the console's 界面模板 page says it cannot read `themes/manifest.json` |
| Account prompt test calls | `account-prompt.js` (`promptTestSha256` in `session.start`) | Online, through `onSessionStart` |
| TTS line choice (标准 / 副语言) | `?tts=` on the socket | Online, through `onSessionStart` (`query`) and a setting |
| Qwen caption ASR choice | `caption_asr` in `session.start` | Online, through `onSessionStart` |
| System prompt view for admins | `system-prompt.js`, `prompt-defaults.js` | Online, or dropped: the Configuration tab already shows each call's prompt |
| Personal history view | `history.js` | Compare with `main`'s call history (`my-calls.js`) and keep one |
| Tool-turn pacing | `tool-turns.js` | `main`: it decides when a tool result may start a turn, which the shared client needs too |
| Microphone track loss and pause | `audio.js` (`watchTrack`, `pause`) | `main`: generic |
| Readable timestamps in task cards | `task-card.js` (`readable`) | `main`: generic |

`waveform.js` is not needed: the voice dock's orb replaces the waveforms. Before the switch, move the last three
rows into `main` and the rest into this layer.
