// Checks the repository's Markdown: relative links reach a file, #anchors reach a heading
// (GitHub's slug rules), one H1 per file, no heading deeper than H3, a language on every
// code fence, and no personal absolute paths. Links inside code and links with a scheme
// (https:, mailto: and so on) are not checked. No dependencies beyond Node and git.
//
//   pnpm docs:check
//
// It reads every Markdown file git lists (tracked, or untracked and not ignored) except the
// agent skills under harness/hosts/*/plugin/skills/, and prints `path:line: message` for each
// problem. See docs/contributing/testing.md.
import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync, realpathSync} from 'node:fs';
import {join, posix, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

/**
 * Agent skills follow their host's skill format, not the docs style; a demo workspace copied from a live site
 * (demos/workspaces/fourhz, amphionteam) keeps that site's own Markdown, apart from the README and AGENTS.md
 * written here.
 */
const SKIPPED = /^harness\/hosts\/[^/]+\/plugin\/skills\/|^demos\/workspaces\/(fourhz|amphionteam)\/(?!README\.md$|AGENTS\.md$)/;
/** GitHub's pull request and issue templates fill a form, so they need no H1. */
const TEMPLATE =
  /^\.github\/(pull_request_template\.md$|pull_request_template\/|issue_template\/)/i;

const ATX_HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const SETEXT_UNDERLINE = /^ {0,3}(=+|-{2,})[ \t]*$/;
const FENCE = /^\s*(`{3,}|~{3,})(.*)$/;
const BLANK_LINE = /\n[ \t]*\n/;
/** `[text](url "title")` and `![alt](url)`, with one level of brackets in the text. */
const INLINE_LINK =
  /!?\[(?:[^[\]]|\[[^[\]]*\])*\]\(\s*(<[^<>\n]*>|[^\s()<>]*(?:\([^\s()]*\)[^\s()<>]*)*)(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\s*\)/g;
/** `[label]: url`, but not a footnote `[^1]: text`. */
const REFERENCE_DEFINITION = /^ {0,3}\[(?!\^)[^\]\n]+\]:[ \t]*(<[^<>\n]*>|\S+)/gm;
const HTML_LINK = /<(?:a|img|source)\b[^>]*?\s(?:href|src)\s*=\s*["']([^"']*)["']/gi;
const HTML_ANCHOR = /<[a-z][^>]*?\s(?:id|name)\s*=\s*["']([^"']+)["']/gi;
/** A real user name after /Users/, /home/ or C:\Users\; `<name>`, `$USER` and `...` pass. */
const PERSONAL_PATHS = [
  /(?<![\w.~-])\/(?:Users|home)\/\w/,
  /\/mnt\/[a-z]\/Users\/\w/i,
  /\b[A-Za-z]:(?:\\+|\/)Users(?:\\+|\/)\w/i,
];

/** A checkout with CRLF line endings reads the same as one with LF. */
const withLineFeeds = text => text.replace(/\r\n?/g, '\n');

/** Replaces every character except line breaks with a space, so offsets and lines hold. */
const blank = text => text.replace(/[^\n]/g, ' ');

/** The line (from 1) of each offset, given where every line starts. */
function lineAt(starts, offset) {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (starts[middle] <= offset) low = middle;
    else high = middle - 1;
  }
  return low + 1;
}

/**
 * Splits a Markdown file into what the checks read. `outline` is the text with front matter,
 * fenced code and HTML comments blanked; `prose` also blanks inline code spans. Both keep
 * every offset and line. `fences` lists each opening fence with its line and info string.
 */
function scan(text) {
  const lines = text.split('\n');
  const fences = [];
  let open;
  let frontMatterEnd = -1;
  if (lines[0] === '---') {
    frontMatterEnd = lines.findIndex((line, index) => index > 0 && /^(---|\.\.\.)\s*$/.test(line));
  }
  const kept = lines.map((line, index) => {
    if (index <= frontMatterEnd) return blank(line);
    const fence = FENCE.exec(line);
    if (open) {
      const closes =
        fence && fence[1][0] === open.marker[0] && fence[1].length >= open.marker.length;
      if (closes && fence[2].trim() === '') open = undefined;
      return blank(line);
    }
    // A backtick fence's info string cannot hold a backtick; such a line is inline code.
    if (fence && !(fence[1][0] === '`' && fence[2].includes('`'))) {
      open = {marker: fence[1], line: index + 1};
      fences.push({line: index + 1, info: fence[2].trim()});
      return blank(line);
    }
    return line;
  });
  const outline = kept.join('\n').replace(/<!--[\s\S]*?(?:-->|$)/g, blank);
  return {outline, prose: blankCodeSpans(outline), fences, unclosed: open?.line};
}

/** Blanks inline code: a run of backticks up to the next run of the same length. */
function blankCodeSpans(text) {
  const runs = [...text.matchAll(/`+/g)];
  let result = '';
  let copied = 0;
  for (let index = 0; index < runs.length; index++) {
    const opening = runs[index];
    let closing;
    let from = opening.index;
    for (let next = index + 1; next < runs.length; next++) {
      // A code span ends with its paragraph.
      if (BLANK_LINE.test(text.slice(from, runs[next].index))) break;
      from = runs[next].index;
      if (runs[next][0].length === opening[0].length) {
        closing = runs[next];
        index = next;
        break;
      }
    }
    if (!closing) continue;
    const end = closing.index + closing[0].length;
    result += text.slice(copied, opening.index) + blank(text.slice(opening.index, end));
    copied = end;
  }
  return result + text.slice(copied);
}

