/*
 * The voice model's tools for this page itself (session_tools, run in the browser like a workspace's page tools):
 * open a part of the app, read and change the settings, and explain a feature from Help.
 * app.js supplies what each one does (`app` below); this module holds their definitions, checks the arguments and
 * shapes the compact JSON results the model answers from.
 */
import {messages} from './i18n.js';
import HELP_TEXT from './locales/help.js';

export const HELP_TOPICS = ['overview', 'open_source', 'harness', 'duplex', 'dataset', 'models', 'benchmarks', 'reproduce', 'setup',
  'talking', 'messages', 'tools', 'delegation', 'preview', 'scenes', 'attach', 'voice', 'language', 'frontend', 'backend',
  'voicecontrol', 'privacy'];
export const VIEWS = ['chat', 'workspace', 'settings', 'about', 'help'];
export const SETTINGS_SECTIONS = ['frontend', 'backend', 'account'];
const SETTINGS = ['voice', 'scene'];
export const FOURHZ_SCENE_ALIASES = ['Four Hertz', 'fourhz.ai', '4Hz', '4 赫兹', '四赫兹'];
// A docs-enabled call owns both lookups in the browser. Enabling the
// older caption router as well can inject a second, generic answer.
export function gatewayAbout(tools, open) {
  if (!tools.some(t => t.name === 'read_help') || tools.some(t => t.name === 'grep_docs')) return {};
  return {fourhz_about: open ? 'open' : 'available'};
}

export const APP_TOOL_NAMES = new Set(['open_view', 'get_settings', 'change_setting', 'read_help', 'grep_docs']);

const help = {en: messages(HELP_TEXT, 'en'), zh: messages(HELP_TEXT, 'zh-CN')};
const ABOUT_OPEN_DESCRIPTION = ' After opening About (关于), give the short introduction from the say field. '
  + 'For a specific topic call read_help directly. It opens the section and returns the answer.';

/** One Help entry in the user's language, including the longer answer used in a call. */
export function helpEntry(topic, lang = 'en') {
  const [tag, locale] = lang === 'zh' ? ['zh', 'zh-CN'] : ['en', 'en'];
  const t = help[tag];
  const text = t(`${topic}.body`);
  return {title: t(`${topic}.title`), text, say: t(`${topic}.say`),
    details: HELP_TEXT[locale][`${topic}.spokenDetails`] ?? text};
}

/**
 * The definitions sent as session_tools; `voices` and `scenes` are the values change_setting accepts (a scene with its
 * title in brackets where that differs, which sceneName reads back).
 */
