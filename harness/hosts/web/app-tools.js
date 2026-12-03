/*
 * The voice model's tools for this page itself (session_tools, run in the browser like a workspace's page tools):
 * open a part of the app, read and change the settings, and explain a feature from Help.
 * app.js supplies what each one does (`app` below); this module holds their definitions, checks the arguments and
 * shapes the compact JSON results the model answers from.
 */
import {messages} from './i18n.js';
import HELP_TEXT from './locales/help.js';

export const HELP_TOPICS = ['overview', 'duplex', 'talking', 'messages', 'delegation', 'preview', 'scenes', 'attach', 'voice',
  'language', 'frontend', 'backend', 'voicecontrol', 'privacy'];
export const VIEWS = ['chat', 'workspace', 'settings', 'help'];
export const SETTINGS_SECTIONS = ['frontend', 'backend', 'account'];
const SETTINGS = ['voice', 'scene', 'delegation'];
export const APP_TOOL_NAMES = new Set(['open_view', 'get_settings', 'change_setting', 'read_help']);

const help = {en: messages(HELP_TEXT, 'en'), zh: messages(HELP_TEXT, 'zh-CN')};

/** One Help entry in the user's language: {title, text (the page's, in detail), say (the short spoken answer)}. */
export function helpEntry(topic, lang = 'en') {
  const t = help[lang === 'zh' ? 'zh' : 'en'];
  return {title: t(`${topic}.title`), text: t(`${topic}.body`), say: t(`${topic}.say`)};
}

/**
 * The definitions sent as session_tools; `voices` and `scenes` are the values change_setting accepts (a scene with its
 * title in brackets where that differs, which sceneName reads back).
 */
export function appSessionTools({voices, scenes}) {
  const lang = {type: 'string', enum: ['en', 'zh'], description: 'zh when the user speaks Chinese, en when they speak English'};
  return [
    {name: 'open_view', description: 'Open a part of the AmphionLive app the user is looking at: chat (the conversation), '
      + 'workspace (the Scenes page, 场景: what a call starts with), settings (section frontend, the audio front end: voice '
      + 'model, voice, audio; backend, the agent backend: the agent that does delegated work and how to install it; '
      + 'account: keys, call history, devices) or help. '
      + 'The call goes on while another part is open. Use it when the user asks to go to, open or show one of them.',
    parameters: {type: 'object', additionalProperties: false, required: ['view'], properties: {
      view: {type: 'string', enum: VIEWS}, section: {type: 'string', enum: SETTINGS_SECTIONS, description: 'settings only'}}}},
    {name: 'get_settings', description: 'Read the current settings and state of the app: voice, scene, delegation and '
      + 'whether a backend is connected, captions, interface language (the prompt follows it), front-end model. Use it to answer '
      + 'questions about how the app is set up.',
    parameters: {type: 'object', additionalProperties: false, properties: {}}},
    {name: 'change_setting', description: 'Change one setting when the user asks to. voice changes on this call where '
      + 'the voice server can (else from the next conversation); scene moves this call to that scene at once, where '
      + 'the conversation starts over; delegation applies to the next conversation. '
      + `voice: ${voices.join(', ')} (default: the assistant's own voice; clone: the voice of audio the user pasted on `
      + `this call or saved in Settings). scene: ${scenes.join(', ')}. delegation: on or off.`,
    parameters: {type: 'object', additionalProperties: false, required: ['name', 'value'], properties: {
      name: {type: 'string', enum: SETTINGS}, value: {type: 'string'}}}},
    {name: 'read_help', description: 'Read the Help entry on a feature of AmphionLive, to explain what it does or how '
      + `to use it, and open it on the Help page. The language topic explains the interface language selector. Topics: ${HELP_TOPICS.join(', ')} (duplex: what a full-duplex model is; `
      + 'scenes: what a call can start with, and the ones there are). Answer briefly, in your own words, from the returned '
      + '`say`; the Help page, now open, has the details.',
    parameters: {type: 'object', additionalProperties: false, required: ['topic', 'lang'], properties: {
      topic: {type: 'string', enum: HELP_TOPICS}, lang}}},
  ];
}

/** A scene as change_setting names it: its name, also from "fourhz (fourhz.ai)" as the description lists it. */
export function sceneName(value) {
  return String(value ?? '').replace(/\s*[（(][^()（）]*[)）]\s*$/, '').trim();
}

const truthy = value => ['on', 'true', '1', 'yes', 'enable', 'enabled'].includes(String(value).trim().toLowerCase());
const falsy = value => ['off', 'false', '0', 'no', 'disable', 'disabled'].includes(String(value).trim().toLowerCase());

/**
 * Runs an app tool; undefined when `frame` is not one (a workspace or contract tool). `app`:
 *   open(view, section), settings(), change(name, value) -> {note?} | {error}, preview(on) -> {error?}, showHelp(topic),
 *   scenes() -> [{scene, title, about}]
 */
export function runAppTool(frame, app) {
  if (!APP_TOOL_NAMES.has(frame.name)) return undefined;
  const args = frame.arguments ?? {};
  switch (frame.name) {
    case 'open_view': {
      if (!VIEWS.includes(args.view)) return {ok: false, error: `view must be one of ${VIEWS.join(', ')}`};
      const section = args.view === 'settings' && SETTINGS_SECTIONS.includes(args.section) ? args.section : undefined;
      app.open(args.view, section);
      return {ok: true, opened: section ? `settings/${section}` : args.view};
    }
    case 'get_settings':
      return {ok: true, ...app.settings()};
    case 'change_setting': {
      if (!SETTINGS.includes(args.name)) return {ok: false, error: `name must be one of ${SETTINGS.join(', ')}`};
      let value = String(args.value ?? '').trim();
      if (args.name === 'delegation') {
        if (!truthy(value) && !falsy(value)) return {ok: false, error: 'value must be on or off'};
        value = truthy(value) ? 'on' : 'off';
      }
      const result = app.change(args.name, value);
      if (result?.error) return {ok: false, error: result.error};
      // switching: the call moves to the scene now, and the page answers by starting it there, not with this result.
      return {ok: true, [args.name]: result?.value ?? value, ...(result?.note ? {note: result.note} : {}),
        ...(result?.switching ? {switching: true} : {})};
    }
    case 'read_help': {
      if (!HELP_TOPICS.includes(args.topic)) return {ok: false, error: `topic must be one of ${HELP_TOPICS.join(', ')}`};
      app.showHelp(args.topic);
      // The spoken answer only: the page's own text stays on the page, so the reply is not a reading of it.
      const {title, say} = helpEntry(args.topic, args.lang);
      return {ok: true, topic: args.topic, title, say, ...(args.topic === 'scenes' ? {scenes: app.scenes()} : {})};
    }
  }
  return undefined;
}
