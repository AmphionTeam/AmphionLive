# Hosted AmphionLive-1.0 for Desktop

Use a trusted hosted AmphionLive-1.0 service as the voice model while
[Desktop](../../docs/get-started/hosts/desktop.md) handles approvals and actions on your Mac.
The adapter discards spoken output and displays streamed text.

## Connect

Use Python 3.12 and `websockets` 15–17 on the Mac. Set these variables in the
adapter's private environment.

| Variable | Value |
| --- | --- |
| `AMPHION_HOSTED_URL` | Full `wss://` service endpoint without credentials, query or fragment |
| `AMPHION_HOSTED_TOKEN` | Bearer token for this service only |
| `AMPHION_TOKEN` | Separate random local secret of 24–256 printable ASCII characters without spaces |

Start the adapter from the repository root.

```bash
python3 model_serving/voice_control/hosted.py
```

In Desktop, open **Web controls**. In the portal's [AmphionLive Desktop](../../docs/get-started/hosts/desktop.md#start-a-voice-session)
section, select **AmphionLive-1.0** and register
`ws://127.0.0.1:8769/v1/voice-control` with the **local** secret.
Return to Desktop and click **Start voice** or **Text only**.
Use `--port` to change the local port. Keep the hosted token out of the app, shell
history and logs. Each adapter accepts one session at a time. Reconnect before
10 minutes or the service's own limit.

## What leaves your computer

Once connected, the service receives the selected language, tool definitions,
microphone audio or silence, typed input and tool receipts. Its recording, billing
and retention policies apply. The adapter uses a direct TLS connection with
certificate verification and refuses redirects. It sends no saved memories or
agent ID. It ignores memory requests and never executes actions.

## Compatibility

The adapter verifies that the service uses the `9b_deployment` prompt profile (note that
self-hosted 9B defaults to `--prompt-profile 9b_reproduction`, so pass
`--prompt-profile 9b_deployment` when connecting this adapter to a self-hosted 9B server),
along with the tool definitions, language, sample rates and checkpoint identifier before
accepting audio. The prompt must contain no added personal notes. A reported
`memory_enabled: true` or an attached agent blocks the session. Both current and legacy
hosted deployments keep the `delegate` and `memory` definitions in the model's context.

- With `memory_enabled: false`, the service must use the trained V5.1 schemas.
- A legacy deployment can omit that flag with the V5.1 delegate override. A
  delegate call with text alone then becomes a task. The missing flag does
  not verify the service's storage policy.

Leave `--desktop-prompt` off unless the endpoint supports `scene_instructions`.
When enabled, the returned prompt must include the requested desktop guidance
exactly. A mismatch closes the session before any audio is sent.

The local [session protocol](README.md#session-protocol) is the same with
`model` explicitly set to `AmphionLive-1.0`. The adapter never switches models.
