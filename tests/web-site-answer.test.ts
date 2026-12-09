import {readFileSync} from 'node:fs';
import {describe, expect, it, vi} from 'vitest';
import {assemblePrompt} from '../harness/hosts/web/prompt-template.js';
import {servingPrompts} from '../harness/hosts/web/serving-prompts.mjs';
import {configureWorkspaces, demoVoiceInstructions, loadDemoWorkspaces, runDemoTool, siteAnswerAlreadySpoken} from '../harness/hosts/web/workspace-preview.js';

it('opens a bundled site page in the browser without calling the live workspace service', async () => {
  const request = vi.fn().mockResolvedValue(Response.json({
    preview_port: 8799,
    read_only: true,
    workspaces: [{name: 'amphionteam', pages: [{page: 'repos/FlexiSLM.html#readme'}]}],
  }));
  vi.stubGlobal('fetch', request);
  vi.stubGlobal('location', {protocol: 'http:', hostname: 'localhost'});
  try {
    await loadDemoWorkspaces();
    const navigate = vi.fn(() => true);
    const result = await runDemoTool({workspace: 'amphionteam'}, {
      name: 'show_page', arguments: {page: 'repos/FlexiSLM.html#readme', lang: 'zh'},
    }, '', null, navigate);
    expect(result).toEqual({page: 'repos/FlexiSLM.html#readme', shown: true});
    expect(navigate).toHaveBeenCalledWith('repos/FlexiSLM.html?lang=zh#readme');
    expect(request).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('includes the coding role and file-edit instructions in the Web Coding system prompt', async () => {
  const catalog = JSON.parse(readFileSync(new URL('../demos/workspaces/workspaces.json', import.meta.url), 'utf8'));
  const workspace = catalog.find(({name}: {name: string}) => name === 'blank');
  const codingInstructions = [
    'You are the voice coding assistant in Web Coding. The user is building or editing a webpage in the current project and can see it in the live preview beside the call.',
    'Use delegate to have the coding agent write or edit the project files.',
  ];
  expect(workspace.voice).toEqual(codingInstructions);
  vi.stubGlobal('location', {protocol: 'http:', hostname: 'localhost'});
  vi.stubGlobal('fetch', vi.fn(async path => path === '/demo/workspaces'
    ? Response.json({preview_port: 8799, workspaces: [workspace]})
    : Response.json([])));
  try {
    await loadDemoWorkspaces();
    const {systemPrompt, tools} = assemblePrompt(await servingPrompts(), {
      mode: 'delegation', memories: demoVoiceInstructions({workspace: 'blank'}),
    });
    expect(systemPrompt).toContain(codingInstructions.join('\n- '));
    expect(tools.map(({name}: {name: string}) => name)).toContain('delegate');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('keeps the hosted Voice Cloning voice with an older preview page', async () => {
  const workspace = {name: 'voice-cloning', kind: 'game'};
  const tools = [{name: 'use_voice', description: 'Use a named preset', parameters: {type: 'object'}}];
  vi.stubGlobal('location', {protocol: 'https:', hostname: 'example.test'});
  vi.stubGlobal('fetch', vi.fn(async path => path === '/demo/workspaces'
    ? Response.json({preview_port: 8799, workspaces: [workspace]})
    : Response.json(tools)));
  configureWorkspaces({publicDemo: true});
  try {
    await loadDemoWorkspaces();
    for (const voice of ['Default', ' current ']) {
      const result = await runDemoTool({workspace: 'voice-cloning'}, {name: 'use_voice', arguments: {voice}});
      expect(result).toMatchObject({ok: true, changed: false});
      expect(result).not.toHaveProperty('voice_clip');
    }
  } finally {
    configureWorkspaces({publicDemo: false});
    vi.unstubAllGlobals();
  }
});

it.each(['zh-CN', 'en'])('says the 4Hz brand as Four Hertz and shows it as the language writes it (%s)', async locale => {
  const brand = {workspace: 'fourhz'};
  const source = '4Hz 的产品，见 fourhz.ai。模型 fourhz-focus，采样率为 44Hz。';
  const catalog = {preview_port: 8799, workspaces: [{
    name: 'fourhz', site: '4Hz', tagline: {'zh-CN': '体验 4Hz', en: 'Explore 4Hz'},
    voice: ['4Hz overview'], voice_delegate: ['4Hz assistant'], summary: 'About 4Hz.',
    pages: [{page: '/', about: '4Hz products', text: 'index.md'}],
  }]};
  vi.resetModules();
  vi.stubGlobal('document', {});
  vi.stubGlobal('localStorage', {getItem: () => locale});
  vi.stubGlobal('location', {protocol: 'http:', hostname: 'localhost'});
  vi.stubGlobal('fetch', vi.fn(async url => url === '/demo/workspaces' ? Response.json(catalog) : new Response(source)));
  try {
    const site = await import('../harness/hosts/web/workspace-preview.js');
    await site.loadDemoWorkspaces();
    const chinese = locale === 'zh-CN';
    const spoken = 'Four Hertz';
    const pageText = source.replace('4Hz', spoken);
    expect(site.demoWorkspace(brand)?.tagline).toContain(chinese ? 'FourHz' : '4Hz');
    for (const delegating of [true, false])
      expect(site.demoVoiceInstructions(brand, delegating).join(' ')).toContain(spoken);
    expect(site.demoSessionTools(brand)[0].description).toContain(spoken);
    const result = await site.runDemoTool(brand, {name: 'read_page', arguments: {page: '/', lang: 'zh'}},
      '介绍一下', null, () => true);
    expect(result.text).toBe(pageText);
    const found = await site.searchSite(site.demoWorkspace(brand), spoken, chinese ? 'zh' : 'en');
    expect(found[0].excerpt).toBe(pageText);
    expect(site.siteCaption(brand, '看看 Four Hertz。')).toBe(chinese ? '看看 FourHz。' : '看看 4Hz。');
    expect(site.siteCaption({workspace: 'other'}, '频率为 4Hz')).toBe('频率为 4Hz');
  } finally {
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

describe('a site-only delegate after a spoken answer', () => {
  const question = '她的职业是什么？';
  const spoken = '她是海湾大学的天文学副教授。';
  const page = '陈教授现为海湾大学的天文学副教授，研究行星。';

  it('skips a matching lookup after the answer when the page confirms it', () => {
    expect(siteAnswerAlreadySpoken(question, '她的职业是什么', spoken, page)).toBe(true);
    expect(siteAnswerAlreadySpoken('Where does she work?', 'Where does she work?',
      'She leads the coastal research institute.', 'The coastal research institute is in Galway.')).toBe(true);
  });

  it('handles a clipped demonstrative and reordered affiliation in a supported answer', () => {
    const request = '这个人的职业是什么';
    const spoken = '她是北区海湾大学的副教授。';
    const evidence = '她在海湾大学（北区）担任副教授。';
    expect(siteAnswerAlreadySpoken('具人的职业是什么', request, spoken, evidence)).toBe(true);
    expect(siteAnswerAlreadySpoken('另一个人的职业是什么', request, spoken, evidence)).toBe(false);
    expect(siteAnswerAlreadySpoken('这个人的国籍是什么', request, spoken, evidence)).toBe(false);
    expect(siteAnswerAlreadySpoken(request, request, spoken, '海湾大学成立了。有人是副教授。')).toBe(false);
  });

  it('still delivers the result for an acknowledgment or a promised lookup', () => {
    for (const reply of ['我查一下。', '我来查海湾大学的天文学副教授。', '', '她是海湾大学的天文学']) {
      expect(siteAnswerAlreadySpoken(question, question, reply, page)).toBe(false);
    }
  });

  it('still delivers results for a different request, missing transcript or unconfirmed answer', () => {
    expect(siteAnswerAlreadySpoken(question, '介绍她的学生', spoken, page)).toBe(false);
    expect(siteAnswerAlreadySpoken('', question, spoken, page)).toBe(false);
    expect(siteAnswerAlreadySpoken(question, question, spoken, '页面只列出了姓名。')).toBe(false);
  });
});
