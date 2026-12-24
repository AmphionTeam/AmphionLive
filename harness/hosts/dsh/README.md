# amphionlive-dsh

AmphionLive for DSH (DeepSeek Harness), the desktop app: a DSH profile plugin that adds voice
sessions, a desktop pet and a floating voice window, while the coding agent in the DSH
conversation does the work. It is published as `@amphionteam/amphionlive-dsh` on GitHub
Packages and installed into a DSH profile under the name `amphionlive-dsh`.

| Topic | Page |
| --- | --- |
| Commands, push-to-talk, the pet and voice window, where files go, known limitations | [Using AmphionLive in DSH](https://github.com/AmphionTeam/AmphionLive/blob/main/docs/get-started/hosts/dsh.md) |
| Install | [The published package](https://github.com/AmphionTeam/AmphionLive/blob/main/docs/get-started/install.md#dsh) or [from source](https://github.com/AmphionTeam/AmphionLive/blob/main/docs/get-started/from-source.md) |
| Drive AmphionLive voice from an existing third-party pet | [DSH pet API (experimental)](https://github.com/AmphionTeam/AmphionLive/blob/main/docs/reference/dsh-pet-api.md) |
| How DSH meets the adapter contract, and its own controller | [Hosts architecture](https://github.com/AmphionTeam/AmphionLive/blob/main/docs/architecture/hosts.md#dsh-its-own-controller) |
| Recording and export formats | [Datasets](https://github.com/AmphionTeam/AmphionLive/blob/main/docs/recording/datasets.md) |
| Maintain it: versions, local builds versus releases, releasing, rolling back | [Maintaining AmphionLive in DSH](https://github.com/AmphionTeam/AmphionLive/blob/main/docs/contributing/maintaining-dsh.md) |

## What is in the package

| Part | Entry | What it does |
| --- | --- | --- |
| Host plugin | `.` (`dist/index.js`) | The Cordis plugin `amphionlive-dsh`: `/live`, the log-only `/live-note` and `/live-export-log`, and the `livecodeVoice` Remote for input, state, history, and voice-model settings/account RPCs (`getConfig`, `saveConfig`, `startLogin`, `logout`, `probeServer`). Core's session code, the frontend registry and the lab's frontends load on the first voice start; the sidecar starts with each voice session and for `/live devices` |
| Client module | `./client` (`lib/client.js`) | Plain-text routing from the composer, the microphone button, the push-to-talk key, the **Settings → AmphionLive** panel, AmphionLive rows in the Trajectory tab, and empty renderers that keep AmphionLive's command rows out of the conversation |
| Desktop helper | `desktop/` | An Electron app with the pet, its speech bubble and the voice window. It only presents state; the host owns the microphone, the frontend and the tasks |
| Pet API | `./pet-api`, `./pet-adapter-example`, `./dsh-pet-link` | The experimental public API for third-party pets |
| Pet assets | `assets/pet/` | The pet's videos and their upstream license, `LICENSE.dsh-pet` |
| Bundle patch | `cordis.patch.yml` | Inserts the host plugin by the relative path `./dist/index.js`, so `link:` and `file:` installs in a profile resolve |
| Display metadata | `./locale/*.json` (`locale/`), `./icon` (`assets/icon.png`) | The title, description and icon DSH's Plugins page shows for the bundle, read by package name without loading the plugin |

The `dsh` field in `package.json` points DSH at `cordis.patch.yml` and lists the DSH client
packages the client module is injected with. The plugin's `Config` is empty.

Nothing in the package pins a DSH release. `engines.dsh` names the oldest DSH it runs in,
and DSH checks only that floor. The DSH modules the host imports, `@deepseek-ai/cordis` and
`@deepseek-ai/dsh-typert-protocol`, are peer dependencies, which DSH resolves to the copies
it ships; a dependency on one would load a second copy, fixed at one DSH release. The
client imports only React from DSH's module table, and an `inject` entry DSH lacks is
skipped. `tests/adapter-dsh-plugin.test.ts` keeps these rules.

## How it works

- DSH has its own controller (`src/controller.ts`), so a `/live` action added to the shared
  controller has to be ported here; `DshHarnessAdapter` (`src/adapter.ts`) maps DSH's
  agent, session events and approvals onto core's `HarnessAdapter`.
- Voice state lives in `AmphionLiveVoiceRuntime` (`src/voice-runtime.ts`) and reaches the
  client through the `livecodeVoice` Remote. Durable voice rows are `/live-note` command
  results, because a plugin cannot add its own session event types.
- The host starts the desktop helper when the client first watches a conversation's voice
  state, only inside the DSH desktop app (`process.versions.electron` or
  `DSH_DESKTOP_NODE_EXECUTABLE`). The helper reaches the host over a private HTTP bridge on
  `127.0.0.1` with a random port and a 32-byte bearer token, which rejects any request with
  an `Origin` header (`src/desktop-bridge.ts`); its renderers run sandboxed, without Node,
  and it quits as soon as the host stops answering. On its first start it downloads
  Electron's runtime in a child process (`src/desktop.ts`).

## Build and verify

```bash
pnpm dsh:install   # pnpm install --frozen-lockfile, then builds @amphionlive/host-dsh, its dependencies and the sidecar
ls harness/hosts/dsh/dist/index.js harness/hosts/dsh/lib/client.js   # both files are listed
pnpm test adapter-dsh                          # the tests/adapter-dsh-* files; all pass
pnpm typecheck                                  # no errors
pnpm --filter @amphionlive/host-dsh lint        # no errors
```

- The `@amphionlive/*` packages `pnpm dsh:install` builds are shared code, not an install of
  Pi. After a change here, `pnpm --filter @amphionlive/host-dsh build` (`tsc --build`, then
  `scripts/build-client.mjs`) is enough; after one in a workspace dependency, run
  `pnpm --filter '@amphionlive/host-dsh...' build`. Then quit DSH fully and reopen it.
- `scripts/build-client.mjs` bundles `src/client` into `lib/client.js`, wrapped in DSH's
  `window.__ModuleLoader__.load` contract. React, Cordis, three `@deepseek-ai/dsh-client-ui-*`
  packages and `@amphionlive/core` stay external and resolve through DSH's module table, so
  client code may import only types from `@amphionlive/core` (a runtime import fails in DSH).
  `zod` is bundled in. Never edit the generated `lib/client.js`.
- The host tests use structural fakes of DSH's `Context`, `Agent` and `Session`
  (`tests/support/dsh-host.ts`), so no DSH install is needed. `applyWith(ctx, deps)` in
  `src/index.ts` takes `AmphionLivePluginDependencies`, which extends `AmphionLiveDshDependencies`
  (`src/controller.ts`), to inject the controller, the audio engine, the ChatGPT voice login
  frontend or a configured one, the config path, the session and the recording and export
  directories.
- A new or changed `/live` action changes the `switch` in `src/commands.ts` with its input
  hint and unknown-action message, the controller, the commands table in
  [dsh.md](https://github.com/AmphionTeam/AmphionLive/blob/main/docs/get-started/hosts/dsh.md) and the
  DSH column of
  [features.md](https://github.com/AmphionTeam/AmphionLive/blob/main/docs/user-guide/features.md).
- Verify product behavior in the official DSH desktop app, and never modify DSH itself: not
  its app files, not its own `cordis.yml`.
