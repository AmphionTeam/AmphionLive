"""Loopback WebSocket bridge for AmphionLive-VoiceControl-9B. Never executes desktop actions."""
from __future__ import annotations

import argparse
import hmac
import json
import logging
import os
import re
import threading
import uuid
from http import HTTPStatus
from pathlib import Path

from websockets.exceptions import ConnectionClosed
from websockets.sync.server import serve

MODEL = "AmphionLive-VoiceControl-9B"
PATH = "/v1/voice-control"
LOG = logging.getLogger("voice-control")


def parse(raw):
    def unique(items):
        obj = dict(items)
        if len(obj) != len(items):
            raise ValueError("Repeated key")
        return obj
    if not isinstance(raw, str):
        raise ValueError("Expected JSON")
    msg = json.loads(raw, object_pairs_hook=unique)
    if not isinstance(msg, dict):
        raise ValueError("Expected object")
    return msg


def identifier(value):
    return (isinstance(value, str) and len(value) <= 64
            and re.fullmatch(r"[a-z][a-z0-9]*(?:_[a-z0-9]+)*", value) is not None)


def plain_text(value, limit):
    # Provider strings enter the model prompt and XML call envelopes verbatim.
    return (isinstance(value, str) and 0 < len(value) <= limit and value.isprintable()
            and bool(value.strip()) and "<" not in value and ">" not in value)


# Only these fields can carry dictated text. A provider cannot mint a general
# text-entry tool by advertising an open string schema.
TEXT_LIMITS = {("search_web", "query"): 128, ("open_named_link", "label"): 96, ("switch_to_tab", "title"): 96, ("open_domain", "domain"): 128}


def validate_parameters(params, name=""):
    if (not isinstance(params, dict)
            or set(params) != {"type", "additionalProperties", "properties", "required"}
            or params["type"] != "object" or params["additionalProperties"] is not False):
        raise ValueError("Expected strict tool parameters")
    fields, required = params["properties"], params["required"]
    # JSON object iteration order need not match the provider's required array.
    if (not isinstance(fields, dict) or len(fields) > 4 or not all(map(identifier, fields))
            or not isinstance(required, list) or len(required) != len(fields)
            or not all(isinstance(k, str) for k in required) or set(required) != fields.keys()):
        raise ValueError("Expected up to four required fields")
    for key, rule in fields.items():
        limit = TEXT_LIMITS.get((name, key))
        if limit and isinstance(rule, dict) and type(rule.get("maxLength")) is int and rule == {
                "type": "string", "maxLength": limit}:
            continue
        if not isinstance(rule, dict) or set(rule) != {"type", "enum"} or rule["type"] != "string":
            raise ValueError("Expected a string enum")
        choices = rule["enum"]
        if (not isinstance(choices, list) or not 1 <= len(choices) <= 32
                or not all(plain_text(v, 64) for v in choices) or len(set(choices)) != len(choices)):
            raise ValueError("Expected unique, bounded enum values")


def session_options(msg, expected=MODEL):
    """The execution provider advertises the fast tools for this session only."""
    tools, lang = msg.get("session_tools"), msg.get("lang", "en")
    if msg.get("model", MODEL) != expected or msg.get("type") != "session.start" or lang not in ("en", "zh") or not isinstance(tools, list):
        raise ValueError("Invalid start")
    ceiling = 24 if expected == MODEL else 16
    if not 1 <= len(tools) <= ceiling:
        raise ValueError("Too few or too many provider tools")
    names = {"delegate", "memory"}  # The trained template owns these definitions.
    for spec in tools:
        if (not isinstance(spec, dict) or set(spec) != {"name", "description", "parameters"}
                or not identifier(spec["name"]) or spec["name"] in names
                or not plain_text(spec["description"], 512)):
            raise ValueError("Invalid, reserved or duplicate provider tool")
        names.add(spec["name"])
        validate_parameters(spec["parameters"], spec["name"] if expected == MODEL else "")
    if len(json.dumps(tools, ensure_ascii=False, separators=(",", ":")).encode("utf-8")) > 8192:
        raise ValueError("Provider tools exceed 8192 bytes")
    return tools, lang


def allowed(name, args, schemas):
    if not isinstance(name, str) or not isinstance(args, dict):
        return False
    if name == "delegate":
        return (set(args) == {"text", "kind"} and args["kind"] in ("task", "interrupt", "cancel")
                and isinstance(args["text"], str) and 0 < len(args["text"].strip()) <= 2048)
    if name not in schemas:
        return False
    fields = schemas[name]
    if fields.keys() != args.keys():
        return False
    for key, rule in fields.items():
        if "enum" in rule:
            if args[key] not in rule["enum"]:
                return False
        else:
            limit = TEXT_LIMITS.get((name, key))
            if (not limit or rule != {"type": "string", "maxLength": limit}
                    or not plain_text(args[key], limit) or args[key].strip() != args[key]):
                return False
    return True


