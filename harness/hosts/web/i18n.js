/*
 * The page's language: English or Simplified Chinese. A supported lang parameter selects the language for a direct
 * visit. The header switch stores a browser preference and reloads the page so every view uses the same language.
 * `matchLanguage` is a copy of the one in @amphionlive/core/locale, which the
 * terminal hosts use (this directory is served as it is, without a build); tests/locale.test.ts holds both to one
 * table.
 *
 * Each module keeps its strings as {en: {...}, 'zh-CN': {...}} and calls `messages(table)` for its `t`. Static text
 * in index.html carries data-i18n="key" (textContent) or data-i18n-<attribute>="key" (aria-label, title, placeholder),
 * filled by `translatePage`.
 */

export const LANGUAGES = ['en', 'zh-CN'];
export const LANGUAGE_NAMES = {en: 'English', 'zh-CN': '中文'};
const STORAGE_KEY = 'amphionlive.app.language';
const LEGACY_STORAGE_KEY = 'livecode.app.language';

/** The UI language a setting or locale tag names; any zh tag is Chinese, any en tag English. */
export function matchLanguage(tag) {
  const base = String(tag ?? '').trim().toLowerCase().split(/[-_.@]/)[0];
  if (base === 'zh') return 'zh-CN';
  if (base === 'en') return 'en';
  return undefined;
}

/** The first of the stored choice and the browser's languages that names a supported language; else English. */
export function resolveLanguage(choice, locales = []) {
  for (const tag of [choice, ...locales]) {
    const language = matchLanguage(tag);
    if (language) return language;
  }
  return 'en';
}

function stored() {
  if (!globalThis.document) return ''; // Node also has a localStorage (with a warning); only a page keeps a choice
  try {
    const storage = globalThis.localStorage;
    return storage?.getItem(STORAGE_KEY) ?? storage?.getItem(LEGACY_STORAGE_KEY) ?? '';
  } catch {
    return ''; // storage blocked: English
  }
}

const linkedLanguage = matchLanguage(new URLSearchParams(globalThis.location?.search).get('lang'));
export const language = linkedLanguage ?? resolveLanguage(stored());

/** Keeps the choice and reloads, so every view, including what is already rendered, uses it. */
export function chooseLanguage(next) {
  if (!LANGUAGES.includes(next) || next === language) return;
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, next);
    globalThis.localStorage?.removeItem(LEGACY_STORAGE_KEY);
  } catch {
    if (!linkedLanguage) return;
  }
  if (linkedLanguage) {
    const url = new URL(globalThis.location.href);
    url.searchParams.set('lang', next);
    globalThis.location.replace(url.href);
    return;
  }
  globalThis.location?.reload();
}

/** Fills `{name}` placeholders; an unknown name stays as written. */
export function format(template, params = {}) {
  return template.replace(/\{(\w+)\}/g, (whole, name) => (Object.hasOwn(params, name) ? String(params[name]) : whole));
}

/** A module's translator: its table's entry in the page language, else English, else the key itself. */
export function messages(table, lang = language) {
  return (key, params) => format(table[lang]?.[key] ?? table.en[key] ?? key, params);
}

const ATTRIBUTES = ['aria-label', 'title', 'placeholder'];

/**
 * Translates the static text under `root` that carries data-i18n attributes. data-i18n-html is for an entry that
 * holds markup (a <code> inside a sentence); it only ever takes this repository's own tables, never data.
 */
export function translatePage(t, root = document) {
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll('[data-i18n-html]')) el.innerHTML = t(el.dataset.i18nHtml);
  for (const name of ATTRIBUTES) {
    for (const el of root.querySelectorAll(`[data-i18n-${name}]`)) el.setAttribute(name, t(el.getAttribute(`data-i18n-${name}`)));
  }
}

/**
 * The header's "Language" menu: the button opens a list with one item per language, the current one checked.
 * Escape, a click outside or a choice closes it; arrow keys move between the items.
 */
export function mountLanguageMenu(button, list, {beforeSwitch, onSwitch} = {}) {
  const close = (focus = false) => {
    list.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (focus) button.focus();
  };
  const items = LANGUAGES.map(lang => {
    const item = document.createElement('button');
    item.type = 'button';
    item.lang = lang;
    item.setAttribute('role', 'menuitemradio');
    item.setAttribute('aria-checked', String(lang === language));
    item.textContent = LANGUAGE_NAMES[lang];
    item.addEventListener('click', async () => {
      close(true);
      if (lang === language || beforeSwitch?.() === false) return;
      if (onSwitch) await onSwitch(lang);
      chooseLanguage(lang);
    });
    return item;
  });
  list.replaceChildren(...items);
  button.addEventListener('click', () => {
    const open = list.hidden;
    list.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    if (open) (items.find(item => item.getAttribute('aria-checked') === 'true') ?? items[0]).focus();
  });
  list.addEventListener('keydown', event => {
    const at = items.indexOf(document.activeElement);
    if (event.key === 'Escape') close(true);
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      items[(at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
    }
  });
  document.addEventListener('click', event => {
    if (!list.hidden && !list.contains(event.target) && !button.contains(event.target)) close();
  });
}

/** The header switch: one button per language, the current one pressed. */
export function mountLanguageSwitch(container, {beforeSwitch} = {}) {
  container.replaceChildren(...LANGUAGES.map(lang => {
    const button = document.createElement('button');
    button.type = 'button';
    button.lang = lang;
    button.textContent = LANGUAGE_NAMES[lang];
    button.setAttribute('aria-pressed', String(lang === language));
    button.addEventListener('click', () => {
      if (lang === language || beforeSwitch?.() === false) return;
      chooseLanguage(lang);
    });
    return button;
  }));
}
