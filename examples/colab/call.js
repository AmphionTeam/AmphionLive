function showCall(prefix, worklets, catalog, modules, scenePicker) {
  const panel = document.getElementById(prefix);
  const [start, end] = panel.querySelectorAll('button');
  const status = panel.querySelector('[role="status"]');
  const transcript = panel.querySelector('[data-transcript]');
  const toolsToggle = panel.querySelector('input');
  const toolLog = panel.querySelector('details');
  let active;
  const invoke = async (method, ...args) => {
    const result = await google.colab.kernel.invokeFunction(prefix + '.' + method, args, {});
    return result.data['application/json'];
  };

  const scenes = scenePicker(panel, catalog, modules, invoke);

  function log(event) {
    const entry = document.createElement('li');
    entry.textContent = event.name + '(' + JSON.stringify(event.arguments) + ') → ' + event.result;
    toolLog.querySelector('ol').append(entry);
    toolLog.hidden = false;
    toolLog.open = true;
  }

  async function runTool(call, event) {
    let result;
    try {
      result = await scenes.run(event) ?? {error: 'This tool is unavailable in the selected scene.'};
    } catch (error) {
      result = {error: String(error)};
    }
    if (active !== call) return;
    const {voice_sample: sample, ...answer} = result;
    const {events} = await invoke('resolve', call.id, event.ticket, answer, sample ?? null);
    if (active === call) events.forEach(log);
  }

  function stop(call, message = 'Call ended') {
    if (active !== call) return;
    active = null;
    call.stream?.getTracks().forEach(track => track.stop());
    if (call.ctx) call.ctx.close().catch(() => {});
    if (call.id) invoke('stop', call.id).catch(() => {});
    status.textContent = message;
    scenes.lock(false);
    end.disabled = true;
  }

  async function exchange(call) {
    if (call.busy || !call.id || active !== call) return;
    call.busy = true;
    try {
      while (active === call && (call.bytes >= 2560 || call.drained.length)) {
        const chunks = call.chunks.splice(0);
        call.bytes = 0;
        const pcm = btoa(chunks.map(chunk => String.fromCharCode(...new Uint8Array(chunk))).join(''));
        const {events} = await invoke('exchange', call.id, pcm, call.drained.splice(0));
        if (active !== call) break;
        for (const event of events) {
          if (event.type === 'audio' && !call.suppressed) {
            const buffer = Uint8Array.from(atob(event.pcm), c => c.charCodeAt(0)).buffer;
            call.player.port.postMessage({type: 'push', pcm: buffer}, [buffer]);
          } else if (event.type === 'audio.end' && !call.suppressed) {
            call.player.port.postMessage({type: 'audio.end', id: event.id});
          } else if (event.type === 'yield' || (event.type === 'reply.done' && event.reason === 'yield')) {
            // Some servers send both events for one cut. A second flush would erase a protected tail.
            if (!call.suppressed) call.player.port.postMessage({
              type: 'flush', bargeIn: true, audioComplete: event.audio_complete === true,
            });
            call.suppressed = true;
            status.textContent = 'Listening';
          } else if (event.type === 'reply.started') {
            call.player.port.postMessage({type: 'reply.started'});
            call.suppressed = false;
            transcript.textContent = '';
            status.textContent = 'AmphionLive is speaking';
          } else if (event.type === 'reply.text') {
            transcript.textContent += event.delta || '';
          } else if (event.type === 'reply.done') {
            status.textContent = 'Listening';
          } else if (event.type === 'demo.tool') {
            log(event);
          } else if (event.type === 'scene.tool') {
            // The game can animate and the voice preview can decode a clip while microphone audio keeps flowing.
            runTool(call, event).catch(error => stop(call, String(error)));
          } else if (event.type === 'error') {
            throw Error(event.message || 'The model ended the call.');
          }
        }
      }
    } catch (error) {
      stop(call, String(error));
    } finally {
      call.busy = false;
    }
  }

  start.onclick = async () => {
    const call = {chunks: [], bytes: 0, drained: [], scene: scenes.id()};
    active = call;
    start.disabled = true;
    scenes.lock(true);
    toolLog.hidden = true;
    toolLog.querySelector('ol').replaceChildren();
    end.disabled = false;
    status.textContent = 'Connecting microphone…';
    transcript.textContent = '';
    try {
      call.ctx = new AudioContext({latencyHint: 'interactive'});
      await call.ctx.resume();
      const stream = await navigator.mediaDevices.getUserMedia({audio: {
        channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true
      }});
      if (active !== call) { stream.getTracks().forEach(track => track.stop()); return; }
      call.stream = stream;
      for (const source of worklets) {
        const url = URL.createObjectURL(new Blob([source], {type: 'application/javascript'}));
        try { await call.ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
      }
      if (active !== call) return;
      const ctx = call.ctx;
      call.player = new AudioWorkletNode(ctx, 'amphionlive-playback', {numberOfInputs: 0, outputChannelCount: [1]});
      call.player.port.onmessage = ({data}) => {
        if (active !== call || data.type !== 'playback.drained') return;
        call.drained.push(data.id);
        void exchange(call);
      };
      call.player.connect(ctx.destination);
      const capture = new AudioWorkletNode(ctx, 'amphionlive-capture', {channelCount: 1, outputChannelCount: [1]});
      ctx.createMediaStreamSource(stream).connect(capture);
      capture.connect(ctx.destination); // The capture worklet writes silence to its output.
      status.textContent = 'Connecting to the model…';
      if (call.scene === 'robot-yard' || call.scene === 'voice-cloning') {
        // Each new conversation gets its own board or voice selection.
        const ready = await scenes.prepare();
        if (active !== call) return;
        if (!ready) throw Error('Select the scene again to reload its preview.');
      }
      const {id} = await invoke('start', toolsToggle.checked, call.scene);
      if (active !== call) { await invoke('stop', id); return; }
      call.id = id;
      capture.port.onmessage = ({data}) => {
        if (active !== call || data.type !== 'pcm') return;
        call.chunks.push(data.pcm);
        call.bytes += data.pcm.byteLength;
        if (call.bytes > 64000) { stop(call, 'Connection fell behind. Press Start call to reconnect.'); return; }
        exchange(call);
      };
      stream.getAudioTracks()[0].onended = () => stop(call, 'Microphone disconnected');
      status.textContent = 'Listening';
    } catch (error) {
      stop(call, String(error));
    }
  };
  end.onclick = () => { if (active) stop(active); };
  window.addEventListener('pagehide', () => { if (active) stop(active); });
}
