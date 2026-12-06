"""Build the private Colab source archive. Pass the destination ZIP path."""
import hashlib
import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from scenes import ROOT, SCENARIOS, WEB, WORKSPACES, workspace_files, workspaces


def pack(destination):
    files = {ROOT / "LICENSE", ROOT / "NOTICE", SCENARIOS, WORKSPACES / "workspaces.json"}
    for pattern in (
        "examples/colab/*.py", "examples/colab/*.js", "examples/colab/*.sh",
        "model_serving/amphionlive1/*.py", "model_serving/conversation/*.py",
        "model_serving/config/*.json", "model_serving/config/model.yaml", "model_serving/constraints.txt",
        "model_serving/requirements*.txt", "model_serving/voices/serena_en_ref_16k.wav",
    ):
        files.update(f for f in ROOT.glob(pattern) if not f.name.startswith("test_"))
    for name in ("capture-worklet", "playback-worklet", "i18n", "workspace-preview", "service-calls", "voice-clone"):
        files.add(WEB / (name + ".js"))
    for name in ("workspace-preview", "service-calls", "voice-clone"):
        files.add(WEB / "locales" / (name + ".js"))
    for name in workspaces:
        files.update(workspace_files(name))
    with ZipFile(destination, "w") as archive:
        for file in sorted(files):
            entry = ZipInfo(file.relative_to(ROOT).as_posix())
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, file.read_bytes(), compress_type=ZIP_DEFLATED)
    return hashlib.sha256(destination.read_bytes()).hexdigest()


if __name__ == "__main__":
    print(pack(Path(sys.argv[1])))
