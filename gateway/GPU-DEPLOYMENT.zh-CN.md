# AmphionLive GPU 节点部署与扩容说明

本文以 **GPU Worker 镜像部署** 为推荐方式。源码自动安装脚本保留给开发调试。

中心网关已部署到 `https://liveapi.amphiondev.com`，HTTPS、鉴权、状态接口已通过验收；
[实际部署回执](../deployment/tke-gateway/DEPLOYMENT-RECEIPT.json)记录了部署版本。
目前没有真实 GPU 节点注册，不能把网关上线或本地协议测试当成模型已经验收。

## 首选：Kubernetes GPU Pod 部署

GPU Worker 运行在 Kubernetes Pod 中，不在 Pod 内嵌套 Docker。完整模板、逐项配置要求和应用命令见 [Kubernetes GPU Worker 部署](../deployment/kubernetes-workers/README.md)。

```mermaid
flowchart LR
  GW[TKE CPU 中心网关] -->|复用长连接| W[GPU Worker Pod：Supervisor、CPU Harness、GPU 模型]
  W --> C[同 Pod CPU controller 与 Workspace HTTP sidecar]
  C -->|命名空间内 API| D[同节点 DSH 兄弟 Pod：CPU、无 GPU、无 API Token]
  W --- V[每个 Worker 独立 RWO PVC]
  D --- V
```

模型进程内，流式语音编码器通过 NVIDIA NeMo 加载，把音频转换为特征；Thinker 负责理解、回答和生成工具调用，dots.tts 负责合成语音。NeMo 随模型进程运行，是现有编码器的运行依赖。Harness 负责把工具调用交给 DSH 执行，并将结果返回模型。

主容器不挂载 Kubernetes API Token。只有 CPU controller 持有专属命名空间的 Pod/Secret 权限；它创建独立的 DSH Pod，不依赖宿主 Docker Socket。DSH 和 Worker 绑定同一 Kubernetes 节点，并共享该 Worker 的 RWO 工作盘。不同 Worker 不共享会话上下文；两分钟临时会话不做跨节点恢复。

GPU 由 `nvidia.com/gpu: 1` 分配，Pod 内通常使用 `gpu=0`。Pod IP、名称、UID 和所在节点由 Downward API 提供。网络路由、设备插件、完整模型文件、私有凭证、GPU 所在可用区的存储类和 DSH 镜像仍需先配置。

下面 Docker 命令用于 **直接运行在 GPU VM 的替代方案**，不是 Kubernetes Pod 中要执行的命令。Kubernetes 部署使用 YAML/JSON 资源与镜像，不在容器内再运行 `docker run`。

## GPU VM 替代方案：直接启动镜像

镜像内包含模型 Python 环境、CPU Harness、Supervisor 和注册心跳程序。启动时不再
执行 pip 安装，也不下载模型权重。模型与控制环境分离，避免 WebSocket 版本互相覆盖。
宿主机不需要额外安装 Python 或 Supervisor。

| 项目 | 配置要求 |
| --- | --- |
| 操作系统与架构 | Linux/amd64；本镜像面向 NVIDIA GPU 节点 |
| GPU 驱动 | 宿主 NVIDIA 驱动需支持 CUDA 12.8；镜像不会替换驱动或重启宿主机 |
| 容器运行时 | Docker 与 NVIDIA Container Toolkit，先确认 Docker 能分配指定 GPU |
| 显存与容量 | 与检查点、精度、缓存和 Talker 有关；默认 `capacity=1`，提高前先实测 |
| 磁盘 | 镜像、完整模型文件、可写 Hugging Face 缓存和独立运行日志目录 |
| 网络 | 节点能访问网关 443；TKE 能访问节点 Harness；详见“网络先打通，再注册” |
| 凭证 | 镜像仓库只读拉取凭证、节点 Registry Token、必要的 TLS 证书，互不混用 |

```sh
nvidia-smi
nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv
docker info
```

