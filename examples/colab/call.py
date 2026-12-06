"""Notebook microphone controls for the local AmphionLive server."""
import base64
import json
import secrets
import threading
import time
from pathlib import Path

from google.colab import output
from IPython.display import HTML, JSON, display
from websockets.sync.client import connect

HERE = Path(__file__).resolve().parent


class Call:
    def __init__(self, port):
        self.port = port
        self.socket = None
        self.session = None
        self.last_packet = 0
        self.lock = threading.Lock()

    def start(self):
        with self.lock:
            self._close()
            self.socket = connect(f"ws://127.0.0.1:{self.port}", open_timeout=10, close_timeout=1)
            try:
                self.socket.send(json.dumps({"type": "session.start", "mode": "qa", "voice": "serena"}))
                ready = json.loads(self.socket.recv(timeout=30))
                if ready.get("type") != "session.ready":
                    raise RuntimeError(ready.get("message", "The model could not start this call."))
            except Exception:
                self._close()
                raise
            self.session = secrets.token_hex(8)
            self.last_packet = time.monotonic()
            threading.Thread(target=self._watch, args=(self.session,), daemon=True).start()
            return JSON({"id": self.session})

    def _watch(self, session):
        while True:
            time.sleep(5)
            with self.lock:
                if session != self.session:
                    return
                if time.monotonic() - self.last_packet > 15:
                    self._close()
                    return

    def exchange(self, session, pcm):
        with self.lock:
            if session != self.session or self.socket is None:
                raise RuntimeError("The call ended. Press Start call to reconnect.")
            self.last_packet = time.monotonic()
            try:
                self.socket.send(base64.b64decode(pcm, validate=True))
                events = []
                while True:
                    try:
                        message = self.socket.recv(timeout=0)
                    except TimeoutError:
                        break
                    if isinstance(message, bytes):
                        events.append({"type": "audio", "pcm": base64.b64encode(message).decode("ascii")})
                    else:
                        event = json.loads(message)
                        if event.get("type") in {"yield", "reply.started", "reply.text", "reply.done", "error"}:
                            events.append(event)
                return JSON({"events": events})
            except Exception:
                self._close()
                raise

    def _close(self):
        self.session = None
        if self.socket is not None:
            try:
                self.socket.close()
            finally:
                self.socket = None

    def stop(self, session=None):
        with self.lock:
            if session is None or session == self.session:
                self._close()
        return JSON({"closed": True})


def show(port):
    call = Call(port)
    # Give each cell output its own callback names. Old output cannot hang up a newer call.
    prefix = "amphionlive." + secrets.token_hex(6)
    for name in ("start", "exchange", "stop"):
        output.register_callback(f"{prefix}.{name}", getattr(call, name))
    worklets = HERE.parents[1] / "harness/hosts/web"
    scripts = [(worklets / (name + "-worklet.js")).read_text() for name in ("capture", "playback")]
    display(HTML('<div id="amphion-call"><button>Start call</button> '
                 '<button disabled>Hang up</button> <span role="status">Ready</span>'
                 '<p aria-live="off"></p></div>'))
    output.eval_js("(" + (HERE / "call.js").read_text() + ")(" +
                   json.dumps(prefix) + "," + json.dumps(scripts) + ")")
    return call
