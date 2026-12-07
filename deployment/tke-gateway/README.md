# TKE gateway deployment

The dedicated `amphionlive-gateway` namespace is on the domestic production TKE
cluster `cls-17eyrdg2`. The edge is a single CPU replica with `Recreate` updates,
a dedicated 10 GiB retained CBS volume and a separate nginx WebSocket proxy.
It does not mount a Kubernetes API token or receive cluster permissions.

Public endpoint: `https://liveapi.amphiondev.com`. Its dedicated CLB is
`lb-6wyq3n9i`; this avoids modifying the existing multi-product ingress. TKE CLB
ingresses cannot share an already managed CLB. The NodePort service is required
by the CLB ingress controller. Gateway HTTP traffic stays on pod loopback behind
nginx; external HTTPS terminates at the dedicated CLB.

`resources.json` is the deployment resource snapshot; runtime credentials are
intentionally absent. `gateway-bootstrap` is provisioned separately and copied
on first startup to owner-only files on the persistent volume. Subsequent
updates preserve account/signing-key/metrics storage and existing credentials.
`gateway-tcr-pull` is a server-side copy of the existing platform pull credential.
Do not replace it with a short-lived image-push token.

The registry initially allows private `10/8`, private `172.16/12` and the known
H20 host `106.52.52.196/32`. Additional public worker addresses must be approved
and added to the registry network allowlist before registration. Model/Harness
endpoints must be reachable from this TKE cluster; a heartbeat does not create
a network route or VPN to an otherwise unreachable GPU machine.

TLS renewal is documented in
[the certificate operations guide](../amphionlive-gateway/TLS-RENEWAL.md).
Tencent CLB TLS Secrets store `qcloud_cert_id` in Secret data, referring to the
uploaded Tencent SSL certificate. An ordinary PEM-only Kubernetes TLS Secret
is insufficient for this controller.

`/readyz` confirms the edge proxy is running; `/auth/methods` confirms the gateway
process. These operational endpoints do not imply any GPU is registered or
ready. Accountless WebSocket calls must be refused. GPU concurrency and model
quality require separately registered workers and real model acceptance.

This is a separate account database. No previous H20 accounts or workspaces are
migrated, and no existing browser/model routing is switched by this deployment.
