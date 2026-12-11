// Captures the README's screenshots and the one-click setup animation from the browser client, in English and
// Chinese: docs/assets/{one-click-setup.gif,control-center.png,web-client.png} and the same names with .zh-CN.
//
//   node scripts/capture-readme-assets.mjs [--lang en|zh-CN|all] [--only shots|gif] [--out docs/assets]
//
// It runs harness/hosts/web/serve.mjs from this checkout with a throwaway HOME (/tmp/demo, the path the pictures
// show) and stand-in pi, claude, npm, codex, pnpm and ps on PATH, so nothing real is detected or installed, and no
// model server is needed. Needs a built checkout (pnpm build), Playwright with Chrome (or PLAYWRIGHT_MODULE pointing
// at a playwright package, CAPTURE_BROWSER_CHANNEL for another browser) and ffmpeg for the GIF. Playwright is not a
// dependency of this repository; install it anywhere and point PLAYWRIGHT_MODULE at it.
/* global document, window, localStorage -- the page.evaluate callbacks run in the browser */
import {execFileSync, spawn} from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const REPO = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const HOME = '/tmp/demo';
const MARKER = '.amphionlive-capture';
const BIN = join(HOME, '.demo-bin');
// The recording starts once the page has loaded and scrolled; this much of the video's start is cut.
const GIF_TRIM_S = 1.2;
const GIF_FPS = 14;

function option(name, fallback) {
  const at = process.argv.indexOf(name);
  return at > 0 && process.argv[at + 1] ? process.argv[at + 1] : fallback;
}

const languages = option('--lang', 'all') === 'all' ? ['en', 'zh-CN'] : [option('--lang')];
const only = option('--only', '');
const out = resolve(option('--out', join(REPO, 'docs', 'assets')));
if (!languages.every(lang => ['en', 'zh-CN'].includes(lang)))
  throw new Error('--lang must be en, zh-CN or all');

const STAND_INS = {
  pi: `#!/bin/sh
case "$1" in
  --version) echo "9.9.9" ;;
  list) echo "User packages:"
    if [ -f "$HOME/pi-installed" ]; then echo "  npm:@amphionteam/amphionlive-pi"; echo "    $HOME/pi-pkg"; fi ;;
  install) mkdir -p "$HOME/pi-pkg"; printf '{"name":"@amphionteam/amphionlive-pi","version":"0.1.0"}' > "$HOME/pi-pkg/package.json"
    touch "$HOME/pi-installed"; echo "Installed" ;;
esac
`,
  npm: `#!/bin/sh
if [ "$1" = "root" ]; then echo "$HOME/npm-global"; exit 0; fi
if [ "$1" = "view" ]; then echo "0.1.0"; exit 0; fi
if [ "$1" = "install" ]; then
  sleep 1
  dir="$HOME/npm-global/@amphionteam/amphionlive-claude"
  mkdir -p "$dir/.claude-plugin"; echo '{}' > "$dir/.claude-plugin/plugin.json"
  printf '{"name":"@amphionteam/amphionlive-claude","version":"0.1.0"}' > "$dir/package.json"
  echo "added 1 package"
fi
`,
  claude: `#!/bin/sh
[ "$1" = "--version" ] && echo "2.1.0 (Claude Code)"
`,
  codex: `#!/bin/sh
case "$1 $2" in
  "--version ") echo "codex-cli 0.169.1" ;;
  "plugin list") echo "PLUGIN  STATUS  VERSION  SOURCE" ;;
esac
`,
  pnpm: `#!/bin/sh
[ "$1" = "--version" ] && echo "9.15.0"
`,
  // A DSH running on this computer would show up in the pictures; the stand-in lists no processes of note.
  ps: `#!/bin/sh
echo "/bin/zsh"
`,
};

function removeHome() {
  if (!existsSync(HOME)) return;
  if (!existsSync(join(HOME, MARKER)))
    throw new Error(`${HOME} exists and was not made by this script; move it away first`);
  rmSync(HOME, {recursive: true, force: true});
}

function prepareHome() {
  removeHome();
  mkdirSync(BIN, {recursive: true});
  writeFileSync(join(HOME, MARKER), '');
  for (const [name, text] of Object.entries(STAND_INS)) {
    writeFileSync(join(BIN, name), text);
    chmodSync(join(BIN, name), 0o755);
  }
  mkdirSync(join(HOME, '.dsh/profiles/desktop'), {recursive: true});
  writeFileSync(
    join(HOME, '.dsh/profiles/desktop/package.json'),
    '{"name":"desktop","dependencies":{}}\n'
  );
  writeFileSync(join(HOME, '.zshrc'), '');
}

/** serve.mjs on a free port; resolves with its two links. */
function startServer() {
  const child = spawn(
    process.execPath,
    [join(REPO, 'harness/hosts/web/serve.mjs'), '--port', '0', '--no-open'],
    {
      cwd: HOME,
      env: {HOME, PATH: `${BIN}:/usr/bin:/bin`, SHELL: '/bin/zsh', LANG: 'en_US.UTF-8'},
    }
  );
  return new Promise((done, fail) => {
    let text = '';
    child.stdout.on('data', chunk => {
      text += chunk;
      const control = /(http:\/\/localhost:\d+\/app\/#control=\S+)/.exec(text)?.[1];
      const app = /(http:\/\/localhost:\d+\/app\/)\s/.exec(text)?.[1];
      if (control && app) done({child, control, app});
    });
    child.stderr.on('data', chunk => process.stderr.write(chunk));
    child.on('exit', code => fail(new Error(`serve.mjs exited with ${code}`)));
  });
}

async function loadPlaywright() {
  const specifier = process.env.PLAYWRIGHT_MODULE
    ? pathToFileURL(join(resolve(process.env.PLAYWRIGHT_MODULE), 'index.mjs')).href
    : 'playwright';
  try {
    return await import(specifier);
  } catch {
    throw new Error(
      'Playwright not found: install it outside this workspace and set PLAYWRIGHT_MODULE to its folder'
    );
  }
}

async function newPage(browser, lang, viewport, extra = {}) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 1,
    locale: lang === 'en' ? 'en-US' : 'zh-CN',
    ...extra,
  });
  // The page's own language switch keeps its choice here (harness/hosts/web/i18n.js).
  await context.addInitScript(value => localStorage.setItem('amphionlive.app.language', value), lang);
  return {context, page: await context.newPage()};
}

