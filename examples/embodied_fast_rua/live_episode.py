"""One live speech session and Fast-RUA Episode. Only the speech inputs are scripted in auto mode."""

import asyncio
import json
import os
import queue
import random
import threading
import time
import traceback
from pathlib import Path

import numpy as np
from examples.duplex_voice.preemptible_arm_client import install_preemptible_goto
from rua_harness.benches.libero.session import LiberoSession
from rua_harness.benches.run import settings_for
from rua_harness.kernel.host import Stop
from rua_harness.runtime.episode import Episode

import duplex_fastrua_bridge as bridge
import voice_inputs as audio

SEED = 0
TASK = "libero_spatial_swap_t0"

clock = time.monotonic


def background(fn):
    t = threading.Thread(target=fn, daemon=True)
    t.start()
    return t


class Voice(bridge.AmphionFastRuaSession):
    def __init__(self, a):
        self.a = a
        self.quit = threading.Event()
        self.result = None
        self.partial = ""
        self.answer = ""
        self.last = 0
        self.reply_stop = threading.Event()
        super().__init__(
            a.dispatch,
            ws_url=f"ws://127.0.0.1:{a.h.config.speech_port}",
            on_speaker_pcm48k=lambda x: a.h.publish(b"R" + x),
            on_speaker_flush=lambda: a.h.update(flush=clock()),
            enable_asr_reflex=True,
            enable_asr_hover_hold=True,
        )

    def handle_ws_message(self, raw):
        h = self.a.h
        if isinstance(raw, str):
            msg = json.loads(raw)
            k = msg.get("type")
            if k == "user.text":
                if clock() - self.last > 1.8:
                    self.partial = ""
                self.last = clock()
                if msg.get("final"):
                    h.update(asr=msg.get("text") or self.partial, partial=False)
                    self.partial = ""
                else:
                    self.partial += msg.get("delta") or msg.get("text", "")
                    h.update(asr=self.partial, partial=True)
            elif k == "reply.started":
                self.answer = ""
                h.update(speaking=True, reply="")
            elif k == "reply.text":
                self.answer += msg.get("delta", "")
                h.update(reply=self.answer)
            elif k in ("yield", "reply.done"):
                h.update(reply=msg.get("text") or self.answer, speaking=False)
                if self.reply_stop.is_set():
                    self.quit.set()
            elif k == "error":
                raise RuntimeError("AmphionLive: " + str(msg)[:200])
        command = super().handle_ws_message(raw)
        if command and command.kind == "MOTION_CONTINUE":
            self.a.log("route", info="MOTION_CONTINUE · 鼓励未触发制动")
            h.update(route=command.kind)
        return command

    def build_progress_payload_if_changed(self):
        if self.result:
            if not self.reply_stop.is_set():
                self.reply_stop.set()
                return self.build_result_payload(*self.result)
            return None
        return super().build_progress_payload_if_changed()

    async def packets(self):
        a = self.a
        a.h.update(title="持续监听 · 等待语音指令", linked=True)
        for _ in range(10):
            yield audio.ZERO
        while not self.quit.is_set():
            try:
                k = a.clips.get_nowait()
            except queue.Empty:
                k = None
            if k:
                if k == "stop":
                    a.stop_cue.clear()
                a.h.update(clip=k, script=audio.SCRIPTS[k])
                heard = False
                for x in audio.clip(k):
                    if self.quit.is_set() or a.canceled:
                        break
                    if k != "stop" and a.stop_cue.is_set():
                        break
                    if (
                        not heard
                        and np.abs(np.frombuffer(x, dtype="<i2").astype(int)).max()
                        >= 480
                    ):
                        heard = True
                        a.lastspeech = clock()
                        a.log("speech", key=k, info="语音输入 · " + audio.SCRIPTS[k])
                        a.h.update(cue=k)
                    a.h.publish(b"U" + x)
                    yield x
                a.h.update(clip="")
                a.pcm.clear()
            else:
                try:
                    frame = a.pcm.popleft()
                except IndexError:
                    frame = audio.ZERO
                yield frame

    def stream(self):
        async def main():
            await self.run(self.packets(), asyncio.Event())

        try:
            asyncio.run(main())
            if not self.quit.is_set() and not self.result:
                raise RuntimeError("语音连接意外结束")
        except Exception as e:  # noqa: BLE001 - forward model errors to the episode thread
            traceback.print_exc()
            self.a.error = str(e)
            self.a.abort()
        finally:
            self.a.h.update(linked=False, speaking=False)


class Spoken(LiberoSession):
    def goal_from_speech(self, text):
        assert self.host.facts is not self.facts
        self.goal = text
        self.host.facts.update(instruction=text, task="voice_command")
        assert self.host._task().instruction == text

    def card(self, settings):
        card, used = super().card(settings)
        assert not settings.skills and repr(self.facts["instruction"]) in card
        lines = [
            i for i in card.splitlines() if not i.startswith(("Instruction (", "Task:"))
        ]
        lines.insert(
            2, "Instruction (from the user; it is authoritative): " + repr(self.goal)
        )
        return "\n".join(lines) + "\n", used


