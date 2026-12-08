import {describe, it, expect} from 'vitest';
import {runInNewContext} from 'node:vm';
import {readFile} from 'node:fs/promises';
import {LISTED_VOICES, LISTED_VOICE_TOOL, listedVoice, listedVoiceClip} from '../harness/hosts/public-web/listed-voices.js';

describe('shared listed voices', () => {
  it('resolves all English/Chinese names, ids and positions to the same sample', async () => {
    for (const [index, voice] of LISTED_VOICES.entries()) {
      for (const name of [...voice, String(index + 1)]) expect(listedVoice(name)).toBe(voice);
      const bytes = await readFile(new URL(`../harness/hosts/public-web/voice-samples/${voice[0]}.mp3`, import.meta.url));
      expect(bytes.length).toBeGreaterThan(1000);
    }
    expect(listedVoice('Vice President A')?.[0]).toBe('vice-president-a');
    expect(listedVoice('unknown')).toBeUndefined();
  });
  it('loads the chosen audio without a scene preview or a language change', async () => {
    let requested: URL;
    const result = await listedVoiceClip('总统 A', async url => {
      requested = url;
      return new Response(new Blob(['sample'], {type: 'audio/mpeg'}));
    });
    expect(requested!.pathname).toMatch(/voice-samples\/president-a.mp3$/);
    expect(result.voice_clip).toBeInstanceOf(Blob);
    expect(result.voice).toBe('President A');
    expect(LISTED_VOICE_TOOL.parameters.properties.voice.enum).toHaveLength(9);
    expect(LISTED_VOICE_TOOL.description).toContain('ANY language');
  });
  it('attaches exactly one shared tool in every scene without changing its language instructions', async () => {
    const source = await readFile(new URL('../harness/hosts/public-web/app.js', import.meta.url), 'utf8');
    const wrapper = source.slice(source.indexOf('function listedVoiceTools('), source.indexOf('function localAgentLine('));
    for (const kind of ['plain', 'demo', 'service']) {
      for (const language of ['en', 'zh', 'es', 'ja']) {
        const plan = runInNewContext(wrapper + '; sessionPlan(target)', {
          target: {kind, workspace: {name: 'fourhz', live: true}, agent: {workspace: 'fourhz'},
            store: {tools: [{name: 'use_voice'}], instructions: language}}, LISTED_VOICE_TOOL,
          promptLanguageChoice: () => language, methods: {publicDelegation: true, local: false}, mode: 'delegation',
          selectedAgent: () => ({agent_id: 'test', kind: 'server', online: true, busy: false}),
          demoReadOnly: () => true, demoHasPageTools: () => true, workspaceRunsTools: () => true,
          demoIsGame: () => false, demoDelegating: () => true, demoSessionTools: () => [{name: 'show_page'}],
          demoVoiceInstructions: () => ['scene context'], appToolsOn: true, appToolChoices: () => ({}),
          appSessionTools: () => [{name: 'use_voice'}, {name: 'change_setting'}],
          SERVICE_WITHOUT_TOOLS: ['delegate'], PAGE_TOOL_NAME_RULE: {}, sessionHooks: [],
        });
        expect(plan.tools.filter(tool => tool.name === 'use_voice')).toHaveLength(1);
        if (kind === 'service') expect(plan.instructions).toBe(language);
        else expect(plan.promptLanguage).toBe(language);
        expect(plan.sessionMode).toBe('delegation');
      }
    }
  });
  it('reports a real loading failure without claiming a successful switch', async () => {
    await expect(listedVoiceClip('President A', async () => new Response('', {status: 404}))).rejects.toThrow('404');
  });
});