`nvidia-smi` 正常不等于容器 GPU 已配置。首次部署还需按宿主平台完成 NVIDIA
Container Toolkit 安装和 Docker 配置。不要为部署 Worker 升级一台正在提供其他生产
模型服务的驱动，也不要让新容器占用别的模型正在使用的卡。

### 镜像获取与构建

目标仓库是 `amphion-cn-test.tencentcloudcr.com/amphion/amphionlive-worker`。
已发布 GPU Worker 镜像：

`amphion-cn-test.tencentcloudcr.com/amphion/amphionlive-worker@sha256:23c7947f70e932b7571f9d9b3ad5b7df99b193ca12fa7eac359527e3a0e7a8f1`

源码版本 `42b3bfc`。镜像内 NeMo 编码器、Talker 导入、Silero VAD CPU 推理、Opus 与真实 WebSocket 多会话检查已通过；真实 GPU 权重加载、显存和效果仍需在目标节点验收。全部镜像及验证记录见 [镜像回执](../deployment/kubernetes-workers/IMAGE-RECEIPT.json)。

私有仓库首次拉取需要独立的只读拉取凭证。由运维把密码写到本机 0600 文件后，使用
标准输入登录；不要把节点注册密钥用于镜像仓库登录：

```sh
docker login amphion-cn-test.tencentcloudcr.com \
  --username YOUR_READ_ONLY_USERNAME --password-stdin < /etc/amphionlive/tcr-pull-password
docker pull amphion-cn-test.tencentcloudcr.com/amphion/amphionlive-worker@sha256:23c7947f70e932b7571f9d9b3ad5b7df99b193ca12fa7eac359527e3a0e7a8f1
```

从源码构建时，在仓库根目录执行：

```sh
docker build -f model_serving/Dockerfile.worker -t amphion-cn-test.tencentcloudcr.com/amphion/amphionlive-worker:YOUR_TAG .
docker push amphion-cn-test.tencentcloudcr.com/amphion/amphionlive-worker:YOUR_TAG
```

构建不需要 GPU。依赖保留仓库固定版本：Python 3.12、Torch 2.10.0 / CUDA 12.8
wheel、NeMo、dots.tts、PyAV，以及独立控制环境的 Supervisor。权重和密钥不打入镜像。
构建会下载大型依赖，应在空间充足的构建机上进行；构建成功仍不代表真实模型效果已验收。

### 准备只读配置、权重和可写数据目录

下例使用 `/srv/amphionlive`，路径均为示例。私有目录应为 0700，JSON、注册密钥和
TLS 私钥应为 0600。权重目录必须包含微调 checkpoint 以及模型配置所需的 Thinker、
Encoder、Talker 等基础文件；只挂载微调 checkpoint 不代表其他模型文件自动存在。

| 宿主路径 | 容器路径 | 挂载方式与用途 |
| --- | --- | --- |
| `/srv/amphionlive/private/gpu-01` | `/run/amphionlive` | 只读；JSON、注册密钥、可选 TLS 证书 |
| `/srv/amphionlive/models` | `/models` | 只读；完整模型和 checkpoint |
| `/srv/amphionlive/model.yaml` | `/run/model.yaml` | 只读；模型配置，内部模型路径改为 `/models/...` |
| `/srv/amphionlive/runtime/gpu-01` | `/var/lib/amphionlive/gpu-01` | 可写；Supervisor 配置、Socket、日志与临时状态 |
| `/srv/amphionlive/hf-cache` | `/var/cache/huggingface` | 可写；需要的模型缓存，避免容器删除后重复下载 |

容器的 `/run/amphionlive/worker.json` 示例：

