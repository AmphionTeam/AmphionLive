// Stages the packages AmphionLive publishes to GitHub Packages, one folder each, ready
// for `npm publish`: the four plugins (Pi, DSH, Claude Code, Codex) with the shared
// workspace code bundled in, and the audio sidecar's platform packages they share.
//
//   node scripts/stage-release.mjs [--out <dir>] [--only pi,dsh,claude,codex,voice]
//
// Run after `pnpm build`; a platform package is staged only when its binary is in
// harness/audio-io/npm/<platform>/bin (see `pnpm audio:package`).
import assert from 'node:assert/strict';
import {existsSync, readdirSync} from 'node:fs';
import {cp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {builtinModules} from 'node:module';
import {basename, dirname, join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

export const SCOPE = '@amphionteam';
export const REGISTRY = 'https://npm.pkg.github.com';
const REPOSITORY = 'git+https://github.com/AmphionTeam/AmphionLive.git';

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));

/**
 * What each plugin package is made of. `entries` are the adapter's built dist/
 * modules that become the package's own; `copy` maps package paths to sources in
 * the adapter folder; `provided` names imports the host program supplies.
 */
export const PLUGINS = {
  codex: {
    dir: 'harness/hosts/codex-cli',
    name: `${SCOPE}/amphionlive-codex`,
    description: 'AmphionLive voice plugin for the official Codex CLI',
    entries: ['src/install.js', 'src/host.js', 'src/hook.js'],
    // No plugin.json at the root: Codex then reads it instead of .codex-plugin/plugin.json
    // and finds none of the hooks.
    copy: {
      'doctor.mjs': 'doctor.mjs',
      '.codex-plugin/plugin.json': 'plugin/.codex-plugin/plugin.json',
      '.mcp.json': 'plugin/.mcp.json',
      '.agents/plugins/marketplace.json': 'plugin/.agents/plugins/marketplace.json',
      hooks: 'plugin/hooks',
      skills: 'plugin/skills',
      'README.md': 'README.md',
    },
    provided: [],
    fields: ['bin'],
  },
  pi: {
    dir: 'harness/hosts/pi',
    name: `${SCOPE}/amphionlive-pi`,
    description: 'AmphionLive voice sessions for the Pi coding agent',
    entries: ['index.js'],
    copy: {},
    provided: ['@earendil-works/pi-coding-agent', '@earendil-works/pi-tui', 'typebox'],
    fields: ['pi', 'exports', 'main', 'types'],
  },
  dsh: {
    dir: 'harness/hosts/dsh',
    name: `${SCOPE}/amphionlive-dsh`,
    description:
      'Voice for DSH: a desktop pet and a voice window that talk with the coding agent in your conversation',
    entries: ['index.js', 'pet-api.js', 'dsh-pet-link.js', 'pet-adapter-example.js'],
    copy: {
      lib: 'lib',
      assets: 'assets',
      desktop: 'desktop',
      'cordis.patch.yml': 'cordis.patch.yml',
      locale: 'locale',
      'README.md': 'README.md',
    },
    provided: [],
    fields: ['dsh', 'exports', 'main', 'types'],
  },
  claude: {
    dir: 'harness/hosts/claude-code',
    name: `${SCOPE}/amphionlive-claude`,
    description: 'AmphionLive voice sessions for Claude Code',
    // Built beside the mod's protocol file, so the host is dist/src/host.js in the checkout.
    entries: ['src/host.js'],
    // The package root is the Claude Code plugin; its mod finds the host in dist/. The whole
    // hooks folder ships, so a module the mod imports cannot be left out.
    copy: {
      '.claude-plugin/plugin.json': 'plugin/.claude-plugin/plugin.json',
      hooks: 'plugin/hooks',
      'types/index.d.ts': 'plugin/types/index.d.ts',
      'README.md': 'README.md',
    },
    provided: [],
    fields: ['bin'],
  },
};

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

