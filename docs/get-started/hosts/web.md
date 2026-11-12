# Browser client

Talk to AmphionLive-V1 from a browser on a laptop or a phone, with nothing installed but
Node.js. The client lives in `harness/hosts/web`; it is plain HTML and JavaScript, with no
build step.

The browser client talks to the model directly. It has no coding agent of its own, so it
runs the model in Q&A mode: a voice assistant you can interrupt at any time. To hand work to
a coding agent by voice, use a terminal host ([Pi](pi.md), [Claude Code](claude-code.md),
[Codex CLI](codex-cli.md)) or [DSH](dsh.md).

## Run it

1. Start the model server on a GPU node and open the tunnel to it, as in the
   [model guide](../../../model_serving/README.md#quick-start). The server listens on
   `ws://127.0.0.1:8765` by default.
2. On the machine with the browser:

   ```bash
   cd AmphionLive/harness/hosts/web
   node serve.mjs                                   # or: pnpm --filter @amphionlive/host-web start
   ```

3. Open `http://localhost:8790/app/`, allow the microphone, pick a voice and press start.

| Option | Default | |
| --- | --- | --- |
| `--port` (or `PORT`) | `8790` | Where the page is served, on `127.0.0.1` only |
| `--model` (or `AMPHIONLIVE_MODEL_URL`) | `ws://127.0.0.1:8765` | The model server's WebSocket address |

## What `serve.mjs` does

- Serves the client at `/app/`.
- Answers `GET /auth/methods` with `{"local": true}`. The client then skips sign-in and
  connects without a credential.
- Forwards `GET /healthz` and every WebSocket to the model server unchanged. The only
  change is the subprotocol: the client offers `livecode.opus.v1` and `livecode.pcm.v1`, and
  `serve.mjs` answers `livecode.pcm.v1`. The client then sends 16 kHz PCM and plays 48 kHz
  PCM, which is what the model server speaks.
- Answers every other `/auth/*` call with 404. That hides the views that need an account
  service (personal keys, saved memories, remote delegation, voiceprints, admin).

## A phone on the same network

Browsers allow the microphone only on `https://` pages or on `localhost`. To use a phone,
serve the page over HTTPS: for example, put a TLS reverse proxy in front of `serve.mjs`, or
forward the port to the phone over USB (`adb reverse tcp:8790 tcp:8790` on Android) and
open `http://localhost:8790/app/` there.

## Limitations

- Q&A only: no coding agent, so delegation is hidden.
- Raw PCM only: Opus needs the account gateway, which is not part of this repository.
- One model server serves one call at a time with `amphionlive1.server`; use
  `amphionlive1.batched_server` for several ([batched engine](../../models/amphionlive1/batched-engine.md)).
- The interface is in Chinese.
