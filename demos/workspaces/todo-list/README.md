# To-do list

A small to-do app: add items, tick them off, filter to all, unfinished, or completed items, and clear finished ones.

The items are in `todos.json`, a list of `{id, text, done}`. The page reads that file when it loads and writes the
whole list back after every change, so the list on screen and the file are the same: read the file to see what is
on the list, and edit it to change the list (the page reloads with it). Saving needs the demo server, which accepts
the page's `PUT todos.json`; opened any other way, the page shows the file but keeps changes only until reload.

- `todos.json`: the items.
- `script.js`:
  - `CONFIG` at the top: the data file's name.
  - `todos` and `filter`, then `load`/`save`, the actions (`add`, `toggle`, `remove`, `clearDone`) and `render`,
    which redraws the list from `todos` after every change.
- `style.css`: the card, the input row, list items and filter buttons.
- `index.html`: the input form, the list and the footer with the filters.

To add a field to items (a due date, a tag, a priority), add it in `add`, show it in `render`, and add it to the
items in `todos.json` if they should have it too; items without it still load.
