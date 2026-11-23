# 4Hz integration guidance for AI coding tools

This guide helps developers find the relevant public 4Hz documentation. It is a navigation aid, not an API specification. Consult the current reference before producing code; do not invent endpoints, request fields, supported formats, limits, SDKs, prices or guarantees.

## Choose a capability

2. For transcription, identify the required processing mode: realtime, pre-recorded or synchronous. The supported parameters and response fields can differ by mode and capability.
3. Read the matching entry in [the documentation index](/llms.txt). The [public documentation content](/docs/content.json) is a JSON map of IDs to bilingual HTML documentation. Use the matching ID rather than assuming all modes accept the same fields.
4. Confirm authentication, media format and limits in that specific reference before writing or running requests. Follow the current service and account configuration for the user's deployment; examples may use a public endpoint that differs from their deployment.

## Integration boundaries

- Do not expose long-lived API keys in browser code, public repositories or logs. Consult the [WebSocket authentication guide](/docs/websocket_auth/?lang=en) for temporary credentials and the exact flow appropriate to the client.
- A voiceprint is required for target-speaker transcription. Diarization does not necessarily identify a known person; optional identification depends on the chosen interface. The synchronous diarization reference explicitly documents restrictions on candidate-based identification.
- Focus preview filtering is still being validated. Noise, overlapping speech and reference quality can affect results.
- Emotion analysis is an inference, not a diagnosis or definitive assessment of a person's internal state. AI-generated speech detection is an aid to review, not proof of authenticity or identity.
- Follow the current reference for audio duration, sizes, rate limits and error handling. Avoid silently truncating audio or retrying requests with side effects without an appropriate policy.

## Reference IDs

| Task | Documentation IDs |
| --- | --- |
| Standard transcription | `asr_standard_realtime`, `asr_standard_prerecorded`, `asr_standard_sync` |
| Diarization | `asr_diarization_realtime`, `asr_diarization_prerecorded`, `asr_diarization_sync` |
| Target speaker | `asr_target_realtime`, `asr_target_prerecorded`, `asr_target_sync` |
| Voiceprint Management | `speaker_management` |
| Emotion labels and descriptions | `e2v`, `e2v_prerecorded`, `emotion_sync`, `emotion_nonstreaming` |
| Detection and authentication | `deepfake`, `websocket_auth` |

See [the overview](/ai/overview.md) for product context and [the full index](/llms.txt) for direct links.
