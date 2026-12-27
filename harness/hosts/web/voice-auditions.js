// Voice previews run after the server acknowledges the preset. A tool result can
// arrive before any speech, so waiting only for already buffered audio is too early.
export function voiceAuditions(session, {currentTurn, active, whenPlayed, failed}, startTimeout = 8000) {
  let pending, planned;
  const notes = new WeakMap();
  // A native second call may arrive while the optional second step is still
  // waiting. Use that real frame for the step, preserving its frame number.
  function join(frame, turn) {
    if (!planned || planned.turn !== turn || planned.native) return false;
    const args = frame.arguments ?? {};
    if (args.voice !== planned.frame.arguments.voice || (args.next_voice ?? 'none') !== 'none'
        || Object.keys(args).some(key => key !== 'voice' && key !== 'next_voice')) return false;
    planned.frame = frame;
    planned.native = true;
    return true;
  }
  function finish(line, result) {
    if (pending !== line) return;
    clearTimeout(line.timer);
    pending = undefined;
    line.resolve(result);
  }
  function cancel() {
    planned = undefined;
    if (pending) finish(pending, 'interrupted');
  }
  function confirmed(turn) {
    if (pending) finish(pending, 'interrupted');
    let resolve;
    const played = new Promise(done => { resolve = done; });
    const line = pending = {turn, played, resolve, heard: false, draining: false};
    line.timer = setTimeout(() => finish(line, 'silent'), startTimeout);
  }
  function drain() {
    const line = pending;
    if (!line?.heard || line.draining) return;
    line.draining = true;
    // The audio.end handler finishes queuing decoded samples synchronously.
    Promise.resolve().then(whenPlayed).then(() => finish(line, 'played'), () => finish(line, 'interrupted'));
  }
  session.on('audio', () => {
    if (!pending || pending.heard) return;
    pending.heard = true;
    clearTimeout(pending.timer);
    const line = pending;
    line.timer = setTimeout(() => finish(line, 'interrupted'), 120000);
  });
  session.on('audio.end', drain);
  session.on('reply.done', evt => {
    if (evt?.reason === 'yield') cancel();
    // Text can finish while the talker still has audio to send.
    else if (!session.playbackFeedback) drain();
  });
  session.on('flush', evt => evt?.audioComplete ? drain() : cancel());
  session.on('yield', cancel);
  return {
    cancel, join,
    noteFor: frame => notes.get(frame),
    async run(frame, apply, turn) {
      const {next_voice, ...first} = frame.arguments ?? {};
      const step = next_voice === undefined || next_voice === 'none' ? null
        : {turn, frame: {...frame, arguments: {voice: next_voice}}};
      if (step) planned = step;
      try {
        for (let index = 0; index < (step ? 2 : 1); index++) {
          const status = pending && pending.turn === turn ? await pending.played : undefined;
          if (!active()) return;
          const target = index ? step.frame : frame;
          const item = 'next_voice' in (target.arguments ?? {})
            ? {...target, arguments: index ? {voice: next_voice} : first} : target;
          if (status === 'interrupted' || currentTurn() !== turn || (step && planned !== step)) {
            return failed(item, 'Voice preview interrupted.');
          }
          if (status === 'silent' && index) return failed(item, 'The first voice produced no speech.');
          if (step) {
            if (index) planned = undefined;
            notes.set(item, index ? 'Final voice active. Say just the second line.'
              : 'First voice active. Say the first line. The second voice is already queued.');
          }
          const ok = await apply(item);
          if (!active()) return;
          if (!ok) {
            if (step && !index && step.native) failed(step.frame, 'The first voice was not confirmed.');
            return;
          }
          if (currentTurn() !== turn || (!index && step && planned !== step)) return;
          confirmed(turn);
        }
      } finally {
        if (step && planned === step) planned = undefined;
      }
    },
  };
}
