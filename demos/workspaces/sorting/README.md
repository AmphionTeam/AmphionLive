# Sorting

Watch sorting algorithms work on a row of bars, one comparison and swap at a time. Pick an algorithm, the
number of bars and the speed, then start the animation.

- `algorithms.js`: the algorithms, the part worth reading. Each is a generator that sorts the array in place and
  `yield`s a step before every comparison and after every swap, so the page can animate it. `ALGORITHMS` at the
  bottom lists them by key with their display names; add a new one there and it appears in the menu.
- `script.js`: `CONFIG` (bar count, speed, colours), then the page: making and drawing bars, stepping through an
  algorithm, and the buttons.
- `style.css`: the layout, the bars, and the colours for comparing, swapping and sorted bars.
- `index.html`: the controls, the counters and the bar area.

Step format used between the two files:

```js
{type: 'compare', i, j} // a[i] and a[j] are being compared
{type: 'swap', i, j}    // a[i] and a[j] were just swapped
{type: 'sorted', i}     // a[i] is in its final place
```
