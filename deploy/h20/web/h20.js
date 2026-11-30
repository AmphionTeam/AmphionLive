/*
 * The online service's layer over the shared browser client (H20, livecode.amphiondev.com). index.html loads it just
 * before app.js (build-web.mjs adds the tag), and it plugs in what only the online service has:
 *   - workspaces that belong to each account: POST /demo/session gives a bearer for the files ("manage") and a
 *     ticket per preview; previews are /demo-preview/<ticket>/<page> on this origin (workspace_service.py, :18869)
 *   - the demo a server-agent call works in (session.start demo_workspace; the gateway gives the agent the account's
 *     copy of that demo), and where that copy is on the agent's side, for the voice model's delegated tasks
 *   - the admin pages' own icons
 * Everything else is the shared client from main (harness/hosts/web).
 */
import {configureWorkspaces} from './workspace-preview.js';
import {registerIcons} from './ui-icons.js';
import ICONS from './h20-icons.js';

registerIcons(ICONS);

let session; // {manage, previews: {name: ticket}, expires}
let pending;
// app.js runs right after this module; by the time anything below asks for it, it has been evaluated.
const app = () => import('./app.js');

async function credentials() {
  if (session?.expires > Date.now() / 1000 + 60) return session;
  pending ??= app().then(({auth}) => {
    if (!auth.signedIn) throw new Error('signed out');
    return auth.api('POST', '/demo/session', {});
  }).then(data => (session = data)).finally(() => {
    pending = undefined;
  });
  return pending;
}

configureWorkspaces({
  account: true,
  async prepare() {
    session = undefined;
    await credentials();
  },
  async request(url, options = {}) {
    const {manage} = await credentials();
    return fetch(url, {...options, headers: {...options.headers, Authorization: `Bearer ${manage}`}});
  },
  previewUrl(workspace, page) {
    const ticket = session?.previews?.[workspace.name] ?? '';
    return `${location.origin}/demo-preview/${encodeURIComponent(ticket)}/${String(page ?? '').replace(/^\/+/, '')}`;
  },
});

// As the live client words it (the server agent's projects are under /workspace/amphion-demo-workspaces).
function workspaceHint(name) {
  return 'The selected project is /workspace/amphion-demo-workspaces/' + name
    + '. Start every delegated task with that full folder path. Read and edit files there. To show a page, write '
    + 'a JSON object with page (relative URL) and seq (current timestamp) to .navigate.json in that project.';
}

app().then(({onSessionStart}) => onSessionStart(plan => {
  const name = plan.target.kind === 'demo' ? plan.target.workspace?.name : undefined;
  if (!name || plan.computer?.kind !== 'server') return {};
  return {extras: {demo_workspace: name}, memories: [workspaceHint(name)]};
}));
