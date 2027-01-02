import {voiceToolsForLanguage} from '../harness/hosts/web/workspace-preview.js';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {expect, it, vi} from 'vitest';
import {TONE_MODES, toneById, buildPreviewOpening, openingMessage, timeOfDayLabel} from '../harness/hosts/web/tone-modes.js';

const source = readFileSync(new URL('../harness/hosts/web/app.js', import.meta.url), 'utf8');
const section = (a, b) => source.slice(source.indexOf(a), source.indexOf(b));
const routing = section('const DONE_HERE_MS =', 'async function followLocalTasks(')
  + section('const CHECK_IN = ', 'async function runFolderTool(');

function preview() {
  const session = {sendToolResult: vi.fn(), userTexts: []};
  const call = {session, localCall: 'preview', computer: {kind: 'local', host: 'dsh'},
    agent: {workspace: 'fourhz'}, pageToolsOnly: false, appTools: true};
  const control = vi.fn().mockResolvedValue({task_id: 1});
  const caption = vi.fn();
  const page = vi.fn().mockResolvedValue({ok: true});
  const app = vi.fn().mockReturnValue({ok: true, topic: 'harness'});
  const context = {
    call, methods: {local: true}, publicDemo: false, controlApi: {call: control}, toolCaption: caption,
    PAGE_TOOL_NAMES: new Set(['read_page', 'show_page', 'search_site']), APP_TOOL_NAMES: new Set(['read_help']),
    isBrowsingTool: (_, name) => name === 'scroll', demoReadOnly: () => true, demoHasPageTools: () => true,
    demoIsGame: () => false, workspaceRunsTools: () => false, previewOn: true, preview: {showSources: vi.fn()},
    followLocalTasks: vi.fn(), withUserTexts: text => text, tr: key => key, performance,
    aboutLanguage: () => 'zh', appToolApi: {}, runAppTool: app, runDemoTool: page,
  };
  const [dispatch, speech] = runInNewContext(routing + '\n[dispatchClientTool, trackToolSpeech]', context);
  const audio = {playback: {}, whenPlayed: vi.fn().mockResolvedValue(undefined)};
  return {speech, audio, run: frame => dispatch(call, session, frame), control, session, call, caption, page, app};
}

it('answers a replayed About search once and allows a new request with identical words', async () => {
  const session = {};
  const current = {session, plan: {target: {help: true}}, tools: [{name: 'grep_docs'}]};
  const run = vi.fn();
  const dispatch = runInNewContext(
    section('function dispatchClientTool(', 'async function runClientTool(') + '\ndispatchClientTool',
    {call: current, runClientTool: run, methods: {local: false}, publicDemo: true});
  const request = {name: 'grep_docs', arguments: {query: 'git repository 仓库链接'}, frame: 120};
  await Promise.all([dispatch(current, session, request), dispatch(current, session, {...request})]);
  expect(run).toHaveBeenCalledTimes(1);
  const retry = {...request, frame: 180};
  await dispatch(current, session, retry);
  expect(run).toHaveBeenCalledTimes(2);
  expect(run.mock.calls[1][2]).toEqual(retry);
});

it('runs three same-direction scrolls in order during one utterance, once per model frame', async () => {
  const {run, session, page, caption} = preview();
  let resolveFirst;
  page.mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; }));
  const scroll = frame => run({frame, name: 'scroll', arguments: {direction: 'down'}});
  const pending = [scroll(31), scroll(42), scroll(42), scroll(56)];
  await vi.waitFor(() => expect(page).toHaveBeenCalledTimes(1));
  resolveFirst({ok: true});
  await Promise.all(pending);
  expect(page.mock.calls.map(([_, frame]) => frame.frame)).toEqual([31, 42, 56]);
  expect(session.sendToolResult).toHaveBeenCalledTimes(3);
  expect(caption.mock.calls.map(([, result]) => result.state)).toEqual(['done', 'done', 'done']);
});

