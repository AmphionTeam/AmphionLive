# Solar system

The planets orbiting the sun on a full-window canvas. Hover over a planet to see its name and year length;
press Space to pause.

- `script.js`:
  - `CONFIG` at the top: speed, orbit lines, labels, trails, stars, sun size and colours.
  - `PLANETS` below it: one entry per planet (name, size, distance, period in Earth years, colour, optional
    `ring` and `moons`). Add, remove or edit entries here; drawing reads everything from this list.
  - The rest: `resize` and `makeStars` (background), `positionOf` (orbit maths), `draw*` functions (one per
    layer), the hover tooltip, and the animation loop `frame`.
- `style.css`: the canvas, the title overlay and the tooltip.
- `index.html`: the canvas and the overlay text.

Sizes and distances are in pixels before scaling; the whole system is scaled to fit the window.
