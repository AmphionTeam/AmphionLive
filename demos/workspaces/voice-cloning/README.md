# Voice Cloning

A list of voices the assistant can speak in on a call: five general voices (cute female, low male, an anime character,
a whisper, Actor A), then four politicians (President A, President B, President C, Vice President A). The page and
these files use those labels only, never the speakers' names. Ask for one
by name or by its place on the list ("use President A's voice", "the first one"), and the replies that follow are in
that voice; "go back to your own voice" returns to the default. Each card's ▶ plays its clip. The page follows the
app's language (`?lang=en|zh` from the preview), with Chinese names for every voice.

- `voices/`: one clip per voice, 24 kHz mono MP3 at 64 kbps (the app clones from the first 6 s of speech, at 16 kHz).
- `tools.json`: one tool, `use_voice`, whose description lists the voices in order so the model can resolve "the
  first one"; its `voice` is a name from the list.
- `script.js`:
  - `VOICES`: the list, in order (the general voices, then the politicians), with each voice's names in English and
    Chinese, a short description and other names a request may use (`also`).
  - `findVoice`: a name on the list (the longest that matches, so "Vice President A" is not "President A"), else a place
    on it ("5", "the third", "第三个", "the last"; "the second politician" counts among the politicians).
  - `use_voice` answers `{ok: true, voice, voice_clip}`, `voice_clip` being the MP3 as a Blob. The web app switches
    the call's voice to that clip from the next reply, as with a pasted clip, and answers the model once the voice
    server confirms it. The voice is the call's alone: Settings keep their voice and clone.
    A `current` or `default` argument returns `changed: false` and keeps the current voice.
  - Tool calls arrive as `postMessage({type: 'amphion.tool', id, name, arguments})` and are answered with
    `{type: 'amphion.tool.result', id, result}`.
- `style.css`, `index.html`: the hint with what to say, the two groups of cards, the status line and the footnote.

To add a voice: put its MP3 in `voices/` (named by its `id`), add it to `VOICES`, and add its name to the `enum` and
the numbered list in `tools.json`, and to the list in this workspace's `voice` lines in `workspaces.json`.
