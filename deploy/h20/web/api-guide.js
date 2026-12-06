import {mountIcons} from './ui-icons.js';

mountIcons();
const chinese = document.documentElement.lang.startsWith('zh');
let timer;
for (const button of document.querySelectorAll('[data-copy]')) {
  button.addEventListener('click', async () => {
    const status = document.getElementById('guide-copy-status');
    button.disabled = true;
    try {
      await navigator.clipboard.writeText(button.parentElement.querySelector('code').textContent);
      status.textContent = chinese ? '已复制代码' : 'Code copied';
    } catch {
      status.textContent = chinese ? '复制失败，请选择代码并手动复制。' : 'Could not copy. Select the code and copy it by hand.';
    } finally {
      status.hidden = false;
      button.disabled = false;
      clearTimeout(timer);
      timer = setTimeout(() => { status.hidden = true; }, 4000);
    }
  });
}
