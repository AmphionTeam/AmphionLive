/** Private loopback transport for the standalone pet; audio stays in the DSH host. */
import {randomBytes, timingSafeEqual} from 'node:crypto';
import {createServer, type Server, type IncomingMessage} from 'node:http';
import type {AddressInfo} from 'node:net';
import {z} from 'zod';
import type {AmphionLiveHistoryPage, AmphionLiveVoiceView} from './voice-protocol.js';

const commandSchema = z.strictObject({
  sessionId: z.string().min(1),
  action: z.enum([
    'start',
    'stop',
    'listen',
    'details',
    'mode-pet',
    'mode-plain',
    'pet-hide',
    'pet-show',
    'devices',
    'voice',
    'ptt-on',
    'ptt-off',
    'mute',
    'unmute',
    'record-on',
    'record-off',
  ]),
});

export type DesktopVoiceCommand = z.infer<typeof commandSchema>;

export interface DesktopVoiceOwner {
  /** Returns the explicitly attached session, never an arbitrary recent session. */
  snapshot():
    | (AmphionLiveVoiceView & {
        readonly sessionTitle?: string | null;
        readonly recordingEnabled?: boolean;
      })
    | null;
  history?(sessionId: string, beforeSeq?: number): AmphionLiveHistoryPage;
  command(command: DesktopVoiceCommand): Promise<void>;
}

export interface DesktopBridgeAddress {
  readonly origin: string;
  readonly token: string;
}

/** A per-process capability, passed only to the owned helper process. */
export class DesktopVoiceBridge {
  private readonly token = randomBytes(32).toString('hex');
  private server: Server | undefined;

  constructor(private readonly owner: DesktopVoiceOwner) {}

  async listen(): Promise<DesktopBridgeAddress> {
    if (this.server) throw new Error('Desktop voice bridge already started');
    const server = createServer((request, response) => {
      const reply = (status: number, value: unknown) => {
        response.writeHead(status, {
          'content-type': 'application/json',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        });
        response.end(JSON.stringify(value));
      };
      // Renderer pages never receive this capability; only the helper main process does.
      const supplied = Buffer.from(request.headers.authorization ?? '');
      const expected = Buffer.from(`Bearer ${this.token}`);
      if (
        request.headers.origin !== undefined ||
        supplied.length !== expected.length ||
        !timingSafeEqual(supplied, expected)
      ) {
        reply(403, {error: 'Forbidden'});
        return;
      }
      if (request.method === 'GET' && request.url?.startsWith('/history?')) {
        try {
          const params = new URL(request.url, 'http://localhost').searchParams;
          const sessionId = z.string().min(1).parse(params.get('sessionId'));
          const raw = params.get('beforeSeq');
          const beforeSeq =
            raw === null ? undefined : z.coerce.number().int().safe().min(0).parse(raw);
          if (this.owner.snapshot()?.selectedSessionId !== sessionId)
            throw new Error('Desktop session changed');
          if (!this.owner.history) throw new Error('Desktop history unavailable');
          reply(200, {sessionId, page: this.owner.history(sessionId, beforeSeq)});
        } catch (error) {
          reply(400, {error: error instanceof Error ? error.message : String(error)});
        }
        return;
      }
      if (request.method === 'GET' && request.url === '/state') {
        reply(200, {view: this.owner.snapshot()});
        return;
      }
      if (request.method !== 'POST' || request.url !== '/command') {
        reply(404, {error: 'Unknown desktop route'});
        return;
      }
      void this.execute(request).then(
        () => reply(200, {ok: true}),
        error => reply(400, {error: error instanceof Error ? error.message : String(error)})
      );
    });
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    const address = server.address() as AddressInfo;
    return {origin: `http://127.0.0.1:${address.port}`, token: this.token};
  }

  private async execute(request: IncomingMessage): Promise<void> {
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of request) {
      bytes += chunk.length;
      if (bytes > 4096) throw new Error('Desktop command exceeds 4096 bytes');
      chunks.push(chunk);
    }
    const command = commandSchema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    const current = this.owner.snapshot();
    if (current === null || current.selectedSessionId !== command.sessionId) {
      throw new Error('Desktop session changed; retry from the current pet');
    }
    await this.owner.command(command);
  }

  async dispose(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close(error => (error ? reject(error) : resolve()))
    );
  }
}
