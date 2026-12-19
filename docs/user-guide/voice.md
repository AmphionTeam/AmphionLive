# Voice conversations

How an AmphionLive voice conversation works, the same in every host: what to say, how to
change or stop work, and what is sent where.

Switches are in [switches.md](switches.md), host support in [features.md](features.md),
other voice models in [voice-frontends.md](voice-frontends.md), and each host's commands
on its page: [Pi](../get-started/hosts/pi.md), [Claude Code](../get-started/hosts/claude-code.md),
[Codex CLI](../get-started/hosts/codex-cli.md), [DSH](../get-started/hosts/dsh.md).

## How a conversation works

The voice model (`gpt-live-1-codex` through the ChatGPT voice login by default, or the one
a frontend configures) talks with you in short spoken replies. It answers small talk and
questions about the conversation itself, and hands anything that needs the workspace
(reading or changing code, running commands, looking something up, reasoning over several
steps) to the coding agent, the model your host is set up with, in your own words, not a
paraphrase: a delegation.

The agent does the work one task at a time, in the host's own session, so the request and
result stay in the host's history. The voice gives the outcome in a sentence or two; code,
diffs, paths and logs stay on screen. While voice is on in Pi, Claude Code and DSH, the
agent's system prompt asks for one short progress sentence between tool calls and a final
reply that opens with one or two plain sentences, code and paths after them.

## What to say

