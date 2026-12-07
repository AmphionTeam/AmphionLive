# Worker-local harness

`worker_harness.py` is the CPU harness on each model machine. It runs the actual
extracted Gateway conversation runtime and AgentBridge, with an ephemeral SQLite
projection of the edge-authorized account. It forwards audio to the local model's
multiplex endpoint using a persistent WorkerPool; it does not load model weights.

Example (private network only):

```sh
DUPLEX_HOSTED_URL=http://127.0.0.1:8877 \
DUPLEX_HOSTED_TOKEN_FILE=/run/amphionlive/hosted-token \
DUPLEX_WORKSPACE_URL=http://127.0.0.1:18869 \
python gateway/worker_harness.py --host 10.0.1.10 --port 8876 \
  --model ws://127.0.0.1:8766/ --capacity 2 \
  --secret-file /run/amphionlive/registry-secret
```

The secret file must contain at least 32 characters and have mode 0600. Its value
matches the edge registry secret. Configure the worker-local hosted supervisor's
gateway URL to this harness, not the TKE edge gateway. A container must use a
host-reachable private address; its own `127.0.0.1` is not the harness host.
Configure allowed hosted-agent source networks explicitly for that deployment.

Configure the local workspace service with
`AMPHIONLIVE_WORKSPACE_AUTH_URL=http://127.0.0.1:8876/auth/me` (or the actual
private bind address), and the same user root as the hosted supervisor. Its
public origin must match the browser origin accepted by the edge. The existing
workspace service remains responsible for sandboxing and scoped preview/manage
tickets; the harness proxies its responses without replacing ticket verification.

The registrar registers the harness URL, not the raw GPU model URL, and sets
`harness=true`. Use matching `--kind service` on the harness and registrar for a
service-call model; workspace is the default. The selected kind is included in
logical-open routing so service calls cannot silently use a workspace worker.

## Trust and lifecycle

The TKE edge authenticates the permanent account and checks quotas. It requests
`POST /internal/grant` with the private registry Bearer secret and only the approved
account identity, concurrency, prompts and agent style. The returned node access
token expires within 120 seconds and remains server-side. Worker account role is
always `user`; a projection cannot create a worker administrator. Permanent edge
credentials are never copied into the worker SQLite database.

Voice and external-agent logical channels carry this node token inside the
private mux open frame. Each is authenticated by the real worker AuthStore before
entering the worker Gateway. AgentBridge attachment and session.memories exchange
then occur locally. The local supervisor creates its own scoped hosted-agent token
against this worker's AuthStore. No dummy agent or unconditional tool approval is
introduced.

All logical calls have a 120-second ceiling, and account affinity keeps control
requests, agent connections and voice on the same worker. The edge routes workspace
tickets only to the worker that minted them. A lost worker does not trigger call or
tool replay on another worker.

The worker's accounts, prompts, memories and history use a temporary directory.
Expired idle projections are disabled, hosted executors are stopped, agents are
revoked, and projection rows are deleted. Active calls finish within their existing
120-second limit before cleanup. A per-account lock prevents a grant refresh from
racing executor shutdown. Process restart discards the entire projection database;
central accounts and statistics stay at the edge.

This private node listener is **not** a public replacement for the account API.
Network policy/firewalls must restrict it to the edge and local executor/workspace
services. `/internal/mux` establishes a transport only; it cannot authorize a
logical harness call without a valid node token. Raw model mux endpoints must also
remain private.

## Local verification

`python3 -m unittest discover -s gateway -p test_worker_harness.py -v`

Tests exercise real localhost model and harness WebSockets, real AuthStore and
AgentBridge, a fake model/external agent, trusted prompt injection versus client
overrides, forbidden grants, local agent attachment, service routing and expired
projection cleanup. They do not prove GPU throughput, Docker sandbox deployment,
or production network connectivity.
