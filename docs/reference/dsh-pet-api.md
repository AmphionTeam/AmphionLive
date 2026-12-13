# DSH pet API (experimental)

This page is for developers of an existing DSH desktop pet, or another DSH client module,
who want their character to show AmphionLive's voice state and offer voice controls in place
of AmphionLive's own pet. How DSH users talk to AmphionLive is in [dsh.md](../get-started/hosts/dsh.md); how
the DSH host plugin is built is in
[hosts.md](../architecture/hosts.md#dsh-its-own-controller).

## Example

Inside a DSH client module, after AmphionLive's client module has mounted
`remote.livecodeVoice`, take both services from the client service scope and bind one
explicitly chosen conversation. Wire the commands to your pet's menu, on explicit user
actions only, and drive its state from `watch()`. `showVoiceState`, `clearVoiceState` and
`reportError` stand for your pet's own functions:

```ts
import {createPetVoice} from 'amphionlive-dsh/pet-api';

const voice = createPetVoice(
  {commands: ctx.get('remote.commands'), livecodeVoice: ctx.get('remote.livecodeVoice')},
  selectedSessionId
);

// From your pet's menu entries:
//   await voice.start();
//   await voice.stop();
//   await voice.setTalkMode('push');   // or 'open'
//   await voice.setSurface('external'); // or 'builtin'

try {
  for await (const view of voice.watch()) {
    // Your pet chooses its animation; caption text is optional.
    showVoiceState(view);
  }
} catch (error) {
  reportError(error); // resync, ordering, version, session or transport: bind again
} finally {
  clearVoiceState();
  voice.dispose();
}
```

## What it exposes

`amphionlive-dsh/pet-api` exports `createPetVoice`, a framework-free binding over two DSH
client Remote services: `remote.commands` (DSH's command service) and
`remote.livecodeVoice` (AmphionLive's voice Remote, which AmphionLive's client module
mounts). It sends only `/live` commands, which AmphionLive's DSH controller handles, and reads
its state from the voice Remote.

It opens no HTTP server and exposes no audio engine, credentials, task execution or way
around approvals: the microphone, the voice model and the delegated tasks stay in the DSH
host. AmphionLive's own pet talks to the host over a private loopback bridge with its own
token, which is not part of this API.

| Import | What it gives |
| --- | --- |
| `amphionlive-dsh/pet-api` | `createPetVoice`, `PET_API_VERSION`, and the types `PetVoice`, `PetRemote`, `AmphionLiveVoiceView` |
| `amphionlive-dsh/pet-adapter-example` | `attachPetVoice`, a compiled example of wiring a binding to a pet's menu and state hooks |
| `amphionlive-dsh/dsh-pet-link` | `linkDshPet`, an animation-only link to the PC2005 dsh-pet HTTP API |

## Calls

`createPetVoice(remote, sessionId)` throws `A DSH session ID is required` for an empty or
blank id. Creating a binding starts nothing: it opens no microphone, hides nothing and
changes no setting. `voice.version` is `1` and `voice.sessionId` is the bound session id.

| Call | Sends | Does | Returns |
| --- | --- | --- | --- |
| `start()` | `/live start-owned` | Starts voice in the bound conversation | Reply text ([Start and stop](#start-and-stop)) |
| `stop()` | `/live stop-owned` | Stops voice in the bound conversation, or cancels its start | Reply text ([Start and stop](#start-and-stop)) |
| `setTalkMode('open' \| 'push')` | `/live ptt off` / `/live ptt on` | Switches between the open microphone and push-to-talk | Reply text |
| `setSurface('builtin' \| 'external')` | `/live surface builtin` / `external` | Shows or hides AmphionLive's own pet, bubble and voice window | Reply text |
| `watch()` | None; reads `remote.livecodeVoice` | Streams the bound conversation's voice state | Async generator of `AmphionLiveVoiceView` |
| `dispose()` | None | Releases the binding's subscriptions | Nothing |

A command method resolves with the command's reply text, such as `AmphionLive voice on.`, and
rejects with an `Error`. A binding never retries a command by itself.

| Rejects with | When |
| --- | --- |
| The gateway's message, or `AmphionLive command transport failed` | The gateway reports that the call failed |
| `execute`'s own error | That call rejects |
| `Missing AmphionLive command result` | The host returns no result |
| The host's text, such as `AmphionLive failed: Voice belongs to another session.` | The command fails |
| `Invalid talk mode`, `Invalid pet surface` (thrown at once) | `setTalkMode` or `setSurface` gets any other argument |

### Start and stop

Voice belongs to the conversation that started it, and `start()` and `stop()` act only on
the bound one. While another conversation owns voice, both reject with
`AmphionLive failed: Voice belongs to another session.`

| Call | Resolves with |
| --- | --- |
| `start()` | Once voice is on, `AmphionLive voice on.` (or `AmphionLive voice on, recording this session as a dataset.`); `AmphionLive voice is already on.`; `AmphionLive start cancelled.` when a stop cancelled it |
| `stop()` | `AmphionLive voice stopped.`; `AmphionLive voice is not on.` when voice was off. Called during a start, it cancels the start |

A failed start, such as one without a ChatGPT voice login, rejects with the reason. When
the user opens another conversation in DSH, a running voice session moves there by itself;
dispose the old binding and bind the selected one to follow it.

### Talk mode and presentation

`setTalkMode('push')` turns push-to-talk on and `setTalkMode('open')` turns it off, for the
running session and later ones, until the DSH plugin restarts. It rejects while another
conversation owns voice. The talk key (**F8**, or `AMPHIONLIVE_PTT_KEY`) stays in AmphionLive's
DSH client: the API offers no hold or tap gestures
([what users see](../get-started/hosts/dsh.md#push-to-talk)).

`setSurface('external')` hides AmphionLive's own pet, speech bubble and voice window, so only
your pet presents voice; `setSurface('builtin')` brings them back. Neither stops voice or
tasks. It is a user preference: change it only on an explicit user action, never
automatically when your pet installs or binds, and once it is `external`, your pet must
offer the voice controls. `/live surface builtin`, `/live mode pet` and `/live mode plain`
always restore AmphionLive's presentation. The setting is kept in memory, is `builtin` again
after the DSH plugin restarts, does not change when a binding is disposed, and shows in
the view's `externalSurface` field.

## State stream

`watch()` yields a snapshot of the bound conversation, then one `AmphionLiveVoiceView` per
update. Updates that arrive while your loop is busy are merged, so a slow consumer gets
the latest view, not every step. A binding allows one active `watch()`; a second fails
with `Pet voice binding already has a watcher`. Watching a conversation while voice is off
also points AmphionLive's own desktop pet at it, as selecting the conversation in DSH does.

| Field | Meaning |
| --- | --- |
| `selectedSessionId` | The bound conversation |
| `activeSessionId` | The conversation that owns voice, or `null` when voice is off |
| `voiceSessionId` | The running voice session's id, or `null` |
| `lifecycle` | `off`, `connecting`, `on` or `stopping` |
| `status` | `{state, working?, reason?, talk?}` or `null`; `state` is `connecting`, `listening`, `hearing`, `speaking`, `approval`, `stopping`, `devices`, `ended` or `unavailable`, and `talk` is `idle`, `held` or `turn` |
| `working` | A delegated task is running |
| `caption` | The latest live caption, `{role, text, truncated?}` with `role` `user` (yours) or `assistant` (the voice model's), or `null` |
| `approval` | A pending approval, `{title, summary, riskCategory, expiresAt?, approveWord, denyWord}`, or `null`. In DSH `title` is the tool name and `riskCategory` is always `other`; it stays `null` with AmphionLive-1.0, which leaves approvals to DSH's own prompt |
| `talkMode` | `open` or `push` |
| `pttKey` | The talk key, such as `F8` |
| `controlGeneration` | A counter that changes when voice starts, stops or ends, and when the talk mode changes |
| `historyFailed` | A voice note could not be saved to the conversation's log during this session |
| `uiMode` | `pet` or `plain`, AmphionLive's own presentation mode |
| `externalSurface` | The user chose an external pet (`setSurface('external')`) |
| `desktopConnected` | AmphionLive's own desktop pet is running |

`uiMode`, `externalSurface` and `desktopConnected` are optional in the type; the host
always sends them. A conversation that does not own voice sees `status`, `caption` and
`approval` as `null` and `working` and `historyFailed` as `false`: it learns only that
voice is on elsewhere. While voice is off, only the conversation that last owned it keeps
its final `status` (`ended`, or `unavailable` with a reason). Captions are optional for a
pet: animate from `lifecycle`, `status`, `working` and `approval`.

The stream checks what it receives and ends with an error instead of showing stale state.
On any of these, clear your voice animation, report the error, and create a fresh binding.

| Error | When |
| --- | --- |
| `Unsupported AmphionLive wire version` | A frame's `schemaVersion` is not `1` |
| `AmphionLive resync required; reconnect the pet binding` | The host's queue for this watcher overflowed: more than 128 notes or 512 KiB waiting (`MAX_QUEUED_NOTES`, `MAX_QUEUED_NOTE_BYTES` in `harness/hosts/dsh/src/voice-runtime.ts`) |
| `Invalid AmphionLive stream ordering; reconnect the pet binding` | A live view carries a different `hostEpoch` from the snapshot, or a revision not newer than the last one |
| `AmphionLive session mismatch` | A view is for another conversation |
| `AmphionLive voice stream ended; reconnect the pet binding` | The stream ended while the binding was still active |
| A transport error | The Remote failed |

## Disposal

`dispose()` aborts the binding's subscriptions, and every later call rejects with
`Pet voice binding is disposed`; a running `watch()` loop ends quietly, without an error.
It does not undo a command already sent, stop voice or a task, reset another pet, or change
the presentation preference. Dispose the binding when your pet unloads or the user selects
another conversation.

## `attachPetVoice`

`amphionlive-dsh/pet-adapter-example` exports `attachPetVoice(remote, sessionId, hooks)`,
which does the wiring of the example against three hooks your pet supplies:

| Hook | Called with | Your pet does |
| --- | --- | --- |
| `addVoiceMenu(actions)` | `{start, stop, useThisPet, restoreBuiltin}`; `useThisPet` is `setSurface('external')`, `restoreBuiltin` is `setSurface('builtin')` | Adds only these entries, and returns a function that removes only them |
| `setVoiceState(view)` | Each `AmphionLiveVoiceView`, then `null` when the binding ends | Animates as it sees fit; `null` releases the adapter's state |
| `reportError(error)` | A stream error | Shows or logs it |

It returns `{dispose, settled}`. Call `dispose()` when the pet unloads or the user selects
another conversation: it disposes the binding, removes the menu entries and calls
`setVoiceState(null)`, once. `settled` resolves when the state loop has ended, for
teardown checks. When the stream fails, the adapter reports the error and cleans up the
same way.

Implement the hooks in your pet's own supported extension API; never patch a pet's files
or replace its whole menu or animation configuration. The example is an integration
boundary, not a validated adapter for any particular pet. A pet that runs in its own
process, outside the DSH client, needs its own supported bridge to a DSH client module
that holds the binding.

## `linkDshPet` for PC2005 dsh-pet

`amphionlive-dsh/dsh-pet-link` exports `linkDshPet(voice, options)`, which drives the
animations of the PC2005 dsh-pet through its documented HTTP API:

| Option | Meaning |
| --- | --- |
| `baseUrl` | The dsh-pet API base URL: `http:` or `https:`, path exactly `/dsh-pet-7340`, no credentials, query or fragment |
| `petId` | The pet to animate |
| `animations` | Animation names for the poses `listening`, `hearing`, `speaking`, `working` and `approval` |
| `onAccepted(playbackId)` | Called with the playback id dsh-pet returns: accepted, not played (dsh-pet's `/playback/<playbackId>` reports playback) |

It throws at once with `Expected an explicit dsh-pet API base URL` for any other
`baseUrl`, and with `Pet ID and animation names are required` for an empty `petId` or a
blank animation name.

While the bound conversation owns voice and voice is on, each change of pose sends one
`POST <baseUrl>/anim?pet=<petId>` with the animation name, with a 5 s timeout. Speaking
wins over a pending approval, then a running task, then hearing, then listening. Nothing
is sent while voice is off, and no reset is sent at the end, so the pet keeps the last
animation it was given.

`linkDshPet` owns the binding it is given: it returns `{done, dispose}`, where `dispose()`
also disposes the binding, and `done` rejects on a stream, transport or dsh-pet error. It
adds no menu entries, never starts voice, and does not change the pet's configuration.
To check the [integration](../../harness/hosts/dsh/src/dsh-pet-link.ts) against a test pet,
compare the ID from `onAccepted` with the pet's `/playback/<playbackId>` response.

## Versioning

The API is experimental: `PET_API_VERSION` is `1` (`harness/hosts/dsh/src/pet-api.ts`),
and names, fields and behavior can change in any release; check `version`.

The published package carries these entry points without TypeScript types: release
staging (`scripts/stage-release.mjs`) ships a type declaration only when the files it
imports reach no workspace package, and `pet-api.d.ts` reaches `@amphionlive/core` through
`voice-protocol.d.ts`. Type them from this page or from a checkout.

## Known limitations

- No third-party pet has been validated with this API in the official DSH app.
- The API offers no push-to-talk gestures, voice history, device or voice pickers, or
  approval answers; approvals are answered by voice or in DSH's own prompt.
