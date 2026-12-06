# AmphionLive-1.0 9B 个人 SK 与模型接入

1. 打开 https://live.amphiondev.com/app/ ，粘贴 Amphion 团队发给你的邀请码，填写「怎么称呼你」，点击「兑换」登录。
2. 进入「设置 → 账号 → API / SK」，填写名称和有效期，创建并保存 SK。
3. SK 仅显示一次。遗失后撤销并重新创建；列表可查看到期时间及最近使用时间。

每个 SK 归属登录账号，创建、查看列表和撤销操作只对自己的密钥生效。SK 的并发数与网页分开计算（各按账号的上限），每日额度与账号共用；账号停用、密钥到期或撤销后不能再调用，已连接会话也会被终止。管理 SK 必须登录账号，SK 本身不能创建或撤销其他密钥。

## 调用地址

| 项目 | 值 |
| --- | --- |
| Base URL | `https://live.amphiondev.com/v1` |
| 模型列表 | `GET /v1/models` |
| 模型名称 | AmphionLive-1.0 9B |
| 实时语音 | `wss://live.amphiondev.com/v1/realtime` |
| 鉴权 | `Authorization: Bearer <SK>` |
| 协议 | 原生双向 WebSocket |

SK 沿用已有的 `lck_` 前缀，不是模型供应商的上游密钥。不要把它放到 URL、Git、日志或公开前端代码里。接口命名中的 `/v1/models` 不代表兼容 OpenAI SDK：不提供 `/chat/completions` 或 OpenAI Realtime 事件协议。

查询模型（先用 shell 的隐藏输入等方式设置 `LIVECODE_API_KEY`，不要把真实值写入命令历史）：

```bash
export LIVECODE_BASE_URL=https://live.amphiondev.com/v1
curl --fail-with-body "$LIVECODE_BASE_URL/models" \
  -H "Authorization: Bearer $LIVECODE_API_KEY"
```

## Python 最小音频示例

Python 3.10 或更高版本；示例只读输入并保存输出，不打开麦克风或播放音频。

```bash
python3 -m venv .venv
. .venv/bin/activate
python -m pip install 'websockets>=15,<16' 'python-socks[asyncio]>=2.4,<3'
curl -fSLO https://live.amphiondev.com/app/realtime_client.py
python realtime_client.py question.wav --output reply.wav
```

输入是 **16 kHz、单声道、PCM16 WAV**，输出 `reply.wav` 是 **48 kHz、单声道、PCM16 WAV**。示例最多接受 5 分钟输入，默认追加 15 秒静音收取回答，回答较长时可用 `--tail-seconds 30`。输出文件存在时会拒绝覆盖。

省略 `--system-prompt` 即可使用服务已配置的 QA 提示词，传入该参数可替换完整系统提示词。使用 `--timeline run.jsonl` 记录会话设置和收发时间。[评测配置](https://live.amphiondev.com/app/api-guide.zh-CN.html#evaluation)包含当前默认提示词原文和回放参数。

## WebSocket 时序

1. 带 Bearer 头连接实时语音地址。发送 `{"type":"session.start","mode":"qa"}`。
2. 可能收到 `queue`，继续等待；收到 `session.ready` 后检查 `input_sample_rate:16000`、`output_sample_rate:48000`。
3. 每 20 ms 发一块 640 字节小端 PCM16，同时持续读取下行二进制音频和 JSON 文本事件。无子协议时默认 PCM。
4. 从 `reply.text` 事件的 `delta` 字段读取流式字幕，从 `reply.done` 的 `text` 字段读取完整回复。`yield` 表示模型交出话轮，实时播放器应清空待播放音频，避免继续播放已被打断的旧回复。
5. 用户停止讲话后仍需持续发送静音并接收回答。结束时发送 `{"type":"session.end"}`，等待 `session.closed` 或连接关闭。

浏览器原生 WebSocket 无法添加 Authorization 头。先携带 Bearer 调用 `POST /auth/ws-ticket`（body 为 `{}`），再连接 `/v1/realtime?ticket=<ticket>`。票据单次使用、60 秒有效；不要用 SK 查询参数。跨域浏览器仅允许服务已配置的来源。

使用工具时通过 delegation 模式的 `session.start.session_tools` 注册 schema。参见[完整调用示例](https://live.amphiondev.com/app/api-guide.zh-CN.html#tools)和[各演示的提示词与工具](https://live.amphiondev.com/app/api-guide.zh-CN.html#demos)。

## 错误排查

| 现象 | 处理 |
| --- | --- |
| HTTP 401 | 检查 Bearer 头、SK 到期/撤销状态及账号状态 |
| HTTP 403 | SK 不能管理账号；登录个人账号管理，浏览器检查来源白名单 |
| HTTP 400 Unknown model | 使用默认实时地址，或显式指定 GET /v1/models 返回的 ID |
| HTTP 503 / queue | 模型未就绪或繁忙，等候或稍后重试 |
| `user_limit` / `daily_limit` | 关闭同账号其他会话，或联系管理员调整额度 |
| 握手成功但无声音 | 必须先发 session.start 并等 ready；确认输入格式、实时发送及静音尾部 |

接口调用仍受现有服务的音频、文字记录与保留策略约束。
