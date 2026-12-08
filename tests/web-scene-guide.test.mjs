import {expect, it} from 'vitest';
import {STARTER_SCENES} from '../harness/hosts/web/starter-scenes.js';
import {sceneGuide, SCENE_GUIDES} from '../harness/hosts/web/scene-picker.js';

it('provides ten localized tips for every scene offered by the FourHz picker', () => {
  const ids = ['normal', ...STARTER_SCENES, 'order'];
  expect(Object.keys(SCENE_GUIDES).sort()).toEqual(ids.sort());
  for (const id of ids) {
    const en = sceneGuide(id, 'en');
    const zh = sceneGuide(id, 'zh');
    expect(en.title.length).toBeGreaterThan(0);
    expect(zh.description).toMatch(/\p{Script=Han}/u);
    expect(en.tips).toHaveLength(10);
    expect(zh.tips).toHaveLength(10);
    for (const tip of zh.tips) expect(tip).toMatch(/\p{Script=Han}/u);
  }
});
