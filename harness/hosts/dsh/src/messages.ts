/**
 * What `/live remember` says, in English and Simplified Chinese. The strings DSH shares with
 * the other hosts come from the shared controller's table; only the list of switches differs.
 */
import {CONTROLLER_MESSAGES, localized} from '@amphionlive/controller';

const own = localized({
  en: {
    'remember.on':
      'LiveCode keeps its switches (ptt, text, record and the pet or plain mode) across {product} restarts, in {path}.',
  },
  'zh-CN': {
    'remember.on':
      'LiveCode 会把各开关（ptt、text、record 以及桌宠或语音窗口模式）保存在 {path}，重启 {product} 后保留。',
  },
});

const shared = localized(CONTROLLER_MESSAGES);

type Key =
  | 'remember.on'
  | 'remember.off'
  | 'remember.reportOn'
  | 'remember.reportOff'
  | 'persist.failed';

/** DSH's `/live remember` notices, in the current interface language. */
export function rememberText(key: Key, params?: Record<string, unknown>): string {
  return key === 'remember.on' ? own(key, params) : shared(key, params);
}