| You want to | Say something like |
| --- | --- |
| Start work | "Add a retry to the upload function." |
| Add to the running task | "Also keep the old timeout." |
| Replace the running task | "I meant the download function." / "不对，帮我改下载函数" |
| Stop the task | "Cancel.", "Stop.", "Never mind." / "算了，别做了" |
| Answer an approval (Pi and DSH, cloud voice models) | "Approve." / "Deny." |
| Check progress | "What are you doing right now?" |
| Cut the voice off | Start talking; it stops as soon as it hears you. |
| [Save a memory](#saved-memories) (AmphionLive-1.0 in delegation mode with `--memory-tool`) | "Remember that I use pnpm." |

## Change or stop a running task

**AmphionLive-1.0** passes corrections and stop phrases to the agent as instructions
by default. Use the host's stop control to stop work directly, or configure the
[optional decider](voice-frontends.md#amphionlive-10) for spoken requests.

**Cloud voice models** use the following rules.

| You say | What happens | Example |
| --- | --- | --- |
| A follow-up or an added constraint | Steer: the agent takes it up after its current step | "Also add a test." |
| A correction or a new goal | Interrupt: the current step stops, a running command included, and the agent follows the new instruction | "I meant the download function." |
| Only a stop phrase | Cancel: the task stops, with no result | "Never mind." |

An instruction the task already has is not sent again. In Codex CLI these reach the agent
between tool calls, after a running tool finishes. In DSH, a task fails if its turn has
not stopped 30 s after an interrupt. AmphionLive also recognizes these forms itself:

| Kind | English | Chinese |
| --- | --- | --- |
| Correction | "I meant …", "I mean …", "I wanted …"; "instead, use …" (or do, find, look, search, check, run, show, make, switch); "no, I want …", "no, I meant …", "no, use …" (or find, search, check, switch, do); each optionally after "actually", "wait" or "sorry" | "我说错了，…", "说错了，…", "错了，…", "不是这个，…", "不是这样，…" or "不对，…" plus a new instruction ("帮我…", "我想…", "找…", "换…", "改…"); "我的意思是…", "我要的是…", "我指的是…" |
| Stop phrase | "cancel", "stop", "abort", "halt", each optionally followed by "it", "that", "this", "now", "the task", "the job", "everything", "all of it", "working" or "please"; "never mind"; "forget it", "forget that", "forget about it"; "don't do it", "don't do that" | 取消, 取消掉, 取消一下; 停, 停下, 停下来, 停一下, 停止; 别了, 别做了 (also 干, 弄, 搞, 写, 改, 跑), 先别做了; 不要了, 不用了, 不要做了, 不用改了 and the like; 不做了; 算了 |
| Filler allowed around stop phrases | ok, okay, please, actually, just, wait, hey, sorry, no, right, then, and, so | 好的, 好吧, 好, 那就, 那, 先, 嗯, 啊, 吧, 了, 呀, 哦 |

A bare "no", "wrong" or "不是" is not a correction; the cloud voice models are told to ask
what you want changed. An utterance of only stop phrases and filler, at most 60
characters, case and punctuation ignored, is a cancel even when the voice model passes it
on as a request: "Okay, just stop.", "No, never mind.", "Wait, cancel that, stop." and
"好吧，取消吧" cancel; "Cancel the deploy" does not. With nothing running, the voice says so.

With a cloud voice model (the ChatGPT voice login or an `openai-realtime` frontend),
AmphionLive repairs what the voice only acknowledges while a task runs: 800 ms later it sends
a correction as an interrupt, or cancels after a stop phrase. With a draft waiting, a
spoken cancel drops only the draft ([draft mode](switches.md#draft-mode)).

## Approvals by voice

In Pi and DSH, with a cloud voice model, you answer the agent's approval requests by voice
(in Pi, the confirmations extensions request through `pi:confirmation:v1` events). The
approval shows on screen, and the voice explains the action and its risk briefly and asks
for exactly one word, "approve" or "deny"; after anything else it asks again. Several
approvals are asked one at a time, and progress notes and agent notices wait until the
approval is answered, expires or is withdrawn.

A stop phrase still cancels the task (stop repair, after 800 ms), and with an
`openai-realtime` frontend an explicit correction redirects it. Claude Code and Codex CLI
keep approvals in their own dialog; with AmphionLive-1.0 they are answered in the host's dialog,
and the voice is only told that one is pending.

## Progress notes and results

- The voice speaks the agent's own progress sentences, at most one every 8 s, newest only.
- After 12 s without one, it says in a few words what the agent is busy with, such as the
  file it is editing, and again every 30 s of quiet (AmphionLive-1.0 hears of a quiet step once).
- A note waits for your turn to end, and for an approval waiting for a spoken answer.
- Tool names reach the voice model for awareness only; it does not read them out.
- The result is summed up in one or two sentences that point you to the screen.
  A cancelled task is reported as stopped.

With AmphionLive-1.0, ordinary progress waits 3.2 seconds before it can go to
the voice model. A quick result replaces the waiting note, even if the two
arrive in different seconds. If the voice has already started the update, it
gets up to three seconds to finish before the next batch carries the result.
The result can still repeat details from an earlier update.

[Agent notices](switches.md#agent-notices) also read out typed work and let the agent
speak up on its own.

## Barge-in

Start talking while the voice speaks to interrupt the reply. With AmphionLive-1.0
playback feedback, you can still interrupt a long reply after the server finishes
generating it. When roughly three seconds of text remain in a reply already
playing, the voice finishes those words while listening to you. That is about
seven to eight English words or 15 Chinese characters. The estimate uses the
fraction of the recorded speech still queued, so the actual time varies with
the voice's pace. The task keeps running. See [Change or stop a running task](#change-or-stop-a-running-task).

If audio runs out mid-sentence, playback fades out and back in over about
5 ms each way to soften clicks. You may still hear a pause while waiting for audio.

A result, failure or agent notice you cut off is shown on screen instead ("AmphionLive was
cut off before reading the result; it is in the chat above."), as is whatever the voice
had not said when the session stops. Barge-in does not work while
[muted](switches.md#mute), or with [push-to-talk](switches.md#push-to-talk) on while you
are not using the talk key.

## Typed text, pastes and images

With [typed input](switches.md#typed-input) on (the default), what you type while voice is
on goes to the voice model if it reads typed input, which only AmphionLive-1.0 in delegation mode
(`amphionlive-1`) does; with the cloud voice models it goes to the agent as usual. With
AmphionLive-1.0:

- Each text and image is numbered. The voice model names it `[paste #n]` or `[image #n]`
  when it delegates, and the agent gets the full text and image. AmphionLive-1.0 itself reads
  only an image's reference, not the picture.
- Text over 1500 characters arrives as a note that a long paste came in, then as a summary
  of at most 1200 characters by the host's model (Pi, DSH and Claude Code). Codex CLI sends just the long-paste notice.
- After 10 s of typing an unsent message, the voice model is told you are typing (Pi and
  Claude Code).

Pi passes on text and images from its editor (slash commands always go to Pi), Claude Code
text from its prompt, and Codex CLI only what you pass on with `$live input`, not its own
prompt. DSH sends plain text from its composer. Slash commands and submissions with attachments use the native DSH path.

## Saved memories

In delegation mode the host sends saved notes to the server when voice starts.
The [default profiles](../../model_serving/README.md#training-prompts-and-benchmark-reproduction)
for all four released models, including 9B, show the model the `memory` definition
after `delegate` to match training. By default the server leaves out the notes
and silently ignores requests to save or remove them.

Start the server with `--memory-tool` to use saved notes and enable voice edits.
Try "Remember that I use pnpm" or ask the model to forget it. The host reports
what changed or warns when nothing matches.

The memories are `memories.json` beside your own AmphionLive config file
(`~/.config/amphionlive/memories.json`, or beside the file `AMPHIONLIVE_CONFIG` names), shared
by all four hosts: an editable JSON array of strings
([format](../reference/configuration.md#saved-memories)). An invalid file starts the
session without memories, and AmphionLive says why. The cloud voice models neither read nor
change it. [`/live remember`](switches.md#remember), which keeps the switches, is
separate.

## What is sent where

| What | Where it goes | When |
| --- | --- | --- |
| Your microphone audio | The voice model's service: OpenAI's ChatGPT service for the ChatGPT voice login, the endpoint a configured frontend names, or your AmphionLive-1.0 server | While voice is on and you are heard; muted, or with push-to-talk and no key in use, silence or nothing |
| The recent conversation with the coding agent | The voice model (cloud only; AmphionLive-1.0 starts each session empty) | Once, at voice start: the newest messages that fit about 5000 tokens |
| Progress sentences, tool names, results, approval details | The voice model | During a task; for a cloud voice model, results cut to 4000 characters and progress notes to 600 |
| Your request | The coding agent, and so the service that runs the host's model | Each delegation, in your words, with the typed text and images it names |
| Typed text and images | AmphionLive-1.0 in delegation mode, with typed input on; otherwise the coding agent | When you send them |
| A long paste | The host's own model, for a summary (Pi, DSH, Claude Code) | Over 1500 characters, with a voice model that reads typed input |
| A drafted request | The draft cleanup model (Pi's session model, Claude Code's `haiku`, or `draft.model`), with about 6000 characters of the conversation and the last eight voice turns | [Draft mode](switches.md#draft-mode) only |
| Saved memories | The AmphionLive-1.0 server in delegation mode (discarded by default unless `--memory-tool` is enabled) | When voice starts |
| A transcript of the voice session | The coding agent's conversation (Pi, as a hidden message; Claude Code; DSH) | When voice stops |
| Session logs, recordings and exports | Files on your machine; see each host page's "Where files go" | Logs as AmphionLive runs; recordings and exports only when you ask |

The ChatGPT voice login uses your ChatGPT account (the Codex CLI's login, or in Pi, Pi's
own ChatGPT `/login` when there is one; [sign-in](../get-started/install.md)), and
connected voice time counts toward its usage, so
[connect only when needed](switches.md#connect-only-when-needed) uses less. Timings and
limits, with their constants, are in
[voice-interaction.md](../architecture/voice-interaction.md#behavior-constants).