it('delivers DSH tasks even when they repeat an opening note or the last command', async () => {
  const {run, session, control, caption} = preview();
  const text = '刚接通，讲个关于鸽子的段子。';
  session.userTexts.push({text, note: true, opening: true});
  for (const frame of [35, 35, 49]) await run({frame, name: 'delegate', arguments: {kind: 'task', text}});
  expect(control).toHaveBeenCalledTimes(2);
  expect(control).toHaveBeenCalledWith('POST', '/control/agents/dsh/tasks', expect.objectContaining({text}));
  expect(caption.mock.calls.map(([, result]) => result.state)).toEqual(['delegated', 'delegated']);
});

it('answers repeated localized help requests and a subsequent navigation, including after a failure', async () => {
  const {run, app, session, page} = preview();
  for (let frame = 0; frame < 5; frame++) {
    await run({frame, name: 'read_help', arguments: {topic: 'harness', lang: 'zh'}});
  }
  page.mockRejectedValueOnce(new Error('unavailable'));
  await run({frame: 13, name: 'read_page', arguments: {page: '/'}});
  await run({frame: 24, name: 'show_page', arguments: {page: '/transcribe/'}});
  expect(app).toHaveBeenCalledTimes(5);
  expect(page).toHaveBeenCalledTimes(2);
  expect(session.sendToolResult).toHaveBeenCalledTimes(7);
});

it('does not act on a queued command after its call was replaced', async () => {
  const {run, call, control} = preview();
  const pending = run({frame: 2, name: 'delegate', arguments: {text: 'test'}});
  call.session = {};
  await pending;
  expect(control).not.toHaveBeenCalled();
});

it('sends the first call immediately, then waits for the spoken tail even after the decoder flush', async () => {
  const {run, call, control, speech, page, audio, session} = preview();
  let complete;
  const decoded = [];
  const played = new Promise(resolve => { complete = resolve; });
  audio.whenPlayed.mockReturnValueOnce(played);
  call.toolSpeech = speech(audio, callback => decoded.push(callback));
  call.toolSpeech.start();
  await run({frame: 1, name: 'scroll', arguments: {direction: 'down'}});
  expect(page).toHaveBeenCalledTimes(1);
  const second = run({frame: 2, name: 'delegate', arguments: {kind: 'task', text: 'next'}});
  const third = run({frame: 3, name: 'scroll', arguments: {direction: 'down'}});
  await Promise.resolve();
  expect(control).not.toHaveBeenCalled();
  expect(decoded).toHaveLength(0);
  call.toolSpeech.finish();
  expect(audio.whenPlayed).not.toHaveBeenCalled();
  decoded.shift()();
  await Promise.resolve();
  expect(control).not.toHaveBeenCalled();
  expect(page).toHaveBeenCalledTimes(1);
  call.toolSpeech.start(); // no waiting for the next reply
  complete();
  await Promise.all([second, third]);
  expect(control).toHaveBeenCalledTimes(1);
  expect(control.mock.invocationCallOrder[0]).toBeLessThan(page.mock.invocationCallOrder[1]);
  expect(session.sendToolResult).toHaveBeenCalledTimes(2);
});

it('dispatches the first tool of each new user request before playout ends', async () => {
  const {run, call, page, speech, audio} = preview();
  call.toolSpeech = speech(audio, callback => callback());
  for (const request of [100, 120]) {
    call.lastRequestAt = request;
    call.toolSpeech.start();
    await run({frame: request, name: 'scroll', arguments: {direction: 'down'}});
    call.toolSpeech.finish();
  }
  expect(page).toHaveBeenCalledTimes(2);
  expect(audio.whenPlayed).not.toHaveBeenCalled();
});

it('handles a turn without spoken words and a cut that discards a pending Opus marker', async () => {
  const {run, call, page, speech, audio} = preview();
  const decoded = [];
  call.toolSpeech = speech(audio, callback => decoded.push(callback));
  const go = frame => run({frame, name: 'scroll', arguments: {direction: 'down'}});
  await go(11);
  const second = go(12);
  decoded.shift()();
  await second;
  expect(page).toHaveBeenCalledTimes(2);
  call.toolSpeech.start();
  const third = go(13);
  call.toolSpeech.finish();
  decoded.length = 0; // an interruption cleared the old decoder
  call.toolSpeech.finish();
  decoded.shift()();
  await third;
  expect(page).toHaveBeenCalledTimes(3);
  expect(audio.whenPlayed).toHaveBeenCalledTimes(2);
});

