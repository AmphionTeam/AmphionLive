# AmphionLive gateway and worker-local harness

推荐 Kubernetes GPU Worker Pod 部署；完整中文步骤、配置表和网络要求见 [GPU 部署与配置说明](GPU-DEPLOYMENT.zh-CN.md)，资源模板见 [Kubernetes Worker 部署](../deployment/kubernetes-workers/README.md)。

The edge gateway runs on CPU (including TKE). Each model machine runs a CPU
Harness beside its GPU model. Accounts, permissions, quota enforcement and usage
statistics stay at the edge. Conversation/tool/confirmation/cancellation state,
temporary account projections and workspaces belong to the selected worker.
Worker-local state is disposable; calls last at most 120 seconds and are not
recovered on another worker after a failure.

```mermaid
flowchart LR
  Browser --> Edge[CPU gateway: accounts, permissions, statistics]
  Edge -->|persistent multiplexed WebSocket| HarnessA[Machine A: CPU Harness]
  Edge -->|persistent multiplexed WebSocket| HarnessB[Machine B: CPU Harness]
  HarnessA -->|persistent multiplexed WebSocket| ModelA[Machine A: GPU model]
  HarnessB -->|persistent multiplexed WebSocket| ModelB[Machine B: GPU model]
  HarnessA --> AgentA[Local sandboxed task executor]
  HarnessB --> AgentB[Local sandboxed task executor]
```

Opus packets remain compressed across both gateway and Harness hops. Only the
model server decodes input and encodes output. PCM clients remain supported.
A physical connection carries isolated logical sessions; reuse never shares KV,
audio decoders, tool state or another caller's conversation context.

## Start the edge

Requires Python 3.12 and `pip install -r gateway/requirements.txt`. Keep the
account directory on durable storage. The registry token file must have mode
0600, contain at least 32 random characters, and be shared only with trusted
worker operators. Keep it outside this repository.

```sh
DUPLEX_ROOT=/var/lib/amphionlive/edge \
DUPLEX_LEGACY_TOKEN_ENABLED=0 \
DUPLEX_REGISTRY_TOKEN_FILE=/etc/amphionlive/registry-token \
DUPLEX_REGISTRY_NETWORKS=10.0.0.0/8 \
python gateway/auth_gateway.py
```

Use `gateway/manage_users.py --help` to manage the existing account system.
The original account APIs and model API paths are preserved. An empty registry
is allowed at startup; calls are unavailable until a registered worker passes its
model readiness probe. Browser credentials cannot register workers.

The default edge listener is loopback. Put a TLS proxy in front of it, or set
`DUPLEX_GATEWAY_HOST`, `DUPLEX_TLS_CERT` and `DUPLEX_TLS_KEY` for direct TLS.
Build the CPU image from the repository root:

```sh
docker build -f gateway/Dockerfile -t amphionlive-gateway:local .
```

It contains no GPU dependencies or model weights. Runtime UID/GID is 10001;
provision the account volume and mode-0600 secret files with that ownership.
The same image can launch `gateway/worker_harness.py` with an overridden command.

For TKE use one replica, a persistent volume for `DUPLEX_ROOT`, a Secret volume
for keys and a private worker network reachable from the pod. Registry leases,
affinity and connection reservations are in-process: multiple edge replicas
would need shared admission/affinity state and are not supported by this release.
Place the edge near its model workers; deploying it in another region does not
remove network latency.

## Add a model machine

Start the normal single or batched model server with the updated model code.
It provides `/healthz`, `/status` and private `/internal/mux`. Load the model once;
registering a worker does not download weights or restart it. Model-side Opus
requires the PyAV dependency in `model_serving/requirements.txt`.

