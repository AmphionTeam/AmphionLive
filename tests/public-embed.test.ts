import {afterEach, describe, expect, it, vi} from 'vitest';

afterEach(() => {vi.unstubAllGlobals(); vi.resetModules();});

async function pageLanguage(search: string, stored: string) {
  vi.resetModules();
  const setItem = vi.fn();
  vi.stubGlobal('document', {});
  vi.stubGlobal('location', {search});
  vi.stubGlobal('localStorage', {getItem: () => stored, setItem});
  const {language} = await import('../harness/hosts/public-web/i18n.js');
  expect(setItem).not.toHaveBeenCalled();
  return language;
}

describe('public embedded language', () => {
  it('follows each parent locale even when the standalone preference differs', async () => {
    expect(await pageLanguage('?embed=1&lang=en', 'zh-CN')).toBe('en');
    expect(await pageLanguage('?embed=1&lang=zh-CN', 'en')).toBe('zh-CN');
  });
  it('keeps the standalone preference when embed is absent or not one', async () => {
    expect(await pageLanguage('?lang=en', 'zh-CN')).toBe('zh-CN');
    expect(await pageLanguage('?embed=0&lang=zh-CN', 'en')).toBe('en');
  });
  it('keeps supported defaults when an embed supplies no valid locale', async () => {
    expect(await pageLanguage('?embed=1&lang=unknown', 'zh-CN')).toBe('zh-CN');
    expect(await pageLanguage('?embed=1', '')).toBe('en');
  });
});
