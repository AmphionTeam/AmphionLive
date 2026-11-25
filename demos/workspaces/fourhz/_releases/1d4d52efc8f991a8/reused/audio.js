// Reused from user-provided web.zip: Playground.vue.
// Type annotations removed; AudioContext cleanup awaited.
export function encodeWav16kMono(pcm, sampleRate = 16000) {
  const buffer = new ArrayBuffer(44 + pcm.length * 2)
  const view = new DataView(buffer)
  const writeStr = (offset, text) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i))
  }
  writeStr(0, 'RIFF'); view.setUint32(4, 36 + pcm.length * 2, true); writeStr(8, 'WAVE')
  writeStr(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true); view.setUint16(34, 16, true)
  writeStr(36, 'data'); view.setUint32(40, pcm.length * 2, true)
  new Int16Array(buffer, 44).set(pcm)
  return new Blob([buffer], { type: 'audio/wav' })
}

export const audioUploadAccept = 'audio/*,.pcm,.raw,.s16le';
export function isRawPCM(file) { return /\.(pcm|raw|s16le)$/i.test(file.name || ''); }
export function decodeRawPCM16LE(buffer) {
 if (!buffer.byteLength || buffer.byteLength % 2) throw new Error('PCM 须为非空的 16 kHz、单声道、16 位小端音频，字节数须为偶数 / PCM requires non-empty 16 kHz mono signed 16-bit little-endian audio with an even byte count');
 const view=new DataView(buffer),pcm=new Int16Array(buffer.byteLength/2);
 for(let i=0;i<pcm.length;i++)pcm[i]=view.getInt16(i*2,true);
 return pcm;
}
export function decodePCM16WAV(buffer) {
 const view=new DataView(buffer),tag=(offset)=>String.fromCharCode(...new Uint8Array(buffer,offset,4));
 if(buffer.byteLength<44||tag(0)!=='RIFF'||tag(8)!=='WAVE')return null;
 let format=null,data=null;
 for(let offset=12;offset+8<=buffer.byteLength;){
  const size=view.getUint32(offset+4,true),start=offset+8,end=start+size;
  if(end>buffer.byteLength)return null;
  if(tag(offset)==='fmt '&&size>=16)format={encoding:view.getUint16(start,true),channels:view.getUint16(start+2,true),rate:view.getUint32(start+4,true),bits:view.getUint16(start+14,true)};
  if(tag(offset)==='data')data=[start,end];
  offset=end+(size%2);
 }
 if(!format||format.encoding!==1||format.channels!==1||format.rate!==16000||format.bits!==16||!data||(data[1]-data[0])%2)return null;
 const pcm=new Int16Array((data[1]-data[0])/2);
 for(let i=0;i<pcm.length;i++)pcm[i]=view.getInt16(data[0]+i*2,true);
 return pcm;
}
export async function decodeAudioToPCM(file) {
  const arrayBuffer = await file.arrayBuffer()
  if (isRawPCM(file)) return decodeRawPCM16LE(arrayBuffer)
  const originalPCM=decodePCM16WAV(arrayBuffer)
  if(originalPCM)return originalPCM
  const AudioCtx = window.AudioContext || window.webkitAudioContext
  const audioCtx = new AudioCtx()
  try {
    let audioBuffer
    try {
      audioBuffer = await audioCtx.decodeAudioData(arrayBuffer.slice(0))
    } catch {
      // Browsers report decoder failures in English; expose a localized code.
      throw Object.assign(new Error('无法读取该文件，请选择有效的 WAV、MP3、M4A、FLAC、OGG 或 WebM 音频。'), { code: 'audio_decode' })
    }
    const sampleRate = 16000
    const offlineCtx = new OfflineAudioContext(1, Math.ceil(audioBuffer.duration * sampleRate), sampleRate)
    const source = offlineCtx.createBufferSource()
    source.buffer = audioBuffer
    source.connect(offlineCtx.destination)
    source.start(0)
    const rendered = await offlineCtx.startRendering()
    const floatData = rendered.getChannelData(0)
    const pcm = new Int16Array(floatData.length)
    for (let i = 0; i < floatData.length; i++) {
      const s = Math.max(-1, Math.min(1, floatData[i]))
      pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff
    }
    return pcm
  } finally {
    await audioCtx.close()
  }
}

export function micFloatToInt16(input) {
  const output = new Int16Array(input.length)
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]))
    output[i] = s < 0 ? s * 0x8000 : s * 0x7fff
  }
  return output
}

export async function audioFileToWav(file) {
 const pcm = await decodeAudioToPCM(file);
 return {file:new File([encodeWav16kMono(pcm)],file.name.replace(/\.[^.]+$/,'')+'-16k.wav',{type:'audio/wav'}),durationMs:Math.round(pcm.length/16)};
}
