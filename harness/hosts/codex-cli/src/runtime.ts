import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {createServer, request, type Server} from 'node:http';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {AmphionLiveController} from '@amphionlive/controller';
import {SidecarAudioEngine} from '@amphionlive/audio-io';
import {CodexHarnessAdapter} from './adapter.js';
import {CodexShell, type Elicit} from './shell.js';
import {MAX_RPC_BYTES, object, sessionId, string} from './bridge.js';
import {dataDir, SessionLog} from './session-log.js';

export interface HookInput {
  session_id: string;
  hook_event_name: string;
  cwd: string;
  transcript_path?: string | null;
  [key: string]: unknown;
}
export function contextFile(id: string): string {
  return join(dataDir(), 'plugin', 'context', `${sessionId(id)}.json`);
}
function endpointFile(id: string): string {
  return join(dataDir(), 'plugin', 'endpoints', `${sessionId(id)}.json`);
}
export function saveContext(input: HookInput): void {
  sessionId(input.session_id);
  string(input.cwd);
  const directory = join(dataDir(), 'plugin', 'context');
  mkdirSync(directory, {recursive: true, mode: 0o700});
  writeFileSync(contextFile(input.session_id), JSON.stringify(input), {mode: 0o600});
}
/**
 * Hands a native hook to this session's AmphionLive host. AmphionLive never holds Codex CLI up: when
 * the host has gone, hangs or fails, the hook answers nothing and Codex goes on as without it.
 */
export async function sendHook(input: HookInput): Promise<Record<string, unknown>> {
  const path = endpointFile(input.session_id);
  if (!existsSync(path)) return {};
  try {
    return await postHook(path, input);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    process.stderr.write(
      `AmphionLive did not answer the ${input.hook_event_name} hook: ${reason}\n`
    );
    return {};
  }
}
function postHook(path: string, input: HookInput): Promise<Record<string, unknown>> {
  const endpoint = object(JSON.parse(readFileSync(path, 'utf8')));
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(input);
    const call = request(
      {
        socketPath: string(endpoint.socket),
        path: '/hook',
        method: 'POST',
        headers: {'content-type': 'application/json', 'content-length': Buffer.byteLength(body)},
      },
      response => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          if (response.statusCode !== 200) {
            reject(new Error(Buffer.concat(chunks).toString()));
            return;
          }
          resolve(object(JSON.parse(Buffer.concat(chunks).toString())));
        });
      }
    );
    call.setTimeout(1200, () => call.destroy(new Error('AmphionLive hook timed out')));
    call.on('error', (error: NodeJS.ErrnoException) => {
      // An MCP server can disappear before its SessionEnd hook; no policy is changed.
      if (error.code === 'ENOENT' || error.code === 'ECONNREFUSED') resolve({});
      else reject(error);
    });
    call.end(body);
  });
}

