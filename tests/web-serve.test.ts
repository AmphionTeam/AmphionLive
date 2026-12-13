// harness/hosts/web/serve.mjs: the browser client against a model server without the account gateway.
import {ChildProcess, spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import {AddressInfo, createServer, Server, Socket, connect} from 'node:net';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';

const SERVE = resolve(__dirname, '../harness/hosts/web/serve.mjs');

/** A stand-in model server: answers any WebSocket upgrade with 101, then echoes bytes and records the request. */
function fakeModel(): Promise<{server: Server; port: number; requests: string[]}> {
  const requests: string[] = [];
  const server = createServer(socket => {
    let buffered = '';
    const onData = (chunk: Buffer) => {
      buffered += chunk.toString('latin1');
      const end = buffered.indexOf('\r\n\r\n');
      if (end < 0) return;
      socket.off('data', onData);
      requests.push(buffered.slice(0, end));
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
      const rest = buffered.slice(end + 4);
      if (rest) socket.write(Buffer.from(rest, 'latin1'));
      socket.pipe(socket);
    };
    socket.on('data', onData);
  });
  return new Promise(done =>
    server.listen(0, '127.0.0.1', () =>
      done({server, port: (server.address() as AddressInfo).port, requests})
    )
  );
}

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const {port} = server.address() as AddressInfo;
  server.close();
  return port;
}

