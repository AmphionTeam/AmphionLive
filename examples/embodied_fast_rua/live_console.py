"""Loopback-only, single-scene console. No video file, replay endpoint or remote code input."""

import argparse
import json
import os
import queue
import socket
import tempfile
import threading
import time
import traceback
from collections import deque
from datetime import UTC, datetime
from http import HTTPStatus
from pathlib import Path

from websockets.exceptions import ConnectionClosed
from websockets.sync.server import serve

import duplex_fastrua_bridge as bridge
import voice_inputs as voice
from live_episode import play

D = Path(__file__).resolve().parent
CLOCK = time.monotonic
WEB = D / "web"


def port_number(value):
    port = int(value)
    if not 1 <= port <= 65535:
        raise argparse.ArgumentTypeError("Expected a TCP port from 1 to 65535")
    return port


def options(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--port",
        type=port_number,
        default=0,
        help="Local console port (default: automatic)",
    )
    parser.add_argument("--speech-port", type=port_number, default=8765)
    parser.add_argument("--gateway-port", type=port_number, default=48710)
    parser.add_argument("--sam-port", type=port_number, default=18300)
    return parser.parse_args(argv)


def job(fn, *a):
    t = threading.Thread(target=fn, args=a, daemon=True)
    t.start()
    return t


def encode(d):
    return json.dumps(d, ensure_ascii=False, separators=(",", ":"))


def respond(ws, req):
    port = ws.local_address[1]
    hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
    if req.headers.get_all("Host") not in [[host] for host in hosts]:
        return ws.respond(HTTPStatus.FORBIDDEN, "Invalid host")
    if req.path == "/live":
        if req.headers.get_all("Origin") != ["http://" + req.headers["Host"]]:
            return ws.respond(HTTPStatus.FORBIDDEN, "Invalid origin")
        return None
    files = {
        "/": ("index.html", "text/html"),
        "/ui.js": ("ui.js", "text/javascript"),
        "/meter.js": ("meter.js", "text/javascript"),
    }
    if req.path not in files:
        return ws.respond(HTTPStatus.NOT_FOUND, "Not found")
    name, mime = files[req.path]
    response = ws.respond(HTTPStatus.OK, (WEB / name).read_text(encoding="utf8"))
    del response.headers["Content-Type"]
    response.headers["Content-Type"] = mime + "; charset=utf-8"
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Permissions-Policy"] = "microphone=(self), camera=()"
    return response


