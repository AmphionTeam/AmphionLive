# liveapi certificate renewal

`liveapi.amphiondev.com` uses its own Let's Encrypt certificate and the namespaced
versioned Opaque Secret
`amphionlive-gateway/liveapi-tls-cwp9kaxf`, referenced by the dedicated
Ingress `amphionlive-gateway/gateway`. Existing domains and their
certificates are not modified. Initial certificate expiry is 2027-03-07 01:32:57
UTC; its SAN is only `liveapi.amphiondev.com`.

DNSPod zone `amphiondev.com` contains the new `liveapi` CNAME (record ID
2474334902), pointing to the dedicated CLB `lb-6wyq3n9i`
(`lb-6wyq3n9i-5f8t1mcpbk9ndwy6.clb.gz-tencentclb.com`). ACME DNS-01 adds and
removes only the temporary `_acme-challenge.liveapi` TXT record.

## Installed renewal path

The operator's existing ACME scheduler runs four times daily. This domain's
`acme.sh --install-cert` reload command invokes a private operator copy of
`renew_certificate.py`; it is independent of the current Git checkout. Renewed
key/certificate files and the helper live under
`$HOME/.local/share/amphionlive-ops/liveapi/`, with private permissions. No key,
DNS credential, or kubeconfig belongs in Git.

The helper uses the existing Tencent TAT runner `ins-makva418` to reach the private
TKE API at `172.16.48.16`, using that runner's existing
`/root/.kube/amphionlive-prod` credentials and TLS server name. It uploads the renewed certificate to Tencent SSL, creates a versioned Opaque
Secret `liveapi-tls-<certificate-id-lowercase>` with **data** key
`qcloud_cert_id`, and patches only the dedicated Ingress `gateway`'s TLS
`secretName`. The initial SSL certificate ID is `cwp9kaxF`. A Secret metadata
annotation alone is not the TKE certificate contract; see the
[official configuration](https://cloud.tencent.com/document/product/457/45738).
Changing the referenced Secret also changes the Ingress spec generation, so a
renewal is reconciled even if a controller misses a Secret-only update. Existing
versioned Secrets remain available for rollback. No shared production Ingress
or other TLS Secret is changed, and no shared ingress restart occurs.
Transfer uses the authenticated cloud API and private temporary
files. Private keys go only to the authenticated SSL upload API; the TAT command carries
only the public certificate ID. Certificate/key bytes are never printed. A failed deployment returns a
nonzero exit status and its invocation ID for operator diagnosis.

Manual idempotent redeployment, from the configured operator host:

```sh
python3 deployment/amphionlive-gateway/renew_certificate.py \
  --cert "$HOME/.local/share/amphionlive-ops/liveapi/tls.crt" \
  --key "$HOME/.local/share/amphionlive-ops/liveapi/tls.key"
```

Force issuance is unnecessary for deploying an already renewed certificate.
After operator-host migration, reinstall the existing ACME account/DNS
credentials and this domain's `--install-cert` reload hook. A local renewal alone
is not deployment: the helper must succeed against TKE, and the public endpoint's
certificate expiry/fingerprint must match the renewed certificate.
