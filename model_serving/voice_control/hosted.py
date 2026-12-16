"""Optional loopback adapter for a trusted hosted AmphionLive-1.0 endpoint."""
from __future__ import annotations

import argparse
import json
import logging
import os
import re
import socket
import time
from contextlib import ExitStack
from pathlib import Path
from urllib.parse import urlsplit

from websockets.exceptions import ConnectionClosed
from websockets.sync.client import connect

if __package__:
    from . import runtime, server
else:
    import runtime
    import server


# Keep upstream headers, prompt, generated text and audio out of diagnostics.
QUIET = logging.Logger("hosted-voice")
QUIET.disabled = True
CONFIG = Path(__file__).resolve().parents[1] / "config"


def check_ready(event, tools, lang, scene):
    checkpoint = event.get("model")
    match = isinstance(checkpoint, str) and re.fullmatch(r"checkpoint-([1-9][0-9]{0,9})", checkpoint)
    contract = json.loads((CONFIG / "frontend_contract_v5_1.json").read_text(encoding="utf-8"))
    prompt = json.loads((CONFIG / "prompts/9b_deployment.json").read_text(encoding="utf-8"))["delegation"][lang]
    if scene:
        prompt += "\n\nConversation guidelines:\n" + scene

    # Older 9B deployments omit the memory flag and make delegate.kind optional.
    # Both profiles must echo the exact prompt without any injected notes.
    legacy = "memory_enabled" not in event
    if legacy:
        delegate = contract["tool_schemas"][0]
        override = contract["delegate_tool_override"]
        delegate["description"] = override["description"]
        delegate["parameters"]["required"] = override["required"]
    expected = contract["tool_schemas"] + tools
    if (event.get("type") != "session.ready" or not match or event.get("mode") != "delegation"
            or event.get("prompt_language") != lang or event.get("input_sample_rate") != 16000
            or event.get("output_sample_rate") != 48000 or event.get("frame_ms") != 80
            or event.get("agent_id") or event.get("memory_enabled", False) is not False
            or json.dumps(event.get("tools"), sort_keys=True) != json.dumps(expected, sort_keys=True)
            or event.get("system_prompt") != prompt):
        raise ValueError("Incompatible hosted session")
    return int(match.group(1)), legacy


class Hosted:
    name = "AmphionLive-1.0"

    def __init__(self, url, key, desktop_prompt=False):
        target = urlsplit(url)
        if (target.scheme != "wss" or not target.hostname or target.username is not None
                or target.query or target.fragment or target.port == 0 or "\\" in url
                or any(not 33 <= ord(c) < 127 for c in url)):
            raise ValueError("Set AMPHION_HOSTED_URL to a trusted wss:// endpoint without credentials or query")
        if not 1 <= len(key) <= 4096 or any(not 33 <= ord(c) < 127 for c in key):
            raise ValueError("Set AMPHION_HOSTED_TOKEN to the hosted connection key")
        self.address = target.hostname, target.port or 443
        self.url, self.key, self.desktop_prompt = url, key, desktop_prompt

    def session(self, tools, lang, emit):
        prompt = runtime.DESKTOP_PROMPT[lang] if self.desktop_prompt else ""
        start = dict(type="session.start", mode="delegation", prompt_language=lang,
                     greeting=False, show_prompt=True, session_tools=tools)
        if prompt:
            start["scene_instructions"] = prompt

        with ExitStack() as stack:
            # A preconnected socket prevents redirect retries, even to another path.
            # websockets verifies TLS against the original URL and bypasses proxies.
            sock = stack.enter_context(socket.create_connection(self.address, timeout=5))
            ws = stack.enter_context(connect(
                self.url, sock=sock, proxy=None, compression=None, logger=QUIET,
                additional_headers={"Authorization": "Bearer " + self.key},
                open_timeout=10, close_timeout=2, max_size=262144))
            ws.send(json.dumps(start, ensure_ascii=False))
            deadline = time.monotonic() + 25
            while (left := deadline - time.monotonic()) > 0:
                event = server.parse(ws.recv(timeout=left))
                if event.get("type") == "queue":
                    continue
                self.step, legacy = check_ready(event, tools, lang, prompt)
                return HostedSession(ws, emit, stack.pop_all(), legacy)
            raise TimeoutError("Timed out waiting for hosted session")


class HostedSession:
    def __init__(self, ws, emit, stack, legacy):
        self.ws, self.emit, self.stack = ws, emit, stack
        self.legacy, self.packets = legacy, 0

    def push(self, pcm):
        if self.packets >= runtime.MAX_PACKETS:
            raise ValueError("Audio limit reached")
        self.packets += 1
        self.ws.send(pcm)

    def insert(self, role, text):
        if role not in ("user", "tool") or not isinstance(text, str) or not 0 < len(text) <= 4096 or "<|" in text:
            raise ValueError("Invalid text")
        self.ws.send(json.dumps(dict(type="input.text", role=role, text=text), ensure_ascii=False))

    def poll(self):
        # Use the listener thread for both receipts and events. Cap work per
        # iteration so a burst of Talker packets cannot starve microphone input.
        for _ in range(16):
            try:
                raw = self.ws.recv(timeout=0)
            except TimeoutError:
                break
            if isinstance(raw, bytes):
                continue
            msg = server.parse(raw)
            kind = msg["type"]
            frame = msg.get("frame")
            if type(frame) is not int or frame < 0:
                frame = None
            if kind == "tool_call":
                # Channel rechecks provider arguments, ignores memory and assigns
                # a fresh local call ID. Never relay raw XML or server call IDs.
                name, args = msg.get("name"), msg.get("arguments")
                if self.legacy and name == "delegate" and isinstance(args, dict) and set(args) == {"text"}:
                    args = dict(args, kind="task")
                self.emit(dict(type=kind, frame=frame, call={"name": name, "arguments": args}))
            elif kind in ("yield", "tool_call.rejected"):
                event = dict(type=kind, frame=frame)
                prob = msg.get("prob")
                if kind == "yield" and type(prob) in (int, float) and 0 <= prob <= 1:
                    event["prob"] = prob
                self.emit(event)
            elif kind == "reply.text" and isinstance(msg.get("delta"), str):
                self.emit(dict(type=kind, delta=msg["delta"], frame=frame))
            elif kind == "reply.done":
                event = dict(type=kind, frame=frame)
                if msg.get("reason") in ("eos", "yield", "next_reply", "session_end", "context_limit", "error"):
                    event["reason"] = msg["reason"]
                self.emit(event)
            elif kind in ("error", "session.ready", "session.updated", "agent.online", "confirm.request", "task.update"):
                raise ValueError("Unexpected hosted state")

    def close(self):
        try:
            self.ws.send('{"type":"session.end"}')
        except (ConnectionClosed, OSError):
            pass
        finally:
            self.stack.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8769)
    parser.add_argument("--desktop-prompt", action="store_true", help="Request desktop scene instructions")
    opts = parser.parse_args()
    local = os.environ.get("AMPHION_TOKEN", "")
    key = os.environ.get("AMPHION_HOSTED_TOKEN", "")
    if local == key:
        parser.error("Use distinct AMPHION_TOKEN and AMPHION_HOSTED_TOKEN secrets")
    model = Hosted(os.environ.get("AMPHION_HOSTED_URL", ""), key, opts.desktop_prompt)
    with server.listener(model, local, opts.port) as bridge:
        print(f"{model.name} hosted adapter on loopback port {opts.port}", flush=True)
        bridge.serve_forever()


if __name__ == "__main__":
    main()
