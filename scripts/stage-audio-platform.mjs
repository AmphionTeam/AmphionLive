import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {chmod, copyFile, mkdir, readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));
const requestedPlatform = readArgument('--platform') ?? process.platform;
const requestedArch = readArgument('--arch') ?? process.arch;
const shouldBuild = process.argv.includes('--build');
const target = `${requestedPlatform}-${requestedArch}`;
const executable =
  requestedPlatform === 'win32' ? 'amphionlive-voice.exe' : 'amphionlive-voice';
const packageRoot = join(
  repositoryRoot,
  'harness',
  'audio-io',
  'npm',
  target,
);
const source = join(
  repositoryRoot,
  'harness',
  'audio-io',
  'crate',
  'target',
  'release',
  executable,
);

assert.equal(
  target,
  `${process.platform}-${process.arch}`,
  `Platform packages must be staged on their target host; requested ${target}, running ${process.platform}-${process.arch}`,
);

const manifest = JSON.parse(
  await readFile(join(packageRoot, 'package.json'), 'utf8'),
);
assert.deepEqual(manifest.os, [requestedPlatform]);
assert.deepEqual(manifest.cpu, [requestedArch]);
assert.equal(manifest.binary, `bin/${executable}`);

if (shouldBuild) {
  const env = {...process.env};
  if (process.platform === 'linux' && existsSync('/usr/bin/pkg-config')) {
    env.PKG_CONFIG = '/usr/bin/pkg-config';
  }
  if (process.platform === 'win32') {
    // Link the C runtime in, so the sidecar runs where the VC++ redistributable is not installed.
    env.RUSTFLAGS = `${env.RUSTFLAGS ?? ''} -C target-feature=+crt-static`.trim();
    env.CMAKE_TOOLCHAIN_FILE_x86_64_pc_windows_msvc = join(
      repositoryRoot,
      'harness/audio-io/crate/windows-static-crt.cmake',
    );
  }
  const userCargo = join(homedir(), '.cargo', 'bin', process.platform === 'win32' ? 'cargo.exe' : 'cargo');
  const cargo = existsSync(userCargo) ? userCargo : 'cargo';
  const result = spawnSync(
    cargo,
    [
      'build',
      '--release',
      '--locked',
      '--manifest-path',
      join(repositoryRoot, 'harness/audio-io/crate/Cargo.toml'),
    ],
    {env, stdio: 'inherit'},
  );
  assert.equal(
    result.status,
    0,
    `Could not build the release audio sidecar: ${result.error?.message ?? `exit ${result.status}`}`,
  );
}

assert.ok(
  existsSync(source),
  `Missing ${source}; run "pnpm audio:package" first`,
);
const destination = join(packageRoot, manifest.binary);
await mkdir(join(packageRoot, 'bin'), {recursive: true});
await copyFile(source, destination);
if (process.platform !== 'win32') await chmod(destination, 0o755);
console.log(`Staged ${manifest.name} from ${source}`);

function readArgument(name) {
  const index = process.argv.indexOf(name);
  if (index === -1) return undefined;
  assert.ok(process.argv[index + 1], `${name} requires a value`);
  return process.argv[index + 1];
}
