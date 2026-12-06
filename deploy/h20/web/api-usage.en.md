# AmphionLive-1.0 9B: personal SKs and model access

1. Open https://live.amphiondev.com/app/ and paste the invite code from the Amphion Team. Enter your display name under **Your name** and select **Redeem** to sign in.
2. Go to Settings › Account › API / SK, enter a name and an expiry, then create and save the SK.
3. The SK is shown only once. If you lose it, revoke it and create a new one; the list shows when each key expires and was last used.

Each SK belongs to the signed-in account; creating, listing and revoking only ever touch your own keys. An SK's concurrent sessions are counted apart from the web page's (each against the account's limit), and it shares the account's daily quota. Once the account is disabled or the key expires or is revoked, it can no longer call the model and its open sessions are ended. Managing SKs needs an account sign-in; an SK cannot create or revoke other keys.

## Endpoints

| Item | Value |
| --- | --- |
| Base URL | `https://live.amphiondev.com/v1` |
| Model list | `GET /v1/models` |
| Model name | AmphionLive-1.0 9B |
| Realtime voice | `wss://live.amphiondev.com/v1/realtime` |
| Authentication | `Authorization: Bearer <SK>` |
| Protocol | Native bidirectional WebSocket |

SKs keep the existing `lck_` prefix and are not a model provider's upstream key. Keep them out of URLs, Git, logs and public front-end code. `/v1/models` in the path does not mean OpenAI SDK compatibility: there is no `/chat/completions` and no OpenAI Realtime event protocol.

List the models (set `LIVECODE_API_KEY` through a hidden prompt or similar first, so the real value stays out of your shell history):

```bash
export LIVECODE_BASE_URL=https://live.amphiondev.com/v1
curl --fail-with-body "$LIVECODE_BASE_URL/models" \
  -H "Authorization: Bearer $LIVECODE_API_KEY"
```

## Minimal Python audio example

Python 3.10 or later. The example only reads its input and saves the output; it does not open the microphone or play audio.

```bash
python3 -m venv .venv
. .venv/bin/activate
python -m pip install 'websockets>=15,<16' 'python-socks[asyncio]>=2.4,<3'
curl -fSLO https://live.amphiondev.com/app/realtime_client.py
python realtime_client.py question.wav --output reply.wav
```

The input is a **16 kHz, mono, PCM16 WAV**; the output `reply.wav` is a **48 kHz, mono, PCM16 WAV**. The example takes up to 5 minutes of input and by default appends 15 seconds of silence to receive the answer; for longer answers use `--tail-seconds 30`. It refuses to overwrite an existing output file.

Omit `--system-prompt` to use the configured QA prompt. To supply the complete system message, use `--system-prompt "Your role instruction"`. Add `--timeline run.jsonl` to record session settings and packet timing. The [evaluation section](https://live.amphiondev.com/app/api-guide.html?lang=en#evaluation) includes the current prompt and replay settings.

## WebSocket sequence

1. Connect to the realtime voice URL with the Bearer header. Send `{"type":"session.start","mode":"qa"}`.
2. You may get `queue`: keep waiting. When `session.ready` arrives, check `input_sample_rate:16000` and `output_sample_rate:48000`.
3. Every 20 ms send a 640-byte block of little-endian PCM16, and keep reading the binary audio and JSON text events coming back. Without a subprotocol, PCM is the default.
4. Read the `delta` field of each `reply.text` event for streaming captions and the `text` field of `reply.done` for the complete reply. `yield` means the model hands the turn over: a realtime player should drop audio it has not played yet, so an interrupted reply does not keep playing.
5. After the user stops talking, keep sending silence and receiving the answer. To finish, send `{"type":"session.end"}` and wait for `session.closed` or for the connection to close.

A browser's native WebSocket cannot add an Authorization header. First call `POST /auth/ws-ticket` with the Bearer header (body `{}`), then connect to `/v1/realtime?ticket=<ticket>`. A ticket works once and for 60 seconds; do not put the SK in a query parameter. Cross-origin browsers are allowed only from the origins the service is configured for.

For tool calls, register the schemas in `session.start.session_tools` using delegation mode. The guide has a [complete tool exchange](https://live.amphiondev.com/app/api-guide.html?lang=en#tools) and [per-demo prompts and tools](https://live.amphiondev.com/app/api-guide.html?lang=en#demos).

## Troubleshooting

| What you see | What to do |
| --- | --- |
| HTTP 401 | Check the Bearer header, whether the SK has expired or been revoked, and the account's status |
| HTTP 403 | An SK cannot manage the account; manage keys while signed in to your account, and check the allowed origins for browsers |
| HTTP 400 Unknown model | Use the default realtime URL, or an explicit ID from GET /v1/models |
| HTTP 503 / queue | The model is not ready or is busy; wait or try again later |
| `user_limit` / `daily_limit` | Close the account's other sessions, or ask an administrator to adjust the quota |
| Handshake works but no sound | Send session.start and wait for ready first; check the input format, real-time sending and the silent tail |

API calls follow the service's existing audio and text recording and retention policies.
