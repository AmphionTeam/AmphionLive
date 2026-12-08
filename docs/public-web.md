# Public user demo

The separate browser client lives in `harness/hosts/public-web`. Start its Node proxy with:

```sh
AMPHIONLIVE_MODEL_URL=wss://your-model-host/ \
AMPHIONLIVE_MODEL_KEY=your-server-side-model-key \
AMPHIONLIVE_USER_ADMIN_KEY=your-private-reporting-key \
node harness/hosts/web/serve.mjs --public-user --port 8791 --no-open
```

Open http://localhost:8791/app/. This mode requires no login or invite. The existing workspace UI and normal launch remain available without `--public-user`.

A signed, HttpOnly, SameSite cookie identifies each browser. This is an anonymous visitor identity, not a personal account: people on different browsers count separately, and clearing cookies creates a new identity. The model credential is sent only by the proxy to the upstream, never returned to the browser. No hosted account gateway source is present here; use a dedicated restricted upstream account/key for this public deployment. The local proxy disables all control and admin APIs in public mode.

The default append-only history is `~/.amphionlive/user-events.jsonl`, configurable with `AMPHIONLIVE_USER_HISTORY`. Its `.secret` sibling signs persistent visitor cookies; preserve it across restarts. Files are created with owner-only permissions. Visits, selected scenes, call starts/ends and user/model transcripts are recorded with time, visitor and session IDs. Voice input text requires the upstream to emit `user.text`; no transcription is invented when it does not. The WebSocket proxy captures text directly, including interrupted assistant replies on connection close. The frontend adds `usage_session` and `usage_scene` query fields for correlation; these are removed before forwarding upstream.

Administrative reports require `Authorization: Bearer <AMPHIONLIVE_USER_ADMIN_KEY>`:

- `GET /user/stats`: distinct browser visitors, session count, message count and scene selection counts.
- `GET /user/history`: events including input and answer text, timestamps and scene/session IDs.

`POST /user/events` accepts same-origin events of type `visit`, `scene`, `session.start`, `session.end` or `message`. These usage events are browser telemetry; they are not billing records. Transcript capture occurs independently in the server proxy. Stats/history are unavailable unless an admin key is configured. Histories currently have no automatic retention pruning; manage the configured JSONL file according to deployment needs.

The launcher binds to loopback. For a shared deployment, put an HTTPS reverse proxy in front of it and proxy WebSocket upgrades; preserve Host/Origin consistency and provide your own deployment rate limits. Do not expose the normal local workspace launcher as the public demo.

## Concurrent use

Public mode admits eight concurrent voice WebSocket connections. Additional connections receive a successful browser handshake immediately and `queue` messages with their FIFO position and a busy notice. Once an active connection ends or fails, the earliest waiting connection is connected upstream automatically. Cancellation removes that visitor from the queue. Only up to 64 KiB of startup text/control frames are retained while waiting; queued microphone audio is discarded. Upstream handshake failures release the slot, and a 15-second upstream handshake timeout prevents stalled connections from holding capacity indefinitely. This limit applies per proxy process, so run one public proxy process for the deployment or provide shared admission control when scaling replicas.

## Hosted delegation with visitor isolation

When the gateway provides the service-key-only `/auth/public/visitor` exchange, enable `AMPHIONLIVE_PUBLIC_DELEGATION=1` and set `AMPHIONLIVE_PUBLIC_WORKSPACE_URL=http://127.0.0.1:18869`. The gateway must configure `DUPLEX_PUBLIC_SERVICE_USER` to the dedicated service account ID. Only that account's API key may exchange a signed browser visitor identity for a short-lived child-account credential. The proxy caches that credential in server memory; it never returns it to the browser. Every visitor gets a separate gateway account, hosted executor and editable project directory. The browser remains in local authentication mode.

The public proxy allows only `GET /auth/agents` and `GET/POST /auth/hosted`; other account APIs stay unavailable. It forwards `/demo/session` with the visitor credential and the workspace service's expected Origin. The browser receives only scoped workspace manage/preview tickets. Workspace preview frames must use an opaque sandbox (`allow-scripts` without `allow-same-origin`); workspace CSP headers are preserved by the proxy. `AMPHIONLIVE_PUBLIC_WORKSPACE_ORIGIN` can override the upstream workspace service Origin, defaulting to `https://livecode.amphiondev.com`.

For scene delegation the browser sends `demo_workspace` in `session.start`; the gateway directs hosted agent tasks into `/workspace/amphion-demo-workspaces/<scene>`. Plain calls remain in QA mode. Without the gateway exchange or a usable hosted agent, the frontend should report delegation unavailability explicitly and avoid presenting delegation as enabled.

## Source and deployment layout

The public `/app/` client is `harness/hosts/public-web/`; the separate authenticated workspace client remains `harness/hosts/web/`. The source entry is `app.js`. `node scripts/build-public-web.mjs <staged client directory>` generates the versioned browser bundle used in production. Public URLs and the existing `--public-user` launch option stay compatible.
