/*
 * Demo workspaces, when the page is served by demos/server.mjs: the workspace list in demo order, a live view of
 * a workspace (its page and its files, in tabs), and a reset that puts the workspace's starter files back.
 *
 *   GET  /demo/workspaces                  {preview_port, auto_approve, workspaces: [{name, title}]}; anything
 *                                          else: no demo
 *   GET  /demo/workspaces/<name>/version   {version, page_version, nav}: any file changed / changed other than
 *                                          by the page's own saves (only those reload the page) / {page, seq}, the
 *                                          page the coding agent last showed with its navigate tool
 *   GET  /demo/workspaces/<name>/files     {version, files: [{path, size, kind}]}
 *   GET  /demo/workspaces/<name>/file?path=<path>   a text file
 *   POST /demo/workspaces/<name>/reset
 *
 * Previews come from preview_port on this host, a separate origin, so a workspace page never shares storage
 * with the app. A computer's workspace is the folder name it reports, which is how agents map to demos.
 */

const POLL_MS = 1000;

let demo; // {origin, autoApprove, byName: Map(name -> {name, title, order})}, or undefined outside a demo server
/** Workspaces reset since their page last loaded: what that page saved in the browser is cleared on next load. */
const resetSince = new Set();

/** Asks the server for its demo workspaces; resolves quietly to "none" anywhere else. */
export async function loadDemoWorkspaces() {
  try {
    const response = await fetch('/demo/workspaces', {cache: 'no-store'});
    if (!response.ok) return;
    const data = await response.json();
    if (!Number.isInteger(data.preview_port) || !Array.isArray(data.workspaces)) return;
    demo = {
      origin: `${location.protocol}//${location.hostname}:${data.preview_port}`,
      autoApprove: data.auto_approve === true,
      byName: new Map(data.workspaces.map((w, order) => [w.name, {name: w.name, title: w.title || w.name, order,
        voice: Array.isArray(w.voice) ? w.voice.filter(line => typeof line === 'string') : []}])),
    };
  } catch {
    // Not a demo server.
  }
}

/** The demo workspaces in demo order; empty outside a demo server. */
export function demoWorkspaces() {
  return demo ? [...demo.byName.values()] : [];
}

/** The demo workspace a computer works in, if it is one. */
export function demoWorkspace(agent) {
  return agent?.workspace ? demo?.byName.get(agent.workspace) : undefined;
}

/** Whether the demo server approves this computer's confirmations without asking (its demo agents only). */
export function demoAutoApproves(agent) {
  return Boolean(demo?.autoApprove && demoWorkspace(agent));
}

/** What the voice model should know when talking about this computer's demo workspace (workspaces.json `voice`). */
export function demoVoiceInstructions(agent) {
  return demoWorkspace(agent)?.voice ?? [];
}

/** Orders computers: demo workspaces first, in demo order. */
export function demoRank(agent) {
  return demoWorkspace(agent)?.order ?? Number.MAX_SAFE_INTEGER;
}

/** Puts a demo workspace's starter files back. */
export async function resetWorkspace(name) {
  const response = await fetch(`/demo/workspaces/${encodeURIComponent(name)}/reset`, {method: 'POST'});
  if (!response.ok) throw new Error(`重置失败（${response.status}）`);
  resetSince.add(name);
}

