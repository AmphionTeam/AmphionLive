"""Build a Finder drag installer without driving Finder or changing privacy permissions."""
from pathlib import Path
import subprocess
import tempfile

try:
    import dmgbuild
except ImportError as err:
    raise SystemExit("Packaging needs dmgbuild. Run python3 -m pip install dmgbuild==1.6.7 in a venv.") from err

root = Path(__file__).resolve().parent.parent
build = root / ".build"
app = build / "AmphionLive.app"
image = build / "AmphionLive.dmg"
subprocess.run(["codesign", "--verify", "--strict", app], check=True)
with tempfile.TemporaryDirectory(prefix="package.", dir=build) as tmp:
    stage = Path(tmp)
    subprocess.run(["swift", "-module-cache-path", build / "Modules", root / "Scripts/Installer.swift", stage], check=True)
    output = stage / image.name
    dmgbuild.build_dmg(str(output), "AmphionLive", settings={
        "files": [str(app)],
        "symlinks": {"Applications": "/Applications"},
        "icon_locations": {"AmphionLive.app": (153, 192), "Applications": (467, 192)},
        "background": str(stage / "install.png"),
        "window_rect": ((200, 160), (620, 380)),
        "icon_size": 104,
        "text_size": 14,
        "icon": str(root / "Resources/Orb.icns"),
        "format": "UDZO",
        "size": "64M",
    })
    subprocess.run(["hdiutil", "verify", "-quiet", output], check=True)
    output.replace(image)
print(f"Built {image}")