/** Sends a raw upgrade request through serve.mjs; resolves with the response head and what follows it. */
function upgrade(port: number, headers: string[], payload: string): Promise<{head: string; body: string}> {
  return new Promise((done, fail) => {
    const socket: Socket = connect(port, '127.0.0.1', () => {
      socket.write(
        [
          'GET /?access_token=nothing HTTP/1.1',
          `Host: 127.0.0.1:${port}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
          'Sec-WebSocket-Version: 13',
          ...headers,
          '',
          '',
        ].join('\r\n')
      );
      socket.write(payload);
    });
    let received = '';
    socket.on('data', chunk => {
      received += chunk.toString('latin1');
      const end = received.indexOf('\r\n\r\n');
      if (end >= 0 && received.length >= end + 4 + payload.length) {
        socket.destroy();
        done({head: received.slice(0, end), body: received.slice(end + 4)});
      }
    });
    socket.on('error', fail);
  });
}

describe('serve.mjs', () => {
  let model: Awaited<ReturnType<typeof fakeModel>>;
  let child: ChildProcess;
  let base: string;
  let port: number;
  let startup: string;
  let directory: string;

  beforeAll(async () => {
    model = await fakeModel();
    port = await freePort();
    base = `http://127.0.0.1:${port}`;
    directory = await mkdtemp(resolve(tmpdir(), 'amphionlive-cli-'));
    const command = resolve(directory, 'amphionlive');
    await symlink(SERVE, command);
    // Its own home: the blank project's working copy goes to ~/AmphionLive/blank. Not the command's folder: on a
    // case-insensitive disk ~/AmphionLive would be the amphionlive link.
    await mkdir(resolve(directory, 'home'));
    child = spawn(command, ['--port', String(port), '--model', `ws://127.0.0.1:${model.port}`, '--no-open'], {
      cwd: directory,
      env: {...process.env, HOME: resolve(directory, 'home')},
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    startup = String((await once(child.stdout!, 'data'))[0]);
  });

  afterAll(async () => {
    child?.kill();
    model?.server.close();
    if (directory) await rm(directory, {recursive: true, force: true});
  });

  it('tells the app there is no gateway', async () => {
    const response = await fetch(`${base}/auth/methods`);
    expect(await response.json()).toEqual({local: true, control: true,
      model: {url: `ws://127.0.0.1:${model.port}`, key: false, source: 'serve.mjs --model', editable: false}});
    expect((await fetch(`${base}/auth/keys`)).status).toBe(404);
  });

  it('serves the app and nothing outside it', async () => {
    const page = await fetch(`${base}/app/`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
    expect(page.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    expect((await fetch(`${base}/app/client.js`)).status).toBe(200);
    expect((await fetch(`${base}/app/%2e%2e/serve.mjs`)).status).toBe(404);
    expect((await fetch(`${base}/app/..%2f..%2fpackage.json`)).status).toBe(404);
    expect((await fetch(`${base}/`, {redirect: 'manual'})).headers.get('location')).toBe('/app/');
  });

  it('ships the four workspace demos on the standalone web server', async () => {
    const catalog = await fetch(`${base}/demo/workspaces`).then(response => response.json());
    expect(catalog.read_only).toBe(true);
    expect(catalog.workspaces.map((workspace: {name: string}) => workspace.name)).toEqual([
      'fourhz', 'robot-yard', 'voice-cloning', 'blank',
    ]);
    expect(catalog.preview_port).not.toBe(port);
    const preview = `http://127.0.0.1:${catalog.preview_port}`;
    for (const {name} of catalog.workspaces) {
      expect((await fetch(`${preview}/${name}/`)).headers.get('content-type')).toContain('text/html');
      const files = await fetch(`${base}/demo/workspaces/${name}/files`).then(response => response.json());
      expect(files.files).toContainEqual(expect.objectContaining({path: 'index.html', kind: 'text'}));
    }
    const tools = await fetch(`${base}/demo/workspaces/robot-yard/file?path=tools.json`)
      .then(response => response.json());
    expect(tools).toContainEqual(expect.objectContaining({name: 'move_robot'}));
    // The voice demo's clips are served to its page as audio.
    const clip = await fetch(`${preview}/voice-cloning/voices/president-a.mp3`);
    expect([clip.status, clip.headers.get('content-type')]).toEqual([200, 'audio/mpeg']);
    expect((await clip.arrayBuffer()).byteLength).toBeGreaterThan(10_000);
    expect((await fetch(`${base}/demo/workspaces/blank/reset`, {method: 'POST'})).status).toBe(405);
    expect((await fetch(`${preview}/blank/content.json`, {method: 'PUT', body: '{}'})).status).toBe(405);
  });

  it('builds the blank project in a working copy here, which Local setup puts back to the starter', async () => {
    const catalog = await fetch(`${base}/demo/workspaces`).then(response => response.json());
    const live = (name: string) => catalog.workspaces.find((w: {name: string}) => w.name === name).live;
    expect([live('blank'), live('robot-yard'), live('fourhz')]).toEqual([true, undefined, undefined]);
    const preview = `http://127.0.0.1:${catalog.preview_port}`;
    const copy = resolve(directory, 'home/AmphionLive/blank');
    const starter = await readFile(resolve(__dirname, '../demos/workspaces/blank/index.html'), 'utf8');
    expect(await fetch(`${preview}/blank/`).then(response => response.text())).toBe(starter);
    // What the agent here writes is the page and the files at once.
    const before = (await fetch(`${base}/demo/workspaces/blank/version`).then(response => response.json())).version;
    await writeFile(resolve(copy, 'index.html'), '<h1>Pomodoro</h1>');
    await writeFile(resolve(copy, 'timer.js'), 'export {};');
    expect(await fetch(`${preview}/blank/`).then(response => response.text())).toBe('<h1>Pomodoro</h1>');
    expect((await fetch(`${base}/demo/workspaces/blank/version`).then(response => response.json())).version).not.toBe(before);
    const files = await fetch(`${base}/demo/workspaces/blank/files`).then(response => response.json());
    expect(files.files.map((f: {path: string}) => f.path)).toContain('timer.js');
    // A reset takes the Local setup token; the starter comes back, and the project as it was is kept aside.
    const token = startup.match(/#control=([A-Za-z0-9_-]+)/)![1];
    const post = (path: string, headers: Record<string, string> = {}) => fetch(`${base}${path}`, {method: 'POST', body: '{}',
      headers: {'Content-Type': 'application/json', Origin: base, ...headers}});
    expect((await post('/control/workspaces/blank/reset')).status).toBe(401);
    expect((await post('/control/workspaces/robot-yard/reset', {'X-AmphionLive-Control': token})).status).toBe(404);
    expect((await post('/control/workspaces/blank/reset', {'X-AmphionLive-Control': token})).status).toBe(200);
    expect(await fetch(`${preview}/blank/`).then(response => response.text())).toBe(starter);
    expect(await readdir(copy)).not.toContain('timer.js');
    const kept = await readdir(resolve(directory, 'home/AmphionLive/.reset'));
    expect(kept).toHaveLength(1);
    expect(await readFile(resolve(directory, 'home/AmphionLive/.reset', kept[0], 'timer.js'), 'utf8')).toBe('export {};');
    // The preview reloads through a page that clears what the old project kept in the browser.
    expect(await fetch(`${preview}/__reset?next=/blank/`).then(response => response.text())).toContain('localStorage.clear()');
  });

  it('serves the site demo at the preview root, its routes and its images, and lists only its text', async () => {
    const catalog = await fetch(`${base}/demo/workspaces`).then(response => response.json());
    const preview = `http://127.0.0.1:${catalog.preview_port}`;
    for (const route of ['/', '/products/transcription/', '/docs/deepfake/'])
      expect((await fetch(`${preview}${route}`)).headers.get('content-type')).toContain('text/html');
    expect((await fetch(`${preview}/assets/4hz-logo-brand.svg`)).headers.get('content-type')).toBe('image/svg+xml');
    const files = await fetch(`${base}/demo/workspaces/fourhz/files`).then(response => response.json());
    expect(files.files.some((f: {path: string}) => f.path.endsWith('.svg'))).toBe(false);
    expect(files.files).toContainEqual({path: 'docs/content.json', kind: 'text'});
  });

  it('forwards a WebSocket and answers the PCM subprotocol the model server leaves out', async () => {
    const {head, body} = await upgrade(port, ['Sec-WebSocket-Protocol: livecode.opus.v1, livecode.pcm.v1'], 'frames');
    expect(head).toMatch(/^HTTP\/1\.1 101/);
    expect(head).toContain('Sec-WebSocket-Protocol: livecode.pcm.v1');
    expect(body).toBe('frames');
    const forwarded = model.requests.at(-1)!;
    expect(forwarded.split('\r\n')[0]).toBe('GET / HTTP/1.1');
    expect(forwarded).toContain(`Host: 127.0.0.1:${model.port}`);
    expect(forwarded).not.toMatch(/sec-websocket-protocol/i);
  });

  it('names no subprotocol when the client offered none', async () => {
    const {head} = await upgrade(port, [], 'x');
    expect(head).not.toMatch(/sec-websocket-protocol/i);
  });

  it('prints the web and 本机配置 links and guards /control/ with its token', async () => {
    expect(startup).toContain(`AmphionLive web client: http://localhost:${port}/app/ `);
    const token = startup.match(/#control=([A-Za-z0-9_-]+)/)![1];
    expect(startup).toContain(`http://localhost:${port}/app/#control=${token}`);
    expect((await fetch(`${base}/control/session`)).status).toBe(401);
    const ok = await fetch(`${base}/control/session`, {headers: {'X-AmphionLive-Control': token}});
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ok: true});
    const foreign = await fetch(`${base}/control/session`, {headers: {'X-AmphionLive-Control': token, Origin: 'http://evil.example'}});
    expect(foreign.status).toBe(403);
  });

  it('a second launch on the port finds this server and leaves it running', async () => {
    const again = spawn(process.execPath, [SERVE, '--port', String(port), '--no-open'], {stdio: ['ignore', 'pipe', 'pipe']});
    let said = '';
    again.stdout!.on('data', chunk => (said += chunk));
    const [code] = await once(again, 'exit');
    expect(code).toBe(0);
    expect(said).toContain(`already running at http://localhost:${port}/app/`);
    expect((await fetch(`${base}/auth/methods`)).status).toBe(200);
  });

  it('says when another program holds the port', async () => {
    const other = createServer(socket => socket.end('HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\n\r\n'));
    await new Promise<void>(done => other.listen(0, '127.0.0.1', done));
    const taken = (other.address() as AddressInfo).port;
    const blocked = spawn(process.execPath, [SERVE, '--port', String(taken), '--no-open'], {stdio: ['ignore', 'pipe', 'pipe']});
    let said = '';
    blocked.stderr!.on('data', chunk => (said += chunk));
    const [code] = await once(blocked, 'exit');
    other.close();
    expect(code).toBe(1);
    expect(said).toContain(`Port ${taken} is in use by another program`);
  });

  it('reports a model server that is not there', async () => {
    const down = await freePort();
    const lonely = spawn(process.execPath, [SERVE, '--port', String(await freePort()), '--model', `ws://127.0.0.1:${down}`,
      '--no-open']);
    const line = String((await once(lonely.stdout!, 'data'))[0]);
    const address = line.match(/http:\/\/localhost:(\d+)/)![1];
    const response = await fetch(`http://127.0.0.1:${address}/healthz`);
    lonely.kill();
    expect(response.status).toBe(503);
  });
});

describe('serve.mjs when the blank project cannot have its working copy', () => {
  it('shows the starter read-only and keeps serving', async () => {
    const home = await mkdtemp(resolve(tmpdir(), 'amphionlive-nocopy-'));
    await writeFile(resolve(home, 'AmphionLive'), 'a file where the folder would go');
    const port = await freePort();
    const env = {...process.env, HOME: home};
    delete env.AMPHIONLIVE_MODEL_URL;
    const child = spawn(process.execPath, [SERVE, '--port', String(port), '--model', 'ws://127.0.0.1:9', '--no-open'],
      {env, stdio: ['ignore', 'pipe', 'pipe']});
    try {
      await once(child.stdout!, 'data');
      const base = `http://127.0.0.1:${port}`;
      const catalog = await fetch(`${base}/demo/workspaces`).then(response => response.json());
      expect(catalog.workspaces.find((w: {name: string}) => w.name === 'blank').live).toBeUndefined();
      const page = await fetch(`http://127.0.0.1:${catalog.preview_port}/blank/`).then(response => response.text());
      expect(page).toBe(await readFile(resolve(__dirname, '../demos/workspaces/blank/index.html'), 'utf8'));
      expect((await fetch(`${base}/demo/workspaces/blank/files`)).status).toBe(200);
      expect((await fetch(`${base}/auth/methods`)).status).toBe(200);
    } finally {
      child.kill();
      await rm(home, {recursive: true, force: true});
    }
  });
});

describe('serve.mjs following the front end saved in 本机配置', () => {
  let model: Awaited<ReturnType<typeof fakeModel>>;
  let child: ChildProcess;
  let home: string;
  let configDir: string;
  let port: number;
  let startup: string;

  beforeAll(async () => {
    model = await fakeModel();
    port = await freePort();
    // A hosted server, as Local setup saves it: the address in config.json, its SK in the .env beside it.
    home = await mkdtemp(resolve(tmpdir(), 'amphionlive-home-'));
    const configRoot = resolve(home, 'settings');
    configDir = resolve(configRoot, 'amphionlive');
    await mkdir(configDir, {recursive: true});
    await writeFile(resolve(configDir, 'config.json'), JSON.stringify({frontend: {provider: 'amphionlive-1',
      websocketUrl: `ws://127.0.0.1:${model.port}/v1/realtime?model=amphionlive-1`}}));
    await writeFile(resolve(configDir, '.env'), 'AMPHIONLIVE_REALTIME_API_KEY=lck_test_key\n');
    const env = {...process.env, HOME: home, XDG_CONFIG_HOME: configRoot};
    delete env.AMPHIONLIVE_CONFIG;
    delete env.LIVECODE_CONFIG;
    delete env.AMPHIONLIVE_MODEL_URL;
    delete env.AMPHIONLIVE_REALTIME_API_KEY;
    delete env.LIVECODE_REALTIME_API_KEY;
    child = spawn(process.execPath, [SERVE, '--port', String(port), '--no-open'], {env, stdio: ['ignore', 'pipe', 'inherit']});
    startup = String((await once(child.stdout!, 'data'))[0]);
  });

  afterAll(async () => {
    child?.kill();
    model?.server.close();
    if (home) await rm(home, {recursive: true, force: true});
  });

  it('talks to the saved server with its key, and keeps the page\'s Origin and cookies to itself', async () => {
    expect(startup).toContain(`(model ws://127.0.0.1:${model.port}/v1/realtime?model=amphionlive-1, with its key)`);
    expect(startup).not.toContain('lck_test_key');
    const {head} = await upgrade(port, [`Origin: http://localhost:${port}`, 'Cookie: other=app'], 'x');
    expect(head).toMatch(/^HTTP\/1\.1 101/);
    const forwarded = model.requests.at(-1)!;
    expect(forwarded.split('\r\n')[0]).toBe('GET /v1/realtime?model=amphionlive-1 HTTP/1.1');
    expect(forwarded).toContain('Authorization: Bearer lck_test_key');
    expect(forwarded).not.toMatch(/^(origin|cookie):/im);
    expect(forwarded).not.toContain('access_token');
    const methods = await (await fetch(`http://127.0.0.1:${port}/auth/methods`)).json();
    expect(methods.model).toEqual({url: `ws://127.0.0.1:${model.port}/v1/realtime?model=amphionlive-1`, key: true,
      source: 'config.json frontend.websocketUrl', editable: true});
    expect(JSON.stringify(methods)).not.toContain('lck_test_key');
  });

  it('uses the new Web key for the next call from a plain local page', async () => {
    const origin = `http://127.0.0.1:${port}`;
    const url = `ws://127.0.0.1:${model.port}/api/preview/voice`;
    const response = await fetch(origin + '/control/web-model', {method: 'PUT',
      headers: {Origin: origin, 'Content-Type': 'application/json'},
      body: JSON.stringify({websocketUrl: url, apiKey: 'test-fourhz-sk'})});
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ok: true, model: {url, key: true}});
    await upgrade(port, [], 'x');
    expect(model.requests.at(-1)?.split('\r\n')[0]).toBe('GET /api/preview/voice HTTP/1.1');
    expect(model.requests.at(-1)).toContain('Authorization: Bearer test-fourhz-sk');
    expect(await readFile(resolve(configDir, '.env'), 'utf8')).toBe('AMPHIONLIVE_REALTIME_API_KEY=lck_test_key\n');
  });
});