```json
{
  "checkpoint": "/models/amphionlive/checkpoint",
  "gpu": "0",
  "capacity": 1,
  "model_mode": "batched",
  "model_port": 8766,
  "harness_host": "0.0.0.0",
  "harness_port": 8876,
  "gateway": "https://liveapi.amphiondev.com",
  "worker_url": "wss://203.0.113.20:8876/internal/mux",
  "name": "gpu-01",
  "registry_token_file": "/run/amphionlive/registry-token",
  "runtime_dir": "/var/lib/amphionlive/gpu-01",
  "harness_tls_cert": "/run/amphionlive/worker-fullchain.pem",
  "harness_tls_key": "/run/amphionlive/worker-key.pem",
  "startup_timeout": 1800,
  "model_args": ["--config", "/run/model.yaml"],
  "environment": {"HF_HOME": "/var/cache/huggingface"}
}
```

`203.0.113.20` 是文档示例 IP，必须替换为 TKE 实际可达的地址。TLS 证书要匹配这个
IP；不能用只含域名 SAN 的证书代替。若采用已经加密、受限的私网链路，可以使用实际
可达的私网 `ws://IP:端口/internal/mux` 并移除两个 TLS 字段。

容器入口固定使用镜像内的模型和控制 Python，不使用配置中的宿主机 Python 路径。
`model_repository` 不会在容器入口自动下载权重；应提前准备完整模型挂载。

### 一条命令启动一个 GPU Worker

完成上述配置后：

```sh
docker run -d --name amphionlive-gpu-01 \
  --gpus 'device=0' --restart unless-stopped --stop-timeout 160 \
  -p 8876:8876 \
  -v /srv/amphionlive/private/gpu-01:/run/amphionlive:ro \
  -v /srv/amphionlive/models:/models:ro \
  -v /srv/amphionlive/model.yaml:/run/model.yaml:ro \
  -v /srv/amphionlive/runtime/gpu-01:/var/lib/amphionlive/gpu-01 \
  -v /srv/amphionlive/hf-cache:/var/cache/huggingface \
  amphion-cn-test.tencentcloudcr.com/amphion/amphionlive-worker@sha256:23c7947f70e932b7571f9d9b3ad5b7df99b193ca12fa7eac359527e3a0e7a8f1 /run/amphionlive/worker.json
```

只发布 Harness 端口，不发布模型的 8766 端口。容器内 GPU 模型保持回环监听。
Supervisor 是 PID 1，负责异常拉起启动器；启动器管理模型、Harness 和注册心跳，
心跳单独退出时会单独重启，不重载健康模型。Docker restart policy 负责整个容器退出后的恢复。

### 扩容与停止

同一台机器增加第二张卡时使用 `--gpus 'device=1'`，**容器内仍配置 `gpu=0`**。
容器 GPU 编号是映射后的编号，不应再填写宿主卡号 1。第二个容器需要独立名称、
JSON、运行目录和外部端口，例如 `-p 8877:8876`，对应
`worker_url=wss://节点IP:8877/internal/mux`。不同容器内部仍可各用 8766/8876。

另一台机器重复模型文件、网络和凭证准备，使用不同注册名称即可，网关无需重启。

```sh
docker logs --tail 100 amphionlive-gpu-01
docker exec amphionlive-gpu-01 /opt/control-env/bin/python -m supervisor.supervisorctl \
  -c /var/lib/amphionlive/gpu-01/container-supervisord.conf status
docker stop --time 160 amphionlive-gpu-01
```

停止会先请求排空并等待已有电话完成。Docker 的超时结束后仍可能强制终止容器，
因此维护时应确认网关上的活跃会话和待清理槽位已归零，再做后续删除或升级。
不要直接 `docker kill`；Worker 容器不需要 Docker Socket 或 `--privileged`。

下面的源码自动安装方式是替代方案，不是镜像运行的前置步骤。

## 架构与职责

