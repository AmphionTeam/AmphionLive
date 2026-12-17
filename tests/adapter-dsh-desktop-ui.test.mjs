import {expect, it} from 'vitest';
import interactions from '../harness/hosts/dsh/desktop/interactions.cjs';
import position from '../harness/hosts/dsh/desktop/position.cjs';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {petMessages} from '../harness/hosts/dsh/desktop/messages.mjs';
const {PetGesture} = interactions;
const t = petMessages('en');
const voiceActions = (view, pending) => interactions.voiceActions(view, pending, t);
const primaryVoiceAction = (view, pending) => interactions.primaryVoiceAction(view, pending, t);

it('persists placement and recovers an unplugged monitor without losing negative display coordinates', () => {
  const dir = mkdtempSync(join(tmpdir(), 'amphionlive-position-'));
  try {
    const file = join(dir, 'position.json');
    expect(position.loadPosition(file)).toBeNull();
    position.savePosition(file, [-900, 100]);
    const saved = position.loadPosition(file);
    const main = {x:0, y:25, width:1440, height:875};
    const external = {x:-1200, y:0, width:1200, height:900};
    expect(position.visiblePosition(saved, [220,260], [main,external])).toEqual([-900,100]);
    expect(position.visiblePosition(saved, [220,260], [main])).toEqual([0,100]);
    expect(position.visiblePosition([2000,1000], [220,260], [main])).toEqual([1220,640]);
  } finally { rmSync(dir, {recursive:true}); }
});

it('keeps the pet position under the folder the host passes and only reads the files of earlier versions', () => {
  const home = '/home/me';
  expect(position.positionFiles(undefined, home)).toEqual({
    dir: '/home/me/.dsh/amphionlive-desktop',
    file: '/home/me/.dsh/amphionlive-desktop/position.json',
    fallbacks: ['/home/me/.dsh/livecode-desktop/position.json'],
  });
  expect(position.positionFiles('/home/me/.other-dsh-app/amphionlive-desktop', home)).toEqual({
    dir: '/home/me/.other-dsh-app/amphionlive-desktop',
    file: '/home/me/.other-dsh-app/amphionlive-desktop/position.json',
    fallbacks: ['/home/me/.dsh/amphionlive-desktop/position.json', '/home/me/.dsh/livecode-desktop/position.json'],
  });
});

it('offers only lifecycle-appropriate voice actions and blocks repeated pending commands', () => {
  const enabled = (lifecycle, talkMode='open', pending=false) => voiceActions({lifecycle,talkMode},pending).filter(x=>x.enabled).map(x=>x.action);
  expect(enabled('off')).toEqual(['start']);
  expect(enabled('connecting')).toEqual(['stop']);
  expect(enabled('stopping')).toEqual([]);
  expect(enabled('on')).toEqual(['mute','stop']);
  expect(enabled('on','push')).toEqual(['listen','mute','stop']);
  expect(voiceActions({lifecycle:'on', talkMode:'open', status:{muted:true}}, false).map(x=>x.action)).toContain('unmute');
  expect(enabled('off','open',true)).toEqual([]);
});

it('keeps startup cancellation available and makes the primary click stop active voice', () => {
  const connecting = {lifecycle:'connecting', talkMode:'open'};
  expect(primaryVoiceAction({lifecycle:'off'}, null)?.action).toBe('start');
  expect(primaryVoiceAction({lifecycle:'on', talkMode:'open'}, null)?.action).toBe('stop');
  expect(primaryVoiceAction(connecting, 'start')?.action).toBe('stop');
  expect(primaryVoiceAction(connecting, 'stop')).toBeNull();
  expect(primaryVoiceAction({lifecycle:'stopping'}, 'start')).toBeNull();
  expect(primaryVoiceAction({lifecycle:'off'}, 'start')).toBeNull();
  expect(primaryVoiceAction(null, null)).toBeNull();
});

