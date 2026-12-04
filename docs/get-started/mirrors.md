# Mirrors for slow or blocked networks

Install AmphionLive where the npm registry, crates.io, Electron's downloads, PyPI, Hugging
Face or GitHub are slow or unreachable, for example in mainland China, without changing more
of your setup than you mean to.

Each section gives a temporary setting (an environment variable or a flag, for one command or
one shell) and, where it makes sense, a permanent one with how to undo it. Prefer the
temporary one: a mirror left in a global config keeps applying to every other project. Every
address here was checked to answer on 2026-11-25; a mirror can lag its upstream by minutes to
hours, so if a just-published version is missing, retry later or use the upstream.

`./scripts/install.sh --mirror cn` applies the npm, pnpm, Electron and Rust mirrors below to
its own run only and leaves your global configuration alone
([from-source.md](from-source.md#install-with-the-script)). The Python, Hugging Face and
GitHub sections are for the GPU node that runs the AmphionLive-V1 model server
([model_serving/README.md](../../model_serving/README.md)); nothing there runs on the laptop.

| What | Mirror | Used for |
| --- | --- | --- |
| npm registry | `https://registry.npmmirror.com/` | `pnpm install`, `npm install -g` of a host, corepack |
| Node.js downloads | `https://npmmirror.com/mirrors/node/` | installing Node.js with a version manager |
| Electron runtime | `https://npmmirror.com/mirrors/electron/` | the DSH desktop pet |
| rustup | `https://rsproxy.cn` | installing and updating Rust |
| crates.io | `sparse+https://rsproxy.cn/index/` | building the audio sidecar |
| PyPI | `https://pypi.tuna.tsinghua.edu.cn/simple` or `https://mirrors.aliyun.com/pypi/simple/` | the model server's Python environment |
| conda-forge | `https://mirrors.tuna.tsinghua.edu.cn/anaconda/cloud/conda-forge` | the model server's conda environment |
| Hugging Face | `https://hf-mirror.com` | the model server's base models |

## The private @amphionteam packages

The published LiveCode packages (`@amphionteam/livecode-pi`, `-claude`, `-dsh` and the
sidecar packages) live on GitHub Packages and need a token with `read:packages`
([install.md, step 1](install.md#1-let-npm-read-the-scope)). No public mirror has them, and
they must never be requested from one: a public registry would answer `E404`, or with a
package someone else published under that name.

Keep the scope line in `~/.npmrc` pointing at GitHub, and change only the default registry.
npm and pnpm use a scope's own registry before the default one, so the settings below leave
`@amphionteam` alone:

```ini
@amphionteam:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=<your token>
```

Check: with a mirror set, `npm config get @amphionteam:registry` still prints
`https://npm.pkg.github.com`. A source install needs none of this: its `@amphionteam`
sidecar packages are workspace folders in the checkout, not downloads.

## npm and pnpm

Temporary, for one shell (pnpm 9 and 10 and npm read `npm_config_registry`; pnpm 11 reads
`pnpm_config_registry`, so set both):

```bash
export npm_config_registry=https://registry.npmmirror.com/
export pnpm_config_registry=https://registry.npmmirror.com/
pnpm install --frozen-lockfile
```

Or for one command: `npm install -g @openai/codex --registry=https://registry.npmmirror.com/`.
Undo: `unset npm_config_registry pnpm_config_registry`, or open a new shell.

Permanent: `npm config set registry https://registry.npmmirror.com/` writes `registry=…` to
`~/.npmrc`, which pnpm also reads. Undo: `npm config delete registry`. Check:
`npm config get registry` and `pnpm config get registry` print the registry in use.

The lockfile keeps each package's integrity hash, not its download address, so
`pnpm install --frozen-lockfile` installs the same files from the mirror.

## corepack, to install pnpm

corepack downloads pnpm from the npm registry it is given:

```bash
COREPACK_NPM_REGISTRY=https://registry.npmmirror.com corepack prepare pnpm@11.28.5 --activate
```

Undo: nothing persists apart from the pnpm it downloaded. Node.js 25 and newer no longer ship
corepack; there, `npm install -g pnpm@9` with the npm mirror above does the same.

## Node.js

[fnm](https://github.com/Schniz/fnm) takes a download mirror per command, or from
`FNM_NODE_DIST_MIRROR`:

```bash
fnm install 22 --node-dist-mirror https://npmmirror.com/mirrors/node/
```

For a permanent setting, add `export FNM_NODE_DIST_MIRROR=https://npmmirror.com/mirrors/node/`
to your shell profile; undo by removing that line. The fnm installer itself downloads from
GitHub ([GitHub](#github)).

## Rust and Cargo

Temporary, for installing or updating Rust in one shell:

```bash
export RUSTUP_DIST_SERVER=https://rsproxy.cn
export RUSTUP_UPDATE_ROOT=https://rsproxy.cn/rustup
curl --proto '=https' --tlsv1.2 -sSf https://rsproxy.cn/rustup-init.sh | sh -s -- -y
```

Undo: `unset RUSTUP_DIST_SERVER RUSTUP_UPDATE_ROOT`. Add `--no-modify-path` to keep rustup
from editing your shell profile; then run `. "$HOME/.cargo/env"` in each shell that builds.

Cargo reads a crates.io replacement only from a config file, not from environment
variables. For a permanent setting, add this to `~/.cargo/config.toml`:

```toml
[source.crates-io]
replace-with = "rsproxy-sparse"

[source.rsproxy-sparse]
registry = "sparse+https://rsproxy.cn/index/"
```

Undo: delete those lines. `--mirror cn` instead writes the same lines to a separate folder,
`~/.cache/amphionlive/cargo-home-cn/config.toml`, and points `CARGO_HOME` there for the
sidecar build only, so your `~/.cargo` stays as it is. Undo: delete that folder; the next
build without `--mirror cn` downloads the crates from crates.io again. The sidecar builds with
`--locked`, so the crates' checksums from `Cargo.lock` are checked against the mirror's.

## Electron, for the DSH pet

The pet's Electron runtime is over 100 MB and comes from GitHub unless told otherwise:

```bash
export ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
pnpm --filter @amphionlive/host-dsh exec node node_modules/electron/install.js
```

Undo: `unset ELECTRON_MIRROR`. For a permanent setting, put the `export` line in your shell
profile and remove it to undo. DSH started from Finder or a launcher does not read your shell
profile, so download the runtime ahead from a terminal as above.

## Python packages (GPU node)

Temporary, for one command or one shell:

```bash
pip install -r requirements.txt -i https://pypi.tuna.tsinghua.edu.cn/simple
export PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple   # every pip in this shell
```

Undo: `unset PIP_INDEX_URL`. Permanent:
`pip config set global.index-url https://pypi.tuna.tsinghua.edu.cn/simple`; undo with
`pip config unset global.index-url`. `https://mirrors.aliyun.com/pypi/simple/` works the same
way.

`model_serving/scripts/setup_env.sh` installs torch 2.10.0 with an explicit
`--index-url https://download.pytorch.org/whl/cu128`, which `PIP_INDEX_URL` does not
override. No mirror checked here carries that version (Aliyun's `pytorch-wheels/cu128` stops
at 2.9.1), so download.pytorch.org needs a proxy ([GitHub](#github) shows how to pass one).

The script creates its conda environment from conda-forge. To take that from a mirror for one
command, run the same create command with the mirror's channel instead, in `model_serving/`:

```bash
conda create -y -p ./.env --override-channels \
  -c https://mirrors.tuna.tsinghua.edu.cn/anaconda/cloud/conda-forge python=3.12
```

Nothing persists; `bash scripts/setup_env.sh` then finds the environment and goes on.

## Hugging Face models (GPU node)

The model server downloads its checkpoints and shared components from Hugging Face.
Use the official Hub endpoint and an account with access for the private AmphionLive checkpoints
and shared TS004 Talker. The [serving guide](../../model_serving/README.md#the-checkpoint) lists the
files for a merged release. For public downloads, `hf` reads `HF_ENDPOINT`:

```bash
export HF_ENDPOINT=https://hf-mirror.com
hf download XiaomiMiMo/MiMo-V2.6-Distill-Qwen-9B --local-dir /data/models/MiMo-V2.6-Distill-Qwen-9B
```

Undo: `unset HF_ENDPOINT`. For a permanent setting, add the `export` line to the GPU node's
shell profile and remove it to undo. hf-mirror.com is a community mirror. With a mirror URL
set, authentication tokens are sent to that mirror. Unset `HF_ENDPOINT` before authenticating
or downloading the private AmphionLive files.

## GitHub

GitHub has no official mirror, and this repository, the fnm installer, NeMo and dots.tts
(cloned by `setup_env.sh`) and the Electron runtime without `ELECTRON_MIRROR` all come from
it. Use a proxy you trust, for one command or one shell:

```bash
git -c http.proxy=http://127.0.0.1:7890 clone https://github.com/AmphionTeam/AmphionLive.git
export HTTPS_PROXY=http://127.0.0.1:7890   # curl, pip, Node.js tools and gh in this shell
```

`127.0.0.1:7890` stands for your proxy. Undo: `unset HTTPS_PROXY`. Permanent for git only:
`git config --global http.https://github.com.proxy http://127.0.0.1:7890`; undo with
`git config --global --unset http.https://github.com.proxy`. Avoid third-party "GitHub
accelerator" URLs for this repository: they would see your access token.
