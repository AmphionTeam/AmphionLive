import { createTranslator, resolveLocale, presetText } from './i18n-core.js';
import { withErrorDetail } from './error-detail.js';
import { locales } from './locales/registry.js';
export { locales };
export const canSwitchLocale = globalThis.FOURHZ_CONFIG?.region !== 'global';
// Only an explicit choice is remembered, in a versioned record, so bare values
// left by older builds never override the regional default on a first visit.
const localeStorageKey = 'fourhz.locale.choice';
const storedLocale = () => { try { const value = JSON.parse(localStorage.getItem(localeStorageKey) || 'null'); return value?.v === 1 ? value.tag : null; } catch { return null; } };
const rememberLocale = tag => { try { localStorage.setItem(localeStorageKey, JSON.stringify({ v: 1, tag })); } catch {} };
const requested = new URL(location.href).searchParams.get('lang');
const defaultLocale = resolveLocale([globalThis.FOURHZ_CONFIG?.defaultLocale], locales);
// An explicit ?lang link wins; otherwise the visitor's last choice survives navigation and refresh.
const selected = canSwitchLocale ? resolveLocale([requested, storedLocale(), defaultLocale], locales) : 'en';
if (canSwitchLocale && requested && resolveLocale([requested], locales, '') === selected) rememberLocale(selected);
const catalogs = Object.fromEntries(await Promise.all(locales.filter(x => x.enabled).map(async x => {
  const response = await fetch(new URL(`./locales/${x.tag}.json`, import.meta.url).href);
  if (!response.ok) throw new Error(`Language pack unavailable: ${x.tag}`);
  return [x.tag, await response.json()];
})));
const translator = createTranslator(catalogs, { locale: selected, onMissing: (key, locale) => console.warn(`Missing translation: ${locale}/${key}`) });
export const tr = (key, values) => translator.t(key, values);
export const formatNumber = (value, options) => translator.number(value, options);
export const formatDate = (value, options) => translator.date(value, options);
export const getLocale = () => translator.locale;
function applyDocumentLocale() {
  document.documentElement.lang = getLocale();
  document.documentElement.dir = locales.find(x => x.tag === getLocale()).direction;
  document.querySelector('meta[name="description"]').content = tr('app.description');
  const ogDescription=document.querySelector('meta[property="og:description"]');if(ogDescription)ogDescription.content=tr('app.description');
  const ogTitle=document.querySelector('meta[property="og:title"]');if(ogTitle)ogTitle.content=tr('app.homeTitle');
}
export function setLocale(tag) {
  if (!canSwitchLocale) return;
  translator.setLocale(tag);
  rememberLocale(translator.locale);
  const url = new URL(location.href);
  if (tag === defaultLocale) url.searchParams.delete('lang');
  else url.searchParams.set('lang', tag);
  if (url.href !== location.href) globalThis.history?.replaceState?.(null, '', url);
  applyDocumentLocale();
  window.dispatchEvent(new Event('fourhz:localechange'));
}
export function localizeError(error) {
  const code = error?.code || error?.error?.code;
  const message = error?.message || error?.error?.message || String(error || '');
  const entry = Object.values(catalogs).flatMap(catalog => Object.entries(catalog)).find(([, value]) => typeof value === 'string' && value === message);
  const detail = entry ? tr(entry[0]) : message;
  if (code && catalogs.en[`errors.${code}`]) return withErrorDetail(tr(`errors.${code}`, error.values || {}),error,{locale:getLocale(),detail});
  // Gateway and restart failures: explain in the page language and invite a manual retry.
  const status = Number(error?.httpStatus || error?.status);
  if ([502, 503, 504].includes(status)) return withErrorDetail(tr('errors.service_restarting'),error,{locale:getLocale(),detail});
  if (status === 429) return withErrorDetail(tr('errors.rate_limited'),error,{locale:getLocale(),detail});
  const wrongLanguage = getLocale()==='en' ? /[\u3400-\u9fff]/u.test(detail) : /[a-z]{3}/i.test(detail)&&!/[\u3400-\u9fff]/u.test(detail);
  return withErrorDetail(wrongLanguage?tr('errors.request_error'):detail,error,{locale:getLocale(),detail});
}

applyDocumentLocale();

export const localizePreset = (value, keys) => presetText(value, catalogs, tr, keys);
