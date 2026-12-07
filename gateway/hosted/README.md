# Worker-local hosted executor and workspace service

These are executable components, extracted from the existing H20 hosted deployment. `supervisor.py` and `warm_pool.py` create isolated per-account Docker/gVisor worker containers. `worker.mjs` starts DSH; `bridge.mjs` is the pinned deployed H20 bundle containing the adapter/enterprise dependency closure. `runtime/package-lock.json` pins its SDK dependencies. `EXTRACTION.json` records original SHA-256 hashes; the MIT license is included. The bundle was not rebuilt from the other repository's mutable source.

The central CPU edge owns authoritative accounts, permissions, admission and statistics. `worker_harness.py` runs on the CPU cores of the model machine and owns its Gateway/AgentBridge/ConversationRuntime conversation state, tools, confirmations and cancellation. A temporary AuthStore is only a worker-local projection of authenticated central grants (maximum 120 seconds), not a separate account system. Calls are bounded to 120 seconds; worker session/workspace state is disposable and needs no migration. Its supervisor must point `gateway_url` back to that **worker-local** harness endpoint, rather than the central account gateway. The local `DUPLEX_HOSTED_URL=http://127.0.0.1:8795` and `DUPLEX_HOSTED_TOKEN_FILE` configure its supervisor client. Never expose the supervisor's management/model-proxy port to the public network.

From the repository root on Linux:

```sh
# Image construction only; no model weights in this image.
docker build -t amphionlive-hosted:local gateway/hosted
# Configure the existing dedicated Docker bridge and gVisor runtime first.
# Private config must be mode 0600; never commit it.
python gateway/hosted/supervisor.py --config /etc/amphionlive/hosted.json
```

Supervisor config fields are `root` (local per-account data root), `gateway_url` (worker-local harness endpoint reachable **from the sandbox container**), `provider_url`, `provider_key`, `model`, `bridge_host` (dedicated Docker bridge address), `network`, `image`, `runtime` (`runsc` for gVisor), `management_token`, and optional `port` (8795), `listen` (loopback and bridge only), `pool_size` (0 avoids warm-pool dependencies). The management token must match `DUPLEX_HOSTED_TOKEN_FILE`. Provider keys stay in host config and the authenticated provider proxy; agent containers receive scoped model tokens. Give this service only a dedicated Docker socket/runtime and dedicated data root. This is privileged host infrastructure, not a generic unprivileged Python server.

`workspace_service.py` provides `/demo/session`, `/demo/workspaces/*` and `/demo-preview/*`. It authenticates the caller against the **worker-local** harness's `/auth/me`, then issues scoped manage/preview tickets; it never accepts a raw central user ID as proof of identity. It uses fork/chroot/setuid(1000) and must run as root on Linux. File operations retain the original no-symlink guards and account/project isolation.

```sh
AMPHIONLIVE_WORKSPACE_USERS=/var/lib/amphionlive/worker-users \
AMPHIONLIVE_WORKSPACE_SEEDS="$PWD/demos/workspaces" \
AMPHIONLIVE_WORKSPACE_ORIGIN=https://live.example.com \
AMPHIONLIVE_WORKSPACE_AUTH_URL=http://127.0.0.1:8876/auth/me \
AMPHIONLIVE_WORKSPACE_PORT=18869 \
python gateway/hosted/workspace_service.py
```

Worker account projections are discarded after grants expire and active calls finish. The supervisor stops the associated executor; existing workspace files are not automatically erased by `stop`. They are disposable node-local data which deployments may clean after draining. Keep the central account/signing-key/metrics stores durable.

`AMPHIONLIVE_WORKSPACE_USERS` must match the supervisor config's `root`. Set the worker harness's `DUPLEX_WORKSPACE_URL=http://127.0.0.1:18869`. The central gateway supplies worker-scoped account grants when forwarding `/demo/session`; existing scoped manage/preview tickets pass through unchanged. Root public Origin/CSP routing must remain consistent. An HTTP preview ticket is not an account access token.

Network namespace detail: `127.0.0.1` inside the DSH container is the container itself. Use a bridge-reachable worker-local harness URL for `gateway_url`, authenticated/restricted to this node's containers. The source H20 firewall script assumes a 443 gateway; do not run it blindly when using a different local harness port. Permit that exact node harness port plus the provider proxy, reject other host/private-network access, preserve disabled inter-container communication and the original sandbox restrictions.

Offline validation, no GPU or real Docker commands:

```sh
python -B -m unittest discover -s gateway/hosted -p 'test_*.py'
node --check gateway/hosted/bridge.mjs
node --check gateway/hosted/worker.mjs
```

`test_supervisor.py` and `test_warm_pool.py` use a fake Docker executor. Workspace tests replace chroot/setuid with recorders; actual Linux privilege separation, gVisor setup, image build/SDK installation, provider credentials, natural language task execution and real model calls require deployment acceptance. No service or image is deployed by these source changes.
