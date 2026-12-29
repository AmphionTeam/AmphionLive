"""Small, closed command vocabulary for the Go2 simulation example."""

from __future__ import annotations

import json
import math
import re
from dataclasses import dataclass

COMMANDS = {
    "forward": ("前进", "向前走", "往前走", "一直往前走", "机器狗请一直往前走", "go forward"),
    "back": ("后退", "往后退", "go back"),
    "left": ("左转", "向左转", "turn left"),
    "right": ("右转", "向右转", "turn right"),
    "more": ("再一点", "再转一点", "a little more"),
    "pause": ("等一下", "暂停", "停一下", "pause"),
    "resume": ("继续", "继续转", "resume"),
    "stop": ("停", "停下", "别动", "停下别动", "停止", "stop"),
}


def intent(text):
    if not isinstance(text, str):
        return None
    text = re.sub(r"[，,。！!.]", "", text.lower()).strip()
    if re.search(r"[一-鿿]", text):
        text = "".join(text.split())
    text = re.sub(r"^(?:不对)?改成", "", text)
    return next((key for key, phrases in COMMANDS.items() if text in phrases), None)


def caption_intent(text):
    # Limit common caption errors to whole phrases. Tool text stays strict.
    if isinstance(text, str):
        text = re.sub(r"像([左右])转$", r"向\1转", text.strip(" 。！."))
        if text == "在一点":
            return "more"
    return intent(text)


class Router:
    """Only a matching final caption and delegate may start an action."""

    def __init__(self):
        self.partial = ""
        self.expected = None
        self.pending = None
        self.seen = set()

    def event(self, msg, now):
        kind = msg.get("type")
        if kind == "user.text":
            self.expected = None
            if msg.get("final"):
                text = msg.get("text") or self.partial
                self.partial = ""
                pending, self.pending = self.pending, None
                action = caption_intent(text)
                if action in ("stop", "pause"):
                    return action
                if pending:
                    if now <= pending[1] and action == pending[0]:
                        return action
                    return None
                if action:
                    self.expected = (action, now + 6)
                return None
            delta = msg.get("delta", msg.get("text", ""))
            if not isinstance(delta, str):
                self.partial = ""
                self.pending = None
                return "stop"
            self.partial += delta
            if self.partial.startswith(("停", "等一下", "不对", "改成", "再一点", "在一点")):
                return "pause"
            return None

        if kind in ("tool_call.rejected", "session.continued"):
            self.pending = None
            self.partial = ""
            self.expected = None
            return "stop"
        if kind != "tool_call" or msg.get("name") != "delegate":
            return None
        key = msg.get("id") or msg.get("call_id")
        if isinstance(key, str):
            if key in self.seen:
                return None
            self.seen.add(key)
        expected, self.expected = self.expected, None
        self.pending = None
        args = msg.get("arguments")
        if isinstance(args, str):
            try:
                args = json.loads(args)
            except ValueError:
                return "stop"
        if not isinstance(args, dict):
            return "stop"
        command = intent(args.get("text"))
        if args.get("kind") == "cancel":
            return "pause" if command == "pause" else "stop"
        if command in ("stop", "pause"):
            return command
        if args.get("kind") not in ("task", "interrupt"):
            return "stop"
        # A delegate can arrive midway through streaming captions. Only
        # retain it for the current utterance and still wait for the final.
        if self.partial and command:
            self.pending = (command, now + 6)
        if expected and now <= expected[1] and command == expected[0]:
            return command
        return None


def wrap(angle):
    return math.atan2(math.sin(angle), math.cos(angle))


@dataclass
class Motion:
    """Use measured pose for both turn corrections and completion."""

    goal: tuple | None = None
    direction: int = 0
    paused: bool = False
    deadline: float = 0.0

    def apply(self, action, pose, now):
        x, y, yaw = pose
        if action == "stop":
            self.goal = None
            self.direction = 0
            self.paused = False
            return "stopped"
        if action == "pause":
            if self.goal and not self.paused:
                self.paused = True
                return "paused"
            return None
        if action == "resume":
            if not self.paused:
                return None
        elif action in ("forward", "back"):
            self.direction = 0
            self.goal = ("walk", x, y, yaw, 1.0 if action == "forward" else -0.5)
        elif action in ("right", "left", "more"):
            if action != "more":
                self.direction = 1 if action == "left" else -1
            if not self.direction:
                return None
            angle = math.radians(30 if action == "more" else 90)
            self.goal = ("turn", wrap(yaw + self.direction * angle))
        else:
            raise ValueError(action)
        self.paused = False
        self.deadline = now + 12
        return "moving"

    def tick(self, pose, now):
        """Return forward speed, yaw rate, and a one-shot terminal event."""
        if not self.goal or self.paused:
            return 0, 0, None
        if now >= self.deadline:
            self.apply("stop", pose, now)
            return 0, 0, "timeout"
        x, y, yaw = pose
        if self.goal[0] == "turn":
            error = wrap(self.goal[1] - yaw)
            if abs(error) > 0.025:
                return 0, max(-0.5, min(0.5, 2 * error)), None
        else:
            _, x0, y0, heading, distance = self.goal
            progress = (x - x0) * math.cos(heading) + (y - y0) * math.sin(heading)
            error = distance - progress
            if abs(error) > 0.03:
                return max(-0.22, min(0.22, 1.5 * error)), 0, None
        self.goal = None
        return 0, 0, "reached"
