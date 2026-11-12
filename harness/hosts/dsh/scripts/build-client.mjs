/**
 * Builds the browser half: bundles src/client into one CJS closure wrapped in
 * the dsh ModuleLoader contract (window.__ModuleLoader__.load({id, factory})).
 * Platform modules (react, cordis) stay external and resolve through the
 * shell's module table at load time.
 */
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildSync} from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outFile = join(root, 'lib', 'client.js');

const result = buildSync({
  entryPoints: [join(root, 'src', 'client', 'index.ts')],
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  external: [
    'react',
    'react/jsx-runtime',
    'react-dom',
    'react-dom/client',
    '@deepseek-ai/cordis',
    '@deepseek-ai/dsh-client-ui-slots',
    '@deepseek-ai/dsh-client-ui-primitives',
    '@deepseek-ai/dsh-client-ui-dockkit',
    '@amphionlive/core',
  ],
  write: false,
  logLevel: 'warning',
});

mkdirSync(dirname(outFile), {recursive: true});
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
writeFileSync(
  outFile,
  `// GENERATED FILE — do not edit by hand.\n` +
    `// Source: src/client/ — rebuild with: node scripts/build-client.mjs\n` +
    `window.__ModuleLoader__.load({\n` +
    `\tid: ${JSON.stringify(pkg.name)},\n` +
    `\tfactory: (require) => {\n` +
    `\t\tvar module = { exports: {} };\n` +
    `\t\tvar exports = module.exports;\n\n` +
    result.outputFiles[0].text
      .split('\n')
      .map(line => `\t\t${line}`)
      .join('\n') +
    `\n\t\treturn module.exports;\n\t},\n});\n`
);
console.log(`wrote ${outFile}`);
