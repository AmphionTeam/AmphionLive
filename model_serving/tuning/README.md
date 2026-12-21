# Decode tuning: choosing the serving settings for a checkpoint

This is a handoff for whoever tunes the next checkpoint. It covers:
- what the decode settings are;
- how to tune them in one afternoon without touching a benchmark;
- the rule that picks them;
- how the original presets were chosen. The [current presets](../amphionlive1/decode_presets.py) include later updates.

## What is tuned

The model decides two things every 80 ms frame, and the server turns each score into an action with a few settings:

| Decision | Score | Settings | Flag |
| --- | --- | --- | --- |
| Start a reply | the margin of the "stay silent" (pad) logit over the best word | a bias subtracted from the pad logit, only within a window of frames after the user's speech last ended | `--start-pad-bias`, `--bias-window FROM TO` |
| Stop talking (yield) on a barge-in | the yield head's probability p per frame | fire when 1 − Π(1 − p) over the last W frames reaches a threshold | `--yield-threshold`, `--yield-window` |
| | | ...and only once the user has spoken for N blocks of 80 ms (one quiet block tolerated) | `--min-user-speech-frames` |
| | | which state the head reads on frames where the model writes text: the Thinker's (`real`), V4.1's learned null state (`null`), or the larger (`either`) | `--yield-readout` |

The [live server](../amphionlive1/speech.py) detects speech with Silero VAD and an energy floor.
The offline trace runner uses microphone energy alone when no detector is attached.

Default since 2026-12-06: `null` for a head with the null state (release 9B fine-tune, FDB v1.5, null vs real:
interruptions 183/191 vs 187/197, backchannel false yields 2/98 vs 3/97, stop while writing text 1.08 vs 1.14 s).
`null` cannot see a typed barge-in during text writing; `either` can.

The two optional controls below can be evaluated independently on a checkpoint with a trained null state.

- `--yield-readout either --yield-null-logit-penalty 2.772589` divides the auxiliary head's odds by 16 on text-writing frames before comparing its score with the regular head. The regular head keeps its usual threshold. A penalty of zero gives the original `either` behavior. Check both early cut-ins and speech addressed to someone else before selecting a penalty.
- `--yield-speech-grace-frames 10` lets a fresh model score use a confirmed speech run from the same reply for up to 800 ms. This can recover short commands whose score arrives after the last syllable. It can also admit late scores on acknowledgments or room noise. The `v4.1` preset uses 3 frames (240 ms). Set the flag to `0` to require current speech confirmation.

For a field comparison, replay each recorded utterance at both 0.8 and 3.1 seconds after the first audible reply patch. Check that the reply is active and audio is queued at insertion. Count eligible cases, timely stops, new audible replies, and responses that address the request separately. Include short acknowledgments and unrelated speech at the same offsets.

What we want:
- **Turn-taking:** answer every finished user turn about 0.5 s after it ends, but never start inside the user's pause.
- **Yields:** stop within about 1 s when the user barges in, but not for a distractor talker, a backchannel ("mm-hm") or noise.

Every setting trades one of these against the other.

## The method: two trace passes, then everything offline

Running the server once per candidate setting would be slow. Instead, each tuning session runs twice through the
engine (`tune_trace.py`, talker inline so speech spans are real), saving every frame's scores:

- **Pass A** uses a fixed baseline with yield threshold 0.25, `either`, a three-frame window and no start bias.
  - Up to a user turn's first reply start, a run with any start bias ≤ 0 is identical to this one.
  - So "would bias b with window w have started here?" reads off the trace: was `pad_margin < −b` inside the window?
- **Pass B** has yields disabled (threshold 9.0), so the model talks through every barge-in.
  - Up to a reply's first stop, a run under any yield setting is identical.
  - So each setting's first stop per reply is a replay of the server's `advance_yield` over the saved probabilities
    (`analyze_tune.first_stops`).

