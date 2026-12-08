import {configureWorkspaces} from './workspace-preview.js';

export const publicDemo = document.documentElement.hasAttribute('data-fourhz-public');

// Only the bare, top-level .ai entry may switch origins. Query strings and fragments can carry app state.
export async function redirectToFasterPublicSite() {
  if (location.hostname !== 'live.fourhz.ai' || location.pathname !== '/app/' ||
      location.search || location.hash || window.top !== window) return false;

  // Derive the sibling domain at runtime so the serving proxy's static link rewrites cannot alter it.
  const mainland = new URL(location.href);
  mainland.hostname = mainland.hostname.replace(/\.ai$/, '.cn');
  if (mainland.hostname === location.hostname) return false;
  const entries = [location.href, mainland.href];
  const probes = entries.map(() => new Image());
  const sample = Date.now().toString(36);
  const winner = await new Promise(resolve => {
    const deadline = setTimeout(() => finish(), 2500);
    let failures = 0;
    function finish(entry) {
      clearTimeout(deadline);
      for (const probe of probes) {
        probe.onload = null;
        probe.onerror = null;
        probe.removeAttribute('src');
      }
      resolve(entry);
    }

    for (const [index, entry] of entries.entries()) {
      const probe = probes[index];
      const url = new URL('icons/icon.svg', entry);
      url.searchParams.set('probe', sample);
      probe.referrerPolicy = 'no-referrer';
      probe.onload = () => finish(entry);
      probe.onerror = () => {
        failures += 1;
        if (failures === probes.length) finish();
      };
      probe.src = url.href;
    }
  });
  if (winner !== mainland.href) return false;
  location.replace(winner);
  return true;
}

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
