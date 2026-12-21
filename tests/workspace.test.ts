// The harness layout: every workspace package is built by the root project, and its TypeScript project references
// follow its workspace dependencies, so `tsc -b` builds packages in dependency order.
import {execFileSync} from 'node:child_process';
import {existsSync, lstatSync, readdirSync, readFileSync} from 'node:fs';
import {join, relative, resolve} from 'node:path';
import {describe, expect, it} from 'vitest';

const ROOT = resolve(__dirname, '..');
const json = (path: string) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));

const packageDirs = ['harness', 'harness/hosts', 'harness/provider'].flatMap(parent =>
  readdirSync(join(ROOT, parent), {withFileTypes: true})
    .filter(entry => entry.isDirectory() && existsSync(join(ROOT, parent, entry.name, 'package.json')))
    .map(entry => `${parent}/${entry.name}`)
);
const typescript = packageDirs.filter(dir => existsSync(join(ROOT, dir, 'tsconfig.json')));
const byName = new Map(packageDirs.map(dir => [json(`${dir}/package.json`).name as string, dir]));

/** A package's project references, across its tsconfig files, as repository paths. */
function references(dir: string): Set<string> {
  const found = new Set<string>();
  for (const file of readdirSync(join(ROOT, dir)).filter(name => /^tsconfig.*\.json$/.test(name))) {
    for (const ref of json(`${dir}/${file}`).references ?? []) {
      const target = relative(ROOT, resolve(ROOT, dir, ref.path));
      if (!target.startsWith(dir)) found.add(target.replace(/\/tsconfig[^/]*\.json$/, ''));
    }
  }
  return found;
}

it('names every package @amphionlive/*', () => {
  expect([...byName.keys()].filter(name => !name.startsWith('@amphionlive/'))).toEqual([]);
});

it('builds every TypeScript package from the root project', () => {
  const root = (json('tsconfig.json').references as Array<{path: string}>).map(ref => ref.path).sort();
  expect(root).toEqual([...typescript].sort());
});

describe.each(typescript)('%s', dir => {
  it('references the workspace packages it depends on, and only those', () => {
    const manifest = json(`${dir}/package.json`);
    const deps = Object.keys({...manifest.dependencies, ...manifest.devDependencies})
      .filter(name => name.startsWith('@amphionlive/'))
      .map(name => byName.get(name));
    expect(deps).not.toContain(undefined);
    expect([...references(dir)].sort()).toEqual((deps as string[]).sort());
  });

  it('extends the shared compiler options', () => {
    const base = relative(join(ROOT, dir), join(ROOT, 'config/tsconfig.base.json'));
    const configs = readdirSync(join(ROOT, dir)).filter(name => /^tsconfig\..+\.json$|^tsconfig\.json$/.test(name));
    const extended = configs.map(name => json(`${dir}/${name}`).extends).filter(Boolean);
    expect(extended.length).toBeGreaterThan(0);
    for (const value of extended) expect(resolve(ROOT, dir, value)).toBe(resolve(ROOT, dir, base));
  });
});

it('contains no outdated legacy hosted domains anywhere in tracked files', () => {
  const legacyHost = new RegExp(
    `(?:${['amphion', 'dev'].join('')}|live\\.${['amphion', '\\.dev'].join('')})`,
    'i'
  );
  const bareDomain = new RegExp(['amphion', '\\.dev'].join(''), 'i');
  const bareDomainAllowlist = new Set(['demos/workspaces/amphionteam/index.html']);
  const files = execFileSync('git', ['ls-files', '-z'], {cwd: ROOT})
    .toString('utf8')
    .split('\0')
    .filter(Boolean);
  const hits: string[] = [];
  for (const file of files) {
    const full = join(ROOT, file);
    if (!lstatSync(full).isFile()) continue;
    const raw = readFileSync(full);
    if (raw.includes(0)) continue;
    const text = raw.toString('utf8');
    if (legacyHost.test(text) || (!bareDomainAllowlist.has(file) && bareDomain.test(text))) {
      hits.push(file);
    }
  }
  expect(hits).toEqual([]);
});
