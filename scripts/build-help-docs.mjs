// Build the About page's static search corpus from a reviewed public revision.
// node scripts/build-help-docs.mjs <published git revision>
import {execFileSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const git = (...args) => execFileSync('git', args, {cwd: repo, encoding: 'utf8'});
const ref = process.argv[2];
if (!ref || ref.startsWith('-')) throw new Error('Supply a published docs revision.');
const revision = git('rev-parse', '--verify', ref + '^{commit}').trim();
const docs = git('ls-tree', '-r', '--name-only', revision).split('\n')
  .filter(path => /^(?:README(?:\.zh-CN)?|(?:mac|model_serving)\/README|docs\/[a-zA-Z0-9_./-]+)\.md$/.test(path));
const records = [];
for (const doc of docs) {
  const lines = git('show', revision + ':' + doc).split('\n');
  let title = doc, paragraph = '', start = 0, fence = '', comment = false;
  function flush() {
    if (paragraph.length >= 5) records.push([doc, start, title, paragraph]);
    paragraph = '';
  }
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].trim();
    if (comment || line.startsWith('<!--')) { comment = !line.includes('-->'); continue; }
    if (/^(?:~~~|\x60\x60\x60)/.test(line)) { flush(); fence = fence ? '' : line.slice(0, 3); continue; }
    if (!fence && /^#{1,6}\s/.test(line)) { flush(); title = line.replace(/^#+\s*/, '').replace(/[*_\x60]/g, ''); continue; }
    if (!line || /^(?:---+|\|[-:| ]+\|)$/.test(line)) { flush(); continue; }
    // Preserve executable line breaks, placeholders, flags and code indentation.
    if (fence) {
      if (paragraph && paragraph.length + line.length > 560) flush();
      if (!paragraph) start = i + 1;
      paragraph += (paragraph ? '\n' : '') + lines[i].trimEnd().slice(0,900);
      continue;
    }
    line = line.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/<[^>]{1,240}>/g, '').replace(/[\x60*]/g, '').replace(/^\s*[-+]\s+/, '').replace(/\s+/g, ' ').trim();
    if (!line) continue;
    if (/^[-+*|]\s/.test(lines[i].trim()) || paragraph.length + line.length > 560) flush();
    if (!paragraph) start = i + 1;
    paragraph += (paragraph ? ' ' : '') + line.slice(0, 900);
  }
  flush();
}
if (!records.length || docs.length < 3) throw new Error('Incomplete docs snapshot.');
writeFileSync(new URL('../harness/hosts/web/info-assets/amphionlive-docs.json', import.meta.url),
  JSON.stringify({revision, records}) + '\n');
console.log(revision, docs.length, 'public files', records.length, 'passages');
