// Pure, dependency-free localization engine. Catalogs contain text, never markup.
export function resolveLocale(preferences, locales, fallback = 'en') {
  for (const preference of preferences || []) {
    const tag = String(preference || '').replaceAll('_', '-').toLowerCase();
    const exact = locales.find(x => x.enabled && x.tag.toLowerCase() === tag);
    if (exact) return exact.tag;
    const language = tag.split('-')[0];
    const match = locales.find(x => x.enabled && (x.tag.split('-')[0].toLowerCase() === language || x.aliases?.some(a => a.toLowerCase() === tag)));
    if (match) return match.tag;
  }
  return fallback;
}
export function createTranslator(catalogs, { locale = 'en', fallback = 'en', onMissing = () => {} } = {}) {
  let active = locale;
  return {
    get locale() { return active; },
    setLocale(tag) { if (!catalogs[tag]) throw new Error(`Locale not loaded: ${tag}`); active = tag; },
    t(key, values = {}) {
      let entry = catalogs[active]?.[key];
      if (entry == null) { onMissing(key, active); entry = catalogs[fallback]?.[key]; }
      if (entry == null) return key;
      if (typeof entry === 'object') {
        const category = new Intl.PluralRules(active).select(Number(values.count));
        entry = entry[`=${values.count}`] ?? entry[category] ?? entry.other;
      }
      return String(entry).replace(/\{([a-zA-Z]\w*)\}/g, (match, name) => Object.hasOwn(values, name) ? String(values[name]) : match);
    },
    number(value, options = {}) { return new Intl.NumberFormat(active, options).format(value); },
    date(value, options = {}) { return new Intl.DateTimeFormat(active, options).format(new Date(value)); }
  };
}

// Translate only recognized built-in sample copy. Arbitrary user/service content is untouched.
export function presetText(value, catalogs, translate, keys = Object.keys(catalogs.en || {})) {
  for (const key of keys) {
    if (Object.values(catalogs).some(catalog => typeof catalog[key] === 'string' && catalog[key] === value)) return translate(key);
  }
  return value;
}
