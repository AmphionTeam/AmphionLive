import {readFileSync} from 'node:fs';
import {expect, it} from 'vitest';
import {sceneGuide, SCENE_GUIDES} from '../harness/hosts/web/scene-picker.js';

it('provides two localized tips for every scene offered by the FourHz picker', () => {
  const scenes = JSON.parse(readFileSync(new URL('../demos/workspaces/workspaces.json', import.meta.url), 'utf8'));
  const ids = ['normal', ...scenes.map(scene => scene.name).filter(name => name !== 'drwuz'), 'order'];
  expect(Object.keys(SCENE_GUIDES).sort()).toEqual(ids.sort());
  for (const id of ids) {
    const en = sceneGuide(id, 'en');
    const zh = sceneGuide(id, 'zh');
    expect(en.title.length).toBeGreaterThan(0);
    expect(zh.description).toMatch(/\p{Script=Han}/u);
    expect(en.tips).toHaveLength(2);
    expect(zh.tips).toHaveLength(2);
    for (const tip of zh.tips) expect(tip).toMatch(/\p{Script=Han}/u);
  }
});
