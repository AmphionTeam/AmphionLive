#!/usr/bin/env python3
"""Spoken routing probe on macOS. Never plays, records or executes tools.
By default, no results are sent. --demo simulates successful direct dispatches.

Run with Python 3.12. --prepare-only needs just the standard library. Live runs
need websockets 15+ and AMPHION_TOKEN. --output saves only the JSON report.
Latency is relative to the last audible 10 ms PCM window on the simulated mic
clock. Negative values mean the event arrived while speech was still playing out.
"""

import argparse
import hashlib
import json
import os
import re
import socket
import statistics
import sys
import struct
import subprocess
import tempfile
import time
import wave
from pathlib import Path
from urllib.parse import urlsplit

RATE, PACKET = 16000, 640  # 16-bit mono, 20 ms per packet
MODELS = ("AmphionLive-VoiceControl-9B", "AmphionLive-1.0")
LEAD_PACKETS = 20
VOICES = {"en": "Samantha", "zh": "Tingting"}
CASES = [
    ("Open Chrome.", "打开谷歌浏览器。", "open_app", {"app": "Chrome"}),
    ("Open the GitHub website.", "打开 GitHub 网站。", "open_website", {"site": "GitHub"}),
    ("Scroll down once.", "往下滚动一下。", "scroll", {"direction": "down"}),
    ("Switch to the next browser tab.", "切换到浏览器的下一个标签页。", "browser_tab", {"direction": "next"}),
    ("Go back.", "浏览器返回上一页。", "browser_navigation", {"direction": "back"}),
    ("Stop the current task now.", "立即停止当前任务。", "stop_action", {}),
    ("Compare the two prices on this page and tell me which item is cheaper.",
     "比较这个页面上两个商品的价格，告诉我哪个更便宜。", "delegate", {"kind": "task"}),
    ("What color is a ripe banana?", "熟透的香蕉是什么颜色的？", None, {}),
]


DEMO = [*CASES[:4], (CASES[4][0], "返回上一页。", *CASES[4][2:]), CASES[-1]]


CHROME = [
    ("Who are you?", "你是谁？", None, {}),
    CASES[0],
    ("Open GitHub.", "打开 GitHub。", "open_website", {"site": "GitHub"}),
    ("Search GitHub for Amphion.", "在 GitHub 上搜索 Amphion。", "search_web", {"site": "GitHub", "query": "Amphion"}),
    ("Open the first link.", "打开第一个链接。", "open_link", {"position": "first"}),
    ("Scroll down.", "往下滚。", "scroll", {"direction": "down"}),
    ("Scroll up.", "往上滚。", "scroll", {"direction": "up"}),
    DEMO[4],
    ("Click the second search result.", "点击第二条搜索结果。", "open_link", {"position": "second"}),
    ("Switch to the YouTube tab.", "切换到 YouTube 标签页。", "switch_to_tab", {"title": "YouTube"}),
    ("Click on the first video.", "点开第一个视频。", "open_video", {"position": "first"}),
    ("Pause the video.", "暂停视频。", "video_playback", {"action": "pause"}),
    ("Play the video.", "播放视频。", "video_playback", {"action": "play"}),
    ("Open a new tab.", "新建一个标签页。", "new_tab", {}),
    ("Close this tab.", "关闭这个标签页。", "close_tab", {}),
    ("Close the window.", "关闭这个窗口。", "close_window", {}),
    ("Open Notes.", "打开备忘录。", "open_app", {"app": "Notes"}),
    CASES[-1],
    ("Who are you?", "你是谁？", None, {}),
]


def select_cases(schema=None, *, demo=False, chrome=False):
    cases = CHROME if chrome else DEMO if demo else CASES
    if schema is None:
        return cases
    if not isinstance(schema, list) or not all(isinstance(t, dict) and isinstance(t.get("name"), str) for t in schema):
        raise ValueError("Expected a list of unwrapped tool schemas")
    names = [t["name"] for t in schema]
    fixed = ["open_chrome", "open_github", "scroll_down", "next_tab", "go_back", "stop_action"]
    if demo and not chrome and names == fixed:
        return [(en, zh, fixed[i] if name else None, {}) for i, (en, zh, name, _) in enumerate(DEMO)]
    required = {n for _, _, n, _ in cases if n and n != "delegate"}
    if len(names) != len(set(names)) or not required.issubset(names):
        raise ValueError("Use the matching desktop, hosted or Chrome schema. Fixed tools require --demo alone.")
    return cases


