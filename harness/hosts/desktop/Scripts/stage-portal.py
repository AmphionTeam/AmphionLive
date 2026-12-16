"""Bundle the repository's local AmphionLive web host, including its starter scenes."""
from pathlib import Path
import os
import shutil
import subprocess
import sys

repo = Path(__file__).resolve().parents[4]
destination = Path(sys.argv[1]).resolve()
# Include only tracked assets. Never package local workspaces, credentials, build
# outputs, node_modules or edited copies under the user's home directory.
paths = ["harness/hosts/web", "harness/core/src/local-config.mjs", "model_serving/config",
         "demos/service-calls/scenarios.json", "demos/workspaces/workspaces.json",
         *["demos/workspaces/" + name for name in ("fourhz", "blank", "robot-yard", "voice-cloning")]]
files = subprocess.check_output(["git", "ls-files", "-z", "--", *paths], cwd=repo).split(b"\0")
for raw in files:
    if not raw:
        continue
    name = Path(os.fsdecode(raw))
    source = repo / name
    if any(part.startswith(".") for part in name.parts) or not source.is_file() or source.is_symlink():
        continue
    if name.suffix in (".md", ".py") or name.name.startswith("desktop-control."):
        continue
    target = destination / name
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, target)
for name in ("index.html", "serve.mjs", "control.mjs", "sounds.js"):
    if not (destination / "harness/hosts/web" / name).is_file():
        raise SystemExit("The AmphionLive web host is missing " + name)
