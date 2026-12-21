# Embodied Full-Duplex Voice Bridge: AmphionLive-1.0 × Fast-RUA

Connect **AmphionLive-1.0** (`80 ms` open-mic full-duplex speech model) as the spoken frontend for **[Fast-RUA](https://github.com/roboterax/Fast-RUA)** (`Qwen3.8-27B` + `DFlash2` + `SAM3` 3D Robot-Use Agent) to support interruptible, open-mic 3D robot manipulation in simulation (`LIBERO-PRO`, `RoboCasa`, `RoboDojo`) and on physical arms (`Franka FR3`). Maintained by [@Lavoisier7](https://github.com/Lavoisier7).

## Visual Demos (`LIBERO-PRO` `20 Hz` Closed-Loop)

![Mid-reach target switch in LIBERO-PRO](https://raw.githubusercontent.com/Lavoisier7/Fast-RUA/demo-media/demo_duplex_barge_in.gif)

*Mid-reach target switch (`libero_spatial_swap_t0`): overlapping encouragement ("Uh-huh, looks steady, keep going.") causes `0 ms` false braking; a mid-reach correction ("Wait, actually pick the black bowl between the plate and the ramekin and place it on the plate instead!") hovers the arm in `24.3 ms` on partial ASR and executes a 48 cm cross-table U-turn via `delegate(kind="interrupt")` to place the target bowl on the center plate.*

![Mid-carry emergency stop with gripper locked](https://raw.githubusercontent.com/Lavoisier7/Fast-RUA/demo-media/demo_hard_abort_safety.gif)

*Mid-carry emergency stop with gripper locked: while carrying the grasped bowl `12 cm` above the table, "Stop! Freeze right there!" fires a `26.0 ms` C2 minimum-jerk brake from streaming `Nemotron` BPE subwords (`"Sto"` + `"p"`) while keeping `grip_goal` locked (`0` object drops).*

## Architecture and Routing

- **80 ms Voice Loop Decoupled from 3D Execution**: `AmphionLive-1.0-9B` runs at `80 ms` frames (`mode="delegation"`, `--user-asr`, `--no-idle-pause`) without blocking on `SAM3` point-cloud triangulation or `Fast-RUA` Python action synthesis. Compact (`<64-token`) execution digests send `input.text` (`role="tool"`, `progress\n...`) only on semantic transitions (goal change, `holding` grasp/release change, or abort/completion).
- **Model-Native Backchannel Handling + Optional Motion-Continuation Guard**: Conversational backchannels (*"uh-huh"*, *"mm-hmm"*, *"嗯嗯"*) are suppressed natively by `AmphionLive-1.0`'s trained Thinker and are never matched with hardcoded strings on streaming ASR. When the robot arm is already moving, an optional delegation guard (`filter_continuation_affirmations=True`, disable with `--no-continuation-filter`) coalesces in-flight motion affirmations (*"looks steady, keep going"*, *"don't stop"*) that coding-oriented `steer` delegation can forward as `delegate(kind="task")`.
- **Low-Latency Partial-ASR Kinematic Reflex**: Streaming `user.text` (`final=false`) incremental BPE subwords are scoped strictly to two physical reflexes (`enable_asr_reflex=True`, disable with `--no-asr-reflex`): unnegated emergency stops (`HARD_ABORT`) and opening interruption cues (*"Wait..."*, *"Hold on..."*) that pause forward motion (`SPEECH_HOLD`) until `AmphionLive-1.0` emits `delegate(kind="interrupt", ...)`.
- **Sequential Queueing**: Follow-up requests (*"After you finish placing it, return home."*) queue as `QUEUE_NEXT` without disturbing the active grasp.

## Prerequisites and Tested Versions

- **AmphionLive**: `AmphionLive-1.0-9B` + `AmphionLive-1.0-Talker` (`48 kHz`) + `Nemotron-3.5-ASR-Streaming-0.6B`, served by `model_serving` (`python -m amphionlive1.server --user-asr --no-idle-pause`).
- **Fast-RUA**: commit [`51f1db0`](https://github.com/roboterax/Fast-RUA/commit/51f1db0f397e14f58b8ea71bb647a7cfe8ed28bd) plus the `150 ms` streaming micro-step `ArmServer` preemption operations (`goto_begin`, `goto_step`, `goto_brake`) from [`roboterax/Fast-RUA#12`](https://github.com/roboterax/Fast-RUA/pull/12), running `Fast-RUA-27B-RL` + `Qwen3.8-27B-DFlash2` on `vLLM 0.28.0` (`SPEC_METHOD=dflash`) and `SAM3` 3D segmentation in `LIBERO-PRO` (`20 Hz` MuJoCo/EGL).
- **Bridge client dependencies**: Python 3.10+ and [`requirements.txt`](./requirements.txt) (`websockets>=12.0`; `pytest` for unit tests). Example dependencies are isolated from the core AmphionLive runtime.

## Setup, Tests, and Reproduction

### 1. Install Optional Bridge Dependencies and Run Tests

Run the standalone unit tests in [`tests/test_duplex_fastrua_bridge.py`](./tests/test_duplex_fastrua_bridge.py) on CPU (no GPU or model weights required):

```bash
pip install -r examples/embodied_fast_rua/requirements.txt pytest
python -m pytest -v examples/embodied_fast_rua/tests/
```

### 2. Start `AmphionLive-1.0-9B` with `--user-asr`

Start the speech server on GPU 1 with streaming user captions enabled:

```bash
cd model_serving
CUDA_VISIBLE_DEVICES=1 python -m amphionlive1.server \
  --checkpoint /path/to/AmphionLive-1.0-9B \
  --port 8765 \
  --user-asr \
  --no-idle-pause
```

### 3. Smoke-Test [`duplex_fastrua_bridge.py`](./duplex_fastrua_bridge.py) from the CLI

Stream a 16 kHz mono PCM16 WAV clip into the running `amphionlive1.server` session:

```bash
python examples/embodied_fast_rua/duplex_fastrua_bridge.py \
  --ws ws://127.0.0.1:8765 \
  --wav /path/to/command_16k_mono.wav \
  --robot-busy
```

### 4. Reproduce the Closed-Loop `Fast-RUA` Manipulation Demo

1. Apply [`roboterax/Fast-RUA#12`](https://github.com/roboterax/Fast-RUA/pull/12) on top of `Fast-RUA` commit [`51f1db0`](https://github.com/roboterax/Fast-RUA/commit/51f1db0f397e14f58b8ea71bb647a7cfe8ed28bd) to expose `goto_begin`, `goto_step`, and `goto_brake` on `ArmServer` and `install_preemptible_goto` on `ArmHost`.
2. Start `SAM3` (`:18300`) and `Fast-RUA-27B-RL` + `Qwen3.8-27B-DFlash2` on GPU 0 (`vLLM 0.28.0`, `SPEC_METHOD=dflash`, `:18080`).
3. Instantiate `AmphionFastRuaSession` alongside your `LiberoSession`, pass a cancellation callback into `install_preemptible_goto(session.host, should_preempt=..., prefix_steps=3)`, and feed `session.digest` updates (`phase`, `ee_xyz`, `holding`, `active_goal`) on each `150 ms` micro-step slice.

## Model-Facing Wire Protocol

`AmphionFastRuaSession` uses `AmphionLive-1.0`'s `delegation` wire protocol (`session.start` with `mode="delegation"`, `base_prompt=false`, `greeting=false`, and custom robot `instructions`, plus `progress\n...` and `result done|stopped|failed` tool notices):

- User speaks *"Move the gripper over the wooden cabinet on the left side of the table."* -> model emits `delegate(kind="task", text="Move the gripper over the wooden cabinet on the left side of the table.")` and speaks *"Got it, moving the gripper now."*
- User overlaps *"Uh-huh, looks steady, keep going."* -> model speaks *"Sure, keeping it steady."* (`0` motion brakes).
- User interrupts mid-reach *"Wait, actually pick the black bowl between the plate and the ramekin and place it on the plate instead!"* -> Stage-1 partial ASR hovers the arm in `24.3 ms`; model emits `delegate(kind="interrupt", text="Wait, actually pick the black bowl between the plate and the ramekin and place it on the plate instead.")` and speaks *"Got it, switching to the black bowl."*
- Client sends `result done\nPlaced the black bowl on the center plate.` -> model speaks *"Done, the black bowl..."*

## Verified Results and Known Limitations

Closed-loop audio-to-physics benchmark on `Linux x86_64` with `2 × NVIDIA RTX PRO 5000 72GB` across `N=10` hot-patch episodes (`libero_spatial_swap_t0..t4` × 2 seeds) and `N=5` mid-carry emergency-stop trials:

| Metric | Measured Result |
| --- | --- |
| Overlapping encouragement false barge-in rate (`N=10`, 5 phrasings) | `0.0%` (`0 / 10`) |
| Two-stage preemption & `delegate` dispatch (`N=10`) | `100.0%` (`10 / 10`) |
| `HOT_PATCH` controller detect to physical C2 brake (`N=10`) | `27.5 ms` mean / `25.5 ms` p50 / `35.0 ms` p95 |
| `HOT_PATCH` acoustic onset to Stage-1 hover brake (`N=10`) | `1,795.8 ms` mean / `1,938.5 ms` p50 |
| Post-EOS `Fast-RUA-27B-RL + DFlash2` replan turn (`N=10`) | `2,172.8 ms` mean / `2,214.3 ms` p50 |
| `HARD_ABORT` controller detect to physical brake (`N=5`) | `24.3 ms` p50 / `61.2 ms` mean / `120.8 ms` p95 |
| `HARD_ABORT` acoustic speech onset to physical brake (`N=5`) | `994.6 ms` p50 / `1,063.7 ms` mean (`741.8 ms` min) |
| Mid-carry held-object retention on `HARD_ABORT` | `100.0%` (`4 / 4` grasped trials, `0` drops) |
| Post-detour completion (`220`-step cap, after ~31-step detour) | `100.0%` (`4 / 4`) on `t0, t2`; `40.0%` (`4 / 10`) across `t0..t4` |

Known limitations:

- **Step budget after late detours**: On multi-stage tasks (`t1`, `t3` elevated box pick, `t4` cabinet drawer pick), spending ~31 steps on the initial detour plus an extra `robot.look()` re-triangulation call after preemption can reach `LIBERO-PRO`'s unmodified `220`-step horizon cap.
- **Acoustic echo in open-air speaker setups**: Live microphone sessions without headphones or acoustic echo cancellation can feed the `48 kHz` assistant voice back into the `16 kHz` input stream; use a headset or echo-cancelled input device.
