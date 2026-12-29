// The Mac exposes the XVF3800 through the XIAO USB bridge. Do not use
// "default" aliases, which can change behind an active session.
export const bridgeName = 'BRIDGE I2S Slave 16k';
const bridgeLabel = /^BRIDGE I2S Slave 16k(?: \([\da-f]{4}:[\da-f]{4}\))?$/i;
const stop = stream => stream.getTracks().forEach(track => track.stop());

export async function openXVF3800(devices, current = () => true) {
  let inputs = (await devices.enumerateDevices()).filter(d => d.kind === 'audioinput');
  if (!current()) return null;
  if (inputs.length && inputs.every(d => !d.label)) {
    // Browsers can hide labels until permission is granted. Never connect the
    // temporary permission stream to the worklet or to the network.
    const permission = await devices.getUserMedia({audio: true, video: false});
    try {
      if (!current()) return null;
      inputs = (await devices.enumerateDevices()).filter(d => d.kind === 'audioinput');
    } finally {
      stop(permission);
    }
  }
  if (!current()) return null;
  const matches = inputs.filter(
    d => d.deviceId && !['default', 'communications'].includes(d.deviceId) && bridgeLabel.test(d.label)
  );
  if (!matches.length) throw Error('找不到 XVF3800，请连接 ' + bridgeName + ' 后重新开麦');
  if (matches.length !== 1) throw Error('检测到多个 XVF3800，请只保留一个音频桥');
  const deviceId = matches[0].deviceId;
  const stream = await devices.getUserMedia({
    audio: {deviceId: {exact: deviceId}, channelCount: 1, noiseSuppression: true, echoCancellation: true},
    video: false,
  });
  const track = stream.getAudioTracks()[0];
  if (!current()) {
    stop(stream);
    return null;
  }
  if (
    track?.readyState !== 'live' ||
    track.getSettings().deviceId !== deviceId ||
    !bridgeLabel.test(track.label)
  ) {
    stop(stream);
    throw Error('输入与 XVF3800 不符，语音未连接');
  }
  return stream;
}

// The normal path also works on laptops without an external audio bridge.
export async function openMicrophone(devices, source, current) {
  if (source === 'xvf') return openXVF3800(devices, current);
  if (source !== 'default') throw Error('未知麦克风');
  const stream = await devices.getUserMedia({
    audio: {channelCount: 1, noiseSuppression: true, echoCancellation: true},
    video: false,
  });
  if (!current()) {
    stop(stream);
    return null;
  }
  return stream;
}
