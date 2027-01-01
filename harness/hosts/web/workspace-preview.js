/*
 * Demo workspaces, when the page is served by demos/server.mjs: the workspace list in demo order, a live view of
 * a workspace (its page and its files, in tabs), and a reset that puts the workspace's starter files back.
 *
 *   GET  /demo/workspaces                  {preview_port, auto_approve, read_only?, workspaces: [{name, title, titles?,
 *                                          about?}], local?: [folders added as workspaces], can_add?}; anything else: no demo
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

import {language, messages} from './i18n.js';
import TEXT from './locales/workspace-preview.js';
import {STARTER_SCENES} from './starter-scenes.js';

const t = messages(TEXT);

const POLL_MS = 1000;

/**
 * How the page reaches workspaces. The default is this server: GET /demo/workspaces, the files under it, previews on
 * its preview_port. A deployment whose workspaces belong to each account replaces it with configureWorkspaces:
 *   prepare()                 before the list loads (opens the account's workspace session; may throw signed out)
 *   request(url, options)     every other /demo/workspaces/* request (adds the session's credential)
 *   previewUrl(workspace, page)   where a workspace's page is shown (previews on the page's own origin)
 *   account: true             the list depends on who is signed in: load it again after sign-in
 *   reset(name)               resets a workspace another way (serve.mjs: a working copy here, through Local setup)
 */
let transport = {prepare: async () => undefined, request: (url, options) => fetch(url, options), previewUrl: undefined,
  account: false};

export function configureWorkspaces(options) {
  transport = {...transport, ...options};
}

export function workspacesNeedAccount() {
  return transport.account === true;
}

let demo; // {origin, autoApprove, readOnly, canAdd, byName: Map(name -> workspace)}, or undefined outside a demo server

// The Chinese demo uses the brand's English pronunciation. Keep URLs and model IDs verbatim.
/**
 * The 4Hz site's name. Said "Four Hertz", so what the voice model reads spells it that way in either language ("4Hz"
 * and "FourHz" were read out wrong); shown as 4Hz in English and FourHz in Chinese.
 */
function fourHzText(workspace, text, spelling) {
  return workspace === 'fourhz'
    ? text.replace(/(?<![A-Za-z0-9_./-])(?:4Hz|FourHz|Four Hertz)(?![A-Za-z0-9_/-]|\.[A-Za-z0-9])/g, spelling)
    : text;
}

const BRAND_SHOWN = () => (language === 'zh-CN' ? 'FourHz' : '4Hz');

export function siteCaption(agent, text) {
  const workspace = demoWorkspace(agent);
  return workspace?.source === 'demo' ? fourHzText(workspace.name, text, BRAND_SHOWN()) : text;
}

/** A catalog text in the page language: workspaces.json gives `titles` / `about` as {en, "zh-CN"}. */
function localized(value, fallback = '') {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return fallback;
  return value[language] ?? value.en ?? Object.values(value).find(text => typeof text === 'string') ?? fallback;
}

/**
 * What the voice model is told about a folder the user added: its description, which tools its page answers, and
 * (without a computer on the call) that nothing can be handed off.
 */
function folderVoice(folder) {
  const lines = [`The user's own workspace "${folder.title}", a folder on their computer, is open in a live preview next to this conversation.`];
  const about = [folder.what, folder.interact].filter(Boolean).join(' ');
  if (about) lines.push(`About it: ${about}`);
  if (folder.tools.length) {
    lines.push(`Its page answers these tools: ${folder.tools.map(tool => tool.name).join(', ')}. Use one when a request `
      + 'matches it; after the result, say briefly what happened and wait for the user.');
  }
  return lines;
}
/** The usable entries of a page's tools.json: {name, description, parameters} each. */
export function pageTools(list) {
  return Array.isArray(list) ? list.filter(t => typeof t?.name === 'string' && typeof t.description === 'string'
    && t.parameters && typeof t.parameters === 'object') : [];
}

/** What a build workspace's call knows about a page that gains its own tools (a game built on the call). */
// A site without the computer: answered from its pages, each opened as it is read, so the user sees where the answer is.
// A summary of the site in the prompt had the model answer from memory and open nothing.
const SITE_ANSWERS = 'Answer questions about the site from the site: read_page the page that covers the question (it '
  + 'opens beside the conversation, so the user sees it) and answer from what it returns, in a sentence or two.';
const BUILT_PAGE_TOOLS = 'When the page in the preview has tools of its own (a game or app built on this call), call '
  + 'them directly when the user asks to use, play or control it, and say briefly what happened; building or changing '
  + 'the page is the computer\'s work.';

/** Workspaces reset since their page last loaded: what that page saved in the browser is cleared on next load. */
const resetSince = new Set();

export function resolveCallPreview(name, entry = '') {
  return getJson('/demo/workspaces/' + encodeURIComponent(name) + '/preview?entry=' + encodeURIComponent(entry));
}

