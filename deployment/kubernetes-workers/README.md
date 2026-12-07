# Kubernetes GPU Worker 部署模板

GPU Worker 在 Kubernetes Pod 中运行。主容器包含 GPU 模型、CPU Harness、Supervisor 和注册心跳；同一 Pod 的 CPU controller、Workspace HTTP 使用原生 sidecar。DSH 任务由 controller 创建为同节点的独立兄弟 Pod，**不是 Pod 内再启动 Docker**。

此目录是待配置、待实机验收的部署模板，未部署真实 GPU。当前已检查的 TKE 集群没有可用 GPU 与 `runsc` RuntimeClass；补齐设备、运行时及以下配置前，不应直接应用 GPU 工作负载。当前生产 TKE 已部署的只是 [中心网关](../tke-gateway/README.md)。

镜像已发布的平台为 Linux/amd64，Worker 模板显式选择 `kubernetes.io/arch=amd64` 节点。

## 部署前必须准备

- 已加入集群的 NVIDIA GPU 节点、驱动、Container Toolkit 与 NVIDIA device plugin；Pod 通过 `nvidia.com/gpu: 1` 分配 GPU。
- Kubernetes 版本支持原生 sidecar（本模板使用 `initContainers[].restartPolicy: Always`）。它保证主容器完成排空后再停止 controller 和 Workspace。
- GPU Worker 镜像已发布，模板已固定 digest，包含模型运行环境、CPU Harness 和 Supervisor。
- 独立 CPU controller/Workspace 镜像：模板已固定已发布 digest，构建文件为 `gateway/hosted/Dockerfile.controller`。该 CPU 镜像包含 Kubernetes backend、Workspace HTTP 和 demo seeds；初始化、controller、Workspace 均使用它，只有模型主容器使用 GPU 镜像。
- GPU 节点必须存在 `runsc` RuntimeClass 对应的 gVisor 安全运行时；仅有这个名称对象还不代表节点已安装运行时，必须实机验收。模板不回退到普通 runc。
- 独立 DSH 镜像：模板已固定与现有 H20 完全相同的已发布镜像 digest；镜像内工作目录应映射到 `/run/livecode/workspace`。
- 在 `amphionlive-workers` 命名空间准备 `worker-private` Secret：`registry-token`、`management-token`、`provider-key`。凭证正文不能写进模板或 Git。
- 准备只读镜像拉取 Secret `worker-image-pull`，它与节点 Registry Token 不是同一个凭证。
- 准备 `model-runtime-config` ConfigMap 的 `model.yaml`；模型路径使用容器挂载后的 `/models/...`。
- 准备已有模型 PVC `model-weights`。多节点副本必须能同时只读挂载该模型卷；否则为每台节点/每组 StatefulSet 配置独立模型 PVC，不能把一个普通 RWO 模型盘跨节点共享。
- 将 `replace-gpu-workspace-storage-class` 替换为 GPU 所在可用区可用的 StorageClass，优先 `WaitForFirstConsumer`。不要直接复用只固定在 CPU 节点可用区的磁盘配置。
- 替换 controller 的 `provider_url`、`model`，确认委托模型与凭证匹配。
- 网关必须能路由到 GPU Pod IP，GPU Pod 必须能访问 `liveapi.amphiondev.com:443`。跨集群时配置实际 VPN/专线/受限 TLS 入口，DNS 不会创建路由。

不要把模型、Provider 密钥、注册密钥或拉取凭证塞进镜像。

已发布镜像及镜像内检查结果见 [镜像回执](IMAGE-RECEIPT.json)。GPU Worker、CPU controller 和 DSH 均已固定已发布 digest；GPU 镜像通过 CPU 导入、VAD 推理、Opus 和多会话协议检查，尚未在真实 GPU 上加载模型权重验收。

## 检查与应用

先审核并完成 `resources.json` 中所有占位字段，再针对目标集群执行：

```sh
kubectl apply --dry-run=server -f deployment/kubernetes-workers/resources.json
kubectl apply -f deployment/kubernetes-workers/resources.json
kubectl -n amphionlive-workers rollout status statefulset/gpu-worker
kubectl -n amphionlive-workers get pods -o wide
```

模型 checkpoint、容量等配置在 ConfigMap `worker-settings` 中。默认一张卡、一个 Worker、副本数 1、并发容量 1。主容器通过 Downward API 取得 Pod IP 和名称；镜像入口生成实际 `worker_url=ws://POD_IP:8876/internal/mux` 和唯一注册名称，不再依赖手填某台宿主机的端口。

