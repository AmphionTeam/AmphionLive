# Robot Yard

A grid puzzle the voice assistant plays by calling tools: a robot on a 9×7 board (columns A–I, rows 1–7) and five
challenges, each teaching one move: reach the flag, collect three stars, push the red box onto its pad, put two
boxes away, and get the key, open the door and reach the flag. You can also play it with the arrow keys.

- `tools.json`: the tools the web app offers the voice model for this workspace (`session_tools`): `move_robot`,
  `go_to`, `look`, `restart_level` and `choose_level`, with their descriptions and parameters.
- `script.js`:
  - `CONFIG` at the top: animation speed and board size.
  - `LEVELS`: one entry per challenge, with its title and goal in Chinese and English, how it is won (`flag`,
    `stars` or `boxes`) and its map. Legend: `.` floor, `#` wall, `@` robot, `F` flag, `*` star, `r` red box,
    `u` blue box, `x` red pad, `o` blue pad, `k` key, `D` door. Add a level by adding an entry, and raise the
    `choose_level` maximum in `tools.json`.
  - The rules (`step`: walls, pushing boxes, picking up stars and the key, opening the door), then one function
    per tool, and `TOOLS`, which maps tool names to them.
  - Tool calls arrive from the web app as `postMessage({type: 'amphion.tool', id, name, arguments})` and are
    answered with `{type: 'amphion.tool.result', id, result}`; `result` is the JSON the voice model reads.
- `style.css`: the board, the pieces and the completion banner.
- `index.html`: the header with the challenge, the board and the status line.

Results are short and factual (where the robot is, what it pushed or picked up, what stopped it, what is left),
so the voice model can say what happened in a sentence.
