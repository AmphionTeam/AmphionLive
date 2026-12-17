import {expect, it} from 'vitest';
import {resolveFrontendConfig} from '@amphionlive/provider-realtime/config';

it("gives AmphionLive-1.0 its server's own voice, not OpenAI's default, when none is set", () => {
  for (const provider of ['amphionlive-1', 'amphionlive-1-qa']) {
    const frontend = {provider, websocketUrl: 'wss://voice.example/v1/realtime'};
    expect(resolveFrontendConfig({frontend}, {}).voice).toBe('default');
    expect(resolveFrontendConfig({frontend: {...frontend, voice: 'serena'}}, {}).voice).toBe(
      'serena'
    );
    expect(
      resolveFrontendConfig({frontend}, {AMPHIONLIVE_REALTIME_VOICE: 'vivian'}).voice
    ).toBe('vivian');
  }
  expect(
    resolveFrontendConfig({frontend: {provider: 'openai-realtime'}}, {}, {}, false).voice
  ).toBe('marin');
});
