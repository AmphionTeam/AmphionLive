import {cp, mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const [directory, option, ...extra] = process.argv.slice(2);
const usage = 'Usage: node scripts/stage-fourhz-web.mjs <new-output-directory> [--three-minute-trial]';
if (directory === '--help' && option === undefined) {
  console.log(usage + '\nCalls are unlimited by default. Use --three-minute-trial to enable the demo countdown.');
  process.exit(0);
}
if (!directory || directory.startsWith('--') || (option !== undefined && option !== '--three-minute-trial') || extra.length) {
  throw new Error(usage);
}
const source = fileURLToPath(new URL('../harness/hosts/web/', import.meta.url));
const output = resolve(directory);
await mkdir(output);
for (const entry of await readdir(source, {withFileTypes: true})) {
  if (entry.isDirectory() && ['fonts', 'greetings', 'icons', 'info-assets', 'locales', 'scenes'].includes(entry.name)
      || entry.isFile() && /\.(?:css|js|webmanifest)$/.test(entry.name) && !/^(?:api-guide|device)/.test(entry.name)) {
    await cp(join(source, entry.name), join(output, entry.name), {recursive: entry.isDirectory()});
  }
}
// The FourHz workspace proxy appends this overlay to Robot Yard’s stylesheet.
await cp(fileURLToPath(new URL('./fourhz/scene-game.css', import.meta.url)), join(output, 'scene-game.css'));
const html = await readFile(join(source, 'index.html'), 'utf8');
const trial = option === '--three-minute-trial' ? ' data-three-minute-trial' : '';
await writeFile(join(output, 'index.html'), html.replace('<html lang="en">',
  `<html lang="en" data-fourhz-public data-home-scene-picker data-auto-hide-conversation${trial}>`));
