

## Set up a checkout

is in [development.md](docs/contributing/development.md).

## Workflow

1. **Start from an issue** (the issue forms). A change to a seam, a public surface,
   model-facing behavior or behavior across hosts first needs an accepted
   [design doc](docs/design/README.md).
2. **Branch from `main`**, one per change: `<type>/<topic>`, such as
   `fix/codex-plugin-hooks` or `feat/memory-store`.
3. **Commit one change per commit** as a
   [Conventional Commit](https://www.conventionalcommits.org/), `<type>(<scope>): <summary>`.
   Types: `feat`, `fix`, `perf`, `refactor`, `docs`, `test`, `ci`, `chore`, `style`.
4. **Note each user-visible change** in a local `CHANGELOG.md` (it is in `.gitignore`).
5. **Open a pull request** against `main` with the template filled in. Merge commits are
   disabled; a squash merge makes the title the commit subject on `main` and the
   description its body, so title it as a Conventional Commit and delete the template's
   comments. A rebase merge keeps each commit.
7. **Get a review** ([code-review.md](docs/contributing/code-review.md)): each comment is a
   block or a nit, and the change merges once no block is open.

Releases are `v<version>` tags on `main` ([releasing.md](docs/contributing/releasing.md)).

## Checks before a pull request

```bash
pnpm build
pnpm typecheck
pnpm lint
pnpm test
pnpm check:startup-imports
pnpm docs:check
```

([what CI does not check](docs/contributing/testing.md#what-ci-does-not-check)). Also run:

| When you change | Also run |
| --- | --- |
| Packaging, dependencies or anything a published package loads | `pnpm package:check` |
| Anything the user hears or sees | A real voice session in each host you touched |

## What a pull request includes

- **The feature matrix**: a feature added, removed or changed in any host updates
  [features.md](docs/user-guide/features.md); a host without it says "No" until ported.
- **Docs** for the changed behavior ([docs-style.md](docs/contributing/docs-style.md)).
- **A version bump** for a changed
  [versioned surface](docs/contributing/code-review.md#public-surfaces-and-versions).
- **Nothing private or local**: no secrets, server addresses, personal paths, build output,
  `.env`, `.livecode.json`, `AGENTS.md`, `CLAUDE.md` or `CHANGELOG.md`.

## Where a change belongs

| The change is about | It goes in |
| --- | --- |

modifies a host itself ([layering rules](docs/contributing/code-review.md#layering)).

## Contributor docs

| Page | Covers |
| --- | --- |
| [development.md](docs/contributing/development.md) | Layout, building, loading a checkout into each host, logs, one test, toolchain versions |
| [coding-style.md](docs/contributing/coding-style.md) | TypeScript, Rust and Python rules |
| [testing.md](docs/contributing/testing.md) | Every check, writing tests, what CI does not check |
| [code-review.md](docs/contributing/code-review.md) | The review checklist, layering, public surfaces, blocks and nits |
| [docs-style.md](docs/contributing/docs-style.md) | How docs are written and which docs a change updates |
| [releasing.md](docs/contributing/releasing.md) | The published packages, the package check, publishing |
| [overview.md](docs/architecture/overview.md) | The architecture, starting point for every layer |
| [decisions.md](docs/project/decisions.md) | Decisions already made, and why |
