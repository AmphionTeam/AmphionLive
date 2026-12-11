// Fails when loading the built Pi extension pulls in modules that should
// wait until the first `/live start`. Runs against dist/, which is what Pi loads.
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

const deferredPackages = [
  '@amphionlive/audio-io',
  '@amphionlive/core',
  '@amphionlive/provider-amphionlive1',
  '@amphionlive/provider-codex',
  '@amphionlive/provider-realtime',
  '@amphionlive/recording',
  'typebox',
];

const requested = new Set();
registerHooks({
  resolve(specifier, context, nextResolve) {
    requested.add(specifier);
    return nextResolve(specifier, context);
  },
});

const packageName = specifier =>
  specifier.startsWith('@')
    ? specifier.split('/').slice(0, 2).join('/')
    : specifier.split('/')[0];

const extension = await import('../harness/hosts/pi/dist/index.js');

// Register with a stand-in Pi API so registration-time imports count too.
// Every property is a callable that returns another stand-in, so nested
// calls such as `pi.events.on(...)` work without mirroring the Pi API.
const standIn = () =>
  new Proxy(() => {}, {get: () => standIn(), apply: () => standIn()});
extension.default(standIn());

// Importing the Codex adapter cannot start a native process or load audio/frontends.
await import('../harness/hosts/codex-cli/dist/src/index.js');

// Guard against the hook silently not running.
assert.ok(
  requested.has('@earendil-works/pi-tui'),
  'resolve hook saw no imports; the check is not measuring anything',
);

// Pure helpers share recording and export logic without loading package indexes.
const allowedSpecifiers = new Set([
  '@amphionlive/recording/delegation-tracker',
  '@amphionlive/recording/live-recording',
  '@amphionlive/recording/voice-log',
  '@amphionlive/recording/export-format',
  '@amphionlive/core/task-reporter',
  '@amphionlive/core/cloud-notices',
  '@amphionlive/core/user-input',
  '@amphionlive/core/host-support',
  '@amphionlive/core/voice-delegation',
  '@amphionlive/core/codex-auth',
  '@amphionlive/core/locale',
  '@amphionlive/core/local-config',
  '@amphionlive/provider-realtime/config',
  '@amphionlive/provider-amphionlive1/contract',
]);

const loaded = deferredPackages.filter(name =>
  [...requested].some(
    specifier => packageName(specifier) === name && !allowedSpecifiers.has(specifier),
  ),
);
assert.deepEqual(
  loaded,
  [],
  `Pi extension startup loaded deferred packages: ${loaded.join(', ')}`,
);

console.log(
  `startup import check passed (${requested.size} specifiers, none deferred)`,
);
