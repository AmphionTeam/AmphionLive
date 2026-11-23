# fourhz.ai by voice

This project is a copy of fourhz.ai, the website of 4Hz: speech AI products and APIs (speech-to-text, speaker
diarization, target speaker recognition, emotion analysis, audio deepfake detection). People talk to you through a
voice assistant while they watch the site in a live preview. The site is a web app: its pages are routes such as
`/billing/`, built in the browser, so their HTML files are all the same shell. Read the text files below instead.

For every request about the site, your FIRST action is the `navigate` tool with the route from the table. Then
answer from "Site content" at the end of this file, in one or two short sentences, in the person's language; read a
text file only for a detail that is not there. Use `lang: "zh"` for Chinese, `lang: "en"` for English.

| Asked about | Route | Read |
|---|---|---|
| Home, what 4Hz is | `/` | `ai/overview.md` |
| Realtime speech-to-text | `/products/transcription/` | `discover/speech-to-text.html` |
| Transcribing recorded files | `/products/file-transcription/` | `discover/speech-to-text.html` |
| Speaker diarization | `/products/speaker-diarization/` | `discover/speaker-diarization.html` |
| Target speaker recognition | `/products/target-speaker/` | `discover/target-speaker.html` |
| Emotion analysis | `/products/emotion-analysis/` | `discover/voice-emotion.html` |
| Voiceprints | `/products/voiceprints/` | `docs/content.json` (`speaker_management`) |
| Deepfake detection | `/detect/` | `discover/ai-speech-detection.html` |
| Online playground | `/transcribe/` | `ai/overview.md` |
| Pricing | `/billing/` | `llms/pricing.md` |
| Benchmarks | `/benchmark/` | none |
| Developer console, API keys | `/developer/` | `ai/agent-instructions.md` |
| API docs, models | `/docs/start/` | `llms/models.md`, `docs/content.json` |
| Service status, privacy | `/status/`, `/privacy/` | none |

`docs/content.json` is large (440 KB): grep it for a document ID or keyword; never read it whole. Keep `<` and `>`
out of shell commands: they look like redirections and make the step wait for approval.

<!-- BEGIN site digest (demos/build-site-digest.py; do not edit by hand) -->

## Site content

The text of the site, page by page, in English (the site also has Chinese versions). Answer from it; read a file only for a detail that is not here. Still navigate to the page first.

Page / (home: what 4Hz is and does), from ai/overview.md:

```text
# 4Hz platform overview

4Hz provides speech transcription, speaker processing and voice analysis tools for people working with audio, developers and teams. Users can explore capabilities online or integrate the APIs into their applications.

## Homepage topic index

- [Live and recorded speech transcription](/#speech-transcription)
- [Speaker diarization and voiceprints](/#speaker-diarization)
- [Target-speaker transcription](/#target-speaker)
- [Emotion cues in speech](/#voice-emotion)
- [Audio deepfake detection](/#audio-deepfakes)
- [Getting started with the speech APIs](/#speech-api)

## Capabilities

- **Speech-to-Text API**: Convert speech into text using realtime, pre-recorded or synchronous processing. Optional text cleanup and translation depend on the selected interface and its parameters.
- **Speaker Diarization**: Organize speech by speaker. Some interfaces support matching saved voiceprints to known speakers; check the specific transport documentation.
- **Target Speech Recognition**: Select an enrolled voiceprint as a reference for transcription. The Focus preview's speaker filtering is still being validated; reference quality, noise and overlapping speech can affect results.
- **Voiceprint Management**: Enroll and manage reference voices for supported speaker features.
- **Sentiment Analysis**: Explore emotion labels or descriptions of vocal tone. These are model inferences, not definitive assessments of a person's psychological state.
- **Audio Deepfake Detection**: Analyze audio for signs of generated speech to support review. Results do not establish identity or prove authenticity or fabrication; review the source and original audio in context.

## Start here

- [Try the online experience](/transcribe/?lang=en)
- [Browse API documentation](/docs/?lang=en)
- [Machine-readable documentation index](/llms.txt)
- [Integration guidance for AI coding tools](/ai/agent-instructions.md)
- [Billing](/billing/?lang=en) and [privacy](/privacy/?lang=en)

Do not infer unsupported features, guaranteed accuracy, pricing, data retention policies, or service availability from this overview. Consult current documentation and the relevant product pages.
```

