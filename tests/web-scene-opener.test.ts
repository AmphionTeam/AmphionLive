// harness/hosts/web/app.js, sceneOpener: the line the model reads when a call switches to a site or a game, so it greets
// the user there. Delegation on attaches the agent on this computer (pageToolsOnly false) since 18a2bb9, and the Four
// Hertz switch went silent (H20 rec 20261204-233412): the opener goes by the scene, not by the agent.
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {expect, it, vi} from 'vitest';
import {sceneGreeting} from '../harness/hosts/web/scene-greetings.js';

const app = readFileSync(new URL('../harness/hosts/web/app.js', import.meta.url), 'utf8');
const slice = (from: string, to: string) => app.slice(app.indexOf(from), app.indexOf(to, app.indexOf(from)));
const context: Record<string, any> = {sceneGreeting, spokenTitle: (w: any) => w.title};
runInNewContext(`${slice('function sceneOpener(', '/** The switch itself')}\nthis.sceneOpener = sceneOpener;`, context);

const site = {title: 'Four Hertz, fourhz.ai', pages: ['/'], game: false};
const plan = (workspace: any, extra = {}) => ({target: {workspace}, promptLanguage: 'en', ...extra});

it('greets in a site with or without an agent attached', () => {
  for (const pageToolsOnly of [true, false])
    expect(context.sceneOpener(plan(site, {pageToolsOnly}))).toMatch(/^\(The call moved to Four Hertz, fourhz\.ai, a website/);
  expect(context.sceneOpener(plan(site, {promptLanguage: 'zh'}))).toMatch(/^（通话切换到了 Four Hertz/);
});

it('says what a game offers, and stays quiet in a build scene or on a store line', () => {
  const game = {title: 'Voice Cloning', pages: [], game: true, interact: 'ask for a voice'};
  expect(context.sceneOpener(plan(game))).toContain('what they can do there: ask for a voice');
  expect(context.sceneOpener(plan({title: 'Blank project', pages: [], game: false, kind: 'build'}))).toBe('');
  expect(context.sceneOpener(plan(site, {service: {name: 'Harbor Burgers'}}))).toBe('');
});

it('uses no model opener when a call enters About', () => {
  expect(context.sceneOpener(plan(undefined, {target: {help: true}}))).toBe('');
});

it('uses the recorded greeting instead of a model turn in the four starter scenes', () => {
  for (const name of ['fourhz', 'robot-yard', 'voice-cloning', 'blank']) {
    for (const language of ['en', 'zh']) {
      expect(context.sceneOpener(plan({...site, name}, {promptLanguage: language}))).toBe('');
      const {file, text} = sceneGreeting(name, language)!;
      expect(text.length).toBeGreaterThan(0);
      const audio = readFileSync(new URL(`../harness/hosts/web/greetings/${file}.pcm`, import.meta.url));
      expect(audio.length).toBeGreaterThan(96000);
      expect(audio.length % 960).toBe(0);
    }
  }
});

it('holds microphone silence during a recorded welcome and keeps the first spoken input', () => {
  const session = {ready: true, sendAudio: vi.fn(), sendText: vi.fn(() => true)};
  const audio = {onPcm: (_: number) => {}, onLevel: (_: number) => {}};
  const call = {audio, session, readyAt: 1, openingAudio: [] as number[] | undefined};
  const microphone: Record<string, any> = {call, orb: {level: vi.fn()}, updatePill: vi.fn(),
    VOICE_RMS: 0.02, VOICE_MIN_MS: 250, REQUEST_MIN_MS: 600, VOICE_HOLD_MS: 700};
  runInNewContext([
    slice('function sendCallAudio(', 'function connect('),
    slice('function noteVoice(', '/** A caption arrived'),
    'this.wireAudio = wireAudio; this.sendRespondingText = sendRespondingText;',
  ].join('\n'), microphone);
  microphone.wireAudio(call);
  for (let packet = 0; packet < 10; packet++) audio.onPcm(packet);
  audio.onLevel(0.001);
  expect(session.sendAudio).not.toHaveBeenCalled();
  audio.onLevel(0.04);
  expect(session.sendAudio.mock.calls.flat()).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
  audio.onPcm(10);
  expect(session.sendAudio).toHaveBeenLastCalledWith(10);

  call.openingAudio = [11];
  microphone.sendRespondingText(call, 'Move right');
  expect(session.sendText).toHaveBeenCalledWith('Move right', undefined);
  expect(call.openingAudio).toBeUndefined();
  expect(session.sendAudio).toHaveBeenLastCalledWith(10);
  audio.onPcm(12);
  expect(session.sendAudio).toHaveBeenLastCalledWith(12);
});
