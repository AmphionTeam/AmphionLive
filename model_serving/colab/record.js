async function record(seconds) {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    throw new Error('Microphone recording is unavailable in this browser. Try uploading an audio file.');
  }
  const panel = document.createElement('div');
  panel.innerHTML = '<button>Record</button> <button disabled>Stop</button> <button>Cancel</button> ' +
                    '<span role="status">Ready</span> <span role="timer"></span>';
  const [start, stop, cancel] = panel.querySelectorAll('button');
  const [status, timer] = panel.querySelectorAll('span');
  document.body.append(panel);
  window.google?.colab?.output?.setIframeHeight?.(document.documentElement.scrollHeight, true);

  let stream, timeout, interval;
  const release = () => stream?.getTracks().forEach(track => track.stop());
  try {
    const audio = await new Promise((resolve, reject) => {
      cancel.onclick = () => resolve(null);
      start.onclick = async () => {
        start.disabled = true;
        status.textContent = 'Waiting for microphone access…';
        try {
          stream = await navigator.mediaDevices.getUserMedia({audio: {channelCount: 1}});
          // Cancel can be pressed while the browser is asking for permission.
          if (!panel.isConnected) {
            release();
            return resolve(null);
          }

          const recorder = new MediaRecorder(stream);
          const chunks = [];
          recorder.ondataavailable = event => chunks.push(event.data);
          recorder.onerror = event => reject(event.error);
          recorder.onstop = () => resolve(new Blob(chunks, {type: recorder.mimeType}));
          const finish = () => {
            stop.disabled = true;
            if (recorder.state === 'recording') recorder.stop();
          };
          recorder.start();
          stop.onclick = finish;
          stop.disabled = false;
          stop.focus();
          status.textContent = 'Recording';
          const began = performance.now();
          timeout = setTimeout(finish, seconds * 1000);
          interval = setInterval(() => {
            if (!panel.isConnected) resolve(null);
            timer.textContent = Math.floor((performance.now() - began) / 1000) + ' / ' + seconds + ' s';
          }, 200);
        } catch (error) {
          reject(error);
        }
      };
    });
    if (!audio) return null;
    if (!audio.size) throw new Error('No audio captured. Try recording again.');
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(audio);
    });
  } finally {
    clearTimeout(timeout);
    clearInterval(interval);
    release();
    panel.remove();
  }
}
