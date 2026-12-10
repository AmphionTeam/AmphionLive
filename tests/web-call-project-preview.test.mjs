import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {expect, it, vi} from 'vitest';

const app = readFileSync(new URL('../harness/hosts/web/app.js', import.meta.url), 'utf8');
const watch = app.slice(app.indexOf('function showCompletedPreview('), app.indexOf('function renderTask('));

function setup(resolveCallPreview) {
  const call = {previewProject: 'blank-project', plan: {target: {kind: 'plain'}}};
  const card = {status: 'done', live: false, el: {append: vi.fn()}};
  const preview = {active: false, attach: vi.fn(() => { preview.active = true; })};
  const show = vi.fn();
  const context = {call, preview, resolveCallPreview, view: 'help', show, $: () => ({}), selectPane: vi.fn(),
    setPreviewMode: vi.fn(), tr: x => x, node: () => ({addEventListener: vi.fn()})};
  runInNewContext(watch, context);
  return {call, card, preview, show, foreground: () => context.showCompletedPreview(call, card),
    watch: files => context.watchCallProject(call, card, files)};
}

it('leaves a hosted lookup in Chat even if the service issues a ticket for an empty project', async () => {
  const {watch, preview, call, show} = setup(vi.fn().mockResolvedValue({ticket: 'workspace-ticket', entry: null}));
  await watch();
  expect(preview.attach).not.toHaveBeenCalled();
  expect(call.agent).toBeUndefined();
  expect(show).not.toHaveBeenCalled();
});

it('opens the first verified page while the coding task is still running', async () => {
  const {watch, preview, card, show, foreground} = setup(vi.fn().mockResolvedValue({ticket: 'workspace-ticket', entry: 'index.html'}));
  card.live = true;
  card.status = 'running';
  await watch();
  expect(preview.attach).toHaveBeenCalledWith(expect.objectContaining({name: 'blank-project'}), 'index.html');
  expect(card.previewed).toBe(true);
  expect(show).not.toHaveBeenCalled();
  card.status = 'done';
  foreground();
  foreground();
  expect(show).toHaveBeenCalledTimes(1);
  expect(show).toHaveBeenCalledWith('talking');
});

it('checks the final page when a task ends during an in-flight empty preview request', async () => {
  let unblock;
  const first = new Promise(resolve => { unblock = resolve; });
  const probe = vi.fn().mockReturnValueOnce(first).mockResolvedValueOnce({ticket: 'workspace-ticket', entry: 'site.html'});
  const {watch, preview, card} = setup(probe);
  card.live = true;
  const result = watch();
  card.live = false;
  await watch([{path: 'amphion-demo-workspaces/blank-project/site.html'}]);
  unblock({ticket: 'workspace-ticket', entry: null});
  await result;
  expect(probe).toHaveBeenLastCalledWith('blank-project', 'site.html');
  expect(preview.attach).toHaveBeenCalledTimes(1);
});

it('does not reopen a previously attached project when a later lookup finishes', async () => {
  const probe = vi.fn();
  const {watch, call, preview} = setup(probe);
  call.agent = {callProject: {name: 'blank-project'}};
  await watch();
  expect(probe).not.toHaveBeenCalled();
  expect(preview.attach).not.toHaveBeenCalled();
});
