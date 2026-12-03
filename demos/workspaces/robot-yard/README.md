# Robot Yard

A chase on a grid that the voice assistant plays by calling tools: a robot on a 9×7 board (columns A–I, rows 1–7),
red guards that come one cell closer every third step of the robot (a quick guard every other step), and five
challenges: reach the flag, collect three stars, take the key and open the door, outrun a quick guard, and slip past
two guards. If a guard reaches the robot, or the robot walks into one, the challenge is lost. You can also play it with
the arrow keys. The page follows the app's language (`?lang=en|zh` from the preview).

- `tools.json`: the tools the web app offers the voice model for this workspace (`session_tools`): `move_robot`,
  `go_to`, `look`, `restart_level` and `choose_level`, with their descriptions and parameters.
- `script.js`:
  - `CONFIG` at the top: animation speed and board size.
  - `LEVELS`: one entry per challenge, with its title and goal in Chinese and English, how it is won (`flag` or
    `stars`) and its map. Legend: `.` floor, `#` wall, `@` robot, `F` flag, `*` star, `k` key, `D` door, `g` a guard
    that moves every third step, `G` a quick one that moves every other step. Add a level by adding an entry, and raise the
    `choose_level` maximum in `tools.json`.
  - The rules: `step` (walls, the door, picking up stars and the key), `guardsMove` (each guard's shortest path
    towards the robot, around walls, the locked door and the other guards), then one function per tool, and `TOOLS`,
    which maps tool names to them.
  - Tool calls arrive from the web app as `postMessage({type: 'amphion.tool', id, name, arguments})` and are
    answered with `{type: 'amphion.tool.result', id, result}`; `result` is the JSON the voice model reads.
- `style.css`: the board, the robot, the guards and the banner (done, or caught).
- `index.html`: the header with the challenge, the board and the status line.

Results are short and factual (where the robot is, what it picked up, what stopped it, where the guards are and how
close the nearest one is, whether it was caught), so the voice model can say what happened in a sentence.