def context_tools(msg, catalog):
    """A focus change can narrow the negotiated catalog and specialize descriptions only."""
    tools, _ = session_options(dict(type="session.start", model=MODEL, session_tools=msg["context_tools"]))
    parameters = {spec["name"]: spec["parameters"] for spec in catalog}
    if any(parameters.get(spec["name"]) != spec["parameters"] for spec in tools):
        raise ValueError("Context exceeds the registered catalog")
    return tools


class Channel:
    """Only the model worker reads, writes and mutates call state."""
    def __init__(self, socket, tools, context_id=None, *, tool_progress=False):
        self.tool_progress = tool_progress
        self.socket = socket
        self.schemas = {t["name"]: t["parameters"]["properties"] for t in tools}
        self.pending = {}
        self.issued = 0
        self.context_id = context_id
        self.retired = False

    def send(self, event):
        if self.retired:
            return
        if self.context_id is not None:
            event = dict(event, context_id=self.context_id)
        self.socket.send(json.dumps(event, ensure_ascii=False, allow_nan=False))

    def emit(self, event):
        if self.retired:
            return
        typ = event["type"]
        rejection = "incomplete"
        if typ == "tool_call.started":
            if self.tool_progress:
                self.send({"type": typ, "frame": event.get("frame")})
            return
        if typ == "tool_call":
            call = event.get("call")
            if not isinstance(call, dict):
                call = {}
            name, args = call.get("name"), call.get("arguments")
            if name == "memory":
                # Preserve the trained definition, with no storage, lookup or trace.
                return
            if not allowed(name, args, self.schemas):
                typ = "tool_call.rejected"
                if isinstance(name, str) and name:
                    rejection = "invalid_arguments" if name in self.schemas or name == "delegate" else "unregistered"
            else:
                if len(self.pending) >= 8 or self.issued >= 512:
                    raise ValueError("Tool budget exhausted")
                self.issued += 1
                call_id = uuid.uuid4().hex
                self.pending[call_id] = name
                self.send(dict(type=typ, name=name, arguments=args, call_id=call_id, frame=event.get("frame")))
                return
        if typ == "tool_call.rejected":
            # Only fixed categories cross this boundary. Never log raw output,
            # untrusted tool names, text arguments, or exception descriptions.
            frame = event.get("frame")
            frame = frame if type(frame) is int else None
            LOG.warning("Dropped tool call at frame %s (%s)", frame, rejection)
            packet = dict(type=typ, frame=frame)
            if self.tool_progress:
                packet["reason"] = rejection
            self.send(packet)
        elif typ in ("yield", "reply.text", "reply.done"):
            self.send(event)

    def receive(self, session, payload):
        if isinstance(payload, bytes):
            if len(payload) != 640:
                raise ValueError("Wrong audio packet size")
            session.push(payload)
            return
        msg = payload
        if msg.get("type") == "input.text":
            if msg.get("role") != "user":
                raise ValueError("Unexpected role")
            session.insert("user", msg.get("text"))
            return
        if msg.get("type") != "tool.result":
            raise ValueError("Unexpected event")
        call_id, status = msg.get("call_id"), msg.get("status")
        name = self.pending.pop(call_id, None)
        detail = msg.get("detail", "")
        if (not name or status not in ("done", "failed", "stopped") or not isinstance(detail, str)
                or len(detail) > 2048):
            raise ValueError("Stale or malformed result")
        if name == "delegate":
            feedback = "result " + status
            if detail and status != "stopped":
                feedback += "\n" + detail
        else:
            feedback = json.dumps({"status": status, "detail": detail}, ensure_ascii=False)
        session.insert("tool", feedback)


def validate_token(token):
    if not 24 <= len(token) <= 256 or not all(33 <= ord(c) < 127 for c in token):
        raise ValueError("Set AMPHION_TOKEN to a random 24–256 character ASCII secret")


