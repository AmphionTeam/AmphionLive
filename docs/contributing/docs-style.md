# Docs style

Write docs that a reader can act on after one pass: short, concrete, and organized by the
task they came for.

## Principles

- **Task first.** The first line under the H1 says what the page gets the reader or what
  the thing is, in one sentence.
- **Say it once.** Shared behavior lives on one canonical page; other pages link to it and
  state only their differences.
- **Describe what is.** Present tense, current behavior. Plans live on the
  roadmap project, changes in the
  commit history.
- **The code is the source of truth.** Check every command, flag, variable, default, path
  and version against the code before writing it.
- **Verified is not expected.** Name the version and platform something was verified on.
  Say plainly when a route or feature does not exist.

## Writing short

- One idea per paragraph, one to three sentences.
- Steps are an imperative sentence, a command block, and one sentence with the expected
  result.
- Explain why in one sentence at most. Longer reasons go to
  [decisions.md](../project/decisions.md) or a design doc, linked.
- Put a caveat where the reader needs it, once. Rare cases go to troubleshooting or
  "Known limitations".
- Table cells are short phrases. A cell that needs two sentences belongs in prose.
- Do not restate what a linked page says; link it.
- User docs do not cite code. Architecture and contributor docs name files and constants,
  not line numbers.
- Cut filler: "note that", "in other words", "it is important to", "basically",
  "simply", and sentences that repeat the heading.

Before:

> `/live notify on` connects voice and keeps it connected, with push-to-talk on so the
> microphone is not heard until you hold F8. What the agent says is heard within a second
> or two.

After:

> `/live notify on` keeps voice connected so the agent can speak at any time. Push-to-talk
> turns on with it.

## Language

- English, American spelling. "Cancelled" keeps two l's, as in `approval.cancelled`.
- Use English for prose, headings, navigation, and interface labels. Keep verbatim Chinese
  examples where the exact words matter to the behavior being documented.
- No first person, no marketing, no emoji. Address the reader as "you" in how-to steps.
- State limits as plain negatives: "Codex CLI has no draft mode."

## Words

Use the canonical terms in [glossary.md](../glossary.md).

| Say | Do not say |
| --- | --- |
| host: the app a plugin loads into (Pi, Claude Code, Codex CLI, DSH) | harness, when that app is meant; backend app |
| harness: any agent runtime AmphionLive drives by voice | |
| Voice Coding, HaaS (Harness as a Service): the two product lines | ToC, ToB |
| coding agent | backend (in user docs), worker |
| voice model | voice assistant, voice AI |
| frontend | provider (except the code name `RealtimeProvider`) |
| core, controller, adapter, lab, sidecar | orchestration layer, native module |
| task; steer, interrupt, cancel | job |
| notice (`FrontendNotice`) | event, when a notice is meant |
| DSH, Codex CLI, ChatGPT voice login, AmphionLive-1.0 | Dsh; Codex alone for the host; Codex voice; AmphionLive-V1 |

Name packages by npm name in prose (`@amphionlive/core`) and by folder in file tables
(`harness/core`).

## Formatting

- One H1 per file, then H2 and H3 only. Sentence case. Guides may number H2 steps.
- Wrap prose at about 90 columns; do not wrap tables.
- Inline code for identifiers, commands, paths, variables, config keys, events and
  package names. Bold for keys and buttons: **F8**, **Enter**.
- Every code fence names a language (`bash`, `json`, `ts`, `text`, `yaml`). Commands run
  from the repository root unless stated.
- Units with a space: `200 ms`, `16 kHz`, `30 s`.
- A default with its override: "`AMPHIONLIVE_RECORD_DIR`, by default
  `~/.pi/agent/amphionlive-recordings/`".
- Diagrams are ASCII in `text` fences. A flow fits on one line where it can:
  `voice model -> core -> adapter -> coding agent`.
- Relative links between docs, with GitHub anchors. Package READMEs are published, so they
  link with absolute URLs under `https://github.com/AmphionTeam/AmphionLive/blob/main/`.
- Mark lab material "(internal)".

## Page shapes

| Kind | Where | Shape |
| --- | --- | --- |
| Front door | `README.md` | What AmphionLive is, hosts, a short install, links by audience |
| Get started | `docs/get-started/` | Goal sentence; numbered steps, each ending with a check; next steps |
| Host page | `docs/get-started/hosts/<host>.md` | The shape below |
| User guide | `docs/user-guide/` | Host-neutral behavior; one table of per-host differences |
| Reference | `docs/reference/` | Exhaustive tables, one row per key, variable, path or field |
| Troubleshooting | `docs/get-started/troubleshooting.md` | `Symptom \| Fix` tables; a fix that needs commands gets its own section with **Symptom.**, **Check.**, **Fix.** |
| Architecture | `docs/architecture/` | One-sentence definition; a flow line or diagram; a `Part \| Duty \| Doc` table; contracts, invariants, code map |
| Contributing | `CONTRIBUTING.md`, `docs/contributing/` | Rules and procedures as lists and tables |
| Project, design | `docs/project/`, `docs/design/` | Positioning and decisions; proposals with a status ([design/README.md](../design/README.md)) |
| Lab | `docs/lab/` | Internal research material, marked in its first line |
| Package README | `harness/hosts/claude-code/`, `harness/hosts/codex-cli/`, `harness/hosts/dsh/` | What it is, absolute links, build and verify; release staging copies it, so it stays at that path |

