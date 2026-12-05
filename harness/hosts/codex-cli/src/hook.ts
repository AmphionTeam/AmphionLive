#!/usr/bin/env node
import {existsSync} from 'node:fs';
import {MAX_RPC_BYTES, object, sessionId, string} from './bridge.js';
import {contextFile, saveContext, sendHook, type HookInput} from './runtime.js';

async function main(): Promise<void> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > MAX_RPC_BYTES) throw new Error('Codex hook input exceeds 32 MiB');
    chunks.push(chunk);
  }
  const input = object(JSON.parse(Buffer.concat(chunks).toString())) as unknown as HookInput;
  const id = sessionId(input.session_id);
  const event = string(input.hook_event_name);
  string(input.cwd);
  const livePrompt =
    event === 'UserPromptSubmit' &&
    typeof input.prompt === 'string' &&
    /^\s*\$(?:amphionlive-codex:)?live(?:\s|$)/i.test(input.prompt);
  if (event === 'SessionStart' || livePrompt) {
    if (event === 'SessionStart' || !existsSync(contextFile(id))) {
      saveContext({
        session_id: id,
        cwd: input.cwd,
        hook_event_name: event,
        transcript_path: input.transcript_path,
      });
    }
    // Preserve instructions that a running call already queued for this native hook.
    const output = livePrompt ? await sendHook(input) : {};
    const previous = output.hookSpecificOutput as {additionalContext?: string} | undefined;
    const guidance = `AmphionLive plugin is available. Its MCP tools must use sessionId=${id}. No microphone opens until the user requests voice. Use the live skill for voice work; preserve native tool approvals.`;
    output.hookSpecificOutput = {
      hookEventName: event,
      additionalContext: [previous?.additionalContext, guidance].filter(Boolean).join('\n'),
    };
    process.stdout.write(JSON.stringify(output) + '\n');
    return;
  }
  process.stdout.write(JSON.stringify(await sendHook(input)) + '\n');
}
void main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
