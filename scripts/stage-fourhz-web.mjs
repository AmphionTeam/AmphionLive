import {cp, mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

if (process.argv.length !== 3) throw new Error('Usage: node scripts/stage-fourhz-web.mjs <new-output-directory>');
const source = fileURLToPath(new URL('../harness/hosts/web/', import.meta.url));
const output = resolve(process.argv[2]);
await mkdir(output);
for (const entry of await readdir(source, {withFileTypes: true})) {
  if (entry.isDirectory() && ['fonts', 'icons', 'info-assets', 'locales', 'scenes'].includes(entry.name)
      || entry.isFile() && /\.(?:css|js|webmanifest)$/.test(entry.name) && !/^(?:api-guide|device)/.test(entry.name)) {
    await cp(join(source, entry.name), join(output, entry.name), {recursive: entry.isDirectory()});
  }
}
// The FourHz workspace proxy appends this overlay to Robot Yard’s stylesheet.
await cp(fileURLToPath(new URL('./fourhz/scene-game.css', import.meta.url)), join(output, 'scene-game.css'));
const html = await readFile(join(source, 'index.html'), 'utf8');
await writeFile(join(output, 'index.html'), html.replace('<html lang="en">', '<html lang="en" data-fourhz-public data-home-scene-picker data-auto-hide-conversation data-scene-tips>'));
