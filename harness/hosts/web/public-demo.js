import {configureWorkspaces} from './workspace-preview.js';

export const publicDemo = document.documentElement.hasAttribute('data-fourhz-public');
export const timedDemo = publicDemo && document.documentElement.hasAttribute('data-three-minute-trial');

export async function configurePublicDemo() {
  if (location.hostname === 'live.fourhz.ai') {
    const response = await fetch('/user/bootstrap', {method: 'POST', credentials: 'same-origin', cache: 'no-store'});
    if (!response.ok) throw new Error('Could not connect. Please reload and try again.');
  }
  // The deployment issues separate credentials for named scenes and per-call projects.
  const tickets = new Map();
  const pending = new Map();
  async function ticket(endpoint) {
    const cached = tickets.get(endpoint);
    if (cached?.expires > Date.now() / 1000 + 60) return cached;
    if (!pending.has(endpoint)) {
      const request = fetch(endpoint, {method: 'POST', credentials: 'same-origin',
        headers: {'Content-Type': 'application/json'}, body: '{}'}).then(async response => {
        if (!response.ok) throw new Error('Could not open scene workspace');
        const next = await response.json();
        tickets.set(endpoint, next);
        return next;
      }).finally(() => pending.delete(endpoint));
      pending.set(endpoint, request);
    }
    return pending.get(endpoint);
  }
  const prepare = () => ticket('/demo/session');
  configureWorkspaces({publicDemo: true, prepare,
    request: async (url, options = {}) => {
      const path = new URL(url, location.href).pathname;
      const session = /^\/demo\/workspaces\/blank-[a-f0-9]{32}\//.test(path)
        ? await ticket('/demo/call-session') : await prepare();
      return fetch(url, {...options, credentials: 'same-origin',
        headers: {...options.headers, Authorization: `Bearer ${session.manage}`}});
    },
    previewUrl: (workspace, page) => `${location.origin}/demo-preview/${workspace.previewTicket ?? tickets.get('/demo/session').previews[workspace.name]}/${page.replace(/^\/+/, '')}`,
  });
  if (window.parent !== window && new URLSearchParams(location.search).get('embed') === '1') {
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
