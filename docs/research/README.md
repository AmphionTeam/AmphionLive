# Research on AmphionLive

Share your research on full-duplex voice agents as a standalone example or a change to
the harness or model. You can contribute an example with or without a paper.

## What belongs where

| Your work is about | It goes in |
| --- | --- |
| A standalone research project or integration built on AmphionLive | This repository, `examples/<project>/` |
| How a voice agent hands off, steers, remembers, waits and reports: the harness | This repository, `harness/` |
| How the full-duplex model listens, thinks and speaks: the model and its serving | This repository, `model_serving/` |
| How full-duplex training data is made | EmiliaDuplex: the dataset and its generation pipeline |
| A new benchmark | EmiliaDuplex, measured with the models AmphionLive serves |

## Standalone research examples

Give each third-party project or integration its own self-contained `examples/<project>/`
directory. Keep its source code, `README.md`, configuration and dependency files there.
Put example-specific tests in `examples/<project>/tests/`. Keep example dependencies
optional so others can install, run and test the supported runtime without them.

Use the project's README to help others try the example and reproduce your results.

- Explain what the project does and who maintains it.
- Embed or link to visual demos near the top. Caption each one to explain what it shows.
- List prerequisites and the versions of AmphionLive and external dependencies you tested.
  Include the exact commit for any unreleased dependency.
- Include commands to set up, run and test the example. Describe how to reproduce the
  demo or results and note any known limitations.

## Harness research

The harness sits between a voice model and a coding agent, so one change here can be
measured with every model AmphionLive supports. A claim that a harness change helps is
strongest when it holds for more than one voice model: AmphionLive-1.0 and at least one hosted
realtime model.

Directions that fit:

- Memory that lasts across sessions: what to keep, when to recall it, and how to correct it.
- Different policies for handing off, steering, interrupting and reporting back.
- Plugging another component, such as a checker or a planner, between the voice and the
  agent.
- Reproducing published harness improvements and testing whether they hold across models.

Where to start in the code:

| Seam | Where |
| --- | --- |
| The task slot, pacing, approvals, notices and typed input every host shares | `harness/core` ([voice-interaction.md](../architecture/voice-interaction.md)) |
| Saved memories | `harness/core` and the trained memory tool ([voice.md](../user-guide/voice.md)) |
| A voice model behind the harness | `harness/provider` ([frontends.md](../architecture/frontends.md#writing-a-frontend)) |
| A new host | `harness/hosts` ([hosts.md](../architecture/hosts.md)) |
| Recording sessions and exporting them as data | `harness/recording` ([recording](../recording/README.md)) |

## Model research

AmphionLive-1.0 is served from `model_serving/` and trained with a contract the harness shares
([models](../models/README.md)). Its training code will be published on a dedicated training
branch of this repository (in preparation); model research that changes training will build
on it. Directions that fit:

- Memory inside the model.
- More than one speaker in a conversation.
- Thinking while listening, and closing the gap between what the model can do in voice and
  in text.
- Splitting fast replies from slower reasoning.
- Starting a reply early, before the user has finished, and recovering when the guess is
  wrong.
- More natural turn-taking and lower response latency.

Where to start in the code:

| Seam | Where |
| --- | --- |
| The streaming engine: one 80 ms frame at a time, encoder, Thinker and talker | `model_serving/amphionlive1` ([batched-engine.md](../models/amphionlive1/batched-engine.md)) |
| The trained contract: prompt, tools and event wording | `model_serving/config/frontend_contract*.json` and `harness/provider/amphionlive1` |
| Long calls | `model_serving/amphionlive1/long_session.py` ([long-session.md](../models/amphionlive1/long-session.md)) |
| Server-side conversation handling | `model_serving/conversation` ([conversation-runtime.md](../models/amphionlive1/conversation-runtime.md)) |

A new model version brings its contract file to `model_serving/config/`, its serving code to
`model_serving/`, and its frontend wording to `harness/provider/amphionlive1`, in one pull request.

## Sending your work back

1. Open an issue that says what you changed and how you measured it.
2. Keep the change behind a configuration switch when it alters default behavior, so
   others can compare with and without it.
3. Show the result: the metric, the models it was measured with, and how to reproduce it.
4. In the same pull request, add a short entry under
   [Research built on AmphionLive](../../README.md#research-built-on-amphionlive) in the
   root README. Link to your example for standalone projects and to your paper when available.

[CONTRIBUTING.md](../../.github/CONTRIBUTING.md) has the workflow and the checks.