```mermaid
flowchart LR
  Client[网页或 API 客户端] -->|HTTPS / WebSocket| Gateway[TKE CPU 网关：账号、权限、额度、统计]
  Gateway -->|一条长连接复用多个逻辑会话| HarnessA[GPU 机器 A：CPU Harness]
  Gateway -->|一条长连接复用多个逻辑会话| HarnessB[GPU 机器 B：CPU Harness]
  HarnessA -->|本机长连接复用| ModelA[GPU 0：模型]
  HarnessB -->|本机长连接复用| ModelB[GPU 0：模型]
  HarnessA --> AgentA[本机可选：沙箱 Agent 与临时工作区]
  HarnessB --> AgentB[本机可选：沙箱 Agent 与临时工作区]
```

- **网关在 CPU/TKE 上**：保存真实账号、权限、配额及用量数据，验证客户端，选择实例并记录统计。
- **Harness 在每台模型机器的 CPU 上**：执行会话编排、AgentBridge、工具调用、确认和取消；不是把这些 Python 逻辑放到 CUDA 上。
- **模型在 GPU 上**：负责推理，以及 Opus 输入解码、输出编码。网关和 Harness 只转发压缩音频，不把跨机器音频展开成 PCM。
- **每通电话最长 120 秒**：复用物理连接，不复用另一通电话的上下文、KV、工具状态或音频编解码器。节点故障后不在其他节点回放工具调用。
- **临时状态不跨节点恢复**：账号授权投影、临时记忆和会话状态可丢弃；中心账号和统计仍需持久化。停止沙箱执行器不代表磁盘上的工作区文件已经被物理删除，应按节点运维策略清理。

当前网关使用单副本，账号 SQLite、签名密钥和统计目录放在持久卷上。注册租约、连接池及节点亲和性在进程内；不能直接把网关副本数改成多个来获得正确的共享调度。

## 源码部署补充：宿主环境要求

推荐使用已经配置 NVIDIA 驱动的 Linux GPU 镜像。启动器不会升级驱动、改动系统 Python、重启机器或替换正在运行的 GPU 服务。

```sh
nvidia-smi
nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv
```

项目安装脚本使用 Python 3.12、CUDA 12.8 对应的 Torch 2.10.0 / torchaudio 2.10.0 预编译包，因此宿主驱动必须支持该 CUDA 运行时。`nvidia-smi` 能正常执行是基础要求，不能据此推断所有依赖和模型都已兼容。

显存取决于具体检查点、精度、缓存大小、Talker 配置和并发数，本文不承诺一个通用的最小显存。**默认 `capacity=1`**；先确认单会话和真实显存余量，再提高并发。把注册容量写成 8 不会让显存自动支持 8 通电话。

基础工具需要 `bash`、`curl`、`tar`、`sha256sum`、`git` 以及可写磁盘。缺少这些工具时需先安装宿主基础工具；脚本不会自动执行需要提权的系统包安装。

节点需要能够访问 GitHub、PyPI、PyTorch 下载站、Hugging Face，以及网关 HTTPS 443。首次环境安装会下载大体积依赖；耗时和空间以实际机器与网络为准。

## 网络先打通，再注册

需要两个方向都可达：

1. **GPU 节点 → 网关**：向 `liveapi.amphiondev.com:443` 注册、发送心跳、请求排空。
2. **TKE 网关 Pod → GPU 节点 Harness**：探测 `/healthz`、`/status`，获取短期授权，并连接 `/internal/mux`。

给网关分配域名不会自动打通 TKE 到 AWS 私有地址。AWS 的 `10.x` 地址只有在专线、VPN、对等路由或其他明确配置的私网链路存在时才可用。

- 已有加密私网：可以注册网关实际可达的私网 IP。
- 跨公网：使用 **`wss://IP:端口/internal/mux`**，证书必须包含这个 IP 的 SAN 并由网关信任，防火墙只允许网关出口访问。不能把带注册密钥的授权请求通过明文公网转发。
- 当前注册器要求 **IP 地址和显式端口**，不接受域名作为 `worker_url` 的主机部分。证书只有域名 SAN、没有对应 IP SAN 时不能用这个域名证书假装通过 IP 校验。
- 网关还必须配置允许注册的 IP/CIDR；域名可达但地址不在允许网段中，注册仍会被拒绝。

