#!/usr/bin/env node
import {MAX_RPC_BYTES, object, sessionId, string} from './bridge.js';
import {saveContext, sendHook, type HookInput} from './runtime.js';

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
  if (event === 'SessionStart') {
    saveContext(input);
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'SessionStart',
          additionalContext: `LiveCode plugin is available. Its MCP tools must use sessionId=${id}. No microphone opens until the user requests voice. Use the live skill for voice work; preserve native tool approvals.`,
        },
      }) + '\n'
    );
    return;
  }
  process.stdout.write(JSON.stringify(await sendHook(input)) + '\n');
}
void main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
