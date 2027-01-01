import assert from 'node:assert/strict';
import {expect, it} from 'vitest';
import {buildPreviewOpening, openingMessage, storyGuidance} from '../harness/hosts/web/tone-modes.js';
import {STARTER_SCENES} from '../harness/hosts/web/starter-scenes.js';
import {sceneGuide, SCENE_GUIDES, shuffledTips} from '../harness/hosts/web/scene-picker.js';

it('shows localized, scene-specific examples in both languages', () => {
  const ids = ['normal', ...STARTER_SCENES, 'order', 'about'];
  expect(Object.keys(SCENE_GUIDES).sort()).toEqual(ids.sort());
  for (const id of ids) {
    const en = sceneGuide(id, 'en');
    const zh = sceneGuide(id, 'zh');
    expect(en.title.length).toBeGreaterThan(0);
    expect(zh.description).toMatch(/\p{Script=Han}/u);
    expect(en.tips.length).toBeGreaterThanOrEqual(4);
    expect(zh.tips.length).toBeGreaterThanOrEqual(4);
    for (const {tips} of [en, zh]) expect(new Set(tips).size).toBe(tips.length);
    for (const tip of zh.tips) expect(tip).toMatch(/\p{Script=Han}/u);
    if (id !== 'normal') expect(zh.tips.every(t => !t.includes('切换到'))).toBe(true);
  }
  expect(sceneGuide('fourhz', 'en').tips.join(' ')).toContain('three screens');
  expect(sceneGuide('robot-yard', 'zh').tips.join(' ')).toContain('守卫');
  expect(sceneGuide('voice-cloning', 'zh').tips.join(' ')).toContain('声音');
});

it('offers persona-specific ideas in general calls and adds coding examples only with an agent', () => {
  for (const lang of ['en', 'zh']) {
    const groups = new Set();
    for (const id of ['open', 'romantic', 'custom', 'unhinged']) {
      const plain = sceneGuide('normal', lang, false, id);
      const connected = sceneGuide('normal', lang, true, id);
      expect(plain.tips.length).toBeGreaterThanOrEqual(4);
      if (id === 'open') {
        expect(plain.fixedTipCount).toBe(2);
        expect(connected.fixedTipCount).toBe(2);
        expect(plain.tips.slice(0, 2)).toEqual(lang === 'zh'
          ? ['请介绍一下你自己', '请打开 AmphionLive 的关于页面']
          : ['Please introduce yourself', 'Please open the About page']);
        expect(connected.tips.slice(0, 2)).toEqual(plain.tips.slice(0, 2));
        expect(connected.tips.slice(4)).toEqual(plain.tips.slice(2));
      } else {
        expect(plain.fixedTipCount).toBeUndefined();
        expect(connected.tips).toEqual(plain.tips);
      }
      expect(new Set(connected.tips).size).toBe(connected.tips.length);
      expect(sceneGuide('normal', lang, true, id).tips).toBe(connected.tips);
      expect(sceneGuide('order', lang, true, id).tips).toBe(sceneGuide('order', lang).tips);
      groups.add(plain.tips.join('|'));
    }
    expect(groups.size).toBe(4);
  }
  expect(sceneGuide('normal', 'en', false, 'romantic').tips.join(' ')).toMatch(/love|darling/i);
  expect(sceneGuide('normal', 'zh', true, 'romantic').tips.join(' ')).toContain('我们是怎么相爱的');
  expect(sceneGuide('normal', 'en', true, 'unhinged').tips).toContain('Roast me based on my profession.');
});

it('reshuffles from the first item, avoids consecutive leads and leaves the catalog intact', () => {
  const src = Object.freeze(['a', 'b', 'c', 'd']);
  const next = shuffledTips(src, undefined, () => 0);
  expect(next[0]).not.toBe(src[0]);
  expect(shuffledTips(src, next[0], () => 0)[0]).not.toBe(next[0]);
  expect([...next].sort()).toEqual(src);
  expect(shuffledTips([], null)).toEqual([]);
  expect(shuffledTips(['a'], 'a')).toEqual(['a']);
});

it('composes each supported opening in the session, with no fake caller input or fixed spoken text', () => {
  for (const lang of ['en','zh']) {
    for (const id of ['open','romantic','unhinged','custom']) {
      const a = buildPreviewOpening(id,{lang});
      const b = buildPreviewOpening(id,{lang,history:a.nextHistory});
      const first = openingMessage(a,{live_opening:1});
      assert.deepEqual(first, {type:'input.text', role:'tool', text:'result connected\n' + a.live});
      assert.equal('spoken' in a, false);
      assert.equal(openingMessage(a,{}), undefined);
      if (id !== 'custom') assert.notEqual(a.live,b.live);
    }
    for (const scene of ['fourhz','voice-cloning','about','robot-yard','blank','order']) {
      const opener = buildPreviewOpening('open',{lang,scene});
      const msg = openingMessage(opener, {live_opening:1});
      assert.deepEqual(msg.role,'tool');
      assert.deepEqual('spoken' in msg,false);
      assert.deepEqual(msg.text.startsWith('result connected\n'),true);
      assert.deepEqual(msg.text.includes('undefined'),false);
      if (scene === 'order') assert.deepEqual(openingMessage(opener,{}),undefined);
    }
  }
  for (const id of ['custom','unhinged']) assert.deepEqual(storyGuidance(id,'zh'),'');
});
