# Spoken routing probe

Run from `harness/hosts/desktop` with Python 3.12 and `websockets` 15–17.
The offline tests use scripted responses on an ephemeral loopback socket.
They require no model, token, microphone or desktop access.
With Node.js 22.19+ installed, `RENDER=1 make test` also renders the orb
and starts the bundled local Web host with a disposable configuration. It
checks connection and language sync without opening a browser.

```bash
python3 -B Tests/test_voice_probe.py
python3 Tests/voice_probe.py --demo --prepare-only
```

Preparation uses macOS Samantha for English or Tingting with `--lang zh`.
Audio stays in temporary files and memory. For a measured run, use `make build`
to export the tools, disconnect the desktop app, and set `AMPHION_TOKEN` to the
local [bridge](../../../../model_serving/voice_control/README.md) token.
Choose the matching model and loopback port for each bridge. Use the same
16-tool catalog for a matched comparison. Native VoiceControl also accepts the
full 24-tool catalog in `desktop-tools.json`. For a native session in Chrome,
use the 21-tool subset in `chrome-tools.json`.

```bash
python3 Tests/voice_probe.py --demo --schema .build/hosted-tools.json \
  --model AmphionLive-VoiceControl-9B --url ws://127.0.0.1:8768/v1/voice-control \
  --output voice-control.json
python3 Tests/voice_probe.py --demo --schema .build/hosted-tools.json \
  --model AmphionLive-1.0 --url ws://127.0.0.1:8769/v1/voice-control \
  --output hosted.json
```

The demo sends “Open Chrome.”, “Open the GitHub website.”, “Scroll down once.”,
“Switch to the next browser tab.”, “Go back.” and “What color is a ripe banana?”
first in separate sessions, then in one session using the same PCM. The hosted
adapter forwards synthetic audio to its configured service. No desktop actions
run. Valid direct calls receive simulated success, even when routed incorrectly.
Omit `--demo` for the eight independent cases with no feedback.

Compare matching schema and PCM hashes. Each turn has 400 ms of lead silence,
20 ms packets and six seconds of trailing silence. Signed event and receipt
times start at the last voiced 10 ms window. A negative value means early
arrival. Events are listed as `[ms, type, frame, reason]`. A direct pass requires
one exact call with no rejection. The question requires text and no calls.
`by_condition` reports the median first-call latency for successful direct
routes. The native probe requests progress and reports `first_working_ms`
for the first recognized tool header separately from `first_reply_ms` for
the first nonempty reply text. Neither value measures screen rendering. These
metrics exclude desktop execution and answer accuracy.

## Back-to-back website requests

Run the English VoiceControl probe on macOS with an idle loopback server.
The command below sends synthetic audio and simulated dispatch receipts.
It never uses a microphone or opens a real website.

```bash
python3 Tests/voice_probe.py --follow-ups --schema .build/chrome-tools.json \
  --url ws://127.0.0.1:8768/v1/voice-control --output follow-ups.json
```

Each example joins two synthesized clips with a 0–840 ms gap on one audio
stream. A pass requires exactly two validated site calls in order. Check
`gap_ms`, `calls` and `receipt_sent_ms` to see when the model acted.
Times are relative to the end of the second request. The offline Swift tests
hold the first dispatch or review open, inject a second call and verify that
both finish in order. They also check Stop, duplicate requests, window changes
and separate approvals. The WebSocket test verifies the two result receipts.

## Native Chrome demo

Register the full desktop catalog and send Chrome's tools as the active profile,
just as the desktop app does when Chrome is in front. The bridge validates the
profile against the catalog before the model processes any audio.

```bash
python3 Tests/voice_probe.py --chrome --demo --catalog .build/desktop-tools.json \
  --schema .build/chrome-tools.json \
  --url ws://127.0.0.1:8768/v1/voice-control --output chrome.json
```

The 19 synthetic turns cover “Who are you?” twice, opening Chrome, distinguishing
“Open GitHub” from “Open Notes”, searching GitHub, opening results, scrolling
in both directions, going back, switching to the YouTube tab,
opening the first video, pausing and resuming playback, opening and closing a
tab, closing a window and a general question. The answer check verifies that
text arrived without a tool call. It does not grade the answer.
The probe never opens a browser or closes anything. Omit `--demo` for independent
turns without feedback. Use `--prepare-only` to inspect cases and PCM hashes offline.
The active-app examples use one fixed profile. The separate `test_wire.py`
suite tests app switching, cancellation and stale events on one socket.

