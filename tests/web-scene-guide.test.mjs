import {expect, it} from 'vitest';
import {STARTER_SCENES} from '../harness/hosts/web/starter-scenes.js';
import {sceneGuide, SCENE_GUIDES} from '../harness/hosts/web/scene-picker.js';

it('provides the localized tips for every scene offered by the FourHz picker', () => {
  const ids = ['normal', ...STARTER_SCENES, 'order', 'about'];
  const englishTipCounts = {normal: 9, fourhz: 9, 'robot-yard': 4, 'voice-cloning': 7, blank: 7, order: 5, about: 4};
  const chineseTipCounts = {...englishTipCounts, 'robot-yard': 2};
  expect(Object.keys(SCENE_GUIDES).sort()).toEqual(ids.sort());
  for (const id of ids) {
    const en = sceneGuide(id, 'en');
    const zh = sceneGuide(id, 'zh');
    expect(en.title.length).toBeGreaterThan(0);
    expect(zh.description).toMatch(/\p{Script=Han}/u);
    expect(en.tips).toHaveLength(englishTipCounts[id]);
    expect(zh.tips).toHaveLength(chineseTipCounts[id]);
    for (const tip of zh.tips) expect(tip).toMatch(/\p{Script=Han}/u);
  }
});

it('includes coding suggestions in general calls with a backend', () => {
  for (const [lang, first] of [['en', "Please build me a game I can play. It's a snake game."], ['zh', '请帮我做一个能玩的游戏。我想玩贪吃蛇。']]) {
    const tips = sceneGuide('normal', lang, true).tips;
    expect(tips[0]).toBe(first);
    expect(tips.slice(2)).toEqual(sceneGuide('normal', lang).tips);
    expect(sceneGuide('order', lang, true).tips).toEqual(sceneGuide('order', lang).tips);
  }
});
