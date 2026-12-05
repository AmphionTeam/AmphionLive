/** What AmphionLive shows in Codex CLI beyond the shared `/live` notices, in English and Simplified Chinese. */
import {localized} from '@amphionlive/controller';
import type {Messages} from '@amphionlive/core/locale';

const en = {
  'talk.instruction': 'invoke the AmphionLive talk action',
  'talk.hint': 'Ask AmphionLive to talk.',
  composer: 'Codex prompt',
  'setup.title': 'AmphionLive settings · {hint}',
  exported: 'Exported {path}',
};

export const CODEX_MESSAGES: Messages<keyof typeof en> = {
  en,
  'zh-CN': {
    'talk.instruction': '调用 AmphionLive 的 talk 操作',
    'talk.hint': '让 AmphionLive 开始听你说。',
    composer: 'Codex 输入框',
    'setup.title': 'AmphionLive 设置 · {hint}',
    exported: '已导出 {path}',
  },
};

export const text = localized(CODEX_MESSAGES);
