"""Notebook microphone controls for the local AmphionLive server."""
from array import array
import base64
import json
import runpy
import secrets
import threading
import time
from pathlib import Path

from google.colab import output
from IPython.display import HTML, JSON, display
from websockets.sync.client import connect

HERE = Path(__file__).resolve().parent
scenes = runpy.run_path(str(HERE / "scenes.py"))


# The standalone notebook has page tools but no executor for handoffs.
NAME_RULE = "Whenever the caller asks your name or who you are, including after an interruption, introduce yourself with “My name is AmphionLive” in English or “我叫AmphionLive” in Chinese."
TYPED_TEXT_RULE = ("Treat submitted text as a new user turn. Use the preceding request and give the full result. Translate, summarize or rewrite directly. "
                   "Read app help only for a question about using this app. If the task is unclear, ask what to do with the text.")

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


def audible_input(audio):
    samples = array("h", audio)
    for offset in range(0, len(samples), 320):  # 20 ms of 16 kHz PCM
        window = samples[offset:offset + 320]
        if sum(sample * sample for sample in window) > len(window) * 64**2:
            return True
    return False


class Call:
    def __init__(self, port):
        self.port = port
        self.socket = None
        self.session = None
        self.last_packet = 0
        self.lock = threading.Lock()
        self.pending = {}
        self.voice_update = None
        self.scene = "plain"
        self.tools = set()
        self.preroll = None

    def start(self, use_tools=False, scene="plain"):
        with self.lock:
            self._close()
            request = {"type": "session.start", "mode": "qa", "voice": "serena", "playback_feedback": True}
            if scene != "plain":
                instructions, tools = scenes["session_config"](scene)
                request.update(mode="delegation", session_tools=tools)
                if scene in scenes["stores"]:
                    request.update(base_prompt=False, without_tools=["delegate", "memory"], instructions=instructions)
                else:
                    request["memories"] = [instructions]
            elif use_tools:
                request.update(mode="delegation", session_tools=DEMO_TOOLS, memories=[
                    "When asked about the weather, call get_weather. When asked about appointments, call get_agenda. "
                    "Read the tool result aloud. Weather and calendar data in this demo are fictional."
                ])
            if request.get("memories"):
                request["without_tools"] = ["delegate"]
                request["memories"] = [NAME_RULE, *request["memories"], TYPED_TEXT_RULE]
                # Small models ignore saved notes. Send only the notebook's built-in scene rules separately.
                request["scene_instructions"] = "\n\n".join(request["memories"])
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
            self.tools = {t["name"] for t in request.get("session_tools", [])}
            self.scene = scene
            self.preroll = bytearray() if scene != "plain" else None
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

    def exchange(self, session, pcm, drained=()):
        with self.lock:
            if session != self.session or self.socket is None:
                raise RuntimeError("The call ended. Press Start call to reconnect.")
            self.last_packet = time.monotonic()
            try:
                audio = base64.b64decode(pcm, validate=True)
                for reply_id in drained:
                    if isinstance(reply_id, str):
                        self.socket.send(json.dumps({"type": "playback.drained", "id": reply_id}))
                if self.preroll is not None:
                    # Long initial silence sometimes makes the model choose a scene action on its own.
                    # Keep the 200 ms before the first audible input, then stream continuously, including silence.
                    if not audible_input(audio):
                        self.preroll.extend(audio)
                        del self.preroll[:-6400]
                        return JSON({"events": []})
                    audio = bytes(self.preroll) + audio
                    self.preroll = None
                if audio:
                    self.socket.send(audio)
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
                            name = event.get("name")
                            if name not in self.tools:
                                events.append(self._result(event, "failed", "This tool is unavailable in this scene."))
                            elif self.scene == "plain":
                                events.append(self._result(event, *mock_result(name, event.get("arguments", {}))))
                            else:
                                ticket = secrets.token_hex(8)
                                self.pending[ticket] = event
                                events.append({"type": "scene.tool", "ticket": ticket, "name": name,
                                               "arguments": event.get("arguments", {})})
                        elif self.voice_update and (event.get("type") == "session.updated" and "voice" in event
                                                    or event.get("code") == "session_update_invalid"):
                            original, description = self.voice_update
                            self.voice_update = None
                            if event["type"] == "error":
                                events.append(self._result(original, "failed", event.get("message", "Voice change failed.")))
                            else:
                                events.append(self._result(original, "done", description))
                        elif event.get("type") in {"audio.end", "yield", "reply.started", "reply.text", "reply.done", "error"}:
                            events.append(event)
                return JSON({"events": events})
            except Exception:
                self._close()
                raise

    def _result(self, event, outcome, result):
        response = {"type": "input.text", "role": "tool", "text": f"result {outcome}\n{result}"}
        if "frame" in event:
            response["tool_call_frame"] = event["frame"]
        self.socket.send(json.dumps(response))
        return {"type": "demo.tool", "name": event.get("name"), "arguments": event.get("arguments", {}),
                "result": result, "outcome": outcome}

    def resolve(self, session, ticket, result, voice_sample=None):
        with self.lock:
            event = self.pending.pop(ticket, None) if session == self.session else None
            if event is None:
                return JSON({"events": []})
            failed = result.get("ok") is False or "error" in result
            description = json.dumps(result, ensure_ascii=False)
            if (self.scene == "voice-cloning" and not failed and result.get("changed") is not False
                    and event["name"] in {"use_voice", "change_setting"}):
                if self.voice_update:
                    return JSON({"events": [self._result(event, "failed", "A voice change is already in progress.")]})
                update = {"type": "session.update"}
                if event["name"] == "use_voice":
                    if not isinstance(voice_sample, str) or not 64000 <= len(voice_sample) <= 256000:
                        return JSON({"events": [self._result(event, "failed", "The selected voice has no usable clip.")]})
                    update["voice_sample"] = voice_sample
                else:
                    update["voice"] = "default"
                self.socket.send(json.dumps(update))
                self.voice_update = (event, description)
                return JSON({"events": []})
            return JSON({"events": [self._result(event, "failed" if failed else "done", description)]})

    def _close(self):
        self.preroll = None
        self.pending.clear()
        self.voice_update = None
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