it('drops a stale queued action when the speaker switches scenes during playout', async () => {
  const {run, call, speech, audio, control} = preview();
  call.toolSpeech = speech(audio, callback => callback());
  await run({frame: 1, name: 'read_help', arguments: {topic: 'harness'}});
  call.toolSpeech.start();
  const pending = run({frame: 3, name: 'delegate', arguments: {text: 'after the reply'}});
  call.session = {};
  call.toolSpeech.finish();
  await pending;
  expect(control).not.toHaveBeenCalled();
});

it('reports private page notices without turning them into DSH tasks', async () => {
  const {run, control, session, caption} = preview();
  session.userTexts.push({text: 'Private paste notice', note: true});
  await run({frame: 1, name: 'delegate', arguments: {text: '[paste #1]'}});
  expect(control).not.toHaveBeenCalled();
  expect(session.sendToolResult).toHaveBeenCalledWith(expect.stringContaining('result failed'));
  expect(caption).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({state: 'failed'}));
});

const callPrompt = runInNewContext(section('function callPrompt(', 'async function begin(') + '\ncallPrompt', {timeOfDayLabel});

it('adds the local calendar date to both scene contracts without sending a holiday task to DSH', () => {
  const plan = {sessionMode: 'delegation', memories: ['original'], sceneInstructions: 'Use real tools.'};
  const current = {plan, promptLanguage: 'zh', opener: '讲个段子。', computer: {host: 'dsh'}};
  const result = callPrompt(current, true, new Date(2026, 11, 26, 1));
  expect(result.cue).toBe('你好！');
  expect(result.sceneInstructions).toContain('圣诞假期');
  expect(result.sceneInstructions).not.toContain('圣诞快乐');
  expect(result.sceneInstructions).toContain('2026年12月26日');
  expect(result.sceneInstructions).toContain('星期六');
  expect(result.memories.at(-1)).toContain('2026年12月26日');
  expect(result.sceneInstructions).not.toContain('讲个段子。');
  expect(result.sceneInstructions).toContain('Use real tools.');
  expect(plan.memories).toEqual(['original']);
  expect(callPrompt({...current, switchedAt: 1}, true, new Date(2026, 11, 26)).cue).toBe('你好！');
  expect(callPrompt({...current, opener: ''}, true, new Date(2026, 11, 26)).cue).toBe('');
});

it('keeps an English role prompt and the local date through New Year without a stale greeting', () => {
  const plan = {sessionMode: 'qa', instructions: 'Role: explorer.', memories: []};
  const current = {plan, promptLanguage: 'en', opener: 'Hello!'};
  const holiday = callPrompt(current, true, new Date(2026, 11, 25, 23));
  expect(holiday.cue).toBe('Hello!');
  expect(holiday.instructions).toContain('Christmas holidays');
  for (const [offset, name] of ['Christmas Eve', 'Christmas Day', 'Boxing Day'].entries()) {
    const local = new Date(2026,11,24+offset,23,58);
    expect(callPrompt(current, true, local).instructions).toContain('Today is '+name+'.');
  }
  expect(callPrompt(current, true, new Date(2026,11,27,0,1)).instructions).not.toContain('Christmas');
  expect(callPrompt({...current, opener: {spoken:'Hello, love.'}}, true, new Date(2026,11,25)).cue).toBe('');
  expect(holiday.instructions).toContain('Role: explorer.');
  expect(holiday.instructions).toContain('Friday, December 25, 2026');
  const ordinary = callPrompt(current, true, new Date(2027, 0, 1, 0));
  expect(ordinary.cue).toBe('Hello!');
  expect(ordinary.instructions).not.toContain('Christmas');
  expect(ordinary.instructions).toContain('Friday, January 1, 2027');
  expect(callPrompt(current, false, new Date(2026, 11, 25))).toMatchObject({cue: 'Hello!', instructions: plan.instructions});
});

it('keeps Unhinged immediately after Lover and retires outdated stored choices', () => {
  expect(TONE_MODES.map(t => t.id)).toEqual(['open', 'romantic', 'unhinged', 'custom']);
  expect(toneById('roast').id).toBe('open');
  expect(toneById('storyteller').id).toBe('open');
  expect(toneById('romantic')).toMatchObject({label: 'Lover', short: 'Lover', labelZh: '温柔调情', shortZh: '温柔调情'});
});

