# AmphionLive × Unitree Go2

Deploy the MuJoCo simulator and voice gateway on your own computer. You can
drive Go2 with the keyboard immediately after setup. For voice control,
[connect your own AmphionLive server](#connect-amphionlive-10).

Say **“向右转”** (turn right),
then **“不对，改成向左转”** (actually, turn left) while it moves. Watch the
voice panel on the left and the simulated robot in the middle. The right panel
shows motion controls and simulation timing.

![Go2 in House 186 between the Amphion Live voice and MuJoCo control panels](go2-web.webp)

*House 186 with voice disconnected. The screenshot shows the original XVF3800
setup. The version here also offers a default microphone and WAV input.*

## Deploy the web simulator

Use Git, Bash, Node.js 22 with npm, Python 3.11+ and a WebGL 2 browser.
Run the commands below from the root of an AmphionLive checkout that includes
this example. Keep the repository layout intact. The gateway imports the
[Fast-RUA delegation helper](../embodied_fast_rua/duplex_fastrua_bridge.py).
No arm model or robot hardware is needed.

```bash
cd examples/embodied_go2
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r voice/requirements.txt
bash prepare.sh
python voice/server.py
```

Leave the terminal running. The gateway listens only on this computer and
prints the port assigned to your instance. Open the local simulator in a
browser on the same computer using that port. To choose a port yourself,
pass `--port` to `voice/server.py`.

To stop the gateway, press Ctrl+C. For subsequent launches, reuse the
prepared runtime. From `examples/embodied_go2`, run

```bash
source .venv/bin/activate
python voice/server.py
```

### Check the simulation

The simulator starts in 住宅 186 with the physical bridge disabled.
The panels are in Chinese. Use W/S to move,
A/D to turn, Q/E to sidestep and Space to stop. These controls work without a
speech model. Inspect pose and timing via `window.go2.state()`.

[prepare.sh](prepare.sh) checks out the [pinned Go2 simulator](https://github.com/syswonder/robot-unitree-go2-mujoco/tree/6b6fd9af5f3e6293ff15eb5ca61b4df3730199d3)
under `.runtime/`, applies [the integration patch](web.patch), copies the
[web modules](web/src) and installs dependencies from the upstream lockfile.
It downloads the scene assets, Go2 meshes and MoE Rough policy once.
To use a local Git clone, set `GO2_UPSTREAM` to its path before preparing.
To rebuild after editing the web modules, stop the server and move
`.runtime` aside first. The original checkout stays unchanged.

## Connect AmphionLive-1.0

1. In your own GPU environment, follow the [serving quickstart](../../model_serving/README.md)
   through checkpoint and environment setup. From `model_serving/` with
   `CKPT` set, start the model with its built-in captions enabled.

   ```bash
   python -m amphionlive1.server --checkpoint "$CKPT" --user-asr --no-idle-pause
   ```

2. Wait for the listening message. For a remote model use the SSH tunnel
   in the quickstart. The gateway uses the model server's default local port.
   For a custom deployment, set `AMPHION_SERVER` to your trusted WebSocket
   endpoint and restart the gateway with
   `python voice/server.py --server "$AMPHION_SERVER"`.
   One browser at a time can use the model.
3. Choose **系统默认麦克风** (default) or **XVF3800** (requires the
   BRIDGE I2S Slave 16k device). Click **开启麦克风** and grant permission.
   Wait for **已连接 · 持续监听**. Audio streams to the configured model.
   Use headphones to avoid feedback. **声音关** mutes replies.
4. Alternatively expand **语音文件测试** and choose your own short WAV,
   then click **发送 WAV**. Use mono audio up to 60 seconds and 12 MB.
   The browser uses the first channel and resamples to 16 kHz.
   Click **停止并断开** to stop and end either session.

| Say | Watch for |
| --- | --- |
| 往前走 → 慢一点 → 停下 | Walk forward, reduce speed during motion, then cancel. |
| 向右转 → 不对，改成向左转 | Interrupt a 90° right turn and turn left from the current heading. |
| 向右转 → 再一点 | Request another 30° from the measured heading in the same direction. |
| 暂停 → 继续 | Hold the current task, then resume the saved target. |

## What runs where

- The [audio worklet](web/src/go2Frames.js) and [browser client](web/src/go2Voice.js)
  stream mono PCM16 in 80 ms frames over the same-origin `/go2-voice` socket
  and play the model's 48 kHz replies.
- The [gateway](voice/gateway.py) receives streaming captions and delegate calls
  from one model session. Partial corrections can pause motion early. A delegate
  is required to start movement. The [Chinese rules](voice/knowledge.json)
  and [parser](voice/knowledge.py) handle defaults, units and corrections.
- The [motion driver](web/src/go2VoiceDrive.js) resolves relative commands using
  [measured pose and task context](web/src/go2VoiceContext.js). Watch **委托**
  (tool request), **运动** (action) and **实测** (velocity). A spoken reply
  alone does not confirm movement or completion.
- Keyboard takeover, loss of focus or disconnection cancels voice control.
  A stop clears the goal. The body can still settle. If the simulation falls
  behind wall time, use **停止并重新计时** and reconnect. **出声先暂停** is an
  optional local sound-level hold. Noise may trigger it.
- This is simulation only. Speech timing and recognition vary. No real robot,
  deployment credentials, recorded user audio or model weights are included.

## Checks

From this directory with the web environment activated, run

```bash
python -m unittest discover -s voice
(cd .runtime && npm test)
```

With the web server running, the optional browser smoke test uses Playwright
from the simulator lockfile. Use `CHROME_PATH` for an existing local Chrome or
install the matching Chromium first. In the test shell, export `GO2_PORT`
with the port printed by the web server.

```bash
(cd .runtime && npx playwright install chromium && node tests/go2-browser.mjs)
```

The smoke test checks House 186, the voice panel, a finite pose and local stop.
It does not open the microphone. For a voice check, use the utterances above
and inspect the action and pose. The Node tests also exercise the motion
driver with MuJoCo WASM. See [upstream notices](licenses/NOTICE) for attribution.

## Optional Python client

The independent native client uses a flat scene, a smaller vocabulary and
text replies. It can reuse the simulator checkout. In a Python 3.11 environment
run the following from this directory.

```bash
python -m pip install -r requirements.txt
python -m unittest discover -s tests
python go2.py --sim-root .runtime --demo
# With the model running and a mono 16 kHz PCM16 WAV
python go2.py --sim-root .runtime --wav command.wav
```

Add `--viewer` for the native viewer. The trace below shows the scripted
`--demo` run. The new left turn began at −46.2° and ended at +42.4°.
The timestamps describe simulation playback only.

![Measured heading during a scripted right turn, pause and left turn](heading.svg)