公网只暴露受限的 Harness TLS 入口；模型端口保持本机回环监听。不要公开沙箱管理口、Docker Socket、Provider 代理或工作区管理服务。

## 密钥与账号不能混用

| 凭证 | 使用位置 | 权限边界 |
| --- | --- | --- |
| TCR 只读拉取凭证 | Docker 拉取镜像 | 只读镜像仓库访问；不代表网关用户，也不允许注册节点 |
| 普通用户 API Key / 登录 Access Token | 网页和客户端调用网关 | 只代表该用户，不允许注册 GPU 节点 |
| 管理员账号 Access Token | 网关管理员 API | 按中心账号角色校验，不等同于节点注册密钥 |
| 运维 Admin Token 文件 | `/admin/fleet` 及原有 `/status`、`/metrics` 等运维入口 | 服务端运维凭证，不发送给浏览器 |
| Registry Token 文件 | 注册代理、网关及 Worker Harness | 注册、心跳、排空和内部授权；只交给节点运维 |
| 节点短期授权 | 网关内部生成并发给所选 Harness | 120 秒账号投影，留在服务端，不返回给浏览器 |

私有 JSON、注册密钥及其他包含凭证的文件使用 **0600**，父目录建议 **0700**。下面统一使用 `/etc/amphionlive` 示例路径。部署机器上也可能使用运维账户自己的 `.config/amphionlive/liveapi/` 私有目录；不要把这些文件提交到 GitHub。

## 源码部署补充：私有配置

克隆或更新到包含网关和启动器代码的版本。以下示例中 IP、检查点、名称和路径都需要替换成自己的值；`203.0.113.20` 是文档示例地址。

```sh
mkdir -p /etc/amphionlive
chmod 0700 /etc/amphionlive
chmod 0600 /etc/amphionlive/registry-token
```

创建 `/etc/amphionlive/gpu-01.json`：

```json
{
  "checkpoint": "/models/amphionlive/checkpoint",
  "gpu": "0",
  "capacity": 1,
  "model_mode": "batched",
  "model_port": 8766,
  "harness_host": "10.0.1.20",
  "harness_port": 8876,
  "gateway": "https://liveapi.amphiondev.com",
  "worker_url": "wss://203.0.113.20:8876/internal/mux",
  "name": "gpu-01",
  "registry_token_file": "/etc/amphionlive/registry-token",
  "runtime_dir": "/var/lib/amphionlive/gpu-01",
  "harness_tls_cert": "/etc/amphionlive/worker-fullchain.pem",
  "harness_tls_key": "/etc/amphionlive/worker-key.pem",
  "startup_timeout": 1800,
  "model_args": [],
  "environment": {}
}
```

```sh
chmod 0600 /etc/amphionlive/gpu-01.json
```

不要把注册密钥正文填入 JSON 或启动参数；这里只填密钥文件路径。