Page /products/transcription/ (realtime speech-to-text API), from discover/speech-to-text.html:

```text
4Hz / PRODUCT GUIDE
Speech-to-Text API and realtime transcription
Convert spoken audio into text for interviews, meetings, voice notes and applications. 4Hz provides realtime, pre-recorded and synchronous speech recognition interfaces. Try online Explore the product
How it works
Standard speech recognition uses fourhz-spectrum . Realtime processing returns transcription as audio is sent; pre-recorded and synchronous processing use their respective interfaces. Some interfaces support optional text cleanup or translation. Check the selected interface for supported parameters and limits. Read the API reference
Does standard transcription identify speakers?
Standard ASR does not separate or identify speakers. Choose speaker diarization when the transcript needs speaker labels.
Explore more 4Hz capabilities
```

Page /products/speaker-diarization/ (speaker diarization: who spoke when), from discover/speaker-diarization.html:

```text
4Hz / PRODUCT GUIDE
Speaker diarization and speaker-labeled transcription
Speaker diarization organizes a conversation by speaker, making it easier to follow interviews, meetings and discussions. Speaker labels distinguish turns without requiring advance voiceprint enrollment. Try online Explore the product
How it works
The fourhz-focus capability is documented for realtime, pre-recorded and synchronous ASR. Some interfaces can associate known voices using saved voiceprints. Support for voiceprint candidates differs by processing mode; check the applicable reference. Read the API reference
Does diarization automatically identify people?
Anonymous speaker labels distinguish voices; they do not by themselves establish a person’s identity. Known-speaker matching requires the appropriate voiceprint feature.
Explore more 4Hz capabilities
```

Page /products/target-speaker/ (target speaker recognition: transcribe the speaker you choose), from discover/target-speaker.html:

```text
4Hz / PRODUCT GUIDE
Target-speaker transcription
Target-speaker transcription uses an enrolled voiceprint to focus on a selected speaker in a conversation. It can help review one participant’s speech in an interview or shared space. Try online Explore the product
How it works
4Hz Focus supports realtime, pre-recorded and synchronous interfaces for target-speaker transcription. Select an existing voiceprint or enroll a reference before making a request. Filtering in the Focus preview is still being validated; noise, overlapping speech and reference quality can affect results. Read the API reference
Is a voiceprint required?
Yes. Enroll or select a reference voiceprint before using target-speaker transcription. Review results alongside the original audio.
Explore more 4Hz capabilities
```

Page /products/emotion-analysis/ (emotion and sentiment analysis of voice), from discover/voice-emotion.html:

```text
4Hz / PRODUCT GUIDE
Sentiment Analysis
4Hz sentiment analysis provides emotion labels or a description of vocal tone. These outputs can help organize recordings or identify moments to listen to again. Try online Explore the product
How it works
Emotion recognition and emotion description have separate synchronous and pre-recorded documentation. Select the output and processing mode that fits the task, and review the specific API reference for limits and supported parameters. Read the API reference
Can voice analysis determine a person’s true feelings?
No. The output is a model inference from audio, not a definitive assessment of a person’s internal or psychological state. Interpret it with context.
Explore more 4Hz capabilities
```

Page /detect/ (audio deepfake detection: is this speech AI-generated), from discover/ai-speech-detection.html:

```text
4Hz / PRODUCT GUIDE
AI-generated speech detection
4Hz analyzes recordings for cues associated with AI-generated speech. The result can help identify audio that warrants further review in content moderation, source verification or research. Try online Explore the product
How it works
The synchronous detection API accepts an audio file and returns a detection result. The documented API limit is 1–10 seconds and 25 MiB per file; consult the current API reference for formats, request fields and other limits. Read the API reference
Does a detection result prove an audio clip is genuine or fake?
No. The result does not establish identity or prove authenticity or fabrication. Noise, compression, re-recording, short clips and model scope can affect the analysis. Review the original audio and its source.
Explore more 4Hz capabilities
```

