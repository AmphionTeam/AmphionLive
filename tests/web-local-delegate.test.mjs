import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {expect, it, vi} from 'vitest';

const app = readFileSync(new URL('../harness/hosts/web/app.js', import.meta.url), 'utf8');
const routing = app.slice(app.indexOf('const DONE_HERE_MS ='), app.indexOf('async function followLocalTasks('))
  + app.slice(app.indexOf('const CHECK_IN = '), app.indexOf('async function runFolderTool('));

function setup() {
  const call = {computer: {kind: 'local', host: 'pi'}, localCall: 'call-1', localLive: true,
    localTasks: new Map([['running', {live: true}]])};
  const submit = vi.fn().mockResolvedValue({task_id: 'running'});
  const session = {sendToolResult: vi.fn()};
  const withUserTexts = vi.fn(text => text);
  const {runClientTool, cancelLocalTask} = runInNewContext(routing + '\n({runClientTool, cancelLocalTask})', {
    call, controlApi: {call: submit}, followLocalTasks: vi.fn(),
    toolCaption: vi.fn(), tr: key => key, withUserTexts,
  });
  return {run: frame => runClientTool(call, session, {name: 'delegate', ...frame}), cancelLocalTask, submit, session, withUserTexts};
}

it.each([
  {arguments: {text: 'Update the README.'}},
  {arguments: {kind: 'task', text: 'Update the README.'}},
  {arguments: {kind: 'interrupt', text: 'Fix the tests instead.'}},
  {arguments: {kind: 'cancel', text: 'Stop the task.'}},
  {arguments: {kind: 'cancel', text: 'Stop the task.'}, delegate_mode: 'steer'},
])('passes the text of %j to the local agent', async frame => {
  const {run, submit} = setup();
  await run(frame);
  expect(submit).toHaveBeenCalledTimes(1);
  expect(submit).toHaveBeenCalledWith('POST', '/control/agents/pi/tasks',
    {call: 'call-1', text: frame.arguments.text, workspace: undefined});
});

it('rejects malformed calls before consuming pending pastes', async () => {
  const {run, submit, withUserTexts} = setup();
  for (const text of [undefined, '   ', 123]) await run({arguments: {kind: 'cancel', text}});
  await run({arguments: {kind: 'run', text: 'Start it.'}});
  expect(withUserTexts).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
});

it('applies the same local filters even when the model predicts cancel', async () => {
  const {run, submit, session} = setup();
  await run({arguments: {kind: 'cancel', text: 'Change your voice.'}});
  await run({arguments: {kind: 'cancel', text: 'Any updates?'}});
  expect(submit).not.toHaveBeenCalled();
  expect(session.sendToolResult).toHaveBeenCalledWith(expect.stringMatching(/^progress\n/));
});

it('sends an explicit Stop for the selected task', () => {
  const {cancelLocalTask, submit} = setup();
  expect(cancelLocalTask('running')).toBe(true);
  expect(submit).toHaveBeenCalledWith('POST', '/control/agents/tasks/running/cancel', {});
});
