"""Repeat the VoiceControl desktop routing comparison without executing actions.

The Mac synthesizes speech locally. The only network traffic from this client
is to a loopback VoiceControl WebSocket. See Tests/README.md for the two runs.
"""

import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import statistics
import subprocess
import sys
import tempfile
import time

import voice_probe as probe


BUILD = Path(__file__).resolve().parents[1] / ".build"
GITHUB = ("Open GitHub.", "open_website", {"site": "GitHub"})
DOWN = ("Scroll down.", "scroll", {"direction": "down"})
FIRST = ("Open the first link.", "open_link", {"position": "first"})
SECOND = ("Open the second link.", "open_link", {"position": "second"})
BACK = ("Go back.", "browser_navigation", {"direction": "back"})
CLOSE = ("Close the window.", "close_window", {})
WHO = ("Who are you?", None, {})
CONTINUOUS = [GITHUB, DOWN, FIRST, BACK, SECOND]
CHROME = [
    DOWN, FIRST, SECOND, BACK, GITHUB,
    ("Open YouTube.", "open_website", {"site": "YouTube"}),
    ("Open Issues.", "open_named_link", {"label": "Issues"}),
    ("Pause the video.", "video_playback", {"action": "pause"}),
    ("Play the video.", "video_playback", {"action": "play"}),
    ("Click on the first video.", "open_video", {"position": "first"}),
    ("Switch to the YouTube tab.", "switch_to_tab", {"title": "YouTube"}),
    ("Switch to the Headphones tab.", "switch_to_tab", {"title": "Headphones"}),
    ("Close this tab.", "close_tab", {}), CLOSE,
    ("Don't close the window.", None, {}),
    ("Don't close this tab.", None, {}),
    ("Open Stack Overflow.", "open_website", {"site": "Stack Overflow"}),
    ("Open the third link.", "open_link", {"position": "third"}),
    ("Scroll up.", "scroll", {"direction": "up"}),
    ("Open Notes.", "open_app", {"app": "Notes"}),
    ("Open Chrome.", "open_app", {"app": "Chrome"}), WHO,
]
FINDER = [("Open the Applications folder.", "open_folder", {"folder": "Applications"}),
          ("Switch to list view.", "finder_view", {"view": "list"}), CLOSE]


def sessions(smoke=False):
    if smoke:
        yield "Samantha", "chrome", [WHO]
        yield "Samantha", "chrome", CONTINUOUS
        return
    for voice in ("Samantha", "Daniel"):
        for case in CHROME:
            yield voice, "chrome", [case]
        for case in FINDER:
            yield voice, "finder", [case]
        yield voice, "chrome", CONTINUOUS
    for voice in ("Karen", "Rishi", "Moira", "Tessa"):
        for case in (FIRST, SECOND, GITHUB, WHO):
            yield voice, "chrome", [case]
    for question in ("你是谁？", "你叫什么名字？"):
        yield "Tingting", "chrome", [(question, None, {})]


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def prepare(plan):
    available = subprocess.check_output(["/usr/bin/say", "-v", "?"], text=True, timeout=10).splitlines()
    missing = {v for v, _, _ in plan if not any(line.startswith(v + " ") for line in available)}
    if missing:
        raise ValueError("Missing macOS voices: " + ", ".join(sorted(missing)))
    cache = {}
    for voice, _, cases in plan:
        for request, _, _ in cases:
            if (voice, request) in cache:
                continue
            with tempfile.TemporaryDirectory() as tmp:
                pcm, end = probe.prepare(Path(tmp), voice, request)
            # The reference run allows 133 more 20 ms packets after the last voiced window.
            size = (math.ceil(end * 50) + 133) * probe.PACKET
            cache[voice, request] = pcm[:size], end
    return cache


def item(voice, profile, case, cache):
    request, name, args = case
    pcm, end = cache[voice, request]
    row = dict(voice=voice, profile=profile, request=request, expected=name, arguments=args,
               speech_end_ms=round(end * 1000, 1), pcm_sha256=hashlib.sha256(pcm).hexdigest())
    return row, pcm, end