async function writeJson(path, value) {
  await mkdir(dirname(path), {recursive: true});
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

async function writeReleaseManifest(target, manifest) {
  for (const file of ['LICENSE', 'NOTICE']) {
    await cp(join(repositoryRoot, file), join(target, file));
    manifest.files.push(file);
  }
  await writeJson(join(target, 'package.json'), manifest);
}

const packageOf = specifier =>
  specifier.startsWith('@')
    ? specifier.split('/').slice(0, 2).join('/')
    : specifier.split('/')[0];

const isBuiltin = specifier =>
  specifier.startsWith('node:') || builtinModules.includes(packageOf(specifier));

/** The folders that hold workspace packages, one package per subfolder; the platform packages sit deeper. */
const WORKSPACE_DIRS = ['harness', 'harness/hosts', 'harness/provider'];

/** Every workspace package by name. */
async function workspace() {
  const packages = new Map();
  for (const dir of WORKSPACE_DIRS) for (const entry of readdirSync(join(repositoryRoot, dir), {withFileTypes: true})) {
    const root = join(repositoryRoot, dir, entry.name);
    if (!entry.isDirectory() || !existsSync(join(root, 'package.json'))) continue;
    const manifest = await readJson(join(root, 'package.json'));
    packages.set(manifest.name, {manifest, root});
  }
  return packages;
}

/** The fields a published manifest shares, whatever the package. */
function common(name, version, description, directory) {
  return {
    name,
    version,
    description,
    repository: {type: 'git', url: REPOSITORY, directory},
    publishConfig: {registry: REGISTRY},
  };
}

/** Where a type declaration and the ones it imports are free of workspace packages. */
async function declarations(dist, entry, packages) {
  const files = new Set();
  const pending = [entry];
  while (pending.length) {
    const file = pending.pop();
    if (files.has(file)) continue;
    files.add(file);
    const text = await readFile(join(dist, file), 'utf8');
    for (const [, specifier] of text.matchAll(/from '([^']+)'/g)) {
      if (packages.has(packageOf(specifier))) return undefined;
      if (specifier.startsWith('.')) {
        pending.push(join(dirname(file), specifier.replace(/\.js$/, '.d.ts')));
      }
    }
  }
  return [...files];
}

/** Bundles a plugin and writes its package into `out`; returns its manifest. */
export async function stagePlugin(id, out) {
  const plugin = PLUGINS[id];
  const packages = await workspace();
  const sourceRoot = join(repositoryRoot, plugin.dir);
  const source = await readJson(join(sourceRoot, 'package.json'));
  const dist = join(sourceRoot, 'dist');
  const target = join(out, id);
  await rm(target, {recursive: true, force: true});

  for (const entry of plugin.entries) {
    assert.ok(existsSync(join(dist, entry)), `Missing ${plugin.dir}/dist/${entry}; run pnpm build`);
  }
  const result = await build({
    entryPoints: plugin.entries.map(entry => join(dist, entry)),
    outdir: join(target, 'dist'),
    // Flat chunks: modules resolve siblings such as ../desktop/ from their own URL.
    chunkNames: '[name]-[hash]',
    bundle: true,
    splitting: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    metafile: true,
    logLevel: 'warning',
    plugins: [
      {
        // Only the workspace is bundled; everything else stays a dependency.
        name: 'workspace-only',
        setup(context) {
          context.onResolve({filter: /^[^./]/}, args =>
            packages.has(packageOf(args.path)) ? undefined : {path: args.path, external: true}
          );
        },
      },
    ],
  });

  const external = new Set();
  for (const output of Object.values(result.metafile.outputs)) {
    for (const imported of output.imports) {
      if (imported.external && !isBuiltin(imported.path)) external.add(packageOf(imported.path));
    }
  }
  const bundled = Object.keys(result.metafile.inputs).map(input => resolve(input));
  const sources = [source, ...[...packages.values()].map(entry => entry.manifest)];
  const dependencies = {};
  for (const [name, range] of Object.entries(source.dependencies ?? {})) {
    if (!range.startsWith('workspace:')) dependencies[name] = range;
  }
  for (const name of [...external].sort()) {
    if (plugin.provided.includes(name) || source.peerDependencies?.[name]) continue;
    const range = sources.map(manifest => manifest.dependencies?.[name]).find(Boolean);
    assert.ok(range, `${plugin.dir} bundles an import of ${name}, which no workspace package depends on`);
    dependencies[name] ??= range;
  }

  const manifest = {
    ...common(plugin.name, source.version, plugin.description, plugin.dir),
    license: source.license,
    type: 'module',
    engines: source.engines,
  };
  const audio = packages.get('@amphionlive/audio-io');
  if (bundled.some(input => input.startsWith(audio.root))) {
    // The sidecar binary each platform resolves at run time; see findAudioEngineBinary.
    manifest.optionalDependencies = Object.fromEntries(
      Object.keys(audio.manifest.optionalDependencies).map(name => [name, source.version])
    );
  }
  if (Object.keys(dependencies).length) manifest.dependencies = dependencies;
  if (source.peerDependencies) manifest.peerDependencies = source.peerDependencies;

  for (const field of plugin.fields) {
    if (source[field] !== undefined) manifest[field] = structuredClone(source[field]);
  }
  // esbuild writes every entry flat into dist/, whatever its depth in the checkout.
  if (manifest.bin) {
    manifest.bin = Object.fromEntries(
      Object.entries(manifest.bin).map(([name, path]) => [name, `./dist/${basename(path)}`])
    );
  }
  // Ship type declarations only where they stand alone without the workspace.
  const typed = async path => {
    const files = path && (await declarations(dist, relative('./dist', path), packages));
    for (const file of files ?? []) await cp(join(dist, file), join(target, 'dist', file));
    return files !== undefined;
  };
  if (!(await typed(manifest.types))) delete manifest.types;
  for (const conditions of Object.values(manifest.exports ?? {})) {
    if (typeof conditions === 'object' && !(await typed(conditions.types))) delete conditions.types;
  }

  for (const [path, from] of Object.entries(plugin.copy)) {
    await mkdir(dirname(join(target, path)), {recursive: true});
    await cp(join(sourceRoot, from), join(target, path), {recursive: true});
  }
  if (id === 'dsh') {
    // DSH loads the web client by the id it registers, which must be the published package name.
    const client = join(target, 'lib/client.js');
    const text = await readFile(client, 'utf8');
    const registered = `\tid: ${JSON.stringify(source.name)},`;
    assert.ok(text.includes(registered), `${plugin.dir}/lib/client.js does not register ${source.name}`);
    await writeFile(client, text.replace(registered, `\tid: ${JSON.stringify(plugin.name)},`));
  }
  if (id === 'claude') {
    const pluginManifest = join(target, '.claude-plugin/plugin.json');
    await writeJson(pluginManifest, {...(await readJson(pluginManifest)), version: source.version});
  }
  if (id === 'codex') {
    const pluginManifest = join(target, '.codex-plugin/plugin.json');
    await writeJson(pluginManifest, {...(await readJson(pluginManifest)), version: source.version});
  }
  manifest.files = [
    'dist',
    ...new Set(Object.keys(plugin.copy).map(path => path.split('/')[0])),
  ].filter(path => path !== 'README.md');
  await writeReleaseManifest(target, manifest);
  return manifest;
}

