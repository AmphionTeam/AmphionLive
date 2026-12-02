// harness/hosts/web/app.js, local delegation: the line telling the model what the agent on this computer reaches, and
// the check-ins ("Are you still there?") that the model answers itself instead of handing them to a running task.
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {expect, it} from 'vitest';

const app = readFileSync(new URL('../harness/hosts/web/app.js', import.meta.url), 'utf8');
const slice = (from: string, to: string) => app.slice(app.indexOf(from), app.indexOf(to, app.indexOf(from)));
const context: Record<string, any> = {};
runInNewContext(`${slice('function localAgentLine(', '\n}\n')}\n}\n${slice('const CHECK_IN = ', '/** The card')}
this.localAgentLine = localAgentLine; this.isCheckIn = isCheckIn; this.latestNote = latestNote;
this.progressReply = progressReply;`, context);

it('tells the model what the agent reaches, the apps only where Codex has them', () => {
  const codex = context.localAgentLine({host: 'codex', apps: true});
  expect(codex).toMatch(/^Your background agent is Codex CLI on the user's computer/);
  expect(codex).toContain("signed-in Chrome and desktop apps");
  expect(codex).not.toContain('Notion');
  expect(codex).toContain('Never refuse such a request yourself.');
  expect(context.localAgentLine({host: 'pi', apps: false})).not.toContain('Chrome');
  expect(context.localAgentLine({host: 'pi'})).toContain('notes, apps, accounts');
});

it('knows a check-in from a new instruction', () => {
  for (const text of ['Are you still there?', "I'm still there.", 'Hello, are you still there', 'Any updates?', '你还在吗？',
    '进度怎么样了', '还要多久', '好了吗呀']) expect(context.isCheckIn(text), text).toBe(true);
  for (const text of ['Check my Notion', 'make it blue', 'Are you sure about the color?', '再加一个标题'])
    expect(context.isCheckIn(text), text).toBe(false);
});

it('answers a check-in with the latest step and the note the agent wrote before it', () => {
  const note = context.latestNote('I read the README.\n\nNow I am fixing the failing test in app.js.');
  expect(note).toBe('Now I am fixing the failing test in app.js.');
  expect(context.latestNote('x'.repeat(300))).toBe(`…${'x'.repeat(200)}`);
  expect(context.progressReply('npm test', note)).toBe('progress\nThe task is still running; there is no result yet.\n'
    + "Latest step: npm test\nThe agent's latest note: Now I am fixing the failing test in app.js.\n"
    + 'Answer the user about its progress briefly; do not hand it over again or say it is done.');
  expect(context.progressReply('', '')).not.toContain('Latest step');
});
