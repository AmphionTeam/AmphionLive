# One-command model worker

推荐使用预装运行环境的 GPU Worker 镜像，详见 [GPU 部署与配置说明](GPU-DEPLOYMENT.zh-CN.md)。
本文是开发调试或未采用镜像时的源码启动替代方案；镜像入口不运行此安装引导。Kubernetes 使用 [Worker Pod 部署模板](../deployment/kubernetes-workers/README.md)，不在 Pod 内运行 Docker 安装器或 `docker run`。

Prepare the private worker configuration and host GPU driver first. The bootstrap
installs missing isolated environments and Supervisor automatically, then starts
the model, CPU Harness and registration agent. Each runtime directory owns one
Supervisor-managed worker; another running GPU service is never replaced.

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
prompt handling. Registered workers require batched mode; use capacity one for
a single session. The standalone single-server development command is unchanged.

## Supervisor and automatic environment installation

The start command bootstraps an isolated control environment with Supervisor,
websockets and uv when missing. It installs managed Python 3.12 and reuses the
project's pinned `setup_env.sh` for CUDA Torch, model dependencies, NeMo and
dots.tts. Existing environment fingerprints avoid repeating installation. Use a
dedicated model environment for this worker; do not point `python` at a shared
production environment. The initial Linux host needs bash, curl, tar, sha256sum, git, network access
and a working NVIDIA driver. If host Python is missing or older than 3.10, the
entry script installs checksum-verified uv and user-local managed Python 3.12;
it does not replace the system interpreter. The bootstrap checks the driver and
never upgrades it or reboots the machine.

A missing checkpoint is downloaded only when `model_repository` is configured
explicitly; gated repositories still require the operator's Hugging Face
credentials. There is no guessed model repository or silent model replacement.

Supervisor runs the foreground worker launcher and automatically restarts it
following an unexpected model/Harness failure. The launcher manages and restarts
the registration/heartbeat agent independently without reloading a healthy GPU
model. Start is idempotent for the same runtime directory; repeated invocation
reports an already-running Supervisor worker.

```sh
bash model_serving/scripts/start_worker.sh /etc/amphionlive/gpu-01.json
# Equivalent first-install entry:
bash model_serving/scripts/install_worker.sh /etc/amphionlive/gpu-01.json
```

The generated mode-0600 Supervisor configuration and private logs live under
`runtime_dir`. Its Unix control socket has mode 0600. Use the installed control
Python to inspect it:

```sh
/var/lib/amphionlive/gpu-01/control-env/bin/python -m supervisor.supervisorctl -c /var/lib/amphionlive/gpu-01/supervisord.conf status
```

Supervisor allows 150 seconds for graceful stop. If the launcher cannot confirm
drain it retains model/Harness processes; a subsequent launch refuses occupied
ports instead of killing unrelated or active processes. Inspect component logs
and complete recovery explicitly in that case.

Gracefully stop only this worker:

```sh
bash model_serving/scripts/stop_worker.sh /etc/amphionlive/gpu-01.json
```

Stop verifies the recorded supervisor process identity before signaling it.
The supervisor asks its registration agent to drain, waits for gateway-tracked
calls/cleanup, then stops its own Harness/model process groups. If drain fails or
times out, it leaves Harness/model alive and reports an error for operator
recovery. The old generic `stop_server.sh` is not used. The stop command asks Supervisor
to shut down and lets the foreground launcher drain its own worker.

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