export function appSessionTools({voices, scenes, help = false, settingsLocked = false, canDelegate = true, canResetVoice = false}) {
  const lang = {type: 'string', enum: ['en', 'zh'], description: 'The language requested in the current question'};
  if (settingsLocked) {
    const sceneIds = scenes.map(sceneName);
    const values = [...new Set(canResetVoice ? [...sceneIds, 'default'] : sceneIds)];
    const tools = [
      {name: 'open_view', description: 'When the user asks to open a page, open Chat, Scenes or About without ending the call. '
        + 'Both about and help open the About page.' + ABOUT_OPEN_DESCRIPTION,
        parameters: {type: 'object', additionalProperties: false, required: ['view'], properties: {
          view: {type: 'string', enum: VIEWS.filter(view => view !== 'settings')}}}},
      {name: 'change_setting', description: 'Switch this call to an existing scene (切换场景). Set name to scene and value '
        + 'to the scene ID when asked to switch to or open a listed scene, including its website. '
        + `Available scenes: ${scenes.join(', ')}.`
        + (canDelegate ? ' To build or change something in the current scene, delegate the request.' : '')
        + (canResetVoice ? ' When asked to restore the assistant’s original voice, set name to voice and value to default.' : ''),
        parameters: {type: 'object', additionalProperties: false, required: ['name', 'value'], properties: {
          name: {type: 'string', enum: canResetVoice ? SETTINGS : ['scene']},
          value: {type: 'string', ...(values.length ? {enum: values} : {})}}}},
    ];
    if (help) tools.push(appSessionTools({voices, scenes, help}).find(tool => tool.name === 'read_help'));
    return tools;
  }
  return [
    {name: 'open_view', description: 'Open a part of the AmphionLive app the user is looking at: chat (the conversation), '
      + 'workspace (the Scenes page, 场景: what a call starts with), settings (section frontend, the audio front end: voice '
      + 'model, voice, audio; backend, the agent backend: the agent that does delegated work and how to install it; '
      + 'account: keys, call history, devices), or about (the About page, also called help). '
      + 'The call goes on while another part is open. Use it when the user asks to go to, open or show one of them.'
      + ABOUT_OPEN_DESCRIPTION,
    parameters: {type: 'object', additionalProperties: false, required: ['view'], properties: {
      view: {type: 'string', enum: VIEWS}, section: {type: 'string', enum: SETTINGS_SECTIONS, description: 'settings only'}}}},
    {name: 'get_settings', description: 'Read the current settings and state of the app: voice, scene, delegation and '
      + 'whether a backend is connected, captions, interface language (the prompt follows it), front-end model. Use it to answer '
      + 'questions about how the app is set up.',
    parameters: {type: 'object', additionalProperties: false, properties: {}}},
    {name: 'change_setting', description: 'Change the assistant\'s voice, or move this call to another scene, when the '
      + 'user asks to. voice changes on this call where the voice server can (else from the next conversation): '
      + `${voices.join(', ')} (default: the assistant's own voice; clone: the voice of a clip the user pasted on this `
      + 'call; a paste switches the voice by itself, so when the user says they will paste or send audio, wait for it). '
      + 'scene moves the call there at once and the conversation starts over; use it only when the user asks to go to '
      + `one of these: ${scenes.join(', ')}. A request to build, add or change something is work for the backend: `
      + 'delegate it and stay here.',
    parameters: {type: 'object', additionalProperties: false, required: ['name', 'value'], properties: {
      name: {type: 'string', enum: SETTINGS}, value: {type: 'string'}}}},
    {name: 'read_help', description: 'Open the most specific About topic before answering a question about AmphionLive. '
      + 'Use dataset for what training data we released, its source, scale, languages, format and download (EmiliaDuplex). '
      + 'Use models for published model weights, model versions and parameter counts. Use open_source for source code and licensing. '
      + 'Use privacy for call recordings and user data. Choose duplex for simultaneous listening and speaking, harness for '
      + 'what connects the voice model, audio and agent, benchmarks for what the results measure, and reproduce for how to run evaluations. '
      + `Available topics: ${HELP_TOPICS.join(', ')}. Wait for the result, then give one brief answer based on say. Use details for follow-up questions.`,
    parameters: {type: 'object', additionalProperties: false, required: ['topic', 'lang'], properties: {
      topic: {type: 'string', enum: HELP_TOPICS}, lang}}},
  ].filter(tool => help || tool.name !== 'read_help');
}

/**
 * Help's topics by title, for a call with read_help. The answers come from the tool, not the prompt, so each one opens
 * its topic on the page as it is spoken.
 */
export function helpIndex(lang = 'en') {
  return HELP_TOPICS.map(topic => `- ${helpEntry(topic, lang).title} (${topic})`).join('\n');
}

/** A scene as change_setting names it: its name, also from "fourhz (fourhz.ai)" as the description lists it. */
export function sceneName(value) {
  return String(value ?? '').replace(/\s*[（(][^()（）]*[)）]\s*$/, '').trim();
}

// What each kind of scene is called when the model does not use its name ("voice_call", "the website", "新项目"), in the
// order they are tried: a plain call before the service call, so "plain call" stays plain.
const SCENE_WORDS = [
  ['plain', /\bplain\b|\bnormal\b|just talk|\bchat\b|普通|聊天/],
  ['about', /\babout\b|\bhelp\b|关于|帮助/],
  ['service', /\bservice\b|\bcustomer\b|\bstore\b|\bshop\b|\brestaurant\b|\border\b|\bphone\b|\bcall\b|客服|电话|服务|点餐|订餐/],
  ['site', /web ?site|\bsite\b|\bweb\b|官网|网站|网页/],
  ['build', /\bnew\b|\bblank\b|\bproject\b|\bbuild\b|新项目|项目|空白|新建/],
  ['game', /\bgame\b|\brobot\b|游戏|机器人/],
];

/**
 * The scene a change_setting value means when it is no scene's name or title: a scene its words name (4Hz is fourhz),
 * else the one scene of the kind its words say. `scenes`: [{name, title, kind}], kind plain, service, site, game,
 * build or local. Undefined when that is not clear (two sites and neither named): the model gets the list instead.
 */
