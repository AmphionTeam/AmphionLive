// Homepage: the theme switch and the footer year.

const CONFIG = {
  theme: 'light', // 'light' or 'dark' on first visit
};

function loadTheme() {
  try {
    return localStorage.getItem('homepage-theme') || CONFIG.theme;
  } catch {
    return CONFIG.theme;
  }
}

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem('homepage-theme', theme);
  } catch {
    // Storage can be unavailable (private mode); the theme then resets on reload.
  }
}

document.getElementById('themeToggle').addEventListener('click', () => {
  setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
});

setTheme(loadTheme());
document.getElementById('year').textContent = new Date().getFullYear();