export class PluginSession {
  readonly adapter: CodexHarnessAdapter;
  readonly controller: AmphionLiveController;
  readonly log: SessionLog;
  private server: Server | undefined;
  private socketDir: string | undefined;
  private closing: Promise<void> | undefined;
  private resultReported = false;
  onClose: (() => void) | undefined;
  constructor(
    readonly id: string,
    private readonly context: HookInput,
    elicit: Elicit
  ) {
    this.adapter = new CodexHarnessAdapter(id);
    this.log = new SessionLog(id, context.cwd);
    if (context.transcript_path)
      this.log.append({type: 'native-path', path: context.transcript_path});
    this.adapter.onRecord = entry => this.log.append(entry);
    this.adapter.sessionLogPath = this.log.path;
    this.controller = new AmphionLiveController(
      this.adapter,
      new CodexShell(this.adapter, elicit),
      {
        createAudioEngine: () => new SidecarAudioEngine(),
        log: message => this.log.append({type: 'diagnostic', message}),
      }
    );
    this.adapter.onCommand = args => this.control(args);
  }
  async open(): Promise<void> {
    await this.controller.ready;
    const registry = endpointFile(this.id);
    if (existsSync(registry)) {
      const previous = object(JSON.parse(readFileSync(registry, 'utf8')));
      if (typeof previous.pid !== 'number') throw new Error('Invalid AmphionLive endpoint owner');
      try {
        process.kill(previous.pid, 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
        else rmSync(registry);
      }
      if (existsSync(registry))
        throw new Error('This Codex session already has a AmphionLive MCP server');
    }
    this.socketDir = mkdtempSync(join(tmpdir(), 'lc-codex-'));
    const socket = join(this.socketDir, 'hook.sock');
    this.server = createServer(async (req, res) => {
      try {
        const chunks: Buffer[] = [];
        let bytes = 0;
        for await (const chunk of req) {
          bytes += chunk.length;
          if (bytes > MAX_RPC_BYTES) throw new Error('Hook payload exceeds 32 MiB');
          chunks.push(chunk);
        }
        const input = object(JSON.parse(Buffer.concat(chunks).toString())) as unknown as HookInput;
        if (sessionId(input.session_id) !== this.id) throw new Error('Cross-session hook rejected');
        const result = this.hook(input);
        res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify(result));
      } catch (error) {
        res.writeHead(400).end(error instanceof Error ? error.message : String(error));
      }
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(socket, resolve);
    });
    chmodSync(socket, 0o600);
    mkdirSync(join(dataDir(), 'plugin', 'endpoints'), {recursive: true, mode: 0o700});
    writeFileSync(registry, JSON.stringify({pid: process.pid, socket}), {mode: 0o600});
  }
  async control(action: string): Promise<void> {
    if (/^draft(?:\s|$)/i.test(action) && !/^draft off$/i.test(action))
      throw new Error(
        'Official Codex plugins cannot edit the composer; voice drafts are not exposed by this plugin.'
      );
    if (
      !this.controller.running &&
      /^(start|toggle|talk)$/i.test(action) &&
      this.controller.switches.draft
    )
      throw new Error(
        'Saved draft mode requires composer access. Run the AmphionLive action "draft off" first.'
      );
    await this.controller.run(action);
  }
  recordSetup(stage: 'status' | 'call'): void {
    const path = join(dataDir(), 'plugin', `setup-${stage}.json`);
    const temporary = `${path}.${process.pid}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify({cwd: this.context.cwd, at: Date.now()}), {
        mode: 0o600,
      });
      renameSync(temporary, path);
    } catch {
      // Setup reporting must never interrupt a voice session.
    }
  }
  async listen(seconds: number, signal: AbortSignal): Promise<Record<string, unknown>> {
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 30)
      throw new Error('timeoutSeconds must be 1–30');
    if (!this.adapter.hasInstructions && !this.adapter.hasMessages && this.controller.running) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(done, seconds * 1000);
        const remove = this.adapter.onChange(() => {
          if (this.adapter.hasInstructions || this.adapter.hasMessages || !this.controller.running)
            done();
        });
        const abort = () => {
          cleanup();
          reject(new Error('MCP listen cancelled'));
        };
        function cleanup() {
          clearTimeout(timer);
          remove();
          signal.removeEventListener('abort', abort);
        }
        function done() {
          cleanup();
          resolve();
        }
        signal.addEventListener('abort', abort, {once: true});
        if (signal.aborted) abort();
      });
    }
    return this.snapshot();
  }
  snapshot(): Record<string, unknown> {
    return {
      sessionId: this.id,
      running: this.controller.running,
      status: this.adapter.currentStatus ?? null,
      switches: this.controller.switches,
      instructions: this.adapter.takeInstructions(),
      messages: this.adapter.takeMessages(),
      caption: this.adapter.caption,
      controlBoundary:
        'Instructions are delivered through MCP results and hook context, not private task-control APIs.',
    };
  }
  finishTask(id: string, text: string, aborted = false, error?: string): void {
    this.adapter.finishTask(id, text, aborted, error);
    this.resultReported = true;
  }
  hook(input: HookInput): Record<string, unknown> {
    const event = string(input.hook_event_name);
    this.log.append({type: 'hook', event, turnId: input.turn_id});
    if (event === 'SessionEnd' || event === 'Interrupt') {
      this.adapter.abortAll();
      void (event === 'SessionEnd' ? this.close() : this.controller.stop()).catch(error =>
        this.log.append({type: 'error', message: String(error)})
      );
      return {};
    }
    if (event === 'UserPromptSubmit') this.adapter.remember('user', string(input.prompt));
    if (event === 'PreToolUse' && !String(input.tool_name).includes('amphionlive')) {
      this.adapter.toolStarted(
        string(input.tool_use_id),
        string(input.tool_name),
        input.tool_input
      );
      if (!this.adapter.activeTaskId && this.adapter.reportTypedRuns)
        this.adapter.sayToUser('report', `Using tool: ${string(input.tool_name)}`);
    }
    if (event === 'PostToolUse' && !String(input.tool_name).includes('amphionlive'))
      this.adapter.toolEnded(string(input.tool_use_id), false, JSON.stringify(input.tool_response));
    const instructions = this.adapter.takeInstructions();
    if (instructions.length) {
      const text = `AmphionLive voice instructions for the current coding agent: ${JSON.stringify(instructions)}. Acknowledge a stopped task with amphionlive task_result aborted=true before replacement work.`;
      if (event === 'Stop') return {decision: 'block', reason: text};
      return {hookSpecificOutput: {hookEventName: event, additionalContext: text}};
    }
    if (event === 'Stop' && typeof input.last_assistant_message === 'string') {
      const task = this.adapter.activeTaskId;
      if (task)
        this.adapter.finishTask(
          task,
          input.last_assistant_message,
          this.adapter.cancellationPending
        );
      else if (!this.resultReported && this.adapter.reportTypedRuns)
        this.adapter.sayToUser('result', input.last_assistant_message);
      this.resultReported = false;
    }
    if (event === 'Stop' && this.adapter.hasInstructions)
      return {
        decision: 'block',
        reason: `Continue with these AmphionLive instructions: ${JSON.stringify(this.adapter.takeInstructions())}`,
      };
    if (event === 'Stop' && this.controller.running) {
      return {
        decision: 'block',
        reason: `AmphionLive voice is still active. Call the listen tool with sessionId=${this.id} and continue this voice conversation. Do not end the turn or ask the user to submit another prompt; use the live tool with action stop when the user wants to end voice.`,
      };
    }
    return {};
  }
  close(): Promise<void> {
    // Forget the session only after its endpoint is gone, so a reopen cannot race the old owner.
    return (this.closing ??= this.shutdown().finally(() => this.onClose?.()));
  }
  private async shutdown(): Promise<void> {
    await this.controller.stop();
    await this.controller.exportsDone();
    this.adapter.dispose();
    if (this.server) await new Promise<void>(resolve => this.server!.close(() => resolve()));
    const file = endpointFile(this.id);
    if (existsSync(file) && object(JSON.parse(readFileSync(file, 'utf8'))).pid === process.pid)
      rmSync(file);
    if (this.socketDir) rmSync(this.socketDir, {recursive: true, force: true});
  }
}