该明文 Pod IP 路径只适用于受限、可信的集群网络；需要跨公网时，必须调整为实际可达的 TLS 地址与匹配证书，不能直接公开内部授权入口。

## 存储与权限边界

每个 StatefulSet 副本有独立的 20 GiB `workspaces-<Pod名称>` RWO PVC。controller、Workspace HTTP 和该 Worker 创建的 DSH Pod 使用同一个 PVC。DSH 必须调度到该 Worker 的 `spec.nodeName`，它才能安全共享同节点 RWO 卷；**不依赖 emptyDir 跨 Pod 共享，也不声称普通 RWO 可以跨节点并发挂载**。

HF 临时缓存和主容器运行目录是本 Pod 的 emptyDir；Pod 替换后可丢失。StatefulSet 的工作区 PVC 不会因为每通电话结束而自动删除，它的保留与清理由运维策略决定；这里没有跨节点会话恢复。

初始化容器把注册密钥和 Hosted 管理密钥从 Secret 卷复制到生成卷，明确设为 root 所有的 0600 文件，再按单文件挂载给主容器。不能直接依赖 Secret 的 `defaultMode: 0400`：Pod 的 fsGroup 可能给 Secret 增加组读取权限，导致严格密钥检查拒绝启动。

主容器不挂载 Kubernetes API Token，也没有 Docker Socket。只有 CPU controller 挂载短期、自动轮换的投射 Token；Role 仅允许专属命名空间内 Pod/Secret 的 get、list、create、delete。不要为此授予 cluster-admin、nodes、exec、hostPath 或其他命名空间权限。

controller 与 DSH 以 UID/GID 1000 运行。Workspace HTTP 的 chroot/fork/setuid 实现需要其容器内的 SYS_CHROOT、SETUID、SETGID，以及父进程读取 UID 1000 私有目录所需的 DAC_OVERRIDE；这些能力只给 Workspace 容器，不给模型、controller 或 DSH；初始化容器另有 CHOWN，用于把生成的 controller 配置和工作盘目录交给 UID 1000。DSH 无 API Token、无 GPU、只读根文件系统、无特权与 hostPath，并绑定 Worker Pod UID 作为 owner reference。

由于命名空间级 `create pods` 本身能够创建多种 Pod，生产集群仍应配置准入策略，验证 DSH 的镜像、UID、卷、资源及安全上下文，不能只把源代码中的安全 Pod 模板当作集群强制约束。

## 扩容和排障

完成单 Pod 的真实语音、委托、确认、取消、预览及显存验收后，才提高副本数或容量。不同副本使用独立 RWO 工作盘；模型卷须满足前述多节点只读挂载要求。

```sh
kubectl -n amphionlive-workers logs gpu-worker-0 -c worker
kubectl -n amphionlive-workers logs gpu-worker-0 -c controller
kubectl -n amphionlive-workers logs gpu-worker-0 -c workspace
kubectl -n amphionlive-workers get pods -l app.kubernetes.io/component=dsh -o wide
```

查看 `/admin/fleet` 确认真实就绪与容量。仅 Pod Running、Supervisor Running 或收到心跳，不代表模型已经可用。启动探针最长等待约 30 分钟，实际模型加载时间更长时需显式调整。

终止宽限期为 180 秒，主容器先排空最长 120 秒电话，原生 sidecar 随后终止。DSH 的独立 Pod 有 600 秒资源兜底 deadline；正常使用由 180 秒闲置保护和通话前续租控制。通话前启动/续租最多等待约 40 秒，实际语音仍限制为 120 秒。Pod 删除还会触发 owner-reference 清理。不要把 StatefulSet 滚动更新当作会话迁移；节点故障仍会结束当前电话。

## DSH 网络边界

模板中的 `dsh-sandbox-boundary` 只选择 DSH 任务 Pod：拒绝入站，只允许向本命名空间 Worker 的 8876/8795 端口建立控制/Provider 连接、向 kube-system 的 kube-dns 查询 DNS，以及访问排除私网、回环、链路本地和 metadata 网段后的公网 HTTP/HTTPS。

生产网络插件必须实际执行 NetworkPolicy。若集群使用 NodeLocal DNS、不同的 DNS 标签、额外 Pod/Service CIDR、IPv6 或受限代理，应按真实网络调整规则并进行连通/拒绝测试，不能简单删掉策略排障。当前模板是 IPv4 规则；真实沙箱验收还需确认公网 API/代理不能绕回私网服务。