### Compare short requests across voices

Check the voices installed on your Mac with `say -v '?'`. The following loop
synthesizes each request locally. Use `--prepare-only` to verify the voices
and input hashes without connecting to a server.

```bash
for voice in Samantha Daniel Karen Rishi Moira Tessa; do
  python3 Tests/voice_probe.py --chrome --demo --voice "$voice" --only 'Open GitHub.' \
    --catalog .build/desktop-tools.json --schema .build/chrome-tools.json \
    --url ws://127.0.0.1:8768/v1/voice-control --output "github-$voice.json" || break
done
```

Compare the `fresh` turn for each voice across builds using the same checkpoint,
language and PCM hashes. With one utterance, the `continuous` run is a repeat.
Count each voice once. A correct turn requires exactly one `open_website`
call with site `GitHub`. A second call, an app launch or a rejected call fails
that turn. As a control, try `--only 'Open Notes.'` with a new output filename
and check for a single `open_app` call with app `Notes`.

## Replay the desktop comparison

Start the [native server](../../../../model_serving/voice_control/README.md#start-the-server)
with `--desktop-prompt --fast-start` and the pinned step-10000 weights. On macOS,
disconnect the orb, export the same `AMPHION_TOKEN` as the server and keep the
SSH tunnel open. From `harness/hosts/desktop`, use Python 3.12 with
`websockets` 15–17 and run the following commands.

```bash
make build
python3 Tests/desktop_replay.py --smoke --output .build/smoke.json
python3 Tests/desktop_replay.py --output .build/original.json
```

The smoke test uses Samantha. The full test also needs Daniel, Karen, Rishi,
Moira, Tessa and Tingting. Use `--prepare-only` with a fresh output path to
verify the voices and input hashes offline. To repeat with the optional
identity, restart the same server with `--identity amphionlive` added and run
`python3 Tests/desktop_replay.py --output .build/amphionlive.json`. Compare
`inputs_sha256` and `tools_sha256` before comparing scores.

Each full run has 56 fresh commands, two five-command sessions, four
negated closes and eight identity questions. The probe synthesizes speech
locally and sends simulated receipts. It never executes actions or captures
the screen. Latency runs from the last voiced 10 ms window to the complete
tool call, including transport. The probe uses 400 ms of initial silence
and 133 trailing 20 ms packets. The identity score counts replies naming
AmphionLive without calling tools and is separate from command accuracy.

### Reference results

We replayed the same 78 turns on one A100 80 GB with the merged BF16 model.
The original role is the default. The third row repeats it after installing
the public weights and encoder in a new Python environment.

| VoiceControl setting | Single commands | In conversation | Negated closes with no action | Introduced itself as AmphionLive | Median / p90 time to a correct call |
| --- | ---: | ---: | ---: | ---: | ---: |
| Original | 52/56 | 10/10 | 4/4 | 0/8 | 811 / 907 ms |
| `--identity amphionlive` | 48/56 | 10/10 | 4/4 | 8/8 | 829 / 1,026 ms |
| Original, fresh environment | 52/56 | 10/10 | 4/4 | 0/8 | 811 / 891 ms |

With the original role, all six voices chose GitHub for “Open GitHub”.
Daniel's call arrived in 728 ms in the first run. Across the 66 commands,
the four misses were “Open Issues” twice, “Go back” and “Scroll up”.
Four of the eight identity questions triggered a tool request. The
optional identity avoided those requests in this run.

These are model routing results. No browser ran during this replay. Time for
approval, execution and page loading is extra. The four negative examples
cover only two phrasings. A longer pause or background speech can still
trigger unintended actions. Keep Manual approval on in a live session.
Synthetic voices can change between macOS versions. The input digest was
`07f42c017dbee1944e9522154ff58d980f0f3b61ef2bb0fc28aaf5e998dd65d5`.

## Link selection

`make test` also builds `.build/LinkProbe`. Supply one JSON object per line with
a `links` array and either `position` (first, second or third), `video`
(first, second or third), or `label`.
Each candidate has `label`, `url`, `rect` ([x, y, width, height]), Boolean
`main`, `heading` and `aux` flags, and an integer `index`. It prints the selected
index, `unresolved` or `blocked`. This checks the same ranking rules as the app.
It neither reads Accessibility data nor performs a click.
