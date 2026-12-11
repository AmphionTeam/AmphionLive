import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {matchLanguage, resolveLanguage, systemLocales} from '@amphionlive/core/locale';
import {uiLanguage, validateAmphionLiveConfig} from '@amphionlive/provider-realtime/config';
import {
  CONTROLLER_MESSAGES,
  AmphionLiveController,
  refreshLanguage,
  type ControlledHarness,
  type HostShell,
} from '@amphionlive/controller';
import {matchLanguage as webMatch} from '../harness/hosts/web/i18n.js';
import {PI_MESSAGES} from '../harness/hosts/pi/src/messages.js';
import {PLAIN, statusLine} from '../harness/hosts/pi/src/view.js';
import {CLAUDE_MESSAGES} from '../harness/hosts/claude-code/src/messages.js';
import {footerText} from '../harness/hosts/claude-code/src/view.js';
import {CODEX_MESSAGES} from '../harness/hosts/codex-cli/src/messages.js';
import {
  MOD_MESSAGES,
  matchModLanguage,
} from '../harness/hosts/claude-code/plugin/hooks/messages.js';

const TAGS: Array<[string | undefined, 'en' | 'zh-CN' | undefined]> = [
  ['zh', 'zh-CN'],
  ['zh-CN', 'zh-CN'],
  ['zh_CN.UTF-8', 'zh-CN'],
  ['zh-Hans-CN', 'zh-CN'],
  ['zh-TW', 'zh-CN'],
  ['ZH', 'zh-CN'],
  ['en', 'en'],
  ['en-US', 'en'],
  ['en_GB.UTF-8', 'en'],
  ['auto', undefined],
  ['C', undefined],
  ['POSIX', undefined],
  ['fr-FR', undefined],
  ['', undefined],
  [undefined, undefined],
];

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'amphionlive-locale-'));
}

function configWith(language: unknown): string {
  const path = join(tempDir(), 'config.json');
  writeFileSync(path, JSON.stringify({language}));
  return path;
}

const savedLanguage = process.env.AMPHIONLIVE_LANGUAGE;
afterEach(() => {
  if (savedLanguage === undefined) delete process.env.AMPHIONLIVE_LANGUAGE;
  else process.env.AMPHIONLIVE_LANGUAGE = savedLanguage;
  refreshLanguage();
});

describe('matching a locale tag', () => {
  it.each(TAGS)('reads %s the same in every host', (tag, expected) => {
    expect(matchLanguage(tag)).toBe(expected);
    expect(webMatch(tag)).toBe(expected);
    expect(matchModLanguage(tag)).toBe(expected);
  });
});

describe('web language links', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it.each([
    ['zh', 'en', 'zh-CN'],
    ['en', 'zh-CN', 'en'],
    ['unsupported', 'zh-CN', 'zh-CN'],
  ])('opens ?lang=%s over the saved choice %s when supported', async (query, saved, expected) => {
    vi.stubGlobal('document', {});
    vi.stubGlobal('location', {search: `?lang=${query}`});
    vi.stubGlobal('localStorage', {getItem: () => saved});
    vi.resetModules();
    const {language} = await import('../harness/hosts/web/i18n.js');
    expect(language).toBe(expected);
  });

  it('updates the linked language and keeps other URL parameters when switching', async () => {
    const replace = vi.fn();
    const setItem = vi.fn();
    const removeItem = vi.fn();
    const url = new URL('http://localhost:8790/app/?lang=zh&embed=1#about');
    vi.stubGlobal('location', {search: url.search, href: url.href, replace});
    vi.stubGlobal('localStorage', {getItem: () => 'zh-CN', setItem, removeItem});
    vi.resetModules();
    const {chooseLanguage} = await import('../harness/hosts/web/i18n.js');
    chooseLanguage('en');
    expect(setItem).toHaveBeenCalledWith('amphionlive.app.language', 'en');
    expect(removeItem).toHaveBeenCalledWith('livecode.app.language');
    expect(replace).toHaveBeenCalledWith('http://localhost:8790/app/?lang=en&embed=1#about');
  });
});