it('moves the pet after a threshold and never treats a return-to-origin drag as a click', () => {
  const gesture = new PetGesture({x:300,y:200}, [100,100]);
  expect(gesture.move({x:302,y:202})).toBeNull();
  expect(gesture.moved).toBe(false);
  expect(gesture.move({x:350,y:220})).toEqual([150,120]);
  expect(gesture.move({x:300,y:200})).toEqual([100,100]);
  expect(gesture.moved).toBe(true);
});

import {Transcript} from '../harness/hosts/dsh/desktop/transcript.mjs';
it('retains both live speakers until confirmed and merges history without duplication across sessions', () => {
  const transcript = new Transcript(t);
  transcript.select('a');
  transcript.caption({role:'user', text:'你好'});
  transcript.caption({role:'assistant', text:'你好，有什么可以帮你？'});
  const lines = [...transcript.live];
  expect(lines.map(x=>x.role)).toEqual(['user','assistant']);
  const value = {sessionId:'a',page:{records:[{seq:10,note:{kind:'exchange',data:{lines}}}],beforeSeq:10,complete:false}};
  transcript.merge(value);
  expect(transcript.live).toEqual([]);
  transcript.caption({role:'assistant',text:lines[1].text});
  expect(transcript.live).toEqual([]);
  transcript.merge(value);
  expect(transcript.rows()).toEqual(lines);
  transcript.merge({sessionId:'a',older:true,page:{records:[{seq:2,note:{kind:'exchange',data:{lines:[{role:'user',text:'早前'}]}}}],beforeSeq:2,complete:true}});
  transcript.merge(value);
  expect(transcript.rows()[0].text).toBe('早前');
  expect(transcript.complete).toBe(true);
  transcript.select('b');
  expect(transcript.merge(value)).toBe(false);
  expect(transcript.rows()).toEqual([]);
  expect(transcript.live).toEqual([]);
});

it('settles truncated captions and keeps routine mode notices out of the conversation', () => {
  const transcript = new Transcript(t);
  transcript.select('a');
  transcript.caption({role:'assistant',text:'…后半句',truncated:true});
  transcript.merge({sessionId:'a',page:{records:[{seq:1,note:{kind:'notice',data:{level:'info',message:'mode changed'}}},{seq:2,note:{kind:'exchange',data:{lines:[{role:'assistant',text:'前半句后半句'}]}}}],beforeSeq:1,complete:true}});
  expect(transcript.live).toEqual([]);
  expect(transcript.rows()).toEqual([{role:'assistant',text:'前半句后半句'}]);
});

import bubble from '../harness/hosts/dsh/desktop/bubble.cjs';
it('shows only assistant speech, expires without poll refresh, and clears across sessions', () => {
  const speech = new bubble.PetSpeech();
  const view = {selectedSessionId:'a', voiceSessionId:'v1', lifecycle:'on', status:{state:'listening'}, caption:{role:'user',text:'用户输入'}};
  expect(speech.update(view, 0)).toBe('');
  view.caption = {role:'assistant',text:'我来帮你看看。'};
  view.status.state = 'speaking';
  expect(speech.update(view, 10)).toBe('我来帮你看看。');
  expect(speech.update(view, 20000)).toBe('我来帮你看看。');
  view.status.state = 'listening';
  expect(speech.update(view, 31999)).toBe('我来帮你看看。');
  expect(speech.update(view, 32000)).toBe('');
  view.caption = {role:'assistant',text:'新回答'};
  expect(speech.update(view, 33000)).toBe('新回答');
  view.caption = {role:'user',text:'下一句'};
  expect(speech.update(view, 33001)).toBe('新回答');
  view.voiceSessionId = 'v2';
  expect(speech.update(view, 33002)).toBe('');
  view.caption = {role:'assistant',text:'长'.repeat(300)};
  expect(speech.update(view, 33003)).toHaveLength(91);
  view.lifecycle = 'off';
  expect(speech.update(view, 33004)).toBe('');
});
it('keeps the speech bubble on the pet monitor and flips below at the top edge', () => {
  const area = {x:-1200,y:25,width:1200,height:800};
  const normal = bubble.bubbleBounds({x:-220,y:400,width:220,height:260},area);
  expect(normal).toMatchObject({x:-320,y:320,below:false});
  const top = bubble.bubbleBounds({x:-1200,y:25,width:220,height:260},area);
  expect(top).toMatchObject({x:-1200,y:215,below:true});
  expect(top.x+top.width).toBeLessThanOrEqual(0);
});

