// The voice model's tools for the page itself (harness/hosts/web/app-tools.js): a Help answer is spoken from a short
// text of its own rather than the page's, the scenes come with the list there is, and the subtitles over a page in
// full show the end of the line being said.
import {describe, expect, it, vi} from 'vitest';
// @ts-expect-error a plain browser module without types
import {FOURHZ_SCENE_ALIASES, HELP_TOPICS, appSessionTools, guessScene, helpEntry, helpIndex, runAppTool, sceneName} from '../harness/hosts/web/app-tools.js';
// @ts-expect-error a plain browser module without types
import {subtitleTail} from '../harness/hosts/web/workspace-preview.js';

/** The longest run of characters two texts share. */
function longestShared(a: string, b: string): number {
  let best = 0;
  let previous = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const current = new Array<number>(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) {
      if (a[i - 1] !== b[j - 1]) continue;
      current[j] = previous[j - 1] + 1;
      best = Math.max(best, current[j]);
    }
    previous = current;
  }
  return best;
}

function app(extra = {}) {
  return {open: vi.fn(), settings: vi.fn(), change: vi.fn(), showHelp: vi.fn(),
    scenes: vi.fn(() => [{scene: 'plain', title: 'Plain call', about: 'A voice conversation with nothing else open.'},
      {scene: 'robot-yard', title: 'Robot Yard', about: 'Steer a robot by voice while guards chase it.'}]), ...extra};
}

describe('Help, shown and spoken', () => {
  it.each(HELP_TOPICS)('%s: the spoken answer is short and in its own words', (topic: string) => {
    for (const lang of ['en', 'zh']) {
      const {title, text, say, details} = helpEntry(topic, lang);
      expect(title, `${topic} ${lang}`).not.toMatch(/\.title$/);
      expect(say, `${topic} ${lang}`).not.toMatch(/\.say$/);
      // The page has the detail; the voice only the gist, never a passage of the page read out.
      expect(say.length, `${topic} ${lang}`).toBeLessThan(text.length / 2);
      expect(longestShared(say, text) / say.length, `${topic} ${lang}`).toBeLessThan(0.3);
      expect(say + details, `${topic} ${lang}`).not.toMatch(/›|\bPi\b/);
    }
  });

  it('answers read_help with the spoken text and opens the page entry', () => {
    const page = app();
    const result = runAppTool({name: 'read_help', arguments: {topic: 'duplex', lang: 'zh'}}, page);
    expect(page.showHelp).toHaveBeenCalledWith('duplex');
    const {title, say, text: details} = helpEntry('duplex', 'zh');
    expect(result).toEqual({ok: true, topic: 'duplex', lang: 'zh', title, say, details});
    expect(result.say).not.toContain(details.slice(0, 40));
  });

  it('lists the scenes there are with the scenes topic', () => {
    const page = app();
    const result = runAppTool({name: 'read_help', arguments: {topic: 'scenes', lang: 'en'}}, page);
    expect(page.showHelp).toHaveBeenCalledWith('scenes');
    expect(result.say).toBe(helpEntry('scenes', 'en').say);
    expect(result.scenes.map((scene: {scene: string}) => scene.scene)).toEqual(['plain', 'robot-yard']);
  });

  it('offers duplex and scenes among the topics the model can read', () => {
    const tool = appSessionTools({voices: ['serena'], scenes: ['plain'], help: true}).find((t: {name: string}) => t.name === 'read_help');
    expect(tool.parameters.properties.topic.enum).toEqual(expect.arrayContaining(['duplex', 'scenes', 'voicecontrol']));
    expect(runAppTool({name: 'read_help', arguments: {topic: 'workspace', lang: 'en'}}, app()).ok).toBe(false);
  });

  it('gives the model distinct topics for released data, released weights, open source and recording privacy', () => {
    const tool = appSessionTools({voices: ['default'], scenes: [], help: true, settingsLocked: true})
      .find((entry: {name: string}) => entry.name === 'read_help');
    expect(tool.parameters.properties.topic.enum).toEqual(expect.arrayContaining(['dataset', 'open_source', 'models', 'privacy']));
    expect(tool.description).toContain('dataset for what training data we released');
    expect(tool.description).toContain('open_source for source code');
    expect(tool.description).toContain('models for published model weights');
    expect(tool.description).toContain('privacy for call recordings and user data');
  });

  it.each([
    ['en', '55,800 hours', '46,500 hours'],
    ['zh', '五万五千八百小时', '四万六千五百小时'],
  ])('answers the dataset release question with the release and training sizes (%s)', (lang, released, training) => {
    const page = app();
    const result = runAppTool({name: 'read_help', arguments: {topic: 'dataset', lang}}, page);
    expect(page.showHelp).toHaveBeenCalledWith('dataset');
    expect(result.say).toContain('EmiliaDuplex');
    expect(result.say).toContain(released);
    expect(result.say).toContain(training);
    expect(result.details).toContain('16 kHz');
    expect(result.details).toContain('FLAC');
  });

  it.each(['en', 'zh'])('opens the public release and model cards topics (%s)', lang => {
    const page = app();
    const source = runAppTool({name: 'read_help', arguments: {topic: 'open_source', lang}}, page);
    expect(page.showHelp).toHaveBeenCalledWith('open_source');
    expect(source.details).toContain('Apache 2.0');
    expect(source.details).toContain('EmiliaDuplex');

    const models = runAppTool({name: 'read_help', arguments: {topic: 'models', lang}}, page);
    expect(page.showHelp).toHaveBeenCalledWith('models');
    expect(models.details).toContain('AmphionLive-1.0');
    expect(models.details.match(/\b\d+(?:\.\d+)?B\b/g)?.slice(0, 4)).toEqual(['0.6B', '1.7B', '4B', '9B']);
    expect(models.say).toBe(helpEntry('models', lang).say);
  });
});