describe('resolving the interface language', () => {
  it('takes the setting first, then the first locale that names a language, else English', () => {
    expect(resolveLanguage('zh-CN', ['en-US'])).toBe('zh-CN');
    expect(resolveLanguage('auto', ['fr-FR', 'zh_CN.UTF-8'])).toBe('zh-CN');
    expect(resolveLanguage(undefined, ['fr-FR', 'de'])).toBe('en');
    expect(resolveLanguage(undefined, [])).toBe('en');
  });

  it('skips the C and POSIX locales', () => {
    expect(systemLocales({LANG: 'C', LC_ALL: 'POSIX'}).slice(0, -1)).toEqual([]);
    expect(systemLocales({LC_ALL: 'zh_CN.UTF-8', LANG: 'en_US.UTF-8'}).slice(0, 2)).toEqual([
      'zh_CN.UTF-8',
      'en_US.UTF-8',
    ]);
  });

  it('prefers AMPHIONLIVE_LANGUAGE, then the config file, then the system locale', () => {
    const zhConfig = configWith('zh-CN');
    const cwd = tempDir();
    expect(uiLanguage({AMPHIONLIVE_LANGUAGE: 'en', LANG: 'zh_CN.UTF-8'}, cwd, zhConfig)).toBe('en');
    expect(uiLanguage({LANG: 'en_US.UTF-8'}, cwd, zhConfig)).toBe('zh-CN');
    expect(uiLanguage({LANG: 'zh_CN.UTF-8'}, cwd, configWith('auto'))).toBe('zh-CN');
    expect(uiLanguage({LANG: 'zh_CN.UTF-8'}, cwd, join(cwd, 'missing.json'))).toBe('zh-CN');
    expect(uiLanguage({AMPHIONLIVE_CONFIG: zhConfig, LANG: 'en_US.UTF-8'}, cwd)).toBe('zh-CN');
  });

  it('falls back to the locale when the config file is broken', () => {
    const path = join(tempDir(), 'config.json');
    writeFileSync(path, '{not json');
    expect(uiLanguage({LANG: 'zh_CN.UTF-8'}, tempDir(), path)).toBe('zh-CN');
  });

  it('accepts only en, zh-CN and auto in the config file', () => {
    for (const language of ['en', 'zh-CN', 'auto'])
      expect(() => validateAmphionLiveConfig({language})).not.toThrow();
    expect(() => validateAmphionLiveConfig({language: 'fr'})).toThrow(
      'language must be one of auto, en, zh-CN'
    );
    expect(() => validateAmphionLiveConfig({language: true})).toThrow('language must be one of');
  });
});

describe('message tables', () => {
  const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();
  const tables = {
    controller: CONTROLLER_MESSAGES,
    pi: PI_MESSAGES,
    claude: CLAUDE_MESSAGES,
    codex: CODEX_MESSAGES,
    mod: MOD_MESSAGES,
  } as Record<string, Record<'en' | 'zh-CN', Record<string, string>>>;

  it.each(Object.keys(tables))('%s has the same keys and placeholders in both languages', name => {
    const {en, 'zh-CN': zh} = tables[name];
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort());
    for (const key of Object.keys(en)) {
      expect(placeholders(zh[key]), key).toEqual(placeholders(en[key]));
      expect(zh[key].trim(), key).not.toBe('');
    }
  });
});

/** A controller with an adapter that only records notices; enough for commands that need no voice. */
function quietController(notices: string[]): AmphionLiveController {
  const ui = {notify: (message: string) => notices.push(message)};
  const adapter = new Proxy(
    {ui, currentStatus: undefined, setStandby: () => undefined, clearStatus: () => undefined},
    {get: (target, key) => (key in target ? target[key as keyof typeof target] : undefined)}
  ) as unknown as ControlledHarness;
  const shell = {
    product: 'Pi',
    talk: {key: 'F8', instruction: 'hold F8', hint: 'Hold F8.'},
    composer: 'editor',
    interactive: () => false,
    switchesChanged: () => undefined,
  } as unknown as HostShell;
  return new AmphionLiveController(adapter, shell, {configPath: join(tempDir(), 'config.json')});
}

describe('a host in Chinese', () => {
  it('says /live notices in the language AMPHIONLIVE_LANGUAGE names, from the next action', async () => {
    const notices: string[] = [];
    const controller = quietController(notices);
    process.env.AMPHIONLIVE_LANGUAGE = 'en';
    await controller.run('stop');
    process.env.AMPHIONLIVE_LANGUAGE = 'zh-CN';
    await controller.run('stop');
    await controller.run('ptt');
    expect(notices).toEqual([
      'AmphionLive voice is already off.',
      'AmphionLive 语音已经关闭。',
      'AmphionLive 按键说话已关闭。用 /live ptt on 切换。',
    ]);
  });

  it('draws the Pi footer and the Claude Code footer in Chinese', () => {
    process.env.AMPHIONLIVE_LANGUAGE = 'zh-CN';
    refreshLanguage();
    const status = {state: 'hearing', muted: true, working: true} as const;
    expect(statusLine(status, null, PLAIN, 'F8', 'AmphionLive-1.0')).toBe(
      '● AmphionLive 正在听 · AmphionLive-1.0 · 麦克风已静音 · Ctrl+Shift+M 取消静音 · 工作中'
    );
    expect(footerText({status, levels: null, caption: null})).toBe(
      '● AmphionLive 正在听你说 · 麦克风已静音 · /live mute 取消静音 · Claude 工作中'
    );
    // An open microphone tells how to mute it.
    const open = {state: 'listening'} as const;
    expect(statusLine(open, null, PLAIN, 'F8')).toBe('● AmphionLive · Ctrl+Shift+M 静音');
    expect(footerText({status: open, levels: null, caption: null})).toBe(
      '● AmphionLive 聆听中 · /live mute 静音'
    );
  });
});
