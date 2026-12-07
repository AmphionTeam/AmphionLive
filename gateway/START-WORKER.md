# One-command model worker

Install the model environment and download the intended checkpoint first. The
launcher does not install dependencies, download weights, change model settings
on another process, or stop an existing GPU service. Each runtime directory owns
one foreground supervisor; run it under systemd for automatic process restart.

Create a private JSON configuration outside the checkout, with mode 0600:

```json
{
  "python": "/opt/amphionlive/venv/bin/python",
  "checkpoint": "/models/amphionlive/checkpoint",
  "gpu": "0",
  "capacity": 1,
  "model_mode": "batched",
  "model_port": 8766,
  "harness_host": "10.0.1.20",
  "harness_port": 8876,
  "gateway": "https://liveapi.amphiondev.com",
  "worker_url": "ws://10.0.1.20:8876/internal/mux",
  "name": "gpu-01",
  "registry_token_file": "/etc/amphionlive/registry-token",
  "runtime_dir": "/var/lib/amphionlive/gpu-01",
  "startup_timeout": 1800,
  "model_args": [],
  "environment": {}
}
```

Use the actual node IP and checkpoint directory. The registry token file must be
mode 0600 and contain the gateway's private registration secret. It is never
placed on the command line. `environment` can contain worker-local supervisor
settings such as `DUPLEX_HOSTED_URL`, `DUPLEX_HOSTED_TOKEN_FILE` and
`DUPLEX_WORKSPACE_URL`. These optional hosted/workspace services require their
own existing installation and private configuration; this command launches the
model, CPU Harness and heartbeat agent, not Docker infrastructure or an LLM
provider account.

Start all three components with one command from the repository:

```sh
bash model_serving/scripts/start_worker.sh /etc/amphionlive/gpu-01.json
```

The launcher checks port availability and refuses to replace another service.
It starts the GPU model, waits for `/healthz`, starts the local CPU Harness,
waits for its readiness, then starts registration and continuing heartbeats.
Private component logs are written in `runtime_dir`. Model loading can take
minutes; the worker receives no traffic before readiness. Model startup arguments
are an argument array, never shell-evaluated. Endpoint/capacity flags are managed
by the launcher. Increase `capacity` only after verifying the actual GPU memory
and concurrent model behavior. Default batched mode enables trusted account
prompt handling. Explicit single mode is limited to capacity one.

Gracefully stop only this worker:

```sh
bash model_serving/scripts/stop_worker.sh /etc/amphionlive/gpu-01.json
```

Stop verifies the recorded supervisor process identity before signaling it.
The supervisor asks its registration agent to drain, waits for gateway-tracked
calls/cleanup, then stops its own Harness/model process groups. If drain fails or
times out, it leaves Harness/model alive and reports an error for operator
recovery. The old generic `stop_server.sh` is not used.

The worker URL must be reachable **from the TKE gateway pod**, not just from the
GPU machine. Private IPs require private routing/VPN; publishing the gateway's
DNS name does not create that route. If no private route exists, place a TLS
proxy on the worker and register its reachable `wss://IP:port/internal/mux`
endpoint, with a matching trusted certificate and restricted network access.
The Harness can terminate TLS itself: set `harness_tls_cert` and `harness_tls_key` together in
the private JSON and use a `wss://` worker URL. The default readiness URL becomes
`https://<worker-address>/healthz`; its certificate must match that address and
chain to a trusted CA. An optional `harness_health_url` can select another reachable,
properly verified HTTPS name for local readiness (for example split DNS).
TLS verification is never disabled. Certificate/network provisioning remains an
operator prerequisite. Do not expose the GPU model port or node's
management/provider services publicly.

Validation uses real child processes and HTTP health listeners with a synthetic
model executable. It proves startup order, registration-agent launch, graceful
drain and child cleanup; actual CUDA startup, model quality, network reachability
and gateway admission still require live deployment acceptance.