it('uses a neutral opener and the standard assistant prompt in the default mode', () => {
  expect(toneById('open')).toMatchObject({prompt: '', promptZh: ''});
  for (const lang of ['zh', 'en']) {
    let history = {};
    for (let i = 0; i < 3; i++) {
      const a = buildPreviewOpening('open', {lang, history});
      expect(a.live).not.toMatch(/friend|老友|朋友|发消息/);
      history = a.nextHistory;
    }
  }
});

it('varies a full rotation of Lover calls without storing transcripts or forcing a holiday greeting', () => {
  let history = {};
  const cues = new Set();
  for (let n = 0; n < 4; n++) {
    const opening = buildPreviewOpening('romantic', {lang: 'en', now: new Date(2026, 11, 25, 10), history});
    expect(opening.live).not.toContain('Merry Christmas');
    expect(opening.live).not.toMatch(/How.s your day|[()（）]|[Ss]ystem prompt/);
    cues.add(opening.live);
    history = opening.nextHistory;
    expect(Object.values(history).flat().every(Number.isInteger)).toBe(true);
  }
  expect(cues.size).toBe(4);
  const zh = buildPreviewOpening('romantic', {lang: 'zh', switched: true, now: new Date(2026, 11, 25), history});
  expect(zh.live).toMatch(/[\u4e00-\u9fa5]/);
  expect(zh.live).not.toContain('圣诞快乐');
});

it('offers a live persona-specific tour and never supplies an assistant script', () => {
  for (const lang of ['en', 'zh']) {
    const tour = new Set();
    for (const {id} of TONE_MODES) {
      const a = buildPreviewOpening(id, {lang, scene: 'fourhz'});
      const b = buildPreviewOpening(id, {lang, scene: 'fourhz', history: a.nextHistory});
      expect(a.live).not.toBe(b.live);
      expect(a.spoken).toBeUndefined();
      expect(openingMessage(a, {})).toBeUndefined();
      if (id === 'romantic') expect(a.live).toMatch(/darling|sweetheart|宝贝|亲爱的/i);
      if (id === 'unhinged') expect(a.live).toMatch(/roast|损|开涮/i);
      for (const cue of [a.live,b.live]) tour.add(cue);
    }
    expect(tour.size).toBe(2 * TONE_MODES.length);
  }
});

it('never invents a caller turn or a task to open a conversation', () => {
  for (const lang of ['en', 'zh']) for (const {id} of TONE_MODES) {
    let history = {};
    for (let n = 0; n < 10; n++) {
      const opening = buildPreviewOpening(id, {lang, history});
      expect(opening.live).toBeTruthy();
      expect(opening.cue).toBeUndefined();
      expect(opening.live).not.toMatch(/Talk me into|Give me just|你想怎么跟我打招呼|先讲两句|delegate|[()（）]/);
      history = opening.nextHistory;
    }
  }
});

it('opens page tools with speech alone and never reads internal descriptions or translates a custom persona', () => {
  for (const lang of ['zh', 'en']) {
    for (const scene of ['about', 'robot-yard', 'voice-cloning', 'fourhz']) {
      const lines = [];
      let history = {};
      for (let i = 0; i < 4; i++) {
        const event = buildPreviewOpening('open', {lang, scene, switched: true, history});
        expect(event.cue).toBeUndefined();
        expect(event.live).not.toMatch(/当前场景|你是|[()（）]|delegate|_robot|use_voice|read_help/);
        lines.push(event.live);
        history = event.nextHistory;
      }
      expect(new Set(lines).size).toBe(scene === 'fourhz' || scene === 'voice-cloning' ? 2 : 1);
      expect(buildPreviewOpening('custom', {lang, scene}).live).toBeTruthy();
    }
  }
});