async function waitForControl(page) {
  await page.waitForSelector('.host-list .host[data-host="codex"]');
  await page.waitForSelector('.model-item .dot[data-state]');
  await page.waitForSelector('form.card');
  await page.waitForTimeout(400);
}

/** A visible pointer for the recording: a headless browser draws none. */
async function addPointer(page) {
  await page.evaluate(() => {
    const dot = document.createElement('div');
    dot.id = 'capture-pointer';
    Object.assign(dot.style, {
      position: 'fixed',
      left: '0',
      top: '0',
      width: '18px',
      height: '18px',
      borderRadius: '50%',
      background: 'rgba(60,60,60,.45)',
      border: '2px solid rgba(255,255,255,.9)',
      boxShadow: '0 1px 4px rgba(0,0,0,.35)',
      zIndex: '99999',
      pointerEvents: 'none',
      transform: 'translate(560px, 330px)',
      transition: 'transform 700ms ease-in-out',
    });
    document.body.append(dot);
  });
}

async function pointTo(page, x, y) {
  await page.evaluate(
    ([px, py]) => {
      document.getElementById('capture-pointer').style.transform =
        `translate(${px - 9}px, ${py - 9}px)`;
    },
    [x, y]
  );
  await page.waitForTimeout(900);
}

async function pointAt(page, locator) {
  const box = await locator.boundingBox();
  await pointTo(page, box.x + box.width / 2, box.y + box.height / 2);
}

const suffix = (lang, ext) => (lang === 'en' ? `.${ext}` : `.${lang}.${ext}`);

async function shots(browser, lang) {
  prepareHome();
  const server = await startServer();
  try {
    const control = await newPage(browser, lang, {width: 1280, height: 860});
    await control.page.goto(server.control);
    await waitForControl(control.page);
    await control.page.screenshot({
      path: join(out, `control-center${suffix(lang, 'png')}`),
      fullPage: true,
    });
    await control.context.close();
    // The browser client's start screen; no model server runs, so it reports maintenance.
    const web = await newPage(browser, lang, {width: 1280, height: 860});
    await web.page.goto(server.app);
    await web.page.waitForSelector('#view-ready:not([hidden])');
    await web.page.waitForFunction(
      () => !/…$/.test(document.getElementById('statusText').textContent)
    );
    await web.page.waitForTimeout(500);
    await web.page.screenshot({path: join(out, `web-client${suffix(lang, 'png')}`)});
    await web.context.close();
  } finally {
    server.child.kill();
  }
}

async function animation(browser, lang, videos) {
  prepareHome();
  const server = await startServer();
  const dir = join(videos, lang);
  try {
    const {context, page} = await newPage(
      browser,
      lang,
      {width: 800, height: 512},
      {recordVideo: {dir, size: {width: 800, height: 512}}}
    );
    await page.goto(server.control);
    await waitForControl(page);
    await addPointer(page);
    await page.evaluate(() => {
      const list = document.querySelector('.host-list');
      window.scrollTo(0, list.getBoundingClientRect().top + window.scrollY - 12);
    });
    await page.waitForTimeout(1200);
    const claude = page.locator('.host[data-host="claude"] .host-action');
    await pointAt(page, claude);
    await claude.click();
    const ok = page.locator('#sheetOk');
    await ok.waitFor({state: 'visible'});
    await page.waitForTimeout(1800);
    await pointAt(page, ok);
    await ok.click();
    await page.waitForSelector('.host[data-host="claude"] .badge[data-state="active"]', {
      timeout: 20000,
    });
    await pointTo(page, 400, 400);
    await page.waitForTimeout(2600);
    await context.close();
  } finally {
    server.child.kill();
  }
  const video = join(
    dir,
    readdirSync(dir).find(name => name.endsWith('.webm'))
  );
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-ss',
    String(GIF_TRIM_S),
    '-i',
    video,
    '-vf',
    `fps=${GIF_FPS},split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];` +
      '[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle',
    join(out, `one-click-setup${suffix(lang, 'gif')}`),
  ]);
}

const {chromium} = await loadPlaywright();
const browser = await chromium.launch({channel: process.env.CAPTURE_BROWSER_CHANNEL ?? 'chrome'});
const videos = mkdtempSync(join(tmpdir(), 'amphionlive-capture-'));
try {
  mkdirSync(out, {recursive: true});
  for (const lang of languages) {
    if (only !== 'gif') await shots(browser, lang);
    if (only !== 'shots') await animation(browser, lang, videos);
    console.log(`captured ${lang} into ${out}`);
  }
} finally {
  await browser.close();
  rmSync(videos, {recursive: true, force: true});
  removeHome();
}
