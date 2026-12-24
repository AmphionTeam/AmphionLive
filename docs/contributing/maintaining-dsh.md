# Maintaining AmphionLive in DSH

A checklist for whoever maintains `amphionlive-dsh`: record what is installed, tell a local
build from a published release, check a change, release it and roll it back. Using it is in
[the DSH page](../get-started/hosts/dsh.md), the package itself in its
[README](../../harness/hosts/dsh/README.md), and publishing every package in
[releasing.md](releasing.md). Commands run from the repository root unless a step says
otherwise.

## 1. Record what is installed

Before a test, an update or a rollback, write down four things: the DSH app version, the
route and version of AmphionLive in the profile, the AmphionLive commit, and the profile's
bundles. On macOS:

```bash
/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "/Applications/DeepSeek Harness.app/Contents/Info.plist"   # the DSH version
PROFILE="$HOME/.dsh/profiles/desktop"   # or your profile's folder
pnpm --dir "$PROFILE" list amphionlive-dsh --depth 0      # the route and version AmphionLive loads from
node -p 'require(process.argv[1] + "/node_modules/amphionlive-dsh/package.json").version' "$PROFILE"   # the installed package version
node -p 'require(process.argv[1] + "/package.json").dsh.profile.bundles.join(" ")' "$PROFILE"         # the bundles DSH loads
git log -1 --oneline                                      # in the checkout, for a source install
```

The DSH version must be at least the `engines.dsh` floor in `harness/hosts/dsh/package.json`.
Other bundles in the list, such as another project's DSH plugin, belong to that project;
leave them alone when you change AmphionLive. Never write API keys, `auth.json` or `.env`
contents into a test record.

## 2. Tell a local build from a published release

| What `pnpm list` shows | What it is | Counts as |
| --- | --- | --- |
| `npm:@amphionteam/amphionlive-dsh@<version>` | A package published to GitHub Packages | The public release `v<version>` |
| `link:` to a checkout's `harness/hosts/dsh` | A [source install](../get-started/from-source.md#dsh) | The checked-out commit, whatever its `version` says |
| `link:` or `file:` to any other folder | A local build, for example a staged package | A local test build only |

