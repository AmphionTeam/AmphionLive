#!/usr/bin/env python3
"""Builds the amphionteam demo workspace: a static, GitHub-styled copy of github.com/AmphionTeam made from its public
data, since GitHub cannot be shown inside the preview (it refuses framing, and the demo machine may not reach it).

    python3 demos/build-github-org.py <data-dir>

<data-dir> holds org.json (GET /orgs/AmphionTeam), repos.json (GET /orgs/AmphionTeam/repos) and readme/<repo>.md
(each repository's README; profile.md is the organization profile, .github/profile/README.md). It writes
demos/workspaces/amphionteam/: index.html (the profile and every repository), repos/<repo>.html (each README),
style.css, readme/*.md (the texts the voice tools and the coding agent read), and the workspace's `pages` in
workspaces.json. Images are left out: they live on GitHub. Needs markdown and bs4.
"""
import html
import json
import re
import shutil
import sys
from pathlib import Path

import markdown
from bs4 import BeautifulSoup

HERE = Path(__file__).resolve().parent
OUT = HERE / 'workspaces' / 'amphionteam'
ORG = 'AmphionTeam'

STYLE = """:root {
  --bg: #ffffff; --panel: #f6f8fa; --text: #1f2328; --muted: #59636e; --border: #d1d9e0; --link: #0969da;
  --font: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  --mono: ui-monospace, SFMono-Regular, Menlo, monospace;
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 15px/1.6 var(--font); }
a { color: var(--link); text-decoration: none; }
a:hover { text-decoration: underline; }
header.top { display: flex; align-items: center; gap: 12px; padding: 14px 24px; background: var(--panel);
  border-bottom: 1px solid var(--border); font-weight: 600; }
header.top .mark { width: 28px; height: 28px; border-radius: 6px; background: #1f2328; color: #fff;
  display: grid; place-items: center; font-size: 14px; }
main { width: min(1060px, 100% - 32px); margin: 24px auto 64px; }
.org { display: flex; gap: 20px; align-items: center; padding-bottom: 20px; border-bottom: 1px solid var(--border); }
.org .avatar { width: 88px; height: 88px; border-radius: 12px; background: linear-gradient(135deg, #3b6ef5, #9b5de5);
  color: #fff; display: grid; place-items: center; font-size: 34px; font-weight: 700; }
.org h1 { margin: 0; font-size: 26px; }
.org p { margin: 4px 0 0; color: var(--muted); }
nav.tabs { display: flex; gap: 20px; margin: 16px 0 24px; border-bottom: 1px solid var(--border); }
nav.tabs a { padding: 8px 2px; color: var(--text); border-bottom: 2px solid transparent; }
nav.tabs a.on { border-bottom-color: #fd8c73; font-weight: 600; }
.readme { padding: 24px; border: 1px solid var(--border); border-radius: 8px; overflow-wrap: anywhere; }
.readme h1, .readme h2 { padding-bottom: 6px; border-bottom: 1px solid var(--border); }
.readme table { border-collapse: collapse; display: block; overflow-x: auto; margin: 12px 0; }
.readme th, .readme td { border: 1px solid var(--border); padding: 6px 12px; }
.readme pre { background: var(--panel); padding: 12px; border-radius: 6px; overflow-x: auto; font: 13px/1.5 var(--mono); }
.readme code { font-family: var(--mono); font-size: 0.9em; }
h2.section { margin: 32px 0 12px; font-size: 18px; }
.repos { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 12px; }
.repo { display: block; padding: 14px 16px; border: 1px solid var(--border); border-radius: 8px; color: var(--text); }
.repo:hover { border-color: var(--link); text-decoration: none; }
.repo strong { color: var(--link); }
.repo p { margin: 6px 0 10px; color: var(--muted); font-size: 14px; }
.meta { display: flex; gap: 16px; color: var(--muted); font-size: 13px; }
.dot { display: inline-block; width: 10px; height: 10px; border-radius: 50%; margin-right: 4px; background: #3572a5; }
.crumbs { color: var(--muted); margin-bottom: 8px; }
.repo-head h1 { margin: 0 0 6px; font-size: 22px; }
.repo-head p { margin: 0 0 12px; color: var(--muted); }
"""

PAGE = """<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{title}</title>
  <link rel="stylesheet" href="{root}style.css">
</head>
<body>
  <header class="top"><span class="mark">A</span><a href="{root}index.html">{org}</a></header>
  <main>
{body}
  </main>
</body>
</html>
"""


def slug(text):
    return re.sub(r'[^a-z0-9]+', '-', text.lower()).strip('-')


def render(md, names, root):
    """A README as HTML: GitHub-flavoured enough for tables and code; images dropped; links to the org's repositories
    point to their pages here; other links open outside the preview."""
    soup = BeautifulSoup(markdown.markdown(md, extensions=['tables', 'fenced_code']), 'html.parser')
    for img in soup.find_all(['img', 'picture', 'source', 'video', 'iframe']):
        if img.decomposed:
            continue  # inside a <picture> already removed
        alt = img.get('alt')
        img.replace_with(alt) if alt and img.name == 'img' else img.decompose()
    for heading in soup.find_all(['h1', 'h2', 'h3']):
        heading['id'] = slug(heading.get_text())
    for a in soup.find_all('a', href=True):
        match = re.match(rf'https://github\.com/{ORG}/([^/#?]+)/?$', a['href'])
        if match and match.group(1) in names:
            a['href'] = f'{root}repos/{match.group(1)}.html'
        elif a['href'].startswith('http'):
            a['target'] = '_blank'
            a['rel'] = 'noopener'
    return str(soup)


