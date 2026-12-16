import {expect, it} from 'vitest';
import {STARTER_SCENES} from '../harness/hosts/web/starter-scenes.js';
import {sceneGuide, SCENE_GUIDES} from '../harness/hosts/web/scene-picker.js';

it('provides the localized tips for every scene offered by the FourHz picker', () => {
  const ids = ['normal', ...STARTER_SCENES, 'order', 'about'];
  const englishTipCounts = {normal: 11, fourhz: 13, 'robot-yard': 4, 'voice-cloning': 7, blank: 7, order: 5, about: 4};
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

it('shows all four browsing controls after the first page suggestion', () => {
  expect(sceneGuide('fourhz', 'en').tips.slice(1, 5)).toEqual(['Scroll down.', 'Scroll up.', 'Go back.', 'Go forward.']);
  expect(sceneGuide('fourhz', 'zh').tips.slice(1, 5)).toEqual(['向下滚动。', '向上滚动。', '返回上一页。', '前进一页。']);
});

it('keeps the general call openers before the rotating tips and optional coding tips', () => {
  for (const [lang, opening, firstCodingTip] of [
    ['en', ['Please introduce yourself', 'Please open the About page'], "Please build me a game I can play. It's a snake game."],
    ['zh', ['请介绍一下你自己', '请打开 AmphionLive 的关于页面'], '请帮我做一个能玩的游戏。我想玩贪吃蛇。'],
  ]) {
    const plain = sceneGuide('normal', lang);
    const coding = sceneGuide('normal', lang, true);
    expect(plain.fixedTipCount).toBe(2);
    expect(coding.fixedTipCount).toBe(2);
    expect(plain.tips.slice(0, 2)).toEqual(opening);
    expect(coding.tips.slice(0, 2)).toEqual(opening);
    expect(coding.tips[2]).toBe(firstCodingTip);
    expect(coding.tips.slice(4)).toEqual(plain.tips.slice(2));
    expect(sceneGuide('order', lang, true).tips).toEqual(sceneGuide('order', lang).tips);
  }
});
