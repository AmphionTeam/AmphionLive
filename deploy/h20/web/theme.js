/*
 * 界面模板 (themes/README.md): which theme the page wears, and the hooks themes use.
 *
 * theme-boot.js already set <html data-theme> and the theme's stylesheet before the first paint, from this tab's
 * preview or the cached default. ThemeController then reads themes/manifest.json and the server's default
 * (GET /auth/methods -> ui_theme, set in 管理控制台 → 界面模板), corrects the theme if needed and refreshes the cache.
 *
 * Hooks for themes (no theme edits shared files):
 *   <html data-theme="<id>" data-theme-source="preview|server|cache|builtin" [data-theme-dark="true"]>
 *   <main class="app" data-view="<view>">                       (app.js, the screen on show)
 *   #view-talking: --level-user / --level-bot / --level (0..1, live loudness, LevelMeter.write)
 *                  data-call-state="connecting|listening|speaking|muted|paused|ended"  data-speaker="bot|user|none"
 *   svg[data-ring-bars]: bars around a circle, built once by buildRings() (see README for the attributes)
 *   document events: livecode:theme {id, previous, source, dark}, livecode:view {view}, livecode:call {state, speaker}
 *   themes/<id>/theme.js (optional, listed in the manifest): activate(ctx) / deactivate()
 */
export const THEME_DEFAULT = 'wave';
export const THEME_ASSET_VERSION = 'themes-5'; // keep in step with theme-boot.js and sw.js
export const THEME_ID = /^[a-z][a-z0-9-]{0,31}$/;
export const STORAGE = {preview: 'livecode.theme.preview', cache: 'livecode.theme.default', known: 'livecode.theme.known'};
const FILE = /^themes\/([a-z][a-z0-9-]{0,31})\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}\/){0,2}[A-Za-z0-9._-]{1,64}$/;  // files may sit in up to two sub-folders (themes/studio/scenes/x.svg)

/** manifest.json -> {themes:[{id, name, description, thumbnail, dark, files}], problems:[text]}; same rules as global_settings.py. */
export function validateManifest(data) {
  const problems = [];
  const themes = [];
  const seen = new Set();
  const entries = data && Array.isArray(data.themes) ? data.themes : null;
  if (!entries) return {themes, problems: ['themes_missing']};
  entries.forEach((entry, index) => {
    const id = entry && typeof entry.id === 'string' && THEME_ID.test(entry.id) ? entry.id : null;
    const where = id ?? `#${index}`;
    if (!id) return problems.push(`${where}: bad_id`);
    if (seen.has(id)) return problems.push(`${where}: duplicate_id`);
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    if (!name || entry.name.length > 20) return problems.push(`${where}: bad_name`);
    const own = path => typeof path === 'string' && !path.includes('..') && FILE.exec(path)?.[1] === id;
    if (!Array.isArray(entry.files) || !entry.files.every(own) || !entry.files.includes(`themes/${id}/theme.css`))
      return problems.push(`${where}: bad_files`);
    if (entry.thumbnail != null && !own(entry.thumbnail)) return problems.push(`${where}: bad_thumbnail`);
    seen.add(id);
    themes.push({id, name, description: typeof entry.description === 'string' ? entry.description : '',
      thumbnail: entry.thumbnail ?? null, dark: entry.dark === true, files: [...entry.files]});
  });
  return {themes, problems};
}

/** GET themes/manifest.json (fresh, never the HTTP cache's copy) -> validateManifest's result; throws when unreadable. */
export async function loadThemeManifest(fetchImpl = globalThis.fetch, base = undefined) {
  const url = base ? new URL('themes/manifest.json', base) : 'themes/manifest.json';
  const response = await fetchImpl(url, {cache: 'no-cache', credentials: 'same-origin'});
  if (!response.ok) throw Object.assign(new Error(`模板清单读取失败（${response.status}）`), {status: response.status});
  return validateManifest(await response.json());
}

/**
 * Which theme to wear: a valid preview of a listed theme, else the server's default when listed, else the cached
 * default when listed, else 声波. Without a manifest (unreadable) ids are trusted as they are.
 * -> {id, source, droppedPreview}
 */
export function resolveTheme({preview, server, cached, ids}) {
  const listed = id => typeof id === 'string' && THEME_ID.test(id) && (!ids || ids.has(id));
  if (preview && listed(preview)) return {id: preview, source: 'preview', droppedPreview: false};
  const droppedPreview = Boolean(preview);
  if (listed(server)) return {id: server, source: 'server', droppedPreview};
  if (listed(cached)) return {id: cached, source: 'cache', droppedPreview};
  return {id: THEME_DEFAULT, source: 'builtin', droppedPreview};
}

function storage(name) {
  try {
    return globalThis[name] ?? null;
  } catch {
    return null;
  }
}
function read(store, key) {
  try { return store?.getItem(key) ?? null; } catch { return null; }
}
function write(store, key, value) {
  try {
    if (value === null) store?.removeItem(key);
    else store?.setItem(key, value);
  } catch { /* blocked storage: only this page load wears the theme */ }
}

