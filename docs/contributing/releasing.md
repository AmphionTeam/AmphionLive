# Releasing

How AmphionLive's packages are versioned, checked and published to GitHub Packages, for
maintainers. Users install them as in [install.md](../get-started/install.md); the other
checks are in [testing.md](testing.md). Commands run from the repository root.

## What is published

Seven packages, under the `@amphionteam` scope on GitHub Packages, all at one version:

| Package | Built from | Holds |
| --- | --- | --- |
| `@amphionteam/amphionlive-pi` | `harness/hosts/pi` | The Pi extension |
| `@amphionteam/amphionlive-dsh` | `harness/hosts/dsh` | The DSH host plugin, the client bundle, the desktop pet and its assets, and the pet API. Installed under the alias `amphionlive-dsh`, its bundle name in a DSH profile |
| `@amphionteam/amphionlive-claude` | `harness/hosts/claude-code` | The Claude Code plugin at the package root, and its host in `dist/` (`amphionlive-claude-host`) |
| `@amphionteam/amphionlive-codex` | `harness/hosts/codex-cli` | The Codex CLI plugin manifests, MCP server, lifecycle hooks and `$live` skill, and the `amphionlive-codex`, `amphionlive-codex-host` and `amphionlive-codex-hook` commands |
| `@amphionteam/amphionlive-voice-linux-x64` | `harness/audio-io/npm/linux-x64` | The sidecar binary for Linux x64 |
| `@amphionteam/amphionlive-voice-darwin-arm64` | `harness/audio-io/npm/darwin-arm64` | The sidecar binary for macOS on Apple silicon |
| `@amphionteam/amphionlive-voice-win32-x64` | `harness/audio-io/npm/win32-x64` | The sidecar binary for Windows x64, with the C runtime linked in. Only DSH supports Windows |

