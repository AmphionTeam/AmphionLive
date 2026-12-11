import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {createServer, request as httpRequest, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
// @ts-expect-error: plain JavaScript
import {createControl} from '../harness/hosts/web/control.mjs';

const TOKEN = 'control-token-for-tests';

describe('control.mjs: sign-in state and the folder picker', () => {
  let home: string;
  let server: Server;
  let port: number;

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'amphionlive-control-login-'));
    // A platform with no folder picker the page can open.
    const control = createControl({port: () => port, token: TOKEN, home, env: {HOME: home, PATH: '/usr/bin:/bin'}, cwd: home,
      modelUrl: 'ws://127.0.0.1:1/', platform: 'sunos', timeoutMs: 5000});
    server = createServer((req, res) => control.handle(req, res, new URL(req.url!, 'http://localhost').pathname));
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    await new Promise(done => server.close(done));
    await rm(home, {recursive: true, force: true});
  });

  function call(method: string, path: string, body: object = {}): Promise<{status: number; body: Record<string, unknown>}> {
    const headers: Record<string, string> = {host: `localhost:${port}`, 'x-amphionlive-control': TOKEN};
    if (method !== 'GET') Object.assign(headers, {origin: `http://localhost:${port}`, 'content-type': 'application/json'});
    return new Promise((resolve, reject) => {
      const req = httpRequest({host: '127.0.0.1', port, method, path, headers}, res => {
        let text = '';
        res.on('data', chunk => (text += chunk));
        res.on('end', () => resolve({status: res.statusCode ?? 0, body: text ? JSON.parse(text) : {}}));
      });
      req.on('error', reject);
      req.end(method === 'GET' ? undefined : JSON.stringify(body));
    });
  }

  it('says when there is no folder picker to open', async () => {
    const reply = await call('POST', '/control/pick-folder');
    expect(reply.status).toBe(501);
    expect(reply.body.error).toBe('unsupported');
  });

  it('reads an audio file named by its path (a pasted voice sample), and nothing else', async () => {
    await writeFile(join(home, 'clip.wav'), 'RIFF....WAVEfmt ');
    const reply = await call('POST', '/control/audio-file', {path: join(home, 'clip.wav')});
    expect(reply.body).toMatchObject({ok: true, type: 'audio/wav', size: 16});
    expect(Buffer.from(String(reply.body.data), 'base64').toString()).toBe('RIFF....WAVEfmt ');
    expect((await call('POST', '/control/audio-file', {path: '~/clip.wav'})).body).toMatchObject({ok: true, size: 16});
    await writeFile(join(home, 'notes.txt'), 'not audio');
    expect((await call('POST', '/control/audio-file', {path: join(home, 'notes.txt')})).body.error).toBe('not_audio');
    expect((await call('POST', '/control/audio-file', {path: 'clip.wav'})).body.error).toBe('not_audio');
    expect((await call('POST', '/control/audio-file', {path: join(home, 'gone.wav')})).status).toBe(404);
  });

  it('reports a waiting sign-in and the account, never its token', async () => {
    expect((await call('GET', '/control/login')).body).toMatchObject({ok: true, pending: null, account: null});
    const dir = join(home, '.config', 'amphionlive');
    await mkdir(dir, {recursive: true});
    await writeFile(join(dir, 'login-pending.json'), JSON.stringify({server: 'https://gw', user_code: 'ABCD-EFGH',
      verification_uri: 'https://gw/app/device', client_name: 'Pi', expires: Date.now() + 60_000, pid: 1}));
    await writeFile(join(dir, 'account.json'), JSON.stringify({server: 'https://gw', refresh_token: 'rt_secret',
      user: {id: 'u1', display_name: 'Ada'}, saved: 5}));
    const reply = await call('GET', '/control/login');
    expect(reply.body.pending).toMatchObject({user_code: 'ABCD-EFGH', client_name: 'Pi', server: 'https://gw'});
    expect(reply.body.account).toEqual({server: 'https://gw', saved: 5, user: {id: 'u1', display_name: 'Ada'}});
    expect(JSON.stringify(reply.body)).not.toContain('rt_secret');
  });
});