def listener(model, token, port):
    validate_token(token)
    owner = threading.Lock()

    def authenticate(conn, request):
        auth = request.headers.get_all("Authorization")
        if (request.path != PATH or "Origin" in request.headers or len(auth) != 1
                or not hmac.compare_digest(auth[0].encode(), ("Bearer " + token).encode())):
            return conn.respond(HTTPStatus.FORBIDDEN, "Forbidden\n")

    def handle(ws):
        session = None
        # A fast Stop → Start can complete the next handshake just before
        # the old socket releases its row. Never share the native KV cache.
        if not owner.acquire(timeout=0.25):
            ws.close(1013, "Busy")
            return
        try:
            name = getattr(model, "name", MODEL)
            initial = parse(ws.recv(timeout=5))
            catalog, lang = session_options(initial, name)
            contextual = name == MODEL and "context_tools" in initial
            tools = context_tools(initial, catalog) if contextual else catalog
            options = {}
            if name == MODEL and initial.get("tool_progress") is True and getattr(model, "supports_tool_progress", False):
                options["tool_progress"] = True
            channel = Channel(ws, tools, 0 if contextual else None, **options)
            session = model.session(tools, lang, channel.emit, **options)
            channel.send({"type": "session.ready", "model": name, "step": model.step, "tools": [t["name"] for t in tools]})
            while True:
                try:
                    # Flush generated deltas promptly. Incoming audio always wakes
                    # recv immediately, including while the worker is writing.
                    item = ws.recv(timeout=0.003 if getattr(session, "worker", None) is not None else 0.008)
                except TimeoutError:
                    session.poll()
                    continue
                if isinstance(item, str):
                    item = parse(item)
                    if contextual:
                        revision = item.get("context_id")
                        if type(revision) is not int or revision < 0:
                            raise ValueError("Missing app context")
                        if item.get("type") == "session.context":
                            if revision != channel.context_id + 1:
                                raise ValueError("Unexpected context revision")
                            tools = context_tools(item, catalog)
                            # Release the old decoder before reusing its row. Keep the authenticated
                            # socket, FIFO and negotiated tool ceiling. Do not replay previous speech.
                            channel.retired = True
                            session.close()
                            previous = channel
                            channel = Channel(ws, tools, revision, **options)
                            channel.issued = previous.issued
                            session = model.session(tools, lang, channel.emit, **options)
                            channel.send({"type": "session.updated", "tools": list(channel.schemas)})
                            continue
                        if revision < channel.context_id:
                            continue  # A late result from a retired app can never enter this prompt.
                        if revision != channel.context_id:
                            raise ValueError("Future app context")
                channel.receive(session, item)
                session.poll()
        except ConnectionClosed:
            pass
        except (ValueError, KeyError, TypeError, TimeoutError):
            ws.close(1008, "Invalid session input or limit exceeded")
        except Exception as exc:
            LOG.error("%s session stopped (%s)", name, type(exc).__name__)
            ws.close(1011, f"{name} runtime unavailable")
        finally:
            try:
                if session is not None:
                    session.close()
            finally:
                owner.release()

    return serve(handle, "127.0.0.1", port, process_request=authenticate, compression=None,
                 max_size=32_768, max_queue=16, close_timeout=2, ping_timeout=30)


def main(argv=None):
    if __package__:
        from .runtime import VoiceControl, REPO_ID, REVISION, resolve_checkpoint
    else:
        from runtime import VoiceControl, REPO_ID, REVISION, resolve_checkpoint
    os.environ.setdefault("AMPHION_FUSED_NORM", "1")
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--run", type=Path, help="Optional trusted training run for an unmerged local --checkpoint")
    source = args.add_mutually_exclusive_group()
    source.add_argument("--checkpoint", type=Path, help=f"Local checkpoint directory instead of {REPO_ID}")
    source.add_argument("--revision", help=f"Revision of {REPO_ID} (default {REVISION[:12]})")
    args.add_argument("--encoder", type=Path, help="Local Nemotron .nemo file instead of the Hub download")
    args.add_argument("--local-files-only", action="store_true", help="Use only cached or local files")
    args.add_argument("--download-only", action="store_true", help="Prepare and validate the model without starting CUDA or a server")
    args.add_argument("--device", default="cuda:0")
    args.add_argument("--port", type=int, default=8768)
    args.add_argument("--desktop-prompt", action="store_true", help="Include desktop tool routing guidance")
    args.add_argument("--identity", choices=("original", "amphionlive"), default="original",
                      help="Keep the original coding assistant role (default) or opt into the AmphionLive introduction")
    args.add_argument("--fast-start", action="store_true", help="Prefer earlier replies after English speech")
    opts = args.parse_args(argv)
    if opts.run is not None and (opts.checkpoint is None or opts.encoder is not None):
        args.error("--run requires --checkpoint and uses the training run's own encoder")
    weights = dict(run_dir=opts.run, checkpoint=opts.checkpoint, encoder=opts.encoder,
                   revision=opts.revision, local_files_only=opts.local_files_only)
    if opts.download_only:
        path, meta, _ = resolve_checkpoint(**weights)
        print(f"{MODEL} step {meta['step']} ready in {path}", flush=True)
        return
    token = os.environ.get("AMPHION_TOKEN", "")
    try:
        validate_token(token)
    except ValueError as exc:
        args.error(str(exc))
    if not 1 <= opts.port <= 65535:
        args.error("--port must be between 1 and 65535")
    model = VoiceControl(**weights, device=opts.device, desktop_prompt=opts.desktop_prompt, identity=opts.identity,
                         fast_start=opts.fast_start)
    with listener(model, token, opts.port) as server:
        print(f"{MODEL} step {model.step} on loopback port {opts.port} "
              f"(identity={opts.identity}, desktop_prompt={opts.desktop_prompt}, fast_start={opts.fast_start})", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