async function getJson(url) {
  const response = await fetch(url, {cache: 'no-store'});
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

async function getText(name, path) {
  const response = await fetch(`/demo/workspaces/${encodeURIComponent(name)}/file?path=${encodeURIComponent(path)}`,
    {cache: 'no-store'});
  if (!response.ok) throw new Error(String(response.status));
  return response.text();
}

/** The lines of `after` that differ from `before`, as [from, to): the span between their common start and end. */
export function changedLines(before, after) {
  const a = before.split('\n');
  const b = after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return [start, b.length - end];
}

/** Tabs after the page: index.html first, then styles, scripts, everything else, and the README last. */
function fileRank(path) {
  if (path === 'index.html') return 0;
  if (/^readme\.md$/i.test(path)) return 5;
  if (path.endsWith('.html')) return 1;
  if (path.endsWith('.css')) return 2;
  if (/\.m?js$/.test(path)) return 3;
  return 4;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const PAGE = ''; // the tab id of the rendered page; files use their path

/**
 * A live view of one demo workspace, built inside `root`: a tab with the rendered page and one per file. Every
 * second it asks whether anything changed; then the page reloads, the files are read again, the lines that changed
 * are marked, and the tabs of changed files the viewer is not looking at get a dot.
 */
export class WorkspacePreview {
  /**
   * @param {HTMLElement} root
   * @param {{confirmReset: (workspace) => Promise<boolean>, icon: (name) => Element, onNavigate?: () => void}} options
   *   onNavigate: the coding agent just showed a page (the caller may bring the view into sight)
   */
  constructor(root, {confirmReset, icon, onNavigate}) {
    this.root = root;
    this.confirmReset = confirmReset;
    this.onNavigate = onNavigate;
    this.workspace = undefined;
    root.replaceChildren();
    const header = element('header', 'task-panel-header');
    const heading = element('div');
    const glyph = element('span');
    glyph.append(icon('monitor'));
    this.title = element('h2', '', '预览');
    heading.append(glyph, this.title);
    const actions = element('div', 'preview-actions');
    this.statusLine = element('span', 'task-overview');
    this.statusLine.setAttribute('role', 'status');
    const button = (name, label, onClick) => {
      const node = element(onClick ? 'button' : 'a', 'icon-btn');
      if (onClick) {
        node.type = 'button';
        node.addEventListener('click', onClick);
      } else {
        node.target = '_blank';
        node.rel = 'noopener';
      }
      node.setAttribute('aria-label', label);
      node.title = label;
      node.append(icon(name));
      return node;
    };
    this.openLink = button('external-link', '在新窗口打开页面');
    actions.append(this.statusLine, button('refresh-cw', '刷新', () => this.refresh({reloadPage: true})), this.openLink,
      button('rotate-ccw', '重置工作区', () => this.reset()));
    header.append(heading, actions);
    this.tabs = element('div', 'preview-tabs');
    this.tabs.setAttribute('role', 'tablist');
    this.tabs.setAttribute('aria-label', '页面和文件');
    const body = element('div', 'preview-body');
    this.frame = element('iframe', 'preview-frame');
    this.frame.title = '工作区页面';
    this.code = element('pre', 'code-view');
    this.code.tabIndex = 0;
    this.image = element('img', 'preview-image');
    this.image.alt = '';
    this.note = element('p', 'preview-note');
    body.append(this.frame, this.code, this.image, this.note);
    root.append(header, this.tabs, body);
  }

  get active() {
    return this.workspace !== undefined;
  }

  /** Shows the workspace of `agent`; hides the view when it is not a demo workspace. Returns whether shown. */
  show(agent) {
    const workspace = demoWorkspace(agent);
    if (workspace && workspace === this.workspace) return true;
    this.hide();
    if (!workspace) return false;
    Object.assign(this, {workspace, version: undefined, pageVersion: undefined, navSeq: undefined, page: '',
      files: [], texts: new Map(),
      changed: new Map(), unseen: new Set(), tab: PAGE});
    this.root.hidden = false;
    this.title.textContent = `预览 · ${workspace.title}`;
    this.openLink.href = `${demo.origin}/${workspace.name}/`;
    this.status('');
    this.render();
    this.refresh({reloadPage: true, fresh: resetSince.has(workspace.name)});
    this.timer = setInterval(() => this.poll(), POLL_MS);
    return true;
  }

  hide() {
    clearInterval(this.timer);
    this.timer = undefined;
    this.workspace = undefined;
    this.root.hidden = true;
    this.frame.removeAttribute('src');
  }

  async poll() {
    const workspace = this.workspace;
    if (!workspace || this.busy) return;
    try {
      const {version, page_version: pageVersion, nav} =
        await getJson(`/demo/workspaces/${encodeURIComponent(workspace.name)}/version`);
      if (workspace !== this.workspace) return;
      // The agent's navigate tool: show that page. The first look only records where things stand.
      if (nav && this.navSeq !== undefined && nav.seq !== this.navSeq) this.goTo(nav.page);
      this.navSeq = nav?.seq ?? 0;
      // The page's own saves (a to-do it just added) show in the file tabs but do not reload it.
      const outside = this.pageVersion !== undefined && pageVersion !== this.pageVersion;
      this.pageVersion = pageVersion;
      if (version !== this.version) await this.refresh({reloadPage: outside, announce: outside});
    } catch {
      // A missed poll is retried on the next tick.
    }
  }

  /** Reads the file list and every text file again, marks what changed, and reloads the page if asked. */
  async refresh({reloadPage = false, fresh = false, announce = false} = {}) {
    const workspace = this.workspace;
    if (!workspace || this.busy) return;
    this.busy = true;
    try {
      const listing = await getJson(`/demo/workspaces/${encodeURIComponent(workspace.name)}/files`);
      const files = listing.files.filter(f => f.kind !== 'other')
        .sort((a, b) => fileRank(a.path) - fileRank(b.path) || a.path.localeCompare(b.path));
      const texts = new Map();
      await Promise.all(files.filter(f => f.kind === 'text').map(async f => {
        texts.set(f.path, await getText(workspace.name, f.path).catch(() => undefined));
      }));
      if (workspace !== this.workspace) return;
      const edited = [];
      for (const [path, text] of texts) {
        const before = this.texts.get(path);
        if (text === undefined || this.version === undefined || text === before) continue;
        this.changed.set(path, before === undefined ? [0, text.split('\n').length] : changedLines(before, text));
        edited.push(path);
        if (path !== this.tab) this.unseen.add(path);
      }
      for (const path of this.unseen) if (!texts.has(path) && !files.some(f => f.path === path)) this.unseen.delete(path);
      Object.assign(this, {files, texts, version: listing.version});
      if (!files.some(f => f.path === this.tab)) this.tab = PAGE;
      if (reloadPage) this.loadPage(fresh);
      if (announce && edited.length) {
        this.status(`${new Date().toLocaleTimeString('zh-CN', {hour12: false})} 改了 ${edited.join('、')}`);
      }
      this.render();
    } catch {
      this.status('读取工作区失败，稍后自动重试');
    } finally {
      this.busy = false;
    }
  }

  /** (Re)loads the page; `fresh` also clears what pages saved in the browser (after a reset). */
  loadPage(fresh = false) {
    if (fresh) resetSince.delete(this.workspace.name);
    // The current page (home unless the agent showed another), with a new query so the frame loads again.
    const url = new URL(`${demo.origin}/${this.workspace.name}/${this.page}`);
    url.searchParams.set('v', String(Date.now()));
    const path = url.pathname + url.search + url.hash;
    this.frame.src = fresh ? `${demo.origin}/__reset?next=${encodeURIComponent(path)}` : demo.origin + path;
    this.openLink.href = `${demo.origin}/${this.workspace.name}/${this.page}`;
  }

  /** Shows a page of the workspace (a path with optional ?lang= and #anchor) on the 页面 tab. */
  goTo(page) {
    this.page = page;
    this.tab = PAGE;
    this.loadPage();
    this.render();
    this.status(`打开了 ${page.split('?')[0]}${page.includes('#') ? `#${page.split('#')[1]}` : ''}`);
    this.onNavigate?.();
  }

  select(tab) {
    this.tab = tab;
    this.unseen.delete(tab);
    this.render();
  }

  render() {
    const tabs = [{id: PAGE, label: '页面'}, ...this.files.map(f => ({id: f.path, label: f.path}))];
    this.tabs.replaceChildren(...tabs.map(({id, label}) => {
      const tab = element('button', 'preview-tab', label);
      tab.type = 'button';
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(id === this.tab));
      if (this.unseen.has(id)) tab.append(element('span', 'preview-tab-dot'));
      tab.addEventListener('click', () => this.select(id));
      return tab;
    }));
    const file = this.files.find(f => f.path === this.tab);
    this.frame.hidden = this.tab !== PAGE;
    this.code.hidden = file?.kind !== 'text';
    this.image.hidden = file?.kind !== 'image';
    this.note.hidden = true;
    if (file?.kind === 'image') this.image.src = `${demo.origin}/${this.workspace.name}/${file.path}?v=${this.version}`;
    if (file?.kind === 'text') this.renderCode(file.path);
  }

  renderCode(path) {
    const text = this.texts.get(path);
    if (text === undefined) {
      this.code.hidden = true;
      this.note.hidden = false;
      this.note.textContent = '这个文件太大或读不到，无法预览。';
      return;
    }
    const [from, to] = this.changed.get(path) ?? [0, 0];
    const lines = text.split('\n');
    if (lines.length > 1 && lines.at(-1) === '') lines.pop();
    const code = element('code');
    let first;
    lines.forEach((line, i) => {
      const row = element('span', i >= from && i < to ? 'code-line changed' : 'code-line', line || ' ');
      if (i === from && to > from) first = row;
      code.append(row);
    });
    this.code.replaceChildren(code);
    if (first) this.code.scrollTop = Math.max(0, first.offsetTop - this.code.clientHeight / 3);
  }

  async reset() {
    const workspace = this.workspace;
    if (!workspace || !(await this.confirmReset(workspace))) return;
    try {
      await resetWorkspace(workspace.name);
      if (workspace !== this.workspace) return;
      Object.assign(this, {version: undefined, texts: new Map(), changed: new Map(), unseen: new Set(), page: ''});
      await this.refresh({reloadPage: true, fresh: true});
      this.status('已重置为最初的文件');
    } catch (error) {
      this.status(error.message);
    }
  }

  status(text) {
    this.statusLine.textContent = text;
  }
}
