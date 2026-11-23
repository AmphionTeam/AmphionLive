# Homepage sample audio

These files support local prerecorded listening demos. The isolated speaker tracks are stems of the prepared mixture, not results of live target-speaker inference. Emotion labels describe the prepared examples, not live model output. Source labels in the comparison identify known provenance, not an authenticity prediction.

## Recorded comparison sample

LibriSpeech sample 1272-128104-0001 from the clean validation subset, derived from LibriVox audiobooks. LibriSpeech corpus prepared by Vassil Panayotov with the assistance of Daniel Povey.

- Source: https://www.openslr.org/12
- Download mirror: https://huggingface.co/datasets/hf-internal-testing/librispeech_asr_dummy/tree/main/clean
- License: Creative Commons Attribution 4.0 https://creativecommons.org/licenses/by/4.0/
- Adaptations: resampled to 24 kHz mono PCM and gain normalized; spoken content unchanged.

## Synthetic samples

Speaker 0 and speaker 1 reuse the English homepage concept recordings generated on 2026-11-11 (en-US-GuyNeural / en-US-JennyNeural). Speaker 2 uses en-GB-RyanNeural. Emotion samples and the synthetic comparison use the voices recorded in the generation manifest. They are explicitly labelled synthesized demonstration material; no person's voice was cloned. Prepared stems share a common timeline for mix-versus-isolated listening. All audio is served locally; playback makes no third-party speech request.

## Reserve synthetic samples

`gallery-3.wav` through `gallery-7.wav` are local macOS speech-synthesis recordings generated on 2026-11-12 using Samantha, Daniel, Moira, Karen and Tessa. They are mono 24 kHz PCM WAV files. These five files remain available as reserve assets; the lower homepage four-line illustration does not play audio. They are not human recordings or live separation results.

## API playground sample

`target-reference.wav` repeats the active 0.120–2.565 s portion of `speaker-0.wav` three times (7.335 s) to meet the enrollment duration requirement. It is a prepared synthetic reference for the same voice in `mixture.wav`, not extracted by the target model. Running the sample submits real API requests and creates a key-scoped sample enrollment; the page attempts deletion after analysis, including failed or canceled analyses while the same identity remains active. Failed cleanup is reported with a voice-management link. Closing the tab or changing account may prevent cleanup; any remaining `4Hz sample voice` is visible and deletable in voice management. Emotion samples run both labels and descriptions; target samples run target and baseline transcription. These calls use account credit.
