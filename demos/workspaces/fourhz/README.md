# fourhz.ai

A copy of [fourhz.ai](https://fourhz.ai/), the 4Hz speech AI website, fetched on 2026-11-23: the pages in its
sitemap, the scripts, styles, fonts and images they load, and its machine-readable texts (`llms.txt`, `ai/`,
`llms/`, `discover/`, `docs/content.json`). It is a web app whose routes (`/billing/`, `/docs/start/`) need the
whole origin, so `workspaces.json` marks it `root` and the preview serves it at `/`.

Browsing works offline. Features that call 4Hz's servers (transcribing, signing in, billing) do not, and a few
sample recordings on the home page were not fetched.

The browser preview handles “scroll down”, “scroll up” and “go back” locally. Its page history resets when the preview closes and never leaves the scene.

By voice, the web app's `show_page` / `read_page` tools open routes and answer from the texts mapped to them in
`workspaces.json`; `AGENTS.md` gives the same map to the coding agent for anything delegated.
