"""Run the Swift client against the real loopback listener with scripted inference.

Usage: python3 Tests/test_wire.py .build/WireTests
No weights, real microphone, desktop actions or external network are used.
"""

import json
import secrets
import subprocess
import sys
import threading
from pathlib import Path

from websockets.exceptions import ConnectionClosedError
from websockets.sync.client import connect

sys.path.insert(0, str(Path(__file__).resolve().parents[4] / "model_serving" / "voice_control"))
from server import PATH, listener  # noqa: E402


class Script:
    step = 123

    def __init__(self):
        self.closed = threading.Event()
        self.results = []
        self.packets = 0

    def session(self, tools, lang, emit):
        assert lang == "zh"
        assert {t["name"] for t in tools} == {
            "open_app", "scroll", "browser_tab", "browser_navigation", "stop_action", "open_website"
        }
        self.tools, self.emit = tools, emit
        return self

    def reply(self, *parts):
        for text in parts:
            self.emit({"type": "reply.text", "delta": text})
        self.emit({"type": "reply.done", "reason": "eos"})

    def push(self, pcm):
        assert pcm == bytes(640)
        self.packets += 1
        if self.packets == 4:
            self.reply("ready")

    def poll(self):
        pass

    def insert(self, role, text):
        if role == "tool":
            if text.startswith("result failed"):
                self.results.append("failed")
                self.reply("unavailable")
                return
            receipt = json.loads(text)
            self.results.append(receipt["status"])
            if len(self.results) == 1:
                self.reply("已向下", "滚动")
            elif len(self.results) == 2:
                self.reply("cancelled")
            elif len(self.results) == 3:
                self.reply("resumed")
            return
        assert role == "user"
        if text == "interrupt":
            self.emit({"type": "yield", "prob": 0.99, "frame": 7})
            return
        name, args = {
            "向下滚动": ("scroll", {"direction": "down"}),
            "reject": ("scroll", {"direction": "sideways"}),
            "review": ("browser_tab", {"direction": "next"}),
            "continue": ("open_app", {"app": "Notes"}),
            "delegate": ("delegate", {"kind": "task", "text": "Compare the prices in [paste #1]"}),
        }[text]
        self.emit({"type": "tool_call", "call": {"name": name, "arguments": args}, "frame": 5})

    def close(self):
        self.closed.set()


def replay_receipt(url, token, model):
    with connect(url, additional_headers={"Authorization": f"Bearer {token}"}, proxy=None) as ws:
        ws.send(json.dumps({"type": "session.start", "lang": "zh", "session_tools": model.tools}))
        assert json.loads(ws.recv(timeout=3))["type"] == "session.ready"
        ws.send(json.dumps({"type": "input.text", "role": "user", "text": "向下滚动"}))
        call = json.loads(ws.recv(timeout=3))
        receipt = json.dumps({"type": "tool.result", "call_id": call["call_id"], "status": "done"})
        ws.send(receipt)
        ws.send(receipt)
        try:
            ws.recv(timeout=3)
        except ConnectionClosedError as exc:
            assert exc.rcvd and exc.rcvd.code == 1008
        else:
            raise AssertionError("Stale receipt was accepted")


class ContextModel:
    step = 123
    supports_tool_progress = True

    def __init__(self):
        self.apps, self.sessions = [], []

    def session(self, tools, lang, emit, *, tool_progress=False):
        assert tool_progress
        assert lang == "en" and (not self.sessions or self.sessions[-1].closed.is_set())
        names = [t["name"] for t in tools]
        opening = next(t for t in tools if t["name"] == "open_app")
        app = opening["description"].split("Active app is ")[-1].rstrip(".")
        if app == "Chrome":
            assert names[0] == "open_website" and names[-1] == "open_app"
        expected = ["Chrome", "Finder", "Finder", "Finder", "Finder", "Preview", "Chrome", "Chrome", "Chrome"][len(self.apps)]
        assert app == expected and "stop_action" in names
        assert ("open_link" in names) == (app == "Chrome")
        assert ("switch_to_tab" in names) == (app == "Chrome")
        assert ("open_video" in names) == (app == "Chrome")
        assert ("open_named_link" in names) == (app == "Chrome")
        assert ("search_web" in names) == (app == "Chrome")
        assert ("open_folder" in names) == (app == "Finder")
        assert ("finder_view" in names) == (app == "Finder")
        assert ("change_page" in names) == (app == "Preview")
        self.apps.append(app)
        item = ContextSession()
        item.test_idle = len(self.apps) == 1
        item.after_failure = len(self.apps) == 5
        item.app, item.emit = app, emit
        self.sessions.append(item)
        return item


