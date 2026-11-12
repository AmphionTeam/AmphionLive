# 企业会话编排模块

发布时随企业网关工件部署，同进程执行，不增加一次网络请求。

## 职责

- `config.py`：服务端模式与账号灰度，启动读取、每次会话附着时固定模式。
- `legacy.py`：兼容关键词分流及参数补充，原生模式不调用这些决策函数。
- `presentation.py`：已有结果的语音呈现与等待话语，不决定是否调用工具。
- Gateway：鉴权、账号/会话归属、协议与大小校验、审批和消息传输。
- FlexiSLM：原生模式下决定 `delegate` / `memory` 与调用参数；DSH 模型选择具体工具。

## 模式

| 模式 | 执行决策 | 用途 |
| --- | --- | --- |
| `shadow` | 只执行兼容策略，观察原生调用并记录差异 | 采集漏调用/差异证据，不双重执行 |

服务端生成 `conversation` 封套的 `session_id`、`turn_id`、`call_id`、`origin`、`policy_version`。
拒绝伪造、重复结果和被 interrupt/cancel 替换的旧结果；明确停止后允许一次停止确认。
网页停止按钮继续直接控制执行端，不等待语音模型生成取消调用。

## 发布与配置

先在全新的网关 release 目录组装，不能仅上传 `agent_bridge.py`：

```bash
python3 tools/stage_conversation_runtime.py /path/to/new-gateway-release
# 将匹配版本的 LiveCode deployment/duplex-h20/*.py 放入同一个 release。
python3 -m compileall -q /path/to/new-gateway-release
cd /path/to/new-gateway-release
python3 -c 'import conversation_loader; print(conversation_loader.API_VERSION)'
```

目标已有同名包时拒绝覆盖，避免留下旧模块。网关 loader 要求 API_VERSION=1。
开发环境可设 `DUPLEX_CONVERSATION_ROOT=/path/to/flexislm-serve`，或使用默认同级独立仓库。

网关服务环境配置示例：

```bash
DUPLEX_DIRECT_REPLY_TIMEOUT=4
```

账号映射文件（服务端 UID，不是昵称）：

```json
{"native-test-user":"model_native","observe-test-user":"shadow"}
```

映射与默认模式在启动读取，修改后应在没有通话/排队时重启网关；配置错误会阻止启动，

原生模式必须配套支持 `conversation` 回传的执行端。旧执行端不回传时结果会被拒绝，

## 排查与回退

- `conversation_policy`：会话实际模式及策略版本。
- `conversation_uncorrelated_result` / `conversation_stale_result`：执行端版本不匹配或迟到结果。
- `conversation_shadow_turn`：兼容分类与是否观察到原生 delegate；普通回复不等于模型正确完成请求。

调用封套只用于关联，不替代网关现有鉴权、租户隔离、危险操作审批。
模型仍只有既有 `delegate` / `memory` 契约，不支持凭此模块动态注册任意细粒度工具。
天气/路线的原生漏调用已有证据，不能将模块隔离解释为原生模型准确率已经达标。

版本回退：成套恢复网关模块、loader、runtime 包和 manifest，再空闲重启网关；
不要恢复 auth.db、用户工作区或重启模型。部署前后核对模型 PID/NRestarts。

```bash
python3 -m unittest discover -s tests -p test_conversation.py -q
```

更多真实验证见客户端仓库 `deployment/duplex-h20/hosted/CONVERSATION-RUNTIME-20261105.md`。