/** Asks the server for its demo workspaces; resolves quietly to "none" anywhere else. */
export async function loadDemoWorkspaces() {
  try {
    await transport.prepare();
    const response = await transport.request('/demo/workspaces', {cache: 'no-store'});
    if (!response.ok) return;
    const data = await response.json();
    if ((!transport.previewUrl && !Number.isInteger(data.preview_port)) || !Array.isArray(data.workspaces)) return;
    const workspaces = transport.publicDemo ? STARTER_SCENES.map(name => data.workspaces.find(w => w.name === name)).filter(Boolean)
      : data.workspaces;
    const lines = list => (Array.isArray(list) ? list.filter(line => typeof line === 'string') : []);
    const loaded = {
      origin: transport.previewUrl ? location.origin : `${location.protocol}//${location.hostname}:${data.preview_port}`,
      autoApprove: data.auto_approve === true,
      readOnly: transport.publicDemo || data.read_only === true,
      canAdd: !transport.publicDemo && data.can_add === true,
      byName: new Map(workspaces.map((w, order) => {
        const say = text => fourHzText(w.name, text, 'Four Hertz');
        const label = text => fourHzText(w.name, text, BRAND_SHOWN());
        const voice = list => {
          const result = lines(list).map(say);
          if (w.name === 'fourhz' && language === 'zh-CN')
            result.push('中文回答中提到本站品牌时，请写作 Four Hertz，按英文读。');
          return result;
        };
        return [w.name, {name: w.name, title: localized(w.titles, w.title || w.name), order,
          what: label(localized(w.about?.what)), interact: localized(w.about?.interact), tagline: label(localized(w.tagline)),
          source: 'demo', live: transport.publicDemo || w.live === true,
          kind: w.kind === 'game' ? 'game' : Array.isArray(w.pages) && w.pages.length ? 'site' : 'build',
          voice: voice(w.voice), voiceDelegate: voice(w.voice_delegate),
          site: say(typeof w.site === 'string' ? w.site : w.name),
          pages: Array.isArray(w.pages) ? w.pages.filter(p => typeof p?.page === 'string') : [],
          root: w.root === true, summary: typeof w.summary === 'string' ? say(w.summary) : '',
          game: w.kind === 'game', tools: []}];
      })),
    };
    // The person's own folders: live (read from disk), their tools answered by their page.
    for (const [index, w] of (!transport.publicDemo && Array.isArray(data.local) ? data.local : []).entries()) {
      if (typeof w?.name !== 'string' || loaded.byName.has(w.name)) continue;
      const folder = {name: w.name, title: w.title || w.name, order: 1000 + index, what: w.what ?? '', interact: w.interact ?? '',
        source: 'local', kind: 'local', live: true, path: w.path ?? '', hasPage: w.has_page === true,
        tools: Array.isArray(w.tools) ? w.tools : [], site: w.title || w.name, pages: [], root: false, voiceDelegate: [],
        summary: '', game: false};
      folder.voice = folderVoice(folder);
      loaded.byName.set(w.name, folder);
    }
    // A game's tools are its own tools.json, and so are those of a page built in a build workspace (a game made on an
    // earlier call): read now, so they are ready when a call starts.
    await Promise.all([...loaded.byName.values()].filter(w => w.game || w.kind === 'build').map(async w => {
      w.tools = pageTools(await getJson(`/demo/workspaces/${encodeURIComponent(w.name)}/file?path=tools.json`).catch(() => []));
    }));
    demo = loaded;
  } catch {
    // Not a demo server.
  }
}

/** The demo workspaces in demo order; empty outside a demo server. */
export function demoWorkspaces() {
  return demo ? [...demo.byName.values()].filter(workspace => workspace.source !== 'local') : [];
}

/** The folders the person added as workspaces, in the order they were added. */
export function localWorkspaces() {
  return demo ? [...demo.byName.values()].filter(workspace => workspace.source === 'local') : [];
}

/** Whether this server keeps added folders (serve.mjs on this computer, or the mock). */
export function canAddWorkspaces() {
  return demo?.canAdd === true;
}

/** Reads the workspace list again (a folder was added, changed or removed). */
export async function reloadDemoWorkspaces() {
  demo = undefined;
  await loadDemoWorkspaces();
}

/** The standalone server exposes the starter files and page tools without a coding-agent gateway. */
export function demoReadOnly() {
  return demo?.readOnly === true;
}

/** The demo workspace a computer works in, if it is one. */
export function demoWorkspace(agent) {
  return agent?.callProject ?? (agent?.workspace ? demo?.byName.get(agent.workspace) : undefined);
}

/** Whether the demo server approves this computer's confirmations without asking (its demo agents only). */
export function demoAutoApproves(agent) {
  return Boolean(demo?.autoApprove && !agent?.callProject && demoWorkspace(agent));
}

/** Scene context belongs to the page. Older catalogs also contain routing advice for page-only calls. */
const PAGE_ONLY_SITE = 'There is no computer on this call to hand work to: if these tools cannot do something, say so briefly instead of delegating.';
const PAGE_ONLY_GAME = 'There is no computer on this call: never delegate.';

export function demoVoiceInstructions(agent, delegating = true) {
  const workspace = demoWorkspace(agent);
  if (!workspace) return [];
  // The "no computer" lines stay on a call without one (delegate is not offered there).
  const lines = delegating
    ? workspace.voice.map(line => line.replace(PAGE_ONLY_GAME, '').replace(PAGE_ONLY_SITE, '').trim()).filter(Boolean)
    : [...workspace.voice];
  if (workspace.pages.length) lines.push(SITE_ANSWERS);
  if (workspace.name === 'fourhz' && workspace.pages.length) {
    lines.push('Use scroll to move up or down the current preview. Use go_back or go_forward only for relative history commands. Never delegate these commands.');
    const routes = [['/', 'home 首页'], ['/transcribe/', 'playground 在线体验'], ['/docs/start/', 'API docs 文档'], ['/billing/', 'pricing 价格']];
    const names = routes.filter(([page]) => workspace.pages.some(p => p.page === page));
    if (names.length) lines.push('For a named destination, even “go back to home”, use show_page to open it or read_page to answer from it. '
      + names.map(([page, label]) => label + ' = ' + page).join(', ') + '. Confirm navigation only after the tool succeeds.');
  }
  if (workspace.kind === 'build') lines.push(BUILT_PAGE_TOOLS);
  return lines;
}

/**
 * A workspace whose page answers its own tools in the preview: a game (tools.json), a folder with tools, or a page
 * built in a build workspace that wrote a tools.json (read again as it changes, WorkspacePreview.onTools).
 */
export function workspaceRunsTools(agent) {
  const workspace = demoWorkspace(agent);
  return Boolean(workspace?.tools.length && (workspace.game || workspace.source === 'local' || workspace.kind === 'build'));
}

/** A site workspace (`pages`) can run its calls either way: delegating to the computer, or with the page tools only. */
export function demoHasPageTools(agent) {
  return Boolean(demoWorkspace(agent)?.pages.length) || demoIsGame(agent);
}

/**
 * A game workspace (workspaces.json `kind: "game"`): its calls always run on the game's own tools (its tools.json),
 * which the voice model calls directly; nothing is delegated. The game page in the preview executes each call.
 */
export function demoIsGame(agent) {
  return Boolean(demoWorkspace(agent)?.game && demoWorkspace(agent).tools.length);
}

/**
 * The voice model's own tools for a demo workspace with `pages` in workspaces.json, so opening and reading a page needs
 * no round trip to the coding agent: show_page opens one in the preview; read_page also returns its text, which the
 * model answers or summarizes from. The frontend contract asks the model to prefer such tools when they fully do the
 * job and to delegate the rest.
 */
const PAGE_TOOLS = new Set(['show_page', 'read_page', 'search_site']);
const BROWSE_TOOLS = [
  {name: 'scroll', description: 'Scroll the current website up or down. Set count to the total requested screens in one call, default 1.',
    parameters: {type: 'object', properties: {direction: {type: 'string', enum: ['up', 'down']},
      count: {type: 'integer', minimum: 1, maximum: 10, description: 'Total screens requested for this move, default 1.'}},
      required: ['direction'], additionalProperties: false}},
  {name: 'go_back', description: 'Go back one step in preview history. For a named page such as home or the playground, use show_page or read_page.',
    parameters: {type: 'object', properties: {}, required: [], additionalProperties: false}},
  {name: 'go_forward', description: 'Go forward to the next page after going back in this website preview.',
    parameters: {type: 'object', properties: {}, required: [], additionalProperties: false}},
];