describe('change_setting scene', () => {
  it('offers the IDs of the available scenes for public scene switching', () => {
    const scenes = ['plain (普通通话)', `fourhz (${FOURHZ_SCENE_ALIASES.join(', ')}, website)`];
    const tool = appSessionTools({voices: [], scenes, settingsLocked: true})
      .find((entry: {name: string}) => entry.name === 'change_setting');
    expect(tool.parameters.properties.value.enum).toEqual(['plain', 'fourhz']);
    expect(tool.description).toContain('切换场景');
    expect(tool.description).toContain('4 赫兹');
  });

  it('moves the call to the scene at once, and tells the model so', () => {
    const tool = appSessionTools({voices: ['default', 'clone'], scenes: ['plain (Plain call)', 'fourhz (fourhz.ai)', 'service_call (服务电话)']})
      .find((t: {name: string}) => t.name === 'change_setting');
    expect(tool.description).toContain('scene moves the call there at once');
    expect(tool.description).toContain('one of these: plain (Plain call), fourhz (fourhz.ai), service_call (服务电话).');
  });

  it('sends build requests to the backend instead of a scene switch', () => {
    // H20 calls on 12-06: "Create a Snake game" and "implement the to-do list" switched scenes under the older wording.
    const tool = appSessionTools({voices: ['default'], scenes: ['todo-list (To-do list)', 'robot-yard (Robot Yard)']})
      .find((t: {name: string}) => t.name === 'change_setting');
    expect(tool.description).toContain('use it only when the user asks to go to');
    expect(tool.description).toContain('A request to build, add or change something is work for the backend: delegate it and stay here.');
    expect(tool.description).not.toMatch(/start a new project here|play a game/);
  });

  it('offers only the voice and the scene', () => {
    const tool = appSessionTools({voices: ['default', 'clone'], scenes: ['plain (Plain call)']})
      .find((t: {name: string}) => t.name === 'change_setting');
    expect(tool.parameters.properties.name.enum).toEqual(['voice', 'scene']);
    expect(tool.description).not.toContain('delegation');
  });

  it('offers and accepts only a default voice reset when the hosted scene allows it', () => {
    const options = {voices: ['default'], scenes: ['plain'], settingsLocked: true};
    const changeTool = (canResetVoice: boolean) => appSessionTools({...options, canResetVoice})
      .find((tool: {name: string}) => tool.name === 'change_setting');
    expect(changeTool(false).parameters.properties.name.enum).toEqual(['scene']);
    expect(changeTool(true).parameters.properties.name.enum).toEqual(['voice', 'scene']);
    expect(changeTool(true).description).toContain('set name to voice and value to default');

    const page = app({change: vi.fn(() => ({value: 'default', awaitVoice: true}))});
    const reset = {name: 'change_setting', arguments: {name: 'voice', value: 'default'}};
    const permitted = {settingsLocked: true, canResetVoice: true};
    expect(runAppTool(reset, page, options).ok).toBe(false);
    expect(runAppTool({...reset, arguments: {name: 'voice', value: 'clone'}}, page, permitted).ok).toBe(false);
    expect(runAppTool(reset, page, permitted)).toEqual({ok: true, voice: 'default', awaitVoice: true});
    expect(page.change).toHaveBeenCalledTimes(1);
    expect(page.change).toHaveBeenCalledWith('voice', 'default');
  });

  it('reads a scene with its title as the scene', () => {
    expect(sceneName('fourhz (fourhz.ai)')).toBe('fourhz');
    expect(sceneName('service_call（服务电话）')).toBe('service_call');
    expect(sceneName(' blank ')).toBe('blank');
  });

  it('finds the scene a value means by its words when it is no scene\'s name', () => {
    const local = [{name: 'plain', title: 'Plain call', kind: 'plain'}, {name: 'fourhz', title: 'fourhz.ai', kind: 'site'},
      {name: 'robot-yard', title: 'Robot Yard', kind: 'game'}, {name: 'blank', title: 'Blank project', kind: 'build'},
      {name: 'service_call', title: 'Service call', kind: 'service'}];
    const guess = (value: string, scenes = local) => guessScene(value, scenes)?.name;
    expect(guess('voice_call')).toBe('service_call');
    expect(guess('customer service phone call')).toBe('service_call');
    expect(guess('客服电话')).toBe('service_call');
    expect(guess('plain call')).toBe('plain');
    expect(guess('普通通话')).toBe('plain');
    expect(guess('website')).toBe('fourhz');
    expect(guess('4Hz 官网')).toBe('fourhz');
    expect(guess('new_project')).toBe('blank');
    expect(guess('新项目')).toBe('blank');
    expect(guess('robot game')).toBe('robot-yard');
    expect(guess('weather')).toBeUndefined();
    // Two sites and neither named: no guess, the model gets the list.
    const hosted = [...local, {name: 'drwuz', title: 'drwuz.com', kind: 'site'}];
    expect(guess('website', hosted)).toBeUndefined();
    for (const name of ['FourHz', 'Four Hertz', '4 Hz', '4 赫兹', '四赫兹']) {
      expect(guess(`切换到 ${name} 的网页场景`, hosted)).toBe('fourhz');
      expect(guess(name, hosted.filter(scene => scene.name !== 'fourhz'))).toBeUndefined();
    }
  });

  it('leaves a switch unanswered: the page answers by starting the new scene', () => {
    const switching = app({change: vi.fn(() => ({switching: true, value: 'service_call'}))});
    expect(runAppTool({name: 'change_setting', arguments: {name: 'scene', value: 'service_call (服务电话)'}}, switching))
      .toEqual({ok: true, scene: 'service_call', switching: true});
    const refused = app({change: vi.fn(() => ({error: 'that starter is only a preview here'}))});
    expect(runAppTool({name: 'change_setting', arguments: {name: 'scene', value: 'blank'}}, refused))
      .toEqual({ok: false, error: 'that starter is only a preview here'});
  });
});

