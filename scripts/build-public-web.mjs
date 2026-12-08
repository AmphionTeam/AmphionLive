// Package the browser's module graph into one versioned file for public deployments.
// Run against the exact staged release so unrelated local edits cannot enter a release.
import {build} from 'esbuild';
import {createHash} from 'node:crypto';
import {readFile, writeFile} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {fileURLToPath} from 'node:url';

export async function buildUserApp(directory) {
  const root = resolve(directory);
  const index = join(root, 'index.html');
  const html = await readFile(index, 'utf8');
  if (!/<script type="module" src="(?:app\.js|app\.[a-f0-9]{16}\.js)"><\/script>/.test(html))
    throw new Error('Expected the user app module entry in index.html');
  const result = await build({entryPoints: [join(root, 'app.js')], bundle: true,
    format: 'esm', platform: 'browser', target: 'es2022', minify: true,
    write: false, metafile: true});
  const code = result.outputFiles[0].contents;
  const name = `app.${createHash('sha256').update(code).digest('hex').slice(0, 16)}.js`;
  // Publish the asset first, then change the entry. Old assets remain valid for open tabs.
  await writeFile(join(root, name), code);
  await writeFile(index, html.replace(/<script type="module" src="(?:app\.js|app\.[a-f0-9]{16}\.js)"><\/script>/,
    `<script type="module" src="${name}"></script>`));
  return {file: name, modules: Object.keys(result.metafile.inputs).length, bytes: code.length};
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  console.log(JSON.stringify(await buildUserApp(process.argv[2] || 'harness/hosts/public-web')));