/** The visible text of a heading's Markdown, as GitHub renders it before making the slug. */
function headingText(markdown) {
  return markdown
    .split(/(`+[^`]*`+)/)
    .map((part, index) => {
      if (index % 2) return part.replace(/`/g, '');
      return part
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1')
        .replace(/<[^>]+>/g, '')
        .replace(/&(?:#\d+|#x[\da-f]+|[a-z]+);/gi, '')
        .replace(/(^|[^\p{L}\p{N}_])_+/gu, '$1')
        .replace(/_+(?=$|[^\p{L}\p{N}_])/gu, '')
        .replace(/\\(?=[!-/:-@[-`{-~])/g, '');
    })
    .join('')
    .trim();
}

/**
 * GitHub's anchor for a heading's text, before duplicates get -1, -2: lowercase, punctuation
 * and symbols removed (hyphens, underscores and spaces stay), each space turned into a hyphen.
 */
export function slugify(text) {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
    .replace(/ /g, '-');
}

/** Each heading in the outline, with its level, text and line. */
function headings(outline) {
  const lines = outline.split('\n');
  const found = [];
  const isParagraph = line =>
    line.trim() !== '' &&
    !ATX_HEADING.test(line) &&
    !/^\s*([-*+]|\d+[.)])(\s|$)/.test(line) &&
    !/^\s*[>|]/.test(line) &&
    !/^( {4}|\t)/.test(line);
  lines.forEach((line, index) => {
    const atx = ATX_HEADING.exec(line);
    if (atx) {
      found.push({level: atx[1].length, text: atx[2] ?? '', line: index + 1});
      return;
    }
    const underline = SETEXT_UNDERLINE.exec(line);
    if (underline && index > 0 && isParagraph(lines[index - 1])) {
      found.push({
        level: underline[1][0] === '=' ? 1 : 2,
        text: lines[index - 1].trim(),
        line: index,
      });
    }
  });
  return found;
}

/** Every #anchor a Markdown file offers: heading slugs, de-duplicated as GitHub does, and HTML ids. */
export function anchorsOf(markdown) {
  const {outline} = scan(withLineFeeds(markdown));
  const anchors = new Set();
  const occurrences = new Map();
  for (const heading of headings(outline)) {
    const base = slugify(headingText(heading.text));
    let slug = base;
    while (anchors.has(slug)) {
      const count = (occurrences.get(base) ?? 0) + 1;
      occurrences.set(base, count);
      slug = `${base}-${count}`;
    }
    anchors.add(slug);
  }
  for (const [, id] of outline.matchAll(HTML_ANCHOR)) anchors.add(id);
  return anchors;
}

function decode(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * Checks Markdown files and returns their problems, sorted by file and line.
 *
 * - `docs` maps each repository-relative path to check to its text.
 * - `exists(path)` says whether a repository-relative path names a file or folder. By default
 *   only the files in `docs` and their folders exist.
 * - `read(path)` returns the text of a Markdown file that is not in `docs`, for its anchors.
 */
export function checkDocs(docs, {exists, read} = {}) {
  const paths = new Set(Object.keys(docs));
  for (const path of Object.keys(docs)) {
    for (let folder = posix.dirname(path); folder !== '.'; folder = posix.dirname(folder)) {
      paths.add(folder);
    }
  }
  const isPresent = exists ?? (path => path === '.' || paths.has(path));
  const anchorCache = new Map();
  const anchorsFor = path => {
    if (!anchorCache.has(path)) {
      const text = Object.hasOwn(docs, path) ? docs[path] : read?.(path);
      anchorCache.set(path, text === undefined ? undefined : anchorsOf(text));
    }
    return anchorCache.get(path);
  };

  const problems = [];
  for (const [file, original] of Object.entries(docs)) {
    const text = withLineFeeds(original);
    const report = (line, message) => problems.push({file, line, message});
    const {outline, prose, fences, unclosed} = scan(text);
    const starts = [0];
    for (const match of text.matchAll(/\n/g)) starts.push(match.index + 1);

    const found = headings(outline);
    const titles = found.filter(heading => heading.level === 1);
    if (titles.length === 0 && !TEMPLATE.test(file)) report(1, 'no H1 heading');
    for (const extra of titles.slice(1)) report(extra.line, 'more than one H1 heading');
    for (const heading of found.filter(heading => heading.level > 3)) {
      report(heading.line, `H${heading.level} heading; use H2 and H3 only`);
    }

    for (const fence of fences) {
      if (!fence.info) report(fence.line, 'code fence without a language');
    }
    if (unclosed !== undefined) report(unclosed, 'code fence is never closed');

    text.split('\n').forEach((line, index) => {
      if (PERSONAL_PATHS.some(pattern => pattern.test(line))) {
        report(index + 1, 'personal absolute path; use ~ or a placeholder such as <name>');
      }
    });

    const links = [
      ...[...prose.matchAll(INLINE_LINK)].map(match => ({
        url: match[1],
        offset: match.index + match[0].indexOf('](') + 2,
      })),
      ...[...prose.matchAll(REFERENCE_DEFINITION)].map(match => ({
        url: match[1],
        offset: match.index,
      })),
      ...[...prose.matchAll(HTML_LINK)].map(match => ({url: match[1], offset: match.index})),
    ];
    for (const {url: raw, offset} of links) {
      const url = raw.startsWith('<') && raw.endsWith('>') ? raw.slice(1, -1) : raw;
      // A scheme (https:, mailto:, ...) or a protocol-relative URL leaves the repository.
      if (!url || /^[a-z][a-z\d+.-]*:/i.test(url) || url.startsWith('//')) continue;
      const line = lineAt(starts, offset);
      const hash = url.indexOf('#');
      const location = decode((hash === -1 ? url : url.slice(0, hash)).split('?')[0]);
      const anchor = hash === -1 ? '' : decode(url.slice(hash + 1));
      let target = file;
      if (location) {
        target = location.startsWith('/')
          ? posix.normalize(location.slice(1))
          : posix.join(posix.dirname(file), location);
        target = target.replace(/\/+$/, '') || '.';
        if (target === '..' || target.startsWith('../')) {
          report(line, `link leaves the repository: ${url}`);
          continue;
        }
        if (!isPresent(target)) {
          report(line, `broken link: ${url} (${target} does not exist)`);
          continue;
        }
      }
      if (!anchor || !/\.md$/i.test(target)) continue;
      const anchors = anchorsFor(target);
      if (anchors && !anchors.has(anchor)) {
        report(line, `broken anchor: ${url} (no heading in ${target} has the anchor #${anchor})`);
      }
    }
  }
  return problems.sort((left, right) =>
    left.file === right.file ? left.line - right.line : left.file < right.file ? -1 : 1
  );
}

function gitFiles(root, pathspec) {
  const args = ['ls-files', '-z', '--cached', '--others', '--exclude-standard'];
  const output = execFileSync('git', pathspec ? [...args, '--', pathspec] : args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  });
  // A file deleted from the working tree is still in the index until the deletion is staged.
  return [...new Set(output.split('\0').filter(Boolean))].filter(path =>
    existsSync(join(root, path))
  );
}

/** Checks every Markdown file git lists under `root`, except the agent skills. */
export function checkRepository(root) {
  const present = new Set(['.']);
  for (const path of gitFiles(root)) {
    for (let entry = path; entry !== '.'; entry = posix.dirname(entry)) present.add(entry);
  }
  const docs = {};
  for (const path of gitFiles(root, '*.md')) {
    if (!SKIPPED.test(path)) docs[path] = readFileSync(join(root, path), 'utf8');
  }
  return checkDocs(docs, {
    exists: path => present.has(path),
    read: path => (present.has(path) ? readFileSync(join(root, path), 'utf8') : undefined),
  });
}

export const formatProblem = ({file, line, message}) => `${file}:${line}: ${message}`;

// Node resolves symlinks in import.meta.url but not in argv[1]. Compare real paths, or a
// checkout reached through a symlink would skip the check and exit 0.
const invokedDirectly =
  process.argv[1] !== undefined &&
  existsSync(process.argv[1]) &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));

if (invokedDirectly) {
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const problems = checkRepository(root);
  for (const problem of problems) console.log(formatProblem(problem));
  if (problems.length) {
    console.log(`\n${problems.length} problem(s) in the docs.`);
    process.exitCode = 1;
  }
}