describe('a call started from the Help page', () => {
  it.each([true, false])('opens About and returns a localized introduction for both view names (settings locked: %s)', settingsLocked => {
    const tools = appSessionTools({voices: ['default'], scenes: ['plain'], settingsLocked});
    const navigation = tools.find((tool: {name: string}) => tool.name === 'open_view');
    expect(navigation.parameters.properties.view.enum).toEqual(expect.arrayContaining(['about', 'help']));
    expect(navigation.description).toContain('say field');
    const page = app();
    for (const [language, opening] of [['en', /AmphionLive About page/], ['zh', /AmphionLive 的关于页面/]] as const) {
      for (const view of ['about', 'help']) {
        expect(runAppTool({name: 'open_view', arguments: {view}}, page, {settingsLocked, language}))
          .toEqual({ok: true, opened: view, say: expect.stringMatching(opening)});
      }
    }
    expect(page.open.mock.calls).toEqual(Array.from({length: 4}, () => ['help', undefined]));
    expect(runAppTool({name: 'open_view', arguments: {view: 'chat'}}, page, {settingsLocked}))
      .toEqual({ok: true, opened: 'chat'});
  });

  it('is the only one with read_help', () => {
    const names = (help: boolean) => appSessionTools({voices: ['default'], scenes: ['plain'], help}).map((t: {name: string}) => t.name);
    expect(names(true)).toContain('read_help');
    expect(names(false)).toEqual(['open_view', 'get_settings', 'change_setting']);
  });

  it('lists Help\'s topics but answers through read_help, so each answer opens its topic', () => {
    for (const lang of ['en', 'zh']) {
      const index = helpIndex(lang);
      for (const topic of HELP_TOPICS) expect(index).toContain(`- ${helpEntry(topic, lang).title} (${topic})`);
      for (const topic of HELP_TOPICS) expect(index).not.toContain(helpEntry(topic, lang).say);
    }
    const tool = appSessionTools({voices: ['default'], scenes: ['plain'], help: true})
      .find((t: {name: string}) => t.name === 'read_help');
    expect(tool.description).toContain('Open the most specific About topic before answering');
  });

  it.each(['en', 'zh'])('opens the dedicated harness topic and returns its spoken answer (%s)', lang => {
    const page = app();
    const tools = appSessionTools({voices: ['default'], scenes: ['plain'], help: true, settingsLocked: true});
    const help = tools.find((tool: {name: string}) => tool.name === 'read_help');
    expect(help.parameters.properties.topic.enum).toContain('harness');
    const {title, say, details} = helpEntry('harness', lang);
    expect(runAppTool({name: 'read_help', arguments: {topic: 'harness', lang}}, page))
      .toEqual({ok: true, topic: 'harness', lang, title, say, details});
    expect(page.showHelp).toHaveBeenCalledWith('harness');
  });

  it.each(['en', 'zh'])('keeps client names visible and uses spoken settings directions (%s)', lang => {
    const entry = helpEntry('backend', lang);
    expect(entry.text).toContain('Pi');
    expect(entry.say + entry.details).toMatch(lang === 'en' ? /open settings/i : /打开设置/);
  });

  it('holds a clone asked for before the paste until the clip is in', () => {
    const page = app({change: vi.fn(() => ({awaitPaste: true, value: 'clone'}))});
    expect(runAppTool({name: 'change_setting', arguments: {name: 'voice', value: 'clone'}}, page))
      .toEqual({ok: true, voice: 'clone', awaitPaste: true});
  });

  it('answers a voice change once the server confirms it', () => {
    const page = app({change: vi.fn(() => ({awaitVoice: true, value: 'default'}))});
    expect(runAppTool({name: 'change_setting', arguments: {name: 'voice', value: 'default'}}, page))
      .toEqual({ok: true, voice: 'default', awaitVoice: true});
  });
});

