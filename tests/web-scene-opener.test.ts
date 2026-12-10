// harness/hosts/web/app.js, sceneOpener: the line the model reads when a call switches to a site or a game, so it greets
// the user there. Delegation on attaches the agent on this computer (pageToolsOnly false) since 18a2bb9, and the Four
// Hertz switch went silent (H20 rec 20261204-233412): the opener goes by the scene, not by the agent.
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {expect, it} from 'vitest';

const app = readFileSync(new URL('../harness/hosts/web/app.js', import.meta.url), 'utf8');
const slice = (from: string, to: string) => app.slice(app.indexOf(from), app.indexOf(to, app.indexOf(from)));
const context: Record<string, any> = {spokenTitle: (w: any) => w.title};
runInNewContext(`${slice('function sceneOpener(', '/** The switch itself')}\nthis.sceneOpener = sceneOpener;`, context);

const site = {title: 'Four Hertz, fourhz.ai', pages: ['/'], game: false};
const plan = (workspace: any, extra = {}) => ({target: {workspace}, promptLanguage: 'en', ...extra});

it('greets in a site with or without an agent attached', () => {
  for (const pageToolsOnly of [true, false])
    expect(context.sceneOpener(plan(site, {pageToolsOnly}))).toMatch(/^\(The call moved to Four Hertz, fourhz\.ai, a website/);
  expect(context.sceneOpener(plan(site, {promptLanguage: 'zh'}))).toMatch(/^（通话切换到了 Four Hertz/);
});

it('says what a game offers, and stays quiet in a build scene or on a store line', () => {
  const game = {title: 'Voice Cloning', pages: [], game: true, interact: 'ask for a voice'};
  expect(context.sceneOpener(plan(game))).toContain('what they can do there: ask for a voice');
  expect(context.sceneOpener(plan({title: 'Blank project', pages: [], game: false, kind: 'build'}))).toBe('');
  expect(context.sceneOpener(plan(site, {service: {name: 'Harbor Burgers'}}))).toBe('');
});

it('uses no model opener when a call enters About', () => {
  expect(context.sceneOpener(plan(undefined, {target: {help: true}}))).toBe('');
});