class ContextSession(Script):
    def push(self, pcm):
        assert pcm == bytes(640)
        self.packets += 1
        if self.packets == 3 and self.test_idle:
            self.emit({"type": "tool_call.started", "frame": 1})
            self.emit({"type": "tool_call", "call": {"name": "delegate", "arguments": {
                "kind": "task", "text": "An unsolicited task"}}, "frame": 1})
            return
        if self.packets == 3 and not self.after_failure:
            self.reply(self.app)

    def insert(self, role, text):
        if self.test_idle and role == "tool":
            assert text == "result stopped"
            self.results.append("stopped")
            self.reply(self.app)
            return
        if self.app == "Chrome" and role == "user" and text == "begin":
            self.emit({"type": "tool_call.started", "frame": 4})
            return
        assert self.app == "Finder"
        if role == "tool":
            if text.startswith("result failed"):
                self.results.append("failed")
                self.reply("Incorrect completion")
                return
            assert json.loads(text)["status"] == "stopped"
            self.results.append("stopped")
            return
        assert role == "user"
        if text == "blocked":
            self.emit({"type": "tool_call", "call": {"name": "delegate", "arguments": {"kind": "task", "text": "Check prices"}}, "frame": 7})
            return
        if text == "review launch":
            self.emit({"type": "tool_call.started", "frame": 4})
            self.emit({"type": "tool_call", "call": {"name": "open_app", "arguments": {"app": "Chrome"}}, "frame": 5})
            return
        assert text == "still connected"
        self.reply("ack")


def context_wire(binary):
    model = ContextModel()
    token = secrets.token_urlsafe()
    with listener(model, token, 0) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        env = dict(WIRE_TEST="1", PROFILE_TEST="1", AMPHION_TOKEN=token, AMPHION_PORT=str(server.socket.getsockname()[1]))
        # The test turns on the preference but never approves a screen share.
        env.update(AMPHION_VISION_URL="http://127.0.0.1:1/test", AMPHION_VISION_MODEL="offline")
        subprocess.run([str(Path(binary).resolve())], env=env, check=True, timeout=20)
        assert model.apps == ["Chrome", "Finder", "Finder", "Finder", "Finder", "Preview", "Chrome", "Chrome", "Chrome"]
        assert model.sessions[0].results == ["stopped"]
        assert model.sessions[1].results == model.sessions[2].results == ["stopped"]
        assert model.sessions[3].results == ["failed"]
        assert all(s.closed.wait(3) and (s.packets >= 3 or s.after_failure) for s in model.sessions)
    thread.join(timeout=3)
    print("PASS one Swift ↔ Python socket · focus coalescing, stale actions, app tools, continuous audio, return to Chrome")


class SyntheticVoice(Script):
    def session(self, tools, lang, emit):
        item = Script()
        item.emit = emit
        item.push = lambda pcm: self.audio(item, pcm)
        return item

    def audio(self, item, pcm):
        assert pcm == bytes([1]) * 640
        self.packets += 1
        item.reply("I'm ", "AmphionLive.")


def start_voice(binary):
    model = SyntheticVoice()
    token = secrets.token_urlsafe()
    with listener(model, token, 0) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        env = dict(WIRE_TEST="1", MIC_TEST="1", AMPHION_TOKEN=token, AMPHION_PORT=str(server.socket.getsockname()[1]))
        subprocess.run([str(Path(binary).resolve())], env=env, check=True, timeout=15)
        assert model.packets == 1
    thread.join(timeout=3)
    print("PASS Start voice with synthetic input, visible reply, avatar envelope, disconnect and denied mic")


class SiteScript(Script):
    def session(self, tools, lang, emit):
        assert lang == "en" and "open_website" in {t["name"] for t in tools}
        self.emit = emit
        return self

    def insert(self, role, text):
        if role == "tool":
            self.results.append(json.loads(text)["status"])
            if len(self.results) == 2:
                self.reply("both complete")
            if len(self.results) == 4:
                self.reply("both stopped")
            return
        site = {"open first": "GitHub", "and open another": "YouTube"}[text]
        if site == "YouTube":
            self.emit({"type": "yield", "prob": 0.98, "frame": 4})
        self.emit({"type": "tool_call", "call": {"name": "open_website", "arguments": {"site": site}}, "frame": 5})


def site_wire(binary):
    model, token = SiteScript(), secrets.token_urlsafe()
    with listener(model, token, 0) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        env = dict(WIRE_TEST="1", SITE_TEST="1", AMPHION_TOKEN=token, AMPHION_PORT=str(server.socket.getsockname()[1]))
        subprocess.run([str(Path(binary).resolve())], env=env, check=True, timeout=20)
        assert model.closed.wait(3) and model.results == ["done", "done", "stopped", "stopped"]
    thread.join(timeout=3)
    print("PASS queued site opens over WebSocket, yield during approval, separate receipts and Stop")


def main(binary):
    model = Script()
    token = secrets.token_urlsafe()
    with listener(model, token, 0) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        port = server.socket.getsockname()[1]
        env = dict(WIRE_TEST="1", AMPHION_TOKEN=token, AMPHION_PORT=str(port))
        subprocess.run([str(Path(binary).resolve())], env=env, check=True, timeout=20)
        assert model.closed.wait(3)
        assert model.results == ["done", "stopped", "done", "failed"] and model.packets >= 4
        replay_receipt(f"ws://127.0.0.1:{port}{PATH}", token, model)
        assert model.results == ["done", "stopped", "done", "failed", "done"]
    thread.join(timeout=3)
    print("PASS Swift ↔ Python handshake, silent PCM, typed input, direct tool, reply deltas, "
          "rejection, yield during approval, recovery, failed delegation and stale receipt")


if __name__ == "__main__":
    main(sys.argv[1])
    context_wire(sys.argv[1])
    start_voice(sys.argv[1])
    site_wire(sys.argv[1])