Page /billing/ (pricing), from llms/pricing.md:

```text
# 4Hz Pricing

4Hz charges against account balance based on server-measured usage. Effective unit rates, minimum charges, units and dates depend on the account's applicable quote and eligible coupons; they may vary by service, model, processing mode, region and currency. This document does not assert a universal price.

## Published reference rates

These are full USD service rates from the public [price list](https://portal.fourhz.ai/api/pricing). The [pricing page](/#/billing) shows target-speaker and diarization add-on differences above base transcription. These are not account-specific quotes.

| Capability | USD reference rate |
| --- | --- |
| 4Hz Spectrum (`fourhz-spectrum`) | $0.20 / hour |
| Target Speech Recognition (`target_asr`) | $0.30 / hour |
| Speaker diarization (`speaker_diarization`) | $0.28 / hour |
| Sentiment labels (`emotion_labels`) | $0.03 / hour |
| Sentiment descriptions (`tone_description`) | $0.30 / hour |
| Audio deepfake detection | $0.03 / detection |

## Billing basis

Cost = max(service minimum, measured usage × effective unit price). Charges use the account's settlement currency. Browser recording time, waiting time and local task counts are not the server's billing record. USD and CNY are not added together or converted at an assumed rate.

| Service | Model or mode | Billing basis |
| --- | --- | --- |
| Speech-to-Text API | `fourhz-spectrum` | Measured audio duration; realtime, pre-recorded and synchronous requests use their applicable rates. |
| Diarization and identification | `fourhz-focus` | Measured usage for the selected service; do not assume the standard ASR rate. |
| Target-speaker transcription | `fourhz-focus` | Use recorded processing usage; do not infer charges from output text length. |
| Sentiment Analysis | SEC / SER / E2V | Measured audio usage at the applicable service rate. |
| Voiceprint enrollment and management | Speaker enrollment | Check the applicable quote for the operation. |

## Coupons and usage

An eligible coupon's model price takes precedence. If it does not apply, the enabled model default or service standard rate applies. Audio already received or processed may still be billed after a realtime disconnect. Resubmission can create a new task and additional charges.

After signing in, review usage, orders, balance and top-up status in the console. Consult the current account and [billing page](/#/billing) for applicable quotes, trial terms and details.
```

Page /developer/ (developer console, API keys), from ai/agent-instructions.md:

```text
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
```

Page /docs/start/ (API documentation, getting started; models), from llms/models.md:

```text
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
```

Page API document `e2v` (docs/content.json; route /docs/e2v/):

```text
Sentiment Analysis · Labels · Synchronous
Sync accepts up to 10 seconds; use Pre-recorded for longer audio.
Try this endpoint →
Service endpoints
Service URL: https://api.fourhz.ai
Method / Protocol Path Content-Type / Frames Auth
POST /v1/emotion-recognition/sync multipart/form-data Authorization: <API Key>
Request parameters
Returns the final result with HTTP 200, never a pending task_id. PCM WAV only, 80 ms–10 seconds, maximum 20 MiB. Server processing waits up to 120 seconds. A normal synchronous call returns its final result without polling. A timeout or disconnect does not prove cancellation; do not retry blindly. Keep any job_id or X-Job-Id for investigation, and query a task only when its ID is available.
file: audio file. Returns best_label, best_score, top_emotions and duration_seconds when reported.
Parameter Type Required Description
file file Yes PCM WAV audio to analyze, 80
```

Page API document `emotion_nonstreaming` (docs/content.json; route /docs/emotion_nonstreaming/):

