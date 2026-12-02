# dsh-pet-live: AmphionLive's voice for the desktop pets DSH users already have

Status: Proposed (2026-12-02)

A separate, public DSH plugin, `dsh-pet-live`, that gives an existing desktop pet
AmphionLive's voice and delegation, starting with the PC2005 `dsh-pet`, built on this
repository's core packages published to npm. For the project lead and the DSH maintainers.

## Problem

DSH users already have a desktop pet, and it cannot talk with them or work for them.

| Evidence | Where |
| --- | --- |
| Desktop pets are DSH's most-used plugin kind. `PC2005-cloud/dsh-pet` has about 6,900 GitHub stars and 805,612 npm downloads in 2026 (370,701 in November), and dozens of whale-girl pets copy it | GitHub and npm statistics, 2026-12-02 |
| Those pets show agent status and chat by text; `dsh-pet` reads replies aloud and turns a held-to-record clip into text, but none has full-duplex voice or hands work to the agent by voice | Their READMEs; `dsh-pet`'s `API.md` (`/voice/speak`, `/voice/hear`) |
| LiveCode's DSH plugin has the voice, the delegation and its own pet, but reaches a DSH user only as a whole product with a second pet, from GitHub Packages with a token | `harness/hosts/dsh`; [mirrors.md](../get-started/mirrors.md#the-private-amphionteam-packages) |
| LiveCode already drives `dsh-pet`, but only as an unused, animation-only example without `dsh-pet`'s lock, so its own idle actions and bubbles interrupt the voice | `harness/hosts/dsh/src/dsh-pet-link.ts`; `dsh-pet` `openapi.yaml`, `POST /lock` |

The cost: the users most likely to want a voice for their pet would have to install a
second pet to get one.

## Proposal

### What ships

`dsh-pet-live`, a DSH plugin in its own public repository, published to npm, installed with
`dsh plugin --profile desktop add dsh-pet-live`. It keeps exactly what makes a pet talk and
work:

| Kept | From |
| --- | --- |
| The orchestrator: voice turns, delegation, task reports, barge-in, approvals, memories | `@amphionlive/core` |
| The voice frontends: the ChatGPT voice login, OpenAI-compatible realtime, AmphionLive-1 | `@amphionlive/provider-codex`, `provider-realtime`, `provider-amphionlive1` |
| The audio engine and its prebuilt sidecars, Windows included | `@amphionlive/audio-io`, `livecode-voice-<platform>` |
| DSH's `HarnessAdapter`, controller, voice runtime and client controls | Moved from `harness/hosts/dsh/src` |

It leaves out recording and dataset export (`/live record`, `/live export`, `/live-export-log`)
and every other host.

### A new seam: `PetSurface`

How the voice shows up is a seam of its own, so the pet is the user's:

```ts
interface PetSurface {
  readonly id: string;                       // 'dsh-pet', 'builtin'
  available(): Promise<boolean>;             // is this pet installed and on
  attach(controls: VoiceControls): Promise<void>; // add start, stop, listen to the pet's menu
  present(view: LivecodeVoiceView): void;    // lifecycle, status, caption, working, approval
  detach(): Promise<void>;                   // give the pet back exactly as it was
}
```

Two implementations from the start:

- **`dsh-pet`**, over its documented HTTP API under `/dsh-pet-7340`. While voice is on it
  holds `dsh-pet`'s lock (`POST /lock`, renewed as its heartbeat asks), so the pet's own
  idle actions, chatter and balance bubbles stay quiet. It plays our five voice clips
  (`idle`, `hearing`, `speaking`, `waiting`, `working`) on the pet's body through
  `POST /anim` with a `url`, since `dsh-pet`'s pool has no listening or speaking animation;
  shows captions with `POST /broadcast` and `speak: false`; puts **开始语音 / 停止语音 /
  切换为持续聆听** under the pet's **更多** menu (`POST /menu/item`, long-polled
  `/menu/events`); and when voice ends it clears the bubble and releases the lock. A user
  who drags or hides the pet takes the lock back, and the surface waits for the next voice
  state change instead of taking it again.
