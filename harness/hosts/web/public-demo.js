import {configureWorkspaces} from './workspace-preview.js';

export const publicDemo = document.documentElement.hasAttribute('data-fourhz-public');
export const embeddedDemo = publicDemo && window.parent !== window && new URLSearchParams(location.search).get('embed') === '1';

export async function configurePublicDemo() {
  if (location.hostname === 'live.fourhz.ai') {
    const response = await fetch('/user/bootstrap', {method: 'POST', credentials: 'same-origin', cache: 'no-store'});
    if (!response.ok) throw new Error('Could not connect. Please reload and try again.');
  }
  let session;
  let pending;
  const prepare = async () => {
    if (session?.expires > Date.now() / 1000 + 60) return;
    pending ??= fetch('/demo/session', {method: 'POST', credentials: 'same-origin',
      headers: {'Content-Type': 'application/json'}, body: '{}'}).then(async response => {
      if (!response.ok) throw new Error('Could not open scene workspace');
      session = await response.json();
    }).finally(() => { pending = undefined; });
    await pending;
  };
  configureWorkspaces({publicDemo: true, prepare,
    request: async (url, options = {}) => {
      await prepare();
      return fetch(url, {...options, credentials: 'same-origin',
        headers: {...options.headers, Authorization: `Bearer ${session.manage}`}});
    },
    previewUrl: (workspace, page) => `${location.origin}/demo-preview/${session.previews[workspace.name]}/${page.replace(/^\/+/, '')}`,
  });
  if (embeddedDemo) {
    const root = document.querySelector('.app');
    let lastHeight = 0;
    const reportSize = () => {
      const height = Math.ceil(root.getBoundingClientRect().height);
      if (height > 0 && height !== lastHeight) {
        lastHeight = height;
        window.parent.postMessage({type: 'fourhz-live:resize', height}, '*');
      }
    };
    new ResizeObserver(reportSize).observe(root);
    reportSize();
    document.addEventListener('toggle', event => {
      if (event.newState === 'open' && event.target instanceof HTMLDialogElement)
        window.parent.postMessage({type: 'fourhz-live:focus'}, '*');
    }, true);
  }
  recordPublicEvent('visit');
}

export function recordPublicEvent(type, data = {}) {
  fetch('/user/events', {method: 'POST', credentials: 'same-origin',
    headers: {'Content-Type': 'application/json'}, body: JSON.stringify({type, ...data}),
    keepalive: true}).catch(() => undefined);
}
