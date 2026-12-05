/**
 * The words the mod draws itself, in English and Simplified Chinese. A mod imports only files in
 * its folder, so it matches locale tags here as `matchLanguage` in `@amphionlive/core/locale`
 * does; the host's `ready` message names the language it resolved, which wins.
 */

export type ModLanguage = 'en' | 'zh-CN';

/** The UI language a setting or locale tag names, or undefined. */
export function matchModLanguage(tag: string | undefined | null): ModLanguage | undefined {
  const base = String(tag ?? '')
    .trim()
    .toLowerCase()
    .split(/[-_.@]/)[0];
  if (base === 'zh') return 'zh-CN';
  if (base === 'en') return 'en';
  return undefined;
}

const en = {
  commandDescription:
    'AmphionLive voice: /live turns it on or off; mute, setup for every switch, devices, config',
  slowStart: 'AmphionLive: the voice host is slow to start; /live waits for it.',
  otherProtocolVersion:
    'AmphionLive: the voice host speaks protocol {host}, this mod {mod}. {reinstall}',
  otherProtocol: 'AmphionLive: the voice host speaks another protocol. {reinstall}',
  stillStarting: 'AmphionLive: the voice host is still starting; try again in a moment.',
  couldNotStart: 'AmphionLive: the voice host could not start{reason}. {reinstall}',
  failureDetail: ': {reason}',
  reinstall:
    'Update amphionlive-claude (npm install -g @amphionteam/amphionlive-claude; in a checkout, pnpm build) and restart Claude Code.',
  narrowPane: 'AmphionLive: "{title}" waits in a pane; widen the terminal to answer.',
  sentToVoice: 'Sent to the AmphionLive voice.',
  answerInTerminal: 'Answer AmphionLive in the terminal.',
  yes: 'Yes',
  no: 'No',
  done: 'Done',
};

const MESSAGES: Record<ModLanguage, Record<keyof typeof en, string>> = {
  en,
  'zh-CN': {
    commandDescription:
      'AmphionLive 语音：/live 开启或关闭；mute 静音，setup 管理所有开关，devices，config',
    slowStart: 'AmphionLive：语音宿主启动较慢；/live 会等它就绪。',
    otherProtocolVersion: 'AmphionLive：语音宿主使用协议 {host}，这个插件是 {mod}。{reinstall}',
    otherProtocol: 'AmphionLive：语音宿主使用的是另一个协议版本。{reinstall}',
    stillStarting: 'AmphionLive：语音宿主还在启动，请稍后再试。',
    couldNotStart: 'AmphionLive：语音宿主没能启动{reason}。{reinstall}',
    failureDetail: '：{reason}',
    reinstall:
      '请更新 amphionlive-claude（npm install -g @amphionteam/amphionlive-claude；在源码仓库里运行 pnpm build），然后重启 Claude Code。',
    narrowPane: 'AmphionLive：「{title}」在一个面板里等你回答；请把终端拉宽。',
    sentToVoice: '已发给 AmphionLive 语音。',
    answerInTerminal: '请在终端里回答 AmphionLive。',
    yes: '是',
    no: '否',
    done: '完成',
  },
};

export type ModMessage = keyof typeof en;

/** One message in `language`, with `{name}` placeholders filled. */
export function modText(
  language: ModLanguage,
  key: ModMessage,
  params: Record<string, string | number> = {}
): string {
  return MESSAGES[language][key].replace(/\{(\w+)\}/g, (whole, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : whole
  );
}

/** Both tables, for the test that holds them to the same keys. */
export const MOD_MESSAGES = MESSAGES;
