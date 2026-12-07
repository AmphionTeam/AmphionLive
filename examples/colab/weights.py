"""Fetch only the three public releases used in a Colab call."""
import json
import sys
import shutil
import tarfile
import tempfile
from pathlib import Path

from huggingface_hub import snapshot_download

root = Path("/content/amphionlive-weights")
size = sys.argv[1]
thinkers = {"0.6B": "62b8078130337a0232f8288d7a54387371b7ca48",
            "9B": "789f24c4b4c2d33b3f6e63471acee6ee1f6b758b",
            "1.7B": "eda83c1418dacfb202eb1a7e76cdce72a52f0233",
            "4B": "59de938c0ea850b9d1f729cbb754cc18a3c81833"}
for repo, folder, rev, patterns in [
    (f"AmphionLive/AmphionLive-1.0-{size}", size, thinkers[size],
     ["*.json", "*.jinja", "*.safetensors"]),
    ("AmphionLive/AmphionLive-1.0-Talker", "talker", "a0500c4d67af7aa405224f8495e7dafafa437d58",
     ["*.json", "*.txt", "*.safetensors", "latent_stats.pt"]),
    ("nvidia/nemotron-3.5-asr-streaming-0.6b", "encoder", "ea30d66debe3740a08b573244286791d423d6b3e",
     ["nemotron-3.5-asr-streaming-0.6b.nemo"]),
]:
    snapshot_download(repo, revision=rev, local_dir=root / folder, allow_patterns=patterns, max_workers=2)

encoder = root / "encoder/modules"
if not encoder.is_dir():
    with tempfile.TemporaryDirectory(dir=encoder.parent) as tmp:
        staged = Path(tmp) / "modules"
        staged.mkdir()
        names = {"model_config.yaml", "model_weights.ckpt"}
        with tarfile.open(next(encoder.parent.glob("*.nemo")), "r|gz") as archive:
            for item in archive:
                name = Path(item.name).name
                if item.isfile() and name in names:
                    with (staged / name).open("wb") as target:
                        shutil.copyfileobj(archive.extractfile(item), target, 1024 * 1024)
                    names.remove(name)
                if not names:
                    break
        if names:
            raise ValueError(f"Encoder archive missing {sorted(names)}")
        staged.rename(encoder)

config = dict(encoder_path=str(encoder),
              dots_path=str(root / "talker"), att_context_size=[56, 1], talker_bridge=False)
(root / "server.json").write_text(json.dumps(config))
