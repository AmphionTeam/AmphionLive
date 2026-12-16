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

it('advertises scroll and back only in the browsing scene', async () => {
  const names = workspace => demoSessionTools({workspace}).map(t => t.name);
  expect(names('fourhz')).toEqual(['show_page', 'read_page', 'search_site', 'scroll', 'go_back']);
  expect(names('other')).toEqual(['show_page', 'read_page', 'search_site']);
  expect(demoVoiceInstructions(agent).join(' ')).toContain('go_back');
  expect(await runDemoTool({workspace: 'other'}, {name: 'go_back'})).toBeNull();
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
    workspace: {name: 'fourhz'}, page: 'index.html', openLink: {}, pageUrl: p => p, trail: [],
    goTo: vi.fn((page, back) => { expect(back).toBe(true); view.page = page; }),
  });
  const back = (args = {}) => runDemoTool(agent, {name: 'go_back', arguments: args}, '', null, null, () => view.goBack());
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
  for (let i = 0; i < 53; i++) view.remember('guide.html#' + i);
  expect(view.trail).toHaveLength(50);
  view.workspace.name = 'other';
  expect(view.goBack()).toBe(false);
});