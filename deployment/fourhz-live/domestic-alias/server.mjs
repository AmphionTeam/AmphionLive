// Preserve the public .ai origin while using the domestic services over loopback.
import {pathToFileURL} from 'node:url';
import {createRelay} from '../singapore-relay/relay.mjs';
export function createDomesticAlias() {
  return createRelay({
    origins: new Map([['live.fourhz.ai', 'http://127.0.0.1:18880'],
      ['preview.live.fourhz.ai', 'http://127.0.0.1:18881']]),
    upstreamHosts: new Map([['live.fourhz.ai', 'live.fourhz.cn'],
      ['preview.live.fourhz.ai', 'preview.live.fourhz.cn']]),
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createDomesticAlias();
  server.listen(18882, '127.0.0.1', () => console.log('Domestic Live domain adapter listening on loopback'));
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {
    server.close();setTimeout(() => process.exit(0), 30000).unref();
  });
}
