/**
 * The interface language every host shows: English or Simplified Chinese. This module imports
 * nothing, so a host can pick its language while it starts. The browser client keeps a copy of
 * `matchLanguage` in `harness/hosts/web/i18n.js`; `tests/locale.test.ts` holds both to one table.
 */

/** The languages hosts are translated into; the first is the fallback. */
export const UI_LANGUAGES = ['en', 'zh-CN'] as const;
export type UiLanguage = (typeof UI_LANGUAGES)[number];

/** The setting that follows the system locale instead of naming a language. */
export const AUTO_LANGUAGE = 'auto';

/** Overrides the config file's `language` for one process. */
export const LANGUAGE_ENV = 'AMPHIONLIVE_LANGUAGE';

/**
 * The UI language a setting or locale tag names: `zh`, `zh-CN`, `zh_TW.UTF-8` and `zh-Hans`
 * are Chinese, any `en` tag is English; anything else, including `auto` and `C`, is undefined.
 */
export function matchLanguage(tag: string | undefined | null): UiLanguage | undefined {
  const base = String(tag ?? '')
    .trim()
    .toLowerCase()
    .split(/[-_.@]/)[0];
  if (base === 'zh') return 'zh-CN';
  if (base === 'en') return 'en';
  return undefined;
}

/**
 * The first of: the explicit setting (unless `auto`), then each system locale in order; English
 * when none names a supported language.
 */
export function resolveLanguage(
  setting: string | undefined,
  locales: readonly (string | undefined)[]
): UiLanguage {
  for (const tag of [setting, ...locales]) {
    const language = matchLanguage(tag);
    if (language) return language;
  }
  return 'en';
}

/** The process's locales, most specific first: the POSIX variables, then the runtime's own. */
export function systemLocales(env: NodeJS.ProcessEnv = process.env): string[] {
  const locales = [env.LC_ALL, env.LC_MESSAGES, env.LANG].filter(
    (tag): tag is string => !!tag && tag !== 'C' && tag !== 'POSIX'
  );
  try {
    locales.push(Intl.DateTimeFormat().resolvedOptions().locale);
  } catch {
    // A runtime without Intl data has only the variables above.
  }
  return locales;
}

/** One message table per language, with the same keys. */
export type Messages<K extends string> = Record<UiLanguage, Record<K, string>>;

/** Fills `{name}` placeholders; an unknown name stays as written. */
export function formatMessage(template: string, params: Record<string, unknown> = {}): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : whole
  );
}

/** A translator bound to one language, falling back to English for a missing key. */
export function translator<K extends string>(
  messages: Messages<K>,
  language: UiLanguage
): (key: K, params?: Record<string, unknown>) => string {
  return (key, params) => formatMessage(messages[language][key] ?? messages.en[key], params);
}
