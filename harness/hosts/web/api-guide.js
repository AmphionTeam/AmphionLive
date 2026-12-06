import {mountIcons} from './ui-icons.js';

mountIcons();
// The guide is written for any server: on a running one, show its own address in the examples (and in what Copy copies).
if (/^https?:$/.test(location.protocol)) {
  const http = location.origin, ws = http.replace(/^http/, 'ws');
  const walker = document.createTreeWalker(document.getElementById('guide-content'), NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeValue.includes('your-server.example'))
      node.nodeValue = node.nodeValue.replaceAll('wss://your-server.example', ws).replaceAll('https://your-server.example', http);
  }
}
const chinese = document.documentElement.lang.startsWith('zh');
let timer;
document.addEventListener('click', async event => {
  const button = event.target.closest('[data-copy]');
  if (!button) return;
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
