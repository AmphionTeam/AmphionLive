// harness/hosts/web/service-calls.js: the stores a service call is drawn from.
import {afterEach, expect, it, vi} from 'vitest';
// @ts-expect-error a plain browser module without types
import {loadServiceCalls, serviceStore, serviceStores} from '../harness/hosts/web/service-calls.js';

afterEach(() => vi.unstubAllGlobals());

it('offers ordering calls only: the returns stores stay out of the draw', async () => {
  const stores = [{id: 'o-zh', lang: 'zh', kind: 'order'}, {id: 'r-zh', lang: 'zh', kind: 'returns'},
    {id: 'o-en', lang: 'en', kind: 'order'}, {id: 'r-en', lang: 'en', kind: 'returns'}];
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({prompt: {}, stores}))));
  await loadServiceCalls();
  expect(serviceStores('zh').map((s: {id: string}) => s.id)).toEqual(['o-zh']);
  expect(serviceStores('en').map((s: {id: string}) => s.id)).toEqual(['o-en']);
  expect(serviceStores('zh', 'returns')).toEqual([]);
  expect(serviceStore('r-en')).toBeUndefined(); // a returns store remembered from before is drawn again
});
