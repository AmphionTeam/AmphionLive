# Demo workspaces

Starter projects for the voice demo's workspaces. Each folder is copied into a live workspace, and the user
changes it by voice however they like; nothing here fixes what the demo has to be. [workspaces.json](workspaces.json)
lists them in the order the web app shows them, with their display names.

| Folder | Shown as | Starts as | Good for |
|---|---|---|---|
| [drwuz](drwuz/) | drwuz.com | A copy of drwuz.com, with a `navigate` tool for the agent | Navigating and asking about a site by voice |
| [fourhz](fourhz/) | fourhz.ai | A copy of the fourhz.ai web app, served at the preview's root; one of the three built into the local web client. The voice model opens, reads and searches 32 pages: products, pricing, and the API docs of every product and mode (from `docs/content.json`) | Navigating and asking about a product site by voice |
| [amphionteam](amphionteam/) | AmphionTeam GitHub | A GitHub-styled copy of github.com/AmphionTeam built by `demos/build-github-org.py` | Navigating an organization's projects by voice |
| [todo-list](todo-list/) | To-do List | A to-do app whose items are in `todos.json` | Adding app features, editing data |
| [robot-yard](robot-yard/) | Robot Yard | A chase on a grid: the voice model steers the robot away from the guards through the game's own tools (`tools.json`) | Controlling a game by voice, no delegation |
| [solar-system](solar-system/) | Solar System | A canvas animation of the planets | Changing an animation |
| [blank](blank/) | Blank project | An empty page with a stylesheet and a script | Building something from scratch; a page that writes a `tools.json` (its README says how) is played by voice on the same call |
| [sorting](sorting/) | Sorting Visualizer | A step-by-step sorting visualizer | Learning, asking about pasted code |
| [star-catcher](star-catcher/) | Star Catcher | A small arcade game | Game rules, feel and visuals |

Every starter follows the same rules, so the coding agent and the preview pane can treat them alike:

- Plain HTML, CSS and JavaScript. No build step, no packages, no CDN or other network access.
- The entry point is `index.html`, with `style.css` and `script.js` beside it (`sorting` has `algorithms.js` too).
- Settings a user is likely to ask about (speeds, colours, sizes, counts) sit in a `CONFIG` object at the top of
  `script.js`.
- Data the coding agent should see lives in workspace files, not in browser storage: the to-do list keeps its
  items in `todos.json` and saves them back through the demo server (`PUT` of a top-level `.json` file).
- Visible text is Chinese (drwuz is the real bilingual site). Code and comments are English.
- Each folder has a short README that says where things are, for the agent as much as for people.

To add a starter, add its folder and an entry in `workspaces.json`; the folder name is the workspace name. An
entry's `titles` and `about` (`what` it is, what to `interact` with) are `{"en": …, "zh-CN": …}` objects: the web
app shows them in the interface language, on the workspace's card and above its preview. An entry may also have
`voice`: lines the web app adds to the voice model's system prompt (as memories) on calls to
that workspace. drwuz uses them so the voice model hands "go to the news page" to the computer instead of saying
it cannot open a browser.
