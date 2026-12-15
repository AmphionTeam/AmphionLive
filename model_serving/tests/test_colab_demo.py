"""Keep the four shared notebook links consistent across the READMEs and web model list."""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def test_shared_notebook_links_match_across_entry_points():
    links = {}
    for entry in ("README.md", "README.zh-CN.md", "harness/hosts/web/index.html"):
        rows = [line for line in (ROOT / entry).read_text().splitlines() if "colab.research.google.com/" in line]
        assert len(rows) == 4
        for size in ("0.6B", "1.7B", "4B", "9B"):
            # The description after the link can compare the model with another size.
            row, = [line for line in rows if size in line.partition("https://colab.research.google.com/")[0]]
            url, = re.findall(r"https://colab[.]research[.]google[.]com/drive/[A-Za-z0-9_-]+", row)
            assert links.setdefault(size, url) == url
    assert len(set(links.values())) == 4
