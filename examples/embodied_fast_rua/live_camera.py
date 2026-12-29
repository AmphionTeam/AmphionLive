"""Read-only visual tap for Fast-RUA's native simulator. No additional control or state writes."""

import copy
import io
import json
import os
import queue
import socket
import sys
import threading
import time
import traceback
from pathlib import Path

import mujoco as mj
import numpy as np
from PIL import Image
from rua_harness.benches.libero.protocol import STEP_S
from rua_harness.benches.libero.server import Server, serve_main

SEED = 0
np.random.seed(SEED)
# Fixed t0 scene, validated against the BDDL goal. These labels never enter policy observations.
NAMES = ["wooden_cabinet_1_main", "akita_black_bowl_1_main", "plate_1_main"]
SIZE = 448


def projection(m, d, camera, xyz):
    rel = (xyz - d.cam_xpos[camera]) @ d.cam_xmat[camera].reshape(3, 3)
    factor = -0.5 / np.tan(np.deg2rad(m.cam_fovy[camera] / 2)) / rel[2]
    return [round(0.5 + rel[0] * factor, 5), round(0.5 - rel[1] * factor, 5)]


class LiveServer(Server):
    def open(self, **kw):
        result = super().open(**kw)
        s = self.sim
        self.channel = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
        self.channel.connect(os.environ["LIVE_IMAGE_SOCKET"])
        self.channel.settimeout(0.15)
        self.t0 = s.data.time
        self.pipe = queue.Queue(maxsize=1)
        self.deadline = 0.0
        self.done = threading.Event()
        self.drawn = threading.Event()
        self.log = Path(os.environ["LIVE_STEP_LOG"]).open("x", buffering=1)  # noqa: SIM115 - closed by op_close
        self.ids = [s.model.body(k).id for k in NAMES]
        self.camera_ids = list(s.cam_ids.values())
        self.drawers = []
        for _ in range(2):
            model = copy.copy(s.model)
            model.vis.quality.offsamples = 0
            th = threading.Thread(target=self.render, args=(model,), daemon=True)
            th.start()
            self.drawers.append(th)
        self.snapshot("initial")
        if not self.drawn.wait(12):
            raise RuntimeError("No live camera image")
        core = s.step

        def paced(action):
            if s.over:
                return False
            t = time.monotonic()
            self.deadline = (
                max(t, self.deadline) + STEP_S
                if t - self.deadline > 0.12
                else self.deadline + STEP_S
            )
            alive = core(action)
            left = self.deadline - time.monotonic()
            if left > 0:
                time.sleep(left)
            self.snapshot(self.op)
            return alive

        s.step = paced
        return result

    def handle(self, op, args):
        self.op = op
        return super().handle(op, args)

    def snapshot(self, op):
        s = self.sim
        d = s.data
        points = [d.site_xpos[s.site_id], *(d.xpos[i] for i in self.ids)]
        row = {
            "step": s.steps,
            "sim": round(d.time - self.t0, 4),
            "limit": s.horizon,
            "op": op,
            "stamp": time.monotonic(),
            "xy": [projection(s.model, d, self.camera_ids[0], p) for p in points],
            "xyz": s.tcp()[:3, 3].round(5).tolist(),
            "width": round(s.finger_width() * 1000, 2),
            "velocity": round(
                float(np.linalg.norm(self.robot.velocity()[0])) * 1000, 2
            ),
            "gripGoal": float(self.robot.grip_goal),
            "success": bool(s.success),
        }
        print(json.dumps(row), file=self.log)
        self.channel.send(b"T" + json.dumps(row).encode())
        if self.pipe.full():
            try:
                self.pipe.get_nowait()
            except queue.Empty:
                pass
        self.pipe.put_nowait((row, copy.copy(d)))

    def render(self, model):
        try:
            opt = mj.MjvOption()
            opt.geomgroup[0] = 0
            opt.sitegroup[:] = 0
            with mj.Renderer(model, height=SIZE, width=SIZE) as cam:
                while not self.done.is_set() or not self.pipe.empty():
                    try:
                        row, d = self.pipe.get(timeout=0.1)
                    except queue.Empty:
                        continue
                    images = []
                    for i in self.camera_ids:
                        cam.update_scene(d, camera=i, scene_option=opt)
                        for name in (
                            mj.mjtRndFlag.mjRND_SHADOW,
                            mj.mjtRndFlag.mjRND_REFLECTION,
                        ):
                            cam.scene.flags[name] = 0
                        images.append(cam.render())
                    buf = io.BytesIO()
                    Image.fromarray(np.concatenate(images, axis=1)).save(
                        buf, format="JPEG", quality=84
                    )
                    self.channel.send(
                        b"J" + json.dumps(row).encode() + b"\n" + buf.getvalue()
                    )
                    self.drawn.set()
        except Exception:  # noqa: BLE001 - notify the controller if either renderer fails
            traceback.print_exc()
            self.channel.send(b"Ecamera")

    def op_close(self):
        if hasattr(self, "done"):
            self.done.set()
            for th in self.drawers:
                th.join(2)
            self.channel.close()
            self.log.close()
        return super().op_close()


if __name__ == "__main__":
    serve_main(sys.argv[1:], LiveServer())
