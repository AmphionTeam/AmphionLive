# Releasing

How LiveCode's packages are versioned, checked and published to GitHub Packages, for
maintainers. Users install them as in [install.md](../get-started/install.md); the other
checks are in [testing.md](testing.md). Commands run from the repository root.

## What is published

Six packages, under the `@petrichor20211` scope on GitHub Packages, all at one version:

| Package | Built from | Holds |
| --- | --- | --- |

  bundles what each plugin uses into it with esbuild (ESM, target `node20`), keeping
  dynamic imports as separate chunks, so the voice stack waits for `/live start`, and
  third-party imports as npm dependencies.
- A plugin that bundles the audio engine lists both platform packages as optional
  dependencies at its own version; npm installs the matching one. Type declarations ship
  only where they import no workspace package.
  into their packages, so their links are absolute GitHub URLs.
- No host source, host change or host binary ships: the DSH package's `cordis.patch.yml`
  only adds LiveCode's plugin to DSH's plugin list. Rust is used only for the sidecar.

## Versioning

- One version covers all six packages: the `version` in the four adapters' `package.json`
  refuses mixed versions.
- Staging writes the package version into the Claude Code and Codex CLI manifests
  (`plugin/.claude-plugin/plugin.json`, `plugin/.codex-plugin/plugin.json`); the checked-in
  version does not ship. No release step reads the versions of the root `package.json`,
- A release is the tag `v<version>` on the `main` commit it publishes; the workflow checks
- A published version cannot be published again, and the workflow skips it; to fix a
  release, raise the version and release again.
- Versions are below 1.0, with no written compatibility policy, no changelog file
  (`CHANGELOG.md` is ignored by git) and no GitHub Release; the commit history between two
  tags is the record.
- Each package's `repository` field links it to this repository on GitHub Packages, so it
  inherits the repository's access permissions.

Published: `0.1.0` (tag `v0.1.0`) of `livecode-pi`, `livecode-dsh`, `livecode-claude`,
`livecode-voice-linux-x64` and `livecode-voice-darwin-arm64`. `livecode-codex` has never
been published, so Codex CLI installs from source only, and `main` is ahead of `v0.1.0`
([what 0.1.0 lacks](../get-started/install.md#what-010-does-not-have)). While `main` says
`0.1.0`, raise the version before you release: a release at `0.1.0` would skip the five
published packages and publish only `livecode-codex`.

## Check before a release

```bash
pnpm package:check
# Ends with "Installed ... from a scoped registry; Pi, DSH, Claude Code and Codex load and share ..."
```

This runs `pnpm build`, `pnpm audio:package` (a release build of this machine's sidecar,
Linux x64 or macOS arm64 machine, and network access to the npm registry. The check:

1. Stages and packs the four plugins and every platform package whose binary is present
   (at least this machine's).
2. Serves the `@petrichor20211` scope from a local registry on `127.0.0.1`, everything else
   from the npm registry, and installs each plugin into a fresh project with
   `--ignore-scripts`, as a user does.
3. Loads each plugin:
   - Pi: the extension registers `/live`, the **Ctrl+Shift+L** shortcut and its
     confirmation listeners without loading the sidecar engine.
   - DSH: installed as `livecode-dsh`, its files are present and its host plugin and
     `livecode-dsh/pet-api` import.
   - Claude Code: the manifest carries the package version, `claude plugin validate` passes
     when `claude` is on `PATH`, and the host starts and announces itself.
   - Codex CLI: the package has the plugin manifest, `.mcp.json` and the `live` skill, and
     registers and removes the plugin with `codex` when it is on `PATH` (or
     `LIVECODE_TEST_CODEX` names it) and checks the SessionStart hook's context, MCP
     discovery of `live`, `listen`, `task_result` and `say`, status and shutdown, without
     starting voice.
4. Fails if any JavaScript file of an installed plugin imports an unpublished
   `pi-livecode-*` package.
5. Resolves the sidecar binary from every plugin, which must be executable, and starts it
   once.

Lifecycle scripts stay off, so Electron's runtime download for the DSH desktop pet is not
checked. To stage without installing:

```bash
pnpm build
pnpm audio:package    # optional; without it, the platform packages are skipped
pnpm release:stage    # prints "Staged <name>@<version>" per package, into node_modules/.cache/livecode-release
```

`--out <dir>` stages elsewhere, and `--only pi,dsh,claude,codex,voice` picks packages.

## Publish

Pushing a `v*` tag publishes.

1. Raise the version in the six `package.json` files named in [Versioning](#versioning)
   and merge that change to `main`.
2. Tag the merge commit and push the tag:

   ```bash
   git switch main && git pull
   version=$(node -p "require('./packages/adapter-pi/package.json').version")
   git tag "v$version"
   git push origin "v$version"
   gh run list --workflow release.yml --limit 1    # shows the Release run for the tag
   ```

3. When the run has finished, check the packages:

   ```bash
   gh api /users/petrichor20211/packages/npm/livecode-pi/versions --jq '.[].name'    # lists the version you tagged
   ```

4. Update [install.md](../get-started/install.md) where it describes what the published
   version contains.

| [Release workflow](../../.github/workflows/release.yml) job | Runs on | Does |
| --- | --- | --- |
| `sidecar-linux` | An `ubuntu:20.04` container on `ubuntu-24.04` | Builds the release sidecar and fails if it needs a glibc newer than 2.31, so it runs on Ubuntu 20.04 and newer |
| `sidecar-macos` | `macos-14` | Builds the release sidecar for `darwin-arm64` |

- The publish step skips an already-published version, so rerunning a run that failed
  partway publishes the rest. It publishes with the workflow's `GITHUB_TOKEN`, and a second
  release for the same ref waits for the first instead of cancelling it.
- A manual run (Actions, then Release, then Run workflow, or `gh workflow run release.yml`)
  stages the packages and runs `npm publish --dry-run`; ticking `publish`
  (`-f publish=true`) publishes for real. It checks no tag, so it publishes whatever
  version the chosen branch has: prefer the tag.
