# FourHz Live public deployment — 2026-12-05

Public URL: https://live.fourhz.cn/app/ (root redirects to /app/).
The dedicated `fourhz-live.service` shares the existing AmphionLive server at
`ubuntu@106.52.52.196`, but uses its own Node proxy at 127.0.0.1:18880.
The original live.amphiondev.com nginx site and gateway service were not replaced.

Release: `/data2/fourhz-live/releases/20261205` (web + user hosts, demos, model prompt config).
Private environment: `/data2/fourhz-live/config/service.env` (0600).
Visitor history: `/data2/fourhz-live/data/user-events.jsonl` and its persistent `.secret`.
The gateway account `fourhz-live-public` owns the server-only API key and allows 8 sessions.
Visitors require neither account nor invitation. A single proxy process enforces 8 active
connections and a FIFO waiting queue; an upstream capacity queue may also apply because
the GPU model is shared with the existing service.

DNS A records: `live` and `preview.live` in fourhz.cn point to 106.52.52.196.
The preview origin is https://preview.live.fourhz.cn (loopback 18881), isolated from the
main site's cookies and storage. The certificate covers both hosts and is renewed by Certbot.
The nginx configs here are installed under `/etc/nginx/conf.d/`.

Statistics and conversation history require the private reporting Bearer key from the
environment file at `/user/stats` and `/user/history`; do not put that key in browser code.
The proxy records text from both directions; recognized speech depends on upstream `user.text`.

Validation: public HTTPS page/health/preview, anonymous cookie WebSocket session.ready,
model greeting audio and a synthetic text request returning reply text and PCM audio.
Queue integration tests simulate 9 clients and verify automatic admission when a slot frees.

Rollback: stop/disable only fourhz-live.service and remove only fourhz-live-{http,https}.conf,
then nginx -t and reload. The existing AmphionLive service is independent. Preserve the
history and private credentials when replacing a release.

## Public delegation and reporting update

The public catalog contains only Plain call, Web Browsing (`fourhz`), Game (`robot-yard`),
and Voice Coding (`blank`). Plain call omits the delegate tool; the three project scenes
must connect an online hosted agent before starting. Anonymous visitor credentials are
exchanged server-side at `/auth/public/visitor`; the gateway restricts issuance to the
`fourhz-live-public` service account. Each visitor gets an isolated child account and
hosted workspace. Enable with `AMPHIONLIVE_PUBLIC_DELEGATION=1` and
`AMPHIONLIVE_PUBLIC_WORKSPACE_URL=http://127.0.0.1:18869`.

Hosted preview tickets and management capabilities are scoped to each workspace. The
proxy relocates preview asset origins and CSP to live.fourhz.cn, retaining the opaque
sandbox. Game rendering and level switching were checked in browser; a separate anonymous
protocol smoke connected its hosted agent and completed a file creation task in Voice Coding.

Statistics reuse the original authenticated admin: https://live.amphiondev.com/app/#/admin/publicUsage
under 管理控制台 → 运行 → FourHz Live. Gateway admin-only endpoints `/admin/public-usage`
and `/admin/public-history` read the JSONL file with auditing. Anonymous/public service
credentials cannot access those endpoints. Implementation is in the sibling liveCode
repository and its deployed gateway release, with backups of patched files.

### Public browser entry packaging

Before activating a staged public release, run `node scripts/build-public-web.mjs <staged harness/hosts/public-web directory>` with the existing esbuild dependency installed. This bundles the exact staged browser modules into a content-hashed ESM file and updates only its HTML module entry. Keep the source modules, audio worklets, voice samples and previous bundles: their URLs remain in use by existing tabs and worklets resolve relative to the bundle in the same `/app/` directory. Upload the new bundle before switching `index.html`. Also stage a checksum-verified copy at `/opt/fourhz-live-relay/public/app/<bundle filename>` on all four Singapore nodes, with the versioned-bundle location in `singapore-relay/nginx.conf`; this avoids a slow first cross-border cache fill. Verify local HTTPS serves it before switching the origin HTML, then invalidate only the cached public HTML on Singapore nodes after activation. Roll back by restoring the previous HTML entry. No service restart or active WebSocket interruption is required.
