#!/usr/bin/env node
/** Existing installed-package check: official MCP discovery, hook context, status and cleanup. */
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {createInterface} from 'node:readline';
// The plugin root is the staged package (dist/host.js beside the manifests), not the source tree.
if (!process.argv[2]) {
  console.error('Usage: node scripts/codex-cli-host-smoke.mjs <staged-package>/dist/host.js (pnpm package:check runs it)');
  process.exit(2);
}
const host = resolve(process.argv[2]);
const root = mkdtempSync(join(tmpdir(), 'amphionlive-codex-plugin-'));
const env = {...process.env, CODEX_HOME: root, AMPHIONLIVE_CODEX_DIR: join(root, 'amphionlive'), AMPHIONLIVE_CONFIG: join(root, 'config.json')};
// Match the existing Claude package validation: use the official host when installed.
// This home is isolated; hook trust, user settings and the microphone are untouched.
const codex = process.env.AMPHIONLIVE_TEST_CODEX ?? 'codex';
const available = spawnSync(codex, ['plugin', '--help'], {env, encoding: 'utf8'});
if (available.status === 0) {
  const pluginRoot = resolve(dirname(host), '..');
  for (const args of [
    ['plugin', 'marketplace', 'add', pluginRoot, '--json'],
    ['plugin', 'add', 'amphionlive-codex@amphionlive', '--json'],
    ['plugin', 'list', '--marketplace', 'amphionlive', '--json'],
    ['plugin', 'remove', 'amphionlive-codex@amphionlive'],
  ]) {
    const result = spawnSync(codex, args, {env, encoding: 'utf8', timeout: 15_000});
    assert.equal(result.status, 0, result.stderr);
    if (args[1] === 'list') assert.match(result.stdout, /amphionlive-codex/);
  }
  console.log('Official Codex plugin registration and removal passed');
} else if (available.error?.code === 'ENOENT') {
  console.log('Official Codex CLI is not installed; checking MCP package directly');
} else throw new Error(available.stderr || 'Official Codex plugin support is required');
const hook = join(dirname(host), 'hook.js');
const started = spawnSync(process.execPath, [hook], {env, input: JSON.stringify({session_id: 'host-smoke', hook_event_name: 'SessionStart', cwd: root, transcript_path: null}), encoding: 'utf8'});
assert.equal(started.status, 0, started.stderr);
assert.match(JSON.parse(started.stdout).hookSpecificOutput.additionalContext, /sessionId=host-smoke/);
const context = join(env.AMPHIONLIVE_CODEX_DIR, 'plugin', 'context', 'prompt-smoke.json');
const submit = prompt => spawnSync(process.execPath, [hook], {env, encoding: 'utf8',
  input: JSON.stringify({session_id: 'prompt-smoke', hook_event_name: 'UserPromptSubmit', cwd: root, prompt})});
assert.equal(submit('an ordinary prompt').status, 0);
assert.equal(existsSync(context), false);
const recovered = submit('$amphionlive-codex:live status');
assert.equal(recovered.status, 0, recovered.stderr);
assert.match(JSON.parse(recovered.stdout).hookSpecificOutput.additionalContext, /sessionId=prompt-smoke/);
assert.equal(JSON.parse(readFileSync(context, 'utf8')).prompt, undefined);
const child = spawn(process.execPath, [host], {cwd: root, env, stdio: ['pipe', 'pipe', 'pipe']});
let stderr = '', discovered = false, checked = false;
child.stderr.on('data', chunk => stderr += chunk);
const send = value => child.stdin.write(JSON.stringify({jsonrpc: '2.0', ...value}) + '\n');
const completion = new Promise((resolve, reject) => {
  child.on('error', reject);
  child.on('exit', code => code === 0 ? resolve() : reject(new Error(stderr)));
  createInterface({input: child.stdout}).on('line', line => {
    try {
      const event = JSON.parse(line); assert.equal(event.error, undefined);
      if (event.id === 1) {
        assert.equal(event.result.serverInfo.name, 'amphionlive');
        send({method: 'notifications/initialized'}); send({id: 2, method: 'tools/list', params: {}});
      } else if (event.id === 2) {
        assert.deepEqual(event.result.tools.map(tool => tool.name), ['live', 'listen', 'task_result', 'say']);
        discovered = true;
        send({id: 3, method: 'tools/call', params: {name: 'live', arguments: {sessionId: 'host-smoke', action: 'status'}}});
      } else if (event.id === 3) {
        assert.notEqual(event.result.isError, true, event.result.content[0].text);
        const status = JSON.parse(event.result.content[0].text);
        assert.equal(status.running, false); assert.equal(status.sessionId, 'host-smoke');
        const receipt = JSON.parse(readFileSync(join(env.AMPHIONLIVE_CODEX_DIR, 'plugin', 'setup-status.json'), 'utf8'));
        assert.equal(receipt.cwd, root); assert.ok(receipt.at > 0);
        checked = true; child.stdin.end();
      } else throw new Error('Unexpected MCP reply');
    } catch (error) {reject(error);}
  });
});
const timer = setTimeout(() => child.kill('SIGKILL'), 15_000);
try {send({id: 1, method: 'initialize', params: {protocolVersion: '2024-11-05', capabilities: {}, clientInfo: {name: 'package-check', version: '1'}}}); await completion; assert.ok(discovered && checked); console.log('Official Codex MCP discovery, hook context, status and shutdown passed');}
finally {clearTimeout(timer); child.kill(); rmSync(root, {recursive: true, force: true});}