class Hub:
    def __init__(self, config):
        self.config = config
        self.prompts = all(
            (voice.DIRECTORY / (key + ".wav")).is_file() for key in voice.SCRIPTS
        )
        if self.prompts:
            for key in voice.SCRIPTS:
                voice.clip(key)
        self.lock = threading.RLock()
        self.clients = set()
        self.state = {"phase": "boot", "title": "连接模型服务"}
        self.last = None
        self.active = None
        self.next = queue.Queue(1)
        self.next.put("reset")

    def publish(self, msg):
        with self.lock:
            for q in self.clients.copy():
                try:
                    q.put_nowait(msg)
                except queue.Full:
                    while True:
                        try:
                            q.get_nowait()
                        except queue.Empty:
                            break
                    q.put(None)

    def update(self, **kw):
        with self.lock:
            self.state.update(kw)
            self.publish(encode(kw))

    def serve(self, ws):
        q = queue.Queue(160)
        with self.lock:
            if self.clients:
                ws.close(1013, "One operator at a time")
                return
            self.clients.add(q)
            q.put(encode(self.state))
            if self.last:
                q.put(self.last)

        def send():
            try:
                while (x := q.get()) is not None:
                    ws.send(x)
            except ConnectionClosed:
                pass
            finally:
                ws.close()

        job(send)
        try:
            for raw in ws:
                a = self.active
                if isinstance(raw, bytes):
                    if (
                        a
                        and a.owner == ws
                        and len(raw) == len(voice.ZERO)
                        and a.running
                        and not a.finished.is_set()
                    ):
                        a.pcm.append(raw)
                    continue
                if raw not in (
                    "auto",
                    "switch",
                    "carry",
                    "start",
                    "bowl",
                    "change",
                    "encourage",
                    "stop",
                    "mic",
                    "off",
                    "abort",
                    "reset",
                    "manual",
                ):
                    continue
                with self.lock:
                    if a is not self.active:
                        continue
                    if not self.prompts and raw not in (
                        "mic",
                        "off",
                        "abort",
                        "reset",
                        "manual",
                    ):
                        continue
                    if raw == "off" and a and a.owner == ws:
                        a.owner = None
                        a.pcm.clear()
                        self.update(mic=False)
                    elif raw in ("abort", "reset") and a and not a.finished.is_set():
                        if raw == "reset":
                            a.restart = True
                        a.abort()
                    elif raw == "manual" and a and a.running:
                        a.automatic = False
                        self.update(automatic=False)
                    elif a and not a.finished.is_set() and a.accept:
                        if (
                            raw in ("auto", "switch", "carry", "start", "bowl", "mic")
                            and not a.running
                        ):
                            a.begin(raw, ws)
                        elif raw == "mic" and a.owner is None and a.running:
                            a.owner = ws
                            a.automatic = False
                            self.update(mic=True, automatic=False)
                        elif (
                            raw in ("start", "bowl", "change", "encourage", "stop")
                            and a.running
                        ):
                            a.automatic = False
                            self.update(automatic=False)
                            a.cue(raw)
                    elif (
                        self.state.get("phase") in ("done", "error")
                        and raw
                        in (
                            "auto",
                            "switch",
                            "carry",
                            "start",
                            "bowl",
                            "reset",
                        )
                        and self.next.empty()
                    ):
                        self.next.put(raw)
        except ConnectionClosed:
            pass
        finally:
            with self.lock:
                self.clients.discard(q)
                if not q.full():
                    q.put(None)
                a = self.active
                if a and a.running and not a.finished.is_set():
                    a.abort()
                if a and a.owner == ws:
                    a.owner = None
                    a.pcm.clear()
                    self.update(mic=False)

    def loop(self):
        while True:
            initial = self.next.get()
            a = Scene(self)
            with self.lock:
                self.last = None
                self.active = a
                self.state = {}
                self.update(
                    reset=True,
                    prompts=self.prompts,
                    id=a.root.name,
                    phase="boot",
                    title="正在检查模型服务",
                    events=[],
                    mic=False,
                    scenario="carry" if initial == "carry" else "auto",
                    automatic=initial in ("auto", "switch", "carry"),
                )
                self.state.pop("reset", None)
            try:
                for label, port in [
                    ("SAM3", self.config.sam_port),
                    ("Fast-RUA", self.config.gateway_port),
                    ("AmphionLive", self.config.speech_port),
                ]:
                    self.update(title="正在检查 " + label)
                    try:
                        with socket.create_connection(("127.0.0.1", port), timeout=3):
                            pass
                    except OSError as exc:
                        raise RuntimeError(
                            f"{label} unavailable. Start it, then reset."
                        ) from exc
                self.update(title="正在加载 LIBERO-PRO 场景")
                with (
                    tempfile.TemporaryDirectory() as tmp,
                    socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as sock,
                ):
                    os.environ["LIVE_IMAGE_SOCKET"] = tmp + "/state"
                    os.environ["LIVE_STEP_LOG"] = str(a.root / "steps.jsonl")
                    sock.bind(os.environ["LIVE_IMAGE_SOCKET"])
                    sock.settimeout(0.25)
                    th = job(a.images, sock)
                    try:
                        play(a, initial)
                    finally:
                        a.finished.set()
                        th.join(1)
                if a.error:
                    raise RuntimeError(a.error)
                self.update(
                    phase="done",
                    title=a.result or "本轮结束",
                    mic=False,
                    automatic=False,
                )
            except Exception as e:  # noqa: BLE001 - isolate episode failures and allow reset
                traceback.print_exc()
                a.finished.set()
                self.update(
                    phase="error",
                    title="运行失败 · " + str(e)[:150],
                    mic=False,
                    automatic=False,
                )
            finally:
                a.accept = False
                a.file.close()
                if a.restart and self.next.empty():
                    self.next.put("reset")