Every host page has these sections, in order: a goal sentence with links to install and
the shared guides; `## Install`; `## Start a voice session`; `## Commands`
(`Command | What it does`, shared behavior linked to
[switches.md](../user-guide/switches.md)); `## What you see`; `## Where files go`;
`## Known limitations`; `## Verified on`.

## No history

Do not narrate change: avoid "now", "no longer", "new", "previously", dates of changes,
and pull request or issue numbers. [decisions.md](../project/decisions.md) and design docs
are exempt; history is their purpose.

## What never goes in docs

- Secrets, tokens, API keys, or the contents of `auth.json`. Examples name the variable
  that holds a key.
- Server addresses, hostnames, IPs, account names, and other people's private
  repositories. The team's own repositories that the code names (Duplex,
  Full-Duplex-Coding-Bench) may be linked.
- Personal absolute paths (`/Users/…`, `/home/…`); use `~` or a placeholder.
- PIDs, session ids, quoted chat, test counts as status, notes to yourself.

## Where a new doc goes

1. An existing page covers the topic: add a section there.
2. Installing or the first run: `docs/get-started/`.
3. One host only: that host's page.
4. How a user works with AmphionLive in any host: `docs/user-guide/`.
5. A complete list to look things up in: `docs/reference/`.
6. How the code works: `docs/architecture/`.
7. How to contribute, test or release: `docs/contributing/`.
8. A proposal not built yet: `docs/design/`, with a status.
9. Research data or the lab: `docs/lab/`.
10. Scope, direction or a decision: `docs/project/`.

Progress notes and investigation logs go in issues or on the roadmap, not in the
repository. Add every new doc to [docs/README.md](../README.md) in the same pull request.

## When a change must update docs

| You change | Update |
| --- | --- |
| A feature in any host | [features.md](../user-guide/features.md); hosts that lack it say "No" |
| A command or what it shows | The host pages; [switches.md](../user-guide/switches.md) if shared |
| What the user hears or can say | [voice.md](../user-guide/voice.md), [voice-interaction.md](../architecture/voice-interaction.md) |
| A config key, variable, default or data path | [configuration.md](../reference/configuration.md), the host page's "Where files go" |
| Install steps or supported versions | [install.md](../get-started/install.md) or [from-source.md](../get-started/from-source.md), the host page's "Verified on" |
| A user-fixable error message | [troubleshooting.md](../get-started/troubleshooting.md) |
| A frontend or its configuration | [voice-frontends.md](../user-guide/voice-frontends.md), [frontends.md](../architecture/frontends.md) |
| A contract, package boundary or seam | [overview.md](../architecture/overview.md), [hosts.md](../architecture/hosts.md) or [frontends.md](../architecture/frontends.md) |
| `/live` in the controller | [controller.md](../architecture/controller.md) |
| The sidecar or its IPC | [audio-engine.md](../architecture/audio-engine.md) |
| The DSH pet API | [dsh-pet-api.md](../reference/dsh-pet-api.md) |
| A dataset or export format | [datasets.md](../recording/datasets.md) |
| A check, script, workflow or toolchain version | [testing.md](testing.md) or [development.md](development.md) |
| The release process | [releasing.md](releasing.md) |
| Scope or direction | [decisions.md](../project/decisions.md), as a dated entry |
| A published package's behavior | Its package README |
| A doc's path | Every link to it and every code comment naming it (`git grep 'docs/'`) |

## The docs check

`pnpm docs:check` (`scripts/check-docs.mjs`) runs in CI on every pull request. It reads
every Markdown file git lists, except the agent skills in `harness/hosts/*/plugin/skills/`
and copied site Markdown in `demos/workspaces/{fourhz,amphionteam}/` (other than `README.md`
and `AGENTS.md`), and prints `path:line: message` per problem.

| Rule | Fails on | Fix |
| --- | --- | --- |
| Links resolve | A relative link git does not know or that leaves the repository; an anchor with no matching heading | Point at the file and heading as they exist |
| One H1 | No H1, or more than one (PR and issue templates may have none) | Keep one; demote the rest |
| No H4 or deeper | A `####` heading | Use H2/H3, a table or a list |
| Fences carry a language | A fence with no language, or one that never closes | Add the language |
| No personal paths | `/Users/<name>/`, `/home/<name>/`, `C:\Users\<name>\` | Use `~` or a placeholder |

Anchors follow GitHub: lowercase, punctuation dropped except `-` and `_`, spaces to
hyphens, `-1`, `-2` for repeats. Links in code and links with a scheme are not checked.
Everything else on this page is for the author and the reviewer
([code-review.md](code-review.md)).