it('offers the Voice model sheet for setup errors and a plain error dialog otherwise', () => {
  const {isVoiceSetupError, errorDialogPlan} = interactions;
  const setup = [
    new Error('ChatGPT voice login is required for the default GPT Live (Codex) voice model.'),
    'ChatGPT voice login expired: sign in again',
    new Error('Realtime API key is missing. Set OPENAI_API_KEY.'),
    'Cannot read AmphionLive JSON configuration at /tmp/amphionlive.json',
    'Unknown AmphionLive configuration field: frontend.foo',
    'frontend.websocketUrl must be a ws:// or wss:// URL',
    'amphionlive-1 needs frontend.websocketUrl',
    'AmphionLive-1.0 server refused the session: bad token',
    'This computer is not signed in to an AmphionLive account.',
  ];
  const runtime = [
    'Another app holds the microphone: microphone is held',
    new Error('Audio unavailable'),
    'Voice start was cancelled',
    'No attached AmphionLive session',
    'voice did not start within 40 s',
    'Failed to initiate call: HTTP 500',
    undefined,
  ];
  for (const error of setup) expect(isVoiceSetupError(error), String(error)).toBe(true);
  for (const error of runtime) expect(isVoiceSetupError(error), String(error)).toBe(false);

  const raw = 'ChatGPT voice login is required. Run codex login.';
  for (const [language, buttons, hint] of [
    ['en', ['Configure voice model…', 'Close'], 'Open Voice model settings'],
    ['zh-CN', ['配置语音模型…', '关闭'], '语音模型'],
  ]) {
    const t = petMessages(language);
    for (const error of [new Error(raw), raw]) {
      const plan = errorDialogPlan(error, t);
      expect(plan.openModelSettings).toBe(true);
      expect(plan.messageBox).toMatchObject({type: 'warning', title: 'AmphionLive', message: t('error.setupTitle'),
        buttons, defaultId: 0, cancelId: 1});
      expect(plan.messageBox.detail).toContain(hint);
      expect(plan.messageBox.detail).toMatch(new RegExp(`\\n\\n${raw.replace(/\./g, '\\.')}$`));
    }
    const apiKey = errorDialogPlan(new Error('Realtime API key is missing'), t);
    expect(apiKey.openModelSettings).toBe(true);
    expect(errorDialogPlan('frontend.provider must be one of …', t).openModelSettings).toBe(true);

    expect(errorDialogPlan(new Error(raw), t, {canOpenModelSettings: false})).toEqual({
      openModelSettings: false,
      messageBox: {type: 'error', title: 'AmphionLive', message: t('error.title'), detail: raw},
    });
    const refusal = Object.assign(new Error('Stop AmphionLive voice before picking a voice.'), {refused: true});
    expect(errorDialogPlan(refusal, t)).toEqual({
      openModelSettings: false,
      messageBox: {type: 'info', title: 'AmphionLive', message: t('error.refusedTitle'), detail: refusal.message},
    });
    for (const message of ['microphone is held', 'Audio unavailable', 'Voice start was cancelled']) {
      const plan = errorDialogPlan(new Error(message), t);
      expect(plan.openModelSettings).toBe(false);
      expect(plan.messageBox).toEqual({type: 'error', title: 'AmphionLive', message: t('error.title'), detail: message});
    }
  }
});
