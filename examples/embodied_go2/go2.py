"""AmphionLive delegation into one local Go2 MuJoCo instance."""

import argparse
import asyncio
import json
import math
import sys
import time
import wave
from contextlib import nullcontext
from pathlib import Path

import mujoco
import websockets

from motion import Motion, Router

STEP = 0.002
FRAME = 1280  # 80 ms of 16 kHz mono PCM16
PROMPT = (
    "You control a simulated Go2. For each movement request call delegate with "
    "the user's exact words. Use task for a new move, interrupt for corrections, "
    "cancel for stop. Reply briefly in the same language. "
    "你控制仿真机器狗。运动指令要调用 delegate，保留原话。不要提前宣称完成。"
)


class Simulation:
    def __init__(self, root):
        sys.path.insert(0, str(root.resolve()))
        from sim.native.controller import Go2Controller

        spec = mujoco.MjSpec.from_file(str(root / "assets/robots/go2/go2.xml"))
        spec.option.timestep = STEP
        spec.worldbody.add_geom(type=mujoco.mjtGeom.mjGEOM_PLANE, size=[50, 50, 0.1])
        self.model = spec.compile()
        self.data = mujoco.MjData(self.model)
        self.controller = Go2Controller(self.model, self.data)
        self.motion = Motion()
        for _ in range(500):
            self.step(0)
        if not self.controller.command({"type": "policy", "action": "load"}):
            raise RuntimeError(self.controller.policy_status)
        for _ in range(500):
            self.step(0)

    def pose(self):
        mat = self.data.xmat[self.controller.base]
        return (*self.data.qpos[:2], math.atan2(mat[3], mat[0]))

    def step(self, now):
        vx, wz, event = self.motion.tick(self.pose(), now)
        if not self.controller.command({"type": "cmd_vel", "linearX": vx, "angularZ": wz}):
            raise RuntimeError(self.controller.command_error)
        self.controller.step()
        mujoco.mj_step(self.model, self.data)
        return event

    def log(self, now, label):
        x, y, yaw = self.pose()
        print(f"{now:6.2f}s  {label:24}  x={x:.3f} y={y:.3f} yaw={math.degrees(yaw):.1f}°",
              flush=True)


async def stream(ws, audio):
    """Run the model clock through pauses and leave a tail for the last reply."""
    deadline = time.monotonic()
    for _ in range(10):
        await ws.send(bytes(2 * FRAME))
        deadline += 0.08
        await asyncio.sleep(max(0, deadline - time.monotonic()))
    tail = 150
    while tail:
        packet = audio.readframes(FRAME)
        if not packet:
            tail -= 1
        await ws.send(packet.ljust(2 * FRAME, b"\0"))
        deadline += 0.08
        await asyncio.sleep(max(0, deadline - time.monotonic()))


async def receive(ws, sim, start):
    router = Router()
    async for packet in ws:
        if isinstance(packet, bytes):
            continue  # Text and measured pose are sufficient for this example.
        msg = json.loads(packet)
        if msg["type"] == "error":
            raise RuntimeError(msg)
        if msg["type"] == "reply.done" or (msg["type"] == "user.text" and msg.get("final")):
            print(msg["type"], msg.get("text", ""), flush=True)
        now = time.monotonic() - start
        action = router.event(msg, now)
        if action:
            had_goal = sim.motion.goal is not None
            phase = sim.motion.apply(action, sim.pose(), now)
            if phase:
                sim.log(now, f"{action} -> {phase}")
                if phase == "stopped" and had_goal:
                    await result(ws, "stopped")
    raise ConnectionError("AmphionLive session closed")


async def result(ws, status):
    text = "result done\nreached" if status == "done" else f"result {status}"
    await ws.send(json.dumps({"type": "input.text", "role": "tool",
                              "text": text}))


async def run(sim, viewer, ws=None, audio=None):
    start = time.monotonic()
    tasks = []
    demo = [(0.5, "right"), (2.0, "pause"), (2.8, "left")] if ws is None else []
    if ws is not None:
        tasks = [asyncio.create_task(stream(ws, audio)), asyncio.create_task(receive(ws, sim, start))]
    elapsed = next_view = next_log = 0.0
    try:
        while viewer is None or viewer.is_running():
            now = time.monotonic() - start
            if now - elapsed > 0.5:
                raise RuntimeError("Physics fell over 500 ms behind the wall clock")
            if demo and now >= demo[0][0]:
                _, action = demo.pop(0)
                sim.motion.apply(action, sim.pose(), now)
                sim.log(now, f"script: {action}")
            while elapsed + STEP <= now:
                event = sim.step(elapsed)
                elapsed += STEP
                if event:
                    sim.log(elapsed, event)
                    if ws is not None:
                        await result(ws, "done" if event == "reached" else "failed")
                    elif not demo:
                        if event != "reached":
                            raise RuntimeError(event)
                        return
            if now >= next_log:
                sim.log(now, "pose")
                next_log += 0.25
            if viewer and now >= next_view:
                viewer.sync()
                next_view = now + 1 / 30
            for task in tasks:
                if task.done():
                    task.result()
                    return
            await asyncio.sleep(0.004)
    finally:
        sim.motion.apply("stop", sim.pose(), elapsed)
        sim.step(elapsed)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sim-root", required=True, type=Path)
    parser.add_argument("--viewer", action="store_true")
    parser.add_argument("--server", default="ws://127.0.0.1:8765")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--demo", action="store_true", help="Scripted physics check without speech")
    mode.add_argument("--wav", type=Path, help="Mono PCM16 WAV at 16 kHz")
    args = parser.parse_args()
    sim = Simulation(args.sim_root)
    context = nullcontext()
    if args.viewer:
        from mujoco.viewer import launch_passive
        context = launch_passive(sim.model, sim.data)
    with context as viewer:
        if args.demo:
            return await run(sim, viewer)
        with wave.open(str(args.wav), "rb") as audio:
            if audio.getparams()[:3] != (1, 2, 16000):
                parser.error("expected mono PCM16 WAV at 16 kHz")
            async with websockets.connect(args.server, proxy=None) as ws:
                await ws.send(json.dumps({
                    "type": "session.start", "mode": "delegation", "greeting": False,
                    "base_prompt": False, "instructions": PROMPT, "prompt_language": "zh",
                    "delegation_asr": False,
                }))
                ready = json.loads(await asyncio.wait_for(ws.recv(), timeout=30))
                if (ready.get("type"), ready.get("input_sample_rate"), ready.get("frame_ms")) != (
                    "session.ready", 16000, 80
                ):
                    raise RuntimeError(ready)
                await run(sim, viewer, ws, audio)


if __name__ == "__main__":
    asyncio.run(main())