def show(port, enable_tools=False):
    call = Call(port)
    prefix = "amphionlive." + secrets.token_hex(6)
    for name in ("start", "exchange", "resolve", "stop"):
        output.register_callback(f"{prefix}.{name}", getattr(call, name))
    output.register_callback(f"{prefix}.scene", lambda name: JSON(scenes["scene_data"](name)))
    web = scenes["WEB"]
    scripts = [(web / (name + "-worklet.js")).read_text() for name in ("capture", "playback")]
    names = ("workspace-preview", "service-calls", "voice-clone")
    modules = {name + ".js": (web / (name + ".js")).read_text()
               for name in (*names, "i18n", "starter-scenes", *("locales/" + name for name in names))}
    checked = " checked" if enable_tools else ""
    display(HTML('<style>.amphion-colab .menu-item{margin:.5em 0}.amphion-colab .menu-category{font-weight:bold}'
                 '.amphion-colab .menu-item-head,.amphion-colab .menu-option,.amphion-colab .menu-choices{display:flex;gap:.6em;flex-wrap:wrap}'
                 '.amphion-colab .sold-out .menu-item-text{text-decoration:line-through}'
                 '.amphion-colab [data-preview]:not(:empty){margin-bottom:.8em}</style>'
                 f'<div id="{prefix}" class="amphion-colab"><label>Scene <select data-scene></select></label> '
                 '<label hidden>Store <select data-store></select></label> '
                 f'<label><input type="checkbox"{checked}> Enable mock tools</label>'
                 '<p data-hint aria-live="polite"></p>'
                 '<button>Start call</button> <button disabled>Hang up</button> <span role="status">Ready</span>'
                 '<p data-transcript aria-live="off"></p><details hidden><summary>Tool calls</summary>'
                 '<ol></ol></details><div data-preview style="max-height:28rem;overflow:auto"></div></div>'))
    config = json.dumps([prefix, scripts, scenes["catalog"](), modules])
    output.eval_js("(" + (HERE / "call.js").read_text() + ")(..." + config + ", "
                   + (HERE / "scenes.js").read_text().strip() + ")")
    return call
