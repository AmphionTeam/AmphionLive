# Homepage

A personal homepage for a made-up illustrator and front-end developer, 林小雨: a top bar, a hero section,
an about section, a grid of works and a contact footer, with a light/dark switch.

- `index.html`: all the text and the sections, in page order (`#top`, `#about`, `#works`, `#contact`). Change
  names, wording, links and works here.
- `style.css`: the look. Colours, fonts, corner radius and widths are variables on `:root`, with the dark theme
  under `[data-theme="dark"]`. Each work's picture is a CSS gradient (`.art-1` to `.art-4`); swap in an `<img>`
  to use real pictures.
- `script.js`: `CONFIG` (default theme), the theme switch, and the year in the footer.
