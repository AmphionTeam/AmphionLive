# Star catcher

A small arcade game. Stars fall from the night sky; move the basket with the mouse, a finger or the arrow keys
to catch them. Each catch scores a point and makes the stars a little faster; missing three ends the game.
Click or press Space to start.

- `script.js`:
  - `CONFIG` at the top: basket size and speed, star speed and how fast it rises, how often stars appear, lives,
    and colours.
  - Game state (`state`, `score`, `lives`, `stars`, `sparks`), then `reset`, `spawnStar`, `update` (movement,
    catches, misses) and the `draw*` functions, then input and the loop `frame`.
  - The best score is kept in `localStorage`.
- `style.css`: page background and the score bar.
- `index.html`: the score bar and the canvas.
