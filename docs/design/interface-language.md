# Interface language: English and Chinese in every host

Status: Implemented (2026-11-27)

Every interface AmphionLive shows people, in every host, offers English and Simplified
Chinese through one language setting, with English as the fallback. For users, reviewers
and anyone adding text to a host.

## Problem

Each interface spoke one language, and not the same one:

- The browser client and Local setup (`harness/hosts/web`) and the DSH pet window
  (`harness/hosts/dsh/desktop`) were Chinese only.
- `/live` in Pi, Claude Code and Codex CLI (`harness/controller`, the host adapters and the
  Claude Code mod) was English only.
- Only the DSH in-app controls (`harness/hosts/dsh/src/client/locales.ts`) had both, through
  DSH's own language setting.

A user who reads only one of the two languages met the other in half of the product, and the
README's screenshots showed a Chinese interface to English readers.

## Proposal

### Which language

One rule everywhere, first match wins:

1. `AMPHIONLIVE_LANGUAGE` in the environment (`en`, `zh-CN`; any `zh` or `en` tag matches).
2. The top-level `language` key of the user config (`en`, `zh-CN` or `auto`). Like
   `switches`, it is read from the user config only, so a cloned project cannot set it.
3. The system locale: `LC_ALL`, `LC_MESSAGES`, `LANG`, then the runtime's own.
4. English.

The rule lives in `@amphionlive/core/locale`, a startup-safe subpath that imports nothing;
`uiLanguage()` in `@amphionlive/provider-realtime/config` adds the config file. The browser
client is served without a build, so `harness/hosts/web/i18n.js` and the Claude Code mod keep
small copies of the tag matcher; `tests/locale.test.ts` holds all three to one table.

### Where the switch is

| Host | How the language is chosen | Applies |
| --- | --- | --- |
| Browser client and Local setup | A **Language** switch for English and Chinese at the top right, kept in the browser; without a choice, the browser's languages | At once (the page reloads; not during a call) |
| Pi, Claude Code, Codex CLI | The rule above; Local setup writes `language` under **Interface language** | At the next `/live` action |
| DSH pet and voice window | **Prompt and pet language** in Voice model, with **Auto** following the interface language above | When saved and on startup |
| DSH in-app controls | DSH's own language setting, as before | As DSH applies it |

The local control API behind Local setup answers in the language the page sends with each
request (`X-AmphionLive-Language`).

### How text is kept

Each interface keeps its strings in one table per language with the same keys
(`harness/controller/src/messages.ts`, `harness/hosts/*/src/messages.ts`,
`harness/hosts/web/locales/*.js`, `harness/hosts/dsh/desktop/messages.mjs`). Tests check that
both languages have the same keys and placeholders. Sentences are whole entries with
`{name}` placeholders, never glued fragments. Product and host names (AmphionLive, Pi, Claude
Code, Codex CLI, DSH, AmphionLive-1.0), commands and config keys are never translated.

### What stays English, and why

- **Everything a model reads**: the voice model's instructions and tools, notices sent to
  it, tool results, what is delegated to the coding agent. They are model-facing behavior,
  fixed by training data and [the trained contract](../architecture/frontends.md#changing-the-trained-contract),
  not interface text. The web client's separate **system prompt language** setting is
  unchanged.
- **Logs, diagnostics and saved history**: log lines stay English
  ([coding-style.md](../contributing/coding-style.md#principles)), and DSH's conversation
  panel keeps its English marks so saved history does not mix languages.
- **Errors raised deep in a layer** (the audio sidecar, frontends, the config validator)
  appear as the reason inside a translated notice.
- **Demo content**: the demo workspaces, the **Service calls** scenarios and the mock server's replies
  are data in their own language.

### Compatibility

- `language` is a new config key. 0.1.0 and earlier builds reject unknown keys, so a user
  config shared with such an install stops voice there until the key is removed; **Follow
  the system** in Local setup removes it, and nothing writes it unless the user picks a
  language ([configuration.md](../reference/configuration.md#language)).
- The Claude Code host's `ready` message gains an optional `language` field that older mods
  ignore, so the mod and host wire keep `PROTOCOL_VERSION` 2.
- The Codex CLI plugin passes `AMPHIONLIVE_LANGUAGE` and the locale variables to its MCP server;
  an older plugin without them falls back to English.
- The browser client's service worker cache moves to `v50` for the new files.

## Alternatives

- **A language per host**, each with its own setting: a user would set it four times, and
  the hosts would drift as they did.
- **Translating the model-facing text too**: the trained contract and the cloud prompts are
  English by design; a Chinese copy is a model change, not a UI one.
- **An i18n library**: two languages and plain tables need no dependency, and
  `@amphionlive/core` takes none.

## Not in scope

Languages beyond English and Simplified Chinese (the tables take a third without code
changes), right-to-left layout, and translating the docs.

## Open questions

None.

## Plan

1. The shared rule and the `language` key; tests for the order and the validator. Done.
2. The browser client and Local setup with the header switch and the setting. Done.
3. The DSH pet; `/live` in Pi, Claude Code and Codex CLI. Done.
4. English and Chinese README pictures, captured by `scripts/capture-readme-assets.mjs`.
   Done.

## Decision history

- 2026-11-27: Proposed, accepted by the project lead and implemented in one pull request,
  branch `feat/i18n-zh-en`.
