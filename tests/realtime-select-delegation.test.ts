// harness/provider/realtime/src/select.ts: every host that picks its voice front end here is a coding harness, so it
// always delegates; a configured voice Q&A front end (amphionlive-1-qa) runs as the delegation one (amphionlive-1).
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect, it} from 'vitest';
import {selectFrontend} from '../harness/provider/realtime/src/select.js';

async function providerFor(frontend?: Record<string, string>): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), 'amphionlive-select-'));
  try {
    const configPath = join(dir, 'config.json');
    await writeFile(configPath, JSON.stringify({frontend}));
    const seen: string[] = [];
    await selectFrontend({configPath, codex: async () => { throw new Error('the Codex login is not configured here'); },
      createFrontendProvider: options => {
        seen.push(String(options.provider));
        return {} as never;
      }});
    return seen;
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}

it('runs a configured voice Q&A front end as the delegation one', async () => {
  expect(await providerFor({provider: 'amphionlive-1-qa', websocketUrl: 'ws://127.0.0.1:1/'})).toEqual(['amphionlive-1']);
});

it('leaves the other front ends as configured', async () => {
  expect(await providerFor({provider: 'amphionlive-1', websocketUrl: 'ws://127.0.0.1:1/'})).toEqual(['amphionlive-1']);
  expect(await providerFor({provider: 'openai-realtime'})).toEqual(['openai-realtime']);
});

it('defaults to local AmphionLive without a voice login or a cloud API key', async () => {
  const {resolveFrontendConfig} = await import('../harness/provider/realtime/src/config.js');
  const env = {AMPHIONLIVE_REALTIME_API_KEY: 'cloud', AMPHIONLIVE_WEB_API_KEY: 'hosted'};
  expect(resolveFrontendConfig({}, env)).toMatchObject({
    provider: 'amphionlive-1',
    websocketUrl: 'ws://127.0.0.1:8765',
    model: 'AmphionLive-1.0',
    voice: 'serena',
    apiKey: '',
  });
  expect(await providerFor(undefined)).toEqual(['amphionlive-1']);
});

it('uses the ChatGPT login when explicitly selected', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'amphionlive-codex-'));
  try {
    const configPath = join(dir, 'config.json');
    await writeFile(configPath, JSON.stringify({frontend: {provider: 'codex'}}));
    const provider = {} as never;
    const choice = await selectFrontend({configPath, codex: async () => provider});
    expect(choice.provider).toBe(provider);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});
