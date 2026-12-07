/** Display-only pause buffer; audio, microphone and orb levels stay immediate. */
export function createSpeakingIndicator({now = Date.now, holdMs = 800} = {}) {
  let until = -Infinity;
  return {
    observe({playing, rms = 0}) {
      if (playing && rms > .003) until = now() + holdMs;
    },
    active() {return now() < until;},
    interrupt() {until = -Infinity;},
  };
}
