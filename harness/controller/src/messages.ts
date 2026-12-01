/**
 * What `/live` says to the person, in English and Simplified Chinese. The language is read
 * with `uiLanguage` (`LIVECODE_LANGUAGE`, the user config's `language`, the system locale)
 * on first use and again at each `/live` action, so a changed setting applies without a
 * restart. Host views use `localized` with their own tables. Log lines stay English.
 */
import {translator} from '@amphionlive/core/locale';
import type {Messages, UiLanguage} from '@amphionlive/core/locale';
import {uiLanguage} from '@amphionlive/provider-realtime/config';

let language: UiLanguage | undefined;

/** The language notices and views use now. */
export function currentLanguage(): UiLanguage {
  return (language ??= uiLanguage());
}

/** Reads the language setting again; `configPath` is the user config a host was given. */
export function refreshLanguage(configPath?: string): UiLanguage {
  language = configPath
    ? uiLanguage(process.env, process.cwd(), configPath)
    : uiLanguage(process.env, process.cwd());
  return language;
}

/** A translator that follows the current language, for a host's own table. */
export function localized<K extends string>(
  messages: Messages<K>
): (key: K, params?: Record<string, unknown>) => string {
  return (key, params) => translator(messages, currentLanguage())(key, params);
}

const en = {
  'action.setup': 'Turn the LiveCode switches on or off in one list',
  'action.start': 'Turn voice on',
  'action.stop': 'Turn voice off',
  'action.toggle': 'Turn voice on or off',
  'action.status': 'Show the voice frontend',
  'action.mute': 'Mute the microphone',
  'action.unmute': 'Unmute the microphone',
  'action.talk': 'Push-to-talk: say one thing (starts voice when it is off)',
  'action.ptt': 'Show whether push-to-talk is on',
  'action.pttOnKey': 'Talk only while the talk key is held',
  'action.pttOnCommand': 'Talk only after {command}',
  'action.pttOff': 'Keep the microphone open',
  'action.draft': 'Show whether draft mode is on',
  'action.draftOn': 'What you say waits in the {composer} for you to check and send',
  'action.draftOff': 'What you say goes to the agent at once',
  'action.text': 'Show where typed input goes',
  'action.textOn': 'Typed input goes to the voice while it is on',
  'action.textOff': 'Typed input goes to the agent',
  'action.notify': 'Show whether the agent may speak to you',
  'action.notifyOn': 'Let the coding agent remind you or report by voice',
  'action.notifyOff': 'The coding agent speaks only through its replies',
  'action.remember': 'Show whether the switches survive a {product} restart',
  'action.rememberOn': 'Keep notify, ptt, draft, text and record across {product} restarts',
  'action.rememberOff': 'Reset the switches when {product} restarts',
  'action.devices': 'Pick the microphone and speaker',
  'action.config': 'Show or edit the voice frontend configuration',
  'action.login':
    'Sign this computer in to your AmphionLive account, for the voice front end on its server',
  'action.logout': 'Sign this computer out of your AmphionLive account',
  'login.noServer':
    'Signing in is for the AmphionLive voice front end on a server: set frontend.provider to amphionlive-1 and frontend.websocketUrl to its address first ({command}).',
  'login.open':
    'To sign in, approve the code {code} on the page that just opened ({link}). Waiting for it…',
  'login.page':
    'Signing in: the AmphionLive page on this computer is approving the code {code}. Waiting for it…',
  'login.busy': 'A sign-in is already waiting for the code {code}.',
  'login.done':
    'Signed in to {server} as {name}. Voice on this computer uses your account from now on.',
  'login.denied': 'The sign-in was declined.',
  'login.expired': 'The code expired before it was approved; run {command} again.',
  'login.failed': 'Signing in failed: {reason}.',
  'login.ended': 'Your sign-in to {server} has ended; run {command} to sign in again.',
  'logout.done': 'Signed out of {server}.',
  'logout.none': 'This computer is not signed in to an AmphionLive account.',
  'action.voice': 'Pick the voice',
  'action.record': 'Show whether sessions are recorded',
  'action.recordOn': 'Record every session as a dataset',
  'action.recordOff': 'Stop recording sessions',
  'action.export': 'Export a past session log',
  'action.mode': 'Switch FlexiSLM between delegation and Q&A',
  'action.qa': 'FlexiSLM as a plain voice assistant',
  'action.delegation': 'FlexiSLM delegates to the coding agent',
  usage: 'Use {command} {verbs}; the lab adds {lab}. The switches ({switches}) take on or off.',
  list: ', ',
  'field.provider.label': 'Frontend',
  'field.provider.title': 'Realtime frontend provider',
  'field.model.label': 'Model',
  'field.model.title': 'Realtime model',
  'field.voice.label': 'Voice',
  'field.voice.title': 'Voice',
  'field.protocol.label': 'Protocol',
  'field.protocol.title': 'Wire protocol',
  'field.transport.label': 'Transport',
  'field.transport.title': 'Transport (webrtc or websocket)',
  'field.websocketUrl.label': 'WebSocket URL',
  'field.websocketUrl.title': 'WebSocket endpoint',
  'field.baseUrl.label': 'Base URL',
  'field.baseUrl.title': 'HTTP base URL',
  'field.apiKey.label': 'API key',
  'field.apiKey.title': 'API key (written to the .env beside the configuration)',
  'setup.ptt.label': 'Push-to-talk',
  'setup.ptt.key': 'LiveCode hears you only while you hold or tap the talk key',
  'setup.ptt.command': 'LiveCode hears you only after {command}',
  'setup.draft.label': 'Draft mode',
  'setup.draft.description':
    'What you say waits in the {composer} for you to check and send; a quick model cleans it up first',
  'setup.notify.label': 'Agent notices',
  'setup.notify.description':
    'While voice is on, the coding agent can remind you or report progress out loud',
  'setup.ondemand.label': 'Connect only when needed',
  'setup.ondemand.description':
    'With agent notices, connect for each message instead of staying connected: uses less voice time, a few seconds slower',
  'setup.text.label': 'Typed input to voice',
  'setup.text.description':
    'While voice is on, what you type goes to a voice model that reads text',
  'setup.record.label': 'Record sessions',
  'setup.record.description':
    'Record every voice session started from now on as a dataset (internal)',
  'setup.remember.label': 'Keep after restart',
  'setup.remember.description':
    'Keep these switches when {product} restarts, in your own LiveCode config file',
  'setup.hint': 'Devices: {devices} · voice frontend: {config}',
  'details.logged': ' Details are in LIVECODE_LOG.',
  'details.unset': ' Set LIVECODE_LOG to keep the details.',
  'run.failed': 'LiveCode {action} failed: {reason}',
  'stop.alreadyOff': 'LiveCode voice is already off.',
  'switch.needsValue': '{command} takes on or off, such as {example}.',
  'action.unknown': 'Unknown {command} action "{action}". {usage}',
  'ptt.needsInteractive': 'Push-to-talk needs an interactive session.',
  'ptt.on': 'LiveCode push-to-talk is on: {instruction}.',
  'ptt.off': 'LiveCode push-to-talk is off; the microphone is open while voice is on.',
  'ptt.reportOn': 'LiveCode push-to-talk is on. Use {command} to switch.',
  'ptt.reportOnKey': 'LiveCode push-to-talk is on ({key}). Use {command} to switch.',
  'ptt.reportOff': 'LiveCode push-to-talk is off. Use {command} to switch.',
  'draft.on':
    'LiveCode draft mode is on: what you say is put in the {composer}, cleaned up, and sent when you press Enter. Say cancel or clear the {composer} to drop it.',
  'draft.off': 'LiveCode draft mode is off: what you say goes to the agent at once.',
  'draft.reportOn': 'LiveCode draft mode is on. Use {command} to switch.',
  'draft.reportOff': 'LiveCode draft mode is off. Use {command} to switch.',
  'tap.pttOff':
    'Push-to-talk is off; the microphone is open while voice is on. {command} turns it on.',
  'mute.voiceOff': 'LiveCode voice is not on.',
  'mute.unavailable': 'Microphone mute is not available in this session.',
  'mute.failed': 'Microphone mute failed: {reason}',
  'unmute.failed': 'Microphone unmute failed: {reason}',
  'record.session': 'Recording this LiveCode session to {dir}',
  'record.doneOne': 'Recorded 1 dataset session to {dir}. Writing the session export…',
  'record.doneMany': 'Recorded {count} dataset sessions to {dir}. Writing the session export…',
  'record.nothing': 'Nothing was recorded.',
  'record.exported': 'Session export written: {file}',
  'record.exportFailed': 'Session export for {id} failed; the dataset is kept.{details}',
  'record.failed': 'Recording failed: {reason}. Raw audio kept in {dir}',
  'record.on': 'LiveCode recording is on. Every voice session is recorded as a dataset.',
  'record.onNext':
    'LiveCode recording is on from the next session. Every voice session is recorded as a dataset.',
  'record.off': 'LiveCode recording is off.',
  'record.offNext': 'LiveCode recording is off from the next session.',
  'record.reportOn': 'LiveCode recording is on. Use {command} to switch.',
  'record.reportOff': 'LiveCode recording is off. Use {command} to switch.',
  'text.on':
    'While LiveCode voice is on, what you type goes to a voice frontend that reads typed input, which passes it on with your request. Long text is summarized first.',
  'text.off': 'What you type goes straight to the agent, even while voice is on.',
  'text.reportOn': 'LiveCode typed input to voice is on. Use {command} to switch.',
  'text.reportOff': 'LiveCode typed input to voice is off. Use {command} to switch.',
  'notify.off':
    'The coding agent no longer speaks to you on its own; replies to what you said are still read out.',
  'notify.pttOffAgain': ' Push-to-talk is off again.',
  'notify.onDemand':
    'LiveCode agent notices are on. Voice connects when the coding agent has something to tell you and disconnects after {seconds} s of quiet.',
  'notify.on':
    'LiveCode agent notices are on: voice stays connected and the coding agent tells you when it finishes or has something to say.',
  'notify.pttTurnedOn': ' Push-to-talk is on: {hint}',
  'notify.talkHint': ' {hint}',
  'notify.reportOnDemand':
    'LiveCode agent notices are on: voice connects when the coding agent has something to tell you. Use {command} to switch.',
  'notify.reportOn':
    'LiveCode agent notices are on: the coding agent tells you by voice when it finishes or has something to say. Use {command} to switch.',
  'notify.reportOff': 'LiveCode agent notices are off. Use {command} to switch.',
  'setup.needsInteractive': 'LiveCode setup needs the interactive terminal.',
  'remember.on':
    'LiveCode keeps its switches (notify, ptt, draft, text, record, connect only when needed) across {product} restarts, in {path}.',
  'remember.off': 'LiveCode switches reset to their defaults when {product} restarts.',
  'remember.reportOn':
    'LiveCode keeps its switches across {product} restarts ({path}). Use {command} to reset them on restart.',
  'remember.reportOff':
    'LiveCode switches reset when {product} restarts. Use {command} to keep them.',
  'persist.failed': 'LiveCode could not remember this switch: {reason}',
  unheard: 'LiveCode could not connect to say: {text}',
  'status.codex': 'LiveCode · Codex voice ({model}) · ChatGPT login · no frontend configured',
  'status.invalid': 'LiveCode · Frontend configuration is invalid: {reason}',
  'status.configured': 'configured',
  'status.reserved': 'reserved',
  'status.defaultEndpoint': 'default',
  'config.stopFirst': 'Stop the session before reconfiguring',
  'config.apiKeyInline':
    'LiveCode · Run {command} with no value and enter the key in the dialog, or put it in the .env yourself',
  'config.default': '(default)',
  'config.keySet': 'set ({env})',
  'config.keyMissing': 'missing',
  'config.unknown': 'LiveCode · Unknown setting "{name}"',
  'config.selectTitle': 'LiveCode setting',
  'config.keySaved': 'LiveCode · {name} saved to {path}',
  'config.projectRefused':
    'LiveCode · {key} in a project .livecode.json is refused at session start. Put it in ~/.config/livecode/config.json or set LIVECODE_TRUST_PROJECT_CONFIG=1',
  'voice.codexOnly':
    'The Codex voice login has one voice; {voice} picks one for a configured voice frontend ({config}).',
  'voice.choices': ' · choices: {list}',
  'voice.show': 'LiveCode voice: {voice}{choices}',
  'voice.selectTitle': 'LiveCode voice',
  'voice.unknown': 'Unknown FlexiSLM voice {name}{choices}',
  'voice.changed': 'LiveCode voice: {name} · new session',
  'option.current': '{name} (current)',
  'mode.notFlexi': '{command} switches a FlexiSLM frontend; the configured one is {provider}.',
  'mode.codexLogin': 'the Codex voice login',
  'mode.show': 'LiveCode mode: {mode} · choices: delegation, qa',
  'mode.selectTitle': 'LiveCode mode',
  'mode.delegation': 'LiveCode: hands work to the coding agent',
  'mode.qa': 'plain voice assistant, no tools',
  'mode.unknown': 'Unknown LiveCode mode {mode} · choices: delegation, qa',
  'mode.changedQa': 'LiveCode · FlexiSLM Q&A mode · new session',
  'mode.changedDelegation': 'LiveCode · FlexiSLM delegation mode · new session',
  'devices.stopFirst': 'LiveCode devices: stop voice first ({command}), then pick them.',
  'devices.needsInteractive': 'LiveCode devices: picking them needs the interactive terminal.',
  'devices.microphone': 'Select microphone',
  'devices.speaker': 'Select speaker',
  'devices.chosen':
    'LiveCode devices: microphone {microphone}, speaker {speaker}. Kept until {product} restarts.',
  'devices.defaultName': 'system default',
  'devices.default': 'System default',
  'devices.loopback': ' (what a speaker plays, not a microphone)',
  'devices.failed': 'LiveCode devices: {reason}',
};