export function emit(name, detail) {
  document.dispatchEvent(new CustomEvent(`livecode:${name}`, {detail}));
}

export class ThemeController {
  /**
   * onChange(state): after every change, state = {id, source, previewing, theme (manifest entry or undefined),
   * themes, notice (text to show once, or '')}.
   */
  constructor({root = document.documentElement, fetchImpl = globalThis.fetch, importer = path => import(path), onChange} = {}) {
    this.root = root;
    this.fetchImpl = fetchImpl;
    this.importer = importer;
    this.onChange = onChange ?? (() => undefined);
    this.local = storage('localStorage');
    this.session = storage('sessionStorage');
    this.themes = null;   // [] once the manifest is read; null while unknown or unreadable
    this.server = undefined;
    this.id = root.dataset.theme || THEME_DEFAULT;
    this.source = root.dataset.themeSource || 'builtin';
    this.module = undefined;
    this.moduleId = undefined;
    this.offs = [];
    this.generation = 0;
  }

  get preview() {
    const id = read(this.session, STORAGE.preview);
    return id && THEME_ID.test(id) ? id : null;
  }

  get cached() {
    try {
      const value = JSON.parse(read(this.local, STORAGE.cache) || 'null');
      return value && typeof value.id === 'string' && THEME_ID.test(value.id) ? value.id : null;
    } catch {
      return null;
    }
  }

  entry(id = this.id) {
    return this.themes?.find(t => t.id === id);
  }

  /** Reads the manifest; the server default arrives separately (setServerDefault). */
  async start() {
    try {
      const {themes} = await loadThemeManifest(this.fetchImpl);
      this.themes = themes;
      write(this.local, STORAGE.known, JSON.stringify(themes.map(t => t.id)));
    } catch {
      this.themes = null;   // keep what theme-boot.js chose; nothing to check ids against
    }
    return this.settle();
  }

  /** GET /auth/methods answered: its ui_theme (undefined when the gateway does not say). */
  setServerDefault(id) {
    if (typeof id !== 'string' || !THEME_ID.test(id)) return this.settle();
    this.server = id;
    return this.settle();
  }