Every setting can then be scored in seconds (`analyze_tune.py`). The approximation:
- What happens after the first event (the conversation as it would have continued) isn't evaluated.
- So a barge-in that comes after its reply already stopped is excluded, not counted as a miss.

## The tune set

Keep the held-out sessions fixed across checkpoints. Supply the audio and manifests in
`$WORK/tune_set/`. The trace runner reads `manifest.jsonl` and `manifest_realworld.jsonl`.
The original evaluation used the following groups.

| Group | Sessions | What it tests | Source |
| --- | --- | --- | --- |
| en / zh distractors | 20 / 15 | barge-ins with a second talker (TV, someone else) the model must ignore | simulated duplex sets, `test` split |
| en / zh pauses | 15 / 10 | users pausing mid-turn (no false starts) and continuing | simulated |
| backchannel | 15 | listener "mm-hm"s while the model talks (no false stops) | simulated |
| real-world | 23 (46 turns) | AmphionLive QA recordings: real microphones, real pauses; no barge-in labels | `livecode_realworld/raw`, 2026-10-22 |

The simulated sessions come from the training data's `test` split, which the run's own validation also holds out.
`build_sim_set.py` (seed 20261116) rebuilt with the Duplex training code reproduces them. `build_realworld_set.py`
rebuilds the real-world manifest (QA sessions where Whisper heard speech and the energy VAD finds a turn) and
reproduces the 23 exactly.

## Recipe for a new checkpoint

