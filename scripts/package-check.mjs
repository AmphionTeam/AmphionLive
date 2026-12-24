// Installs each published plugin package the way a user does, from a registry that
// serves the @amphionteam scope (here a local stand-in for GitHub Packages) with
// everything else from the npm registry, and checks it loads:
//
// - Pi: the extension registers /live, and loading it starts nothing of the sidecar;
// - DSH: installed under its bundle name, the host plugin and pet API import;
// - Claude Code: the plugin folder is the package root and its host announces a socket;
// - Codex: the official plugin assets load and its MCP server answers without voice;
// - all four resolve this platform's sidecar binary, which starts and answers.
//
// Run with `pnpm package:check`, which builds and stages the sidecar first.
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createRequire, registerHooks} from 'node:module';
import {arch, platform, tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {SCOPE, stage} from './stage-release.mjs';

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const voicePackage = `${SCOPE}/amphionlive-voice-${platform()}-${arch()}`;

function run(command, args, cwd, env = process.env) {
  const result = spawnSync(command, args, {cwd, env, encoding: 'utf8'});
  assert.equal(
    result.status,
    0,
    `${command} ${args.join(' ')} failed:\n${result.stderr || result.error || result.stdout}`
  );
  return result.stdout.trim();
}

/** As `run`, without blocking the loop that serves the registry. */
function runAsync(command, args, cwd) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, {cwd, stdio: ['ignore', 'pipe', 'pipe']});
    let output = '';
    child.stdout.on('data', chunk => (output += chunk));
    child.stderr.on('data', chunk => (output += chunk));
    child.once('error', rejectRun);
    child.once('close', code =>
      code === 0
        ? resolveRun()
        : rejectRun(new Error(`${command} ${args.join(' ')} failed with code ${code}:\n${output}`))
    );
  });
}

function sendJson(response, statusCode, value) {
  const body = Buffer.from(JSON.stringify(value));
  response.writeHead(statusCode, {'content-type': 'application/json', 'content-length': body.length});
  response.end(body);
}

/** Serves the packed tarballs as a registry for the scope alone. */
async function serveScope(records) {
  const server = createServer((request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    if (pathname.startsWith('/tarballs/')) {
      const record = [...records.values()].find(
        candidate => candidate.id === pathname.slice('/tarballs/'.length)
      );
      if (!record) return sendJson(response, 404, {error: 'not_found'});
      response.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-length': record.data.length,
      });
      response.end(record.data);
      return;
    }
    const record = records.get(decodeURIComponent(pathname.slice(1)));
    if (!record) return sendJson(response, 404, {error: 'not_found'});
    const {port} = server.address();
    const {version} = record.manifest;
    sendJson(response, 200, {
      name: record.manifest.name,
      'dist-tags': {latest: version},
      versions: {
        [version]: {
          ...record.manifest,
          dist: {
            tarball: `http://127.0.0.1:${port}/tarballs/${record.id}`,
            integrity: record.integrity,
            shasum: record.shasum,
          },
        },
      },
    });
  });
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  return server;
}

/** Installs `dependencies` into a fresh project the way the setup guide does. */
async function install(root, registry, dependencies) {
  await mkdir(root, {recursive: true});
  await writeFile(
    join(root, 'package.json'),
    `${JSON.stringify({private: true, type: 'module', dependencies}, null, 2)}\n`
  );
  await writeFile(join(root, '.npmrc'), `${SCOPE}:registry=${registry}\n`);
  // Lifecycle scripts stay off: Electron's runtime download is not under test.
  await runAsync(
    npm,
    ['install', '--ignore-scripts', '--legacy-peer-deps', '--no-audit', '--no-fund', '--package-lock=false'],
    root
  );
}

/** Every JavaScript file of an installed package. */
async function scripts(root) {
  const entries = await readdir(root, {recursive: true, withFileTypes: true});
  return entries
    .filter(entry => entry.isFile() && /\.(c|m)?js$/.test(entry.name))
    .map(entry => join(entry.parentPath, entry.name));
}

/** Resolves the sidecar from an installed plugin, as findAudioEngineBinary does. */
async function sidecarOf(packageRoot) {
  const require = createRequire(pathToFileURL(join(packageRoot, 'package.json')));
  const manifestPath = require.resolve(`${voicePackage}/package.json`);
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const binary = join(dirname(manifestPath), manifest.binary);
  assert.notEqual((await stat(binary)).mode & 0o111, 0, `${binary} is not executable`);
  return binary;
}

/** Stands in for the host program: links a package the workspace has installed. */
async function provide(installRoot, from, name) {
  const target = join(installRoot, 'node_modules', name);
  await mkdir(dirname(target), {recursive: true});
  await symlink(await realpath(join(repositoryRoot, from, 'node_modules', name)), target, 'dir');
}

