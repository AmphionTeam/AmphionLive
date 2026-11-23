#!/usr/bin/env python3
"""Writes each site workspace's content digest into its AGENTS.md, which Pi loads into the coding agent's system
prompt, so a delegated question about the site is answered from the prompt instead of rereading the pages.

    python3 demos/build-site-digest.py            # every workspace in workspaces.json that has `pages`

For each page in the workspace's `pages` (each cut to the entry's `digest_chars`, when it has one): the text of
the file named by `text`, or else the page's own HTML (one
#section of it when the page has an anchor), in English (elements of class `zh`, and `x-show` spans for Chinese,
are dropped). fourhz.ai also gets the opening of each API document in docs/content.json. The digest goes between
the BEGIN/END markers at the end of AGENTS.md (added the first time); each page is a fenced text block, so a
copied site's own Markdown does not mix with the file's. Needs BeautifulSoup (bs4).
"""
import json
import re
from pathlib import Path

from bs4 import BeautifulSoup

HERE = Path(__file__).resolve().parent
WORKSPACES = HERE / 'workspaces'
BEGIN = '<!-- BEGIN site digest (demos/build-site-digest.py; do not edit by hand) -->'
END = '<!-- END site digest -->'
BLOCKS = 'h1, h2, h3, h4, p, li, dt, dd, tr, summary, figcaption'


def english(soup):
    for node in soup.select('script, style, nav, .zh, [x-show*="zh"]'):
        node.decompose()
    return soup


def html_text(html, anchor=None):
    soup = english(BeautifulSoup(html, 'html.parser'))
    node = (soup.find(id=anchor) if anchor else None) or soup.find('main') or soup.body or soup
    for item in node.select(BLOCKS):
        item.insert_before('\n')
    text = node.get_text(' ')
    text = re.sub(r'[ \t ]+', ' ', text)
    return re.sub(r' *\n\s*', '\n', text).strip()


def page_text(root, page):
    source = page.get('text') or page['page']
    path, _, anchor = source.lstrip('/').partition('#')
    path = path.split('?')[0]
    if not path or path.endswith('/'):
        path += 'index.html'
    raw = (root / path).read_text(encoding='utf-8', errors='replace')
    if re.search(r'\.html?$', path):
        return html_text(raw, anchor or None)
    return re.sub(r'\n{3,}', '\n\n', raw).strip()


def api_docs(root, limit=900):
    content = root / 'docs' / 'content.json'
    if not content.is_file():
        return []
    docs = json.loads(content.read_text(encoding='utf-8'))
    return [(f'API document `{doc_id}` (docs/content.json; route /docs/{doc_id}/)', html_text(html)[:limit])
            for doc_id, html in docs.items() if isinstance(html, str)]


def digest(entry):
    root = WORKSPACES / entry['name']
    seen, parts = set(), []
    for page in entry['pages']:
        source = page.get('text')
        key = source or page['page']
        if key in seen or (entry.get('root') and not source):
            continue  # a page of a web app without a text source has no text in its files
        seen.add(key)
        label = f"{page['page']} ({page.get('about', '')})" + (f', from {source}' if source else '')
        text = page_text(root, page)
        cap = entry.get('digest_chars')  # a site with long pages (whole READMEs) keeps the start of each
        parts.append((label, text if not cap or len(text) <= cap else text[:cap] + ' …'))
    parts += api_docs(root)
    lines = [BEGIN, '', '## Site content', '',
             'The text of the site, page by page, in English (the site also has Chinese versions). Answer from it; '
             'read a file only for a detail that is not here. Still navigate to the page first.', '']
    for label, text in parts:
        lines += [f'Page {label}:', '', '```text', text.replace('```', "'''"), '```', '']
    return '\n'.join(lines + [END]) + '\n'


def main():
    for entry in json.loads((WORKSPACES / 'workspaces.json').read_text(encoding='utf-8')):
        if not entry.get('pages'):
            continue
        agents = WORKSPACES / entry['name'] / 'AGENTS.md'
        text = agents.read_text(encoding='utf-8')
        if BEGIN in text:
            text = text[:text.index(BEGIN)].rstrip() + '\n'
        block = digest(entry)
        agents.write_text(f'{text.rstrip()}\n\n{block}', encoding='utf-8')
        print(f'{agents.relative_to(HERE.parent)}: digest {len(block) // 1024} KB')


if __name__ == '__main__':
    main()
