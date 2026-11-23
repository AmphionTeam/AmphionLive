# 4Hz Models and capabilities

4Hz provides speech transcription, speaker processing and voice analysis. The model names, capabilities and modes below reflect the current public documentation. Consult each API reference for supported parameters, limits and availability.

4Hz Spectrum is the display name of `fourhz-spectrum`, the model used for Speech-to-Text API. 4Hz Focus (`fourhz-focus`) provides the speaker capabilities below. Product names describe capabilities; model IDs are the values sent to the API.

## Speech transcription models

| Model ID | Capability | Modes | Reference |
| --- | --- | --- | --- |
| `fourhz-spectrum` | **Speech-to-Text API** — transcribe speech using the 4Hz Spectrum model. | Realtime, pre-recorded, synchronous | [Realtime](/docs/asr_standard_realtime/?lang=en), [pre-recorded](/docs/asr_standard_prerecorded/?lang=en), [synchronous](/docs/asr_standard_sync/?lang=en) |
| `fourhz-focus` | **Speaker Diarization** — distinguish speakers and label each contribution. Realtime and pre-recorded modes can optionally match saved voiceprints. | Realtime, pre-recorded, synchronous | [Realtime](/docs/asr_diarization_realtime/?lang=en), [pre-recorded](/docs/asr_diarization_prerecorded/?lang=en), [synchronous](/docs/asr_diarization_sync/?lang=en) |
| `fourhz-focus` | **Target Speech Recognition** — focus transcription on one designated speaker using an enrolled voiceprint. | Realtime, pre-recorded, synchronous | [Realtime](/docs/asr_target_realtime/?lang=en), [pre-recorded](/docs/asr_target_prerecorded/?lang=en), [synchronous](/docs/asr_target_sync/?lang=en) |

Parameters vary by mode. Consult the synchronous diarization reference for candidate voiceprint restrictions; target-speaker transcription requires a voiceprint. Reference quality, noise and overlapping speech affect results.

## Other voice capabilities

- **Voiceprint Management**: Enroll and manage reference voices. [Reference](/docs/speaker_management/?lang=en)
- **Sentiment Analysis**: Analyze emotional tone in speech with labels and descriptions. Playground requests both analyses for the same clip and displays them together. Results are model inferences, not definitive assessments of psychological state. [Labels](/docs/e2v/?lang=en) · [Descriptions](/docs/emotion_sync/?lang=en)
- **Audio Deepfake Detection**: Analyze synthetic speech cues to support source review; results do not prove identity or authenticity. [Reference](/docs/deepfake/?lang=en)

[Full machine-readable index](/llms.txt) · [Pricing](/llms/pricing.md) · [AI integration guidance](/ai/agent-instructions.md)
