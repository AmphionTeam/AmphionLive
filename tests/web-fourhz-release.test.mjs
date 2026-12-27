import {docsTool} from '../harness/hosts/web/help-docs.js';
import {test, beforeAll} from 'vitest';
import {SERVING_NAME_RULE, SUBMITTED_TEXT_RULE} from '../harness/hosts/web/prompt-template.js';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {toneById} from '../harness/hosts/web/tone-modes.js';
import * as workspace from '../harness/hosts/web/workspace-preview.js';
import * as tools from '../harness/hosts/web/app-tools.js';
import * as service from '../harness/hosts/web/service-calls.js';
import {sceneGuide} from '../harness/hosts/web/scene-picker.js';
import {sceneGreeting} from '../harness/hosts/web/scene-greetings.js';
import {STARTER_SCENES} from '../harness/hosts/web/starter-scenes.js';
import {DuplexSession} from '../harness/hosts/web/client.js';

const asset = name => readFileSync(new URL('../harness/hosts/web/' + name, import.meta.url));
const source = asset('app.js').toString();
const scenes = ['normal', 'fourhz', 'order', 'blank', 'about', 'robot-yard', 'voice-cloning'];
const gameTools = {
  'robot-yard': ['move_robot', 'go_to', 'look', 'restart_level', 'choose_level'],
  'voice-cloning': ['use_voice'],
};
const server = {kind: 'server', agent_id: 'release-test', online: true};
const tool = name => ({name, description: name, parameters: {type: 'object', properties: {}}});
const store = {instructions: 'An offline restaurant simulation.', tools: [tool('place_order')]};
const choices = {
  settingsLocked: true,
  voices: ['default'],
  scenes: scenes.map(x => (x === 'normal' ? 'plain' : x)),
};
const functionText = name => {
  const at = source.indexOf('function ' + name + '(');
  assert.notEqual(at, -1, name);
  return source.slice(at, source.indexOf('\n}', at) + 2);
};
const context = lang => ({
  ...tools,
  ...workspace,
  ...service,
  SERVICE_WITHOUT_TOOLS: service.SERVICE_WITHOUT_TOOLS,
  SERVING_NAME_RULE,
  SUBMITTED_TEXT_RULE,
  toneById, toneMode: 'default', activeToneLang: () => lang, modelOpensFirst: false,
  publicDemo: true,
  appToolsOn: true,
  mode: 'delegation',
  appToolChoices: agent => ({...choices, canResetVoice: agent?.workspace === 'voice-cloning'}),
  selectedAgent: () => server,
  promptLanguageChoice: () => lang,
  nameRule: () => 'AmphionLive',
  sessionHooks: [],
  methods: {local: true},
  serviceLanguage: () => lang,
});
function getPlan(scene, lang) {
  const target =
    scene === 'about'
      ? {kind: 'plain', help: true, voiceOnly: true}
      : scene === 'normal'
        ? {kind: 'plain'}
        : scene === 'order'
          ? {kind: 'service', store}
          : {
              kind: 'demo',
              agent: {workspace: scene},
              workspace: workspace.demoWorkspace({workspace: scene}),
            };
  const functions = ['sessionPlan', 'publicNeedsAgent', 'helpContext', 'nameRule', 'localAgentLine']
    .map(functionText)
    .join('\n');
  return runInNewContext(functions + '\nsessionPlan(target)', {...context(lang), docsTool, target});
}
beforeAll(async () => {
  globalThis.location = {
    protocol: 'https:',
    hostname: 'release.invalid',
    origin: 'https://release.invalid',
  };
  workspace.configureWorkspaces({
    publicDemo: true,
    request: async path => {
      if (path === '/demo/workspaces')
        return Response.json({
          preview_port: 8000,
          workspaces: STARTER_SCENES.map(name => ({
            name,
            kind: gameTools[name] ? 'game' : undefined,
            pages:
              name === 'fourhz'
                ? [{page: '/'}, {page: '/billing/'}, {page: '/docs/start/'}, {page: '/transcribe/'}]
                : [],
          })),
        });
      const id = path.split('/')[3];
      return Response.json((gameTools[id] || []).map(tool));
    },
  });
  await workspace.loadDemoWorkspaces();
});