/** Writes each platform package whose binary has been staged; returns their manifests. */
export async function stageVoice(out) {
  const platforms = join(repositoryRoot, 'harness/audio-io/npm');
  const staged = [];
  for (const entry of readdirSync(platforms, {withFileTypes: true})) {
    if (!entry.isDirectory()) continue;
    const root = join(platforms, entry.name);
    const source = await readJson(join(root, 'package.json'));
    if (!existsSync(join(root, source.binary))) {
      console.warn(`Skipped ${source.name}: no ${source.binary} (run pnpm audio:package on ${entry.name})`);
      continue;
    }
    const target = join(out, `voice-${entry.name}`);
    await rm(target, {recursive: true, force: true});
    await cp(join(root, 'bin'), join(target, 'bin'), {recursive: true});
    const {name, version, description, license, os, cpu, files, binary, bin} = source;
    const manifest = {
      ...common(name, version, description, relative(repositoryRoot, root)),
      license,
      os,
      cpu,
      files,
      binary,
      bin,
    };
    await writeReleaseManifest(target, manifest);
    staged.push(manifest);
  }
  return staged;
}

/** Stages the chosen packages into `out` and checks they publish one version. */
export async function stage(out, only = [...Object.keys(PLUGINS), 'voice']) {
  const manifests = [];
  for (const id of only) {
    if (id === 'voice') manifests.push(...(await stageVoice(out)));
    else {
      assert.ok(PLUGINS[id], `Unknown package ${id}; expected ${Object.keys(PLUGINS).join(', ')} or voice`);
      manifests.push(await stagePlugin(id, out));
    }
  }
  const versions = new Set(manifests.map(manifest => manifest.version));
  assert.ok(versions.size <= 1, `Published packages must share one version: ${[...versions].join(', ')}`);
  return manifests;
}

function readArgument(name) {
  const index = process.argv.indexOf(name);
  if (index === -1) return undefined;
  assert.ok(process.argv[index + 1], `${name} requires a value`);
  return process.argv[index + 1];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = resolve(readArgument('--out') ?? join(repositoryRoot, 'node_modules/.cache/amphionlive-release'));
  const only = readArgument('--only')?.split(',');
  for (const manifest of await stage(out, only)) {
    console.log(`Staged ${manifest.name}@${manifest.version}`);
  }
  console.log(`Packages are in ${out}`);
}
