/** Experimental PC2005 dsh-pet adapter. Uses only its documented animation API. */
import type {PetVoice, AmphionLiveVoiceView} from './pet-api.js';

export type DshPetPose = 'listening' | 'hearing' | 'speaking' | 'working' | 'approval';
export interface DshPetLinkOptions {
  /** Explicit same-origin or loopback dsh-pet base URL, ending in /dsh-pet-7340. */
  baseUrl: string;
  petId: string;
  animations: Record<DshPetPose, string>;
  onAccepted(playbackId: string): void;
}

function pose(view: AmphionLiveVoiceView, sessionId: string): DshPetPose | null {
  if (view.lifecycle !== 'on' || view.activeSessionId !== sessionId) return null;
  if (view.status?.state === 'speaking') return 'speaking';
  if (view.approval) return 'approval';
  if (view.working) return 'working';
  return view.status?.state === 'hearing' ? 'hearing' : 'listening';
}

/** Owns the supplied binding. No voice start, text bubbles, config writes or animation reset. */
export function linkDshPet(
  voice: PetVoice,
  options: DshPetLinkOptions
): {
  done: Promise<void>;
  dispose(): void;
} {
  const base = new URL(options.baseUrl);
  if (
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    !['http:', 'https:'].includes(base.protocol) ||
    base.pathname !== '/dsh-pet-7340'
  )
    throw new Error('Expected an explicit dsh-pet API base URL');
  if (!options.petId || Object.values(options.animations).some(name => !name.trim()))
    throw new Error('Pet ID and animation names are required');
  const abort = new AbortController();
  const dispose = (): void => {
    abort.abort();
    voice.dispose();
  };
  const done = (async () => {
    let previous: DshPetPose | null = null;
    try {
      for await (const view of voice.watch()) {
        if (abort.signal.aborted) return;
        const next = pose(view, voice.sessionId);
        if (next === previous) continue;
        previous = next;
        if (!next) continue;
        const response = await fetch(`${base}/anim?pet=${encodeURIComponent(options.petId)}`, {
          method: 'POST',
          headers: {'content-type': 'application/json'},
          body: JSON.stringify({name: options.animations[next]}),
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(5000)]),
        });
        const result = (await response.json()) as {ok: boolean; playbackId?: string};
        if (!response.ok || result.ok !== true || typeof result.playbackId !== 'string')
          throw new Error(
            `dsh-pet rejected animation (${response.status}): ${JSON.stringify(result)}`
          );
        options.onAccepted(result.playbackId);
      }
    } catch (error) {
      if (!abort.signal.aborted) throw error;
    } finally {
      dispose();
    }
  })();
  return {done, dispose};
}