export function isBrowsingTool(agent, name) {
  const workspace = demoWorkspace(agent);
  return workspace?.name === 'fourhz' && Boolean(workspace.pages.length) && BROWSE_TOOLS.some(t => t.name === name);
}

// Mirror the visible Chinese list in the model schema. The page may still use English
// identifiers. Restrict the translation to the built-in list, keeping custom tools intact.
const VOICE_ZH = new Map([
  ['Cute female voice', '可爱女声'], ['Low male voice', '低沉男声'], ['Anime character', '动漫角色'],
  ['Whisper', '耳语'], ['Actor A', '演员 A'], ['President A', '总统 A'], ['President B', '总统 B'],
  ['President C', '总统 C'], ['Vice President A', '副总统 A'],
]);

export function voiceToolsForLanguage(tools, lang, ordered = false) {
  if (!ordered && lang !== 'zh') return tools;
  const zh = lang === 'zh';
  return tools.map(tool => {
    const voice = tool.parameters?.properties?.voice;
    if (tool.name !== 'use_voice' || !voice?.enum?.length || !voice.enum.every(name => VOICE_ZH.has(name))) return tool;
    const names = zh ? voice.enum.map(name => VOICE_ZH.get(name)) : voice.enum;
    const labels = names.map((name, i) => `${i + 1} ${name}`);
    if (!ordered) return {...tool,
      description: `用户要求换声音时调用。按列表选名字：${labels.join('，')}。恢复原声用 change_setting。`,
      parameters: {...tool.parameters, properties: {...tool.parameters.properties,
        voice: {...voice, enum: names, description: '用户选择的名字'}}}};
    const description = zh ? '切换到点名的音色。询问和否定句不用调用。' : 'Switch on request. No action for questions about a voice or requests to stay put.';
    const second = {type: 'string', enum: ['none', ...labels], description: zh
      ? '仅当用户点了两个才填第二个，否则省略。'
      : 'Omit for one voice. Only specify this for a second requested voice.'};
    return {...tool, description, parameters: {...tool.parameters,
      required: [...new Set([...(tool.parameters.required ?? []), 'voice'])],
      properties: {...tool.parameters.properties,
        voice: {...voice, enum: labels, description: zh ? '用户选择的音色' : 'The requested preset'},
        next_voice: second}}};
  });
}

// Preserve the page's original preset keys. Check number AND label against the
// actual list, so a stale number can never silently select a different preset.
function voiceCallForPage(call, tools) {
  const value = call?.arguments?.voice;
  if (call?.name !== 'use_voice' || !value) return call;
  const names = tools.find(tool => tool.name === 'use_voice')?.parameters?.properties?.voice?.enum;
  const name = names?.find((n, i) => VOICE_ZH.has(n) && (
    VOICE_ZH.get(n) === value || `${i + 1} ${n}` === value || `${i + 1} ${VOICE_ZH.get(n)}` === value
  ));
  return name ? {...call, arguments: {...call.arguments, voice: name}} : call;
}

export function demoSessionTools(agent) {
  const workspace = demoWorkspace(agent);
  if (workspace?.game || workspace?.source === 'local' || workspace?.kind === 'build') return workspace.tools;
  if (!workspace?.pages.length) return [];
  const map = `Pages: ${workspace.pages.map(p => `${p.page}${p.about ? ` (${fourHzText(workspace.name, p.about, 'Four Hertz')})` : ''}`).join('; ')}.`;
  const parameters = {
    type: 'object', additionalProperties: false, required: ['page', 'lang'],
    properties: {
      page: {type: 'string', enum: workspace.pages.map(p => p.page)},
      lang: {type: 'string', enum: ['en', 'zh'], description: 'zh when the user speaks Chinese, en when they speak English'},
    },
  };
  return [
    {name: 'show_page', parameters, description: `Open a page or section of ${workspace.site} in the live preview the `
      + `user is watching. Use it when the user only asks to go to, open or show part of the site; it returns no text. ${map}`},
    {name: 'read_page', parameters, description: `Open a page or section of ${workspace.site} in the preview and return `
      + 'its text, to answer any question about what is on the site (who, what, how many, when) or to summarize it; '
      + `answer from the returned text. ${map}`},
    {name: 'search_site', description: `Search all of ${workspace.site} for a question when no single page above `
      + 'obviously answers it (a person, a project, a product, a number, a date); opens the best page and returns the '
      + 'matching passages to answer from.',
    parameters: {type: 'object', additionalProperties: false, required: ['query'],
      properties: {query: {type: 'string', description: 'the question or its key words, in the user\'s words'}}}},
    ...(workspace.name === 'fourhz' ? BROWSE_TOOLS : []),
  ];
}

/**
 * The visible text of a page (or one #section of it) in one language: the site marks the two with .en and .zh, or
 * (Alpine) x-show on the language. `source`: a file to read instead (workspaces.json `text`), for a page the browser
 * builds with script: Markdown as it is, HTML as below, and a JSON file's HTML under one key (docs/content.json#deepfake).
 * Code samples are left out: they are not read aloud. A folder route is its index.html.
 */
export async function pageText(name, page, lang, source, limit = 1400, files) {
  const [route, anchor] = (source ?? page).replace(/^\/+/, '').split('#');
  const path = route.split('?')[0] || 'index.html';
  const json = path.endsWith('.json');
  const file = path.endsWith('/') ? `${path}index.html` : path;
  // `files`: one fetch per file while many pages share it (the docs, all in docs/content.json).
  if (files && !files.has(file)) files.set(file, getText(name, file));
  let raw = await (files ? files.get(file) : getText(name, file));
  if (json) raw = anchor ? JSON.parse(raw)?.[anchor] : undefined;
  if (typeof raw !== 'string') return '';
  if (!json && !/\.html?$/.test(path) && !path.endsWith('/')) return raw.replace(/\n{3,}/g, '\n\n').trim().slice(0, limit);
  const doc = new DOMParser().parseFromString(raw, 'text/html');
  doc.querySelectorAll('script, style, nav, pre').forEach(node => node.remove());
  const other = lang === 'zh' ? 'en' : 'zh';
  doc.querySelectorAll(`.${other}, [x-show*="lang==='${other}'"]`).forEach(node => node.remove());
  const node = (anchor && !json && doc.getElementById(anchor)) || doc.querySelector('main') || doc.body;
  // One line per heading, paragraph and list item, list items numbered, so names and counts come out right.
  for (const list of node.querySelectorAll('ul, ol')) {
    [...list.children].forEach((item, i) => item.prepend(`${i + 1}. `));
    // The list's size in its section heading, so a count survives when the text below is cut short.
    list.closest('section')?.querySelector('h1, h2, h3')?.append(` (${list.children.length})`);
  }
  for (const element of node.querySelectorAll('*')) element.append(' ');
  for (const block of node.querySelectorAll('h1, h2, h3, h4, p, li, dt, dd, tr')) block.prepend('\n');
  const clean = value => value.replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n[\s]*/g, '\n').trim();
  const text = clean(node.textContent);
  if (text.length <= limit) return text; // short enough for the voice model to read in a moment before it answers
  // A long page: its sections (with their list sizes) first, so the whole page is covered before the cut.
  const outline = [...node.querySelectorAll('section h2, section h3')].map(h => clean(h.textContent)).join('; ');
  return `${outline ? `Sections: ${outline}\n` : ''}${text}`.slice(0, limit);
}

