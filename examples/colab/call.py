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


WEATHER = {
    "tokyo": "Tokyo is rainy and 18 degrees Celsius.",
    "paris": "Paris is sunny and 22 degrees Celsius.",
    "london": "London is cloudy and 14 degrees Celsius.",
}
DEMO_TOOLS = [
    {"name": "get_weather", "description": "Look up today's mock weather in Tokyo, Paris, or London.",
     "parameters": {"type": "object", "properties": {"city": {"type": "string", "description": "City name"}},
                    "required": ["city"]}},
    {"name": "get_agenda", "description": "Read today's appointments from the sample calendar.",
     "parameters": {"type": "object", "properties": {}}},
]


def mock_result(name, arguments):
    if name == "get_weather" and isinstance(arguments.get("city"), str):
        weather = WEATHER.get(arguments["city"].strip().casefold())
        if weather:
            return "done", weather
        return "failed", "The demo has weather for Tokyo, Paris, and London. Please choose one."
    if name == "get_agenda" and not arguments:
        return "done", "Your demo calendar has a design review at ten and lunch with Maya at twelve thirty."
    return "failed", "This demo supports get_weather with a city and get_agenda with no arguments."


class Call:
    def __init__(self, port):
        self.port = port
        self.socket = None
        self.session = None
        self.last_packet = 0
        self.lock = threading.Lock()

    def start(self, use_tools=True):
        with self.lock:
            self._close()
            request = {"type": "session.start", "mode": "qa", "voice": "serena"}
            if use_tools:
                request.update(mode="delegation", base_prompt=False, session_tools=DEMO_TOOLS,
                               without_tools=["delegate", "memory"], instructions=(
                                   "You are AmphionLive, a friendly voice assistant. Answer briefly. "
                                   "When asked about the weather, call get_weather. When asked about "
                                   "appointments, call get_agenda. Read the tool result aloud. "
                                   "Weather and calendar data in this demo are fictional."))
            deadline = time.monotonic() + 3
            while True:
                self.socket = connect(f"ws://127.0.0.1:{self.port}", open_timeout=10, close_timeout=1)
                try:
                    self.socket.send(json.dumps(request))
                    ready = json.loads(self.socket.recv(timeout=30))
                    if ready.get("type") == "session.ready":
                        break
                    message = ready.get("message", "The model could not start this call.")
                    # The engine releases its only slot asynchronously after hangup.
                    if message != "server full" or time.monotonic() >= deadline:
                        raise RuntimeError(message)
                except Exception:
                    self._close()
                    raise
                self._close()
                time.sleep(0.2)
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
                        if event.get("type") == "tool_call":
                            name, args = event.get("name"), event.get("arguments", {})
                            outcome, result = mock_result(name, args)
                            response = {"type": "input.text", "role": "tool", "text": f"result {outcome}\n{result}"}
                            if "frame" in event:
                                response["tool_call_frame"] = event["frame"]
                            self.socket.send(json.dumps(response))
                            events.append({"type": "demo.tool", "name": name, "arguments": args,
                                           "result": result, "outcome": outcome})
                        elif event.get("type") in {"yield", "reply.started", "reply.text", "reply.done", "error"}:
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


def show(port, enable_tools=True):
    call = Call(port)
    # Give each cell output its own callback names. Old output cannot hang up a newer call.
    prefix = "amphionlive." + secrets.token_hex(6)
    for name in ("start", "exchange", "stop"):
        output.register_callback(f"{prefix}.{name}", getattr(call, name))
    worklets = HERE.parents[1] / "harness/hosts/web"
    scripts = [(worklets / (name + "-worklet.js")).read_text() for name in ("capture", "playback")]
    checked = " checked" if enable_tools else ""
    display(HTML(f'<div id="amphion-call"><label><input type="checkbox"{checked}> Enable mock tools</label><br>'
                 '<button>Start call</button> '
                 '<button disabled>Hang up</button> <span role="status">Ready</span>'
                 '<p aria-live="off"></p><details hidden><summary>Mock tool calls</summary>'
                 '<ol></ol></details></div>'))
    output.eval_js("(" + (HERE / "call.js").read_text() + ")(" +
                   json.dumps(prefix) + "," + json.dumps(scripts) + ")")
    return call