```text
Sentiment Analysis · Descriptions · Pre-recorded
Try this endpoint →
Service endpoints
Service URL: https://api.fourhz.ai
Method / Protocol Path Content-Type / Frames Auth
POST /v1/emotion-captioning/pre-recorded multipart/form-data Authorization: <API Key>
GET /v1/tasks/{task_id} — Authorization: <API Key>
Request parameters
Submission returns HTTP 202 with task_id, status=pending and task_type. Poll GET /v1/tasks/{task_id} using an API key from the same account, about once per second. States: pending, running, succeeded, failed, cancelled. Read result on success; read error and stop polling on failure. Maximum audio duration: one hour; upload limit: 20 MiB. Duration is enforced by the executor. Returns 503 when the task service is unavailable; never falls back to a synchronous result.
audio: audio file; mode: sec (default, natural-language captions) or ser (label classification); langu
```

Page API document `websocket_auth` (docs/content.json; route /docs/websocket_auth/):

```text
WebSocket tokens and authentication
Keep long-lived API keys on your server. Browsers receive temporary credentials. ASR compatibility tickets and generic ephemeral tokens use different fields and authentication flows.
Service endpoints
Service URL: https://api.fourhz.ai
Method / Protocol Path Content-Type / Frames Auth
GET /v1/token query Authorization: <API Key>
POST /auth/v1/ephemeral-tokens application/json Authorization: <API Key>
ASR single-use token cURL Python JavaScript curl -X GET 'https://api.fourhz.ai/v1/token?expires_in_seconds=60' \
-H "Authorization: $FOURHZ_API_KEY" # pip install requests
import os
import requests
from contextlib import ExitStack
url = "https://api.fourhz.ai/v1/token?expires_in_seconds=60"
headers = {"Authorization": os.environ["FOURHZ_API_KEY"]}
with ExitStack() as stack:
response = requests.request("GET", url, headers=headers, timeout=300)
response.rais
```

Page API document `e2v_prerecorded` (docs/content.json; route /docs/e2v_prerecorded/):

```text
Sentiment Analysis · Labels · Pre-recorded
Try this endpoint →
Service endpoints
Service URL: https://api.fourhz.ai
Method / Protocol Path Content-Type / Frames Auth
POST /v1/emotion-recognition/pre-recorded multipart/form-data Authorization: <API Key>
GET /v1/tasks/{task_id} — Authorization: <API Key>
Request parameters
Submission returns HTTP 202 with task_id, status=pending and task_type. Poll GET /v1/tasks/{task_id} using an API key from the same account, about once per second. States: pending, running, succeeded, failed, cancelled. Read result on success; read error and stop polling on failure. Maximum audio duration: one hour; upload limit: 20 MiB. Duration is enforced by the executor. Returns 503 when the task service is unavailable; never falls back to a synchronous result.
file: audio file.
Parameter Type Required Description
file file Yes PCM WAV audio to analyze, up to one hou
```

Page API document `emotion_sync` (docs/content.json; route /docs/emotion_sync/):

```text
Sentiment Analysis · Descriptions · Synchronous
Sync accepts up to 10 seconds; use Pre-recorded for longer audio.
Try this endpoint →
Service endpoints
Service URL: https://api.fourhz.ai
Method / Protocol Path Content-Type / Frames Auth
POST /v1/emotion-captioning/sync multipart/form-data Authorization: <API Key>
Request parameters
Returns the final result with HTTP 200, never a pending task_id. PCM WAV only, 80 ms–10 seconds, maximum 20 MiB. Server processing waits up to 120 seconds. A normal synchronous call returns its final result without polling. A timeout or disconnect does not prove cancellation; do not retry blindly. Keep any job_id or X-Job-Id for investigation, and query a task only when its ID is available.
audio: audio file; mode: sec (default, natural-language captions) or ser (label classification); language: result language hint, such as zh or en.
Parameter Type Required D
```

Page API document `asr_standard_realtime` (docs/content.json; route /docs/asr_standard_realtime/):