- A public release is the tag `v<version>` on `main` and the packages published from it
  ([Versioning](releasing.md#versioning)). The `version` in a source checkout does not say
  which commit is installed; the commit does.
- Give a local test build a version no release uses, such as a prerelease suffix
  (`1.0.2-test.1`), so a record cannot mistake it for the release.
- A result on a local build or a source install says nothing about the published package
  until it is repeated on the published package. Name the route and version with every
  result.

## 3. Install and check

Pick one route and load only one copy of AmphionLive into a profile:

| Route | Install | Switch or remove |
| --- | --- | --- |
| Published package | [install.md, DSH](../get-started/install.md#dsh) | [Update and uninstall](../get-started/install.md#update-and-uninstall) |
| Source | `./scripts/install.sh --host dsh` ([from-source.md, DSH](../get-started/from-source.md#dsh)) | [Switch](../get-started/from-source.md#switch-between-a-source-install-and-the-published-packages), [uninstall](../get-started/from-source.md#uninstall) |

After installing, quit DSH fully and reopen it. Then check, in order:

1. DSH's Plugins page lists AmphionLive, and step 1's `pnpm list` shows the route you meant.
2. A conversation shows AmphionLive's microphone button, and `/live` is a command.
3. The voice model is set in **Settings → AmphionLive** or with `/live model`
   ([voice-frontends.md](../user-guide/voice-frontends.md)).
4. In a test folder, start voice and ask "What files are in this folder?" The reply matches
   the folder, and the Trajectory tab shows `AmphionLive voice started` and, after
   `/live stop`, `AmphionLive voice ended · <n> exchanges · <s>s`.

The pet's first start downloads Electron's runtime; fetch it ahead as in
[install.md](../get-started/install.md#dsh) or, in a checkout,
`pnpm --filter @amphionlive/host-dsh exec install-electron`. Problems are in
[troubleshooting.md, DSH](../get-started/troubleshooting.md#dsh).

## 4. Check a change

After pulling or changing code, rebuild and run the DSH checks from the
[package README](../../harness/hosts/dsh/README.md#build-and-verify):

```bash
pnpm dsh:install                                 # install, then build the DSH package, its dependencies and the sidecar
pnpm test adapter-dsh                            # the tests/adapter-dsh-* files; all pass
pnpm typecheck                                   # no errors
pnpm --filter @amphionlive/host-dsh lint         # no errors
```

Then quit DSH fully and reopen it; a running DSH keeps the old build. The tests use fakes of
DSH, so repeat [step 3](#3-install-and-check) in the real app before calling a change done.
A new DSH release needs no AmphionLive release as long as it meets the `engines.dsh` floor
([why](../../harness/hosts/dsh/README.md#what-is-in-the-package)).

## 5. Release

The DSH package ships with the other six at one version; follow
[releasing.md](releasing.md). For DSH in particular:

- `pnpm package:check` installs the DSH package as `amphionlive-dsh` and imports its host
  plugin and `amphionlive-dsh/pet-api`, but does not run the Electron download.
- Pushing the tag `v<version>` starts the Release workflow; check its run for that tag
  (`gh run list --workflow release.yml`) and then the published versions as in
  [Publish](releasing.md#publish). Publishing creates no separate GitHub Release.
- When the macOS job cannot run, `./scripts/publish-from-mac.sh v<version>` builds the tagged
  commit, takes the other two sidecars from the tag's Release run (`--run <id>` picks
  another run) and dry-runs every publish; add `--publish` only after the dry run passes
  ([When the macOS job cannot run](releasing.md#when-the-macos-job-cannot-run)).
- After the run, install the published version into a profile that has no source link
  ([section 2](#2-tell-a-local-build-from-a-published-release)) and repeat
  [step 3](#3-install-and-check).

## 6. Roll back

Record the current state first ([step 1](#1-record-what-is-installed)) and stop voice with
`/live stop`. `dsh plugin` passes its arguments to pnpm in the profile, so the install
command takes an exact version as well as a range.

| From | To | Do |
| --- | --- | --- |
| A published version | An earlier published version | `"$DSH" plugin --profile desktop add "amphionlive-dsh@npm:@amphionteam/amphionlive-dsh@<version>"` with the exact version (`$DSH` as in [install.md](../get-started/install.md#dsh)) |
| A source install | An earlier commit | In the checkout, `git switch --detach v<version>` and rebuild with `pnpm dsh:install`; the `link:` stays as it is |
| A source install or local build | A published version | The published-package command in [Switch](../get-started/from-source.md#switch-between-a-source-install-and-the-published-packages) |
| Any | No AmphionLive | `"$DSH" plugin --profile desktop remove amphionlive-dsh` ([uninstall](../get-started/from-source.md#uninstall)) |

Then quit DSH fully, reopen it, and repeat [step 3](#3-install-and-check). An exact version
stays pinned until you add a range again ([Update and uninstall](../get-started/install.md#update-and-uninstall)).
`npm view @amphionteam/amphionlive-dsh versions` lists the published versions once npm can
read the scope ([install.md, step 1](../get-started/install.md#1-let-npm-read-the-scope)).
Settings, recordings and exports stay in place across every route.

A bad release is not replaced: a published version cannot be published again. Fix it on
`main`, raise the version and release again ([Versioning](releasing.md#versioning)); until
then, users pin the last good version as above.

## With the AmphionLive Browser extension

[AmphionLive Browser](https://github.com/AmphionTeam/amphionLive-browser) adds its own DSH
plugin, which lets DSH read and operate Chrome pages. It is built, installed and removed
from that repository (`pnpm install-local`, `pnpm install-local --uninstall`), not from
here, and it appears as a separate bundle in the profile. Its
[desktop assistant guide](https://github.com/AmphionTeam/amphionLive-browser/blob/v0.1.18/docs/DESKTOP-ASSISTANT.md)
covers the combination; for AmphionLive's voice model settings, follow this repository's
docs. With both installed:

- Keep one desktop pet: AmphionLive's. The extension's own pet stays off.
- Talk to one side at a time. While voice is on in DSH, do not also talk to the extension
  in the web page: both pick up the microphone. Run `/live stop` before you start a
  conversation in the web page, and end that conversation before you hand work to DSH.
- Removing the browser plugin with `pnpm install-local --uninstall` leaves AmphionLive
  installed.