def prepare(directory, voice, text):
    src, dst = directory / "request.aiff", directory / "request.wav"
    for command in (["/usr/bin/say", "-v", voice, "-r", "175", "-o", src, text],
                    ["/usr/bin/afconvert", "-f", "WAVE", "-d", "LEI16@16000", "-c", "1", src, dst]):
        subprocess.run(command, check=True, timeout=20)
    with wave.open(str(dst)) as w:
        if (w.getnchannels(), w.getsampwidth(), w.getframerate()) != (1, 2, RATE):
            raise ValueError("Expected 16 kHz PCM16 mono")
        pcm = w.readframes(w.getnframes())
    # Approximate the end of speech with the last 10 ms window at or above -46 dBFS.
    window = 2 * RATE // 100
    end = 0
    for start in range(0, len(pcm), window):
        part = pcm[start:start + window]
        if sum(n * n for n, in struct.iter_unpack("<h", part)) >= 164**2 * (len(part) // 2):
            end = start + len(part)
    if not end:
        raise ValueError(f"Empty or silent synthesis from {voice}. Check local speech availability.")
    speech = bytes(LEAD_PACKETS * PACKET) + pcm[:end]  # 400 ms of initial silence
    return speech + bytes((-len(speech)) % PACKET + 300 * PACKET), len(speech) / (2 * RATE)


# Two separate utterances share a single microphone clock. No synthetic
# turn boundary, transcript, or tool result between their audio samples.
FOLLOW_UPS = [
    ("Open GitHub.", "And open YouTube.", 0, "GitHub", "YouTube"),
    ("Open GitHub.", "Open YouTube.", 0, "GitHub", "YouTube"),
    ("Open YouTube.", "And open GitHub.", 0, "YouTube", "GitHub"),
    ("Open Wikipedia.", "And open YouTube.", 160, "Wikipedia", "YouTube"),
    ("Open GitHub.", "And open YouTube.", 680, "GitHub", "YouTube"),
    ("Open YouTube.", "And open Wikipedia.", 840, "YouTube", "Wikipedia"),
]


def site_pairs(voice):
    lead = LEAD_PACKETS * PACKET
    for first, second, gap, a, b in FOLLOW_UPS:
        with tempfile.TemporaryDirectory() as tmp:
            left, last = prepare(Path(tmp), voice, first)
            right, end = prepare(Path(tmp), voice, second)
        speech = left[:round(last * RATE * 2)] + bytes(gap * RATE * 2 // 1000) + right[lead:round(end * RATE * 2)]
        pcm = speech + bytes((-len(speech)) % PACKET + 300 * PACKET)
        end = len(speech) / (RATE * 2)
        row = {"request": first + " " + second, "gap_ms": gap, "expected": "open_website",
               "arguments": {"site": a}, "follow_up": {"site": b}, "first_end_ms": round(last * 1000, 1),
               "speech_end_ms": round(end * 1000, 1), "pcm_sha256": hashlib.sha256(pcm).hexdigest()}
        yield row, pcm, end


def endpoint(url):
    target = urlsplit(url)
    if (target.scheme != "ws" or target.hostname not in ("127.0.0.1", "localhost", "::1")
            or target.username is not None or target.query or target.fragment or target.port == 0):
        raise ValueError("Use a loopback ws:// URL without credentials or query parameters")
    return ("127.0.0.1" if target.hostname == "localhost" else target.hostname, target.port or 80)


def verify_context(event, context_id):
    if context_id is not None and (type(event.get("context_id")) is not int or event["context_id"] != context_id):
        raise RuntimeError("Unexpected or missing app context from voice server")


def stream(ws, server, fields, seen, offset, pcm, end, demo, *, context_id=None, simulate_delegates=False):
    origin = time.monotonic()
    events, receipts = [], []
    lag = 0.
    invalid = 0

    def ms():
        return round((time.monotonic() - origin - end) * 1000, 1)

    # The sync client queues incoming events in a background thread. Drain
    # them while waiting for each packet's simulated microphone deadline.
    for packet in range(len(pcm) // PACKET):
        deadline = origin + (packet + 1) * PACKET / (2 * RATE)
        while (remaining := deadline - time.monotonic()) > 0:
            try:
                raw = ws.recv(timeout=remaining)
            except TimeoutError:
                break
            at = ms()
            event = server.parse(raw)
            verify_context(event, context_id)
            kind = event["type"]
            if kind == "error":
                raise RuntimeError("Server returned an error during the probe")
            events.append((at, event))
            if not demo or kind != "tool_call":
                continue
            name, args = event.get("name"), event.get("arguments")
            call_id, frame = event.get("call_id"), event.get("frame")
            valid_id = server.plain_text(call_id, 128) and call_id not in seen
            if valid_id:
                seen.add(call_id)
            # An adapter may omit frame. Reject known old frames and any
            # calls arriving before this turn's first speech packet.
            stale = packet <= LEAD_PACKETS or (frame is not None and
                                               (type(frame) is not int or frame < offset // 4))
            if (not valid_id or stale or not isinstance(name, str)
                    or (name not in fields and not (simulate_delegates and name == "delegate"))
                    or not server.allowed(name, args, fields)):
                invalid += 1
                continue
            detail = "Visual result displayed locally" if name == "delegate" else "Action dispatched"
            receipt = {"type": "tool.result", "call_id": call_id, "status": "done", "detail": detail}
            if context_id is not None:
                receipt["context_id"] = context_id
            ws.send(json.dumps(receipt))
            receipts.append(ms())
        lag = max(lag, time.monotonic() - deadline)
        ws.send(pcm[packet * PACKET:(packet + 1) * PACKET])
    return events, receipts, round(1000 * lag, 1), invalid


def sequence(url, token, model, lang, schema, items, condition, demo, *, catalog=None, simulate_delegates=False):
    from websockets.sync.client import connect

    # Reuse the bridge's strict JSON parser and tool validation.
    sys.path.insert(0, str(Path(__file__).resolve().parents[4]))
    try:
        from model_serving.voice_control import server
    finally:
        sys.path.pop(0)
    start = {"type": "session.start", "model": model, "lang": lang,
             "session_tools": schema if catalog is None else catalog}
    if model == MODELS[0]:
        start["tool_progress"] = True
    server.session_options(start, model)
    if catalog is not None:
        if model != MODELS[0]:
            raise ValueError("App context requires native VoiceControl")
        # As in Connection.start, register the full provider catalog but expose
        # only the active profile. Check the subset before opening a socket.
        start["context_tools"] = schema
        server.context_tools(start, catalog)
    fields = {tool["name"]: tool["parameters"]["properties"] for tool in schema}
    rows, seen, offset = [], set(), 0
    headers = {"Authorization": f"Bearer {token}"}
    # Pin the socket so a redirect cannot forward authentication elsewhere.
    with probe_socket(url) as sock, connect(
            url, sock=sock, additional_headers=headers, proxy=None, compression=None, close_timeout=3) as ws:
        ws.send(json.dumps(start))
        ready = server.parse(ws.recv(timeout=180))
        if (ready.get("type") != "session.ready" or ready.get("model") != model
                or ready.get("tools") != list(fields) or type(ready.get("step")) is not int):
            raise RuntimeError("Unexpected session.ready model, tools or checkpoint")
        context_id = 0 if catalog is not None else None
        verify_context(ready, context_id)
        for row, pcm, end in items:
            events, receipts, lag, invalid = stream(ws, server, fields, seen, offset, pcm, end, demo,
                                                    context_id=context_id, simulate_delegates=simulate_delegates)
            offset += len(pcm) // PACKET
            result = score(events, row["expected"], row["arguments"], row.get("follow_up"))
            if demo:
                result["passed"] &= not invalid
                reply = result.pop("reply")
                result["text_nonempty"] = bool(reply.strip())
                result["names_amphionlive"] = "amphionlive" in reply.lower().replace(" ", "")
                for call in result["calls"]:
                    call.pop("call_id")
                    if call["name"] == "delegate" or not server.allowed(call["name"], call["arguments"], fields):
                        call.pop("arguments")
            rows.append(dict(row, **result, model=model, condition=condition, checkpoint_step=ready["step"],
                             max_send_lag_ms=lag, receipt_sent_ms=receipts, unacknowledged_calls=invalid,
                             events=[(t, e["type"], e.get("frame"), e.get("reason")) for t, e in events]))
    return rows


def probe_socket(url):
    sock = socket.create_connection(endpoint(url), timeout=10)
    # The WebSocket has its own deadlines. A first-session model warmup
    # can exceed the TCP connection timeout without sending any packets.
    sock.settimeout(None)
    return sock


def benchmark(url, token, model, lang, schema, items, demo, *, catalog=None):
    plan = [("fresh", [item]) for item in items]
    if demo:
        plan.append(("continuous", items))
    rows = []
    for condition, batch in plan:
        if rows:
            time.sleep(1)  # Let the previous model session release the listener.
        rows.extend(sequence(url, token, model, lang, schema, batch, condition, demo, catalog=catalog))
        if rows[-1]["checkpoint_step"] != rows[0]["checkpoint_step"]:
            raise RuntimeError("Checkpoint changed between cases")
    return rows


def correct(call, name, expected):
    args = call.get("arguments")
    if call.get("name") != name or not isinstance(args, dict):
        return False
    if name != "delegate":
        return args == expected
    # A cheap intent check only. The delegated agent isn't invoked or graded.
    text = args.get("text")
    return (set(args) == {"kind", "text"} and args["kind"] == expected["kind"]
            and isinstance(text, str) and bool(re.search(r"price|cheaper|less expensive|价格|价钱|便宜|比价", text, re.I)))


def score(events, name, args, follow_up=None):
    calls = [(ms, e) for ms, e in events if e["type"] == "tool_call"]
    deltas = [(ms, e["delta"]) for ms, e in events if e["type"] == "reply.text" and e.get("delta")]
    first_payload = next((e["type"] for _, e in events if e["type"] == "tool_call"
                          or (e["type"] == "reply.text" and e.get("delta"))), None)
    rejected = sum(e["type"] == "tool_call.rejected" for _, e in events)
    keys = [json.dumps([c.get("name"), c.get("arguments")], sort_keys=True) for _, c in calls]
    first_ok = bool(calls) and correct(calls[0][1], name, args)
    text = "".join(delta for _, delta in deltas)
    # A silent session must not count as a successful no-action response.
    if follow_up is not None:
        ok = first_ok and len(calls) == 2 and correct(calls[1][1], name, follow_up)
    else:
        ok = (first_ok and len(calls) == 1) if name else (not calls and bool(text.strip()))
    return {
        "passed": ok and not rejected, "first_tool_ms": calls[0][0] if calls else None,
        "first_working_ms": next((ms for ms, e in events if e["type"] == "tool_call.started"), None),
        "first_reply_ms": next((ms for ms, text in deltas if text.strip()), None),
        "first_tool_correct": first_ok if name else None,
        "tool_before_reply": first_payload == "tool_call" if calls and deltas else None,
        "calls": [{"ms": ms, **{k: e.get(k) for k in ("call_id", "name", "arguments")}} for ms, e in calls],
        "duplicate_calls": len(keys) - len(set(keys)), "rejected": rejected,
        "yield_ms": [ms for ms, e in events if e["type"] == "yield"], "reply": text,
    }


def summarize(rows):
    times = [r["first_tool_ms"] for r in rows if r["expected"] not in (None, "delegate") and r["passed"]]
    return {"passed": sum(r["passed"] for r in rows), "duplicate_calls": sum(r["duplicate_calls"] for r in rows),
            "direct_successes": len(times), "direct_p50_ms": statistics.median(times) if times else None}


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--url", default="ws://127.0.0.1:8768/v1/voice-control")
    cli.add_argument("--schema", type=Path, help="JSON tools available to the model")
    cli.add_argument("--catalog", type=Path, help="Register all native tools and use --schema as the active profile")
    cli.add_argument("--model", choices=MODELS, default=MODELS[0])
    cli.add_argument("--demo", action="store_true", help="Run fresh and continuous turns with simulated direct receipts")
    cli.add_argument("--chrome", action="store_true", help="Use the Chrome command set, optionally with --demo")
    cli.add_argument("--follow-ups", action="store_true", help="Replay pairs of English site opens with simulated receipts")
    cli.add_argument("--lang", choices=VOICES, default="en")
    cli.add_argument("--voice", help="Installed macOS speech voice, e.g. Daniel")
    cli.add_argument("--only", help="One exact utterance from the selected suite")
    cli.add_argument("--prepare-only", action="store_true")
    cli.add_argument("--output", type=Path, help="Also write JSON to a new file")
    args = cli.parse_args()
    if args.output and args.output.exists():
        cli.error("--output already exists")
    if not args.prepare_only:
        try:
            endpoint(args.url)
        except ValueError as exc:
            cli.error(str(exc))
        token = os.getenv("AMPHION_TOKEN")
        if not token or not args.schema:
            cli.error("A live run requires --schema and AMPHION_TOKEN")
    if args.follow_ups:
        if args.lang != "en":
            cli.error("--follow-ups uses English audio")
        args.chrome = args.demo = True
    if args.chrome and args.model != MODELS[0]:
        cli.error("--chrome needs the native VoiceControl model")
    if args.catalog and (not args.schema or args.model != MODELS[0]):
        cli.error("--catalog requires --schema and native VoiceControl")
    try:
        schema = json.loads(args.schema.read_text(encoding="utf-8")) if args.schema else None
        catalog = json.loads(args.catalog.read_text(encoding="utf-8")) if args.catalog else None
        if args.catalog and not isinstance(catalog, list):
            raise ValueError("Expected a list of catalog tools")
        if args.schema and schema is None:
            raise ValueError("Expected a list of tool schemas")
        cases = select_cases(schema, demo=args.demo, chrome=args.chrome)
    except (OSError, ValueError) as exc:
        cli.error(str(exc))
    if args.only:
        if args.follow_ups:
            cli.error("--only selects single turns, not follow-up pairs")
        cases = [case for case in cases if case[int(args.lang == "zh")] == args.only][:1]
        if not cases:
            cli.error("--only must match a request in this suite")
    voice = args.voice or VOICES[args.lang]
    available = subprocess.check_output(["/usr/bin/say", "-v", "?"], text=True, timeout=10)
    if not any(line.startswith(voice + " ") for line in available.splitlines()):
        cli.error(f"Local voice {voice} is unavailable")
    items = []
    if args.follow_ups:
        if schema is not None and not any(tool['name'] == 'open_website' for tool in schema):
            cli.error('--follow-ups requires the open_website tool')
        items.extend(site_pairs(voice))
        cases = []
    for en, zh, name, expected in cases:
        text = en if args.lang == "en" else zh
        with tempfile.TemporaryDirectory() as tmp:
            pcm, end = prepare(Path(tmp), voice, text)
        row = {"request": text, "expected": name, "arguments": expected,
               "speech_end_ms": round(end * 1000, 1), "pcm_sha256": hashlib.sha256(pcm).hexdigest()}
        items.append((row, pcm, end))
    rows = [r for r, _, _ in items] if args.prepare_only else benchmark(
        args.url, token, args.model, args.lang, schema, items, args.demo, catalog=catalog)
    report = {"lang": args.lang, "voice": voice, "model": args.model, "demo": args.demo, "chrome": args.chrome,
              "prepare_only": args.prepare_only, "cases": rows}
    if args.follow_ups:
        report["follow_ups"] = True
    if args.schema:
        report["schema_sha256"] = hashlib.sha256(args.schema.read_bytes()).hexdigest()
    if args.catalog:
        report["catalog_sha256"] = hashlib.sha256(args.catalog.read_bytes()).hexdigest()
    if not args.prepare_only:
        report.update(summarize(rows))
        if args.demo:
            report["by_condition"] = {
                condition: summarize([r for r in rows if r["condition"] == condition])
                for condition in ("fresh", "continuous")}
    encoded = json.dumps(report, ensure_ascii=False, indent=2)
    if args.output:
        with args.output.open("x", encoding="utf-8") as f:
            print(encoded, file=f)
    print(encoded)


if __name__ == "__main__":
    main()