async function checkPi(installRoot) {
  const packageRoot = join(installRoot, 'node_modules', SCOPE, 'amphionlive-pi');
  await provide(installRoot, 'harness/hosts/pi', '@earendil-works/pi-tui');
  await provide(installRoot, 'harness/hosts/pi', 'typebox');

  // Loading the extension must leave the sidecar and voice stack for /live start.
  const loaded = new Set();
  const packageUrl = pathToFileURL(await realpath(packageRoot)).href;
  registerHooks({
    load(url, context, nextLoad) {
      if (url.startsWith(packageUrl)) loaded.add(fileURLToPath(url));
      return nextLoad(url, context);
    },
  });
  const manifest = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'));
  const commands = new Map();
  const shortcuts = new Map();
  const events = new Map();
  const busEvents = new Map();
  for (const path of manifest.pi.extensions) {
    const extension = await import(pathToFileURL(join(packageRoot, path)).href);
    assert.equal(typeof extension.default, 'function');
    extension.default({
      registerCommand: (name, options) => commands.set(name, options),
      registerShortcut: (name, options) => shortcuts.set(name, options),
      registerEntryRenderer() {},
      registerTool() {},
      getCommands: () => [],
      appendEntry() {},
      on(name, handler) {
        events.set(name, handler);
        return () => events.delete(name);
      },
      events: {
        on(name, handler) {
          busEvents.set(name, handler);
          return () => busEvents.delete(name);
        },
        emit() {},
      },
    });
  }
  assert.ok(commands.has('live'));
  assert.ok(shortcuts.has('ctrl+shift+l'));
  assert.ok(events.has('session_shutdown'));
  assert.ok(busEvents.has('pi:confirmation:v1:requested'));
  assert.ok(busEvents.has('pi:confirmation:v1:cancelled'));
  assert.ok(loaded.size > 0, 'load hook saw nothing; the startup check is not measuring anything');
  const holdsSidecar = async path =>
    /class SidecarAudioEngine\b|\bSidecarAudioEngine = class\b/.test(await readFile(path, 'utf8'));
  const bundled = [];
  for (const path of await scripts(packageRoot)) if (await holdsSidecar(path)) bundled.push(await realpath(path));
  assert.ok(bundled.length > 0, 'No bundled module holds the sidecar engine; the check measures nothing');
  for (const path of loaded) {
    assert.ok(!bundled.includes(path), `Loading the Pi extension loaded the sidecar engine (${path})`);
  }
  return packageRoot;
}

