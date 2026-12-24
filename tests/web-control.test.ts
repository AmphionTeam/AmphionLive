// harness/hosts/web/control.mjs: 本机配置, the local control API behind serve.mjs. Everything runs against a temporary
// HOME and fake `pi`, `claude`, `npm`, `pnpm`, `codex` and `ps` executables on a temporary PATH; the real ~/.config and ~/.pi are never read.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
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
    if [ -f "$HOME/pi-installed" ]; then echo "  npm:@amphionteam/amphionlive-pi"; echo "    $HOME/pi-pkg"; fi ;;
  install)
    [ "$2" = "npm:@amphionteam/amphionlive-pi" ] || exit 3
    mkdir -p "$HOME/pi-pkg"
    printf '{"name":"@amphionteam/amphionlive-pi","version":"0.1.0"}' > "$HOME/pi-pkg/package.json"
    touch "$HOME/pi-installed"; echo "Installed" ;;
esac
`;

const FAKE_NPM = `#!/bin/sh
# npm 11 prints UUID-looking parts of its output as ***, a folder name included.
if [ "$1" = "root" ]; then [ -n "$FAKE_NPM_REDACTED" ] && echo "/tmp/***/npm-global" || echo "$HOME/npm-global"; exit 0; fi
if [ "$1" = "install" ]; then
  if [ -n "$FAKE_NPM_FAIL" ]; then
    echo "npm error code E401 //npm.pkg.github.com/:_authToken=ghp_abcdefghijklmnopqrstuvwxyz0123" >&2; exit 1
  fi
  dir="$HOME/npm-global/@amphionteam/amphionlive-claude"
  mkdir -p "$dir/.claude-plugin"
  echo '{}' > "$dir/.claude-plugin/plugin.json"
  printf '{"name":"@amphionteam/amphionlive-claude","version":"%s"}' "\${FAKE_NPM_VERSION:-0.1.0}" > "$dir/package.json"
  echo "added 1 package"
fi
`;

const FAKE_CLAUDE = `#!/bin/sh
[ "$1" = "--version" ] && echo "2.1.0 (Claude Code)"
`;

const FAKE_PNPM = `#!/bin/sh
# pnpm --version | --dir <dir> install|update|link|add <spec> | add --global <dir>
if [ "$1" = "--version" ]; then echo "\${FAKE_PNPM_VERSION:-9.15.0}"; exit 0; fi
if [ "$1 $2" = "add --global" ]; then echo "add $3" > "$HOME/pnpm-global-call"; set -- --dir "$3" link; fi
dir="$2"; action="$3"
if [ -n "$FAKE_PNPM_FAIL" ]; then echo "ERR_PNPM_FETCH_401 GET https://npm.pkg.github.com: Unauthorized" >&2; exit 1; fi
case "$action" in
  install|update|add)
    [ "$action" = "add" ] && echo "$4" > "$HOME/pnpm-add-spec"
    # pnpm's default layout: the package and its electron side by side in .pnpm, linked from node_modules.
    store="$dir/node_modules/.pnpm/amphionlive-dsh/node_modules"
    pkg="$store/amphionlive-dsh"
    mkdir -p "$pkg" "$store/electron"
    ln -sfn "$pkg" "$dir/node_modules/amphionlive-dsh"
    printf '{"name":"@amphionteam/amphionlive-dsh","version":"%s"}' "\${FAKE_DSH_VERSION:-0.1.0}" > "$pkg/package.json"
    printf '{"name":"electron","version":"44.9.0"}' > "$store/electron/package.json"
    echo 'require("node:fs").writeFileSync(require("node:path").join(__dirname, "path.txt"), "Electron.app")' > "$store/electron/install.js"
    echo "done" ;;
  link)
    if [ -n "$FAKE_PNPM_NOHOME" ]; then echo "ERR_PNPM_NO_GLOBAL_BIN_DIR Unable to find the global bin directory. Run pnpm setup" >&2; exit 1; fi
    for name in amphionlive-codex-host amphionlive-codex-hook; do printf '#!/bin/sh\n' > "$FAKE_BIN/$name"; chmod +x "$FAKE_BIN/$name"; done
    echo "linked" ;;
esac
`;

const FAKE_CODEX = `#!/bin/sh
case "$1 $2" in
  "--version ") echo "codex-cli 0.169.1" ;;
  "plugin list")
    echo "PLUGIN                   STATUS              VERSION  SOURCE"
    [ -f "$HOME/codex-added" ] && echo "amphionlive-codex@amphionlive  installed, enabled  0.1.0    /x" ;;
  "plugin marketplace") echo "$4" > "$HOME/codex-marketplace" ;;
  "plugin add") [ "$3" = "amphionlive-codex@amphionlive" ] && touch "$HOME/codex-added" ;;
