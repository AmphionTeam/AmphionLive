# Design docs

Proposals that need agreement before code: when to write one, the template, and the
index. Settled decisions are in the [decision log](../project/decisions.md).

## When a change needs a design doc

Write a design doc, and get it accepted, before the implementing pull request when the
change:

| The change | Examples |
| --- | --- |
| Adds or reshapes a seam | A new interface or optional capability in `harness/core/src/types.ts`; a method moved between `HarnessAdapter`, `RealtimeProvider`, `AudioEngine` and the controller's `HostShell` |
| Changes a public surface | The DSH pet API (`PET_API_VERSION`), the Codex CLI MCP tools, the AmphionLive-1.0 frame protocol and trained contract, a voice API |
| Changes model-facing behavior | A tool the voice model can call, the wording or timing of what a frontend hears, the delegation contract, anything copied from training data |
| Changes behavior across hosts | A feature every host must offer, a new host, a change to what `/live` means, a new default |

No design doc is needed for a bug fix that restores documented behavior, a change inside
one host's UI, a refactor that keeps every contract, or a docs change; when in doubt, open
an issue and ask. Before any design: a new seam or optional capability names its second
implementation (a design with only one waits), and an AmphionLive-1.0 model-facing change starts
in the training data ([vision.md](../project/vision.md)).

## How a design moves

1. Write `docs/design/<topic>.md` (lowercase, hyphenated) from the [template](#template) and
   open a pull request that adds only that file, `Status: Proposed`; discussion happens
   there.
2. When the project lead accepts it, set `Status: Accepted`, add a line to its decision
   history, add an entry to the [decision log](../project/decisions.md), and merge.
3. Implementing pull requests link the design. When the plan is done, set
   `Status: Implemented`; the architecture docs then describe the result, and the design
   stays as the record of why.
4. A replaced design becomes `Superseded`, linking its successor; a turned-down one
   `Rejected`, with the reason. Neither is deleted.

| Status | Meaning |
| --- | --- |
| Proposed | Written and under discussion; nothing in it is agreed |
| Accepted | Agreed as the direction; implementation may start |
| Implemented | The plan has landed in `main`; the architecture docs describe it |
| Superseded | Replaced by another design, which it links |
| Rejected | Considered and turned down; the reason is recorded |

Besides the decision log, design docs are the one place for history: dates, pull request
numbers and branch names, with unmerged work named by branch or pull request. Like every
doc, they carry no server addresses, hostnames, IPs, tokens, account names or links to
private chats.

## Template

Copy this into `docs/design/<topic>.md`:

```text
# <Title>

Status: Proposed (YYYY-MM-DD)

<One sentence: what this proposes and for whom.>

## Problem
<What is wrong or missing today, with evidence (path, issue or PR); who it costs.>

## Proposal
<What changes: seams, contracts, behavior, diagrams. Name the second implementation of
any new seam, and say which surfaces are public and how they are versioned.>

## Alternatives
<Other designs considered, and why not.>

## Not in scope
<What is left out on purpose.>

## Open questions
<What must be answered, and who answers it.>

## Plan
<Ordered steps, each with a deliverable and an exit criterion a reviewer can check.>

## Decision history
- YYYY-MM-DD: Proposed in #<pr>.
```

## Index

| Design | Status | Summary |
| --- | --- | --- |
| [interface-language.md](interface-language.md) | Implemented | English and Chinese in every host through one setting: `AMPHIONLIVE_LANGUAGE`, the user config's `language`, the system locale, then English; a header switch in the browser client; model-facing text stays English |
| [voice-platform.md](voice-platform.md) | Proposed | How one core serves both product lines, Voice Coding and HaaS: the seams and public surfaces are labeled and versioned, a small local voice API comes before any SDK, the hosted gateway and remote executor stay behind a process boundary, and a phased plan with exit criteria |

Not yet in this folder: the **open voice API** (#67, branch `feat/open-voice-api`, as
`docs/topics/open-voice-api/design.md`), with `say`, `events` and `ask` primitives shared
by every host, consent per caller and a local endpoint. It moves here as
`docs/design/open-voice-api.md` when accepted; its first version is narrowed in
[voice-platform.md](voice-platform.md#voice-api-v1).
