/** Example adapter boundary: the pet supplies its own supported menu/state hooks. */
import {createPetVoice, type PetRemote, type AmphionLiveVoiceView} from './pet-api.js';

export interface ExistingPetHooks {
  /** Add only these menu entries; return a function that removes only these entries. */
  addVoiceMenu(actions: {
    start(): Promise<string | undefined>;
    stop(): Promise<string | undefined>;
    useThisPet(): Promise<string | undefined>;
    restoreBuiltin(): Promise<string | undefined>;
  }): () => void;
  /** null releases this adapter's state. The pet decides how to animate it. */
  setVoiceState(view: AmphionLiveVoiceView | null): void;
  reportError(error: unknown): void;
}

export function attachPetVoice(
  remote: PetRemote,
  sessionId: string,
  pet: ExistingPetHooks
): {dispose(): void; settled: Promise<void>} {
  const voice = createPetVoice(remote, sessionId);
  let closed = false;
  const removeMenu = pet.addVoiceMenu({
    start: voice.start,
    stop: voice.stop,
    useThisPet: () => voice.setSurface('external'),
    restoreBuiltin: () => voice.setSurface('builtin'),
  });
  const settled = (async () => {
    try {
      for await (const view of voice.watch()) pet.setVoiceState(view);
    } catch (error) {
      if (!closed) pet.reportError(error);
    } finally {
      if (!closed) {
        closed = true;
        voice.dispose();
        removeMenu();
        pet.setVoiceState(null);
      }
    }
  })();
  return {
    settled,
    dispose(): void {
      if (closed) return;
      closed = true;
      voice.dispose();
      removeMenu();
      pet.setVoiceState(null);
    },
  };
}