| 字段 | 必填 / 默认值 | 含义 |
| --- | --- | --- |
| `checkpoint` | 必填 | 本机检查点目录；不存在时仅在显式配置 `model_repository` 后下载 |
| `gateway` | 必填 | HTTPS 网关地址 |
| `worker_url` | 必填 | 网关可达的 `ws(s)://IP:端口/internal/mux` |
| `name` | 必填 | 全局唯一节点名，重新注册时保持稳定 |
| `registry_token_file` | 必填 | 0600 注册密钥文件路径 |
| `runtime_dir` | 必填 | 本节点独立的环境、Supervisor 配置、Socket 和日志目录 |
| `harness_host` | 必填 | 本机实际存在、可绑定的监听 IP；不能填写未配置在网卡上的公网 NAT IP |
| `gpu` | 默认 `0` | `CUDA_VISIBLE_DEVICES` 选择值；不要选用正在被其他生产任务占用的卡 |
| `capacity` | 默认 `1` | 本节点允许的并发电话容量；需与实测模型容量一致 |
| `model_mode` | 默认 `batched` | 注册 Worker 只支持 `batched`，单会话用容量 1；保留账号提示词和健康检查契约 |
| `model_port` | 默认 `8766` | 模型本机回环端口 |
| `harness_port` | 默认 `8876` | 本节点 Harness 监听端口 |
| `model_args` | 默认空数组 | 保留需要的模型启动参数；检查点、地址、端口和容量由启动器管理，不能重复传入 |
| `startup_timeout` | 默认 `1800` 秒 | 每个组件等待就绪的上限，包含模型加载等待 |
| `python` | 默认运行目录下 `model-env/bin/python` | 可选的专用模型环境，不能指向其他服务共用的环境 |
| `model_repository` | 默认不下载 | 可选、明确的 Hugging Face 仓库 ID；不猜测仓库，受限仓库需事先配置访问权限 |
| `harness_tls_cert` / `harness_tls_key` | 可选，必须成对 | Harness 原生 TLS 证书和私钥 |
| `harness_health_url` | 默认由 Worker URL 或本机监听地址派生 | 可选的就绪探测 URL，证书和主机名仍须匹配，不能关闭 TLS 校验 |
| `environment` | 默认空对象 | 节点级环境，如本机 Hosted Supervisor 与 Workspace 服务地址 |

当前一键脚本按 Workspace 节点启动和注册。Service 类型需要单独启动匹配的模型/Harness 并以 `--kind service` 注册，不能给同一个模型端口换名字重复注册来伪装成另一种节点。

Bootstrap 自动生成的 `control_python` 是内部字段，通常不要手动设置。它让 CPU Harness/注册代理与模型依赖环境分开，避免不同版本的 WebSocket 依赖互相覆盖。

## 一条命令启动

```sh
bash model_serving/scripts/start_worker.sh /etc/amphionlive/gpu-01.json
```

脚本按顺序处理：

1. 检查可用 Python；没有 Python 或版本低于 3.10 时，在支持的 Linux 架构上从 Astral 官方固定版本发布安装 uv，校验固定 SHA-256，再安装用户目录中的 Python 3.12，不覆盖系统解释器。
2. 创建隔离的控制环境，自动安装 Supervisor、注册所需依赖和 uv。
3. 检查 NVIDIA 驱动；创建或检查专用模型环境，按项目锁定的安装流程补齐 CUDA Torch、NeMo、dots.tts 等依赖。环境指纹与检查通过后，后续启动不重复执行整套安装。
4. 检查模型目录；只有明确提供 `model_repository` 时才下载缺失检查点。
5. 启动 Supervisor，由它托管 Worker 启动器。启动器启动模型并等待 `/healthz`，再启动 CPU Harness，最后启动注册与心跳。

Bootstrap 返回“已由 Supervisor 启动”只代表进程管理已建立；首次加载模型时还需检查日志及网关侧 `ready`，不能立即当作已经可以接电话。

同一 `runtime_dir` 重复执行启动命令会检查已有 Supervisor，避免重复加载同一份模型。正在使用的端口不会被强行抢占。

## Supervisor 日常管理

```sh
/var/lib/amphionlive/gpu-01/control-env/bin/python -m supervisor.supervisorctl -c /var/lib/amphionlive/gpu-01/supervisord.conf status
```

日志在运行目录：`supervisord.log`、`launcher.log`、`launcher-error.log`、`model.log`、`harness.log`、`registration.log`。日志为私有运维文件，不要整体公开上传。

```sh
bash model_serving/scripts/stop_worker.sh /etc/amphionlive/gpu-01.json
```

停止会先请求排空，确认已有电话及模型清理结束后再停 Harness 和模型。排空失败时保留模型，避免为了自动重启而强杀仍在进行的电话；这时应检查注册日志和占用端口，完成运维恢复后再启动。

