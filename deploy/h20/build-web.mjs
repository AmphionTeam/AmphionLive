#!/usr/bin/env node
/*
 * Builds the online web release (H20, live.amphiondev.com) from this checkout: the shared browser client
 * (harness/hosts/web, as on main) with the online layer (deploy/h20/web) on top, and the static files nginx serves
 * beside it. Nothing here runs on H20; copying the folder there and switching nginx is in README.md.
 *
 *   node deploy/h20/build-web.mjs <out-dir>
 *
 * <out-dir>/
 *   index.html                    the shared page, loading h20.js just before app.js, and the admin stylesheets
 *   (the shared client)           minus what only runs on a computer (serve.mjs, control.mjs, mock_server.mjs, ...)
 *   h20.js, h20-icons.js          the online layer: account workspaces, demo_workspace, the admin icons
 *   admin*.js, calls.js, theme.js, admin*.css     the online admin console
 *   device/, prompt-lab/, api-guide.*, api-usage.md, realtime_client.py    online pages
 *   workspaces-catalog.json       /demo/workspaces: the online catalog, live, with the shared titles and descriptions
 *   service-calls-scenarios.json  /demo/service-calls: demos/service-calls/scenarios.json
 *   prompt-template.json          /demo/prompt-template: the serving prompt files (the H20 model's V5.1 contract)
 *   BUILD.json                    the commit it was built from
 */
import {execFileSync} from 'node:child_process';
import {cp, mkdir, readFile, readdir, stat, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {servingPrompts} from '../../harness/hosts/web/serving-prompts.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SHARED = join(REPO, 'harness/hosts/web');
const LAYER = join(REPO, 'deploy/h20/web');
// Only for a page served on someone's own computer, or for development.
const LOCAL_ONLY = new Set(['serve.mjs', 'control.mjs', 'local-agents.mjs', 'mock_server.mjs', 'bundled-workspaces.mjs', 'serving-prompts.mjs',
  'package.json', 'node_modules', 'orb-lab.html', 'orb-lab.css', 'orb-lab.js']);
// Demos whose online copy (workspace_service.py's templates) is not the repo's yet: their description stays the online
// one, which matches the game it serves. None since 2026-12-03, when Robot Yard online became the repo's chase game.
const ONLINE_ABOUT = new Set([]);
const CONTRACT = 'frontend_contract_v5_1.json'; // DUPLEX_MODEL_CONTRACT_FILE on H20

const out = process.argv[2];
if (!out) {
  console.error('usage: node deploy/h20/build-web.mjs <out-dir>');
  process.exit(2);
}
const target = resolve(out);
if ((await readdir(target).catch(() => [])).length) {
  console.error(`${target} is not empty: build into a new folder`);
  process.exit(2);
}
await mkdir(target, {recursive: true});

// 1. The shared client, then the online layer over it.
for (const name of await readdir(SHARED)) {
  if (!LOCAL_ONLY.has(name)) await cp(join(SHARED, name), join(target, name), {recursive: true});
}
await cp(LAYER, target, {recursive: true});

// 2. index.html: the layer before app.js (it configures workspaces before the client loads them), and the console's styles.
const page = join(target, 'index.html');
let html = await readFile(page, 'utf8');
const app = '<script type="module" src="app.js"></script>';
const shell = '<link rel="stylesheet" href="shell.css">';
if (!html.includes(app) || !html.includes(shell)) throw new Error('index.html changed: the layer has nowhere to go');
html = html.replace(app, `<script type="module" src="h20.js"></script>\n  ${app}`)
  .replace(shell, `${shell}\n  <link rel="stylesheet" href="admin.css">\n  <link rel="stylesheet" href="admin-pages.css">`);
await writeFile(page, html);

// 3. The service worker: its own cache name, so phones holding the old client take this one.
const worker = join(target, 'sw.js');
const sw = await readFile(worker, 'utf8');
const cache = /const CACHE = '([^']+)';/.exec(sw);
if (!cache) throw new Error('sw.js changed: no CACHE');
await writeFile(worker, sw.replace(cache[0], `const CACHE = '${cache[1]}-h20';`));

// 4. /demo/workspaces: the online catalog (its blurbs, thumbnails, prompts), with each demo's titles and
// descriptions from demos/workspaces/workspaces.json; every account has its own copy, so scenes are picked on
// their own (read_only) and followed live.
const online = JSON.parse(await readFile(join(REPO, 'deploy/h20/workspaces-catalog.online.json'), 'utf8'));
const shared = JSON.parse(await readFile(join(REPO, 'demos/workspaces/workspaces.json'), 'utf8'));
const byName = new Map(shared.map(entry => [entry.name, entry]));
const catalog = {...online, read_only: true, workspaces: await Promise.all(online.workspaces.map(async workspace => {
  const entry = ONLINE_ABOUT.has(workspace.name) ? {titles: byName.get(workspace.name)?.titles} : byName.get(workspace.name);
  // Signed-out guide readers use the shipped game's tool definitions. Signed-in calls load the account's working copy.
  const tools = workspace.kind === 'game'
    ? JSON.parse(await readFile(join(REPO, 'demos/workspaces', workspace.name, 'tools.json'), 'utf8')) : workspace.tools;
  return {...workspace, tools, ...(entry?.titles ? {titles: entry.titles} : {}), ...(entry?.about ? {about: entry.about} : {}),
    ...(entry?.tagline ? {tagline: entry.tagline} : {}), live: true};
}))};
await writeFile(join(target, 'workspaces-catalog.json'), `${JSON.stringify(catalog)}\n`);

// 5. /demo/service-calls and /demo/prompt-template.
// The hosted worker adds a first-speaker instruction to the original store prompts. Publish it
// explicitly so the catalog, the model and a client's copied session.start all use the same text.
const stores = JSON.parse(await readFile(join(REPO, 'demos/service-calls/scenarios.json'), 'utf8'));
for (const store of stores.stores) {
  if (store.kind !== 'order') continue;
  const greeting = {en: 'Greet the user first.', zh: '请先向用户打招呼。'}[store.lang];
  if (greeting && !store.instructions.trimEnd().endsWith(greeting)) store.instructions = store.instructions.trimEnd() + '\n\n' + greeting;
}
await writeFile(join(target, 'service-calls-scenarios.json'), JSON.stringify(stores) + '\n');
const prompts = await servingPrompts(CONTRACT);
if (!prompts) throw new Error('model_serving/config is missing');
await writeFile(join(target, 'prompt-template.json'), `${JSON.stringify(prompts)}\n`);

// 6. Where it came from.
const git = (...args) => execFileSync('git', args, {cwd: REPO, encoding: 'utf8'}).trim();
const build = {commit: git('rev-parse', 'HEAD'), branch: git('rev-parse', '--abbrev-ref', 'HEAD'),
  dirty: git('status', '--porcelain').length > 0, built: new Date().toISOString(), contract: CONTRACT};
await writeFile(join(target, 'BUILD.json'), `${JSON.stringify(build, null, 2)}\n`);

let files = 0;
const count = async dir => {
  for (const name of await readdir(dir)) {
    const path = join(dir, name);
    if ((await stat(path)).isDirectory()) await count(path);
    else files++;
  }
};
await count(target);
console.log(`built ${target}: ${files} files from ${build.commit.slice(0, 7)}${build.dirty ? ' (uncommitted changes)' : ''}`);