  /** Leave the preview: this tab goes back to the default and the address loses ?theme=. */
  exitPreview() {
    write(this.session, STORAGE.preview, null);
    try {
      const url = new URL(location.href);
      if (url.searchParams.has('theme')) {
        url.searchParams.delete('theme');
        history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`);
      }
    } catch { /* no address to tidy */ }
    return this.settle();
  }

  async settle() {
    const ids = this.themes ? new Set(this.themes.map(t => t.id)) : null;
    const preview = this.preview;
    const choice = resolveTheme({preview, server: this.server, cached: this.cached, ids});
    let notice = '';
    if (choice.droppedPreview) {
      write(this.session, STORAGE.preview, null);
      notice = `没有找到界面模板「${preview}」，已改用默认模板。`;
    }
    // the cache follows the server's word only: a preview never becomes this browser's default
    if (this.server) {
      const id = ids && !ids.has(this.server) ? THEME_DEFAULT : this.server;
      write(this.local, STORAGE.cache, JSON.stringify({id, dark: this.entry(id)?.dark === true}));
    }
    await this.apply(choice.id, choice.source);
    this.onChange({id: this.id, source: this.source, previewing: this.source === 'preview', theme: this.entry(),
      themes: this.themes ?? [], notice});
    return this.id;
  }

  /** Wear theme `id`: its stylesheet first (loaded before data-theme flips, so nothing shows half-styled), then its JS. */
  async apply(id, source) {
    const generation = ++this.generation;
    const previous = this.id;
    if (id !== this.root.dataset.theme || !document.getElementById('themeCss')) await this.swapStylesheet(id);
    if (generation !== this.generation) return;
    this.id = id;
    this.source = source;
    this.root.dataset.theme = id;
    this.root.dataset.themeSource = source;
    const dark = this.entry(id)?.dark ?? (this.root.dataset.themeDark === 'true' && previous === id);
    if (dark) this.root.dataset.themeDark = 'true';
    else delete this.root.dataset.themeDark;
    this.syncMetaColor();
    await this.loadModule(id);
    if (previous !== id) emit('theme', {id, previous, source, dark: Boolean(dark)});
  }

  swapStylesheet(id) {
    const old = document.getElementById('themeCss');
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = `themes/${id}/theme.css?v=${THEME_ASSET_VERSION}`;
    return new Promise(resolve => {
      const done = () => {
        old?.remove();
        link.id = 'themeCss';
        resolve();
      };
      link.addEventListener('load', done, {once: true});
      link.addEventListener('error', done, {once: true});   // a missing file: the shared look, nothing breaks
      (old ?? document.head.lastElementChild).after(link);
    });
  }

  /** The browser chrome colour follows the theme's page background. */
  syncMetaColor() {
    const meta = document.querySelector('meta[name="theme-color"]');
    const bg = getComputedStyle(this.root).getPropertyValue('--bg').trim();
    if (meta && bg) meta.setAttribute('content', bg);
  }

  async loadModule(id) {
    if (this.moduleId === id) return;
    this.deactivateModule();
    const entry = this.entry(id);
    if (!entry?.files.includes(`themes/${id}/theme.js`)) return;
    try {
      const module = await this.importer(`./themes/${id}/theme.js?v=${THEME_ASSET_VERSION}`);
      if (this.id !== id) return;
      this.module = module;
      this.moduleId = id;
      module.activate?.(this.context(id));
    } catch {
      this.module = undefined;   // the theme's CSS still applies; its extra behaviour is simply absent
    }
  }

  deactivateModule() {
    try {
      this.module?.deactivate?.();
    } catch { /* a theme's teardown must not break switching */ }
    for (const off of this.offs.splice(0)) off();
    this.module = undefined;
    this.moduleId = undefined;
  }

  context(id) {
    return {
      id,
      root: this.root,
      on: (name, handler) => {
        const listener = event => handler(event.detail);
        document.addEventListener(`livecode:${name}`, listener);
        const off = () => document.removeEventListener(`livecode:${name}`, listener);
        this.offs.push(off);
        return off;
      },
      level: () => levels.snapshot(),
      reducedMotion: () => matchMedia('(prefers-reduced-motion: reduce)').matches,
    };
  }
}

/**
 * Live loudness for themes: the same readings the waveforms get (RMS, ~20 a second), eased so a sphere or ring can
 * follow them without flicker. write(el) sets --level-user, --level-bot and --level (the louder) on el, 0..1.
 */
export class LevelMeter {
  constructor({gain = 2.6, decay = 0.86} = {}) {
    this.gain = gain;
    this.decay = decay;
    this.target = {user: 0, bot: 0};
    this.value = {user: 0, bot: 0};
    this.written = '';
  }

  push(who, rms) {
    this.target[who] = Math.min(1, Math.sqrt(Math.max(0, Number(rms) || 0)) * this.gain);
  }

  reset() {
    this.target = {user: 0, bot: 0};
    this.value = {user: 0, bot: 0};
  }

  step() {
    for (const who of ['user', 'bot']) {
      const target = this.target[who];
      const eased = Math.max(target, this.value[who] * this.decay);
      this.value[who] = eased < 0.005 ? 0 : eased;
    }
    return this.snapshot();
  }

  snapshot() {
    const {user, bot} = this.value;
    return {user, bot, any: Math.max(user, bot)};
  }

  write(el) {
    const {user, bot, any} = this.step();
    const text = `${user.toFixed(2)} ${bot.toFixed(2)}`;
    if (!el || text === this.written) return;
    this.written = text;
    el.style.setProperty('--level-user', user.toFixed(2));
    el.style.setProperty('--level-bot', bot.toFixed(2));
    el.style.setProperty('--level', any.toFixed(2));
  }
}
export const levels = new LevelMeter();

/**
 * Bars around a circle for svg[data-ring-bars="<count>"] (viewBox 0 0 320 320; data-ring-inner = inner radius,
 * default 104; data-ring-length = longest bar, default 34). Each <rect class="ring-bar"> gets --i (its index),
 * --n (the count), --h (its resting length 0..1) and a class ring-bar-<i mod 6> for staggered animation in CSS.
 */
export function buildRings(scope = document) {
  const NS = 'http://www.w3.org/2000/svg';
  for (const svg of scope.querySelectorAll('svg[data-ring-bars]:not([data-ring-built])')) {
    const count = Math.max(8, Math.min(180, Number(svg.dataset.ringBars) || 56));
    const inner = Number(svg.dataset.ringInner) || 104;
    const longest = Number(svg.dataset.ringLength) || 34;
    svg.setAttribute('viewBox', '0 0 320 320');
    const group = document.createElementNS(NS, 'g');
    group.setAttribute('class', 'ring-bars');
    for (let i = 0; i < count; i += 1) {
      // a fixed, speech-like profile: a few swells around the circle, never random between page loads
      const h = 0.25 + 0.75 * Math.abs(Math.sin(i * 0.61) * Math.cos(i * 0.23 + 1.1));
      const length = Math.max(5, longest * h);
      const rect = document.createElementNS(NS, 'rect');
      rect.setAttribute('class', `ring-bar ring-bar-${i % 6}`);
      rect.setAttribute('x', '157.5');
      rect.setAttribute('y', String(160 - inner - length));
      rect.setAttribute('width', '5');
      rect.setAttribute('height', length.toFixed(1));
      rect.setAttribute('rx', '2.5');
      rect.setAttribute('transform', `rotate(${((360 / count) * i).toFixed(2)} 160 160)`);
      rect.style.setProperty('--i', String(i));
      rect.style.setProperty('--n', String(count));
      rect.style.setProperty('--h', h.toFixed(2));
      group.append(rect);
    }
    svg.append(group);
    svg.dataset.ringBuilt = 'true';
  }
}
