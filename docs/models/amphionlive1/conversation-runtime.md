# 企业会话编排模块

`conversation/` 是纯标准库 Python 模块，不加载模型、不依赖 GPU。
位于 AmphionLive 的 `model_serving/conversation/`。
发布时随企业网关工件部署，同进程执行，不增加一次网络请求。
模型加载和推理仍在 `model_serving/amphionlive1/`；企业网关和执行端适配器不在本仓库。

## 职责

- `runtime.py`：模型动作序列、调用关联、取消，以及兼容模式的等待和沉默恢复。
- `config.py`：服务端模式与账号灰度，启动读取、每次会话附着时固定模式。
- `legacy.py`：兼容关键词分流及参数补充，原生模式不调用这些决策函数。
- `presentation.py`：已有结果的语音呈现与等待话语，不决定是否调用工具。
- `capabilities.py`：已连接服务端 Agent 的能力说明，由模型自行判断是否委派。
- Gateway：鉴权、账号/会话归属、协议与大小校验、审批和消息传输。
- FlexiSLM：原生模式下决定 `delegate` / `memory` 与调用参数；DSH 模型选择具体工具。

## 模式

| 模式 | 执行决策 | 用途 |
| --- | --- | --- |
| `legacy` | 兼容策略主动派活，原生调用受旧规则约束 | 显式兼容配置，依赖用户 ASR |
| `model_native` | 仅合法的原生模型调用，不改写任务参数，不按主题拦截 | H20 当前部署配置；须配套支持关联封套的执行端 |
| `shadow` | 只执行兼容策略，观察原生调用并记录差异 | 采集漏调用/差异证据，不双重执行 |

原生调用一经模型生成并通过协议校验即派发，不等待 ASR，不使用 ASR 文本识别意图，
也不把转写文本再次注入模型催答。原生模式不注入旧的 hosted 分流策略记忆，不创建旧的语音门控或等待计时器。
服务端生成 `conversation` 封套的 `session_id`、`turn_id`、`call_id`、`origin`、`policy_version`。
原生 `turn_id` 是已接受模型动作的递增序号，不代表 ASR 语句编号。
模型可信 `frame` 必须递增；同帧重放与迟到调用拒绝，后续帧相同参数允许再次执行，不受累计 64 次调用限制。
原生模式只接收与已注册调用精确关联的执行端反馈，
拒绝伪造、重复结果和被 interrupt/cancel 替换的旧结果；明确停止后允许一次停止确认。
网页停止按钮继续直接控制执行端，不等待语音模型生成取消调用。

## 发布与配置

> 本节面向随账号网关部署的场景；网关（`agent_bridge.py` 等）与组装脚本 `tools/stage_conversation_runtime.py` 不在本仓库。模型服务端本身不导入 `conversation/`。

先在全新的网关 release 目录组装，不能仅上传 `agent_bridge.py`：

```bash
python3 tools/stage_conversation_runtime.py /path/to/new-gateway-release
# 将匹配版本的 AmphionLive deployment/duplex-h20/*.py 放入同一个 release。
python3 -m compileall -q /path/to/new-gateway-release
cd /path/to/new-gateway-release
python3 -c 'import conversation_loader; print(conversation_loader.API_VERSION)'
```

脚本复制源码模块，排除缓存，并生成逐文件 SHA256 的 `conversation-manifest.json`；
目标已有同名包时拒绝覆盖，避免留下旧模块。网关 loader 要求 API_VERSION=1。
开发环境可设 `DUPLEX_CONVERSATION_ROOT=/path/to/flexislm-serve`，或使用默认同级独立仓库。

网关服务环境配置示例：

```bash
DUPLEX_CONVERSATION_MODE=model_native
DUPLEX_USER_ASR=0
# 以下两项仅在使用兼容模式或账号灰度时需要。
DUPLEX_DIRECT_REPLY_TIMEOUT=4
# DUPLEX_CONVERSATION_USERS_FILE=/data2/livecode-duplex/config/conversation-users.json
```

账号映射文件（服务端 UID，不是昵称）：

```json
{"native-test-user":"model_native","observe-test-user":"shadow"}
```

映射与默认模式在启动读取，修改后应在没有通话/排队时重启网关；配置错误会阻止启动，
不要让浏览器指定模式。库的无环境兼容默认值仍为 legacy，H20 必须显式配置 model_native。
兼容恢复阈值允许 0.5–10 秒，默认 4 秒；该恢复仅在 legacy/shadow 中生效。
不要只把关闭 ASR 的会话改成 legacy；兼容分流与沉默恢复都需要转写，必须成套开启 ASR 并滚动重启模型。

原生模式必须配套支持 `conversation` 回传的执行端。旧执行端不回传时结果会被拒绝，
不能通过放宽校验上线。镜像 `amphionlive-dsh:20261105-conversation-r1` 已包含适配和预热池支持，
`image` 和 `pool_image` 必须一起切换。先核对在用容器；不能给旧池分配的账号直接开启 native。

