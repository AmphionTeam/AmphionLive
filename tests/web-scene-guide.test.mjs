import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {expect, it} from 'vitest';
import {STARTER_SCENES} from '../harness/hosts/web/starter-scenes.js';
import {sceneGuide, SCENE_GUIDES} from '../harness/hosts/web/scene-picker.js';

it('provides the localized tips for every scene offered by the FourHz picker', () => {
  const ids = ['normal', ...STARTER_SCENES, 'order'];
  const tipCounts = {normal: 9, fourhz: 9, 'robot-yard': 10, 'voice-cloning': 7, blank: 7, order: 10};
  expect(Object.keys(SCENE_GUIDES).sort()).toEqual(ids.sort());
  for (const id of ids) {
    const en = sceneGuide(id, 'en');
    const zh = sceneGuide(id, 'zh');
    expect(en.title.length).toBeGreaterThan(0);
    expect(zh.description).toMatch(/\p{Script=Han}/u);
    expect(en.tips).toHaveLength(tipCounts[id]);
    expect(zh.tips).toHaveLength(en.tips.length);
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

it.each([true, false])('honors the preview layout preference outside the public demo (publicDemo=%s)', publicDemo => {
  const app = readFileSync(new URL('../harness/hosts/web/app.js', import.meta.url), 'utf8');
  const preferences = app.slice(app.indexOf('const scenePickerDefault'), app.indexOf('let sceneMenu'));
  const previewMode = app.slice(app.indexOf('function setPreviewMode('), app.indexOf('function setMuted('));
  const layout = {dataset: {}};
  const elements = {conversationLayout: layout, previewToggle: {dataset: {}}, previewToggleLabel: {}, callPreview: {}, callTabs: {}};
  const setPreviewMode = runInNewContext(`${preferences}\n${previewMode}\nsetPreviewMode`, {
    publicDemo, pref: {get: () => '1'}, PREFS: {autoHideConversation: 'autoHideConversation'},
    document: {documentElement: {hasAttribute: name => name === 'data-auto-hide-conversation'}},
    call: {}, preview: {active: true}, previewOn: false, previewFull: false,
    $: id => elements[id], tr: key => key, requestAnimationFrame: () => {},
  });
  setPreviewMode(true);
  expect(layout.dataset.preview).toBe(publicDemo ? 'on' : 'full');
  setPreviewMode(true, true);
  expect(layout.dataset.preview).toBe('full');
});
