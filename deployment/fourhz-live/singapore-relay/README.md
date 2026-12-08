# Singapore Live relay

Prepared 2026-12-08. Uses the existing Singapore CVM `ins-fkedtf6s`
(`129.226.146.82`, private `172.22.0.17`). No new CVM, CCN or cross-border
bandwidth has been purchased. Existing sites on this CVM are retained.

## Traffic and isolation

```
fourhz.ai → live.fourhz.ai → HTTPS live.fourhz.cn → existing shared Live queue/model
               Singapore         Guangzhou
```

The relay is bound to `127.0.0.1:18900`, behind a dedicated nginx virtual host.
It accepts only `live.fourhz.ai` and `preview.live.fourhz.ai`, with two fixed,
TLS-verified upstreams. It is not an open proxy. No model keys, visitor database
or independent session queue are copied to Singapore. Visitor cookies remain
host-only, Secure, HttpOnly and Partitioned; the domestic service remains the
single source of visitor identities, hosted workspaces and concurrency limits.

The main public Origin is checked before mapping it to the domestic service
Origin. Both response headers and textual assets relocate the exact service
origins. In particular, workspace preview CSP retains its opaque sandbox and
scoped script URLs. Binary assets and WebSocket audio frames are not rewritten.
Access logs record `$uri`, not query tickets or conversation bodies.

Current backhaul is the public internet. This is not a private CCN connection;
no latency guarantee or overseas reachability guarantee is implied.

## Activation

1. Add Route 53 A records, TTL 60, for `live.fourhz.ai` and
   `preview.live.fourhz.ai`, pointing to `129.226.146.82`. Check existing records
   first; do not replace an unrelated record or publish an unconfigured AAAA.
2. The HTTP ACME virtual host is installed in
   `/etc/nginx/conf.d/fourhz-live-sg.conf`; use the existing Certbot account to
   issue a certificate with both names and webroot `/var/www/fourhz-live-acme`.
   If new account/terms acceptance is requested, stop for the account owner.
3. Install `nginx.conf` at that path, run `nginx -t`, then reload nginx. Leave
   the other virtual hosts untouched. Install a renewal deploy hook which
   checks and reloads nginx; confirm the Certbot renewal timer is enabled.
4. Verify the public certificate, both public hosts, application JS/CSS,
   anonymous cookie/session, voice input/output and all three project previews.
5. Only after public verification, publish the web origin-selector change:
   overseas `fourhz.ai`, `www.fourhz.ai` and `test.fourhz.ai` use Singapore;
   domestic sites retain `live.fourhz.cn`. The selected exact iframe Origin
   and source window must both match for resize/focus messages.

The unit `fourhz-live-relay.service` is installed and enabled. Source is at
`/opt/fourhz-live-relay/relay.mjs`; Ubuntu's repository supplies `/usr/bin/node`.
Manage this service only; never restart unrelated CVM services.

## Verification

```
node --test deployment/fourhz-live/singapore-relay/relay.test.mjs
RELAY_URL=http://127.0.0.1:18900 node smoke.mjs /tmp/question-16k-mono-s16le.pcm
```

The smoke uses synthetic speech, creates one isolated anonymous workspace, and
checks the hosted agent plus `robot-yard`, `fourhz`, and `blank` previews. It
requires a real `user.text`, reply text and nonempty model audio before passing.
Transient visitor capabilities stay in a mode-0600 file in `/tmp`, never logs
or this repository. For public HTTPS, omit `RELAY_URL`.

First Singapore loopback-to-origin integration passed on 2026-12-08:
recognized “Hello, what is two plus three? Please answer in English”, answered
“2 plus 3 is 5.”, returned 168960 bytes of PCM audio, no protocol errors.
All three preview pages and the hosted agent passed. This precedes public DNS,
TLS, browser/microphone and overseas website acceptance; those are separate gates.

## Rollback

Revert the website origin selection to the domestic endpoint first, allowing
existing calls to finish. Stop/disable only `fourhz-live-relay.service` and
remove only its nginx virtual host after backing it up. Check/reload nginx.
Remove only the two DNS records added for this relay when no longer needed.
Do not modify the existing domestic Live service, data or CCN instance.

## 2026-12-08 performance follow-up

All four Singapore CVMs now serve the relay. Public JS/CSS/fonts/images/audio under
`/app/` use the local nginx cache in `static-cache.conf`, with a 10-minute freshness
period and background refresh. HTML, cookies, authenticated APIs, hosted workspace
responses and WebSocket frames are never cached. Enable HTTP/2 and gzip as shown
in `nginx.conf`. Cache hits measured from Singapore returned app.js in 25 ms.