export function guessScene(value, scenes) {
  const text = String(value ?? '').toLowerCase().replace(/[_-]+/g, ' ');
  const squash = id => String(id ?? '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '');
  const flat = squash(text);
  const named = scenes.filter(scene => [scene.name, scene.title, ...(scene.name === 'fourhz' ? FOURHZ_SCENE_ALIASES : [])]
    .some(id => squash(id).length >= 3 && flat.includes(squash(id))));
  if (named.length === 1) return named[0];
  for (const [kind, words] of SCENE_WORDS) {
    if (!words.test(text)) continue;
    const ofKind = scenes.filter(scene => scene.kind === kind);
    return ofKind.length === 1 ? ofKind[0] : undefined;
  }
  return undefined;
}

const truthy = value => ['on', 'true', '1', 'yes', 'enable', 'enabled'].includes(String(value).trim().toLowerCase());
const falsy = value => ['off', 'false', '0', 'no', 'disable', 'disabled'].includes(String(value).trim().toLowerCase());

/**
 * Runs an app tool; undefined when `frame` is not one (a workspace or contract tool). `app`:
 *   open(view, section), settings(), change(name, value) -> {note?} | {error}, preview(on) -> {error?}, showHelp(topic),
 *   scenes() -> [{scene, title, about}]
 */
export function runAppTool(frame, app, {settingsLocked = false, canResetVoice = false, language = 'en'} = {}) {
  if (!APP_TOOL_NAMES.has(frame.name)) return undefined;
  const args = frame.arguments ?? {};
  const resetsVoice = canResetVoice && args.name === 'voice' && String(args.value ?? '').trim() === 'default';
  if (settingsLocked && (frame.name === 'get_settings' || frame.name === 'open_view' && args.view === 'settings'
      || frame.name === 'change_setting' && args.name !== 'scene' && !resetsVoice))
    return {ok: false, error: 'The site manages settings for this demo.'};
  switch (frame.name) {
    case 'open_view': {
      if (!VIEWS.includes(args.view)) return {ok: false, error: `view must be one of ${VIEWS.join(', ')}`};
      const view = args.view === 'about' ? 'help' : args.view;
      const section = view === 'settings' && SETTINGS_SECTIONS.includes(args.section) ? args.section : undefined;
      app.open(view, section);
      const opened = section ? `settings/${section}` : args.view;
      return view === 'help' ? {ok: true, opened, say: help[language === 'zh' ? 'zh' : 'en']('overview.opening')}
        : {ok: true, opened};
    }
    case 'get_settings':
      return {ok: true, ...app.settings()};
    case 'change_setting': {
      if (!SETTINGS.includes(args.name)) return {ok: false, error: `name must be one of ${SETTINGS.join(', ')}`};
      let value = String(args.value ?? '').trim();
      const result = app.change(args.name, value);
      if (result?.error) return {ok: false, error: result.error};
      // switching: the call moves to the scene now, and the page answers by starting it there, not with this result.
      return {ok: true, [args.name]: result?.value ?? value, ...(result?.note ? {note: result.note} : {}),
        ...(result?.switching ? {switching: true} : {}), ...(result?.awaitVoice ? {awaitVoice: true} : {}),
        ...(result?.awaitPaste ? {awaitPaste: true} : {})};
    }
    case 'read_help': {
      if (!HELP_TOPICS.includes(args.topic)) return {ok: false, error: `topic must be one of ${HELP_TOPICS.join(', ')}`};
      app.showHelp(args.topic);
      // Give the model a short spoken version and the details for follow-up questions.
      const lang = args.lang === 'zh' ? 'zh' : 'en';
      const {title, say, details} = helpEntry(args.topic, lang);
      return {ok: true, topic: args.topic, lang, title, say, details, ...(args.topic === 'scenes' ? {scenes: app.scenes()} : {})};
    }
  }
  return undefined;
}

// Resolve locally. A network language check would be on the critical path of every receipt.
export function aboutLanguage(caption, requested, fallback) {
  const text = String(caption ?? '').slice(-1500);
  if (/(?:answer|respond|reply|speak|explain|say it) (?:only )?in (?:Chinese|Mandarin)\b|(?:用|换成|说)中文/i.test(text)) return 'zh';
  if (/(?:answer|respond|reply|speak|explain|say it) (?:only )?in English\b|(?:用|换成|说)英(?:语|文)/i.test(text)) return 'en';
  const han = text.match(/[\u3400-\u9fff]/g)?.length ?? 0;
  const latin = text.match(/\b[a-z]{2,}\b/gi)?.length ?? 0;
  if (han >= 2 && han >= latin) return 'zh';
  if (latin >= 2 && han < 2) return 'en';
  return ['en', 'zh'].includes(requested) ? requested : fallback;
}
