// harness/hosts/web/app.js, hand-offs the page drops itself: a request about the assistant's own voice (the page
// changes it) and a hand-off of nothing but the page's own notes. H20 rec 20261204-230908: both reached the local agent,
// which answered "no audio arrived" and "nothing to act on" after the voice had already changed.
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {expect, it} from 'vitest';

const app = readFileSync(new URL('../harness/hosts/web/app.js', import.meta.url), 'utf8');
const slice = (from: string, to: string) => app.slice(app.indexOf(from), app.indexOf(to, app.indexOf(from)));
const context: Record<string, any> = {};
runInNewContext(`${slice('const NOT_ASSISTANT_VOICE = ', 'function noteDoneHere(')}
this.VOICE_REQUEST = VOICE_REQUEST; this.onlyNotes = onlyNotes;`, context);

it('knows a request about the assistant voice from a page voice feature', () => {
  for (const text of ['Okay, uh, while that runs I want to give you a new voice. I will paste an audio file.',
    'And change your voice please.', "Let's switch the voice.", 'Try your new voice.', '我想给你换一个新的声音', '给你一个新的声音'])
    expect(context.VOICE_REQUEST.test(text), text).toBe(true);
  for (const text of ['Add voice control to this game.', 'Give you a new voice command for jumping.',
    'Make the robot speak with a new voice', 'Give the player voice commands.', '用声音控制这个游戏'])
    expect(context.VOICE_REQUEST.test(text), text).toBe(false);
});

it('drops a hand-off of only notes, named or copied out', () => {
  const note = '(Not a request: the user pasted audio, whisper.wav, 6 s of one person speaking. Nothing to hand off.)';
  const texts = [{text: 'Add voice control to this game.', note: false}, {text: note, note: true}];
  expect(context.onlyNotes(note, texts)).toBe(true);
  expect(context.onlyNotes(`  ${note}\n`, texts)).toBe(true);
  expect(context.onlyNotes('[paste #2]', texts)).toBe(true);
  expect(context.onlyNotes('[paste #1]', texts)).toBe(false);
  expect(context.onlyNotes(`${note} Use it for the game music.`, texts)).toBe(false);
  expect(context.onlyNotes('Add voice control to this game.', texts)).toBe(false);
  expect(context.onlyNotes('Make it blue', [])).toBe(false);
});