On the same machine, start the CPU Harness (use a private address reachable by
both the edge and this machine's sandbox containers):

```sh
python gateway/worker_harness.py \
  --host 10.0.1.20 --port 8876 \
  --model ws://127.0.0.1:8766/internal/mux --capacity 2 \
  --secret-file /etc/amphionlive/registry-token
```

Then run the registration agent and leave it running, preferably as a service:

```sh
DUPLEX_REGISTRY_TOKEN_FILE=/etc/amphionlive/registry-token \
python gateway/register_worker.py \
  --gateway https://gateway.example.com \
  --name gpu-01 --url ws://10.0.1.20:8876/internal/mux --capacity 2
```

Set capacity to the actual model's supported concurrent sessions, not its number
of CUDA streams. New calls use available capacity; registered names and endpoints
must be unique. Calls remain on their selected Harness/model. Heartbeat expiry
stops new admissions and does not destroy in-flight calls. SIGTERM to the
registration agent drains the worker before the operator stops the model.
See [registration](WORKER-REGISTRATION.md) and [transport](TRANSPORT.md).

Worker grant/mux endpoints are private infrastructure, not public browser APIs.
Restrict them to the edge and the node's own sandbox network. Use TLS or an
already encrypted private network between machines. `/internal/grant` requires
the operator secret; each Harness logical call additionally requires an
edge-issued worker access token. Tokens are kept server-side. Block access to
other private services from sandbox containers as described in the hosted guide.

## Local tools and temporary workspaces

[Worker Harness setup](WORKER-HARNESS.md) and [hosted executor setup](hosted/README.md) contains the actual sandbox supervisor,
DSH worker and workspace service. Configure `DUPLEX_HOSTED_URL` and
`DUPLEX_WORKSPACE_URL` on **worker_harness.py**, not on the edge. The worker-local
supervisor's `gateway_url` must point back to that worker's Harness. This keeps
conversation orchestration, confirmations, cancellation and task execution on
the model machine. Provider credentials remain in the supervisor's private
configuration; they are not sent to the browser or model registry.

The edge creates a short-lived account grant, with vetted account limits and
prompt settings, before forwarding hosted/workspace operations. Agent and voice
channels use the same account-to-worker affinity. Manage/preview tickets are
routed only to the worker that minted them and retain their original scope.
Node restart or expiry discards temporary state. Central accounts and usage
statistics survive edge restarts when its data volume is preserved.

## Verification and limits

```sh
python -B -m unittest discover -s gateway -p 'test_*.py'
python -B -m unittest discover -s gateway/hosted -p 'test_*.py'
PYTHONPATH=model_serving python -B -m unittest discover -s model_serving/tests -p test_opus_transport.py
```

Tests use temporary accounts, real loopback WebSocket/HTTP transports and
synthetic models/agents. They do not benchmark GPU concurrency or prove natural
language model quality. Docker image construction, real Linux chroot/gVisor
isolation, real delegated tasks and live GPU capacity need deployment acceptance.
These source changes do not switch production traffic or deploy a service.

PCM-only optional gateway caption/voiceprint sidecars cannot consume Opus. Such
requests explicitly report `feature_unavailable`; the model's own recognition
remains available. Worker failures terminate active calls without replaying
model output, tool calls or confirmed actions onto another model.

## Fleet status API

`GET /admin/fleet` accepts either an administrator access token or the private
operator token configured by `DUPLEX_ADMIN_TOKEN_FILE`. Ordinary user tokens and
registration credentials cannot read this view. The endpoint is read-only and
never includes registration leases, account credentials, prompts or transcripts.

The JSON response contains `counts` (known, registered, online, ready, unhealthy,
unknown, draining, expired), usable `capacity`, `active_sessions`,
`queued_sessions`, `available_sessions` and a `workers` list. Each worker reports
its name, kind, endpoint, heartbeat age, capacity, Harness reachability and last
known model readiness/name. Unknown readiness is `null`, not a fabricated healthy
or failed result. A successful heartbeat alone does not imply the model is ready.
Physical gateway connection count is separate from logical call concurrency.

Expired instances remain visible in a bounded in-memory list of the last 1024
retired registrations; re-registering the same name replaces that old entry.
Gateway restart clears this transient discovery history. It is not a durable
monitoring-event database. Serving capacity excludes unhealthy, draining and
expired workers.
