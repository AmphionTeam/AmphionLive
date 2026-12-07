"""Extract original GIF keyframes; never interpolate frames or infer timestamps."""
import hashlib
import json
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]


def main():
    result = {"kind": "historical_sparse_keyframes", "recorded_on": "2026-11-03", "cases": {}}
    for name in ("bowl", "drawer"):
        source = ROOT / "assets" / f"{name}.gif"
        destination = ROOT / "assets" / "frames" / name
        destination.mkdir(parents=True, exist_ok=True)
        frames = []
        with Image.open(source) as im:
            for index in range(im.n_frames):
                im.seek(index)
                target = destination / f"{index:03d}.png"
                im.convert("RGB").save(target)
                frames.append({"src": target.relative_to(ROOT).as_posix(), "display_duration_ms": im.info.get("duration", 500)})
        report = json.loads((ROOT / "assets" / f"{name}-report.json").read_text())
        result["cases"][name] = {"source": f"assets/{name}.gif", "source_sha256": hashlib.sha256(source.read_bytes()).hexdigest(), "frames": frames, "report": report, "wall_time": None, "frame_sim_times": None, "audio_attached": False, "vqa_attached": False, "cancel_attached": False}
    audio_manifest = ROOT / "assets" / "audio" / "provenance.json"
    if audio_manifest.exists():
        for name, audio in json.loads(audio_manifest.read_text()).items():
            result['cases'][name]['instruction_audio'] = audio
    (ROOT / "assets" / "playback.json").write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