test('release coverage tracks every scene in the public picker', () => {
  const order = source.match(/const FOURHZ_SCENE_ORDER = new Map\((\[[^\]]+\])/)[1];
  assert.deepEqual(Array.from(runInNewContext(order, {ABOUT_SCENE: 'about'})), scenes);
  assert.deepEqual(
    [...STARTER_SCENES].sort(),
    scenes.filter(s => !['normal', 'about', 'order'].includes(s)).sort()
  );
});

for (const lang of ['en', 'zh'])
  for (const id of scenes)
    test(lang + ' / ' + id + ' / startup, permissions and action', async () => {
      const guide = sceneGuide(id, lang);
      assert(guide.title && guide.tips.length);
      const p = getPlan(id, lang);
      const names = Array.from(p.tools, t => t.name);
      assert.equal(p.sessionMode, 'delegation');
      assert.equal(new Set(names).size, names.length);
      assert(names.includes('change_setting'));
      const delegate = ['normal', 'fourhz', 'blank', 'voice-cloning'].includes(id);
      assert.equal(Boolean(p.computer), delegate);
      assert.equal(p.withoutTools.includes('delegate'), !delegate);
      assert.equal(
        names.includes('read_help'),
        ['normal', 'about', 'fourhz', 'blank'].includes(id)
      );
      assert.equal(names.includes('grep_docs'), id === 'about');
      const greeting = sceneGreeting(id, lang);
      if (id === 'about' || STARTER_SCENES.includes(id)) {
        const file = id === 'about' ? 'about-' + lang : greeting.file;
        const clip = asset('greetings/' + file + '.pcm');
        assert(clip.length >= 48000 && clip.length <= 864000 && clip.length % 2 === 0);
        let power = 0;
        for (let i = 0; i < clip.length; i += 2) power += clip.readInt16LE(i) ** 2;
        assert(Math.sqrt(power / (clip.length / 2)) > 35, 'silent greeting');
      }
      if (id === 'normal') {
        assert(p.memories.some(m => m.includes('read_help')));
        let view;
        const r = tools.runAppTool(
          {name: 'open_view', arguments: {view: 'about'}},
          {open: v => (view = v)},
          {language: lang, settingsLocked: true}
        );
        assert.equal(view, 'help');
        assert.match(r.say, /AmphionLive/);
        assert.equal(/[\u4e00-\u9fff]/.test(r.say), lang === 'zh');
      } else if (id === 'about') {
        assert.equal(tools.HELP_TOPICS.length, 22);
        for (const topic of tools.HELP_TOPICS) {
          let shown;
          const result = tools.runAppTool(
            {name: 'read_help', arguments: {topic, lang}},
            {showHelp: t => (shown = t), scenes: () => []}
          );
          assert.equal(shown, topic);
          assert.equal(result.lang, lang);
          assert(result.say && result.details && !result.say.endsWith('.say'));
          assert.equal(/[\u4e00-\u9fff]/.test(result.say), lang === 'zh');
          assert(p.memories.some(m => m.includes('(' + topic + ')')));
        }
      } else if (id === 'order') {
        assert(!p.basePrompt && p.withoutTools.includes('memory'));
        assert.deepEqual(names, ['place_order', 'change_setting']);
        const order = new service.ServiceBackend(store).run('place_order', {
          fulfillment: 'pickup',
          time: 'asap',
        });
        assert.equal(order.status, 'ok');
        assert(order.order_no);
      } else if (id === 'fourhz') {
        for (const k of [
          'read_page',
          'show_page',
          'search_site',
          'scroll',
          'go_back',
          'go_forward',
        ])
          assert(names.includes(k));
        const page = p.tools.find(t => t.name === 'read_page').parameters.properties;
        assert(page.page.enum.includes('/billing/'));
        assert(page.lang.enum.includes(lang));
      } else if (id === 'blank') {
        assert.equal(p.computer.workspace, 'blank');
        assert.equal(p.computer.agent_id, server.agent_id);
        assert(!names.includes('read_page'));
      } else {
        for (const k of gameTools[id]) assert(names.includes(k));
        assert(!names.includes('read_page') && !names.includes('open_view'));
        if (id === 'voice-cloning') {
          let restored;
          const result = tools.runAppTool(
            {name: 'change_setting', arguments: {name: 'voice', value: 'default'}},
            {
              change: (name, value) => {
                restored = value;
                return {value};
              },
            },
            {settingsLocked: true, canResetVoice: true}
          );
          assert.equal(restored, 'default');
          assert(result.ok);
        } else assert(!names.includes('use_voice'));
      }
    });

