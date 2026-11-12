// Fails when loading the built Pi extension pulls in modules that should
// wait until the first `/live start`. Runs against dist/, which is what Pi loads.
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

const deferredPackages = [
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


// Register with a stand-in Pi API so registration-time imports count too.
// Every property is a callable that returns another stand-in, so nested
// calls such as `pi.events.on(...)` work without mirroring the Pi API.
const standIn = () =>
  new Proxy(() => {}, {get: () => standIn(), apply: () => standIn()});
extension.default(standIn());

// Guard against the hook silently not running.
assert.ok(
  requested.has('@earendil-works/pi-tui'),
  'resolve hook saw no imports; the check is not measuring anything',
);

const loaded = deferredPackages.filter(name =>
);
assert.deepEqual(
  loaded,
  [],
  `Pi extension startup loaded deferred packages: ${loaded.join(', ')}`,
);

console.log(
  `startup import check passed (${requested.size} specifiers, none deferred)`,
);
