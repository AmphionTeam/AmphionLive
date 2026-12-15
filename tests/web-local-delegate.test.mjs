import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {expect, it, vi} from 'vitest';

const app = readFileSync(new URL('../harness/hosts/web/app.js', import.meta.url), 'utf8');
const routing = app.slice(app.indexOf('const DONE_HERE_MS ='), app.indexOf('async function followLocalTasks('));

function setup() {
  const call = {computer: {kind: 'local', host: 'pi'}, localTask: 'running'};
  const cancelLocalTask = vi.fn();
  const submit = vi.fn().mockResolvedValue({task_id: 'next'});
  const run = runInNewContext(routing + '\nrunClientTool', {
    call, cancelLocalTask, controlApi: {call: submit}, followLocalTasks: vi.fn(),
    toolCaption: vi.fn(), tr: key => key, withUserTexts: text => text,
  });
  return {run: frame => run(call, {}, frame), cancelLocalTask, submit};
}

it.each(['task', 'interrupt', 'cancel'])('treats a steer-marked %s as a local instruction', async kind => {
  const {run, cancelLocalTask, submit} = setup();
  const text = 'Update the README.';
  await run({name: 'delegate', delegate_mode: 'steer', arguments: {kind, text}});
  expect(cancelLocalTask).not.toHaveBeenCalled();
  expect(submit).toHaveBeenCalledWith('POST', '/control/agents/pi/tasks', expect.objectContaining({text}));
});

it('still filters page-only requests under steer and honors typed cancellation', async () => {
  const {run, cancelLocalTask, submit} = setup();
  await run({name: 'delegate', delegate_mode: 'steer', arguments: {kind: 'cancel', text: 'Change your voice.'}});
  expect(cancelLocalTask).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
  await run({name: 'delegate', arguments: {kind: 'cancel', text: 'Stop the task.'}});
  expect(cancelLocalTask).toHaveBeenCalledWith('running');
  expect(submit).not.toHaveBeenCalled();
});