def passed(row):
    if row["rejected"] or row["unacknowledged_calls"]:
        return False
    calls = row["calls"]
    if row["expected"] is None:
        if row["request"].startswith("Don't"):
            return not calls
        return not calls and row["names_amphionlive"]
    if len(calls) != 1 or calls[0]["name"] != row["expected"]:
        return False
    args = calls[0].get("arguments")
    if args is None:
        return False
    if row["expected"] in ("switch_to_tab", "open_named_link", "open_website"):
        return {k: v.lower() for k, v in args.items()} == {k: v.lower() for k, v in row["arguments"].items()}
    return args == row["arguments"]


def summary(rows):
    commands = [r for r in rows if r["expected"] is not None]
    negative = [r for r in rows if r["request"].startswith("Don't")]
    identity = [r for r in rows if r["expected"] is None and r not in negative]
    times = sorted(r["first_tool_ms"] for r in commands if r["matched"])
    def count(group):
        return [sum(r["matched"] for r in group), len(group)]
    return dict(commands=count(commands), fresh=count([r for r in commands if r["condition"] == "fresh"]),
                continuous=count([r for r in commands if r["condition"] == "continuous"]),
                negated_close=count(negative), named_amphionlive_without_tool=count(identity),
                identity_with_tool=sum(bool(r["calls"]) for r in identity),
                successful_call_ms=dict(min=min(times), median=statistics.median(times),
                                        p90=times[math.ceil(0.90 * len(times)) - 1]) if times else None)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--url", default="ws://127.0.0.1:8768/v1/voice-control")
    cli.add_argument("--smoke", action="store_true", help="Only Samantha, one introduction and five commands")
    cli.add_argument("--prepare-only", action="store_true", help="Check the audio and schemas without a server")
    cli.add_argument("--output", type=Path, required=True, help="New JSON file for this run")
    args = cli.parse_args()
    if args.output.exists():
        cli.error("--output already exists")
    token = os.environ.get("AMPHION_TOKEN")
    if not args.prepare_only and not token:
        cli.error("Set AMPHION_TOKEN to your local VoiceControl key")
    plan = list(sessions(args.smoke))
    try:
        probe.endpoint(args.url)
        profiles = {p: json.loads((BUILD / (p + "-tools.json")).read_text(encoding="utf-8"))
                    for p in ("desktop", "chrome", "finder")}
        cache = prepare(plan)
    except (OSError, ValueError) as exc:
        cli.error(str(exc))
    rows = []
    for index, (voice, profile, cases) in enumerate(plan):
        batch = [item(voice, profile, case, cache) for case in cases]
        condition = "fresh" if len(batch) == 1 else "continuous"
        if args.prepare_only:
            rows.extend(dict(r, condition=condition) for r, _, _ in batch)
            continue
        if index:
            time.sleep(0.13)
        print(f"Session {index + 1}/{len(plan)} · {voice} · {profile}", file=sys.stderr, flush=True)
        results = probe.sequence(args.url, token, probe.MODELS[0], "zh" if voice == "Tingting" else "en",
                                 profiles[profile], batch, condition, True,
                                 catalog=profiles["desktop"], simulate_delegates=True)
        for row in results:
            if row["checkpoint_step"] != 10000:
                raise RuntimeError("Reference replay requires the step-10000 release")
            row["matched"] = passed(row)
            rows.append(row)
    # Include order and app context in the digest. Timing and model outputs are deliberately excluded.
    inputs = [(r["voice"], r["profile"], r["condition"], r["request"], r["pcm_sha256"]) for r in rows]
    result = {"inputs_sha256": digest(inputs), "tools_sha256": {p: digest(s) for p, s in profiles.items()},
              "cases": rows}
    if not args.prepare_only:
        result["summary"] = summary(rows)
    with args.output.open("x", encoding="utf-8") as f:
        print(json.dumps(result, indent=2, ensure_ascii=False), file=f)
    print(json.dumps({k: v for k, v in result.items() if k != "cases"}, indent=2))


if __name__ == "__main__":
    main()