describe('subtitles over a page in full', () => {
  it('keeps a short line as it is', () => {
    expect(subtitleTail('  Here is the yard.  ')).toBe('Here is the yard.');
    expect(subtitleTail(undefined)).toBe('');
  });

  it('starts a long line at a sentence, keeping about two lines of its end', () => {
    const en = ['The robot starts in the corner of the yard.', 'Two guards wait by the gate and move when you do.',
      'Say left, right, up or down to steer it.', 'Grab the key first, then make for the flag before they reach you.'];
    expect(subtitleTail(en.join(' '))).toBe(en.slice(2).join(' '));
    const zh = ['机器人从院子的角落出发。', '两个守卫守在门口，你走一步，它们也走一步。', '说上下左右来控制它。',
      '先拿到钥匙，再赶在它们追上之前走到旗子那里。'];
    expect(subtitleTail(zh.join(''))).toBe(zh.slice(1).join(''));
  });

  it('cuts a long sentence at a word, after an ellipsis', () => {
    const tail = subtitleTail(`${'and then the robot walks along the fence '.repeat(6)}until it stops`);
    expect(tail.startsWith('…')).toBe(true);
    expect(tail.length).toBeLessThanOrEqual(141);
    expect(tail.endsWith('until it stops')).toBe(true);
    expect(tail[1]).not.toBe(' ');
  });
});