模型或 Harness 意外退出会让 Worker 启动器以失败状态退出，Supervisor 自动重启整个 Worker。只有心跳代理退出时，启动器会单独重启心跳代理，不重载仍健康的模型。

**这里启动的是 Supervisor 守护进程，不自动承诺操作系统重启后的开机启动。** 如果需要重启机器后自动运行，应接入该机器已有的启动管理方案；不能把“进程崩溃自动重启”误认为“系统重启自动恢复”。

## 加第二张卡或第二台机器

同一台机器上的 GPU 1 用另一份配置，例如：

| 配置 | 第一张卡 | 第二张卡 |
| --- | --- | --- |
| `gpu` | `0` | `1` |
| `name` | `gpu-01` | `gpu-02` |
| `model_port` | `8766` | `8767` |
| `harness_port` | `8876` | `8877` |
| `worker_url` 端口 | `8876` | `8877` |
| `runtime_dir` | `/var/lib/amphionlive/gpu-01` | `/var/lib/amphionlive/gpu-02` |

两个实例不能共享运行目录、名称或监听端口。证书、网关和注册密钥可以使用同一套受控配置，但密钥仍只留在机器端。

```sh
bash model_serving/scripts/start_worker.sh /etc/amphionlive/gpu-02.json
```

另一台 GPU 机器重复上述安装配置流程，使用其真实可达 IP 和独立名称即可。网关不用因为多一台机器而重启。

## 注册、心跳与调度规则

默认租约 30 秒，正常心跳约每 TTL 的三分之一发送，并有少量抖动。心跳证明注册进程仍活着；网关还会主动探测模型链路就绪和容量，不能把收到心跳当成模型推理正常。

调度优先考虑可用容量，按已用容量比例选择节点，并保留原有语音链路偏好及延迟降级逻辑。账号在 Hosted/工作区操作前会取得节点亲和性，后续语音、Agent、管理及预览票据都回到同一个节点，避免在 A 节点创建项目却让 B 节点处理通话。同一账号的 Workspace 与 Service 类型分别绑定，Service 节点不应被 Workspace 节点替代。

物理连接池在网关到 Harness、Harness 到模型两层都复用。多个逻辑会话有独立 UUID、队列和状态。关闭逻辑会话后，要等模型确认清理才释放连接池槽位。

- 租约过期：停止新接入，不强杀已接入的电话。
- 主动排空：停止新接入，等待已有逻辑会话完成。
- 物理连接断开：对应活跃电话失败；只为新电话重连，不回放已确认的任务。
- 超过 120 秒：结束这通临时电话并清理会话状态。

## 查看在线 GPU 与健康状态

首选只读接口是 **`GET /admin/fleet`**。它接受管理员账号 Access Token 或
服务端 `DUPLEX_ADMIN_TOKEN_FILE` 对应的运维 Token；普通用户凭证和 Registry
Token 不能当作这个管理读取凭证。注册写操作与管理员只读操作是不同权限。

接口返回 `registered`、`online`、`ready`、`unhealthy`、`draining`、`expired`
等计数，以及节点的心跳年龄、Harness 是否可达、模型是否就绪、容量、活跃数和
可用数。模型状态暂时无法确认时可能是 `null`，不要把它误读成健康。

运维 Token 可放在 `~/.config/amphionlive/liveapi/admin-token`（0600）。
下面通过 Python 读取文件，避免把密钥展开到终端或命令行参数：

```sh
python3 - <<'PYCODE'
import json
from pathlib import Path
from urllib.request import Request, urlopen
secret = (Path.home() / '.config/amphionlive/liveapi/admin-token').read_text().strip()
request = Request('https://liveapi.amphiondev.com/admin/fleet',
                  headers={'Authorization': 'Bearer ' + secret})
with urlopen(request, timeout=15) as response:
    print(json.dumps(json.load(response), ensure_ascii=False, indent=2))
PYCODE
```

