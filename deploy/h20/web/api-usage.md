# AmphionLive-1.0 个人 SK 与模型接入

1. 打开 https://livecode.amphiondev.com/app/ ，使用自己的飞书账号登录。
2. 进入「设置 → API / SK」，填写名称和有效期，创建并保存 SK。
3. SK 仅显示一次。遗失后撤销并重新创建；列表可查看到期时间及最近使用时间。

每个 SK 归属登录账号，创建、查看列表和撤销操作只对自己的密钥生效。SK 共用该账号的并发数和每日额度；账号停用、密钥到期或撤销后不能再调用，已连接会话也会被终止。管理 SK 必须登录账号，SK 本身不能创建或撤销其他密钥。飞书登录沿用当前租户授权范围。

## 调用地址

| 项目 | 值 |
| --- | --- |
| Base URL | `https://livecode.amphiondev.com/v1` |
| 模型列表 | `GET /v1/models` |
| 模型 ID | `flexislm` |
| 实时语音 | `wss://livecode.amphiondev.com/v1/realtime?model=flexislm` |
| 鉴权 | `Authorization: Bearer <SK>` |
| 协议 | `flexislm.realtime.v1`（原生双向 WebSocket） |

SK 沿用已有的 `lck_` 前缀，不是模型供应商的上游密钥。不要把它放到 URL、Git、日志或公开前端代码里。接口命名中的 `/v1/models` 不代表兼容 OpenAI SDK：不提供 `/chat/completions` 或 OpenAI Realtime 事件协议。

查询模型（先用 shell 的隐藏输入等方式设置 `LIVECODE_API_KEY`，不要把真实值写入命令历史）：

```bash
export LIVECODE_BASE_URL=https://livecode.amphiondev.com/v1
curl --fail-with-body "$LIVECODE_BASE_URL/models" \
  -H "Authorization: Bearer $LIVECODE_API_KEY"
```

## Python 最小音频示例

Python 3.10 或更高版本；示例只读输入并保存输出，不打开麦克风或播放音频。

```bash
python3 -m venv .venv
. .venv/bin/activate
python -m pip install 'websockets>=15,<16' 'python-socks[asyncio]>=2.4,<3'
curl -fSLO https://livecode.amphiondev.com/app/realtime_client.py
python realtime_client.py question.wav --output reply.wav
```

输入是 **16 kHz、单声道、PCM16 WAV**，输出 `reply.wav` 是 **48 kHz、单声道、PCM16 WAV**。示例最多接受 5 分钟输入，默认追加 15 秒静音收取回答，回答较长时可用 `--tail-seconds 30`。输出文件存在时会拒绝覆盖。模型质量与延迟受当前模型影响，接入成功不代表检索或工具调用一定正确。

## WebSocket 时序

1. 带 Bearer 头连接实时语音地址。发送 `{"type":"session.start","mode":"qa","voice":"serena"}`。
2. 可能收到 `queue`，继续等待；收到 `session.ready` 后检查 `input_sample_rate:16000`、`output_sample_rate:48000`。
3. 每 20 ms 发一块 640 字节小端 PCM16，同时持续读取下行二进制音频和 JSON 文本事件。无子协议时默认 PCM。
4. `reply.done.text` 为完整回复，`reply.text.delta` 为流式字幕。`yield` 表示模型交出话轮，实时播放器应清空待播放音频，避免继续播放已被打断的旧回复。
5. 用户停止讲话后仍需持续发送静音并接收回答。结束时发送 `{"type":"session.end"}`，等待 `session.closed` 或连接关闭。

浏览器原生 WebSocket 无法添加 Authorization 头。先携带 Bearer 调用 `POST /auth/ws-ticket`（body 为 `{}`），再连接 `/v1/realtime?model=flexislm&ticket=<ticket>`。票据单次使用、60 秒有效；不要用 SK 查询参数。跨域浏览器仅允许服务已配置的来源。

服务端 Agent 委派另需本账号的执行器和工具协议，音频示例使用 `qa`，不自动启动 Agent。

## 错误排查

| 现象 | 处理 |
| --- | --- |
| HTTP 401 | 检查 Bearer 头、SK 到期/撤销状态及账号状态 |
| HTTP 403 | SK 不能管理账号；用飞书登录管理，浏览器检查来源白名单 |
| HTTP 400 Unknown model | 模型 ID 使用 `flexislm`，不要填 checkpoint 名 |
| HTTP 503 / queue | 模型未就绪或繁忙，等候或稍后重试 |
| `user_limit` / `daily_limit` | 关闭同账号其他会话，或联系管理员调整额度 |
| 握手成功但无声音 | 必须先发 session.start 并等 ready；确认输入格式、实时发送及静音尾部 |

接口调用仍受现有服务的音频、文字记录与保留策略约束。
