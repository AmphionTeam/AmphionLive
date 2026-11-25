import {Context} from '@deepseek-ai/cordis';
import {expect, it} from 'vitest';
import {listFrontends} from '@amphionlive/provider-realtime';
import {FakeAudioEngine, FakeProvider} from './support/testkit/index.js';
import {LivecodeVoiceRuntime} from '../harness/hosts/dsh/src/voice-runtime.js';
import {LiveCodeController} from '../harness/hosts/dsh/src/controller.js';
import type {DshAgent} from '../harness/hosts/dsh/src/dsh-types.js';

// DSH picks its frontend straight from the registry, so it has to load the
// AmphionLive-V1 frontends first: a configured amphionlive-1 is registered there.
it('registers the AmphionLive-V1 frontends before a start selects the configured one', async () => {
  const ctx = new Context();
  const runtime = new LivecodeVoiceRuntime(ctx);
  let registered: string[] = [];
  const controller = new LiveCodeController(
    ctx,
    {
      createAudioEngine: () => new FakeAudioEngine(),
      realtime: {provider: 'amphionlive-1', websocketUrl: 'ws://127.0.0.1:1'},
      createFrontendProvider: () => {
        registered = listFrontends();
        return new FakeProvider();
      },
    },
    runtime
  );
  const agent = {id: 'a', ctx, session: {id: 'a', snapshotEvents: () => []}} as unknown as DshAgent;
  await controller.startOwned(agent);
  try {
    expect(registered).toEqual(
      expect.arrayContaining(['openai-realtime', 'amphionlive-1', 'amphionlive-1-qa'])
    );
  } finally {
    await controller.stopOwned(agent);
    await controller.dispose();
    runtime.dispose();
  }
});
