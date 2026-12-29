class Frames extends AudioWorkletProcessor {
  constructor() {
    super();
    this.pack = new Int16Array(1280);
    this.n = 0;
  }
  process(inputs) {
    const data = inputs[0]?.[0];
    if (data)
      for (const x of data) {
        this.pack[this.n++] = Math.max(-32768, Math.min(32767, Math.round(x * 32768)));
        if (this.n === 1280) {
          this.port.postMessage(this.pack.buffer, [this.pack.buffer]);
          this.pack = new Int16Array(1280);
          this.n = 0;
        }
      }
    return true;
  }
}
registerProcessor('frames', Frames);