def card(repo, root):
    language = f'<span><span class="dot"></span>{html.escape(repo["language"])}</span>' if repo.get('language') else ''
    return (f'<a class="repo" href="{root}repos/{repo["name"]}.html"><strong>{html.escape(repo["name"])}</strong>'
            f'<p>{html.escape(repo.get("description") or "")}</p>'
            f'<span class="meta">{language}<span>★ {repo["stargazers_count"]}</span></span></a>')


def main(data):
    org = json.loads((data / 'org.json').read_text())
    repos = sorted((r for r in json.loads((data / 'repos.json').read_text()) if r['name'] != '.github'),
                   key=lambda r: -r['stargazers_count'])
    names = {r['name'] for r in repos}
    if OUT.exists():
        for child in OUT.iterdir():
            if child.name not in ('AGENTS.md',):
                shutil.rmtree(child) if child.is_dir() else child.unlink()
    (OUT / 'repos').mkdir(parents=True, exist_ok=True)
    (OUT / 'readme').mkdir(exist_ok=True)
    (OUT / 'style.css').write_text(STYLE)
    profile = (data / 'readme' / 'profile.md').read_text() if (data / 'readme' / 'profile.md').exists() else ''
    shutil.copy(data / 'readme' / 'profile.md', OUT / 'readme' / 'profile.md')
    title = org.get('name') or ORG
    body = (f'    <section class="org"><div class="avatar">A</div><div><h1>{html.escape(title)}</h1>'
            f'<p>github.com/{ORG} · {len(repos)} public repositories · <a href="{html.escape(org.get("blog") or "")}" '
            f'target="_blank" rel="noopener">{html.escape(org.get("blog") or "")}</a></p></div></section>\n'
            f'    <nav class="tabs"><a class="on" href="#overview">Overview</a><a href="#repositories">Repositories</a></nav>\n'
            f'    <div class="readme" id="overview">{render(profile, names, "")}</div>\n'
            f'    <h2 class="section" id="repositories">Repositories</h2>\n'
            f'    <div class="repos">{"".join(card(r, "") for r in repos)}</div>')
    (OUT / 'index.html').write_text(PAGE.format(title=f'{title} · GitHub', root='', org=ORG, body=body))
    pages = [{'page': 'index.html', 'about': 'the organization: overview and all repositories', 'text': 'readme/profile.md'},
             {'page': 'index.html#repositories', 'about': 'list of repositories with stars', 'text': 'repos.txt'}]
    for heading in re.findall(r'^## (.+)$', profile, re.M):
        pages.append({'page': f'index.html#{slug(heading)}', 'about': heading.strip(), 'text': 'readme/profile.md'})
    listing = []
    for repo in repos:
        name = repo['name']
        readme = data / 'readme' / f'{name}.md'
        text = readme.read_text() if readme.exists() else f'# {name}\n\n{repo.get("description") or ""}\n'
        (OUT / 'readme' / f'{name}.md').write_text(text)
        head = (f'    <div class="crumbs"><a href="../index.html">{ORG}</a> / {html.escape(name)}</div>\n'
                f'    <section class="repo-head"><h1>{html.escape(name)}</h1><p>{html.escape(repo.get("description") or "")}</p>'
                f'<p class="meta"><span>★ {repo["stargazers_count"]} stars</span>'
                f'<span>{html.escape(repo.get("language") or "")}</span>'
                f'<span>github.com/{ORG}/{html.escape(name)}</span></p></section>\n')
        (OUT / 'repos' / f'{name}.html').write_text(PAGE.format(
            title=f'{ORG}/{name}', root='../', org=ORG,
            body=head + f'    <div class="readme">{render(text, names, "../")}</div>'))
        pages.append({'page': f'repos/{name}.html', 'about': (repo.get('description') or name)[:120],
                      'text': f'readme/{name}.md'})
        listing.append(f'{name}: {repo["stargazers_count"]} stars, {repo.get("language") or "-"}; '
                       f'{repo.get("description") or ""}')
    (OUT / 'repos.txt').write_text(f'{len(repos)} public repositories of {ORG}, most stars first:\n' + '\n'.join(listing) + '\n')

    manifest = HERE / 'workspaces' / 'workspaces.json'
    entries = json.loads(manifest.read_text())
    entry = next((e for e in entries if e['name'] == 'amphionteam'), None)
    if entry is None:
        raise SystemExit('add an "amphionteam" entry to workspaces.json first (name, title, site, voice, voice_delegate)')
    entry['pages'] = pages
    lines = []
    for e in entries:
        if 'pages' not in e and 'voice' not in e:
            lines.append('  ' + json.dumps(e, ensure_ascii=False))
            continue
        body = [f'    {json.dumps(k)}: {json.dumps(v, ensure_ascii=False)},' for k, v in e.items()
                if not isinstance(v, list)]
        for k, v in e.items():
            if isinstance(v, list):
                body.append(f'    {json.dumps(k)}: [\n' + ',\n'.join('      ' + json.dumps(x, ensure_ascii=False) for x in v)
                            + '\n    ],')
        body[-1] = body[-1].rstrip(',')
        lines.append('  {\n' + '\n'.join(body) + '\n  }')
    manifest.write_text('[\n' + ',\n'.join(lines) + '\n]\n')
    print(f'{OUT.relative_to(HERE.parent)}: {len(repos)} repositories, {len(pages)} pages')


if __name__ == '__main__':
    main(Path(sys.argv[1]))