- **`builtin`**, LiveCode's own pet and voice window, for a user without `dsh-pet`.

`dsh-pet-live` picks `dsh-pet` when it is available and `builtin` otherwise, and says which
in the notice that voice is on. Other pets (Codex pets, OpenPets) are later implementations of the same
seam.

### Public surfaces and versions

| Surface | Promise |
| --- | --- |
| The npm packages `@amphionlive/core`, the three providers and `audio-io` | Published from this repository at one version, semver from 1.0; before that, `dsh-pet-live` pins an exact version |
| `livecode-voice-<platform>` sidecars | Move from GitHub Packages to npm, still one version with the packages |
| `PetSurface` | Internal to `dsh-pet-live` until a second repository implements it |
| `dsh-pet`'s HTTP API | Theirs; `dsh-pet-live` checks it at attach and falls back to `builtin` when an endpoint it needs is missing |

This changes [voice-platform.md](voice-platform.md), which leaves publishing the packages out
of scope until a non-coding consumer needs them: `dsh-pet-live` is the first consumer outside
this repository, and it needs them now.

### Next to `livecode-dsh`

Both plugins stay. `livecode-dsh` keeps the full feature set, recording and export included,
for this team; `dsh-pet-live` is the community plugin. A profile holds one of them:

- The microphone is already exclusive across both, since every copy of the core shares one
  lock key (`Symbol.for('livecode.microphone-owner')`, `harness/core/src/host-support.ts:6`).
- Both name their command `/live`, so users keep one habit. `dsh-pet-live` checks at load
  whether `live` is registered and, if so, registers nothing and tells the user to remove
  one of the two.

### Repository

`AmphionTeam/dsh-pet-live`, MIT, public once this repository is public. It depends on the
published packages, so a fix in the core lands once and both plugins take it by version.

## Alternatives

- **Fork the code into the new repository.** Fastest to start, but the orchestrator and the
  sidecar would diverge, and every fix would land twice.
- **Contribute voice to `dsh-pet` itself.** It would reach the most users, but puts our
  sidecar, frontends and delegation under another project's release pace, and it already
  changes its API every few days (v0.4.7 to v0.4.9 in six days).
- **Keep it a mode of `livecode-dsh`.** Users would still install a second pet and a private
  package to get there.

## Not in scope

Pets outside DSH, other agents than DSH, a character of our own, and changes to the DSH pet
API (`PET_API_VERSION` stays 1).

## Open questions

1. Who publishes the npm packages, under which npm organization, and from when: the project
   lead, once this repository is public.
2. Whether `dsh-pet`'s maintainer would serve our voice clips as a pet pack, so `/anim` can
   play them by name instead of by `url`: to ask on their repository.
3. Whether the published core keeps the LiveCode name in its notices or takes AmphionLive:
   the project lead.

## Plan

1. **Publishable packages.** `core`, the three providers and `audio-io` build to standalone
   npm packages with their own `files` and no workspace-only imports. Exit: `npm pack` of
   each installs and imports in an empty folder.
2. **Repository skeleton.** `dsh-pet-live` with the DSH plugin moved from
   `harness/hosts/dsh`, minus recording and export, against the packed packages. Exit: it
   loads in DSH desktop on Windows and macOS, and voice with a delegated task works with the
   `builtin` surface.
3. **The `dsh-pet` surface.** Lock, clips, captions and menu items as above. Exit: with
   `dsh-pet` installed, its pet listens, speaks and works through a delegated task, its own
   actions stay quiet during voice, and it is unchanged after voice ends.
4. **Coexistence.** The `/live` check and the docs. Exit: a profile with both plugins loads
   with one `/live` and a notice.
5. **Release.** Packages and sidecars on npm, `dsh-pet-live` 0.1.0. Exit:
   `dsh plugin --profile desktop add dsh-pet-live` works on a clean machine without a token.

## Decision history

- 2026-12-02: Proposed. The project lead chose a separate repository named `dsh-pet-live`
  (provisional), published packages over a fork, `dsh-pet` as the first pet, the current
  character kept, and both DSH plugins kept side by side.