`GET /admin/workers` 是注册代理/运维诊断的原始租约视图，需要 Registry Token；
日常管理员查看机器在线和健康情况用 `/admin/fleet`，不要把注册写权限分发给普通用户。

## 可选的本机 Agent 和工作区

普通语音与已注册模型不等于 Hosted Voice Coding 已经可用。一键启动器管理模型、Harness 和心跳，不自动安装 Docker/gVisor，也不创建 LLM Provider 账号或密钥。

需要委托执行时，按 [本机 Hosted 服务说明](hosted/README.md) 配置真实沙箱执行器与 Workspace 服务，并在私有 JSON 的 `environment` 中提供：

```json
{
  "DUPLEX_HOSTED_URL": "http://127.0.0.1:8795",
  "DUPLEX_HOSTED_TOKEN_FILE": "/etc/amphionlive/hosted-token",
  "DUPLEX_WORKSPACE_URL": "http://127.0.0.1:18869"
}
```

Hosted Supervisor 的回连地址必须指向这台机器自己的 Harness，而不是中心网关。
默认 Docker bridge 模式下，`127.0.0.1` 是 Worker 容器本身，**不能通过它访问宿主机
8795/18869 服务**。现有 Hosted 客户端还要求管理地址为回环地址，不能仅把配置改成任意远程 URL。

已有宿主 Hosted/Workspace 服务的 Linux 节点，可为 Worker 使用 `--network host`，
不再设置 `-p`；各卡必须配置不同的模型端口、Harness 端口和运行目录。此时模型依然
只绑定宿主回环，Harness 只绑定预期地址，并通过防火墙限制访问。另一种方式是把
相关服务放在共享网络命名空间的受控部署中，须独立验证连通与权限。

这些沙箱服务单独部署，不能为方便访问而把宿主 Docker Socket 挂入模型 Worker。
保持原有 gVisor、出站限制和工作区无符号链接约束。仅启动普通语音 Worker，不代表
Hosted Voice Coding 已经可用。

## 常见故障与验收

| 现象 | 检查方向 |
| --- | --- |
| 缺少 `nvidia-smi` 或 CUDA 报错 | 宿主 GPU 驱动、驱动支持的 CUDA 运行时；脚本不负责升级驱动或重启 |
| CUDA OOM | 先恢复 `capacity=1`，检查模型精度、缓存参数及其他卡上进程；不要只提高注册容量 |
| 依赖下载失败 | 节点到 GitHub/PyPI/PyTorch/Hugging Face 的 DNS、HTTPS、代理及磁盘空间 |
| 模型一直未就绪 | `model.log`、检查点完整性、模型依赖与加载时间；未就绪不应接流量 |
| 本机健康但网关 `ready=false` | TKE 到节点的双向路由、允许注册网段、TLS IP SAN、可信 CA、端口和防火墙 |
| 注册 403 | 是否错用了普通用户 Key、管理员登录 Token 或运维读取 Token；注册写操作只用 Registry Token |
| 注册 409 | 同名节点旧租约或旧电话尚未清理；不要用另一个名称重复注册同一个模型端口绕过容量限制 |
| 预览或委托不可用 | 本机 Hosted/Workspace 是否已安装、地址是否指向同一节点、票据是否过期 |
| Supervisor FATAL | 检查 launcher/component 日志；尤其注意上次排空失败后保留的进程，不要盲目 `kill -9` |

最少验收应包括：网关能看到节点就绪；完成一通真实模型语音电话；两个账号并发不串音；使用相同底层物理连接；节点心跳退出后停止新接入；停止命令能够排空；需要 Voice Coding 时再验证一次真实委托、确认、取消和预览。

当前自动化已使用真实本地 HTTP/WebSocket、真实 Supervisor 和模拟推理/执行器检查协议与进程生命周期，但这不替代真实 GPU、跨云网络、模型效果、并发显存及沙箱隔离的现场验收。