class Scene:
    def __init__(self, hub):
        self.h = hub
        self.root = D / "outputs" / datetime.now(UTC).strftime("run_%Y%m%d_%H%M%S_%f")
        self.root.mkdir(mode=0o700, parents=True)
        self.file = (self.root / "events.jsonl").open("x", buffering=1)
        self.finished = threading.Event()
        self.start = threading.Event()
        self.commands = queue.Queue()
        self.halted = False
        self.clips = queue.Queue()
        self.stop_cue = threading.Event()
        self.pcm = deque(maxlen=10)
        self.owner = None
        self.running = self.accept = self.automatic = self.restart = False
        self.t0 = None
        self.result = self.error = ""
        self.step = 0
        self.scenario = "manual"
        self.canceled = False
        self.lastpic = -1
        self.lastspeech = None

    def log(self, event, **data):
        with self.h.lock:
            now = CLOCK()
            entry = dict(
                event=event,
                time=now,
                elapsed=round(now - self.t0, 3) if self.t0 else 0,
                step=self.step,
                **data,
            )
            if not self.file.closed:
                print(encode(entry), file=self.file)
            if "info" in data:
                events = (self.h.state["events"] + [entry])[-30:]
                self.h.update(events=events)

    def images(self, sock):
        while not self.finished.is_set():
            try:
                b = sock.recv(240000)
            except TimeoutError:
                continue
            if b[:1] == b"T":
                d = json.loads(b[1:])
                self.step = d["step"]
                self.h.update(tick=d)
            elif b[:1] == b"J":
                j, _ = b[1:].split(b"\n", 1)
                r = json.loads(j)
                if r["step"] <= self.lastpic:
                    continue
                self.lastpic = r["step"]
                self.log(
                    "camera",
                    frame=self.lastpic,
                    source=r["stamp"],
                    age=round((CLOCK() - r["stamp"]) * 1000, 1),
                )
                with self.h.lock:
                    self.h.last = b
                    self.h.publish(b)
            else:
                self.error = "相机渲染失败"
                self.abort()

    def ready(self, initial):
        self.accept = True
        self.h.update(phase="ready", title="就绪 · 选择演示或开启麦克风")
        if initial != "reset":
            self.begin(initial, None)

    def begin(self, name, ws):
        if self.running:
            return
        self.running = True
        self.t0 = CLOCK()
        self.scenario = name
        self.automatic = name in ("auto", "switch", "carry")
        self.owner = ws if name == "mic" else None
        self.h.update(
            phase="listening",
            title="正在接通 AmphionLive",
            mic=self.owner is not None,
            scenario=name,
            automatic=self.automatic,
        )
        self.log("session", scenario=name)
        if name != "mic":
            self.cue(
                {"auto": "start", "switch": "start", "carry": "bowl"}.get(name, name)
            )
        self.start.set()

    def cue(self, name):
        if name == "stop":
            self.stop_cue.set()
            while not self.clips.empty():
                try:
                    self.clips.get_nowait()
                except queue.Empty:
                    break
        if self.clips.qsize() < 2:
            self.clips.put(name)

    def abort(self):
        if self.canceled or self.result:
            return
        self.canceled = True
        self.accept = False
        self.automatic = False
        self.h.update(phase="hold", title="已请求停止 · 等待控制器", automatic=False)
        self.start.set()
        self.dispatch(bridge.BargeInCommand("HARD_ABORT", "", "panel"))

    def dispatch(self, c):
        with self.h.lock:
            if self.finished.is_set() or self.result or self.halted:
                return
            self._dispatch(c)

    def _dispatch(self, c):
        if c.kind == "HARD_ABORT":
            self.halted = True
            self.accept = False
            while True:
                try:
                    self.commands.get_nowait()
                except queue.Empty:
                    break
            self.automatic = False
            self.h.update(automatic=False, route=c.kind, halted=True)
        if c.kind in ("SPEECH_HOLD", "HOT_PATCH"):
            self.h.update(route=c.kind)
        self.log(
            "dispatch", kind=c.kind, source=c.source, info=c.kind + " · " + c.source
        )
        if c.kind == "QUEUE_NEXT":
            self.log("deferred", info="本演示只执行当前单个场景")
            return
        self.commands.put(c)

    def heartbeat(self):
        while not self.finished.wait(0.4):
            if self.t0 and not self.result:
                self.h.update(wall=round(CLOCK() - self.t0, 2))


def main():
    config = options()
    hub = Hub(config)
    with serve(
        hub.serve,
        "127.0.0.1",
        config.port,
        process_request=respond,
        compression=None,
        max_size=4096,
    ) as http:
        job(hub.loop)
        print(
            "Fast-RUA console listening on local port",
            http.socket.getsockname()[1],
            flush=True,
        )
        http.serve_forever()


if __name__ == "__main__":
    main()
