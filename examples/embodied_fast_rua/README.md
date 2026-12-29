# AmphionLive × Fast-RUA in LIBERO-PRO

Ask the simulated Panda arm to move toward the cabinet. While it moves, say
**“Wait, actually pick the black bowl and place it on the plate instead.”**
The console shows what AmphionLive heard, what it delegated and how the arm
moved. Watch the scene and wrist cameras side by side to inspect the
gripper during a stop.

[![The simulated arm pauses on a spoken correction, switches from the cabinet to the black bowl and brings it to the plate](target-switch.gif)](#deploy-the-console)

*Condensed replay of an earlier prototype run with scripted speech. The arm
pauses at step 48 and replans from the current pose. LIBERO-PRO reports
success at step 191. The controller flagged a possible slip at step 182,
and the episode ended before release could be verified.*

## Deploy the console

Run the simulator and model services on your own Linux host. The browser can
run on a separate computer. There is no shared demo service. This example
controls only the simulated arm.

Use Python 3.11 with venv, Git, Bash, system OSMesa libraries, and a browser
with Web Audio and AudioWorklet. Install `espeak-ng` for the optional spoken
prompts. You need GPU capacity for the speech, planning and segmentation
services. The commands below use three separate devices as an example.

### Prepare the simulator

From the repository root, in a checkout without spaces in its path (the
upstream setup writes unquoted paths to its environment file), run

```bash
cd examples/embodied_fast_rua
bash prepare.sh
```

[prepare.sh](prepare.sh) fetches the [Fast-RUA revision with streaming arm control](https://github.com/Lavoisier7/Fast-RUA/tree/f95a31a55b8916001459fae9d837d9a25deca2a3)
from [Fast-RUA #12](https://github.com/roboterax/Fast-RUA/pull/12).
It runs the pinned LIBERO-PRO installer under `.runtime/`, including the
scene assets and MuJoCo 3.3.0. With eSpeak NG installed, [voice_inputs.py](voice_inputs.py)
also generates the English prompts in `.prompts/`. Without them the microphone
works independently and the scripted buttons stay disabled. To use your own
speech files, supply all five named WAVs listed in that module, mono PCM16 at
16 kHz and at most 30 seconds each. Restart the console after changing files.

### Start your model services

Use separate shells and environments. For the Fast-RUA commands, start in
`examples/embodied_fast_rua`. Obtain the [planner, optional DFlash2 draft and SAM3 checkpoint](https://github.com/Lavoisier7/Fast-RUA/blob/f95a31a55b8916001459fae9d837d9a25deca2a3/README.md#1-libero-evaluation)
under their respective terms. Set `MODEL_PATH`, `DRAFT_MODEL` and
`SAM3_CHECKPOINT_PATH` to the local checkpoint paths.

1. **Planner.** In a [Fast-RUA serving environment](https://github.com/Lavoisier7/Fast-RUA/tree/f95a31a55b8916001459fae9d837d9a25deca2a3/serving)
   with vLLM 0.28.0, run the following. For standard decoding, replace
   `SPEC_METHOD=dflash` with `SPEC_METHOD=none` and omit the draft.

   ```bash
   CUDA_VISIBLE_DEVICES=0 MODEL_PATH="$MODEL_PATH" DRAFT_MODEL="$DRAFT_MODEL" \
     SPEC_METHOD=dflash MAX_MODEL_LEN=32768 MAX_NUM_SEQS=1 MAX_IMAGES=20 \
     bash .runtime/Fast-RUA/serving/serve_vllm.sh --seed 0 --enforce-eager
   ```

2. **Speech.** Follow the [AmphionLive-1.0 serving guide](../../model_serving/README.md)
   to set up the speech model, talker and captioning. From `model_serving/`
   with the checkpoint in `CKPT`, run

   ```bash
   CUDA_VISIBLE_DEVICES=1 python -m amphionlive1.server \
     --checkpoint "$CKPT" --user-asr --no-idle-pause
   ```

3. **Segmentation.** Use a separate environment with the [SAM3 dependencies](https://github.com/Lavoisier7/Fast-RUA/blob/f95a31a55b8916001459fae9d837d9a25deca2a3/harness/requirements.txt)
   and Meta's SAM3 package. Run

   ```bash
   CUDA_VISIBLE_DEVICES=2 python .runtime/Fast-RUA/harness/services/sam3_server.py \
     --checkpoint "$SAM3_CHECKPOINT_PATH" --port 18300 --cache-images 12
   ```

4. **Planner gateway.** This uses the simulator environment. It records
   planner requests and responses locally, including images and task text.

   ```bash
   source .runtime/Fast-RUA/harness/.bench-data/libero-pro/env.sh
   umask 077
   "$LIBERO_BENCH_PY" .runtime/Fast-RUA/serving/local_gateway.py \
     --model fast-rua-qwen27b --records-dir outputs/gateway
   ```

### Start the browser session

Wait for each service to finish loading. From the example directory, run
`bash run.sh`. The console binds to loopback and prints a dynamically
allocated port. Use that port in a browser on the host. For a remote host,
set `PORT` to the printed value and `GPU_HOST` to your own SSH destination
on the browser computer. Forward the same port on both ends.

```bash
ssh -N -L "$PORT:localhost:$PORT" "$GPU_HOST"
```

Use the forwarded local port in the browser. To select a console port or
override the model service ports, see `bash run.sh --help`. One browser
controls one episode. Opening the page never launches GPU jobs. If a service
was unavailable, start it and click **重置** (reset). Stop the console with
Ctrl+C and stop your model services separately.

## Try a correction or a stop

The controls are in Chinese. Use headphones and speak English for the examples.
The microphone sends audio only after you select **开启麦克风** and grant
permission. For a repeatable input, select a scenario and click **运行演示**.
The scripted mode supplies audio only. The model still has to plan the motion.

| Control | What to inspect |
| --- | --- |
| 运动中改口 · Redirect | After the first motion steps, the prompt changes from the cabinet to the bowl. Compare the caption, the hold and the new Fast-RUA goal. |
| 加入鼓励语 · Encourage | Insert “looks steady, keep going” during planning and check whether it causes a new delegation. |
| 搬运中停止 · Stop during transport | The stop prompt fires only if the controller reports holding and begins a raised lateral move. Watch the gripper and velocity. |
| 喊 Stop · Spoken stop | Send a stop prompt through the speech model. |
| 停止动作 · Panel stop | Request cancellation directly. Closing the operator connection also requests cancellation. |
| 控制事件与动作代码 · Inspect | Expand the event list and generated Python. Compare the step counter, wall clock and simulated time. |

## Execution and limits

- [The speech bridge](duplex_fastrua_bridge.py) streams 80 ms audio frames.
  A partial caption can request a hold or stop. Only a model delegation starts
  or changes a task. A queued follow-up is logged but isn't executed in this
  single-episode example.
- [The episode controller](live_episode.py) checks interruptions between
  groups of up to three `goto` steps. A replacement discards pending calls
  from the old turn and returns fresh images and hand position for replanning.
  Stop takes priority over queued changes. An in-flight model request or a
  blocking simulator operation can delay handling.
- [The camera process](live_camera.py) renders scene and wrist views from
  simulator state. Overlay positions are for display only. The simulation
  advances during control steps and pauses during planning and speech waits.
  The brake readout measures controller detection to RPC return. It excludes
  speech recognition and does not establish physical rest or object retention.
- The environment scores only the original bowl placement in
  `libero_spatial_swap_t0` at seed 0. A spoken acknowledgment, an accepted
  correction and environment success are three distinct events. No physical
  robot, latency guarantee or arbitrary spoken-goal evaluator is included.
- Use an isolated environment with trusted services. Fast-RUA runs generated
  Python through its harness. The [console](live_console.py) writes per-run
  events and step telemetry under `outputs/`. Keep that directory private.

## Check the integration

For CPU checks without model weights or simulation assets, use a fresh
Python 3.11 environment in the example directory.

```bash
bash prepare.sh --source-only
python -m pip install -r .runtime/Fast-RUA/harness/requirements.txt
python -m pytest -q tests .runtime/Fast-RUA/harness/tests/test_armserver_streaming.py
```

These tests cover routing, WebSocket transport, controller logic with test
doubles and the upstream kinematic test arm. To check a full deployment,
run both scenarios and inspect `events.jsonl` and `steps.jsonl` in the same
run directory. Check for an actual motion step before an interruption and
inspect subsequent velocity and finger width before drawing conclusions.

For a speech-only check, the original WAV client remains available.
With your AmphionLive service running, use

```bash
python -m pip install -r requirements.txt
python duplex_fastrua_bridge.py --wav command.wav --robot-busy
```

The live simulator was contributed by [@AlvieWang](https://github.com/AlvieWang).
It builds on [@Lavoisier7's original bridge and routing tests](https://github.com/AmphionTeam/AmphionLive/pull/181)
and the [Fast-RUA project](https://github.com/roboterax/Fast-RUA).
