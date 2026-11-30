import {mountIcons} from './ui-icons.js';

mountIcons();
let timer;
for (const button of document.querySelectorAll('[data-copy]')) {
  button.addEventListener('click', async () => {
    const status = document.getElementById('guide-copy-status');
    button.disabled = true;
    try {
      await navigator.clipboard.writeText(button.parentElement.querySelector('code').textContent);
      status.textContent = '已复制代码';
    } catch {
      status.textContent = '复制失败，请选择代码并手动复制。';
    } finally {
      status.hidden = false;
      button.disabled = false;
      clearTimeout(timer);
      timer = setTimeout(() => { status.hidden = true; }, 4000);
    }
  });
}