esac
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

  async function start(extraEnv: Record<string, string> = {}, webModelEdit?: boolean) {
    env = {PATH: `${bin}:/usr/bin:/bin`, HOME: home, SHELL: '/bin/zsh', ...extraEnv};
    const control = createControl({
      port: () => port,
      token: TOKEN,
      home,
      env,
      cwd: home,
      repoRoot: join(root, 'repo'),
      modelUrl: 'ws://127.0.0.1:1/',
      webModelEdit,
      timeoutMs: 5000,
      installTimeoutMs: 5000,
    });
    server = createServer((request, response) => {
      const {pathname} = new URL(request.url!, 'http://localhost');
      control.handle(request, response, pathname);
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    port = (server.address() as AddressInfo).port;
    return control;
  }

  /** A request with full control over Host and Origin, which fetch does not allow. */
  function call(
    method: string,
    path: string,
    {body, headers = {}}: {body?: unknown; headers?: Record<string, string>} = {}
  ): Promise<Reply> {
    const base: Record<string, string> = {host: `localhost:${port}`, 'x-amphionlive-control': TOKEN};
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
    root = mkdtempSync(join(tmpdir(), 'amphionlive-control-'));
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

  it('registers a private Desktop bridge without exposing or recycling credentials', async () => {
    await start({}, true);
    const path = '/control/desktop-model';
    const apiKey = 'k'.repeat(32);
    const endpoint = 'ws://127.0.0.1:8768/v1/voice-control';
    const body = {model: 'AmphionLive-VoiceControl-9B', endpoint, apiKey};
    const headers = {'x-amphionlive-control': ''};
    expect((await call('GET', path, {headers})).status).toBe(401);
    expect((await call('PUT', path, {body, headers})).status).toBe(401);
    expect((await call('GET', path)).body).toEqual({ok: true, configured: false});
    const saved = await call('PUT', path, {body});
    expect(saved.body).toEqual({ok: true, configured: true, model: body.model, endpoint});
    const file = join(home, '.config', 'amphionlive', '.desktop-connection.json');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect((await call('GET', path)).body).toEqual(saved.body);
    const noKey = {endpoint, model: body.model};
    expect((await call('PUT', path, {body: noKey})).body).toEqual(saved.body);
    for (const invalid of [{...noKey, endpoint: endpoint.replace('8768', '8769')},
      {...noKey, model: 'AmphionLive-1.0'}, {...body, model: 'other'}, {...body, apiKey: 'short'},
      {...body, endpoint: endpoint.replace('127.0.0.1', 'example.org')},
      {...body, endpoint: endpoint.replace('8768', '65536')}, {...body, endpoint: endpoint + '?key=value'}])
      expect((await call('PUT', path, {body: invalid})).status).toBe(400);
    expect((await call('GET', path)).body).toEqual(saved.body);
    expect((await call('PUT', path, {body: {reset: true}})).body).toEqual({ok: true, configured: false});
    expect((await call('GET', path)).body).toEqual({ok: true, configured: false});
  });

  it('keeps desktop language separate from private connection keys and restores the launcher default', async () => {
    const model = 'AmphionLive-VoiceControl-9B';
    const endpoint = 'ws://127.0.0.1:28768/v1/voice-control';
    await start({AMPHIONLIVE_DESKTOP_MODEL: model, AMPHIONLIVE_DESKTOP_ENDPOINT: endpoint}, true);
    const path = '/control/desktop-language';
    expect((await call('GET', path)).body.language).toBeNull();
    expect((await call('PUT', path, {body: {language: 'es'}})).status).toBe(400);
    expect((await call('PUT', path, {body: {language: 'zh-CN', apiKey: 'no'}})).status).toBe(400);
    expect((await call('PUT', path, {body: {language: 'zh-CN'}})).status).toBe(200);
    expect((await call('GET', path)).body.language).toBe('zh-CN');
    const defaults = {ok: true, configured: true, temporary: true, model, endpoint};
    expect((await call('GET', '/control/desktop-model')).body).toEqual(defaults);
    expect((await call('PUT', '/control/desktop-model', {body: {model, endpoint}})).status).toBe(400);
    expect((await call('PUT', '/control/desktop-model', {body: {model, endpoint, apiKey: 'a'.repeat(32)}})).status).toBe(200);
    expect((await call('PUT', '/control/desktop-model', {body: {reset: true}})).body).toEqual(defaults);
    expect((await call('GET', path)).body.language).toBe('zh-CN');
  });

  it.skipIf(process.platform === 'win32')('rejects a symlink or shared language file in Desktop settings', async () => {
    await start({}, true);
    const file = join(home, '.config', 'amphionlive', '.desktop-language.json');
    const target = join(home, 'unchanged.json');
    const original = JSON.stringify({language: 'en'});
    writeFileSync(target, original, {mode: 0o600});
    const path = '/control/desktop-language';
    expect((await call('PUT', path, {body: {language: 'en'}})).status).toBe(200);
    chmodSync(file, 0o644);
    expect((await call('GET', path)).status).toBe(409);
    rmSync(file);
    symlinkSync(target, file);
    expect((await call('GET', path)).status).toBe(409);
    expect((await call('PUT', path, {body: {language: 'zh-CN'}})).status).toBe(409);
    expect(readFileSync(target, 'utf8')).toBe(original);
  });

  describe('legacy configuration', () => {
    it('reads the old Web endpoint and key without reusing the key when the endpoint changes', async () => {
      const dir = join(home, '.config', 'livecode');
      const legacyEnv = 'LIVECODE_AMPHIONLIVE_API_KEY=example-key\n';
      const url = 'wss://voice.example/api/preview/voice';
      mkdirSync(dir, {recursive: true});
      writeFileSync(join(dir, 'web.json'), JSON.stringify({model: {
        websocketUrl: url, apiKeyEnv: 'LIVECODE_AMPHIONLIVE_API_KEY',
      }}));
      writeFileSync(join(dir, '.env'), legacyEnv);
      const control = await start();
      expect(await control.savedModel()).toMatchObject({url, key: 'example-key'});

      const next = 'wss://other.example/api/preview/voice';
      const reply = await call('PUT', '/control/web-model', {body: {websocketUrl: next}});
      expect(reply).toMatchObject({status: 200, body: {model: {url: next, key: false}}});
      expect(await control.savedModel()).toMatchObject({url: next, key: ''});
      expect(readFileSync(join(dir, '.env'), 'utf8')).toBe(legacyEnv);
    });

    it('accepts the headers used by a cached Web client', async () => {
      await start();
      const headers = {'x-amphionlive-control': '', 'x-livecode-control': TOKEN};
      expect((await call('GET', '/control/session', {headers})).status).toBe(200);
      expect((await call('GET', '/control/session', {
        headers: {...headers, 'x-amphionlive-control': 'wrong'},
      })).status).toBe(401);
    });
  });

  describe('Web connection settings without Local setup', () => {
    const path = '/control/web-model';
    const noToken = {'x-amphionlive-control': ''};
    const address = 'wss://voice.example/api/preview/voice';

    beforeEach(() => start({}, true));

    it('limits the editor to same-origin JSON and keeps the broader control token required', async () => {
      const body = {websocketUrl: address, apiKey: 'test-web-key'};
      for (const headers of [
        {...noToken, origin: ''},
        {...noToken, origin: 'http://other.example'},
        {...noToken, host: 'other.example'},
        {...noToken, 'sec-fetch-site': 'cross-site'},
      ]) {
        expect((await call('PUT', path, {body, headers})).status).toBe(403);
      }
      expect((await call('PUT', path, {body, headers: {...noToken, 'content-type': 'text/plain'}})).status).toBe(415);
      expect((await call('PUT', path, {body, headers: {'x-amphionlive-control': 'wrong'}})).status).toBe(401);
      expect((await call('POST', '/control/frontend', {body: {use: 'chatgpt'}, headers: noToken})).status).toBe(401);
      expect((await call('GET', '/control/session', {headers: noToken})).status).toBe(401);
    });

    it('saves only the Web connection and never carries a key across addresses', async () => {
      const dir = join(home, '.config', 'amphionlive');
      const web = join(dir, '.web-connection.json');
      const config = JSON.stringify({frontend: {provider: 'amphionlive-1', websocketUrl: 'wss://voice.example/realtime'}});
      mkdirSync(dir, {recursive: true});
      writeFileSync(join(dir, 'config.json'), config);
      const envFile = join(dir, '.env');
      writeFileSync(envFile, 'AMPHIONLIVE_REALTIME_API_KEY=terminal-test-key\n');
      const saved = (body: unknown) => call('PUT', path, {body, headers: noToken});
      const newKey = 'browser-test-key';
      expect(await saved({websocketUrl: address, apiKey: newKey})).toEqual({
        status: 200, body: {ok: true, model: {url: address, key: true}},
      });
      expect(statSync(web).mode & 0o777).toBe(0o600);
      expect(readFileSync(join(dir, 'web.json'), 'utf8')).not.toContain(newKey);
      expect((await saved({websocketUrl: address})).body.model.key).toBe(true);
      expect(JSON.parse(readFileSync(web, 'utf8')).model.apiKey).toBe(newKey);
      const next = 'wss://other.example/api/preview/voice';
      expect((await saved({websocketUrl: next})).body.model).toEqual({url: next, key: false});
      expect(readFileSync(web, 'utf8')).not.toContain(newKey);
      expect(readFileSync(join(dir, 'config.json'), 'utf8')).toBe(config);
      expect(readFileSync(envFile, 'utf8')).toBe('AMPHIONLIVE_REALTIME_API_KEY=terminal-test-key\n');
    });

    it('keeps a redacted URL when unchanged and drops an explicitly cleared browser key', async () => {
      const saved = (body: unknown) => call('PUT', path, {body, headers: noToken});
      const url = address + '?token=url-test-key';
      const masked = address + '?token=' + MASK;
      expect((await saved({websocketUrl: url, apiKey: 'browser-test-key'})).body.model.url).toBe(masked);
      expect((await saved({websocketUrl: masked})).body.model).toEqual({url: masked, key: true});
      expect((await saved({websocketUrl: 'wss://other.example/?token=' + MASK})).status).toBe(400);
      expect((await saved({websocketUrl: masked, apiKey: null})).body.model).toEqual({url: masked, key: false});
    });
  });

  describe('request gate', () => {
    beforeEach(() => start());

    it('answers the right token from this server', async () => {
      const reply = await call('GET', '/control/session');
      expect(reply.status).toBe(200);
      expect(reply.body.configPath).toBe(join(home, '.config', 'amphionlive', 'config.json'));
    });

    it('answers in the language the page sends, else Accept-Language, else English', async () => {
      const wrong = {'x-amphionlive-control': 'nope'};
      const message = async (headers: Record<string, string>) =>
        (await call('GET', '/control/session', {headers: {...wrong, ...headers}})).body.message;
      expect(await message({'x-amphionlive-language': 'zh-CN'})).toContain('本机配置');
      expect(await message({'x-amphionlive-language': 'en'})).toContain('Local setup');
      expect(await message({'accept-language': 'zh-TW,zh;q=0.9'})).toContain('本机配置');
      expect(await message({'x-amphionlive-language': 'fr'})).toContain('Local setup');
      expect(await message({})).toContain('Local setup');
    });

    it('refuses a missing or wrong token', async () => {
      expect(
        (await call('GET', '/control/session', {headers: {'x-amphionlive-control': ''}})).status
      ).toBe(401);
      expect(
        (await call('GET', '/control/config', {headers: {'x-amphionlive-control': 'nope'}})).body.error
      ).toBe('bad_token');
    });

    it('refuses another Host (DNS rebinding) even with the token', async () => {
      const reply = await call('GET', '/control/config', {headers: {host: `evil.example:${port}`}});
      expect(reply).toMatchObject({status: 403, body: {error: 'bad_host'}});
      expect((await call('GET', '/control/config', {headers: {host: 'localhost:1'}})).status).toBe(
        403
      );
    });

    it('refuses a foreign Origin, a cross-site fetch and a write without Origin', async () => {
      expect(
        (await call('GET', '/control/config', {headers: {origin: 'http://evil.example'}})).body
          .error
      ).toBe('bad_origin');
      expect(
        (await call('GET', '/control/config', {headers: {'sec-fetch-site': 'cross-site'}})).status
      ).toBe(403);
      expect(
        (await call('PUT', '/control/config', {body: {frontend: null}, headers: {origin: ''}})).body
          .error
      ).toBe('bad_origin');
      expect(existsSync(join(home, '.config'))).toBe(false);
    });

    it('wants JSON for writes', async () => {
      const reply = await call('POST', '/control/hosts/pi/configure', {
        headers: {'content-type': 'text/plain'},
      });
      expect(reply.status).toBe(415);
      expect(existsSync(join(home, 'pi-installed'))).toBe(false);
    });
  });

  describe('shared config', () => {
    const file = () => join(home, '.config', 'amphionlive', 'config.json');

    beforeEach(() => start());

    it('writes a validated file, owner-only, and keeps the other sections', async () => {
      mkdirSync(join(home, '.config', 'amphionlive'), {recursive: true});
      writeFileSync(file(), JSON.stringify({switches: {remember: true, notify: true}}));
      expect((await call('GET', '/control/config')).body).toMatchObject({
        exists: true,
        frontend: {provider: 'amphionlive-1', websocketUrl: 'ws://127.0.0.1:8765'},
        other: ['switches'],
      });
      const reply = await call('PUT', '/control/config', {
        body: {
          frontend: {
            provider: 'amphionlive-1',
            websocketUrl: 'ws://10.0.0.2:8765/?token=s3cret',
            voice: 'vivian',
            promptLanguage: '',
          },
        },
      });
      expect(reply.status).toBe(200);
      const saved = JSON.parse(readFileSync(file(), 'utf8'));
      expect(saved).toEqual({
        switches: {remember: true, notify: true},
        frontend: {
          provider: 'amphionlive-1',
          websocketUrl: 'ws://10.0.0.2:8765/?token=s3cret',
          voice: 'vivian',
        },
      });
      expect(statSync(file()).mode & 0o777).toBe(0o600);
      expect(JSON.stringify(reply.body)).not.toContain('s3cret');
      expect(reply.body.frontend.websocketUrl).toBe(`ws://10.0.0.2:8765/?token=${MASK}`);
    });

    it('saves an AmphionLive server\'s key in the .env, replaces it, and removes it when asked', async () => {
      mkdirSync(join(home, '.config', 'amphionlive'), {recursive: true});
      const env = join(home, '.config', 'amphionlive', '.env');
      writeFileSync(env, 'OTHER=1\n');
      const frontend = {provider: 'amphionlive-1', websocketUrl: 'wss://live.example/v1/realtime'};
      await call('PUT', '/control/config', {body: {frontend, apiKey: 'lck_first'}});
      expect(readFileSync(env, 'utf8')).toContain('AMPHIONLIVE_REALTIME_API_KEY=lck_first');
      const replaced = await call('PUT', '/control/config', {body: {frontend, apiKey: 'lck_second'}});
      expect(replaced.body.apiKey).toMatchObject({set: true});
      expect(readFileSync(env, 'utf8')).not.toContain('lck_first');
      const removed = await call('PUT', '/control/config', {body: {frontend, apiKey: null}});
      expect(removed.body.apiKey).toMatchObject({set: false});
      expect(readFileSync(env, 'utf8')).toBe('OTHER=1\n');
      expect(statSync(env).mode & 0o777).toBe(0o600);
    });

    it('keeps the page on AmphionLive while the hosts switch to ChatGPT voice or OpenAI Realtime', async () => {
      const dir = join(home, '.config', 'amphionlive');
      mkdirSync(dir, {recursive: true});
      const env = join(dir, '.env');
      // Saved the earlier way: the hosts' AmphionLive front end, its key under the default name.
      writeFileSync(file(), JSON.stringify({frontend: {provider: 'amphionlive-1', websocketUrl: 'wss://live.example/v1/realtime'}}));
      writeFileSync(env, 'AMPHIONLIVE_REALTIME_API_KEY=lck_page\n');
      const chatgpt = await call('POST', '/control/frontend', {body: {use: 'chatgpt'}});
      expect(chatgpt.status).toBe(200);
      expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({frontend: {provider: 'codex'}});
      expect(JSON.parse(readFileSync(join(dir, 'web.json'), 'utf8')).model.websocketUrl).toBe('wss://live.example/v1/realtime');
      expect(readFileSync(env, 'utf8')).toBe('AMPHIONLIVE_WEB_API_KEY=lck_page\n');
      // OpenAI Realtime wants a key of its own, kept apart from the page's.
      expect((await call('POST', '/control/frontend', {body: {use: 'openai'}})).body.error).toBe('key_required');
      await call('POST', '/control/frontend', {body: {use: 'openai', settings: {voice: 'cedar'}, apiKey: 'sk-openai'}});
      expect(JSON.parse(readFileSync(file(), 'utf8')).frontend).toEqual({provider: 'openai-realtime', voice: 'cedar'});
      expect(readFileSync(env, 'utf8')).toContain('AMPHIONLIVE_WEB_API_KEY=lck_page');
      expect(readFileSync(env, 'utf8')).toContain('AMPHIONLIVE_REALTIME_API_KEY=sk-openai');
      // Back on AmphionLive, the hosts follow the page's server and key.
      await call('POST', '/control/frontend', {body: {use: 'amphionlive'}});
      expect(JSON.parse(readFileSync(file(), 'utf8')).frontend).toEqual({provider: 'amphionlive-1',
        websocketUrl: 'wss://live.example/v1/realtime', apiKeyEnv: 'AMPHIONLIVE_WEB_API_KEY'});
      // A new page server and key: the hosts on AmphionLive move with it.
      const moved = await call('PUT', '/control/web-model', {body: {websocketUrl: 'ws://127.0.0.1:18765/v1/realtime', apiKey: 'lck_new'}});
      expect(moved.body.model).toEqual({url: 'ws://127.0.0.1:18765/v1/realtime', key: true});
      expect(JSON.parse(readFileSync(file(), 'utf8')).frontend.websocketUrl).toBe('ws://127.0.0.1:18765/v1/realtime');
      expect(readFileSync(env, 'utf8')).toContain('AMPHIONLIVE_WEB_API_KEY=lck_new');
      expect((await call('PUT', '/control/web-model', {body: {websocketUrl: 'http://nope'}})).status).toBe(400);
      expect(statSync(env).mode & 0o777).toBe(0o600);
    });

    it('gives the hosts on AmphionLive a voice and a prompt language, always delegating', async () => {
      const dir = join(home, '.config', 'amphionlive');
      mkdirSync(dir, {recursive: true});
      // Voice Q&A saved the earlier way: a coding host runs it as delegation, and saving says so.
      writeFileSync(file(), JSON.stringify({frontend: {provider: 'amphionlive-1-qa', websocketUrl: 'wss://live.example/v1/realtime',
        voice: 'old', promptLanguage: 'en'}}));
      const set = await call('POST', '/control/frontend', {body: {use: 'amphionlive', settings: {voice: 'serena', promptLanguage: 'zh'}}});
      expect(set.status).toBe(200);
      const saved = () => JSON.parse(readFileSync(file(), 'utf8')).frontend;
      expect(saved()).toEqual({provider: 'amphionlive-1', websocketUrl: 'wss://live.example/v1/realtime',
        apiKeyEnv: 'AMPHIONLIVE_WEB_API_KEY', voice: 'serena', promptLanguage: 'zh'});
      // Left out, a setting stays; empty, it goes back to the server's default.
      await call('POST', '/control/frontend', {body: {use: 'amphionlive', settings: {promptLanguage: ''}}});
      expect(saved()).toEqual({provider: 'amphionlive-1', websocketUrl: 'wss://live.example/v1/realtime',
        apiKeyEnv: 'AMPHIONLIVE_WEB_API_KEY', voice: 'serena'});
      const bad = await call('POST', '/control/frontend', {body: {use: 'amphionlive', settings: {promptLanguage: 'fr'}}});
      expect(bad).toMatchObject({status: 400, body: {error: 'invalid'}});
      expect(saved().voice).toBe('serena');
    });

    it('saves the interface language for every host and removes it for auto', async () => {
      const zh = await call('PUT', '/control/config', {body: {language: 'zh-CN'}});
      expect(zh.body).toMatchObject({language: 'zh-CN', other: []});
      expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({language: 'zh-CN'});
      const bad = await call('PUT', '/control/config', {body: {language: 'fr'}});
      expect(bad).toMatchObject({status: 400, body: {error: 'invalid'}});
      const auto = await call('PUT', '/control/config', {body: {language: 'auto'}});
      expect(auto.body.language).toBe('auto');
      expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({});
    });

    it('keeps a masked secret when the page sends the mask back', async () => {
      await call('PUT', '/control/config', {
        body: {frontend: {provider: 'amphionlive-1', websocketUrl: 'ws://h:1/?key=abc&x=1'}},
      });
      const {body} = await call('GET', '/control/config');
      await call('PUT', '/control/config', {body: {frontend: {...body.frontend, voice: 'ryan'}}});
      expect(JSON.parse(readFileSync(file(), 'utf8')).frontend).toEqual({
        provider: 'amphionlive-1',
        websocketUrl: 'ws://h:1/?key=abc&x=1',
        voice: 'ryan',
      });
    });

    it('refuses what the hosts would refuse, and leaves the file alone', async () => {
      await call('PUT', '/control/config', {
        body: {frontend: {provider: 'amphionlive-1', websocketUrl: 'ws://h:1/'}},
      });
      const before = readFileSync(file(), 'utf8');
      const bad = await call('PUT', '/control/config', {body: {frontend: {provider: 'nope'}}});
      expect(bad).toMatchObject({status: 400, body: {error: 'invalid'}});
      expect(bad.body.message).toContain('frontend.provider must be one of');
      expect(
        (await call('PUT', '/control/config', {body: {frontend: {colour: 'red'}}})).body.message
      ).toBe('Unknown configuration field: frontend.colour');
      expect(
        (
          await call('PUT', '/control/config', {
            body: {frontend: {provider: 'openai-realtime', baseUrl: 'ftp://x'}},
          })
        ).status
      ).toBe(400);
      expect(readFileSync(file(), 'utf8')).toBe(before);
    });

    it('saves the API key to .env and never returns it', async () => {
      const reply = await call('PUT', '/control/config', {
        body: {frontend: {provider: 'openai-realtime'}, apiKey: 'sk-live-abcdefghijklmnop1234'},
      });
      expect(reply.body.apiKey).toEqual({
        env: 'AMPHIONLIVE_REALTIME_API_KEY',
        set: true,
        needed: true,
      });
      const envFile = join(home, '.config', 'amphionlive', '.env');
      expect(readFileSync(envFile, 'utf8')).toBe(
        'AMPHIONLIVE_REALTIME_API_KEY=sk-live-abcdefghijklmnop1234\n'
      );
      expect(statSync(envFile).mode & 0o777).toBe(0o600);
      const read = await call('GET', '/control/config');
      expect(JSON.stringify(read.body)).not.toContain('sk-live');
      await call('PUT', '/control/config', {
        body: {frontend: {provider: 'openai-realtime', voice: 'marin'}, apiKey: MASK},
      });
      expect(readFileSync(envFile, 'utf8')).toContain('sk-live-abcdefghijklmnop1234');
    });

    it('persists the explicit ChatGPT login choice', async () => {
      await call('PUT', '/control/config', {
        body: {frontend: {provider: 'amphionlive-1-qa', websocketUrl: 'ws://h:1/'}},
      });
      await call('PUT', '/control/config', {body: {frontend: null}});
      expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({frontend: {provider: 'codex'}});
    });

    it('does not overwrite a file it cannot read', async () => {
      mkdirSync(join(home, '.config', 'amphionlive'), {recursive: true});
      writeFileSync(file(), '{"frontend": ');
      expect((await call('GET', '/control/config')).body).toMatchObject({
        exists: true,
        editable: false,
      });
      expect((await call('PUT', '/control/config', {body: {frontend: null}})).status).toBe(409);
      expect(readFileSync(file(), 'utf8')).toBe('{"frontend": ');
    });
  });

  describe('hosts', () => {
    it('labels the local AmphionLive default and an explicit ChatGPT selection in host details', async () => {
      await start();
      const voices = async () =>
        (await call('GET', '/control/hosts')).body.hosts.map(
          (host: any) => host.details.find((row: any) => row.label === 'Audio front end')?.value
        );
      expect(await voices()).toEqual(Array(4).fill('amphionlive-1 · ws://127.0.0.1:8765'));
      await call('POST', '/control/frontend', {body: {use: 'chatgpt'}});
      expect(await voices()).toEqual(Array(4).fill('ChatGPT voice login'));
    });

    it('detects Pi and installs AmphionLive into it', async () => {
      await start();
      const before = (await call('GET', '/control/hosts')).body.hosts.find(
        (h: any) => h.id === 'pi'
      );
      expect(before).toMatchObject({
        installed: true,
        version: '9.9.9',
        configurable: true,
        plugin: {installed: false},
      });
      const reply = await call('POST', '/control/hosts/pi/configure', {body: {}});
      expect(reply.status).toBe(200);
      expect(reply.body.changes).toEqual(['Ran pi install npm:@amphionteam/amphionlive-pi']);
      expect(reply.body.host).toMatchObject({
        configurable: false,
        plugin: {
          installed: true,
          version: '0.1.0',
          source: 'npm:@amphionteam/amphionlive-pi',
          route: 'npm',
        },
      });
      expect((await call('POST', '/control/hosts/pi/configure', {body: {}})).body.changes).toEqual(
        []
      );
    });

    it('installs the Claude Code plugin and loads it from the shell profile once', async () => {
      writeFileSync(join(home, '.zshrc'), 'export EDITOR=vim\n');
      await start();
      const before = (await call('GET', '/control/hosts')).body.hosts.find(
        (h: any) => h.id === 'claude'
      );
      expect(before).toMatchObject({
        installed: true,
        version: '2.1.0',
        configurable: true,
        plugin: {installed: false, configured: false},
      });
      const reply = await call('POST', '/control/hosts/claude/configure', {body: {}});
      expect(reply.status).toBe(200);
      const dir = join(home, 'npm-global', '@amphionteam', 'amphionlive-claude');
      const profile = readFileSync(join(home, '.zshrc'), 'utf8');
      expect(profile.startsWith('export EDITOR=vim\n')).toBe(true);
      expect(profile).toContain(`export CLAUDE_CODE_PLUGIN_DIRS="${dir}"`);
      expect(reply.body.host).toMatchObject({
        configurable: false,
        plugin: {installed: true, version: '0.1.0', configured: true},
      });
      await call('POST', '/control/hosts/claude/configure', {body: {}});
      expect(readFileSync(join(home, '.zshrc'), 'utf8')).toBe(profile);
    });

    it('leaves a hand-made CLAUDE_CODE_PLUGIN_DIRS alone', async () => {
      writeFileSync(join(home, '.zshrc'), 'export CLAUDE_CODE_PLUGIN_DIRS=/somewhere\n');
      await start();
      const claude = (await call('GET', '/control/hosts')).body.hosts.find(
        (h: any) => h.id === 'claude'
      );
      expect(claude.configurable).toBe(false);
      expect((await call('POST', '/control/hosts/claude/configure', {body: {}})).status).toBe(409);
      expect(readFileSync(join(home, '.zshrc'), 'utf8')).toBe(
        'export CLAUDE_CODE_PLUGIN_DIRS=/somewhere\n'
      );
    });

    it('does not configure a plugin folder that npm printed as ***', async () => {
      await start({FAKE_NPM_REDACTED: '1'});
      const claude = (await call('GET', '/control/hosts')).body.hosts.find(
        (h: any) => h.id === 'claude'
      );
      expect(claude).toMatchObject({configurable: false, plugin: {installed: false, source: null}});
      expect(claude.reason).toContain('***');
      expect((await call('POST', '/control/hosts/claude/configure', {body: {}})).status).toBe(409);
      expect(existsSync(join(home, '.zshrc'))).toBe(false);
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
      expect(hosts[2]).toMatchObject({installed: false, configurable: false});
      expect(hosts[3]).toMatchObject({installed: false, configurable: false});
      expect((await call('POST', '/control/hosts/pi/configure', {body: {}})).status).toBe(409);
      expect((await call('POST', '/control/hosts/dsh/configure', {body: {}})).status).toBe(409);
      expect((await call('POST', '/control/hosts/codex/configure', {body: {}})).status).toBe(409);
    });

    it('reads the DSH profile', async () => {
      const profile = join(home, '.dsh', 'profiles', 'desktop');
      mkdirSync(join(profile, 'node_modules', 'amphionlive-dsh'), {recursive: true});
      writeFileSync(
        join(profile, 'package.json'),
        JSON.stringify({
          dependencies: {'amphionlive-dsh': 'npm:@amphionteam/amphionlive-dsh@^0.1.0'},
          dsh: {profile: {bundles: ['@deepseek-ai/dsh-base', 'amphionlive-dsh']}},
        })
      );
      writeFileSync(
        join(profile, 'node_modules', 'amphionlive-dsh', 'package.json'),
        '{"version":"0.1.0"}'
      );
      await start();
      const dsh = (await call('GET', '/control/hosts')).body.hosts.find((h: any) => h.id === 'dsh');
      expect(dsh).toMatchObject({
        installed: true,
        plugin: {installed: true, version: '0.1.0', configured: true},
      });
    });
  });

  describe('DSH', () => {
    const profile = () => join(home, '.dsh', 'profiles', 'desktop');
    const manifest = () => JSON.parse(readFileSync(join(profile(), 'package.json'), 'utf8'));
    const ORIGINAL = {
      name: 'dsh-profile-desktop',
      private: true,
      dependencies: {'@deepseek-ai/dsh-base': '^0.2.0'},
      dsh: {
        profile: {bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'], theme: 'dark'},
      },
    };

    beforeEach(() => {
      mkdirSync(profile(), {recursive: true});
      writeFileSync(join(profile(), 'package.json'), JSON.stringify(ORIGINAL, null, 2));
      writeExecutable(join(bin, 'pnpm'), FAKE_PNPM);
      writeExecutable(
        join(bin, 'ps'),
        '#!/bin/sh\necho "/usr/bin/zsh"\n[ -n "$FAKE_DSH_RUNNING" ] && echo "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness"\nexit 0\n'
      );
    });

    it('writes the newest published range when npm knows it', async () => {
      writeExecutable(
        join(bin, 'npm'),
        FAKE_NPM.replace(
          'if [ "$1" = "install" ]; then',
          'if [ "$1" = "view" ]; then echo "0.3.1"; exit 0; fi\nif [ "$1" = "install" ]; then'
        )
      );
      await start();
      const reply = await call('POST', '/control/hosts/dsh/configure', {body: {}});
      expect(reply.status).toBe(200);
      expect(manifest().dependencies['amphionlive-dsh']).toBe('npm:@amphionteam/amphionlive-dsh@^0.3.1');
    });

    it('merges AmphionLive into the profile, keeps the rest, installs it and its Electron runtime', async () => {
      await start();
      const before = (await call('GET', '/control/hosts')).body.hosts.find(
        (h: any) => h.id === 'dsh'
      );
      expect(before).toMatchObject({
        installed: true,
        configurable: true,
        running: false,
        plugin: {installed: false},
      });
      const reply = await call('POST', '/control/hosts/dsh/configure', {body: {}});
      expect(reply.status).toBe(200);
      expect(reply.body.host).toMatchObject({
        configurable: false,
        plugin: {installed: true, configured: true, electron: true, route: 'npm'},
      });
      const after = manifest();
      expect(after.dependencies).toEqual({
        '@deepseek-ai/dsh-base': '^0.2.0',
        'amphionlive-dsh': 'npm:@amphionteam/amphionlive-dsh@^1.0.0',
      });
      expect(after.dsh.profile).toEqual({
        bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'amphionlive-dsh'],
        theme: 'dark',
      });
      const backups = readdirSync(profile()).filter(name =>
        name.startsWith('package.json.bak-amphionlive-')
      );
      expect(backups).toHaveLength(1);
      expect(JSON.parse(readFileSync(join(profile(), backups[0]), 'utf8'))).toEqual(ORIGINAL);
      expect(reply.body.changes.join('\n')).toContain('Electron');
      // A second click changes nothing.
      const again = await call('POST', '/control/hosts/dsh/configure', {body: {}});
      expect(again.body).toMatchObject({ok: true, changes: []});
    });

    it('installs into the profile under DSH_HOME, as an app built on DSH sets it', async () => {
      const work = join(home, '.other-dsh-app', 'profiles', 'desktop');
      mkdirSync(work, {recursive: true});
      writeFileSync(join(work, 'package.json'), JSON.stringify(ORIGINAL, null, 2));
      await start({DSH_HOME: '~/.other-dsh-app'});
      const before = (await call('GET', '/control/hosts')).body.hosts.find(
        (h: any) => h.id === 'dsh'
      );
      expect(before.profile).toBe(join(work, 'package.json'));
      expect(before.manual).toContain('pnpm --dir ~/.other-dsh-app/profiles/desktop install');
      const reply = await call('POST', '/control/hosts/dsh/configure', {body: {}});
      expect(reply.status).toBe(200);
      const installed = JSON.parse(readFileSync(join(work, 'package.json'), 'utf8'));
      expect(installed.dependencies['amphionlive-dsh']).toBe(
        'npm:@amphionteam/amphionlive-dsh@^1.0.0'
      );
      // The ~/.dsh profile is another app's and stays as it was.
      expect(manifest()).toEqual(ORIGINAL);
    });

    it('refuses while DSH is running and leaves the profile alone', async () => {
      await start({FAKE_DSH_RUNNING: '1'});
      const dsh = (await call('GET', '/control/hosts')).body.hosts.find((h: any) => h.id === 'dsh');
      expect(dsh).toMatchObject({running: true, configurable: true});
      const reply = await call('POST', '/control/hosts/dsh/configure', {body: {}});
      expect(reply.status).toBe(409);
      expect(reply.body.error).toBe('dsh_running');
      expect(manifest()).toEqual(ORIGINAL);
    });

    it('puts the profile back when pnpm install fails', async () => {
      await start({FAKE_PNPM_FAIL: '1'});
      const reply = await call('POST', '/control/hosts/dsh/configure', {body: {}});
      expect(reply.status).toBe(502);
      expect(reply.body.message).toContain('profile was restored');
      expect(manifest()).toEqual(ORIGINAL);
    });

    it('keeps the range an update raised as its own entry', async () => {
      await start();
      await call('POST', '/control/hosts/dsh/configure', {body: {}});
      const raised = manifest();
      raised.dependencies['amphionlive-dsh'] = 'npm:@amphionteam/amphionlive-dsh@^0.2.0';
      writeFileSync(join(profile(), 'package.json'), JSON.stringify(raised, null, 2));
      rmSync(
        join(
          profile(),
          'node_modules',
          '.pnpm',
          'amphionlive-dsh',
          'node_modules',
          'electron',
          'path.txt'
        )
      );
      const dsh = (await call('GET', '/control/hosts')).body.hosts.find((h: any) => h.id === 'dsh');
      expect(dsh).toMatchObject({configurable: true, plugin: {route: 'npm', electron: false}});
      expect(dsh.reason).toBeUndefined();
      const reply = await call('POST', '/control/hosts/dsh/configure', {body: {}});
      expect(reply.status).toBe(200);
      expect(manifest().dependencies['amphionlive-dsh']).toBe('npm:@amphionteam/amphionlive-dsh@^0.2.0');
    });

    it('leaves a hand-made amphionlive-dsh entry (a source link) alone', async () => {
      writeFileSync(
        join(profile(), 'package.json'),
        JSON.stringify({
          dependencies: {'amphionlive-dsh': 'link:/src/harness/hosts/dsh'},
          dsh: {profile: {bundles: ['amphionlive-dsh']}},
        })
      );
      await start();
      const dsh = (await call('GET', '/control/hosts')).body.hosts.find((h: any) => h.id === 'dsh');
      expect(dsh).toMatchObject({configurable: false, plugin: {route: 'source'}});
      expect(dsh.reason).toContain('link:/src/harness/hosts/dsh');
      expect((await call('POST', '/control/hosts/dsh/configure', {body: {}})).status).toBe(409);
    });
  });

  describe('Codex CLI', () => {
    beforeEach(() => {
      const dist = join(root, 'repo', 'harness', 'hosts', 'codex-cli', 'dist', 'src');
      mkdirSync(dist, {recursive: true});
      writeFileSync(join(dist, 'host.js'), '');
      writeExecutable(join(bin, 'codex'), FAKE_CODEX);
      writeExecutable(join(bin, 'pnpm'), FAKE_PNPM);
    });

    it('links the checkout, registers the plugin and asks for /hooks', async () => {
      await start({FAKE_BIN: bin});
      const before = (await call('GET', '/control/hosts')).body.hosts.find(
        (h: any) => h.id === 'codex'
      );
      expect(before).toMatchObject({
        installed: true,
        configurable: true,
        plugin: {installed: false, commands: false},
      });
      const reply = await call('POST', '/control/hosts/codex/configure', {body: {}});
      expect(reply.status).toBe(200);
      expect(reply.body.message).toContain('/hooks');
      expect(reply.body.host).toMatchObject({
        configurable: false,
        plugin: {installed: true, configured: true, commands: true, version: '0.1.0'},
      });
      expect(readFileSync(join(home, 'codex-marketplace'), 'utf8').trim()).toBe(
        join(root, 'repo', 'harness', 'hosts', 'codex-cli', 'plugin')
      );
    });

    it('uses pnpm add --global on pnpm 11, which dropped link --global', async () => {
      await start({FAKE_BIN: bin, FAKE_PNPM_VERSION: '11.25.0'});
      const reply = await call('POST', '/control/hosts/codex/configure', {body: {}});
      expect(reply.status).toBe(200);
      expect(readFileSync(join(home, 'pnpm-global-call'), 'utf8').trim()).toBe(
        `add ${join(root, 'repo', 'harness', 'hosts', 'codex-cli')}`
      );
      expect(reply.body.changes[0]).toContain('pnpm add --global');
    });

    it('says to run pnpm setup when pnpm has no global bin folder', async () => {
      await start({FAKE_BIN: bin, FAKE_PNPM_NOHOME: '1'});
      const reply = await call('POST', '/control/hosts/codex/configure', {body: {}});
      expect(reply.status).toBe(502);
      expect(reply.body.hint).toContain('pnpm setup');
      expect(existsSync(join(home, 'codex-added'))).toBe(false);
    });

    it('wants a build of the checkout first', async () => {
      rmSync(join(root, 'repo'), {recursive: true});
      await start({FAKE_BIN: bin});
      const codex = (await call('GET', '/control/hosts')).body.hosts.find(
        (h: any) => h.id === 'codex'
      );
      expect(codex).toMatchObject({configurable: false});
      expect(codex.reason).toContain('pnpm build');
    });
  });

  describe('updates', () => {
    beforeEach(() => {
      writeExecutable(
        join(bin, 'npm'),
        FAKE_NPM.replace(
          'if [ "$1" = "install" ]; then',
          'if [ "$1" = "view" ]; then [ -n "$FAKE_NPM_FAIL" ] && { echo "npm error code E401" >&2; exit 1; }; echo "0.2.0"; exit 0; fi\n' +
            'if [ "$1" = "install" ]; then echo "$3" > "$HOME/npm-installed-spec"'
        )
      );
    });

    it('compares installed packages with npm and updates one', async () => {
      await start();
      await call('POST', '/control/hosts/claude/configure', {body: {}});
      const reply = await call('GET', '/control/updates');
      expect(reply.status).toBe(200);
      expect(reply.body.packages).toEqual([
        expect.objectContaining({
          host: 'claude',
          installed: '0.1.0',
          latest: '0.2.0',
          update: true,
        }),
      ]);
      expect(reply.body.repo).toMatchObject({head: null});
      env.FAKE_NPM_VERSION = '0.2.0';
      const update = await call('POST', '/control/hosts/claude/update', {body: {}});
      expect(update.status).toBe(200);
      expect(readFileSync(join(home, 'npm-installed-spec'), 'utf8').trim()).toBe(
        '@amphionteam/amphionlive-claude@latest'
      );
    });

    it('says so when the command leaves the old version', async () => {
      await start();
      await call('POST', '/control/hosts/claude/configure', {body: {}});
      const update = await call('POST', '/control/hosts/claude/update', {body: {}});
      expect(update.status).toBe(502);
      expect(update.body.error).toBe('not_updated');
      expect(update.body.message).toContain('0.1.0');
    });

    it('raises the DSH range to the newest version, which pnpm update would not', async () => {
      const profile = join(home, '.dsh', 'profiles', 'desktop');
      mkdirSync(profile, {recursive: true});
      writeFileSync(join(profile, 'package.json'), JSON.stringify({dsh: {profile: {bundles: []}}}));
      writeExecutable(join(bin, 'pnpm'), FAKE_PNPM);
      writeExecutable(join(bin, 'ps'), '#!/bin/sh\necho "/usr/bin/zsh"\n');
      await start();
      expect((await call('POST', '/control/hosts/dsh/configure', {body: {}})).status).toBe(200);
      const check = await call('GET', '/control/updates');
      expect(check.body.packages).toEqual([
        expect.objectContaining({host: 'dsh', installed: '0.1.0', latest: '0.2.0', update: true}),
      ]);
      env.FAKE_DSH_VERSION = '0.2.0';
      const update = await call('POST', '/control/hosts/dsh/update', {body: {}});
      expect(update.status).toBe(200);
      expect(readFileSync(join(home, 'pnpm-add-spec'), 'utf8').trim()).toBe(
        'amphionlive-dsh@npm:@amphionteam/amphionlive-dsh@^0.2.0'
      );
    });

    it('explains a registry refusal instead of claiming the newest version', async () => {
      await start();
      await call('POST', '/control/hosts/claude/configure', {body: {}});
      env.FAKE_NPM_FAIL = '1';
      const reply = await call('GET', '/control/updates');
      expect(reply.body.packages[0]).toMatchObject({latest: null, update: false});
      expect(reply.body.packages[0].error).toContain('npmrc');
    });

    it('only updates hosts that have the published package', async () => {
      await start();
      expect((await call('POST', '/control/hosts/claude/update', {body: {}})).status).toBe(409);
      expect((await call('POST', '/control/hosts/codex/update', {body: {}})).status).toBe(404);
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
      await call('PUT', '/control/config', {
        body: {
          frontend: {
            provider: 'amphionlive-1',
            websocketUrl: `ws://127.0.0.1:${healthPort}/v1?token=t0p`,
          },
        },
      });
      const {body} = await call('GET', '/control/models');
      health.close();
      const [web, frontend] = body.targets;
      expect(web).toMatchObject({id: 'web', probed: true, reachable: false, ready: false});
      expect(frontend).toMatchObject({
        id: 'frontend',
        probed: true,
        reachable: true,
        ready: true,
        status: 200,
      });
      expect(frontend.latencyMs).toBeGreaterThanOrEqual(0);
      expect(frontend.url).not.toContain('t0p');
    });

    it('does not probe the cloud login', async () => {
      await start();
      await call('POST', '/control/frontend', {body: {use: 'chatgpt'}});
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
    expect(
      redact('//npm.pkg.github.com/:_authToken=ghp_x Bearer abc sk-abcdefghijklmnopqrstu')
    ).not.toMatch(/ghp_x|abc |sk-abc/);
  });
});
