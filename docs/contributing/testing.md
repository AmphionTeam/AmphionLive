# Testing


## Checks

| Check | Needs | Covers |
| --- | --- | --- |
| `pnpm docs:check` | Node.js and git | Links, anchors, headings, code fences and personal absolute paths in the Markdown; see [Docs check](#docs-check) |

## Write tests


### Where tests go



## What CI runs




## What CI does not check

Run these yourself when your change touches what they cover:

- The Rust checks: no workflow runs `cargo test`, `cargo clippy` or `cargo fmt`, and only
  `release.yml` compiles the crate.

## Docs check

