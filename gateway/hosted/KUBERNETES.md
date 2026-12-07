# Kubernetes hosted executor

`kubernetes_executor.py` runs the hosted management/provider proxy in a CPU
sidecar beside the GPU model and local Harness. DSH runs in separate sibling
Pods on the same node. No Docker daemon, socket, hostPath or privileged controller
is involved. The existing Docker supervisor remains available for bare-metal H20.

The controller reuses the existing management API and provider proxy:
`/internal/start`, `/internal/status`, `/internal/stop`, `/internal/idle`,
`/internal/archive`, `/internal/trace`, `/internal/model` and scoped
`/v1/chat/completions`/`/v1/search/messages`. Docker warm pools are unsupported;
`pool_size` must be zero. There is no implicit fallback to Docker or `runc`.

## Configuration and permissions

```sh
docker build -f gateway/hosted/Dockerfile.controller -t amphionlive-controller:local .
python gateway/hosted/kubernetes_executor.py --config /run/controller/config.json
```

The private JSON config must be mode 0600 and contain the existing supervisor
provider/model/management settings plus:

- `namespace`, `worker_pod`, `worker_uid`, `node_name`: identify the owning GPU
  Pod. The controller checks the actual Pod UID and node via the Kubernetes API.
- `workspace_pvc`: the shared RWO claim; `pvc_users_subpath` defaults to `users`.
- `root`: the controller's mount of that same users directory.
- `image`: immutable DSH image reference; optional `image_pull_secrets` names.
- `gateway_url`: worker-local Harness `/agent`, reachable from sibling Pods.
- `bridge_host`: owning GPU Pod IP for the scoped model provider proxy; port
  defaults to 8795. Listen on loopback plus this Pod IP.
- `runtime_class`: sandboxed RuntimeClass, default `runsc`. Empty or `runc` is
  rejected. The operator must install and validate the sandbox runtime first.

Run the controller as UID/GID 1000, with a writable users volume owned by that
UID/group. It creates private 0700 per-user directories; it needs no root or
chown privilege. The workspace HTTP sidecar uses the same directory and its
existing separate chroot/setuid security boundary.

Only the controller container receives a projected bound service-account token
at `/var/run/amphionlive-controller/token` and CA at
`/var/run/amphionlive-controller/ca.crt`. The token is reread for every request.
Its namespaced Role needs only `get`, `list`, `create`, `delete` for `pods` and
`secrets`. No cluster role, pod exec/log access, namespace creation, GPU access,
or token mount in the model/Harness/DSH containers is needed.

Apply NetworkPolicies that allow DSH to reach only its owning Harness and scoped
provider proxy, plus approved DNS/provider paths through the proxy. The DSH Pod
must not reach the Kubernetes API or other workers' management ports. API RBAC
alone is not a network boundary.

## Session ownership and cleanup

Each user is hashed into a safe workspace/session subpath. DSH mounts only its
own workspace at `/run/livecode/workspace` (the image's `/workspace` symlink
points there) and its sessions at `/run/livecode/sessions`. A read-only Secret
contains only its scoped gateway/model tokens and non-secret session settings;
provider credentials never enter a DSH Pod.

DSH has no GPU request or Kubernetes token. It runs as UID 1000, with a read-only
root, dropped capabilities, RuntimeDefault seccomp, bounded CPU/memory and a
bounded temporary emptyDir. Required node affinity matches the owning worker's
exact node, so the RWO volume can be mounted by both Pods on that node.

Pods and config Secrets carry owning-worker labels and Pod owner references.
Deletion checks ownership and uses UID preconditions. Startup reconciles only
that worker's resources. Failed creates roll back the Pod/Secret; expiry or stop
revokes the model token and deletes both resources. Voice calls retain their independent 120-second Harness limit. DSH Pods instead
have a 600-second resource backstop, including image pull/startup; this is not a
voice-call timer. `start` returns `recreated: true` for a fresh Pod and rotates a
reused Pod when fewer than 180 seconds remain, reserving startup time plus a full
call. The Harness must invoke hosted `start` before every new hosted voice call,
replace any old agent connection when recreated, and wait for the new handshake.

Default disk warning/limit is 512 MiB/1 GiB per user. The configured maximum
instances times per-user limit must fit within 80% of `volume_capacity_bytes`
(default 20 GiB). Original idle and storage checks remain active. Stop/expiry
removes Pods and Secrets even if state persistence fails on a full disk. The
reaper retries transient API/filesystem failures without logging credentials.
After Pod deletion is acknowledged, workspace/session directories are removed;
the small state file retains the original one-hour provider-call budget across
Pod recreation and controller restarts. This cleanup is not a secure-erasure
promise for underlying storage media.

## Validation

```sh
python -B -m unittest discover -s gateway/hosted -p test_kubernetes_executor.py -v
```

Tests use an actual loopback fake Kubernetes HTTP API, real controller management
HTTP, temporary workspaces and scoped credentials. They cover sibling creation,
archive/stop/revocation, restart and expiry reconciliation, foreign-resource
protection, token rotation, worker identity checks and warm-pool rejection.
They do not run Docker, GPU inference, actual gVisor or a real Kubernetes workload.