async function checkDsh(installRoot) {
  // Installed under its bundle name: DSH profiles list bundles by package name.
  const packageRoot = join(installRoot, 'node_modules/amphionlive-dsh');
  // Peers that DSH resolves to its own copies, so the package must not install them.
  const manifest = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'));
  for (const name of ['@deepseek-ai/cordis', '@deepseek-ai/dsh-typert-protocol']) {
    assert.ok(manifest.peerDependencies?.[name], `amphionlive-dsh must take ${name} from DSH`);
    assert.ok(!existsSync(join(installRoot, 'node_modules', name)), `amphionlive-dsh installed ${name}`);
    await provide(installRoot, 'harness/hosts/dsh', name);
  }
  for (const path of [
    'cordis.patch.yml',
    'lib/client.js',
    'desktop/main.cjs',
    'assets/pet',
    'assets/icon.png',
    'locale/en.json',
    'locale/zh.json',
  ]) {
    assert.ok(existsSync(join(packageRoot, path)), `amphionlive-dsh is missing ${path}`);
  }
  const client = await readFile(join(packageRoot, 'lib/client.js'), 'utf8');
  assert.equal(/__ModuleLoader__\.load\(\{\s*id:\s*["']([^"']+)["']/.exec(client)?.[1], manifest.name);
  const plugin = await import(pathToFileURL(join(packageRoot, 'dist/index.js')).href);
  assert.equal(plugin.name, 'amphionlive-dsh');
  assert.equal(typeof plugin.apply, 'function');
  const require = createRequire(pathToFileURL(join(installRoot, 'package.json')));
  const petApi = await import(pathToFileURL(require.resolve('amphionlive-dsh/pet-api')).href);
  assert.ok(Object.keys(petApi).length > 0);
  return packageRoot;
}

async function checkClaude(installRoot) {
  const packageRoot = join(installRoot, 'node_modules', SCOPE, 'amphionlive-claude');
  const plugin = JSON.parse(await readFile(join(packageRoot, '.claude-plugin/plugin.json'), 'utf8'));
  const manifest = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(plugin.version, manifest.version);
  for (const [name, path] of Object.entries(manifest.bin ?? {})) {
    assert.ok(existsSync(join(packageRoot, path)), `bin ${name} points at a missing ${path}`);
  }
  assert.deepEqual(JSON.parse(await readFile(join(packageRoot, 'hooks/hooks.json'), 'utf8')).modules, [
    './register.tsx',
  ]);
  if (spawnSync('claude', ['--version']).status === 0) run('claude', ['plugin', 'validate', packageRoot]);
  else console.warn('Skipped claude plugin validate: no claude on PATH');

  // The host announces its socket first; HOME keeps it off the user's AmphionLive data.
  const home = join(installRoot, 'home');
  await mkdir(home);
  const host = spawn(process.execPath, [join(packageRoot, 'dist/host.js')], {
    env: {...process.env, HOME: home, AMPHIONLIVE_CLAUDE_SOCKET: join(installRoot, 'host.sock')},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  host.stderr.on('data', chunk => (stderr += chunk));
  try {
    const first = await new Promise((resolveLine, rejectLine) => {
      const timer = setTimeout(() => rejectLine(new Error(`host did not start:\n${stderr}`)), 20_000);
      createInterface({input: host.stdout}).once('line', line => {
        clearTimeout(timer);
        resolveLine(line);
      });
      host.once('exit', code => rejectLine(new Error(`host exited with ${code}:\n${stderr}`)));
    });
    assert.equal(JSON.parse(first).type, 'ready');
  } finally {
    host.kill('SIGTERM');
  }
  return packageRoot;
}

const temporaryRoot = await mkdtemp(join(tmpdir(), 'amphionlive-package-check-'));
let server;
try {
  const staged = join(temporaryRoot, 'staged');
  const manifests = await stage(staged, ['pi', 'dsh', 'claude', 'codex', 'voice']);
  assert.ok(
    manifests.some(manifest => manifest.name === voicePackage),
    `No ${voicePackage} was staged; run pnpm audio:package`
  );

  const records = new Map();
  const tarballs = join(temporaryRoot, 'tarballs');
  await mkdir(tarballs);
  for (const folder of await readdir(staged)) {
    const [packed] = JSON.parse(run(npm, ['pack', '--json', '--pack-destination', tarballs], join(staged, folder)));
    const data = await readFile(join(tarballs, packed.filename));
    const manifest = JSON.parse(await readFile(join(staged, folder, 'package.json'), 'utf8'));
    assert.equal(manifest.license, 'Apache-2.0');
    for (const file of ['LICENSE', 'NOTICE']) {
      assert.ok(packed.files.some(entry => entry.path === file), `${manifest.name} must ship ${file}`);
    }
    records.set(manifest.name, {
      manifest,
      id: `${records.size}.tgz`,
      data,
      integrity: `sha512-${createHash('sha512').update(data).digest('base64')}`,
      shasum: createHash('sha1').update(data).digest('hex'),
    });
  }
  server = await serveScope(records);
  const registry = `http://127.0.0.1:${server.address().port}/`;
  const version = manifests[0].version;

  const roots = {
    codex: await (async root => {
      await install(root, registry, {[`${SCOPE}/amphionlive-codex`]: version});
      const packageRoot = join(root, 'node_modules', SCOPE, 'amphionlive-codex');
      const plugin = JSON.parse(await readFile(join(packageRoot, '.codex-plugin/plugin.json'), 'utf8'));
      assert.equal(plugin.name, 'amphionlive-codex');
      assert.equal(existsSync(join(packageRoot, 'native')), false, 'Plugin must not contain a host CLI');
      assert.ok(existsSync(join(packageRoot, '.mcp.json')));
      assert.ok(existsSync(join(packageRoot, 'skills/live/SKILL.md')));
      assert.equal(
        existsSync(join(packageRoot, 'plugin.json')),
        false,
        'A root plugin.json makes Codex ignore the hooks in .codex-plugin/plugin.json'
      );
      await runAsync(process.execPath, [join(repositoryRoot,'scripts/codex-cli-host-smoke.mjs'),join(packageRoot,'dist/host.js')],root);
      return packageRoot;
    })(join(temporaryRoot, 'codex')),
    pi: await (async root => {
      await install(root, registry, {[`${SCOPE}/amphionlive-pi`]: version});
      return checkPi(root);
    })(join(temporaryRoot, 'pi')),
    dsh: await (async root => {
      await install(root, registry, {'amphionlive-dsh': `npm:${SCOPE}/amphionlive-dsh@${version}`});
      return checkDsh(root);
    })(join(temporaryRoot, 'dsh')),
    claude: await (async root => {
      await install(root, registry, {[`${SCOPE}/amphionlive-claude`]: version});
      return checkClaude(root);
    })(join(temporaryRoot, 'claude')),
  };

  for (const [id, packageRoot] of Object.entries(roots)) {
    for (const path of await scripts(packageRoot)) {
      assert.doesNotMatch(
        await readFile(path, 'utf8'),
        /(from|import\()\s*["']@amphionlive\//,
        `${id}: ${path} imports an unpublished workspace package`
      );
    }
  }

  // One sidecar check: each plugin resolves the same platform package.
  const binaries = await Promise.all(Object.values(roots).map(sidecarOf));
  const {SidecarAudioEngine} = await import(
    pathToFileURL(join(repositoryRoot, 'harness/audio-io/dist/index.js')).href
  );
  const audio = new SidecarAudioEngine(binaries[0]);
  try {
    assert.deepEqual(await audio.inspectLevels(), {microphonePeak: 0, speakerPeak: 0});
  } finally {
    await audio.close();
  }

  console.log(
    `Installed ${[...records.keys()].join(', ')} from a scoped registry; Pi, DSH, Claude Code and Codex load and share ${voicePackage}.`
  );
} finally {
  if (server) await new Promise(resolveClose => server.close(resolveClose));
  await rm(temporaryRoot, {recursive: true, force: true});
}
