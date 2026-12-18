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
- AmphionLive：原生模式下决定 `delegate` / `memory` 与调用参数；DSH 模型选择具体工具。

## 模式

| 模式 | 执行决策 | 用途 |
| --- | --- | --- |
| `legacy` | 兼容策略主动派活，原生调用受旧规则约束 | 显式兼容配置，依赖用户 ASR |
| `model_native` | 仅派发通过校验的模型调用，保留任务正文，不按主题拦截 | 适用于支持会话关联封套的执行端 |
| `shadow` | 只执行兼容策略，观察原生调用并记录差异 | 采集漏调用/差异证据，不双重执行 |

原生调用一经模型生成并通过协议校验即派发，不等待 ASR，不使用 ASR 文本识别意图，
也不把转写文本再次注入模型催答。原生模式不注入旧的 hosted 分流策略记忆，不创建旧的语音门控或等待计时器。
服务端生成 `conversation` 封套的 `session_id`、`turn_id`、`call_id`、`origin`、`policy_version`。
原生 `turn_id` 是已接受模型动作的递增序号，不代表 ASR 语句编号。
模型可信 `frame` 必须递增；同帧重放与迟到调用拒绝，后续帧相同参数允许再次执行，不受累计 64 次调用限制。
原生模式只接收与已注册调用精确关联的执行端反馈，
拒绝伪造、重复和已失效的结果。用户明确停止后允许一次停止确认。
网页停止按钮直接控制执行端。

## 发布与配置

本节适用于将 `conversation/` 集成到账号网关的部署。模型服务端独立运行，可按[模型服务指南](../../../model_serving/README.md)
启动。

网关服务环境配置示例：

```bash
DUPLEX_CONVERSATION_MODE=model_native
# 以下两项仅在使用兼容模式或账号灰度时需要。
DUPLEX_DIRECT_REPLY_TIMEOUT=4
# DUPLEX_CONVERSATION_USERS_FILE=/path/to/conversation-users.json
```

账号映射文件（服务端 UID，不是昵称）：

```json
{"native-test-user":"model_native","observe-test-user":"shadow"}
```

映射与默认模式在启动读取，修改后应在没有通话/排队时重启网关；配置错误会阻止启动，
不要让浏览器指定模式。库默认使用 `legacy`，原生模式需显式配置 `model_native`。
兼容恢复阈值允许 0.5–10 秒，默认 4 秒；该恢复仅在 legacy/shadow 中生效。
不要只把关闭 ASR 的会话改成 legacy；兼容分流与沉默恢复都需要转写，必须成套开启 ASR 并滚动重启模型。

原生模式需要执行端回传 `conversation`，网关通过它校验结果对应的会话和工具调用。

模型独立服务默认 `--no-user-asr`，需要用户字幕时启用 `--user-asr`。
关闭的是 Nemotron RNNT 转写头，语音编码器仍负责给 Thinker 输入音频。
批处理服务的 `session.ready` 和 `/status` 上报 `user_asr`、`interruption=model_yield`。
用户字幕关闭后网页不再显示“这句没识别出文字”。声纹字幕为另行主动开启的实验功能。
打断由模型 yield 预测配合原生 Silero 语音门控（`amphionlive1/speech.py`）控制；浏览器音量检测只更新“正在听”指示，不清空播放队列，
只有收到模型 `yield` 才立即清空播放并等候下一次 `reply.started`。

## 委派中的通话记录

Coding agent 收到一条消息，其中按时间列出当前通话最近的转写和本次委派。
委派原文与当前用户转写相同时引用该条转写。措辞有差异时保留两者，以便识别
明确的回复语言要求。ASR 未开启时，记录中只有网关或客户端已收到的转写。

四种模型的默认委派提示词都沿用训练时的 `delegate(text, kind)` 定义。
模型服务为生成的 `delegate` 调用添加 `delegate_mode: steer`。网关保留原始模型帧供诊断，
将合法模型调用的派发副本统一为 `kind: task`，包括旧服务未标记的调用。
模型生成的 `interrupt` 或 `cancel` 不会替换或取消当前任务。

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

切换到 `legacy` 前，请先启用用户 ASR。

在仓库根目录运行会话测试：

```bash
python -m pytest -q model_serving/tests/test_conversation.py
```

## 2026-11-09 查询与口播更新

服务端 Agent 连接后，原生模式补充其联网能力说明：闲聊、概念和普通计算由模型直接回答，
实时查询和工作区任务由模型生成 delegate。没有恢复网关 ASR 关键词分流或转写重送，训练契约保持原样。

批处理模型服务在 `session.ready` 中声明 `result_speech: true` 时，匹配网关可以为服务端 Agent 的终态
`input.text(role=tool)` 附加 `spoken`（1–600 字符）。短结论通过原 Thinker/Talker 输出，
避免已核实结论被再次改写为“看屏幕”或“后台正在处理”；正常 yield 会清除未播完文字。
仅 done/failed/stopped 终态使用该字段，普通对话和不支持该能力的模型保持原协议。
来源、URL 和复核时间保留在任务详情，口播保留信息不完整的限制说明。

历史验证采用模型 yield 和 Silero 声学确认。重叠插话漏答仍是已知限制。

### 用户追问时的工具结果

网关验证执行端返回的 `conversation` 封套后，调用 `runtime.tool_input_origin(link, frame)`。有返回值时，将其作为可选的整型 `tool_call_frame` 附在发给模型的 `input.text(role=tool)` 上。它是同一会话中发起该委派的模型帧号。关联来自网关保存的调用记录。已有客户端可以继续发送普通工具结果。

模型在读取带有关联的结果前检查麦克风。沿用已有 Silero 检测，连续 3 个静音帧分开两段话，累计 8 个有声帧（640 ms）确认新的话段。如果新的话段开始于原委派之后，模型发出 `input.deferred`，含 `tool_call_frame` 和 `reason=new_user_turn`。旧结果保留在任务卡里。新委派的结果按自己的起始帧判断。这是声学判断，较长的附和也可能被视为新话段。
