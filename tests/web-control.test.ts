// harness/hosts/web/control.mjs: 本机配置, the local control API behind serve.mjs. Everything runs against a temporary
// HOME and fake `pi`, `claude` and `npm` executables on a temporary PATH; the real ~/.config and ~/.pi are never read.
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {createServer, request as httpRequest, Server} from 'node:http';
import {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
// @ts-expect-error a plain Node module without types
import {MASK, createControl, maskUrl, redact, unmaskUrl} from '../harness/hosts/web/control.mjs';

const TOKEN = 'test-token-0123456789';

const FAKE_PI = `#!/bin/sh
case "$1" in
  --version) echo "9.9.9" ;;
  list)
    echo "User packages:"
    if [ -f "$HOME/pi-installed" ]; then echo "  npm:@amphionteam/livecode-pi"; echo "    $HOME/pi-pkg"; fi ;;
  install)
    [ "$2" = "npm:@amphionteam/livecode-pi" ] || exit 3
    mkdir -p "$HOME/pi-pkg"
    printf '{"name":"@amphionteam/livecode-pi","version":"0.1.0"}' > "$HOME/pi-pkg/package.json"
    touch "$HOME/pi-installed"; echo "Installed" ;;
esac
`;

const FAKE_NPM = `#!/bin/sh
if [ "$1" = "root" ]; then echo "$HOME/npm-global"; exit 0; fi
if [ "$1" = "install" ]; then
  if [ -n "$FAKE_NPM_FAIL" ]; then
    echo "npm error code E401 //npm.pkg.github.com/:_authToken=ghp_abcdefghijklmnopqrstuvwxyz0123" >&2; exit 1
  fi
  dir="$HOME/npm-global/@amphionteam/livecode-claude"
  mkdir -p "$dir/.claude-plugin"
  echo '{}' > "$dir/.claude-plugin/plugin.json"
  printf '{"name":"@amphionteam/livecode-claude","version":"0.1.0"}' > "$dir/package.json"
  echo "added 1 package"
fi
`;

const FAKE_CLAUDE = `#!/bin/sh
[ "$1" = "--version" ] && echo "2.1.0 (Claude Code)"
`;

function writeExecutable(path: string, text: string) {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

interface Reply {
  status: number;
  body: any;
}

describe('control.mjs', () => {
  let root: string;
  let home: string;
  let bin: string;
  let server: Server;
  let port: number;
  let env: Record<string, string>;

  async function start(extraEnv: Record<string, string> = {}) {
    env = {PATH: `${bin}:/usr/bin:/bin`, HOME: home, SHELL: '/bin/zsh', ...extraEnv};
    const control = createControl({port: () => port, token: TOKEN, home, env, cwd: home, modelUrl: 'ws://127.0.0.1:1/',
      timeoutMs: 5000, installTimeoutMs: 5000});
    server = createServer((request, response) => {
      const {pathname} = new URL(request.url!, 'http://localhost');
      control.handle(request, response, pathname);
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    port = (server.address() as AddressInfo).port;
  }

  /** A request with full control over Host and Origin, which fetch does not allow. */
  function call(method: string, path: string, {body, headers = {}}: {body?: unknown; headers?: Record<string, string>} = {}): Promise<Reply> {
    const base: Record<string, string> = {host: `localhost:${port}`, 'x-livecode-control': TOKEN};
    if (method !== 'GET') base.origin = `http://localhost:${port}`;
    if (body !== undefined) base['content-type'] = 'application/json';
    const all = {...base, ...headers};
    for (const [k, v] of Object.entries(all)) if (v === '') delete all[k];
    return new Promise((done, fail) => {
      const req = httpRequest({host: '127.0.0.1', port, method, path, headers: all}, res => {
        let text = '';
        res.on('data', chunk => (text += chunk));
        res.on('end', () => done({status: res.statusCode!, body: JSON.parse(text || '{}')}));
      });
      req.on('error', fail);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'livecode-control-'));
    home = join(root, 'home');
    bin = join(root, 'bin');
    mkdirSync(home);
    mkdirSync(bin);
    writeExecutable(join(bin, 'pi'), FAKE_PI);
    writeExecutable(join(bin, 'npm'), FAKE_NPM);
    writeExecutable(join(bin, 'claude'), FAKE_CLAUDE);
  });

  afterEach(async () => {
    await new Promise(done => server?.close(done));
    rmSync(root, {recursive: true, force: true});
  });

  describe('request gate', () => {
    beforeEach(() => start());

    it('answers the right token from this server', async () => {
      const reply = await call('GET', '/control/session');
      expect(reply.status).toBe(200);
      expect(reply.body.configPath).toBe(join(home, '.config', 'livecode', 'config.json'));
    });

    it('refuses a missing or wrong token', async () => {
      expect((await call('GET', '/control/session', {headers: {'x-livecode-control': ''}})).status).toBe(401);
      expect((await call('GET', '/control/config', {headers: {'x-livecode-control': 'nope'}})).body.error).toBe('bad_token');
    });

    it('refuses another Host (DNS rebinding) even with the token', async () => {
      const reply = await call('GET', '/control/config', {headers: {host: `evil.example:${port}`}});
      expect(reply).toMatchObject({status: 403, body: {error: 'bad_host'}});
      expect((await call('GET', '/control/config', {headers: {host: 'localhost:1'}})).status).toBe(403);
    });

    it('refuses a foreign Origin, a cross-site fetch and a write without Origin', async () => {
      expect((await call('GET', '/control/config', {headers: {origin: 'http://evil.example'}})).body.error).toBe('bad_origin');
      expect((await call('GET', '/control/config', {headers: {'sec-fetch-site': 'cross-site'}})).status).toBe(403);
      expect((await call('PUT', '/control/config', {body: {frontend: null}, headers: {origin: ''}})).body.error).toBe('bad_origin');
      expect(existsSync(join(home, '.config'))).toBe(false);
    });

    it('wants JSON for writes', async () => {
      const reply = await call('POST', '/control/hosts/pi/configure', {headers: {'content-type': 'text/plain'}});
      expect(reply.status).toBe(415);
      expect(existsSync(join(home, 'pi-installed'))).toBe(false);
    });
  });

  describe('shared config', () => {
    const file = () => join(home, '.config', 'livecode', 'config.json');

    beforeEach(() => start());

    it('writes a validated file, owner-only, and keeps the other sections', async () => {
      mkdirSync(join(home, '.config', 'livecode'), {recursive: true});
      writeFileSync(file(), JSON.stringify({switches: {remember: true, notify: true}}));
      expect((await call('GET', '/control/config')).body).toMatchObject({exists: true, frontend: null, other: ['switches']});
      const reply = await call('PUT', '/control/config', {body: {frontend: {provider: 'amphionlive-1',
        websocketUrl: 'ws://10.0.0.2:8765/?token=s3cret', voice: 'vivian', promptLanguage: ''}}});
      expect(reply.status).toBe(200);
      const saved = JSON.parse(readFileSync(file(), 'utf8'));
      expect(saved).toEqual({switches: {remember: true, notify: true},
        frontend: {provider: 'amphionlive-1', websocketUrl: 'ws://10.0.0.2:8765/?token=s3cret', voice: 'vivian'}});
      expect(statSync(file()).mode & 0o777).toBe(0o600);
      expect(JSON.stringify(reply.body)).not.toContain('s3cret');
      expect(reply.body.frontend.websocketUrl).toBe(`ws://10.0.0.2:8765/?token=${MASK}`);
    });

    it('keeps a masked secret when the page sends the mask back', async () => {
      await call('PUT', '/control/config', {body: {frontend: {provider: 'amphionlive-1', websocketUrl: 'ws://h:1/?key=abc&x=1'}}});
      const {body} = await call('GET', '/control/config');
      await call('PUT', '/control/config', {body: {frontend: {...body.frontend, voice: 'ryan'}}});
      expect(JSON.parse(readFileSync(file(), 'utf8')).frontend).toEqual({provider: 'amphionlive-1', websocketUrl: 'ws://h:1/?key=abc&x=1', voice: 'ryan'});
    });

    it('refuses what the hosts would refuse, and leaves the file alone', async () => {
      await call('PUT', '/control/config', {body: {frontend: {provider: 'amphionlive-1', websocketUrl: 'ws://h:1/'}}});
      const before = readFileSync(file(), 'utf8');
      const bad = await call('PUT', '/control/config', {body: {frontend: {provider: 'nope'}}});
      expect(bad).toMatchObject({status: 400, body: {error: 'invalid'}});
      expect(bad.body.message).toContain('frontend.provider must be one of');
      expect((await call('PUT', '/control/config', {body: {frontend: {colour: 'red'}}})).body.message)
        .toBe('Unknown configuration field: frontend.colour');
      expect((await call('PUT', '/control/config', {body: {frontend: {provider: 'openai-realtime', baseUrl: 'ftp://x'}}})).status).toBe(400);
      expect(readFileSync(file(), 'utf8')).toBe(before);
    });

    it('saves the API key to .env and never returns it', async () => {
      const reply = await call('PUT', '/control/config', {body: {frontend: {provider: 'openai-realtime'}, apiKey: 'sk-live-abcdefghijklmnop1234'}});
      expect(reply.body.apiKey).toEqual({env: 'LIVECODE_REALTIME_API_KEY', set: true, needed: true});
      const envFile = join(home, '.config', 'livecode', '.env');
      expect(readFileSync(envFile, 'utf8')).toBe('LIVECODE_REALTIME_API_KEY=sk-live-abcdefghijklmnop1234\n');
      expect(statSync(envFile).mode & 0o777).toBe(0o600);
      const read = await call('GET', '/control/config');
      expect(JSON.stringify(read.body)).not.toContain('sk-live');
      await call('PUT', '/control/config', {body: {frontend: {provider: 'openai-realtime', voice: 'marin'}, apiKey: MASK}});
      expect(readFileSync(envFile, 'utf8')).toContain('sk-live-abcdefghijklmnop1234');
    });

    it('goes back to the ChatGPT login by removing frontend', async () => {
      await call('PUT', '/control/config', {body: {frontend: {provider: 'amphionlive-1-qa', websocketUrl: 'ws://h:1/'}}});
      await call('PUT', '/control/config', {body: {frontend: null}});
      expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({});
    });

    it('does not overwrite a file it cannot read', async () => {
      mkdirSync(join(home, '.config', 'livecode'), {recursive: true});
      writeFileSync(file(), '{"frontend": ');
      expect((await call('GET', '/control/config')).body).toMatchObject({exists: true, editable: false});
      expect((await call('PUT', '/control/config', {body: {frontend: null}})).status).toBe(409);
      expect(readFileSync(file(), 'utf8')).toBe('{"frontend": ');
    });
  });

  describe('hosts', () => {
    it('detects Pi and installs LiveCode into it', async () => {
      await start();
      const before = (await call('GET', '/control/hosts')).body.hosts.find((h: any) => h.id === 'pi');
      expect(before).toMatchObject({installed: true, version: '9.9.9', configurable: true, plugin: {installed: false}});
      const reply = await call('POST', '/control/hosts/pi/configure', {body: {}});
      expect(reply.status).toBe(200);
      expect(reply.body.changes).toEqual(['运行了 pi install npm:@amphionteam/livecode-pi']);
      expect(reply.body.host).toMatchObject({configurable: false,
        plugin: {installed: true, version: '0.1.0', source: 'npm:@amphionteam/livecode-pi', route: 'npm'}});
      expect((await call('POST', '/control/hosts/pi/configure', {body: {}})).body.changes).toEqual([]);
    });

    it('installs the Claude Code plugin and loads it from the shell profile once', async () => {
      writeFileSync(join(home, '.zshrc'), 'export EDITOR=vim\n');
      await start();
      const before = (await call('GET', '/control/hosts')).body.hosts.find((h: any) => h.id === 'claude');
      expect(before).toMatchObject({installed: true, version: '2.1.0', configurable: true, plugin: {installed: false, configured: false}});
      const reply = await call('POST', '/control/hosts/claude/configure', {body: {}});
      expect(reply.status).toBe(200);
      const dir = join(home, 'npm-global', '@amphionteam', 'livecode-claude');
      const profile = readFileSync(join(home, '.zshrc'), 'utf8');
      expect(profile.startsWith('export EDITOR=vim\n')).toBe(true);
      expect(profile).toContain(`export CLAUDE_CODE_PLUGIN_DIRS="${dir}"`);
      expect(reply.body.host).toMatchObject({configurable: false, plugin: {installed: true, version: '0.1.0', configured: true}});
      await call('POST', '/control/hosts/claude/configure', {body: {}});
      expect(readFileSync(join(home, '.zshrc'), 'utf8')).toBe(profile);
    });

    it('leaves a hand-made CLAUDE_CODE_PLUGIN_DIRS alone', async () => {
      writeFileSync(join(home, '.zshrc'), 'export CLAUDE_CODE_PLUGIN_DIRS=/somewhere\n');
      await start();
      const claude = (await call('GET', '/control/hosts')).body.hosts.find((h: any) => h.id === 'claude');
      expect(claude.configurable).toBe(false);
      expect((await call('POST', '/control/hosts/claude/configure', {body: {}})).status).toBe(409);
      expect(readFileSync(join(home, '.zshrc'), 'utf8')).toBe('export CLAUDE_CODE_PLUGIN_DIRS=/somewhere\n');
    });

    it('explains a registry refusal without echoing the token', async () => {
      await start({FAKE_NPM_FAIL: '1'});
      const reply = await call('POST', '/control/hosts/claude/configure', {body: {}});
      expect(reply).toMatchObject({status: 502, body: {error: 'command_failed'}});
      expect(reply.body.hint).toContain('~/.npmrc');
      expect(reply.body.output).toContain('E401');
      expect(reply.body.output).not.toContain('ghp_abcdef');
      expect(existsSync(join(home, '.zshrc'))).toBe(false);
    });

    it('reports hosts that are missing, and DSH and Codex CLI as manual', async () => {
      rmSync(join(bin, 'pi'));
      await start();
      const hosts = (await call('GET', '/control/hosts')).body.hosts;
      expect(hosts.map((h: any) => h.id)).toEqual(['pi', 'claude', 'dsh', 'codex']);
      expect(hosts[0]).toMatchObject({installed: false, configurable: false});
      expect(hosts[2]).toMatchObject({installed: false, configurable: false, phase2: true});
      expect(hosts[3]).toMatchObject({installed: false, configurable: false, phase2: true});
      expect((await call('POST', '/control/hosts/pi/configure', {body: {}})).status).toBe(409);
      expect((await call('POST', '/control/hosts/dsh/configure', {body: {}})).status).toBe(404);
    });

    it('reads the DSH profile', async () => {
      const profile = join(home, '.dsh', 'profiles', 'desktop');
      mkdirSync(join(profile, 'node_modules', 'livecode-dsh'), {recursive: true});
      writeFileSync(join(profile, 'package.json'), JSON.stringify({dependencies: {'livecode-dsh': 'npm:@amphionteam/livecode-dsh@^0.1.0'},
        dsh: {profile: {bundles: ['@deepseek-ai/dsh-base', 'livecode-dsh']}}}));
      writeFileSync(join(profile, 'node_modules', 'livecode-dsh', 'package.json'), '{"version":"0.1.0"}');
      await start();
      const dsh = (await call('GET', '/control/hosts')).body.hosts.find((h: any) => h.id === 'dsh');
      expect(dsh).toMatchObject({installed: true, plugin: {installed: true, version: '0.1.0', configured: true}});
    });
  });

  describe('model serving', () => {
    it('probes the configured model servers', async () => {
      const health = createServer((request, response) => {
        response.writeHead(request.url === '/healthz' ? 200 : 404);
        response.end('ok');
      });
      await new Promise<void>(done => health.listen(0, '127.0.0.1', done));
      const healthPort = (health.address() as AddressInfo).port;
      await start();
      await call('PUT', '/control/config', {body: {frontend: {provider: 'amphionlive-1', websocketUrl: `ws://127.0.0.1:${healthPort}/v1?token=t0p`}}});
      const {body} = await call('GET', '/control/models');
      health.close();
      const [web, frontend] = body.targets;
      expect(web).toMatchObject({id: 'web', probed: true, reachable: false, ready: false});
      expect(frontend).toMatchObject({id: 'frontend', probed: true, reachable: true, ready: true, status: 200});
      expect(frontend.latencyMs).toBeGreaterThanOrEqual(0);
      expect(frontend.url).not.toContain('t0p');
    });

    it('does not probe the cloud login', async () => {
      await start();
      const {body} = await call('GET', '/control/models');
      expect(body.targets[1]).toMatchObject({id: 'frontend', url: null, probed: false});
    });
  });
});

describe('control.mjs helpers', () => {
  it('masks credential-looking query values and puts them back', () => {
    const url = 'wss://h/realtime?model=x&access_token=abc&api_key=k';
    const masked = maskUrl(url);
    expect(masked).toBe(`wss://h/realtime?model=x&access_token=${MASK}&api_key=${MASK}`);
    expect(unmaskUrl(masked, url)).toBe(url);
  });

  it('redacts tokens from command output', () => {
    expect(redact('//npm.pkg.github.com/:_authToken=ghp_x Bearer abc sk-abcdefghijklmnopqrstu'))
      .not.toMatch(/ghp_x|abc |sk-abc/);
  });
});
