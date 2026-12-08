# Direct domestic origin for the public .ai domains

`live.fourhz.ai` and `preview.live.fourhz.ai` resolve directly to `106.52.52.196` (Route 53 simple A records, TTL 60). The Singapore relay addresses are removed from DNS. Browser URLs stay on `.ai`; there is no HTTP redirect to `.cn`.

On that domestic origin, `fourhz-live-ai.service` runs this domain adapter on loopback `18882`. Its only upstreams are the existing local public service on `18880` and preview service on `18881`. The browser's `.ai` origin, host-only visitor cookies, bootstrap endpoint, scoped preview CSP and WebSocket interface are preserved. No cross-border or Singapore upstream is used. The existing `.cn` and authenticated AmphionLive sites keep their services and directories.

Install the adapter under `/opt/fourhz-live-domestic-alias/`, preserving the `domestic-alias` and `singapore-relay` subdirectories for its import. Install the unit and `nginx.conf` as `/etc/nginx/conf.d/fourhz-live-ai.conf`. Validate HTTPS, bootstrap, voice and sandbox preview against the domestic IP before switching DNS. The two-name TLS lineage is managed by the domestic host's existing Certbot account at `/etc/letsencrypt/live/live.fourhz.ai/`; no certificate keys belong in Git.

The previous Route 53 weighted records and Singapore services can be restored for rollback. Retire only those dedicated Live relay services after DNS TTL and established calls drain; never stop the servers or their unrelated services. Keep the original Singapore certificate files for rollback but disable its superseded renewal lineage once domestic renewal is configured.
