---
name: live
description: Use AmphionLive voice in the current official Codex session. Start or stop voice, listen to spoken work, report results and speak progress using the AmphionLive MCP tools.
---

Use the installed AmphionLive MCP tools. Obtain the exact `sessionId` from the
AmphionLive hook context for this session (SessionStart or UserPromptSubmit on an explicit $live command); never invent or borrow another session's id.
If context is missing, ask the user to check the AmphionLive entries under /hooks and then type $live status or resume the session. Never change hook trust or permissions yourself.

For `$live status`, call `live` once with action `status` and the supplied session ID. Report the returned state and end the turn.

For a voice conversation:

1. For a bare `$live`, call `live` once with action `toggle`. It starts voice when off
   and stops it when on. For `$live start` or `$live stop`, use that explicit action.
   If the result says `running: false`, end the voice loop.
2. Call `listen` with this session id. Display useful settled transcript/status
   messages in normal Codex output. While voice remains running, keep listening
   in this same turn. If `listen` returns without an instruction, call it again;
   do not ask the user to type a prompt or send punctuation merely to wake Codex.
3. For each `new` instruction, perform that work in this same Codex conversation
   using the normal coding tools and normal approval dialogs. Include supplied
   images only when the current model can read them. Do not start another Codex.
4. Apply `append` instructions to the named logical task. For `interrupt` or
   `cancel`, stop that logical task at the next safe boundary and call
   `task_result` with `aborted: true` before starting replacement work. Hooks may
   supply these instructions between tool calls; they cannot terminate a tool that
   is already executing. Never claim such a tool has stopped until it has.
5. Before completing a task, put its substantive result in normal Codex output.
   `task_result` only delivers the spoken result to AmphionLive; it does not draw a
   result card or terminal caption. Then call `task_result` with the task id and
   actual result/error, and listen again. Do not tell the user that details are
   on screen unless they were written in normal output. The Codex Stop hook keeps
   a running voice turn open by asking the agent to listen again. Use `say` for
   short reports/reminders only when notifications are enabled.
6. Call `live` with `stop` when the user ends the conversation. Codex's Interrupt hook
   (Ctrl+C or Esc during the voice turn) and SessionEnd hook also release its audio resources.

While voice is on, the user hears your progress and results rather than reading them
(the same guidance the other AmphionLive hosts add to the agent's prompt):

- During longer work, include brief user-facing progress text in your assistant messages
  between tool calls, so the user hears what you are doing without watching the screen.
  Before each new step or after a meaningful finding, write one short sentence saying what
  you found or what you do next. Do not narrate routine commands.
- Open your final reply, and the `task_result` text, with a one- or two-sentence
  plain-language summary that works when heard. Keep code, paths, and logs below it, only
  where they help.
- Ask any clarifying question in ordinary assistant text.

Settings use `live` actions such as `config`, `voice`, `devices`, `setup`, `mute`,
`unmute`, `ptt on/off`, `talk`, `text on/off`, `notify on/off` and `remember on/off`.
`login` and `logout` sign this computer in to or out of the AmphionLive account of the
server its frontend runs on. The lab adds `record on/off`, `export`, `mode` and
`delegation`.
MCP setting dialogs require client elicitation support. For text configuration,
pass an explicit config field and value instead.

When the user asks to send typed text or an image to the running voice frontend,
call `live` with action `input`, `text` and optional `images` (base64 `data` and
`mimeType`). This requires text mode and a frontend that supports the input.
Do not submit the same request to the coding agent again after it is accepted.
The plugin does not automatically intercept the native Codex composer.

This plugin does not replace Codex or install a patched CLI. Official plugin
interfaces do not expose direct composer editing, F8 handlers, fixed terminal
captions, independent host-model completion, or native approval-response handles.
Do not promise these features, use private APIs, approve tools by voice, or change
the user's native approval policy. Ask the user to stop Codex's own voice mode
before opening AmphionLive audio. Native tool output/diffs/approvals stay in Codex.