The text relay now streams rather than buffering the whole origin response; its
fixed domain substitutions preserve byte length and Unicode across arbitrary
network chunks. Regression tests cover early output, isolation and WS bytes.

This update was deployed blue/green to `fourhz-live-relay-v2.service` on loopback
18901, using `/opt/fourhz-live-relay/relay-v2.mjs`. nginx was reloaded after the new
process passed its health probe. Drain the old 18900 unit before stopping it; do
not restart active calls. Ubuntu 22 nodes use an isolated verified Node 22 runtime
at `/opt/fourhz-live-relay/runtime/bin/node`; Ubuntu 24 uses its existing runtime.

Backhaul measurements vary significantly by CVM and time, including >20-second
public transfers on some paths. Static caching does not eliminate WS/model
backhaul delay. DNS IP rotation does not choose the fastest path.

The browser max-age remains 60 seconds; the Singapore proxy freshness is 10 minutes.
Before exposing a changed unversioned static file, clear the matching edge cache on
all four nodes (or deploy a versioned asset URL). API and WS locations have no cache.

## Cacheable HTML and independent identity bootstrap

Only the public `/app/` template is cached for ten minutes. nginx maps it to
`/public-shell` on relay v3 (loopback 18902); the relay removes `Set-Cookie`
from that static response. Original `/app/` proxy requests retain their cookie
contract. The preview host bypasses this public HTML rewrite entirely.

The `.ai` browser obtains a distinct signed visitor cookie using an uncached,
same-origin POST to `/user/bootstrap` before booting app requests or enabling
the start button. The relay gets this cookie from the existing domestic service,
keeping signing secrets and identity ownership in Guangzhou. Failed bootstrap
is retryable and never falls through to an anonymous WS session. `.cn` boot
remains compatible and does not request the new endpoint.

Stage relay compatibility on all four nodes first, deploy the bootstrap module
and client, purge their old edge entries, then enable the public HTML cache.
Use a new relay process plus nginx reload to preserve already-open WS sessions.
Clear the ten-minute `/app/` cache and changed asset entries on future releases.

DNS now uses weighted records: 129.226.146.82 and 43.134.47.161 have weight 100;
150.109.7.121 and 43.133.33.195 have weight 0 as manual standbys. TTL is 60.
No health checks or automatic failover are configured; zero weight does not
provide fault detection. This change followed large observed backhaul variance.


## Preview startup and sandbox follow-up

The active relay is v4 on loopback port 18903. It forwards opaque `Origin: null` requests only for `/demo-preview/<ticket>/...` GET/HEAD/OPTIONS/PUT routes; the domestic workspace service still validates the scoped ticket, expiry, allowed save filenames and sandbox CSP. App/auth/WebSocket routes retain their normal origin checks. A browser regression covers a readable preview while its Source file-list request is held, followed by a working Source tab. The user app now starts preview navigation before fetching file lists/source text.

For upgrades, start v4 beside v3, check the new port, then validate/reload the dedicated nginx virtual host. Keep v3 until established port-18902 connections drain. Keep the previous app bundle and HTML for rollback; stage the new bundle on all four Singapore relays before switching the HTML entry.


## Preview latency measurements and compressed backhaul

Controlled alternating tests with one browser/visitor and the same workspace (three old/new pairs) found medians of 14.0s vs 10.5s to visible content, and 19.8s vs 15.8s to the app header, for the earlier source-loading reorder. This is a modest improvement, not evidence that every preview loads in 4s. A separate cold call took 7.2s before preview navigation began because Agent startup ran first.

The next change preloads the existing site preview frame while preparing the Agent, reuses it when opening the call, and hides/stops it if preparation fails. The registry is not queried a redundant second time after an Agent is already online. Relay v5 uses loopback port 18904 and requests gzip only on capability-scoped preview traffic. The origin preview location compresses text/CSS/JS/font responses; the relay streams decompression before its existing origin relocation and inflated-size limit. Cookie/auth/WS requests retain identity encoding, preview responses remain no-store, and scoped-ticket validation and sandbox CSP are unchanged. Stage v5 alongside v4, reload only its nginx virtual host, and retire v4 only after established connections drain.


The hidden-frame preload above was rolled back after production repeats: first content took 17.5s and 17.4s in the first two samples despite a 7.0s earlier sample. Do not re-enable it based on a single measurement. v5 compressed backhaul, the scoped-origin fix and source-independent preview navigation remain active. Compression reduced one actual entry module from 104373 to 31816 wire bytes, but page-level timings remained variable; this is a transfer-size improvement, not a guaranteed latency improvement.
