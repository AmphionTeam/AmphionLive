# Demo workspaces

Starter projects for the voice demo's workspaces. Each folder is copied into a live workspace, and the user
changes it by voice however they like; nothing here fixes what the demo has to be. [workspaces.json](workspaces.json)
lists them in the order the web app shows them, with their display names.

| Folder | Shown as | Starts as | Good for |
|---|---|---|---|
| [todo-list](todo-list/) | 待办清单 | A to-do app whose items are in `todos.json` | Adding app features, editing data |
| [homepage](homepage/) | 个人主页 | A personal homepage | Restyling, building from a pasted image |
| [solar-system](solar-system/) | 太阳系 | A canvas animation of the planets | Changing an animation |
| [blank](blank/) | 空白项目 | An empty page with a stylesheet and a script | Building something from scratch |
| [sorting](sorting/) | 排序可视化 | A step-by-step sorting visualizer | Learning, asking about pasted code |
| [star-catcher](star-catcher/) | 接星星 | A small arcade game | Game rules, feel and visuals |

Every starter follows the same rules, so the coding agent and the preview pane can treat them alike:

- Plain HTML, CSS and JavaScript. No build step, no packages, no CDN or other network access.
- The entry point is `index.html`, with `style.css` and `script.js` beside it (`sorting` has `algorithms.js` too).
- Settings a user is likely to ask about (speeds, colours, sizes, counts) sit in a `CONFIG` object at the top of
  `script.js`.
- Data the coding agent should see lives in workspace files, not in browser storage: the to-do list keeps its
  items in `todos.json` and saves them back through the demo server (`PUT` of a top-level `.json` file).
- Visible text is Chinese. Code and comments are English.
- Each folder has a short README that says where things are, for the agent as much as for people.

To add a starter, add its folder and an entry in `workspaces.json`; the folder name is the workspace name.