```text
4Hz / fourhz-spectrum
Speech-to-Text API · Realtime · RTT
Turn speech into accurate text for analytics and real-time voice AI.
Realtime · RTT · Pre-recorded · PRE · Synchronous · SYNC
Try this endpoint →
Service endpoints
Service URL: https://api.fourhz.ai
Method / Protocol Path Content-Type / Frames Auth
WebSocket /v1/asr/realtime JSON control + PCM16LE binary Authorization: <API Key> / ?token=…
Authentication
Use the raw API key without Bearer. Put it in the HTTP Authorization header; keep long-lived keys on the server.
Authorization: $FOURHZ_API_KEY
When a temporary credential is required, exchange the API key for a single-use token on the server and put the returned token in the token parameter of the WebSocket URL below. Mint a fresh token for each connection.
Request parameters
Field Type Required Default Description
speech_model string Yes fourhz-spectrum Select the speech recogni
```

Page API document `asr_standard_prerecorded` (docs/content.json; route /docs/asr_standard_prerecorded/):

```text
4Hz / fourhz-spectrum
Speech-to-Text API · Pre-recorded · PRE
Turn speech into accurate text for analytics and real-time voice AI.
Realtime · RTT · Pre-recorded · PRE · Synchronous · SYNC
Try this endpoint →
Service endpoints
Service URL: https://api.fourhz.ai
Method / Protocol Path Content-Type / Frames Auth
POST /v1/asr/pre-recorded/upload application/octet-stream Authorization: <API Key>
POST /v1/asr/pre-recorded/transcript application/json Authorization: <API Key>
GET /v1/asr/pre-recorded/transcript query Authorization: <API Key>
GET /v1/asr/pre-recorded/transcript/{id} — Authorization: <API Key>
DELETE /v1/asr/pre-recorded/transcript/{id} — Authorization: <API Key>
Authentication
Use the raw API key without Bearer. Put it in the HTTP Authorization header; keep long-lived keys on the server.
Authorization: $FOURHZ_API_KEY
Request parameters
Field Type Description
audio_url string Req
```

Page API document `asr_standard_sync` (docs/content.json; route /docs/asr_standard_sync/):

```text
4Hz / fourhz-spectrum
Speech-to-Text API · Synchronous · SYNC
Turn speech into accurate text for analytics and real-time voice AI.
Realtime · RTT · Pre-recorded · PRE · Synchronous · SYNC
Sync accepts up to 15 seconds; use the Pre-recorded API for longer audio.
Try this endpoint →
Service endpoints
Service URL: https://api.fourhz.ai
Method / Protocol Path Content-Type / Frames Auth
POST /v1/asr/sync multipart/form-data Authorization: <API Key>
Authentication
Use the raw API key without Bearer. Put it in the HTTP Authorization header; keep long-lived keys on the server.
Authorization: $FOURHZ_API_KEY
Request parameters
Field Type Description
audio file Required audio file, 80 ms–15 s, up to 40 MB.
config JSON object Optional multipart config JSON containing the fields below; model defaults to fourhz-spectrum.
model string fourhz-spectrum
sample_rate / channels integer Required for raw PCM
```

Page API document `asr_diarization_realtime` (docs/content.json; route /docs/asr_diarization_realtime/):

```text
4Hz / fourhz-focus
Speaker Diarization · Realtime · RTT
Distinguish speakers and label each contribution.
Realtime · RTT · Pre-recorded · PRE · Synchronous · SYNC
Try this endpoint →
Service endpoints
Service URL: https://api.fourhz.ai
Method / Protocol Path Content-Type / Frames Auth
WebSocket /v1/asr/realtime JSON control + PCM16LE binary Authorization: <API Key> / ?token=…
Two variants
Diarization only
speaker_labels=true returns anonymous roles without enrollment.
Diarization + speaker identification
Keep speaker_labels=true and supply fourhz_identify_candidates. Create candidates using enrollment. An unknown result or best_candidate is not a confirmed identity. Speaker enrollment
Authentication
Use the raw API key without Bearer. Put it in the HTTP Authorization header; keep long-lived keys on the server.
Authorization: $FOURHZ_API_KEY
When a temporary credential is required, exchan
```

Page API document `asr_diarization_prerecorded` (docs/content.json; route /docs/asr_diarization_prerecorded/):

