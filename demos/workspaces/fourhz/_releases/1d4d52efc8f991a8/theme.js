/* Apply before styles paint. Theme changes never rebuild the current experience. */
(() => {
  const root = document.documentElement;
  const storageKey = 'fourhz.theme';
  function apply(value) {
    const theme = value === 'dark' ? 'dark' : 'light';
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'light' ? '#faf9f6' : '#07141e');
    const zh = root.lang === 'zh-CN';
    for (const button of document.querySelectorAll('[data-theme-toggle]')) {
      const label = theme === 'dark' ? (zh ? '切换为浅色' : 'Switch to light theme') : (zh ? '切换为深色' : 'Switch to dark theme');
      button.setAttribute('aria-label', label);
      button.setAttribute('title', label);
      button.setAttribute('aria-pressed', String(theme === 'light'));
    }
  }
  let saved;
  try { saved = localStorage.getItem(storageKey); } catch {}
  apply(saved);
  document.addEventListener('click', event => {
    if (!event.target.closest?.('[data-theme-toggle]')) return;
    const theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    apply(theme);
    try { localStorage.setItem(storageKey, theme); } catch {}
  });
  window.addEventListener('storage', event => { if (event.key === storageKey) apply(event.newValue); });
})();
