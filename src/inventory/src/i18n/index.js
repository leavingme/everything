import english from './en.json' with { type: 'json' };
import simplifiedChinese from './zh-CN.json' with { type: 'json' };

export const languages = [
  { id: 'zh-CN', name: '简体中文' },
  { id: 'en', name: 'English' },
];

const catalogs = { en: english, 'zh-CN': simplifiedChinese };
const storageKey = 'inventory.display-language';
const supported = (id) => Object.hasOwn(catalogs, id);

function initialLanguage() {
  try {
    const saved = globalThis.localStorage?.getItem(storageKey);
    if (supported(saved)) return saved;
  } catch {
    // The deployment default also works with browser storage disabled.
  }
  const configured = globalThis.document?.querySelector('meta[name="inventory-default-language"]')?.content;
  return supported(configured) ? configured : 'en';
}

export const language = initialLanguage();

export function saveLanguage(id) {
  if (!supported(id)) return false;
  try {
    globalThis.localStorage.setItem(storageKey, id);
    return true;
  } catch {
    return false;
  }
}

export function t(key, values = {}, locale = language) {
  const template = catalogs[locale]?.[key] ?? english[key] ?? key;
  return template.replace(/\{(\w+)\}/g, (placeholder, name) =>
    Object.hasOwn(values, name) ? String(values[name]) : placeholder);
}
