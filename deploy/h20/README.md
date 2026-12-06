# H20 web release (online, live.amphiondev.com)

This branch holds what only the online service runs. The shared browser client is `harness/hosts/web` on
`main`, used as it is. This layer goes on top of it and stays off `main`. Since 2026-11-30 the release built from
this branch is what H20 serves at `/app/` (see Switch).

## What runs where on H20

| Path | Served by | From |
| --- | --- | --- |
| `/app/` | nginx, static | the release folder (`location ^~ /app/ { alias … }`) |
| `/demo/workspaces`, `/demo/service-calls`, `/demo/prompt-template` | nginx, static | `workspaces-catalog.json`, `service-calls-scenarios.json`, `prompt-template.json` in the release |
| `/demo/…`, `/demo-preview/…` | `workspace_service.py` (:18869) | each account's copies of the demos |
| `/`, `/auth/…`, `/admin/…`, WebSocket | the gateway (`auth_gateway.py`, :8765) | the gateway release |

Before the switch, the live client was `/var/www/amphionlive-1-web-toolturns-20261128/`. That is a separate fork of the
browser client, Chinese only. Its `app.js` (3,185 lines) has diverged from `main`'s (3,698) almost everywhere.
`/demo/prompt-template` is new. The others exist today and only change folders.

## The online layer (`web/`)

| File | What |
| --- | --- |
| `h20.js` | Loaded just before `app.js`. For account workspaces, `POST /demo/session` gives a bearer for the files and a ticket per preview (`/demo-preview/<ticket>/`). On a server-agent call to a demo, it sends `demo_workspace` and the live client's note on where that copy is (`/workspace/amphion-demo-workspaces/<name>`). It also registers the console's icons. It uses `main`'s hooks: `configureWorkspaces`, `onSessionStart` (`extras`, `memories`) and `registerIcons` |
| `h20-icons.js` | The 23 Lucide icons the admin console uses that the shared set lacks |
| `admin.js`, `admin-*.js`, `calls.js`, `theme.js`, `admin.css`, `admin-pages.css` | The online admin console, unchanged from the live release: overview, live sessions, models and services, settings, themes, people, invites, audit. `main`'s Settings › Account › Admin opens it |
| `device.js`, `device/` | Device approval for `/live login`, in the app's language (`i18n.js`) |
| `api-guide.*`, `api-usage*.md`, `realtime_client.py` | The developer guide and Python example linked from API / SK. `api-guide.html` is English; `api-guide-language.js` sends a reader whose app language is Chinese to `api-guide.zh-CN.html` (`?lang=en` stays). `api-usage.md` is the Chinese short version, `api-usage.en.md` the English one |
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

## Switch

Switched on 2026-11-30 (Dec 1, 00:5x China time), at the request in the session that built it:

- **Release:** built from `ec59804` (main `896158d`), copied to `/var/www/amphionlive-1.0-web-20261130/`, owned by
  root.
- **Config backup:** `/etc/nginx/livecode-https.conf.bak-20261201-web`, outside `conf.d` so nginx does not load it.
- **nginx changes:** `/app/`, `/demo/service-calls` and `/demo/workspaces` now point at the new folder.
  `location = /demo/prompt-template` was added, and `/app/` serves `woff2` and `md` with their types.
  `nginx -t` passed before `systemctl reload nginx`.
- **Checked from H20:** `/app/`, `/app/BUILD.json`, `/app/h20.js`, the fonts, `/demo/prompt-template`,
  `/demo/workspaces` and `/demo/service-calls` all answer 200 with their types. A browser through a tunnel showed
  the sign-in page with no script errors.

Updated on 2026-12-01 (12:58 China time), at the request "squash merge to main, and relaunch h20 server to update
to latest version":

- **Release:** `/var/www/amphionlive-1.0-web-20261201/`, built from `999a373` (main `c31bfb8`). The 104 macOS `._*`
  files a plain `tar` adds were deleted after the copy; next time use `COPYFILE_DISABLE=1 tar …`.