test('a routed section focuses exactly once without a second answer or tool update', async () => {
  for (const topic of tools.HELP_TOPICS) {
    const scrolled = [],
      focused = [];
    const ctx = {
      ...context('en'),
      view: 'help',
      reportSampleLoaded: true,
      document: {querySelectorAll: () => []},
      matchMedia: () => ({matches: true}),
      toolCaption: () => {},
      $: id => ({
        dataset: {},
        focus: () => focused.push(id),
        scrollIntoView: () => scrolled.push(id),
      }),
    };
    const showHelp = runInNewContext('(' + functionText('openHelp') + ')', ctx);
    const run = runInNewContext('(async ' + functionText('runPageAppTool') + ')', {
      ...ctx,
      appToolApi: {showHelp},
    });
    const session = {
      readyInfo: {fourhz_about: 1},
      sendToolResult: () => assert.fail('duplicate response'),
    };
    await run({}, session, {
      name: 'read_help',
      arguments: {topic, lang: 'en'},
      fourhz_answered: true,
    });
    assert.deepEqual(scrolled, ['help-' + topic]);
    assert.deepEqual(focused, scrolled);
  }
});

test('opening About during a call uses the existing tools and announces only on entry', () => {
  const p = getPlan('normal', 'en');
  assert(p.tools.some(t => t.name === 'read_help'));
  const sent = [];
  const call = {
    tools: p.tools,
    session: {
      readyInfo: {fourhz_about: 1},
      sendJson: m => sent.push(m),
      update: () => assert.fail('unnecessary tool change'),
    },
  };
  const display = functionText('show');
  const nav = display.slice(
    display.indexOf('  if (view !== next &&'),
    display.indexOf('  view = next;')
  );
  const open = runInNewContext('(next,announceAbout=true)=>{' + nav + 'view=next}', {
    call,
    view: 'talking',
  });
  open('help');
  open('help');
  open('talking');
  open('help', false);
  assert.deepEqual(
    sent.map(m => [m.type, m.open, m.announce]),
    [
      ['about.view', true, true],
      ['about.view', false, false],
      ['about.view', true, false],
    ]
  );
  const read = {name: 'read_help'};
  const grep = {name: 'grep_docs'};
  assert.deepEqual(tools.gatewayAbout([read], false), {fourhz_about: 'available'});
  assert.deepEqual(tools.gatewayAbout([read], true), {fourhz_about: 'open'});
  assert.deepEqual(tools.gatewayAbout([grep, read], true), {});
  assert.deepEqual(tools.gatewayAbout([], false), {});
  assert.match(source, /publicDemo \? gatewayAbout\(current.tools, about\)/);
  assert.equal(typeof DuplexSession.prototype.sendJson, 'function');
});

