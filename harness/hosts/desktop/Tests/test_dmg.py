"""Check the image, Finder layout and copied bundle in an isolated directory."""
import os
from pathlib import Path
import subprocess
import tempfile


def run(*args):
    return subprocess.run(args, stdout=subprocess.PIPE, check=True).stdout


def verify(image):
    from ds_store import DSStore
    with tempfile.TemporaryDirectory(prefix="amphion-install-") as tmp:
        root = Path(tmp)
        mount = root / "image"
        run("hdiutil", "attach", "-nobrowse", "-readonly", "-mountpoint", mount, image)
        try:
            app = mount / "AmphionLive.app"
            assert os.readlink(mount / "Applications") == "/Applications"
            assert (mount / ".background.tiff").stat().st_size > 0
            with DSStore.open(str(mount / ".DS_Store"), "r") as store:
                assert store[app.name]["Iloc"] == (153, 192)
                assert store["Applications"]["Iloc"] == (467, 192)
                assert store["."]["icvp"]["backgroundType"] == 2
            run("codesign", "--verify", "--strict", "--deep", app)
            install = root / "Applications" / app.name
            install.parent.mkdir()
            run("ditto", app, install)
            run("codesign", "--verify", "--strict", "--deep", install)
            resources = install / "Contents/Resources"
            assert (resources / "Portal/harness/hosts/web/serve.mjs").is_file()
            assert not (resources / "DesktopWeb").exists()
            for kind in ("start", "end"):
                assert (resources / f"voice-{kind}.wav").read_bytes()[:4] == b"RIFF"
            location = install / "Contents/MacOS/AmphionLive"
            schemas = subprocess.check_output([location, "--tools"], env=dict(os.environ, AMPHION_QUICK_TOOLS="0"))
            assert schemas == (image.parent / "desktop-tools.json").read_bytes()
            chrome = subprocess.check_output([location, "--tools", "--app", "Chrome"],
                                             env=dict(os.environ, AMPHION_QUICK_TOOLS="0"))
            assert chrome == (image.parent / "chrome-tools.json").read_bytes()
        finally:
            run("hdiutil", "detach", mount)
    print("Verified installer, alias, layout, signatures and copied tools.")


if __name__ == "__main__":
    verify(Path(__file__).resolve().parents[1] / ".build/AmphionLive.dmg")