```text
4Hz / fourhz-focus
Speaker Diarization · Pre-recorded · PRE
Distinguish speakers and label each contribution.
Realtime · RTT · Pre-recorded · PRE · Synchronous · SYNC
Try this endpoint →
Service endpoints
Service URL: https://api.fourhz.ai
Method / Protocol Path Content-Type / Frames Auth
POST /v1/asr/pre-recorded/upload application/octet-stream Authorization: <API Key>
POST /v1/asr/pre-recorded/transcript application/json Authorization: <API Key>
GET /v1/asr/pre-recorded/transcript query Authorization: <API Key>
GET /v1/asr/pre-recorded/transcript/{id} — Authorization: <API Key>
DELETE /v1/asr/pre-recorded/transcript/{id} — Authorization: <API Key>
Authentication
Use the raw API key without Bearer. Put it in the HTTP Authorization header; keep long-lived keys on the server.
Authorization: $FOURHZ_API_KEY
Two variants
Diarization only
speaker_labels=true returns anonymous roles without e
```

Page API document `asr_diarization_sync` (docs/content.json; route /docs/asr_diarization_sync/):

```text
4Hz / fourhz-focus
Speaker Diarization · Synchronous · SYNC
Distinguish speakers and label each contribution.
Realtime · RTT · Pre-recorded · PRE · Synchronous · SYNC
Sync accepts up to 15 seconds; use the Pre-recorded API for longer audio.
Try this endpoint →
Service endpoints
Service URL: https://api.fourhz.ai
Method / Protocol Path Content-Type / Frames Auth
POST /v1/asr/sync multipart/form-data Authorization: <API Key>
Two variants
Diarization only
speaker_labels=true returns anonymous roles without enrollment.
Diarization + speaker identification
Keep speaker_labels=true and supply fourhz_identify_candidates. Create candidates using enrollment. An unknown result or best_candidate is not a confirmed identity. Speaker enrollment
SYNC currently supports diarization only and does not accept fourhz_identify_candidates. Use this feature’s RTT or PRE endpoint for integrated speaker identif
```

Page API document `asr_target_realtime` (docs/content.json; route /docs/asr_target_realtime/):

```text
4Hz / fourhz-focus
Target Speech Recognition · Realtime · RTT
Focus transcription on one designated speaker amid noise and overlapping voices.
Realtime · RTT · Pre-recorded · PRE · Synchronous · SYNC
Try this endpoint →
Service endpoints
Service URL: https://api.fourhz.ai
Method / Protocol Path Content-Type / Frames Auth
WebSocket /v1/asr/realtime JSON control + PCM16LE binary Authorization: <API Key> / ?token=…
Prepare the target voice
Enroll the target voice and use the complete enrollment_id as fourhz_enrollment_id. Do not send speaker_labels or fourhz_identify_candidates; this mode only transcribes the target speaker. Speaker enrollment
Authentication
Use the raw API key without Bearer. Put it in the HTTP Authorization header; keep long-lived keys on the server.
Authorization: $FOURHZ_API_KEY
When a temporary credential is required, exchange the API key for a single-use token on the 
```

Page API document `asr_target_prerecorded` (docs/content.json; route /docs/asr_target_prerecorded/):

```text
4Hz / fourhz-focus
Target Speech Recognition · Pre-recorded · PRE
Focus transcription on one designated speaker amid noise and overlapping voices.
Realtime · RTT · Pre-recorded · PRE · Synchronous · SYNC
Try this endpoint →
Service endpoints
Service URL: https://api.fourhz.ai
Method / Protocol Path Content-Type / Frames Auth
POST /v1/asr/pre-recorded/upload application/octet-stream Authorization: <API Key>
POST /v1/asr/pre-recorded/transcript application/json Authorization: <API Key>
GET /v1/asr/pre-recorded/transcript query Authorization: <API Key>
GET /v1/asr/pre-recorded/transcript/{id} — Authorization: <API Key>
DELETE /v1/asr/pre-recorded/transcript/{id} — Authorization: <API Key>
Authentication
Use the raw API key without Bearer. Put it in the HTTP Authorization header; keep long-lived keys on the server.
Authorization: $FOURHZ_API_KEY
Parameter Type Required Description
file binar
```