test('browser receipts use the current question and preserve the exact worker frame', async () => {
  const results = [];
  const session = {
    readyInfo: {inline_read_help: true},
    sendToolResult: (raw, meta) => results.push([JSON.parse(raw).lang, meta.readHelpFrame]),
  };
  const call = {
    session,
    plan: {target: {kind: 'plain'}},
    promptLanguage: 'zh',
    userSaidAt: Date.now(),
  };
  const run = runInNewContext('(async ' + functionText('runPageAppTool') + ')', {
    ...context('zh'),
    call,
    APP_TOOLS_PER_REQUEST: 8,
    performance,
    toolCaption: () => {},
    publicNeedsAgent: () => true,
    appToolApi: {showHelp() {}},
  });
  for (const [frame, lastUserText, lang] of [
    [233, 'What does the benchmark measure?', 'zh'],
    [256, '请用中文回答', 'en'],
    [271, '用英语回答这个问题', 'zh'],
    [289, '', 'en'],
  ]) {
    call.lastUserText = lastUserText;
    await run(call, session, {name: 'read_help', frame, arguments: {topic: 'benchmarks', lang}});
  }
  assert.deepEqual(results, [
    ['en', 233],
    ['zh', 256],
    ['en', 271],
    ['en', 289],
  ]);
});

test('voice scene switching exposes About and distinguishes it from a plain call', () => {
  const ctx = {
    ...context('en'),
    sceneGuide,
    tr: k => k,
    localWorkspaces: () => [],
    serviceStores: () => [],
    VOICES: [],
    spokenTitle: w => w.name,
    demoWorkspaces: () => [],
    demoReadOnly: () => true,
  };
  const choices = runInNewContext('(' + functionText('appToolChoices') + ')', ctx)();
  const schema = tools.appSessionTools(choices).find(t => t.name === 'change_setting');
  assert(schema.parameters.properties.value.enum.includes('about'));
  const entries = runInNewContext('(' + functionText('sceneEntries') + ')', ctx)();
  assert.equal(entries.find(s => s.name === 'about').help, true);
  assert.equal(tools.guessScene('关于页面', entries).kind, 'about');
  assert.notEqual(getPlan('about', 'en').target.help, getPlan('normal', 'en').target.help);
});

test('Robot Yard and Voice Cloning send actions only to their active preview', async () => {
  globalThis.window = new EventTarget();
  for (const [id, name, args] of [
    ['robot-yard', 'look', {}],
    ['voice-cloning', 'use_voice', {voice: 'Whisper'}],
  ]) {
    let calls = 0;
    const frame = Object.assign(new EventTarget(), {
      dataset: {},
      hasAttribute: () => false,
      getAttribute: () => '/demo/' + id + '/',
      contentWindow: {
        postMessage(message) {
          calls++;
          assert.equal(message.type, 'amphion.tool');
          assert.equal(message.name, name);
          assert.deepEqual(message.arguments, args);
          window.dispatchEvent(
            Object.assign(new Event('message'), {
              source: frame.contentWindow,
              data: {type: 'amphion.tool.result', id: message.id, result: {ok: true}},
            })
          );
        },
      },
    });
    const send = (callName, arguments_) =>
      workspace.runDemoTool({workspace: id}, {name: callName, arguments: arguments_}, '', frame);
    assert.deepEqual(await send(name, args), {ok: true});
    assert.equal(await send(id === 'robot-yard' ? 'use_voice' : 'look', {}), null);
    if (id === 'voice-cloning') assert.equal((await send(name, {voice: 'current'})).changed, false);
    assert.equal(calls, 1);
  }
});

test('Web Coding foregrounds a completed preview once, never a failed or stale project', () => {
  const current = {},
    card = {status: 'running', previewed: true},
    actions = [];
  const show = runInNewContext('(' + functionText('showCompletedPreview') + ')', {
    call: current,
    preview: {active: true},
    view: 'help',
    $: id => id,
    selectPane: (_, p) => actions.push(p),
    setPreviewMode: flag => actions.push(flag),
    show: page => actions.push(page),
  });
  for (const status of ['running', 'failed', 'stopped']) show(current, {...card, status});
  card.status = 'done';
  show({}, card);
  show(current, {...card, previewed: false});
  assert.deepEqual(actions, []);
  show(current, card);
  show(current, card);
  assert.deepEqual(actions, ['preview', true, 'talking']);
});

