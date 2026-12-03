# Blank

**Fast delivery: the user is waiting on a voice call. Build it quickly, write the files and answer. No testing:
no browser runs, no test scripts, no checks beyond making sure `tools.json` parses.**

**Voice control comes from the call: the assistant hears the user and calls the tools in `tools.json` (see Voice
control). The page never listens itself: no microphone, no speech recognition, no "tap to speak" button.**

An empty page to build anything on.

- `index.html`: the page. Put content inside `<main id="app">`. Its text follows the app's language: English, or the
  `data-zh` text when the preview opens it with `?lang=zh`.
- `style.css`: colours, fonts and spacing as variables on `:root`, plus a centred layout.
- `script.js`: empty apart from a handle on `#app`.

Replace any of it freely; nothing else depends on these files.

## Building on a call

The user is usually waiting on a voice call while you build, and the preview reloads by itself when a file
changes. Write the files, then answer. Do not test the features: no browser automation, no scripts that load or
click through the page, no test runs. At most, check that `tools.json` parses.

## Voice control

To let the voice assistant use or play what you build (a game, a tool), give the page tools: they are the only way
the user's voice reaches the page. The app reads them within a second or two of being written, and a call that is on
takes them without hanging up.

1. `tools.json` next to `index.html`: a list of `{name, description, parameters}`, `parameters` a JSON Schema object.
   The assistant only knows what the descriptions say: what each tool does and when to use it. Do not reuse the app's
   own names (delegate, memory, open_view, get_settings, change_setting, read_help).
2. In `script.js`, answer the calls the app posts into the page, with a short result the assistant reads and speaks
   from (`{ok: true, at: 'C3'}`, `{ok: false, error: 'a wall is in the way'}`). Arguments come from speech: a
   number may arrive as text (`"3"`), so convert it with `Number()`.

   ```js
   window.addEventListener('message', event => {
     const message = event.data;
     if (event.source !== window.parent || message?.type !== 'amphion.tool') return;
     const result = runTool(message.name, message.arguments ?? {});
     event.source.postMessage({type: 'amphion.tool.result', id: message.id, result}, event.origin);
   });
   ```

A robot on a grid needs no more than this `tools.json` (keep the arrow keys working too):

```json
[
  {"name": "move", "description": "Move the robot on the grid: a direction and a number of cells, stopping at an edge or wall.",
   "parameters": {"type": "object", "properties": {
     "direction": {"type": "string", "enum": ["up", "down", "left", "right"]},
     "steps": {"type": "integer", "minimum": 1, "maximum": 9}}, "required": ["direction"]}},
  {"name": "reset", "description": "Put the robot back where it started.",
   "parameters": {"type": "object", "properties": {}}}
]
```