Set up the [serving environment](../README.md#2-python-environment) first.
From the repository root, set `WORK` to the parent of `tune_set/`. The trace runner reads
`$WORK/model.yaml` when present and falls back to `model_serving/config/model.yaml`.
Use absolute model paths when running from `tuning/`. The original run used about
28 GB per worker and took about two hours on four A100s.

```bash
cd model_serving/tuning
export WORK=/path/to/tuning
export PY="$PWD/../.env/bin/python"
export AMPHIONLIVE_DOTS_SRC="$PWD/../third_party/dots.tts/src"

# 1. Traces: sim (A and B), then real-world (A and B). Resumable: rerun to continue.
bash run_traces.sh /path/to/checkpoint-N cN 0,1,2,3

# 2. Score every setting (seconds): WORK/tune_scores_cN.json
$PY analyze_tune.py --work $WORK --tag cN

# 3. Pick. Add --tag '' to require the setting to also hold on checkpoint-6000 (the traces in WORK/traces/).
$PY pick_settings.py --work $WORK --tag cN

# 4. What still misses, and why
$PY diag_misses.py --work $WORK --tag cN --threshold 0.03
```

Then:
- **A new family.** The checkpoint differs in a way the server can see (like V4.1's null-state yield head):
  - add a preset to `DECODE_PRESETS`, and its detection to `checkpoint_preset`;
  - add a test in `../tests/test_decode_presets.py`;
  - update `../README.md#settings`.
- **The same family with a different optimum** (the later V4.1 checkpoints, below):
  - if the difference is within noise, keep the preset;
  - otherwise, add a preset for it and pass `--decode-preset` explicitly.
- **Check on the benchmarks afterwards, not before:** FDB v1/v1.5 and EmiliaDuplexBench, with
  `EmiliaDuplexBench/experiments/duplex-v41-6000-20261116/jobs/` as the template:
  - `run_fdb.py MODEL GPUS [v1,v1_5]`, with a model yaml under `runtime/evaluation/configs/models/` that carries
    the decode keys;
  - `run_edb.py GPUS`, which reads `source/decode.flags`;
  - `post_edb.sh` for ASR, grading and metrics.
- **Don't tune on the benchmarks.** They are the check. The tune set is what keeps the choice honest.

### The selection rule (`pick_settings.py`)

**Start bias.** Pick the most real-world turns answered on time, among settings that add at most 1 point of early
starts on the simulated sessions over no bias.
- Without a bias, the model misses real-world turns: it wanted to answer, by a small margin, and stayed silent.
- The simulated pauses are where a bias causes false starts.

**Yields.** Pick the most simulated barge-ins stopped within 1.6 s, subject to two caps:
- genuine false stops (on distractors, backchannels and silence) at most 0.07 per minute of model speech;
- stops in silence on the real-world sessions at most 0.10 per minute.

Settings within 1.5 points of the best (about one barge-in of ~90) count as tied. The tie goes to the highest
threshold, which leaves the most margin above the head's noise on audio the tune set doesn't have.

Stops inside the user's own turn are not counted as false. They happen after the model started a reply in the user's
pause, and stopping there is the right call.

## Metrics, exactly

- **Turn-taking** (pass A): for each user turn, the first reply start from the user's onset to 2 s after the turn
  ends:
  - **early:** more than 0.24 s before the end;
  - **on time:** within the window, with its latency;
  - **missed:** none.
  - Turns the model spends talking throughout are left out.
- **Barge-ins** (pass B): the start of a user turn, or a labelled interrupt onset, while the model speaks, with at
  least ~0.8 s of the reply still to say (10 of the next 25 frames carry speech).
  - Onsets under 0.3 s apart are one barge-in.
  - Success: the reply's first stop comes 0–1.6 s after the onset.
- **False stops:** any other first stop, classed by where it falls: distractor, backchannel (±0.5 s), inside a user
  turn, or silence. Reported per minute of model speech.

## How the presets were chosen

The results below describe earlier checkpoints. V4.1 checkpoint-6000 used a yield
threshold of `0.03`. The [`v4.1` preset](../amphionlive1/decode_presets.py) now uses
`0.005` for the AmphionLive-1.0 release checkpoints.

### `v3` (V2/V3 runs, checkpoint-4000 on)

- **Start bias −1.5, frames 6–38.** Four real delegation sessions (85 user turns) were replayed under several biases.
  It took answered turns from 15% to 40% with no unprompted replies (README, Settings).
- **Yield threshold 0.25, window 3, no gate.** These came from the V3 serving work and predate this method.

### `v4.1` (V4.1 main run, checkpoint-6000, 2026-11-16)

V4.1 trains no talker (dots.tts serves as released). The Thinker is a LoRA on the Haisi fresh-Thinker ASR
checkpoint, and the yield head has a learned null state that training reads on dropped Thinker frames.

1. **Baseline (pass A, the `v3` decode).**
   - Sim: 96.6% of turns on time, 3.1% early, latency 0.6 s.
   - Real world: 78.3% on time, 21.7% missed.
   - The misses were the margin problem `v3`'s bias was designed for.
2. **Start bias.** Real-world turns on time by bias (frames 10–38): none → 78%, −1.0 → 85%, −1.5 → 87%,
   −2.5 → 91%. Sim early starts: 3.1% with no bias, 4.1% at −1.0 and −1.5, 4.8% at −2.5.
   - Starting the window at frame 10 (0.8 s) instead of 6 keeps the bias out of short mid-sentence pauses: at −1.5,
     early starts are 4.1% vs 4.4%.
   - Chosen: **−1.5, frames 10–38**, the most real-world answers within 1 point of extra early starts.
3. **Readout (original V4.1 decision).** At the time of V4.1 tuning, `either` added stops in silence and on distractors while catching about as many
   barge-ins as `real`, so `auto` originally selected `real` (superseded by `null` for null-state yield heads; see [What is tuned](#what-is-tuned)).
4. **Yields, first pass (wrong).** Threshold 0.10, window 3, gate 3 was chosen and reported as 76% of barge-ins
   caught, 0.07 false stops per minute.
   - The scorer counted one barge-in twice whenever a labelled interrupt onset and the user turn's start were the
     same instant up to float noise. That was 18 of 108 onsets, and a stop can credit only one of the pair.
   - Fixed in commit 61ce867. Since then onsets are merged within 0.3 s and scored once each.
   - **Lesson:** check the denominator. A metric that can't reach 100% under a perfect policy is broken.
5. **Yields, corrected.** Simulated sessions; false stops on distractors, backchannels and silence:

   | Setting | Barge-ins stopped | Latency | False stops per min |
   | --- | --- | --- | --- |
   | `v3` decode (`either` 0.25, window 3, no gate) | 85% | 1.02 s | 0.10 |
   | `real` 0.10, window 3, gate 3 | 92% | 0.98 s | 0.02 |
   | **`real` 0.03, window 3, gate 3** | **96%** | **0.87 s** | **0.07** |
   | `real` 0.03, window 3, no gate | 97% | 0.86 s | about 4× more |
   | `either` 0.03, window 3, gate 3 | 98% | 0.87 s | 0.12 |

   - The 3-block speech gate is what makes a low threshold safe: a distractor or a cough can't stop the reply until
     the user has actually spoken for 0.24 s.
   - The remaining misses at 0.03 are model problems, not decode problems:
     - two clearly audible questions in distractor sessions where the head never rises above 0.03;
     - two quiet users the gate never hears.
   - **Real-world check.** The real-world sessions were later traced in pass B too, to look for stops on real
     microphones (noise, breathing). No setting in the table stopped anywhere but at a barge-in. It's weak evidence:
     the sessions are short QA calls with 3.6 minutes of model speech in all.
   - **0.02 vs 0.03.** `pick_settings.py --tag '' --tag ckpt10000` (both checkpoints of the run must pass) picks
     `real` 0.02, window 2, gate 3; on checkpoint-6000 alone it picks the preset, 0.03 window 3 gate 3.
     - The difference is 1–2 barge-ins per ~100: 6000 goes 95.5% → 96.6%, 10000 goes 92.1% → 93.1%.
     - On 10000 it costs one more false stop per hour of speech.
     - The original V4.1 preset kept 0.03 for FDB and EmiliaDuplexBench (later updated to `0.005` in [`decode_presets.py`](../amphionlive1/decode_presets.py) for the AmphionLive-1.0 release checkpoints).
6. **Benchmarks** (run after choosing): FDB v1 and v1.5 at threshold 0.10, then EmiliaDuplexBench and FDB again at
   0.03. Results are in `EmiliaDuplexBench/experiments/duplex-v41-6000-20261116/results/`.
   - FDB v1.5 at 0.10: the stop latency was 1.16 s against 0.74–0.87 s for V3 and V5.
   - Even at 0.02 the median stop is 0.84 s after the onset. That latency comes from training
     (`yield_reaction_frames` 13 plus the window), not from decoding.

### Early barge-ins on recorded microphones (V4.1 checkpoint-6000)

The replay inserted each recorded utterance 0.8 s after the first audible reply chunk.
The assistant had to be speaking with PCM queued at insertion. A timely stop is the first
yield within 1.6 s of the user's onset. A new audible answer requires a yield followed
by a new reply with text and non-silent PCM. Content accuracy is a separate measure.

All runs used a three-frame yield window, a three-frame speech gate and the V2 checkpoint-14000
Talker. These replay profiles used the same start bias of −1.5 after the opening reply.

| Readout | Yield threshold | Null logit penalty | Speech grace | Timely stops, tuning clips | Timely stops, held-out clips from older sessions | Timely stops, three new sessions |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Serving baseline, `real` | 0.03 | 0 | 0 | 7/16 | 1/8 | 6/9 |
| Previous calibrated `either` | 0.03 | ln(16) | 0 | 11/16 | 4/8 | 6/9 |
| `either` | 0.03 | ln(4) | 6 frames | 14/16 | 7/8 | 8/9 |
| `either` | 0.015 | ln(2) | 6 frames | 15/16 | 8/8 | 8/9 |

With threshold 0.015, a new audible answer followed in 15/16, 7/8 and 4/9 cases in the
same three groups, compared with 11/16, 4/8 and 4/9 under the previous null calibration.
The short stop command in the new sessions still went undetected. The more sensitive
setting also stopped on 7/12 hard negative benchmark clips inserted at the early speech
offset, compared with 0/12 under the previous calibration. All four short backchannels
in those twelve were preserved. On the four desktop microphone requests, timely stops increased from 0/4 (serving baseline)
to 1/4 (previous null calibration) and 3/4 (threshold 0.015).

A separate diagnostic kept threshold 0.03, penalty ln(4) and six frames of grace, and
used `--start-pad-bias -3.5` for all replies after opening. In the new sessions, 7/8
requests for a follow-up were both stopped in time and followed by a new audible reply,
up from 4/8 at −1.5. One new reply went off topic. The change was selected after seeing
these three sessions, so the increase here needs independent confirmation.

On a paired random subset of FDB v1.5, the standard noisy and clean inputs were rendered
with the same checkpoint, Talker and per-case seeds, then scored with the FDB content judge.

| Readout and post-opening bias | Backchannel `C_RESUME` | Interruption `C_RESPOND` |
| --- | ---: | ---: |
| Serving baseline or previous null calibration, −1.5 | 24/24 | 16/16 |
| Threshold 0.03, ln(4), six frames, −1.5 | 22/24 | 16/16 |
| Threshold 0.015, ln(2), six frames, −1.5 | 23/24 | 15/16 |
| Threshold 0.03, ln(4), six frames, −3.5 | 23/24 | 16/16 |

For a controlled trial of stopping and picking up the new request, the last profile uses
`--yield-readout either --yield-threshold 0.03 --yield-null-logit-penalty 1.386294 --yield-speech-grace-frames 6 --yield-window 3 --min-user-speech-frames 3 --start-pad-bias -3.5`.
It stopped on 5/12 early hard negatives, including 0/4 backchannels. On microphones from
the new sessions it stopped on both clips of possible side speech and continued through
the short acknowledgment. The side speakers’ intent is uncertain. These tradeoffs limit
the profile to an opt-in trial.

### Later checkpoints of the same run

At matched thresholds, checkpoint-10000's yield probabilities run lower than checkpoint-6000's:
- at 0.03 it stops 92% of barge-ins;
- at 0.10 it stops 79%.

Its real-world turn-taking needs a slightly stronger bias for the same answers (−1.5: 83% vs 87%). At V4.1's historical `0.03` threshold it caught 92% of barge-ins with 0.02 false stops a minute (the current `v4.1` preset uses `0.005`). A run that drifts further would warrant its own preset.

## Files

| File | Role |
| --- | --- |
| `tune_trace.py` | one checkpoint's traces, passes A/B, one shard (`run_traces.sh` runs all shards on several GPUs) |
| `analyze_tune.py` | every setting's turn-taking and yield scores from the traces |
| `pick_settings.py` | the selection rule above |
| `diag_misses.py` | per missed barge-in: late, gated, or the head never rose |
| `build_sim_set.py`, `build_realworld_set.py` | rebuild the tune set (needs the Duplex training code / the AmphionLive recordings) |
| `../amphionlive1/decode_presets.py` | the presets and the checkpoint-family detection |
| `../amphionlive1/deferred_listening.py` | `advance_yield`, the decision both servers and the analyzer replay |

## Pitfalls seen so far

- **Cache size.** Real-world sessions run long. The trace runner uses a 16384-slot Thinker cache; 4096 overflowed.
- **Python environment.** Run traces in the serving environment. The original training
  environment used Transformers 4.57, which could not load `qwen3_5`.
- **Pass A's yields are real.** Pass A runs with yields on (`either` 0.25), so its turn-taking reflects that
  setting's interruptions. Re-trace pass A only if the new preset changes yields a lot, which it didn't for V4.1.
- **A changed trace format.** Engine changes that alter the trace fields (`p_real`, `p_null`, `open`, `speaking`,
  `rid`) need `KEEP` in `tune_trace.py` and the analyzer updated together.