- **Config backup:** `/etc/nginx/livecode-https.conf.bak-20261201-web2`. The same four aliases moved to the new folder,
  `nginx -t` passed and nginx reloaded with no call open.
- **Checked:** under both live.amphiondev.com and livecode.amphiondev.com, every route answers with its type and
  `BUILD.json` names `999a373`. A browser through a tunnel showed the sign-in page with no errors.
- **Same day, outside this release:** `workspace_service.py` (`operations/public-workspaces-20261123`) only accepted
  `https://livecode.amphiondev.com`, so on live.amphiondev.com `/demo/session` was refused and the scenes disappeared.
  It now accepts both origins; each preview's CSP uses the host it was asked under, and both may frame it. Backup:
  `workspace_service.py.bak-20261201-live`; the note is in `operations/domain-live-20261201/README.md`.

Updated again on 2026-12-01 (~14:00 China time), at the request "squash this onto main and update H20":
`/var/www/amphionlive-1.0-web-20261201-2/`, built from `9833ee6` (main `6ede975`). The fourhz scene now has 32 pages
(the API docs of every product and mode), and the header reads AmphionLive Workspace. Config backup:
`/etc/nginx/livecode-https.conf.bak-20261201-web3`; checked under both names with no call open. The tar was made with
`COPYFILE_DISABLE=1 … --no-xattrs`, so no `._*` files came along.

A third update on 2026-12-01 (18:02 China time), approved by Jiaqi: `/var/www/amphionlive-1.0-web-20261201-3/`,
built from `eba5ec5` (main `17043af`), web v59. The Blank card picture now follows the interface language (`blank.png`
English, `blank-zh.png` Chinese). Config backup: `/etc/nginx/livecode-https.conf.bak-20261201-web4`.

The scene starters are separate from the web release; they are the workspace service's seeds. In the same hour:
- fourhz's pricing script and Blank's bilingual starter went into those seeds, and into every account copy still
  holding the old file byte for byte;
- `livecode-workspaces` was restarted.
The record and rollback are in `operations/demo-content-20261201/README.md`.

A fourth update on 2026-12-01 (~22:25 China time), at Jiaqi's request: "push to H20, squash-merge to main"
(main `be5778c`, session.update).

- **Model:** `livecode-duplex-model` runs `/data2/livecode-duplex/releases/v43-14k-session-update-20261201`.
  - It is another session's `v43-14k-typed-reply` release plus `be5778c`'s session.update. Three hunks were ported
    by hand; see its `PATCHES.txt`.
  - It is switched in with a systemd drop-in (`…z-session-update.conf`). Rollback:
    `bash operations/model-session-update-20261201/model_switch.sh rollback`.
- **Web:** another session had moved `/app/` to its own in-place builds on top of `eba5ec5` (`…-typed-results`,
  then `…-typed-gap`, v64).
  - This branch's build `85ceae8` is `/var/www/amphionlive-1.0-web-20261201-4`, which is not served.
  - What is served is `…-typed-gap-su`: typed-gap merged with `85ceae8` file by file (`git merge-file`, base
    `…-3`), giving v65.
  - The catalogs stay on `…-3`; they are identical to `…-4`'s.
  - Config backup: `/etc/nginx/livecode-https.conf.bak-20261201-web6`.
  - Anyone editing H20's web in place should start from `…-typed-gap-su`.
- **Seeds:** the Blank README, with how to give a page voice tools, went into the seed and untouched copies;
  `livecode-workspaces` was restarted. Record: `operations/demo-content-20261201`.

2026-12-02 (China time), at Jiaqi's request: `/app/` now serves `/var/www/amphionlive-1.0-web-20261202-1`
(v66), a plain build from `f0a1065` (main `a96608d`).
- Main now holds #68, which is the typed-gap work that was live, so no hand merge was needed. Apart from this
  release's own fix, its files match the previous served folder `…-typed-gap-su`.
- The fix: pasted audio switches the voice at once; `change_setting` keeps only voice, scene and delegation; Enter
  attaches in the text box.