/** Search terms: English words of three letters or more, and two-character pieces of Chinese. */
function terms(query) {
  const words = (query.toLowerCase().match(/[a-z0-9][a-z0-9.'-]{2,}/g) ?? []).filter(w => !STOP.has(w));
  const cjk = [];
  for (const run of query.match(/[\u4e00-\u9fff]+/g) ?? []) {
    for (let i = 0; i + 1 < run.length; i++) if (!CJK_STOP.has(run.slice(i, i + 2))) cjk.push(run.slice(i, i + 2));
  }
  return [...new Set([...words, ...cjk])];
}
const STOP = new Set(['the', 'and', 'what', 'who', 'are', 'how', 'many', 'about', 'can', 'you', 'tell', 'this', 'that',
  'his', 'her', 'their', 'there', 'does', 'did', 'with', 'for', 'show', 'please', 'introduce', 'check', 'look', 'open',
  'page', 'site', 'project', 'projects', 'is', 'it', 'me', 'go', 'see', 'find', 'which', 'where', 'when', 'have']);
const CJK_STOP = new Set(['帮我', '我看', '看一', '一下', '这个', '那个', '什么', '多少', '有没', '没有', '一下', '介绍', '告诉', '是什',
  '你好', '请问', '哪些', '有哪', '我想', '想知', '知道']);

/** Every page's text (longer than read_page's), per site and language, read once. */
const siteTexts = new Map();
async function allPages(workspace, lang) {
  const key = `${workspace.name} ${lang}`;
  if (!siteTexts.has(key)) {
    const files = new Map();
    siteTexts.set(key, Promise.all(workspace.pages
      .filter(p => p.text !== undefined || !workspace.root)
      .map(async p => ({page: p.page, about: p.about ?? '',
        text: await pageText(workspace.name, p.page, lang, p.text, 6000, files).catch(() => '')}))));
  }
  return siteTexts.get(key);
}

/**
 * The site's best answers to a question: the pages containing most of its terms (Chinese or English text, whichever
 * matches more), each with the passages around the matches; empty when nothing matches.
 */
export async function searchSite(workspace, query, lang) {
  const wanted = terms(fourHzText(workspace.name, query, '4Hz'));
  if (!wanted.length) return [];
  const scored = [];
  for (const language of lang === 'zh' ? ['zh', 'en'] : ['en', 'zh']) {
    const pages = (await allPages(workspace, language)).map(p => ({...p, lower: `${p.about}\n${p.text}`.toLowerCase()}));
    // A term on few pages (a name: FlexiSLM) counts for more than one on most of them (speech, model).
    const weight = Object.fromEntries(wanted.map(t => [t,
      Math.log(1 + pages.length / Math.max(1, pages.filter(p => p.lower.includes(t)).length))]));
    for (const {page, about, text, lower} of pages) {
      const hits = wanted.filter(t => lower.includes(t));
      if (!hits.length) continue;
      // Matches in the page's name and description count double: "FlexiSLM" picks repos/FlexiSLM.html.
      const head = `${page}\n${about}`.toLowerCase();
      const score = hits.reduce((n, t) => n + weight[t] * (10 + Math.min(lower.split(t).length - 1, 5)
        + (head.includes(t) ? 10 : 0)), 0);
      scored.push({page, about, text, hits, score, language});
    }
  }
  scored.sort((a, b) => b.score - a.score);
  const seen = new Set();
  return scored.filter(r => !seen.has(r.page) && seen.add(r.page)).slice(0, 2).map(r => {
    const lower = r.text.toLowerCase();
    // The passage where most of the question's terms meet (a price row: "deepfake" and "detection"), not merely
    // where the first of them appears (a page's title).
    let at = 0;
    let most = 0;
    for (const term of r.hits) {
      for (let i = lower.indexOf(term); i >= 0; i = lower.indexOf(term, i + term.length)) {
        const start = Math.max(0, i - 150);
        const window = lower.slice(start, start + 700);
        const count = r.hits.filter(t => window.includes(t)).length;
        if (count > most) [most, at] = [count, start];
      }
    }
    return {page: r.page, about: fourHzText(workspace.name, r.about, 'Four Hertz'), language: r.language,
      excerpt: fourHzText(workspace.name, r.text.slice(at, at + 700), 'Four Hertz')};
  });
}

/** Opens a bundled page in this tab or tells the live demo service to navigate. */
async function openPage(workspace, page, lang, showPage) {
  if (showPage) {
    const url = new URL(page, 'http://localhost');
    url.searchParams.set('lang', lang);
    return showPage(url.pathname.slice(1) + url.search + url.hash);
  }
  const response = await transport.request(`/demo/workspaces/${encodeURIComponent(workspace.name)}/navigate`, {
    method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({page, lang}),
  });
  return response.ok;
}

/**
 * A delegation on a call without the computer (the page tools only): answered from the site instead of refused, so
 * "这个团队有多少人" still gets its answer. Returns the text of a finished task result, or null when nothing matches.
 */
export async function answerFromSite(agent, request, heard = '', showPage) {
  const workspace = demoWorkspace(agent);
  if (!workspace?.pages.length) return null;
  const lang = /[\u4e00-\u9fff]/.test(`${heard}${request}`) ? 'zh' : 'en';
  const found = await searchSite(workspace, request, lang);
  if (!found.length) {
    // Nothing matches word for word (often a Chinese question about an English-only site): the site's summary.
    if (!workspace.summary) return null;
    await openPage(workspace, workspace.pages[0].page, lang, showPage);
    return {page: workspace.pages[0].page,
      text: `result done\nAbout ${workspace.site} (its first page is on screen): ${workspace.summary}`};
  }
  await openPage(workspace, found[0].page, lang, showPage);
  return {page: found[0].page,
    text: `result done\nFrom ${workspace.site}, now on screen (${found[0].page}):\n`
      + found.map(f => `[${f.page}] ${f.excerpt}`).join('\n')};
}

/**
 * Runs one of demoSessionTools' calls: returns the result to send back to the model, or null for a call that is not
 * one of them (delegate and memory go to the gateway and the computer as before). `heard`: the conversation's last
 * words (the user's, and the short line the model says before a call, in the user's language); the model tends to
 * ask for English pages whatever the user speaks, so Chinese words pick the Chinese page.
 */
export async function runDemoTool(agent, call, heard = '', frame = null, showPage, navigateHistory, beforeNextScroll) {
  const workspace = demoWorkspace(agent);
  if (workspace?.game || workspace?.source === 'local' || workspace?.kind === 'build') {
    if (!workspace.tools.some(tool => tool.name === call?.name)) return null;
    // Hosted visitors can have starter pages created before the keep-current response was added.
    if (transport.publicDemo && workspace.name === 'voice-cloning' && call.name === 'use_voice'
        && /^(?:default|current)$/i.test(String(call.arguments?.voice ?? '').trim())) {
      return {ok: true, changed: false,
        message: 'The current voice was kept. Use a listed name to switch, or change_setting to restore the original voice.'};
    }
    const presets = workspace.name === 'voice-cloning';
    return callPage(frame, presets ? voiceCallForPage(call, workspace.tools) : call,
      presets && workspace.source === 'demo' && call.name === 'use_voice');
  }
  if (!workspace?.pages.length) return null;
  if (isBrowsingTool(agent, call?.name)) {
    const args = call.arguments ?? {};
    if (typeof args !== 'object' || Array.isArray(args)) return {error: 'invalid preview arguments'};
    if (call.name === 'go_back' || call.name === 'go_forward') {
      if (Object.keys(args).length) return {error: `${call.name} takes no arguments`};
      const direction = call.name === 'go_back' ? 'back' : 'forward';
      return navigateHistory?.(direction) ? {ok: true, [direction]: true}
        : {error: direction === 'back' ? 'no previous page in this preview' : 'no next page in this preview'};
    }
    if (Object.keys(args).some(k => k !== 'direction' && k !== 'count')
        || !['up', 'down'].includes(args.direction)) return {error: 'expected up or down'};
    // Some models encode an integer argument as a decimal string. Never forward extra
    // arguments to the iframe, which only accepts a single direction per operation.
    const raw = Object.hasOwn(args, 'count') ? args.count : 1;
    const count = typeof raw === 'string' && /^(?:[1-9]|10)$/.test(raw) ? Number(raw) : raw;
    if (!Number.isInteger(count) || count < 1 || count > 10) return {error: 'count must be 1 to 10 screens'};
    const one = {name: 'scroll', arguments: {direction: args.direction}};
    if (count === 1) return callPage(frame, one);
    const target = frame?.contentWindow;
    const src = frame?.getAttribute('src');
    let screens = 0;
    for (; screens < count; screens++) {
      if (screens && ((beforeNextScroll && !(await beforeNextScroll(screens))) ||
          frame?.contentWindow !== target || frame?.getAttribute('src') !== src)) {
        return {ok: false, error: 'preview changed', screens};
      }
      const result = await callPage(frame, one);
      if (result.ok !== true || result.moved === false || result.error)
        return {...result, screens, requested: count};
    }
    return {ok: true, direction: args.direction, moved: true, screens};
  }
  if (!PAGE_TOOLS.has(call?.name)) return null;
  const {page} = call.arguments ?? {};
  const lang = /[\u4e00-\u9fff]/.test(heard) ? 'zh' : heard.trim() ? 'en' : call.arguments?.lang === 'zh' ? 'zh' : 'en';
  if (call.name === 'search_site') {
    const found = await searchSite(workspace, String(call.arguments?.query ?? ''), lang);
    if (!found.length) {
      if (!workspace.summary) return {matches: [], note: 'nothing on the site matches; say so briefly'};
      await openPage(workspace, workspace.pages[0].page, lang, showPage);
      return {shown: workspace.pages[0].page, matches: [], summary: workspace.summary,
        note: 'no passage matches word for word; answer from the summary if it covers the question'};
    }
    await openPage(workspace, found[0].page, lang, showPage);
    return {shown: found[0].page, matches: found.map(({page, about, excerpt}) => ({page, about, excerpt}))};
  }
  if (!workspace.pages.some(p => p.page === page)) return {error: `no page ${page}`};
  if (!(await openPage(workspace, page, lang, showPage))) return {error: `the preview could not open ${page}`};
  const result = {page, shown: true};
  if (call.name === 'read_page') {
    const source = workspace.pages.find(p => p.page === page)?.text;
    if (source === undefined && workspace.root) result.note = 'this page has no text to read; it is shown on screen';
    else result.text = fourHzText(workspace.name, await pageText(workspace.name, page, lang, source), 'Four Hertz');
  }
  return result;
}

let pageCalls = 0;
const PAGE_TIMEOUT_MS = 4000;

/**
 * One tool call run by the workspace's page in the preview iframe (a game, or a folder the person added): posted as
 * {type: 'amphion.tool', id, name, arguments}, answered with {type: 'amphion.tool.result', id, result} from the
 * preview origin. The Configuration tab shows a page how to answer.
 * The page may be loading, or load again before it answers: a finished build reloads it, .navigate.json shows it,
 * often just as the person tries it. So a loading page is asked once it has loaded, and each page that loads before
 * the answer is asked again.
 */
function callPage(frame, call, waitForVoice = false) {
  if (!frame?.contentWindow || !frame.getAttribute('src')) return Promise.resolve({ok: false, error: 'the page is not open'});
  const id = `g${++pageCalls}`;
  const ask = () => frame.contentWindow?.postMessage({type: 'amphion.tool', id, name: call.name, arguments: call.arguments ?? {},
    ...(waitForVoice ? {waitForVoice: true} : {})},
    frame.hasAttribute('sandbox') ? '*' : demo.origin);
  const deadline = Date.now() + 3 * PAGE_TIMEOUT_MS;
  return new Promise(resolve => {
    let timer;
    const done = result => {
      clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      frame.removeEventListener('load', onLoad);
      resolve(result);
    };
    const wait = () => {
      clearTimeout(timer);
      timer = setTimeout(() => done({ok: false, error: 'the page did not answer'}),
        Math.max(0, Math.min(PAGE_TIMEOUT_MS, deadline - Date.now())));
    };
    // A hosted preview is sandboxed (opaque origin): a call addressed to the app's origin never arrives, and the
    // answer comes from "null". So the answer must come from the very window asked, whatever its origin.
    const onMessage = event => {
      const message = event.data;
      if (event.source === frame.contentWindow && message?.type === 'amphion.tool.result' && message.id === id) {
        done(message.result && typeof message.result === 'object' ? message.result : {ok: false, error: 'no result'});
      }
    };
    const onLoad = () => {
      ask();
      wait();
    };
    window.addEventListener('message', onMessage);
    frame.addEventListener('load', onLoad);
    wait();
    if (frame.dataset.loading !== '1') ask();
  });
}

/** Orders computers: demo workspaces first, in demo order. */
export function demoRank(agent) {
  return demoWorkspace(agent)?.order ?? Number.MAX_SAFE_INTEGER;
}

/** Puts a demo workspace's starter files back. */
export async function resetWorkspace(name) {
  if (transport.reset) await transport.reset(name);
  else {
    const response = await transport.request(`/demo/workspaces/${encodeURIComponent(name)}/reset`, {method: 'POST'});
    if (!response.ok) throw new Error(t('reset.failed', {status: response.status}));
  }
  resetSince.add(name);
}

async function getJson(url) {
  const response = await transport.request(url, {cache: 'no-store'});
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

async function getText(name, path) {
  const response = await transport.request(`/demo/workspaces/${encodeURIComponent(name)}/file?path=${encodeURIComponent(path)}`,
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

/** Keeps the rendered page mounted while the viewer browses its source files. */
export class WorkspacePreview {
  /**
   * @param {HTMLElement} root
   * @param {{confirmReset: (workspace) => Promise<boolean>, icon: (name) => Element, onNavigate?: () => void, sourcePane?: HTMLElement}} options
   *   onNavigate: the coding agent just showed a page (the caller may bring the view into sight)
   */
  constructor(root, {confirmReset, icon, onNavigate, onTools, sourcePane}) {
    this.root = root;
    this.confirmReset = confirmReset;
    this.onNavigate = onNavigate;
    this.onTools = onTools;
    this.workspace = undefined;
    root.replaceChildren();
    this.sources = sourcePane ?? element('div', 'source-pane');
    this.sources.hidden = true;
    if (!sourcePane) {
      const switcher = element('div', 'preview-switcher');
      for (const [value, label] of [['page', t('tab.page')], ['sources', t('tab.sources')]]) {
        const choice = element('label');
        const input = element('input');
        input.type = 'radio';
        input.name = root.id + '-view';
        input.checked = value === 'page';
        if (input.checked) this.pageChoice = input;
        input.addEventListener('change', () => this.showSources(value === 'sources'));
        choice.append(input, label);
        switcher.append(choice);
      }
      root.append(switcher);
    }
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
    this.openLink = button('external-link', t('action.open'));
    this.resetButton = button('rotate-ccw', t('action.reset'), () => this.reset());
    actions.append(this.statusLine, button('refresh-cw', t('action.refresh'), () => this.refresh({reloadPage: true})), this.openLink,
      this.resetButton);
    this.filePicker = element('select', 'file-picker');
    this.filePicker.setAttribute('aria-label', t('files.pick'));
    this.filePicker.addEventListener('change', () => {
      this.file = this.filePicker.value;
      this.render();
    });
    const toolbar = element('div', 'source-toolbar');
    toolbar.append(this.filePicker, actions);
    this.body = element('div', 'preview-body');
    this.frame = element('iframe', 'preview-frame');
    if (transport.publicDemo) this.frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-downloads');
    this.frame.title = t('frame.title');
    this.frame.addEventListener('load', () => {
      delete this.frame.dataset.loading; // callPage waits for it
      if (this.appliedVoice) this.showAppliedVoice(this.appliedVoice);
    });
    this.code = element('pre', 'code-view');
    this.code.tabIndex = 0;
    this.image = element('img', 'preview-image');
    this.image.alt = '';
    this.note = element('p', 'preview-note');
    this.captionLine = element('div', 'preview-caption');
    this.captionLine.setAttribute('aria-hidden', 'true'); // the conversation tab carries the same words
    this.body.append(this.frame, this.captionLine);
    this.sources.append(toolbar, this.code, this.image, this.note);
    root.append(this.body);
    if (!sourcePane) root.append(this.sources);
  }

  get active() {
    return this.workspace !== undefined;
  }

  /** Shows the workspace of `agent`; hides the view when it is not a demo workspace. Returns whether shown. */
  show(agent) {
    return this.attach(demoWorkspace(agent));
  }

  /** A verified result from this computer's coding agent. Only the server-chosen call folder is addressable. */
  showCallProject(result) {
    if (!demo || !/^blank-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(result?.workspace)) return false;
    const entry = result.entry;
    if (typeof entry !== 'string' || !/\.html?$/i.test(entry) || /[\\?#%]/.test(entry)
        || entry.split('/').some(part => !part || part.startsWith('.')) || !/^[a-f0-9]{16}$/.test(result.revision)) return false;
    if (this.workspace?.name === result.workspace) {
      if (entry && entry !== this.page) this.goTo(entry);
      else void this.poll();
      return true;
    }
    const blank = demo.byName.get('blank');
    if (!blank) return false;
    return this.attach({...blank, name: result.workspace, source: 'call', tools: [], live: true}, entry);
  }

  attach(workspace, page = '') {
    if (workspace && workspace === this.workspace) return true;
    this.hide();
    if (!workspace) return false;
    Object.assign(this, {workspace, version: undefined, pageVersion: undefined, navSeq: undefined, page,
      files: [], texts: new Map(),
      changed: new Map(), unseen: new Set(), file: undefined});
    // One bounded history per preview. Never traverse the outer browser's history.
    this.trail = [];
    this.forwardTrail = [];
    if (workspace.name === 'fourhz' && workspace.pages?.length) {
      this.trackRoute = event => {
        if (event.source !== this.frame.contentWindow || event.data?.type !== 'amphion.preview.route') return;
        const route = event.data.page;
        // Remember a manual navigation only when it is a known scene route.
        if (typeof route === 'string' && route.startsWith('/') && !route.startsWith('//')
            && workspace.pages.some(entry => entry.page === route)) this.remember(route.slice(1));
      };
      window.addEventListener('message', this.trackRoute);
    }
    this.root.hidden = false;
    // Starters can be put back where each account has its own copy (live); a person's own folder never is.
    this.resetButton.hidden = (demoReadOnly() && !workspace.live) || workspace.source === 'local' || workspace.source === 'call';
    if (workspace.source === 'call' || transport.publicDemo) {
      this.frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-downloads');
    } else this.frame.removeAttribute('sandbox');
    this.frame.title = workspace.title;
    this.showSources(false);
    this.openLink.href = this.pageUrl(page);
    this.status('');
    if (workspace.source === 'call' && page) this.loadPage();
    if (workspace.source === 'call' && !page) {
      this.frame.srcdoc = language === 'zh-CN' ? '<p>Blank Project · 等待后台写入第一页…</p>'
        : '<p>Blank Project · Waiting for the first page…</p>';
      this.openLink.removeAttribute('href');
    }
    this.refresh({reloadPage: workspace.source !== 'call', fresh: resetSince.has(workspace.name)});
    // A folder on this computer changes as someone works in it (a coding agent, an editor): follow it like a demo's.
    if (!demoReadOnly() || workspace.live) this.timer = setInterval(() => this.poll(), POLL_MS);
    return true;
  }

  /** Only the server can confirm a change. Restore the last confirmed badge on page reload. */
  showAppliedVoice(voice) {
    if (this.workspace?.source !== 'demo' || this.workspace.name !== 'voice-cloning') return;
    this.appliedVoice = voice;
    this.frame.contentWindow?.postMessage({type: 'amphion.voice.applied', voice},
      this.frame.hasAttribute('sandbox') ? '*' : demo.origin);
  }

  hide() {
    this.appliedVoice = undefined;
    if (this.trackRoute) window.removeEventListener('message', this.trackRoute);
    this.trackRoute = undefined;
    this.trail = [];
    this.forwardTrail = [];
    clearInterval(this.timer);
    this.timer = undefined;
    this.workspace = undefined;
    this.busy = undefined;
    this.root.hidden = true;
    this.sources.hidden = true;
    this.frame.removeAttribute('src');
    this.frame.removeAttribute('srcdoc');
    this.captionLine.textContent = '';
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
      const outside = this.pageVersion !== undefined ? pageVersion !== this.pageVersion
        : workspace.source === 'call' && this.version !== undefined && version !== this.version;
      this.pageVersion = pageVersion;
      if (version !== this.version || (workspace.source === 'call' && !this.page)) await this.refresh({reloadPage: outside, announce: outside});
    } catch {
      // A missed poll is retried on the next tick.
    }
  }

  /** Reads the file list and every text file again, marks what changed, and reloads the page if asked. */
  async refresh({reloadPage = false, fresh = false, announce = false} = {}) {
    const workspace = this.workspace;
    if (!workspace || this.busy) return;
    this.busy = workspace;
    try {
      const listing = await getJson(`/demo/workspaces/${encodeURIComponent(workspace.name)}/files`);
      const files = listing.files.filter(f => f.kind !== 'other')
        .sort((a, b) => fileRank(a.path) - fileRank(b.path) || a.path.localeCompare(b.path));
      const texts = new Map();
      await Promise.all(files.filter(f => f.kind === 'text' && (files.length <= 40 || !f.path.includes('/') || this.texts.has(f.path))).map(async f => {
        texts.set(f.path, await getText(workspace.name, f.path).catch(() => undefined));
      }));
      if (workspace !== this.workspace) return;
      const edited = [];
      for (const [path, text] of texts) {
        const before = this.texts.get(path);
        if (text === undefined || this.version === undefined || text === before) continue;
        this.changed.set(path, before === undefined ? [0, text.split('\n').length] : changedLines(before, text));
        edited.push(path);
        if (this.sources.hidden || path !== this.file) this.unseen.add(path);
      }
      for (const path of this.unseen) if (!texts.has(path) && !files.some(f => f.path === path)) this.unseen.delete(path);
      Object.assign(this, {files, texts, version: listing.version});
      if (workspace.kind === 'build') await this.readTools(workspace, files, texts);
      if (workspace !== this.workspace) return;
      if (workspace.source === 'call' && !this.page) {
        const first = await resolveCallPreview(workspace.name);
        if (workspace !== this.workspace) return;
        if (first?.entry) this.goTo(first.entry);
      } else if (reloadPage) this.loadPage(fresh);
      if (announce && edited.length) {
        this.status(t('status.edited', {time: new Date().toLocaleTimeString(language, {hour12: false}),
          files: edited.join(t('list.separator'))}));
      }
      this.render();
    } catch {
      this.status(t('status.readFailed'));
    } finally {
      if (this.busy === workspace) this.busy = false;
    }
  }

  /**
   * A page built in a build workspace gains, changes or loses its tools.json (the coding agent wrote it, a reset took
   * it away): the workspace's tools follow, and onTools(workspace) lets a call on it change its tools too.
   */
  async readTools(workspace, files, texts) {
    let tools = [];
    if (files.some(f => f.path === 'tools.json')) {
      try {
        tools = pageTools(JSON.parse(texts.get('tools.json') ?? await getText(workspace.name, 'tools.json')));
      } catch {
        return; // still being written: the next poll reads it again
      }
    }
    if (JSON.stringify(tools) === JSON.stringify(workspace.tools)) return;
    workspace.tools = tools;
    this.onTools?.(workspace);
  }

  /** (Re)loads the page; `fresh` also clears what pages saved in the browser (after a reset). */
  loadPage(fresh = false) {
    if (fresh) resetSince.delete(this.workspace.name);
    // The current page (home unless the agent showed another), with a new query so the frame loads again, in the
    // interface's language (the demo pages read ?lang=en|zh).
    const url = new URL(this.pageUrl(this.page));
    url.searchParams.set('v', String(Date.now()));
    if (!url.searchParams.has('lang')) url.searchParams.set('lang', language === 'zh-CN' ? 'zh' : 'en');
    const path = url.pathname + url.search + url.hash;
    this.frame.src = fresh && !transport.previewUrl ? `${demo.origin}/__reset?next=${encodeURIComponent(path)}` : url.origin + path;
    this.frame.removeAttribute('srcdoc');
    this.frame.dataset.loading = '1';
    this.openLink.href = this.pageUrl(this.page);
  }

  /** Shows a page of the workspace (a path with optional ?lang= and #anchor) on the 页面 tab. */
  goTo(page, fromHistory = false) {
    if (this.workspace?.name === 'fourhz' && !fromHistory) this.remember(page);
    else this.page = page;
    this.showSources(false);
    this.loadPage();
    this.status(t('status.opened', {page: `${page.split('?')[0]}${page.includes('#') ? `#${page.split('#')[1]}` : ''}`}));
    this.onNavigate?.();
  }

  remember(page) {
    const route = value => {
      const url = new URL(value, 'http://localhost/');
      return url.pathname + url.hash;
    };
    if (route(this.page) !== route(page)) {
      this.forwardTrail = [];
      this.trail.push(this.page);
      if (this.trail.length > 50) this.trail.shift();
      this.page = page;
      this.openLink.href = this.pageUrl(page);
    } else if (page.includes('?')) this.page = page;
  }

  navigateHistory(direction) {
    if (this.workspace?.name !== 'fourhz' || !['back', 'forward'].includes(direction)) return false;
    const [from, to] = direction === 'back' ? [this.trail, this.forwardTrail] : [this.forwardTrail, this.trail];
    if (!from.length) return false;
    to.push(this.page);
    this.goTo(from.pop(), true);
    return true;
  }

  showSources(open) {
    this.sources.hidden = !open || !this.active;
    this.body.hidden = open;
    if (!open && this.pageChoice) this.pageChoice.checked = true;
    if (open && this.active) this.render();
  }

  /** A page's address in the preview: the root workspace (workspaces.json `root`) is the whole preview origin. */
  pageUrl(page) {
    if (transport.previewUrl) return transport.previewUrl(this.workspace, page);
    if (this.workspace.root) return `${demo.origin}/${page.replace(/^\/+/, '')}`;
    return `${demo.origin}/${this.workspace.name}/${page}`;
  }

  render() {
    if (this.sources.hidden) return;
    const file = this.files.find(f => f.path === this.file) ?? this.files[0];
    this.file = file?.path;
    this.unseen.delete(this.file);
    this.filePicker.replaceChildren(...this.files.map(({path}) =>
      new Option(this.unseen.has(path) ? path + ' •' : path, path, false, path === this.file)));
    this.filePicker.disabled = !file;
    this.code.hidden = file?.kind !== 'text';
    this.image.hidden = file?.kind !== 'image';
    this.note.hidden = !!file;
    if (!file) this.note.textContent = this.version === undefined ? t('note.loading') : t('note.none');
    if (file?.kind === 'image') this.image.src = `${this.pageUrl(file.path)}?v=${this.version}`;
    if (file?.kind === 'text') this.renderCode(file.path);
  }

  async renderCode(path) {
    const texts = this.texts;
    if (!texts.has(path)) {
      this.code.hidden = true;
      this.note.hidden = false;
      this.note.textContent = t('note.loading');
      const content = await getText(this.workspace.name, path).catch(() => undefined);
      if (texts !== this.texts || !this.active) return;
      texts.set(path, content);
      if (this.sources.hidden || this.file !== path) return;
      this.code.hidden = false;
      this.note.hidden = true;
    }
    const text = this.texts.get(path);
    if (text === undefined) {
      this.code.hidden = true;
      this.note.hidden = false;
      this.note.textContent = t('note.tooLarge');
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
      this.status(t('status.reset'));
    } catch (error) {
      this.status(error.message);
    }
  }

  status(text) {
    this.statusLine.textContent = text;
  }

  /** The model's current line, shown across the bottom of the page as subtitles (its end); '' clears it. */
  caption(text) {
    this.captionLine.textContent = subtitleTail(text);
  }
}

/** The end of a line as subtitles show it: from a sentence start, about two lines long, or its last words after "…". */
export function subtitleTail(text) {
  const line = String(text ?? '').trim();
  const max = /[㐀-鿿]/.test(line) ? 60 : 140;
  if (line.length <= max) return line;
  const start = line.length - max;
  const sentence = line.slice(start).search(/[。！？.!?]\s*\S/);
  if (sentence >= 0) return line.slice(start + sentence + 1).trim();
  const space = line.indexOf(' ', start);
  return `…${line.slice(space >= 0 && space - start < 24 ? space + 1 : start)}`;
}

/** In a page-tools-only call, a trailing delegate can echo a question the model has just answered.
 * Check for answer details that the retrieved page confirms and that were absent from the question. */
export function siteAnswerAlreadySpoken(question, request, spoken, evidence) {
  const normalize = s => (s ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const compact = s => normalize(s).replaceAll(' ', '');
  if (!question || !request || !evidence || !/[。.!！]\s*$/u.test(spoken)) return false;
  const query = compact(question), lookup = compact(request);
  if (query !== lookup) {
    // ASR may collapse the opening 这个 into one syllable. Keep the referent and the rest of the question exact.
    const rest = lookup.match(/^这个(\p{Script=Han}{6,})$/u)?.[1];
    if (!rest || query.replace(/^[这着个各具]/u, '') !== rest) return false;
  }
  // A promise to look something up still needs the result, including when it mentions a known fact.
  if (/查一下|查一查|查查|看看|找一下|确认一下|稍等|等一下|让我|我来查|我会|let me|i['’]ll|i will|i(?:['’]m| am) (?:checking|looking)|one moment|hold on/iu.test(spoken)) return false;
  const source = normalize(evidence);
  const asked = normalize(question);
  const words = normalize(spoken).split(' ');
  for (let i = 2; i < words.length; i++) {
    const phrase = words.slice(i - 2, i + 1).join(' ');
    if (/^[a-z][a-z0-9 -]{9,}$/u.test(phrase) && source.includes(phrase) && !asked.includes(phrase)) return true;
  }
  const site = compact(evidence), answer = compact(spoken);
  // Chinese names and titles can differ only in punctuation or spaces between the model and the page.
  for (const match of answer.matchAll(/(?=(\p{Script=Han}{6}))/gu)) {
    if (site.includes(match[1]) && !query.includes(match[1])) return true;
  }
  // A spoken affiliation can reorder the campus name or add 的 before a title.
  // Require two independent details close together in a single source sentence.
  const passages = evidence.split(/[。！？!?；;\n]/u).map(compact);
  for (const match of answer.matchAll(/(?=(\p{Script=Han}{4}))/gu)) {
    const first = match[1];
    if (query.includes(first)) continue;
    const nearby = answer.slice(match.index + first.length, match.index + first.length + 16);
    for (const tail of nearby.matchAll(/(?=(\p{Script=Han}{3}))/gu)) {
      const second = tail[1];
      if (first.includes(second) || query.includes(second)) continue;
      // Both fragments contain Han characters only, so they are literal regex text.
      const pair = new RegExp(first + '.{0,16}' + second, 'u');
      if (passages.some(line => pair.test(line))) return true;
    }
  }
  return false;
}
