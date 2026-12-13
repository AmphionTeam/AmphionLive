<!-- A squash merge makes the title the commit subject on main and this description its
     body. Title it as a Conventional Commit, `<type>(<scope>): <summary>`, and delete
     these comments as you fill in each section. -->

## Summary

<!-- What this pull request changes, in a few sentences. -->

## Why

<!-- The problem it solves, with a link to the issue or design doc. For a new seam or
     optional capability, name its second implementation. -->

## Hosts affected

- [ ] Pi
- [ ] Claude Code
- [ ] Codex CLI
- [ ] DSH
- [ ] None (tooling, CI, docs, or a change no host can observe)

## How it was tested

<!-- Commands you ran, and anything you checked by hand. Name host versions and platforms,
     and keep "verified" (you ran it) apart from "expected" (it should work). Say whether a
     real voice session was run or only the fakes. -->

## Startup impact

<!-- Does this change what a host loads at startup? If so, what did the host or DSH startup
     comparison show? "None" is a valid answer. -->

## Docs and feature matrix

<!-- Which docs this updates. If a feature changed in any host, the row in
     docs/user-guide/features.md, with "No" for hosts that do not have it yet. -->

## Checklist

- [ ] `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm check:startup-imports` and `pnpm docs:check` pass, and `python -m pytest model_serving/tests` when `model_serving/` changed
- [ ] Rust changes pass `cargo fmt --check`, `cargo clippy -- -D warnings` and `cargo test` (or no Rust changed)
- [ ] New logic has tests; an AmphionLive-1.0 contract change updates `model_serving/config/` and `harness/provider/amphionlive1` together
- [ ] The change sits in the right layer ([code-review.md](https://github.com/AmphionTeam/AmphionLive/blob/main/docs/contributing/code-review.md#layering))
- [ ] A changed versioned surface has its version bumped ([list](https://github.com/AmphionTeam/AmphionLive/blob/main/docs/contributing/code-review.md#public-surfaces-and-versions))
- [ ] The voice model gets no behavior AmphionLive-1.0 was not trained on
- [ ] Docs and `docs/user-guide/features.md` are updated, or nothing user-visible changed
- [ ] No secrets, server addresses, personal paths or local files (`.env`, `.amphionlive.json`, `AGENTS.md`, `CLAUDE.md`, `CHANGELOG.md`)
- [ ] Commits follow Conventional Commits, one change per commit
