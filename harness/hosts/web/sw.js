/*
 * Offline shell for "add to home screen". Network first, so a testing-stage update shows up on the next load;
 * the cache only answers when the network does not. Only this app's own GET requests are touched
 * (the WebSocket and /healthz are outside the scope and never cached).
 */
// Cache storage is shared across service worker scopes on the same origin.
const SCOPE = new URL('./', self.location).pathname;
const PREVIEW = SCOPE === '/v1.1/';
const PREFIX = PREVIEW ? 'amphionlive11-app-' : 'amphionlive-app-';
const CACHE = PREFIX + 'v198'; // keep WEB_VERSION in app.js in step
const SHELL = ['./', 'index.html', 'app.css', 'wave.css', 'my-calls.css', 'shell.css', 'info.css', 'my-calls.js', 'app.js', 'tone-modes.js', 'client.js', 'audio.js', 'opus.js', 'auth.js', 'orb.js', 'sounds.js', 'app-tools.js', 'help-docs.js', 'voice-auditions.js', 'prompt-template.js', 'admin.js', 'qr.js', 'memory.js', 'control.js', 'voiceprint.js', 'task-card.js', 'paste-refs.js', 'workspace-preview.js', 'service-calls.js', 'mode-prefs.js', 'voice-clone.js', 'i18n.js', 'public-demo.js', 'trial-limit.js', 'scene-picker.js', 'starter-scenes.js', 'info-report.js',
  'locales/admin.js', 'locales/app.js', 'locales/audio.js', 'locales/auth.js', 'locales/client.js', 'locales/control.js', 'locales/help.js', 'locales/memory.js', 'locales/my-calls.js', 'locales/page.js', 'locales/service-calls.js', 'locales/task-card.js', 'locales/voice-clone.js', 'locales/voiceprint.js', 'locales/workspace-preview.js', 'capture-worklet.js',
  'scene-greetings.js', 'icons/christmas-tree.svg', 'fonts/google-sans-500.woff2', 'fonts/barlow-300.woff2',
  'scenes/normal.svg', 'scenes/service-call.svg', 'scenes/service-backdrop.svg', 'scenes/fourhz.png', 'scenes/amphionteam.png', 'scenes/robot-yard.png', 'scenes/blank.png', 'scenes/blank-zh.png',
  'playback-worklet.js', 'ui-icons.js', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key =>
        (key.startsWith(PREFIX) || (!PREVIEW && key.startsWith('livecode-app-'))) && key !== CACHE)
        .map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(SCOPE)) return;
  if (url.search) return; // nothing of ours has a query; never store one that might carry a credential
  event.respondWith(
    fetch(request)
      .then(response => {
        if (response.ok && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE).then(cache => cache.put(request, copy)).catch(() => undefined);
        }
        return response;
      })
      .catch(async () => {
        const cache = await caches.open(CACHE);
        return (await cache.match(request)) || cache.match('index.html');
      })
  );
});