- The catalogs stay on `…-20261201-3`; they are identical.
- Config backup: `/etc/nginx/livecode-https.conf.bak-20261202-web1`.

Then on 2026-12-02: `/app/` → `/var/www/amphionlive-1.0-web-20261202-2`, a plain build from `15b9c6e` (main
`8a3fd6c`).
- What changed: the Scenes panel's ↻ resets the project (Reset project / 重置项目) instead of reloading the page.
- The version is still v66; another session's v67 bump is not on main yet.
- Config backup: `/etc/nginx/livecode-https.conf.bak-20261202-web2`.

Then on 2026-12-02: `/app/` → `/var/www/amphionlive-1.0-web-20261202-3`, a plain build from `45a73b6` (main
`f088051`).
- Settings › Account › API / SK now leads with what a local AmphionLive needs: the endpoint, without `?model=`, and an
  SK. Base URL and the protocol note fold under "Writing your own client". The page shows no FlexiSLM name.
- The gateway's `/v1/models` still reports `flexislm`; renaming it is a gateway change, still to be decided.
- Config backup: `/etc/nginx/livecode-https.conf.bak-20261202-web3`.

Then on 2026-12-02: `/app/` → `/var/www/amphionlive-1.0-web-20261202-4`, a plain build from `bb690da` (main
`45a3d2a`).
- Picking a build scene (Blank, the to-do list ...) turns delegation on where a backend is ready.
- Q&A mode's prompt is "You are AmphionLive, a voice assistant developed by Amphion Team. You talk with the user and
  answer their questions directly." (zh: 你是 AmphionLive，一个由安菲翁科技开发的语音助手。你与用户交谈，直接回答用户的问题。).
  The page's Q&A calls add the tool line. The model service has the same `layout.py` in
  `releases/v43-14k-session-update-20261201` (the launcher's release), restarted 14:36 with no call open. The file
  before is in `operations/model-qa-prompt-20261202/`, which also holds `model_qa_prompt.sh rollback`.
- Gateway `gw-page-tools-20261202`: a page's own tools reach the page on agent calls too. Rollback:
  `operations/gw-page-tools-20261202/gw_switch.sh rollback`.
- Config backup: `/etc/nginx/livecode-https.conf.bak-20261202-web4`.

Then on 2026-12-02 (evening): `/app/` → `/var/www/amphionlive-1.0-web-20261202-5`, a plain build from `2e12eb9`
(main `3a03ba3`).
- A page tool call (a built game's move) reaches a preview that is (re)loading, instead of "the page did not answer".
- A pasted audio path or file name gives the voice: the hosted page offers Choose the file… on that line.
- Start on a build scene starts a stopped server agent, then the call. The server agent is named "Server agent" /
  "服务器代理", not the gateway's "服务端 Agent". Ctrl+C copies a selection; with nothing selected it hangs up.
- From main 37447ef: Settings › Agent backend leads with the four hosts' setup; the local page's Pi / Codex
  delegation (local-agents.mjs, now left out of this build: it runs on a computer).
- Config backup: `/etc/nginx/livecode-https.conf.bak-20261202-web5`.

Then on 2026-12-02 (16:54): `/app/` → `/var/www/amphionlive-1.0-web-20261202-6`, a plain build from `5ec2cd0` (main
`66d012f`).
- Delegation turned back on with the server agent stays on after a call ends (rememberMode keeps
  livecode.app.serverAgent in step).
- A task card's title (the request as spoken) takes two lines until the card is opened; a card narrower than 600px
  puts it under the badge and Stop.
- Config backup: `/etc/nginx/livecode-https.conf.bak-20261202-web6`.

Then on 2026-12-03 (21:15 CST): `/app/` and the three catalogs → `/var/www/amphionlive-1.0-web-20261203-2` (`499d1e6`,
main `dfe4398`), then minutes later `-3` (`92da770`, main `b8fc4b9`, service worker `livecode-app-v90-h20`).
- Every call sends `decode {yield_threshold: 0.005}`; the model service's default stays 0.012 for other clients.
- Service calls are ordering calls only; a clone voice asked for before the paste waits for it; the model is not told
  which voice it speaks in; a running task card shows its latest progress line while folded.
- The Blank starter README in `operations/public-workspaces-20261123` is main's (fast delivery, no feature testing, the
  page never listens itself); 13 of 16 account copies still had the old README and got it. Notes, the old README and
  the list: `operations/web-20261203-2/`.
- Config backups: `/etc/nginx/livecode-https.conf.bak-20261203-web8` (on `-1`), `.bak-20261203-web9` (on `-2`).

Then on 2026-12-03 (16:50): `/app/` and the three catalogs → `/var/www/amphionlive-1.0-web-20261203-1`, a plain build
from `566eef2` (main `0754435`). The catalogs had stayed on `20261201-3` since that release; they follow this one now.
- The page opens in English unless Language says Chinese; a scene picked by voice takes over the call at once (a store's
  call and a game can be left by voice too).
- Robot Yard online is the repo's chase game: its starter in `operations/public-workspaces-20261123` and all 28 account
  copies (each identical to the old box-puzzle starter) got the repo's files, and the catalog entry follows the repo
  (`ONLINE_ABOUT` is empty). Notes and the old starter: `operations/web-20261203/`.
- Config backup: `/etc/nginx/livecode-https.conf.bak-20261203-web7` (`/app/` on `20261202-6`, catalogs on `20261201-3`).

Then on 2026-12-04 (17:05 CST), approved by Jiaqi: `/app/` and the three catalogs → `/var/www/amphionlive-1.0-web-20261204-1`,
a plain build from `b177891` (main `6717078`, service worker `livecode-app-v93-h20`).
- A call from Help answers through read_help, so the page opens each topic as it is spoken; Help opened during another
  call adds read_help to it. Help's lead gives an example question. A backend the page last heard as offline is asked
  about again (and a stopped workspace reconnected) before Start sends the user to Settings.
- Voice Cloning (声音克隆) joins the online catalog after Robot Yard; its seed and
  manifest entry are in `operations/public-workspaces-20261123/demos/workspaces`. The workspace service now runs from
  another session's `releases/fourhz-service-8ef2d5e-20261204` (drop-in `70-fourhz-service.conf`), whose `demos` links to
  the same seeds. `livecode-workspaces` was restarted at 0 sessions.
- The live `-3` folder matched its recorded build `92da770` before the switch (only BUILD.json's time and branch).
- Config backup: `/etc/nginx/livecode-https.conf.bak-20261204-web10`. Notes and the seed rollback:
  `operations/web-20261204-1/` on H20.
- Still English-only or Chinese-only online: the fourhz.ai and AmphionTeam scene pictures are English screenshots in
  both languages (only Blank has a Chinese picture, `SCENE_DETAILS` in app.js), and this layer's admin console, call
  records, device page, API guide and prompt lab are Chinese only (no i18n).

Then on 2026-12-04 (17:23 CST), approved by Jiaqi ("allow push and restart"): `/app/` and the three catalogs →
`/var/www/amphionlive-1.0-web-20261204-2`, a plain build from `5471877` (main `dab7b37`, still v93).
- Voice Cloning names no one: Actor A, President A–C and Vice President A (演员 A、总统 A–C、副总统 A), nine voices. The
  online catalog entry follows main's labels and voice lines, and the seed in `operations/public-workspaces-20261123`
  is main's folder exactly; `livecode-workspaces` was restarted at 0 sessions.
- The live catalog and seed hold none of the old names. The previous seed and manifest are kept in
  `operations/web-20261204-2/` on H20, and `-1`'s catalog still has them; account copies made from the `-1` seed keep
  the old files until Reset.
- Config backup: `/etc/nginx/livecode-https.conf.bak-20261204-web11`.

Then on 2026-12-04 (17:50 CST), approved by Jiaqi ("yes. push. merge approve"): `/app/` and the three catalogs →
`/var/www/amphionlive-1.0-web-20261204-3`, built from `bd4482c` (main `7a22564`, web v95, `livecode-app-v95-h20`).
- The delegation card says when the picked scene runs without hand-offs; the Delegation switch is the user's, and a
  picked scene only recommends a value.
- **Hand-merged catalog:** at 17:24:28 another session edited `-2/workspaces-catalog.json` in place for its workspace
  service `releases/fourhz-native-110f6d1-1796376264` (top-level `fourhz_scene_protocol: 1`, per-scene `kind` and
  `tools`). `-3` carries that live file unchanged (this build's catalog equalled `-2`'s build). The deploy layer does not
  produce those fields: the next plain build drops them unless they come into `workspaces-catalog.online.json` or
  `build-web.mjs`, so merge the live catalog again before a switch.
- That service also loads its seeds from its own copy, `releases/fourhz-native-110f6d1-1796376264/demos` (identical to
  `operations/public-workspaces-20261123/demos` at the time), not through the old symlink: a seed change needs both.
- The five voice-cloning account copies made from the old seed (all unedited) now hold main's seed; backups and
  rollback are in `operations/web-20261204-2/` on H20.
- No workspaces restart (catalog and seeds unchanged). Config backup: `/etc/nginx/livecode-https.conf.bak-20261204-web12`;
  notes in `operations/web-20261204-3/`.

Then on 2026-12-04 (20:05 CST), approved by Jiaqi ("allow to push, deploy"): `/app/` and the three catalogs →
`/var/www/amphionlive-1.0-web-20261204-4`, built from `d714721` (main `2d23596`, web v96, `livecode-app-v96-h20`).
- A scene's page opens with Delegation off. Picking a game recommends Delegation off, and the page used to open only
  with it on, so Robot Yard and Voice Cloning answered every tool with "the page is not open".
- `-3` matched its build except the hand-edited catalog; `-4` carries that live catalog unchanged again.
- No workspaces restart. Config backup: `/etc/nginx/livecode-https.conf.bak-20261204-web13`; notes and the switch
  script in `operations/web-20261204-4/`.

To roll back to the 2026-11-30 release: `sudo cp -a /etc/nginx/livecode-https.conf.bak-20261201-web2
/etc/nginx/conf.d/livecode-https.conf && sudo nginx -t && sudo systemctl reload nginx`.

To switch again:

1. Build at the commit to release and copy it to H20:
   `rsync -a /tmp/amphionlive-1.0-web-<date>/ <h20>:/var/www/amphionlive-1.0-web-<date>/`
2. Point the three `alias` lines and `location = /demo/prompt-template` at the new folder.
3. Run `sudo nginx -t && sudo systemctl reload nginx`.

The service worker goes to the network first, so phones take the new client on their next load.

To roll back to the previous client, restore the backup and reload:
`sudo cp -a /etc/nginx/livecode-https.conf.bak-20261201-web /etc/nginx/conf.d/livecode-https.conf && sudo nginx -t && sudo systemctl reload nginx`
The old folder, `/var/www/amphionlive-1-web-toolturns-20261128/`, is untouched.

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

`waveform.js` is not needed: the orb replaces the waveforms. Before the switch, move the last three
rows into `main` and the rest into this layer.

2026-12-06 15:13 (China time), approved by 牛万成: `/app/` → `/var/www/amphionlive-1.0-web-20261206-2`.
- It is a copy of the previously served `…-20261206-1` with #94's 7 files swapped in (list in the release's
  `PATCH-20261206-2.txt`): the English developer guide (`api-guide.html`, with the Chinese one at
  `api-guide.zh-CN.html`), `api-usage.en.md`, and the device page in the app's language.
- Not a fresh build, because `…-20261206-1` carries in-place edits that are not on this branch: `admin.js` and
  `admin-public-usage.js`, `app.js`, `app-tools.js`, `prompt-template.js`, `sw.js` and `workspaces-catalog.json`.
  Whoever made them should bring them here, so the next plain build keeps them.
- Config backup: `/etc/nginx/livecode-https.conf.bak-20261206-web2`. Checked with Chrome on both domains under the
  production CSP. Record: `operations/web-english-20261206/README.md`.
