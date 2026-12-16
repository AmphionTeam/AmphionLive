// Regenerate the two bundled cues after changing the web call sound.
// Optional maintainer tool only. Requires playwright-core and a local Chrome.
// No microphone, output device or live website participates in the render.
const {chromium} = require('playwright-core');
const {readFile, writeFile} = require('node:fs/promises');
const {join} = require('node:path');

async function render() {
  const source = await readFile(join(__dirname, '../../web/sounds.js'), 'utf8');
  const browser = await chromium.launch({channel: 'chrome', headless: true});
  try {
    const page = await browser.newPage();
    for (const kind of ['start', 'end']) {
      const pcm16 = await page.evaluate(async ({source, kind}) => {
        const {playCallSound} = await import(URL.createObjectURL(new Blob([source], {type: 'text/javascript'})));
        // A stable impulse response keeps the room identical on both cues.
        let seed = 181;
        Math.random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
        const ctx = new OfflineAudioContext(2, 48000, 24000);
        playCallSound(ctx, kind);
        const data = await ctx.startRendering();
        const [left, right] = [data.getChannelData(0), data.getChannelData(1)];
        return Array.from(left, (l, i) => Math.round((l + right[i]) * 16383));
      }, {source, kind});
      const output = Buffer.alloc(44 + pcm16.length * 2);
      output.write('RIFF'); output.writeUInt32LE(output.length - 8, 4); output.write('WAVEfmt ', 8);
      output.writeUInt32LE(16, 16); output.writeUInt16LE(1, 20); output.writeUInt16LE(1, 22);
      output.writeUInt32LE(24000, 24); output.writeUInt32LE(48000, 28);
      output.writeUInt16LE(2, 32); output.writeUInt16LE(16, 34); output.write('data', 36);
      output.writeUInt32LE(output.length - 44, 40);
      pcm16.forEach((value, i) => output.writeInt16LE(value, 44 + i * 2));
      if (!pcm16.some(value => Math.abs(value) > 500)) throw new Error('Silent cue');
      await writeFile(join(__dirname, '../Resources/voice-' + kind + '.wav'), output);
    }
  } finally {
    await browser.close();
  }
}
render().catch(error => { console.error(error); process.exitCode = 1; });
