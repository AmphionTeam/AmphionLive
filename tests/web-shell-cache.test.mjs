import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {expect, it, vi} from 'vitest';

const source = readFileSync(new URL('../harness/hosts/web/sw.js', import.meta.url), 'utf8');
const version = readFileSync(new URL('../harness/hosts/web/app.js', import.meta.url), 'utf8')
  .match(/const WEB_VERSION = '([^']+)'/)[1];

function worker(path) {
  const listeners = {};
  const self = {
    location: new URL(path + 'sw.js', 'https://example.org'),
    clients: {claim: vi.fn()},
    addEventListener(name, listener) { listeners[name] = listener; },
  };
  const cache = {match: vi.fn(async key => key === 'index.html' ? 'this shell' : undefined)};
  const caches = {
    keys: async () => ['amphionlive-app-v1', 'livecode-app-v1', 'amphionlive11-app-v1',
      'amphionlive-app-' + version, 'amphionlive11-app-' + version, 'other'],
    delete: vi.fn(), open: vi.fn(async () => cache), match: vi.fn(async () => 'other shell'),
  };
  runInNewContext(source, {self, caches, URL, fetch: vi.fn().mockRejectedValue(new Error('offline'))});
  return {listeners, caches};
}

it.each([
  ['/v1.1/', ['amphionlive11-app-v1']],
  ['/app/', ['amphionlive-app-v1', 'livecode-app-v1']],
])('cleans up only its own previous shells under %s', async (path, old) => {
  const {listeners, caches} = worker(path);
  let done;
  listeners.activate({waitUntil(p) { done = p; }});
  await done;
  expect(caches.delete.mock.calls.flat()).toEqual(old);
});

it('uses the current 1.1 shell offline even if a legacy cache holds the same URL', async () => {
  const {listeners, caches} = worker('/v1.1/');
  let result;
  listeners.fetch({
    request: {url: 'https://example.org/v1.1/missing', method: 'GET'},
    respondWith(p) { result = p; },
  });
  expect(await result).toBe('this shell');
  expect(caches.open).toHaveBeenCalledWith('amphionlive11-app-' + version);
  expect(caches.match).not.toHaveBeenCalled();
});