模型独立服务默认 `--no-user-asr`，H20 launcher 默认 `DUPLEX_USER_ASR=0`；需要字幕才显式设置 1。
关闭的是 Nemotron RNNT 转写头，语音编码器仍负责给 Thinker 输入音频。
`session.ready` 和模型 `/status` 上报 `user_asr`、`interruption=model_yield`。
用户字幕关闭后网页不再显示“这句没识别出文字”。声纹字幕为另行主动开启的实验功能。
打断由模型 yield 预测控制；浏览器音量检测只更新“正在听”指示，不清空播放队列，
只有收到模型 `yield` 才立即清空播放并等候下一次 `reply.started`。没有额外加载 VAD 模型。

## 委派中的通话记录

Coding agent 收到一条消息，其中按时间列出当前通话最近的转写和本次委派。
委派原文与当前用户转写相同时引用该条转写。措辞有差异时保留两者，以便识别
明确的回复语言要求。ASR 未开启时，记录中只有网关或客户端已收到的转写。
委派继续使用模型原有的 `delegate` 参数，并立即派发已经通过校验的调用。

网页 DSH worker 从网关已有的 `conversation_context` 字段生成同样的格式。
用已经包含该通话快照回调的 worker 镜像构建，保留现有的工作区会话存储。
从本仓库根目录执行：

```bash
pnpm --filter @amphionlive/core build
docker build -f model_serving/hosted/Dockerfile \
  --build-arg HOSTED_BASE_IMAGE=your-current-worker-image \
  -t amphionlive-dsh:voice-events .
```

先在隔离的工作区验证实际 agent 消息，再更新 worker 和预热池镜像。

## 排查与回退

2026-11-06 起，hosted 自动等待短句不再注入语音模型，避免重复“还在查，稍等”。
任务卡进度和最终结果保留；用户主动催问的原有反馈分支保留。查询可能持续静音，
此变更不代表检索加速或模型应答质量已全部达标。

- `conversation_policy`：会话实际模式及策略版本。
- `conversation_invalid_call` / `conversation_duplicate_call`：协议拒绝或旧帧重放。
- `conversation_uncorrelated_result` / `conversation_stale_result`：执行端版本不匹配或迟到结果。
- `conversation_shadow_turn`：兼容分类与是否观察到原生 delegate；普通回复不等于模型正确完成请求。
- `voice_direct_reply_retry`：仅兼容模式本轮沉默的一次恢复；原生模式不得出现。

调用封套只用于关联，不替代网关现有鉴权、租户隔离、危险操作审批。
模型仍只有既有 `delegate` / `memory` 契约，不支持凭此模块动态注册任意细粒度工具。
天气/路线的原生漏调用已有证据，不能将模块隔离解释为原生模型准确率已经达标。

策略回退：先让至少一个模型实例恢复 ASR 并 ready，再设为 legacy、空闲重启网关，随后滚动恢复另一个实例。
版本回退：成套恢复网关模块、loader、runtime 包和 manifest，再空闲重启网关；
不要恢复 auth.db、用户工作区或重启模型。部署前后核对模型 PID/NRestarts。

```bash
python3 -m unittest discover -s tests -p test_conversation.py -q
```

更多真实验证见客户端仓库 `deployment/duplex-h20/hosted/CONVERSATION-RUNTIME-20261105.md`。

## 2026-11-09 查询与口播更新

服务端 Agent 连接后，原生模式补充其联网能力说明：闲聊、概念和普通计算由模型直接回答，
实时查询和工作区任务由模型生成 delegate。没有恢复网关 ASR 关键词分流或转写重送，训练契约保持原样。

模型在 `session.ready` 中声明 `result_speech: true` 时，匹配网关可以为服务端 Agent 的终态
`input.text(role=tool)` 附加 `spoken`（1–600 字符）。短结论通过原 Thinker/Talker 输出，
避免已核实结论被再次改写为“看屏幕”或“后台正在处理”；正常 yield 会清除未播完文字。
仅 done/failed/stopped 终态使用该字段，普通对话和不支持该能力的模型保持原协议。
来源、URL 和复核时间保留在任务详情，口播保留信息不完整的限制说明。

该更新不包含未通过的音频重听或上下文快照实验。H20 继续使用模型 yield 加 Silero 声学确认，
主动 VAD 补充与 ASR 均关闭；重叠插话漏答仍属于已知限制。

### 用户追问时的工具结果

网关验证执行端返回的 `conversation` 封套后，调用 `runtime.tool_input_origin(link, frame)`。有返回值时，将其作为可选的整型 `tool_call_frame` 附在发给模型的 `input.text(role=tool)` 上。它是同一会话中发起该委派的模型帧号。关联来自网关保存的调用记录。已有客户端可以继续发送普通工具结果。

模型在读取带有关联的结果前检查麦克风。沿用已有 Silero 检测，连续 3 个静音帧分开两段话，累计 8 个有声帧（640 ms）确认新的话段。如果新的话段开始于原委派之后，模型发出 `input.deferred`，含 `tool_call_frame` 和 `reason=new_user_turn`。旧结果保留在任务卡里。新委派的结果按自己的起始帧判断。这是声学判断，较长的附和也可能被视为新话段。
