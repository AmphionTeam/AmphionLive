# Register a model worker

Run the central gateway on CPU with durable account/signing-key/metrics storage. On each model machine, run the CPU harness plus local hosted supervisor/workspace service beside the GPU model. Register the **worker harness endpoint**, not the raw GPU model port. Each worker harness must expose the persistent multiplex transport at `/internal/mux`, readiness at `/healthz`, and capacity/status at `/status`. Private network reachability must work in both directions required by the actual deployment; registration does not create a tunnel or open a firewall.

On each model machine, install the same registry secret as a mode-0600 file. Use an HTTPS gateway endpoint (or loopback HTTP behind a local secure proxy), not public plaintext HTTP. The secret is read from a file, never a CLI argument:

```sh
DUPLEX_REGISTRY_TOKEN_FILE=/etc/amphionlive/registry-token \
python gateway/register_worker.py \
  --gateway https://gateway.example.com \
  --name gpu-usw2-01 \
  --url ws://10.0.1.21:8876/internal/mux \
  --capacity 4 \
  --kind workspace
```

`--capacity` must reflect measured model concurrency, not GPU count. Repeat with a unique stable name and address for another GPU. Registration is rejected unless the gateway permits the advertised IP network. The CLI probes local `http://127.0.0.1:<worker-port>/healthz` before registration and every heartbeat; override `--health-url` when model readiness uses a different local port or TLS. Health probes never carry the registry secret. An unhealthy model stops renewing its lease, so it stops receiving new sessions after lease expiry. It does not terminate existing sessions.

Heartbeats run at approximately TTL/3 (capped at 10 seconds) with jitter. A lost or expired lease is reacquired under the same name, and a conflict is retried without replacing a worker which still has active sessions. HTTP errors expose only status codes, never response bodies or credentials. Redirects are not followed.

SIGINT/SIGTERM starts drain. The CLI requests drain repeatedly and renews the lease while waiting for `active=0`, even if model readiness is unhealthy. Default `--drain-timeout` is 120 seconds. On timeout the CLI exits nonzero; it never kills the GPU process or active calls. The worker remains draining/expired, and gateway-retained active sessions may finish. Set your service manager's stop timeout longer than this drain budget; stop the model only after calls actually finish.

## Worker-local harness and hosted execution

The central gateway owns authoritative accounts, permissions, admission and statistics. `worker_harness.py` runs on CPU cores of each model machine and owns that machine's actual AgentBridge/ConversationRuntime, tools, confirmation/cancellation and model-session state. Its temporary AuthStore accepts only short-lived, server-to-server grants from the central edge; it does not provide an independent account/login system. Grants and calls are bounded to 120 seconds. Workers use disposable local state, so no workspace migration is required when adding cards.

The executable supervisor, DSH worker bundle and workspace HTTP service are included in `hosted/`. Start them beside each worker harness using `hosted/README.md`. `DUPLEX_HOSTED_URL` requires the worker-local loopback supervisor address; `DUPLEX_HOSTED_TOKEN_FILE` contains its mode-0600 management secret. The supervisor's `gateway_url` points back to that machine's harness, reachable from its isolated containers. `DUPLEX_WORKSPACE_URL` points to the local workspace service. Central edge account grants are exchanged for node-scoped credentials; scoped manage/preview tickets preserve project isolation.

Registration alone does not install Docker/gVisor, build the DSH image, supply provider credentials or launch these local services. Without a configured local executor or authorized external agent, hosted tasks remain unavailable. The 120-second disposable grant/session lifetime does not promise immediate deletion of workspace files when a container stops; deployments may purge that node-local disposable storage after calls drain. Central account/metrics storage must be preserved.

A concrete local transport-only check uses synthetic model workers and synthetic gateway accounts (`python -B -m unittest test_worker_registry test_register_worker` from `gateway/`). It proves registry/transport behavior without requiring model weights or a hosted executor; it does not prove hosted task execution.