test('About plays its clip once or requests speech on a missing clip, never over the caller', async () => {
  const ready = source.slice(
    source.indexOf('    if (welcome) {', source.indexOf("session.on('ready'")),
    source.indexOf('    // Websites and games', source.indexOf("session.on('ready'"))
  );
  assert(ready.includes('playGreeting'));
  for (const [pcm, interrupted, want] of [
    [new ArrayBuffer(96000), false, 'clip'],
    [undefined, false, 'speech'],
    [undefined, true, ''],
    [new ArrayBuffer(2), true, ''],
  ]) {
    let played = '';
    const current = {plan: {greeting: true}, audio: {playGreeting: () => (played += 'clip')}};
    runInNewContext(ready, {
      welcome: {text: 'Welcome'},
      current,
      info: {fourhz_about: 1},
      about: true,
      view: 'help',
      mine: () => true,
      addCaption: () => {},
      welcomeAudio: Promise.resolve(pcm),
      session: {
        sendJson: frame => {
          assert.equal(frame.type, 'about.view');
          assert.equal(frame.open, true);
          played += 'speech';
        },
      },
    });
    if (interrupted) current.lastSpokeAt = 1;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(played, want);
  }
});

test('an About call can leave and return three times without repeating its introduction', () => {
  const show = functionText('show');
  const nav = show.slice(show.indexOf('  if (view !== next &&'), show.indexOf('  view = next;'));
  const init = source.slice(
    source.indexOf("    if (info.fourhz_about === 1 && view === 'help' && !about)"),
    source.indexOf('    current.previewProject =', source.indexOf("session.on('ready'"))
  );
  for (const mode of ['direct', 'topic', 'manual', 'connecting']) {
    const sent = [];
    const info = {fourhz_about: 1};
    const session = {readyInfo: info, sendJson: m => sent.push(m)};
    const call = {session};
    const view = mode === 'direct' || mode === 'connecting' ? 'help' : 'talking';
    const change = runInNewContext(init + '\n(next,announceAbout=true)=>{' + nav + 'view=next}', {
      about: mode === 'direct',
      call,
      current: call,
      view,
      session,
      info,
    });
    change('help', mode !== 'topic');
    for (let i = 0; i < 3; i++) {
      change('talking');
      change('help');
    }
    assert.equal(
      sent.filter(m => m.open && m.announce).length,
      ['manual', 'connecting'].includes(mode) ? 1 : 0
    );
    assert.equal(sent.filter(m => !m.open).length, 3);
    assert.equal(sent.at(-1).open, true);
    assert.equal(sent.at(-1).announce, false);
  }
});

test('named destinations open the requested preview independently of history', async () => {
  const agent = {workspace: 'fourhz'};
  const instructions = workspace.demoVoiceInstructions(agent).join(' ');
  assert(instructions.includes('playground 在线体验 = /transcribe/'));
  const preview = Object.assign(Object.create(workspace.WorkspacePreview.prototype), {
    workspace: {name: 'fourhz'},
    page: '',
    openLink: {},
    pageUrl: p => p,
    trail: [],
    forwardTrail: [],
    goTo(page, fromHistory) {
      assert(fromHistory);
      this.page = page;
    },
  });
  const run = (name, args) =>
    workspace.runDemoTool(
      agent,
      {name, arguments: args},
      '打开',
      null,
      page => {
        preview.remember(page);
        return true;
      },
      direction => preview.navigateHistory(direction)
    );
  for (const page of ['/billing/', '/docs/start/', '/', '/', '/transcribe/']) {
    const result = await run('show_page', {page, lang: 'zh'});
    assert.equal(result.page, page);
    assert.equal(preview.page, page.slice(1) + '?lang=zh');
  }
  assert.equal((await run('go_back', {})).ok, true);
  assert.equal(preview.page, '?lang=zh');
  assert.equal((await run('go_forward', {})).ok, true);
  assert.equal(preview.page, 'transcribe/?lang=zh');
});
