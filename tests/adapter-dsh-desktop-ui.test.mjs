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
