#!/usr/bin/env node
/** Register this plugin using the official Codex plugin commands. */
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
let root = dirname(fileURLToPath(import.meta.url));
while (!existsSync(join(root, 'package.json'))) {
  const parent = dirname(root);
  if (root === parent) throw new Error('Cannot locate the AmphionLive package');
  root = parent;
}
// The published package is the plugin itself; a checkout keeps it in plugin/.
const plugin = existsSync(join(root, '.codex-plugin', 'plugin.json')) ? root : join(root, 'plugin');
function codex(args: string[]): void {
  const result = spawnSync('codex', args, {stdio: 'inherit'});
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Codex plugin command failed (${result.status})`);
}
const action = process.argv[2];
if (action === 'doctor') {
  const result = spawnSync(process.execPath, [join(root, 'doctor.mjs'), ...process.argv.slice(3)], {
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} else if (action === 'install') {
  codex(['plugin', 'marketplace', 'add', plugin]);
  codex(['plugin', 'add', 'amphionlive-codex@amphionlive']);
  console.log(
    'AmphionLive installed. Run amphionlive-codex doctor --test to check your setup and see the next step.'
  );
} else if (action === 'uninstall') codex(['plugin', 'remove', 'amphionlive-codex@amphionlive']);
else {
  console.error('Use amphionlive-codex install, doctor [--test], or uninstall.');
  process.exitCode = 1;
}