Page API document `asr_target_sync` (docs/content.json; route /docs/asr_target_sync/):

```text
4Hz / fourhz-focus
Target Speech Recognition · Synchronous · SYNC
Focus transcription on one designated speaker amid noise and overlapping voices.
Realtime · RTT · Pre-recorded · PRE · Synchronous · SYNC
Sync accepts up to 15 seconds; use the Pre-recorded API for longer audio.
Try this endpoint →
Service endpoints
Service URL: https://api.fourhz.ai
Method / Protocol Path Content-Type / Frames Auth
POST /v1/asr/sync multipart/form-data Authorization: <API Key>
Prepare the target voice
Enroll the target voice and use the complete enrollment_id as fourhz_enrollment_id. Do not send speaker_labels or fourhz_identify_candidates; this mode only transcribes the target speaker. Speaker enrollment
Authentication
Use the raw API key without Bearer. Put it in the HTTP Authorization header; keep long-lived keys on the server.
Authorization: $FOURHZ_API_KEY
Request parameters
Field Type Required Descr
```

Page API document `asr_hotword_pools` (docs/content.json; route /docs/asr_hotword_pools/):

```text
ASR / Keyterms
Hotword pools
Save product names and technical terms once, then select the same glossary in Live ASR, pre-recorded and synchronous transcription.
← Back to Live ASR parameters
Endpoints
https://api.fourhz.ai
Method Path Action
POST /v1/asr/hotword-pools Create
GET /v1/asr/hotword-pools?limit=100&offset=0 List; optional query searches pool names
GET / PATCH / DELETE /v1/asr/hotword-pools/{pool_id} Inspect, update or delete
Authenticate with Authorization: YOUR_API_KEY. Pools belong to the API key's account; other accounts cannot inspect or use them. The retired /asr/v1/hotword-pools route is no longer available.
Create and update
Field Type Description
name string Required when creating; cannot be cleared on update. Up to 100 characters after trimming spaces.
language string Language label: auto (default) or a valid language code of up to 10 characters; other values return 
```

Page API document `deepfake` (docs/content.json; route /docs/deepfake/):

```text
Audio Deepfake Detection
Check for speech before analyzing synthesis cues. When no speech is detected, the result is “No speech” and no authenticity verdict is made.
Protocol HTTPS Workflow SYNC Input WAV / MP3 / M4A / FLAC
Try this endpoint →
Getting started
Authenticate with a 4Hz API key. Send multipart/form-data with required file field audio . The response contains the final result; no asynchronous task is created.
Choose a language for a complete request. Python requires requests ( python -m pip install requests ). Run JavaScript on a Node.js 22+ server: save it as detect.mjs , then run node detect.mjs . Set the FOURHZ_API_KEY environment variable and place a 1–10 second sample.wav in the current directory. Keep long-lived API keys out of browser code.
cURL Python JavaScript (Node.js)
curl https://api.fourhz.ai/v1/detect/sync \
-H "Authorization: $FOURHZ_API_KEY" \
-F "audio=@sampl
```

Page API document `speaker_management` (docs/content.json; route /docs/speaker_management/):

```text
Voiceprint Management
Register and manage voiceprints for target-speaker transcription and speaker identification.
Try this endpoint →
Create a voiceprint
POST https://api.fourhz.ai/v1/speaker-enrollments
Header: Authorization: <API Key> ; use the raw API key without Bearer.
Submit one 5–10 second clip by default. The browser trims longer uploads to the first continuous 10 seconds; the service validates it and uses the first continuous 5 seconds. Normalize enrollment audio to 16 kHz mono 16-bit PCM WAV with a WAV header. Direct API clients should convert before upload and must not send the headerless raw PCM16LE used by the realtime WebSocket API. Legacy three-clip uploads remain supported at 1–8 seconds per clip.
Request parameters
Parameter Type Required Description
audio file × 1 Yes · Multipart Use 16 kHz mono 16-bit PCM WAV with a WAV header. One 5–10 second clip; for the legacy for
```

<!-- END site digest -->
