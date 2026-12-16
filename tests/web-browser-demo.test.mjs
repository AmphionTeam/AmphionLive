import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {demoSessionTools, demoVoiceInstructions, loadDemoWorkspaces, runDemoTool, WorkspacePreview}
  from '../harness/hosts/web/workspace-preview.js';

const agent = {workspace: 'fourhz'};
beforeEach(async () => {
  vi.stubGlobal('location', {protocol: 'http:', hostname: 'localhost'});
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
    preview_port: 8799, read_only: true,
    workspaces: ['fourhz', 'other'].map(name => ({name, pages: [{page: 'index.html'}, {page: 'guide.html'}]})),
  })));
  await loadDemoWorkspaces();
});
afterEach(() => vi.unstubAllGlobals());

it.each(['', '/demo-preview/preview-ticket'])('scrolls inside the frame and reports only site routes under %s', prefix => {
  const config = readFileSync(new URL('../demos/workspaces/fourhz/runtime-config.js', import.meta.url), 'utf8');
  const parent = {postMessage: vi.fn()};
  const handlers = {};
  const root = {clientHeight: 100, scrollHeight: 500, scrollTop: 0,
    scrollBy({top}) { this.scrollTop = Math.max(0, Math.min(400, this.scrollTop + top)); }};
  const location = {pathname: prefix + '/billing/'};
  runInNewContext(config, {
    window: {parent}, parent, location, document: {scrollingElement: root, head: {}},
    MutationObserver: class { observe() {} },
    addEventListener: (name, fn) => { handlers[name] = fn; },
  });
  handlers.pageshow();
  expect(parent.postMessage).toHaveBeenCalledWith({type: 'amphion.preview.route', page: '/billing/'}, '*');
  location.pathname = prefix + '/';
  handlers.popstate();
  expect(parent.postMessage).toHaveBeenLastCalledWith({type: 'amphion.preview.route', page: '/'}, '*');
  const scroll = (source, direction) => handlers.message({source, data: {
    type: 'amphion.tool', id: 's', name: 'scroll', arguments: {direction},
  }});
  scroll({}, 'down');
  scroll(parent, 'sideways');
  expect(root.scrollTop).toBe(0);
  scroll(parent, 'down');
  expect(root.scrollTop).toBe(82);
  scroll(parent, 'up');
  expect(root.scrollTop).toBe(0);
  scroll(parent, 'up');
  expect(parent.postMessage).toHaveBeenLastCalledWith({type: 'amphion.tool.result', id: 's',
    result: {ok: true, direction: 'up', moved: false, edge: 'top'}}, '*');
});

it('advertises scrolling and history only in the browsing scene', async () => {
  const names = workspace => demoSessionTools({workspace}).map(t => t.name);
  expect(names('fourhz')).toEqual(['show_page', 'read_page', 'search_site', 'scroll', 'go_back', 'go_forward']);
  expect(names('other')).toEqual(['show_page', 'read_page', 'search_site']);
  for (const name of ['scroll', 'go_back', 'go_forward']) {
    for (const delegating of [true, false]) expect(demoVoiceInstructions(agent, delegating).join(' ')).toContain(name);
    expect(await runDemoTool({workspace: 'other'}, {name})).toBeNull();
  }
});

it('targets the active preview, ignores a different window, and rejects unsupported arguments', async () => {
  const frame = Object.assign(new EventTarget(), {
    dataset: {}, getAttribute: () => '/demo/fourhz/', hasAttribute: () => false,
    contentWindow: {
      postMessage: vi.fn((message, origin) => {
        expect(origin).toBe('http://localhost:8799');
        expect(message.type).toBe('amphion.tool');
        expect(message.name).toBe('scroll');
        const respond = (source, result) => window.dispatchEvent(Object.assign(new Event('message'), {
          source, data: {type: 'amphion.tool.result', id: message.id, result},
        }));
        respond({}, {error: 'wrong frame'});
        respond(frame.contentWindow, {ok: true, direction: message.arguments.direction});
      }),
    },
  });
  const scroll = args => runDemoTool(agent, {name: 'scroll', arguments: args}, '', frame);
  for (const direction of ['up', 'down']) expect(await scroll({direction})).toEqual({ok: true, direction});
  for (const args of [{direction: 'left'}, {direction: 'down', page: 'index.html'}, [], {}, 'up']) {
    expect(await scroll(args)).toHaveProperty('error');
  }
  expect(frame.contentWindow.postMessage).toHaveBeenCalledTimes(2);
});

it('uses a bounded preview history without navigating the host or adding duplicate reloads', async () => {
  const view = Object.assign(Object.create(WorkspacePreview.prototype), {
    workspace: {name: 'fourhz'}, page: 'index.html', openLink: {}, pageUrl: p => p, trail: [], forwardTrail: [],
    goTo: vi.fn((page, back) => { expect(back).toBe(true); view.page = page; }),
  });
  const move = (name, args = {}) => runDemoTool(agent, {name, arguments: args}, '', null, null,
    direction => view.navigateHistory(direction));
  const back = args => move('go_back', args);
  const forward = args => move('go_forward', args);
  expect(await forward()).toHaveProperty('error');
  expect(await back()).toHaveProperty('error');
  view.remember('guide.html?lang=en');
  view.remember('guide.html?lang=zh');
  view.remember('guide.html?lang=zh#billing');
  expect(await back({url: 'bad'})).toHaveProperty('error');
  expect(await back()).toEqual({ok: true, back: true});
  expect(view.page).toBe('guide.html?lang=zh');
  expect(await back()).toEqual({ok: true, back: true});
  expect(view.page).toBe('index.html');
  expect(await back()).toHaveProperty('error');
  expect(await forward({url: 'bad'})).toHaveProperty('error');
  expect(await forward()).toEqual({ok: true, forward: true});
  expect(view.page).toBe('guide.html?lang=zh');
  // The frame announcing its route, or a language refresh, must preserve Forward.
  view.remember('guide.html');
  view.remember('guide.html?lang=en');
  expect(await forward()).toEqual({ok: true, forward: true});
  expect(view.page).toBe('guide.html?lang=zh#billing');
  expect(await forward()).toHaveProperty('error');
  expect(await back()).toEqual({ok: true, back: true});
  view.remember('index.html');
  expect(await forward()).toHaveProperty('error');
  expect(view.page).toBe('index.html');
  for (let i = 0; i < 53; i++) view.remember('guide.html#' + i);
  expect(view.trail).toHaveLength(50);
  expect(view.navigateHistory('back')).toBe(true);
  expect(view.navigateHistory('reload')).toBe(false);
  view.workspace.name = 'other';
  expect(view.navigateHistory('back')).toBe(false);
  expect(view.navigateHistory('forward')).toBe(false);
});