- The other workspace packages (core, the controller, the frontends, recording, the audio
  engine's TypeScript half, the browser client) are not published. `scripts/stage-release.mjs`
  bundles what each plugin uses into it with esbuild (ESM, target `node22`), keeping
  dynamic imports as separate chunks, so the voice stack waits for `/live start`, and
  third-party imports as npm dependencies.
- A plugin that bundles the audio engine lists every platform package as optional
  dependencies at its own version; npm installs the matching one. Type declarations ship
  only where they import no workspace package.
- Staging copies `harness/hosts/claude-code/README.md`, `harness/hosts/codex-cli/README.md`
  and `harness/hosts/dsh/README.md` into their packages, so their links are absolute GitHub
  URLs.
- No host source, host change or host binary ships: the DSH package's `cordis.patch.yml`
  only adds AmphionLive's plugin to DSH's plugin list. Rust is used only for the sidecar.

## Versioning

- One version covers all seven packages: the `version` in the four adapters' `package.json`
  (`harness/hosts/pi`, `harness/hosts/dsh`, `harness/hosts/claude-code`,
  `harness/hosts/codex-cli`) and the three platform packages (`harness/audio-io/npm/linux-x64`,
  `darwin-arm64`, `win32-x64`). Staging refuses mixed versions.
- Staging writes the package version into the Claude Code and Codex CLI manifests
  (`plugin/.claude-plugin/plugin.json`, `plugin/.codex-plugin/plugin.json`); the checked-in
  version does not ship. No release step reads the versions of the root `package.json`,
  the unpublished packages or the Rust crate (`harness/audio-io/crate/Cargo.toml`).
- A release is the tag `v<version>` on the `main` commit it publishes; the workflow checks
  the tag only against `harness/hosts/pi/package.json`.
- A published version cannot be published again, and the workflow skips it; to fix a
  release, raise the version and release again.
- The release record is the tag and the commits since the preceding tag. Publishing
  does not create a separate GitHub Release.
- Each package links to this repository through `repository`. GitHub manages
  [package visibility separately from inherited access](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility).
  The npm registry requires authentication for public packages too.

The first release using the seven `@amphionteam/amphionlive-*` names is `v0.2.2`.
The original `v0.2.1` tag used the retired names. Those seven private packages were
removed. The `v0.2.0` tag was never published. The five `0.1.0` packages shipped
under `@petrichor20211`. [Release history](https://github.com/AmphionTeam/AmphionLive/issues/74)

## Check before a release

```bash
pnpm package:check
# Ends with "Installed ... from a scoped registry; Pi, DSH, Claude Code and Codex load and share ..."
```

This runs `pnpm build`, `pnpm audio:package` (a release build of this machine's sidecar,
copied into its platform package) and `node scripts/package-check.mjs`. It needs Rust, a
Linux x64 or macOS arm64 machine, and network access to the npm registry. The check:

1. Stages and packs the four plugins and every platform package whose binary is present
   (at least this machine's).
2. Serves the `@amphionteam` scope from a local registry on `127.0.0.1`, everything else
   from the npm registry, and installs each plugin into a fresh project with
   `--ignore-scripts`, as a user does.
3. Loads each plugin:
   - Pi: the extension registers `/live`, the **Ctrl+Shift+L** shortcut and its
     confirmation listeners without loading the sidecar engine.
   - DSH: installed as `amphionlive-dsh`, its files are present and its host plugin and
     `amphionlive-dsh/pet-api` import.
   - Claude Code: the manifest carries the package version, `claude plugin validate` passes
     when `claude` is on `PATH`, and the host starts and announces itself.
   - Codex CLI: the package has the plugin manifest, `.mcp.json` and the `live` skill, and
     no root `plugin.json` (it would hide the hooks). `scripts/codex-cli-host-smoke.mjs`
     registers and removes the plugin with `codex` when it is on `PATH` (or
     `AMPHIONLIVE_TEST_CODEX` names it) and checks the SessionStart hook's context, MCP
     discovery of `live`, `listen`, `task_result` and `say`, status and shutdown, without
     starting voice.
4. Fails if any JavaScript file of an installed plugin imports an unpublished
   `@amphionlive/*` workspace package.
5. Resolves the sidecar binary from every plugin, which must be executable, and starts it
   once.

Lifecycle scripts stay off, so Electron's runtime download for the DSH desktop pet is not
checked. To stage without installing:

```bash
pnpm build
pnpm audio:package    # optional; without it, the platform packages are skipped
pnpm release:stage    # prints "Staged <name>@<version>" per package, into node_modules/.cache/amphionlive-release
```

`--out <dir>` stages elsewhere, and `--only pi,dsh,claude,codex,voice` picks packages.

## Publish

Pushing a `v*` tag publishes.

1. Raise the version in the seven `package.json` files named in [Versioning](#versioning)
   and the checked-in Claude Code and Codex CLI plugin manifests. Check the DSH fallback
   range in `harness/hosts/web/control.mjs` when changing the major version. Update the
   [installation guide](../get-started/install.md) and merge the change to `main`.
2. Tag the merge commit and push the tag:

   ```bash
   git switch main && git pull
   version=$(node -p "require('./harness/hosts/pi/package.json').version")
   git tag "v$version"
   git push origin "v$version"
   gh run list --workflow release.yml --limit 1    # shows the Release run for the tag
   ```

3. When the run has finished, check the packages:

   ```bash
   for name in pi dsh claude codex voice-linux-x64 voice-darwin-arm64 voice-win32-x64; do
     pkg="/orgs/AmphionTeam/packages/npm/amphionlive-$name"
     gh api "$pkg" --jq '[.name, .visibility] | @tsv'
     gh api "$pkg/versions" --jq '.[].name' | grep -Fx "$version" || exit 1
   done
   ```

4. Verify that all seven entries are public and include the tagged version.

| [Release workflow](../../.github/workflows/release.yml) job | Runs on | Does |
| --- | --- | --- |
| `sidecar-linux` | An `ubuntu:20.04` container on `ubuntu-24.04` | Builds the release sidecar and fails if it needs a glibc newer than 2.31, so it runs on Ubuntu 20.04 and newer |
| `sidecar-macos` | `macos-15` | Builds the release sidecar for `darwin-arm64` |
| `sidecar-windows` | `windows-2022` | Builds the release sidecar for `win32-x64`, linking the C runtime in (`-C target-feature=+crt-static`, and `harness/audio-io/crate/windows-static-crt.cmake` for Opus) so it runs without the VC++ redistributable |
| `publish` | `ubuntu-24.04`, Node.js 24, the pinned pnpm | For a tag, checks that it names the version; runs `pnpm build`; places the three sidecars; runs `node scripts/package-check.mjs`; stages the packages; publishes the three platform packages first, then the Pi, DSH, Claude Code and Codex CLI plugins |

- The publish step skips an already-published version, so rerunning a run that failed
  partway publishes the rest. It publishes with the workflow's `GITHUB_TOKEN`, and a second
  release for the same ref waits for the first instead of cancelling it.
- To recover an existing tag, run the workflow from `main` and pass the tag. All three
  sidecar builds and the publish job check out the same tagged commit. Run the dry run
  first, then repeat with publishing enabled:

  ```bash
  gh workflow run release.yml --ref main -f release_tag=v0.2.2
  gh workflow run release.yml --ref main -f release_tag=v0.2.2 -f publish=true
  ```

- A manual branch run without a tag can still stage and dry-run the selected commit.
  Real publishes require a tag that matches the package version. The workflow reads back
  all seven versions from GitHub Packages and checks their linked repository.

### When the macOS job cannot run

If `sidecar-macos` fails before it starts (for example "The configuration ... is not
supported" when the repository has no macOS runner), `publish` is skipped and nothing is
published. Publish the tag from an Apple silicon Mac instead, with Node.js 22.19 or newer,
Rust, the Xcode command line tools and `gh` signed in with `write:packages`
(`gh auth refresh -s write:packages`). The publishing account needs package write access. Creating the first package under the organization also requires permission to create organization packages.

```bash
git clone https://github.com/AmphionTeam/AmphionLive.git && cd AmphionLive
./scripts/publish-from-mac.sh v0.2.2              # builds, checks, stages and dry-runs every publish
./scripts/publish-from-mac.sh v0.2.2 --publish    # publishes for real
```

`scripts/publish-from-mac.sh` checks the tag out in a temporary worktree, builds the
`darwin-arm64` sidecar, takes the `linux-x64` and `win32-x64` sidecars from the tag's Release
run (`--run <id>` picks another), runs `package-check.mjs` and `stage-release.mjs`, and
publishes in the workflow's order with your `gh` token, skipping versions already
published.