export type ControllerMessage = keyof typeof en;

/** Every string the controller shows; tests hold the two languages to the same keys and placeholders. */
export const CONTROLLER_MESSAGES: Messages<ControllerMessage> = {
  en,
  'zh-CN': {
    'action.setup': '在一个列表里开关 LiveCode 的各项设置',
    'action.start': '开启语音',
    'action.stop': '关闭语音',
    'action.toggle': '开启或关闭语音',
    'action.status': '查看语音前端',
    'action.mute': '麦克风静音',
    'action.unmute': '取消麦克风静音',
    'action.talk': '按键说话：说一句（语音未开启时会先开启）',
    'action.ptt': '查看按键说话是否开启',
    'action.pttOnKey': '只在按住说话键时收音',
    'action.pttOnCommand': '只在运行 {command} 之后收音',
    'action.pttOff': '麦克风保持开启',
    'action.draft': '查看草稿模式是否开启',
    'action.draftOn': '你说的话先放进{composer}，检查后再发送',
    'action.draftOff': '你说的话立即发给 Agent',
    'action.text': '查看输入的文字发往哪里',
    'action.textOn': '语音开启时，输入的文字发给语音模型',
    'action.textOff': '输入的文字发给 Agent',
    'action.notify': '查看 Agent 是否可以主动对你说话',
    'action.notifyOn': '让编程 Agent 用语音提醒你或汇报进展',
    'action.notifyOff': '编程 Agent 只通过回复说话',
    'action.remember': '查看重启 {product} 后各开关是否保留',
    'action.rememberOn': '重启 {product} 后保留 notify、ptt、draft、text 和 record',
    'action.rememberOff': '重启 {product} 时各开关恢复默认',
    'action.devices': '选择麦克风和扬声器',
    'action.config': '查看或修改语音前端配置',
    'action.login': '用你的 AmphionLive 账号登录这台电脑，以使用服务器上的语音前端',
    'action.logout': '让这台电脑退出 AmphionLive 账号',
    'login.noServer':
      '登录用于服务器上的 AmphionLive 语音前端：请先把 frontend.provider 设为 amphionlive-1，并把 frontend.websocketUrl 设为它的地址（{command}）。',
    'login.open': '请在刚打开的页面上确认授权码 {code}（{link}），正在等待确认…',
    'login.page': '正在登录：本机的 AmphionLive 页面会自动确认授权码 {code}，正在等待…',
    'login.busy': '已经有一个登录在等待授权码 {code} 被确认。',
    'login.done': '已用 {name} 登录 {server}。这台电脑之后的语音都会使用你的账号。',
    'login.denied': '登录被拒绝了。',
    'login.expired': '授权码在确认之前过期了，请再运行一次 {command}。',
    'login.failed': '登录失败：{reason}。',
    'login.ended': '你在 {server} 的登录已失效，请运行 {command} 重新登录。',
    'logout.done': '已退出 {server}。',
    'logout.none': '这台电脑没有登录 AmphionLive 账号。',
    'action.voice': '选择音色',
    'action.record': '查看是否录制会话',
    'action.recordOn': '把每次会话录制为数据集',
    'action.recordOff': '停止录制会话',
    'action.export': '导出以前的会话记录',
    'action.mode': '切换 FlexiSLM 的委派模式和问答模式',
    'action.qa': 'FlexiSLM 作为普通语音助手',
    'action.delegation': 'FlexiSLM 把工作委派给编程 Agent',
    usage: '可用 {command} {verbs}；实验功能另有 {lab}。开关（{switches}）后面接 on 或 off。',
    list: '、',
    'field.provider.label': '语音前端',
    'field.provider.title': '实时语音前端',
    'field.model.label': '模型',
    'field.model.title': '实时语音模型',
    'field.voice.label': '音色',
    'field.voice.title': '音色',
    'field.protocol.label': '协议',
    'field.protocol.title': '通信协议',
    'field.transport.label': '传输方式',
    'field.transport.title': '传输方式（webrtc 或 websocket）',
    'field.websocketUrl.label': 'WebSocket 地址',
    'field.websocketUrl.title': 'WebSocket 地址',
    'field.baseUrl.label': 'Base URL',
    'field.baseUrl.title': 'HTTP Base URL',
    'field.apiKey.label': 'API Key',
    'field.apiKey.title': 'API Key（写入配置文件旁的 .env）',
    'setup.ptt.label': '按键说话',
    'setup.ptt.key': '只在按住或轻按说话键时，LiveCode 才听你说话',
    'setup.ptt.command': '只在运行 {command} 之后，LiveCode 才听你说话',
    'setup.draft.label': '草稿模式',
    'setup.draft.description': '你说的话先由快速模型整理，放进{composer}，检查后再发送',
    'setup.notify.label': 'Agent 语音提醒',
    'setup.notify.description': '语音开启时，编程 Agent 可以出声提醒你或汇报进展',
    'setup.ondemand.label': '仅在需要时连接',
    'setup.ondemand.description':
      '开启 Agent 语音提醒时，每条消息单独连接，不一直保持连接：更省语音时长，但慢几秒',
    'setup.text.label': '文字输入发给语音',
    'setup.text.description': '语音开启时，你输入的文字发给能读文字的语音模型',
    'setup.record.label': '录制会话',
    'setup.record.description': '把从现在起开始的每次语音会话录制为数据集（内部使用）',
    'setup.remember.label': '重启后保留',
    'setup.remember.description': '重启 {product} 后保留这些开关，存在你自己的 LiveCode 配置文件里',
    'setup.hint': '设备：{devices} · 语音前端：{config}',
    'details.logged': '详情见 LIVECODE_LOG。',
    'details.unset': '设置 LIVECODE_LOG 可保留详情。',
    'run.failed': 'LiveCode {action} 失败：{reason}',
    'stop.alreadyOff': 'LiveCode 语音已经关闭。',
    'switch.needsValue': '{command} 后面要接 on 或 off，例如 {example}。',
    'action.unknown': '没有这个 {command} 操作："{action}"。{usage}',
    'ptt.needsInteractive': '按键说话需要交互式会话。',
    'ptt.on': 'LiveCode 按键说话已开启：{instruction}。',
    'ptt.off': 'LiveCode 按键说话已关闭；语音开启期间麦克风保持开启。',
    'ptt.reportOn': 'LiveCode 按键说话已开启。用 {command} 切换。',
    'ptt.reportOnKey': 'LiveCode 按键说话已开启（{key}）。用 {command} 切换。',
    'ptt.reportOff': 'LiveCode 按键说话已关闭。用 {command} 切换。',
    'draft.on':
      'LiveCode 草稿模式已开启：你说的话会整理后放进{composer}，按 Enter 发送。口头取消或清空{composer}即可放弃。',
    'draft.off': 'LiveCode 草稿模式已关闭：你说的话会立即发给 Agent。',
    'draft.reportOn': 'LiveCode 草稿模式已开启。用 {command} 切换。',
    'draft.reportOff': 'LiveCode 草稿模式已关闭。用 {command} 切换。',
    'tap.pttOff': '按键说话没有开启；语音开启期间麦克风保持开启。用 {command} 开启。',
    'mute.voiceOff': 'LiveCode 语音没有开启。',
    'mute.unavailable': '这个会话不支持麦克风静音。',
    'mute.failed': '麦克风静音失败：{reason}',
    'unmute.failed': '取消麦克风静音失败：{reason}',
    'record.session': '正在把这次 LiveCode 会话录制到 {dir}',
    'record.doneOne': '已把 1 个数据集会话录制到 {dir}，正在写入会话导出…',
    'record.doneMany': '已把 {count} 个数据集会话录制到 {dir}，正在写入会话导出…',
    'record.nothing': '没有录到内容。',
    'record.exported': '会话导出已写入：{file}',
    'record.exportFailed': '会话 {id} 导出失败，数据集已保留。{details}',
    'record.failed': '录制失败：{reason}。原始音频保留在 {dir}',
    'record.on': 'LiveCode 录制已开启。每次语音会话都会录制为数据集。',
    'record.onNext': 'LiveCode 录制从下次会话起开启。每次语音会话都会录制为数据集。',
    'record.off': 'LiveCode 录制已关闭。',
    'record.offNext': 'LiveCode 录制从下次会话起关闭。',
    'record.reportOn': 'LiveCode 录制已开启。用 {command} 切换。',
    'record.reportOff': 'LiveCode 录制已关闭。用 {command} 切换。',
    'text.on':
      'LiveCode 语音开启期间，你输入的文字会发给能读文字的语音前端，由它连同你的请求一起转交。长文本会先摘要。',
    'text.off': '即使语音开启，你输入的文字也直接发给 Agent。',
    'text.reportOn': 'LiveCode 文字输入发给语音：已开启。用 {command} 切换。',
    'text.reportOff': 'LiveCode 文字输入发给语音：已关闭。用 {command} 切换。',
    'notify.off': '编程 Agent 不再主动对你说话；对你所说内容的回复仍会读出来。',
    'notify.pttOffAgain': '按键说话已重新关闭。',
    'notify.onDemand':
      'LiveCode Agent 语音提醒已开启。编程 Agent 有话要说时才连接语音，安静 {seconds} 秒后断开。',
    'notify.on':
      'LiveCode Agent 语音提醒已开启：语音保持连接，编程 Agent 完成任务或有话要说时会告诉你。',
    'notify.pttTurnedOn': '按键说话已开启：{hint}',
    'notify.talkHint': '{hint}',
    'notify.reportOnDemand':
      'LiveCode Agent 语音提醒已开启：编程 Agent 有话要说时才连接语音。用 {command} 切换。',
    'notify.reportOn':
      'LiveCode Agent 语音提醒已开启：编程 Agent 完成任务或有话要说时会用语音告诉你。用 {command} 切换。',
    'notify.reportOff': 'LiveCode Agent 语音提醒已关闭。用 {command} 切换。',
    'setup.needsInteractive': 'LiveCode 设置需要在交互式终端里进行。',
    'remember.on':
      'LiveCode 会把各开关（notify、ptt、draft、text、record、仅在需要时连接）保存在 {path}，重启 {product} 后保留。',
    'remember.off': '重启 {product} 时，LiveCode 各开关恢复默认。',
    'remember.reportOn':
      '重启 {product} 后 LiveCode 会保留各开关（{path}）。用 {command} 改为重启时恢复默认。',
    'remember.reportOff': '重启 {product} 时 LiveCode 各开关恢复默认。用 {command} 保留它们。',
    'persist.failed': 'LiveCode 没能保存这个开关：{reason}',
    unheard: 'LiveCode 连不上语音，原本要说的是：{text}',
    'status.codex': 'LiveCode · Codex 语音（{model}）· ChatGPT 登录 · 未配置语音前端',
    'status.invalid': 'LiveCode · 语音前端配置无效：{reason}',
    'status.configured': '已配置',
    'status.reserved': '预留',
    'status.defaultEndpoint': '默认',
    'config.stopFirst': '请先停止语音会话，再修改配置',
    'config.apiKeyInline':
      'LiveCode · 请不带值运行 {command}，在对话框里输入密钥，或者自己写进 .env',
    'config.default': '（默认）',
    'config.keySet': '已设置（{env}）',
    'config.keyMissing': '未设置',
    'config.unknown': 'LiveCode · 没有这个设置项："{name}"',
    'config.selectTitle': 'LiveCode 设置项',
    'config.keySaved': 'LiveCode · {name} 已保存到 {path}',
    'config.projectRefused':
      'LiveCode · 项目 .livecode.json 里的 {key} 会在开始会话时被拒绝。请写到 ~/.config/livecode/config.json，或设置 LIVECODE_TRUST_PROJECT_CONFIG=1',
    'voice.codexOnly':
      'Codex 语音登录只有一种音色；{voice} 用于为已配置的语音前端（{config}）选择音色。',
    'voice.choices': ' · 可选：{list}',
    'voice.show': 'LiveCode 音色：{voice}{choices}',
    'voice.selectTitle': 'LiveCode 音色',
    'voice.unknown': '没有这个 FlexiSLM 音色：{name}{choices}',
    'voice.changed': 'LiveCode 音色：{name} · 新会话',
    'option.current': '{name}（当前）',
    'mode.notFlexi': '{command} 只用于切换 FlexiSLM 语音前端；当前配置的是 {provider}。',
    'mode.codexLogin': 'Codex 语音登录',
    'mode.show': 'LiveCode 模式：{mode} · 可选：delegation、qa',
    'mode.selectTitle': 'LiveCode 模式',
    'mode.delegation': 'LiveCode：把工作交给编程 Agent',
    'mode.qa': '普通语音助手，不用工具',
    'mode.unknown': '没有这个 LiveCode 模式：{mode} · 可选：delegation、qa',
    'mode.changedQa': 'LiveCode · FlexiSLM 问答模式 · 新会话',
    'mode.changedDelegation': 'LiveCode · FlexiSLM 委派模式 · 新会话',
    'devices.stopFirst': 'LiveCode 设备：请先停止语音（{command}），再选择设备。',
    'devices.needsInteractive': 'LiveCode 设备：需要在交互式终端里选择。',
    'devices.microphone': '选择麦克风',
    'devices.speaker': '选择扬声器',
    'devices.chosen':
      'LiveCode 设备：麦克风 {microphone}，扬声器 {speaker}。{product} 重启前一直使用。',
    'devices.defaultName': '系统默认',
    'devices.default': '系统默认',
    'devices.loopback': '（这是扬声器的回放，不是麦克风）',
    'devices.failed': 'LiveCode 设备：{reason}',
  },
};

/** The controller's own translator. */
export const text = localized(CONTROLLER_MESSAGES);

/** Appended to a failure notice whose details went to the diagnostic log, not the screen. */
export function detailsHint(): string {
  return text(process.env.LIVECODE_LOG ? 'details.logged' : 'details.unset');
}