class Runner(Episode):
    def sync(self, phase):
        s = self.session
        self.v.digest = bridge.RobotStateDigest(
            phase=phase,
            active_goal=getattr(s, "goal", ""),
            step=s.step,
            step_limit=s.step_limit,
            ee_xyz=tuple(map(float, s.host._tcp()[:3, 3])),
            holding=bool(s.host.holding),
        )
        self.a.h.update(held=bool(s.host.holding))

    def goal(self, c):
        self.session.goal_from_speech(c.text)
        self.a.log("goal", goal=c.text, info="Fast-RUA 收到新目标")
        self.a.h.update(
            goal=c.text,
            changed=c.kind == "HOT_PATCH" and "bowl" in c.text.lower(),
            phase="planning",
            title="Fast-RUA 正在规划",
        )
        self.sync("planning")

    def _setup(self):
        a = self.a
        h = a.h
        s = self.session
        self.v = Voice(a)
        self.voice_thread = None
        self.pending = None
        self.skipped = None
        self.stopped = False
        self.sent = False
        original = s.open

        def opened(settings, rec, attach):
            original(settings, rec, attach)
            if not s.perception or s.errors:
                raise RuntimeError(str(s.errors))
            self.sync("idle")
            self.native = s.host._call
            s.host._call = self.rpc
            install_preemptible_goto(s.host, should_preempt=self.check, prefix_steps=3)
            a.ready(self.initial)
            a.start.wait()
            if a.canceled:
                raise InterruptedError("场景重置")
            background(a.heartbeat)
            self.voice_thread = background(self.v.stream)
            try:
                c = a.commands.get(timeout=150)
            except queue.Empty:
                raise TimeoutError("语音等待超时，请重新开始")
            if c.kind == "HARD_ABORT":
                a.canceled = True
                raise InterruptedError("已停止")
            if c.kind != "START_TASK":
                raise ValueError(c.kind)
            self.goal(c)
            if a.automatic and a.scenario == "auto":

                def encourage():
                    time.sleep(0.95)
                    if a.automatic and not a.finished.is_set():
                        a.cue("encourage")

                background(encourage)

        s.open = opened
        super()._setup()
        ask = self.gateway.ask

        def model(*args, **kw):
            text = json.dumps(args[0], ensure_ascii=False)
            n = self.turns + 1
            a.log("thinking", turn=n, info=f"第 {n} 轮 · Fast-RUA 推理")
            h.update(phase="planning", title=f"Fast-RUA 正在规划 · 第 {n} 轮", turn=n)
            reply = ask(*args, **kw)
            elapsed = round(reply.seconds * 1000)
            a.log("model", turn=n, latency=elapsed, images=text.count("data:image/"))
            h.update(llm=elapsed)
            return reply

        self.gateway.ask = model

    def check(self):
        if self.pending:
            return self.pending.kind
        try:
            c = self.a.commands.get_nowait()
        except queue.Empty:
            return None
        self.pending = c
        self.detect = clock()
        self.a.log("detected", kind=c.kind, info="控制器检测到 " + c.kind)
        self.a.h.update(phase="hold", title="正在制动 · " + c.kind, interrupt=c.kind)
        return c.kind

    def rpc(self, op, **kw):
        a, h, s = self.a, self.a.h, self.session
        moving = op in ("goto_begin", "gripper", "home", "wait", "arc", "push_arc") or (
            op == "goto" and not kw.get("dry_run")
        )
        if moving and not self.stopped and self.check():
            self.rpc("goto_brake")
            raise Stop("PREEMPTED:" + self.pending.kind)
        if moving and not self.stopped:
            self.sync("moving")
            h.update(phase="moving", title="机械臂执行中 · " + op)
        out = self.native(op, **kw)
        if op == "goto_begin" and out["result"].get("started"):
            a.log(
                "motion",
                target=kw["pose"][:3, 3].tolist(),
                info="开始运动 · goto_begin",
            )
            h.update(motion=True)
            if (
                a.automatic
                and not self.sent
                and a.scenario == "carry"
                and s.host.holding
            ):
                tcp = s.host._tcp()[:3, 3]
                travel = float(np.linalg.norm(kw["pose"][:2, 3] - tcp[:2]))
                if tcp[2] >= 0.085 and travel > 0.04:
                    self.sent = True
                    a.log(
                        "carry",
                        z=float(tcp[2]),
                        travel=travel,
                        info="持物横移 · 发送停止语音",
                    )
                    a.cue("stop")
        if op == "goto_brake":
            elapsed = round((clock() - self.detect) * 1000, 1)
            count = out["result"]["brake_steps"]
            a.log(
                "brake",
                latency=elapsed,
                count=count,
                info=f"goto_brake 返回 · {elapsed} ms · {count} 个制动步",
            )
            h.update(
                brake=elapsed,
                brakeStep=s.step,
                brakeCount=out["result"]["brake_steps"],
                phase="hold",
                title="保持当前位姿 · 等待后续指令",
            )
            self.sync("holding")
        if op == "goto_step":
            self.sync("moving")
            if (
                a.automatic
                and not self.sent
                and a.scenario in ("auto", "switch")
                and s.step >= 3
            ):
                self.sent = True
                a.cue("change")
        return out

    def _answer_inner(self, call):
        if self.skipped == self.turns:
            return "Superseded by interruption."
        if self.check():
            self.rpc("goto_brake")
            return self.resolve()
        return super()._answer_inner(call)

    def _cell(self, code):
        a = self.a
        a.log("code", code=code)
        a.h.update(code=code, phase="tool", title="正在调用感知或动作工具")
        text = super()._cell(code)
        if "slipped out" in text:
            a.log("slip", info="夹爪控制器报告滑移")
            a.h.update(slip=True)
        if not self.session.over:
            if not self.pending and self.check():
                self.rpc("goto_brake")
            if self.pending:
                return self.resolve()
            self.sync("planning")
        return text

    def resolve(self):
        a, s, h = self.a, self.session, self.a.h
        self.skipped = self.turns
        c = self.pending
        while c.kind == "SPEECH_HOLD":
            try:
                c = a.commands.get(timeout=32)
            except queue.Empty:
                raise TimeoutError("已悬停，未收到后续目标")
        if a.halted or c.kind == "HARD_ABORT":
            self.stopped = True
            self.sync("holding_aborted")
            h.update(
                phase="hold",
                title="停止运动 · 保持夹爪目标",
                interrupt="HARD_ABORT",
                automatic=False,
            )
            a.log("abort", held=bool(s.host.holding), info="HARD_ABORT · 保持夹爪目标")
            if not a.restart and not s.over:
                s.host._wait(min(20, s.step_limit - s.step))
            s.finished = True
            return "User aborted."
        self.pending = None
        self.goal(c)
        for cam, img in s.host.pictures().items():
            self._attach("updated_" + cam, img, cam + " after interruption")
        return (
            "The user interrupted the previous command. Cancel the previous goal. "
            "The episode is still running. The current hand position is "
            + str(s.host._tcp()[:3, 3].round(4))
            + f" at step {s.step} of {s.step_limit}. Current images follow. New authoritative user instruction: "
            + repr(c.text)
        )

    def _wrap_up(self):
        a, s = self.a, self.session
        a.accept = False
        ok = bool(s.status.get("success"))
        if self.errors and not a.canceled:
            a.error = " ".join(self.errors)
        if ok:
            msg = ("done", "Completed the simulator task: " + s.facts["instruction"])
            a.result = "环境判定成功 · 已达到放碗条件"
        elif self.stopped or a.canceled:
            msg = ("stopped", "Motion interrupted by user.")
            a.result = "已停止 · 本轮结束"
        else:
            msg = ("failed", "Simulator goal not reached.")
            a.result = "本轮结束 · 未触发放碗成功条件"
        a.log("verdict", success=ok, reason=self.end, turns=self.turns, info=a.result)
        a.h.update(phase="ending", title=a.result, ok=ok, automatic=False)
        if self.voice_thread:
            if not a.restart and not a.error:
                self.v.result = msg
                self.v.quit.wait(6)
            self.v.quit.set()
            self.voice_thread.join(5)
        super()._wrap_up()
        if (s.errors or self.errors) and not a.canceled:
            a.error = " ".join(s.errors + self.errors)
        a.log("end", error=a.error, shown=a.lastpic)


def play(a, initial):
    random.seed(SEED)
    np.random.seed(SEED)
    sim = Path(__file__).resolve().with_name("sim_python.sh")
    s = Spoken(
        {"task_name": TASK, "eval_seed": SEED}, python=str(sim), profile="libero"
    )
    root = Path(os.environ["FAST_RUA_ROOT"])
    settings = settings_for(
        "libero",
        TASK,
        str(root / "harness/config/benches.yml"),
        [
            "api=openai",
            "api_key_file=",
            f"api_base=http://127.0.0.1:{a.h.config.gateway_port}/v1",
            "model=fast-rua-qwen27b",
            f"sam3_url=http://127.0.0.1:{a.h.config.sam_port}",
            "depth=true",
            "stream=false",
            "responses=false",
            "reasoning_effort=",
            "skills=false",
            "max_turns=24",
            "budget_s=900",
            "images_max=20",
            "images_low=14",
            "request_timeout_s=150",
        ],
    )
    r = Runner(s, settings, a.root)
    r.a, r.initial = a, initial
    r.run()
