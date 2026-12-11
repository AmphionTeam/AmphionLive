import {createServer, type Server} from 'node:http';
import {rmSync} from 'node:fs';
import {failureReason} from '@amphionlive/core/host-support';
import {AmphionLiveController, currentLanguage} from '@amphionlive/controller';
import {ClaudeHarnessAdapter} from './adapter.js';
import {LineLink} from './link.js';
import {text} from './messages.js';
import {PROTOCOL_VERSION, type ModEvent, type ModReply} from './protocol.js';
import {SessionLog, amphionLiveClaudeDir, sessionLogPath} from './session-log.js';
import {ClaudeShell, type HostDependencies} from './shell.js';

/** Largest event body the host reads; a long paste fits several times over. */
const MAX_BODY_BYTES = 8 * 1024 * 1024;

/**
 * AmphionLive for one Claude Code session: the adapter, the `/live` controller,
 * and the wire to the mod. `handle` answers one event from the mod.
 */
export class AmphionLiveHost {
  readonly link: LineLink;
  readonly adapter: ClaudeHarnessAdapter;
  readonly shell: ClaudeShell;
  readonly controller: AmphionLiveController;

  /**
   * `announceFirst` holds every line back until {@link announce}: the mod
   * expects the ready line first, and the controller writes the footer and
   * the switches as soon as it has read the remembered ones.
   */
  constructor(
    write: (line: string) => void,
    private readonly dependencies: HostDependencies = {},
    {announceFirst = false}: {announceFirst?: boolean} = {}
  ) {
    this.link = new LineLink(write);
    if (announceFirst) this.link.hold();
    this.adapter = new ClaudeHarnessAdapter(this.link);
    this.shell = new ClaudeShell(this.adapter, this.link, dependencies);
    this.controller = new AmphionLiveController(this.adapter, this.shell, dependencies);
    this.adapter.onTypedInput = text => this.controller.receiveInput(text);
  }

  /** Tells the mod the socket to post to; everything held back follows. */
  announce(socket: string): void {
    this.link.release({
      type: 'ready',
      socket,
      version: PROTOCOL_VERSION,
      language: currentLanguage(),
    });
  }

  async handle(event: ModEvent): Promise<ModReply> {
    switch (event.type) {
      case 'hello': {
        const log = new SessionLog(
          sessionLogPath(event.sessionId, this.dependencies.dataDir ?? amphionLiveClaudeDir()),
          {
            sessionId: event.sessionId,
            cwd: event.cwd,
            ...(event.transcriptPath ? {transcriptPath: event.transcriptPath} : {}),
          }
        );
        log.onError = error =>
          this.adapter.ui.notify(
            text('sessionLog.failed', {reason: failureReason(error)}),
            'warning'
          );
        this.adapter.bindSession(log);
        this.shell.setInteractive(event.interactive);
        // The remembered switches are read, and the mod told what to offer.
        await this.controller.ready;
        return {};
      }
      case 'live': {
        // Dialogs answer later; the command's own row says nothing.
        const done = this.controller.run(event.args);
        if (event.hold) void done.then(() => this.link.send({type: 'released'}));
        return {};
      }
      case 'talk':
        this.controller.tap();
        return {};
      case 'turn.start':
        this.adapter.turnStarted(event.turnId);
        return {};
      case 'step.start':
        this.adapter.stepStarted();
        return {};
      case 'chunks':
        this.adapter.chunks(event.chunks);
        return {};
      case 'step.end':
        this.adapter.stepEnded(event.stopReason, event.answer, event.setup);
        return {};
      case 'tool.start':
        this.adapter.toolStarted(event.id, event.name, event.input);
        return {};
      case 'tool.end':
        return {steers: this.adapter.toolEnded(event.id, event.name, event.isError, event.text)};
      case 'turn.complete':
        this.adapter.turnCompleted(event.turnId, event.answer, event.reason);
        return {};
      case 'prompt':
        return {handled: this.adapter.typedInput(event.text)};
      case 'draft':
        this.adapter.draft(event.typing);
        return {};
      case 'say':
        return this.say(event.kind, event.message);
      case 'setup.toggle':
        await this.controller.applySetupSwitch(event.id, event.enabled);
        return {};
      case 'reply':
        this.link.reply(event.id, event.ok, event.value, event.error);
        return {};
      case 'end':
        // Voice belongs to the conversation that ended; the next hello binds the new one.
        await this.controller.stop();
        await this.controller.exportsDone();
        return {};
      case 'bye':
        await this.shutdown();
        return {};
    }
  }

  private say(kind: string, message: string): ModReply {
    const text = message.trim();
    const said =
      text !== '' && this.adapter.sayToUser(kind.trim() === 'remind' ? 'remind' : 'report', text);
    return {
      text: said
        ? 'The voice will tell the user.'
        : text
          ? 'AmphionLive voice is off; nothing was said.'
          : 'The message was empty; nothing was said.',
      isError: !said,
    };
  }

  /** Ends voice and waits for exports still being written. */
  async shutdown(): Promise<void> {
    try {
      await this.controller.stop();
      await this.controller.exportsDone();
    } finally {
      this.link.close('AmphionLive is shutting down');
    }
  }
}

/** Serves `POST /event` on a Unix socket; resolves once listening. */
export function serve(host: AmphionLiveHost, socketPath: string): Promise<Server> {
  rmSync(socketPath, {force: true});
  const server = createServer((request, response) => {
    if (request.method !== 'POST' || request.url !== '/event') {
      response.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        response.writeHead(413).end();
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      let event: ModEvent;
      try {
        event = JSON.parse(Buffer.concat(chunks).toString('utf8')) as ModEvent;
      } catch {
        response.writeHead(400).end();
        return;
      }
      host.handle(event).then(
        reply => {
          response.writeHead(200, {'content-type': 'application/json'});
          response.end(JSON.stringify(reply));
        },
        error => {
          response.writeHead(500, {'content-type': 'application/json'});
          response.end(JSON.stringify({error: failureReason(error)}));
        }
      );
    });
  });
  // `end` and `bye` hold their request while exports finish writing.
  server.requestTimeout = 0;
  server.headersTimeout = 0;
  server.keepAliveTimeout = 0;
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => {
      server.off('error', reject);
      resolve(server);
    });
  });
}