it('uses the last completed line only inside one plain call, never in the standing system prompt', () => {
  const resume = runInNewContext(section('function toneContinuation(', 'async function begin(')
    + '\ntoneContinuation', {localPreview: () => true});
  const session = {};
  const plan = {target: {kind: 'plain'}, instructions: 'Lover.', memories: []};
  const current = {session, plan, promptLanguage: 'en', lastSpokeAt: 23,
    previousAnswer: {session, turn: 23, text: 'The kitten is hiding under the piano.'}};
  const continuation = resume(current, plan);
  const opener = buildPreviewOpening('romantic', {lang: 'en', continuation});
  const message = callPrompt({...current, opener, switchedAt: 1}, true);
  expect(message.cue).toBe('');
  expect(message.instructions).not.toContain('kitten');
  const event = openingMessage(opener, {live_opening: 1});
  expect(event).toEqual({type: 'input.text', role: 'tool', text: 'result connected\n' + opener.live});
  expect(event.text).toContain('kitten');
  expect(event.text).toContain('darling');
  expect(openingMessage(opener, {})).toBeUndefined();
  expect(resume({...current, switchedAt: 24}, plan)).toBeUndefined();
  const hello = {session, previousAnswer: {session, text: 'Hello there!'}};
  expect(resume(hello, plan)).toBeUndefined();
  expect(resume({...hello, lastSpokeAt: 0, previousAnswer: {...hello.previousAnswer, turn: 0}}, plan)).toBeUndefined();
  for (const change of [{session: {}}, {lastSpokeAt: 24}, {replyOpen: true}, {pasteTurn: 23}, {previousAnswer: null}]) {
    expect(resume({...current, ...change}, plan)).toBeUndefined();
  }
  expect(resume(current, {...plan, target: {kind: 'demo'}})).toBeUndefined();
});

it('keeps DSH tasks visible but spares a second readout of the Guangzhou paste on the same turn', () => {
  const session = {sendToolResult: vi.fn(() => true)};
  const call = {session, lastSpokeAt: 100, previousAnswer: {turn: 100, session, text: "总结好了：第一，今天广州晴到多云、早上有霾；第二，气温七到十三度，但现在北风大，只有五六度的体感；第三，基本不会下雨，主要注意风冷。待办就一条：出门穿厚外套或防风衣，早上有灰的话可以戴个口罩。"}};
  const held = {turn: 100, at: 1, paste: "广州今天晴到多云，早上有点霾，气温 7 到 13 度，现在约 10 度。不过北风挺大，体感只有五六度，基本不下雨，出门记得穿厚点、防风。", result: "广州今天晴到多云，早上有轻微霾，气温 7 到 13 度，现在大约 10 度。不过北风比较大，体感只有五六度，基本不会下雨。出门穿厚一点、注意防风就行，其他不用太担心。"};
  const deliver = runInNewContext(section('const PROGRESS_FIRST_MS =', 'function tellLocalProgress(')
    + '\ndeliverHeldResults', {call});
  function play(change = {}) {
    session.sendToolResult.mockClear();
    call.heldResults = [{text: 'result done', ...held, ...change}];
    deliver(call);
    expect(call.heldResults).toHaveLength(0);
    return session.sendToolResult.mock.calls.length;
  }
  expect(play()).toBe(0);
  expect(play({result: held.result.replace('13', '12')})).toBe(1);
  expect(play({result: 'result failed'})).toBe(1);
  expect(play({result: held.result + ' https://foo.test/weather'})).toBe(1);
  expect(play({paste: undefined})).toBe(1);
  expect(play({turn: 99})).toBe(1);
  call.previousAnswer.text = '收到了，我来总结。';
  expect(play()).toBe(1);
});

it('maps the Chinese voice list without mutating the English schema or another scene', () => {
  const tool = {name: 'use_voice', parameters: {properties: {voice: {enum: ['Cute female voice', 'Low male voice', 'Anime character']}}}};
  const original = [tool, {name: 'other'}];
  const voiced = voiceToolsForLanguage(original, 'zh');
  expect(voiced[0].parameters.properties.voice.enum[2]).toBe('动漫角色');
  expect(voiced[0].description).toContain('3 动漫角色');
  expect(voiced[1]).toBe(original[1]);
  expect(voiceToolsForLanguage(original, 'en')).toBe(original);
  expect(tool.parameters.properties.voice.enum[2]).toBe('Anime character');
  const unknown = {name: 'use_voice', parameters: {properties: {voice: {enum: ['Studio']}}}};
  expect(voiceToolsForLanguage([unknown], 'zh')[0]).toBe(unknown);
});
