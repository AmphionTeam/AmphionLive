# 批处理多会话引擎

> 文中提到的 `tools/` 基准与检查脚本随基准一起在 EmiliaDuplex 中维护，不在本仓库；测量结果保留作参考。

`amphionlive1.batched_server` 是在一张卡上同时服务多路独立全双工会话的服务端。它和单会话的
`amphionlive1.server` 共用模型代码和 WebSocket 协议，客户端（AmphionLive `amphionlive-1` provider、手机网页）
不需要任何修改。容量数据见 `docs/BENCHMARK-H20.md`。

## 1. 结构

```text
WebSocket 连接（asyncio 线程） ──音频 / 文本──▶ Engine.inbox ──▶ 引擎线程（单线程，独占 GPU 调度）
     ▲                                                              │ 1. 取出各会话的音频、插入、开 / 关
     │ 事件（按会话）                                                 │ 2. BatchedEncoder：所有会话已凑齐的 chunk 一次前向
     └──────────────────────── BatchedSession.emit ◀───────────────│ 3. 一个预填充分块（提示词剩余部分 / 文本插入）
                                                                    │ 4. BatchedThinker：有帧就绪或在写工具调用的会话一起走一步
                                                                    │ 5. 每个会话的状态机消费自己那一行结果
TalkerPool（K 个进程，可放在其他 GPU）◀── 按会话路由的消息 / 音频 ──┘
```

| 文件 | 作用 |
| --- | --- |
| `batched_thinker.py` | 多行静态缓存：每会话一行 KV（8 个全注意力层）、线性注意力状态（24 层）、fusion 窗口；逐行位置与掩码；按（行数分桶 × 长度分桶）捕获 CUDA graph；不参与本步的行写入垃圾槽、状态用 `where` 保持不变。系统提示词的行状态按 token 前缀缓存，接入新会话只是一次拷贝。 |
| `live_encoder.py` `BatchedEncoder` / `PooledUserEncoder` | Nemotron chunk 步的批处理：缓存按行放在池里，gather → graph 回放 → scatter；NeMo 按每行自己的 `cache_last_channel_len` 做掩码。每会话第一个 chunk 单独 eager 跑。 |
| `batched_engine.py` | `BatchedSession`：`engine.LiveDuplexSession._step` 拆成模型前（`frame_input`）和模型后（`frame_output`）两半，回复 / yield / talker / 工具调用逻辑不变。`Engine`：调度线程、准入、故障隔离、统计。 |
| `talker.py` `TalkerPool` / `DotsTurn` | 一个 talker 进程交替服务多个会话：`DotsTurn` 在切换时换入换出 dots 共享的 LLM 静态缓存和 FM 缓冲（与单独合成逐采样一致）。输出按会话 id 路由。 |
| `stream_vocoder.py` | dots 声码器的逐层缓存流式解码（替代每 patch 重新解码 33 帧窗口），CUDA graph 回放；与原窗口解码 SNR 66 dB。 |
| `batched_server.py` | WebSocket 服务、`server full`、`/healthz`、`/status`。 |

### 调度

- 引擎线程循环：取输入 → 编码器 → 至多 `--prefill-chunk` 个槽位的预填充 → 一步 Thinker → 分发结果。
- 一步什么时候跑：本轮有会话就绪，并且（所有在线会话都就绪，或最早就绪的帧已等了 `--coalesce-ms`，或有会话在写工具调用）。
  会话的帧到达时间是客户端决定的，相位随机，所以每步的行数是自适应的（负载越高每步越满）。
- 每步计算的是**所有已占用的行**（不参与的行被掩码），所以单步耗时只取决于在线路数和最长上下文，不取决于本步就绪几路。
- 工具调用：会话进入「写工具调用」状态，之后每一步解码 1 个 token（不读用户音频，与单会话在帧间写的方式相同），
  它的音频帧积压，写完后追帧。其他会话不受影响。
- 插入（打字、后台通知）：在该会话下一帧之前预填充，按 `--prefill-chunk`（默认 256）分块，每轮最多一块；
  该会话在插入完成前不参与步进。插入之前已到达音频的帧先跑（与单会话 `_work` 的顺序一致）。
- 系统提示词：qa 和无记忆的 delegation 在启动时缓存；带记忆的 delegation 从最长的已缓存前缀恢复后分块预填充，
  完成后才发 `session.ready`，并把结果加入缓存。

### 隔离与故障

- 每会话的回复编号为 `会话 id << 32` 起，talker 输出按会话 id 路由，不同会话之间不可能收到对方的音频；
  部署包 `model_entry.py` 的 `isolate_reply_ids` 不再需要。
- 打断（yield）时，该回复已经生成但尚未发出的 patch 一律丢弃（客户端收到 `yield` 后会清空未播放音频，
  之后再到的旧 patch 会被播出来；单会话服务端在 yield 后的同一帧还可能发出一个旧 patch）。
- 单个会话处理出错、或 Thinker 缓存槽位用尽，只关闭这一路（发 `error` 后断开），其他会话继续。
  批处理步本身（GPU）出错会影响全部会话。
- talker 进程中某会话出错只移除该会话的 talker；服务端退出时 talker 子进程会自行退出。

## 2. 协议

与 `server.py` 逐字节一致：`session.start`（mode / memories / voice / decode 覆盖）、`session.ready`
（`input_sample_rate` 16000、`output_sample_rate` 48000、`frame_ms` 80）、二进制 PCM16、`input.text`、
`reply.started` / `reply.text` / `reply.done`、`yield`、`tool_call`、`input.read`、每 2 秒的 `stats`、`error`。

新增（客户端看不到，除非主动请求）：

- 满载时新连接收到 `{"type": "error", "message": "server full"}` 后被关闭（单会话版本是 "another session is running"）。
- `GET /healthz`：预热完成后 200，否则 503。
- `GET /status`：JSON，网关 `auth_gateway.py` 的 `parse_worker_status` 可直接读取：
  `active_sessions`、`capacity`、`speaking`、`frame_ms_p50/p99`、`input_lag_ms_p50/p99`、`rows_per_step_mean`、
  `encoder_ms_p50/p99`、`host_ms_p50/p99`、`refused`、`closed_with_error`、`talker`（每进程会话数、存活、收音频延迟）。

`stats` 中的 `frame_ms_*` 是该会话所在批处理步的耗时；`input_lag_ms` 是凑齐该帧的音频包到达到该帧算完的时间。

不支持的：`--record-dir` 录音（多人时默认关闭，见多会话方案）；`--talker inline`。

## 3. 参数

```bash
python -m amphionlive1.batched_server --checkpoint CKPT --config CFG --host 127.0.0.1 --port 8767 \
  --max-sessions 32 --max-slots 8192 --talker-procs 2 --talker-device cuda \
  --yield-window 3 --yield-threshold 0.25 --start-pad-bias -1.5 --bias-window 6 38
```

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `--max-sessions` | 32 | 同时在线上限（Thinker 缓存行数）。显存：每行 `max-slots × 32 KiB` + 48 MiB。 |
| `--max-slots` | 16384 | 每会话 Thinker 缓存槽位（每 80 ms 一个，加提示词、插入、工具调用）；8192 约 10.5 分钟。 |
| `--talker-procs` | 2 | talker 进程数（每个约 13 GB）。0 = 不说话（只测听的一侧）。同卡时不要超过 1。 |
| `--max-backlog-frames` | 125 | 过载保护：积压最多的会话超过该帧数时被关闭（0 关闭此功能）。 |
| `--talker-device` | cuda | talker 所在 GPU，可设为另一张卡，例如 `cuda:1`。 |
| `--vocoder` | cached | `cached`：逐层缓存流式声码器；`windowed`：dots 原实现。 |
| `--batched-dit` | 关 | 需要 `--batched-dots`：DiT ODE 和 patch 编码器也按行批处理（8.1）。默认关闭，关闭时行为与之前完全相同。 |
| `--dit-rows` | 8 | DiT / patch 编码器池的行数（同时说话、走批处理路径的回复数；其余回复走 dots 逐行路径）。每行约 1.07 GB（`--dit-patches 128`）。 |
| `--dit-patches` | 128 | DiT 池每行容量（patch，每个 160 ms）；更长的回复在第 129 个 patch 时转到 dots 逐行路径。 |
| `--ode-steps` | 10 | dots 每 patch 的 Euler 步数。 |
| `--coalesce-ms` | 12 | 第一帧就绪后最多等其他会话多久再开步。 |
| `--prefill-chunk` | 256 | 每轮最多预填充的槽位数。 |

启动约 3–4 分钟：Thinker 加载 ~80 s，捕获全部 graph ~25–35 s，talker 加载和预热 ~140 s（并行）。

## 4. 验证（2026-10-22，H20，端口 8777）

### 单路与生产一致

`tools/replay_compare.py` 把 `config/smoke-question.wav` 实时推给批处理服务端（单路），与生产单会话引擎同一录音的
记录（`recordings/20261022-130716_qa`、`20261022-130740_delegation`）对比：

| 模式 | 生产单会话 | 批处理 B=1 |
| --- | --- | --- |
| qa | 第 46 帧开始回复，"I can answer questions, provide information, assist with tasks like writing or calculations, and offer support on various topics. How can I assist you today?"，音频 11.60 s | 第 46 帧，文本完全相同，音频 11.6 s，eos 结束 |
| delegation | 第 46 帧，"Hi, I can help with code, docs, and debugging. What are you working on?"，音频 5.36 s | 第 46 帧，文本完全相同，音频 5.04 s |

4 路同时回放同一录音：4 路都在第 46 帧开始回复，文本 1 路与单路完全相同，3 路有一处措辞不同
（"I can answer your questions, ..."）。原因是批大小不同，bf16 GEMM 的累加顺序不同，在打平的 token 上选了另一个
（见基准第 1 节）。没有串音：每路收到的事件和音频只属于自己。

### 测试

- CPU 单元测试 `tests/test_batched.py`（8 项，H20 上 `CUDA_VISIBLE_DEVICES= runtime/bin/python -m unittest tests.test_batched`）：
  小随机 Qwen3.5 上 `BatchedThinker` 每一行（不同长度、部分行空闲、插入、行迁移、快照恢复）与 transformers
  自身前向逐行一致；融合 delta rule 与 transformers 实现一致；会话状态机（回复、yield 后丢弃旧音频、
  其他回复的残留音频、工具调用逐 token、插入顺序）；满载拒绝。
- GPU 一致性：`tools/bench_batched.py equiv`（基准第 1 节）。
- 缓存声码器与原窗口声码器：SNR 66 dB（基准 3.1 节）；`DotsTurn` 换入换出与单独合成逐采样一致（基准 3.3 节）。

## 5. 压测结果（`tools/load_test.py`，端口 8777，每路实时推 `smoke-question.wav` 和静音）

| 配置 | 路数 / 时长 | 输入延迟 p50 / p99 | 批处理步（stats frame_ms_max） | 结果 |
| --- | --- | --- | --- | --- |
| 1 个 talker，同卡；每路说完 2 s 就打断 | 8 路 / 60 s | 96 / 119 ms | ≤ 28.7 ms | 通过：31 个回复、12 次 yield、0 错误；talker 饱和，首包 p50 2.5 s |
| 不说话（`--talker-procs 0`）| **64 路 / 600 s** | **122 / 154 ms**（最大 399，出现在接入阶段） | ≤ 33.7 ms | **通过**：897 个回复、0 错误、0 拒绝 |
| 2 个 talker，同卡，缓存声码器；30% 打断，其余说完后停 ~8 s | 16 路 / 600 s | 87.8 s / 156 s | ≤ 47.9 ms | **失败**：积压最多 1958 帧 |

16 路全栈失败的原因（`/status` 时间序列）：开始 30 s 内输入延迟就到 7 s 并持续线性增长。批处理步本身只有
39 ms，但编码器从单独时的 7 ms 变成 87 ms，主循环每轮约 130 ms，超过每帧 80 ms；两个 talker 进程连续合成，
H20 时间片把 GPU 平分给三个进程，Thinker 进程只拿到约三分之一。说话的会话减少后积压才逐渐消化（最后 1 分钟回到 46 ms）。

结论与处理：

- 只听的一侧单卡 64 路达标；**同卡带 talker 时说话路数受 dots 限制，而且会拖垮所有会话**。
  部署时 dots 必须放在单独的卡上（`--talker-device cuda:N`），或等跨会话批处理 dots 做完后，
  改为引擎进程内低优先级 stream 运行。
- 新增过载保护 `--max-backlog-frames`（默认 125 帧 = 10 s）：某会话（不在写工具调用）积压超过该值时，
  关闭积压最多的那一路（`error: server overloaded ...`），让其他会话恢复。**尚未在压测中验证。**
- 打断延迟（开始插话到收到 `yield`）在 8 路测试中 p50 917 ms、p99 1012 ms（含模型听出用户说话所需的
  约 0.5–0.8 s 语音；单会话基线未在同条件下测）。16 路失败测试中的数字没有意义。
- 原始数据：H20 `dev/batched/runs/load/*.json`，本地副本 `docs/bench/load-*.json`。

## 6. 切换生产方案（2026-10-22 22:48 已上线）

**已上线**：`release/batched-20261022` @9dfba29（本分支 + `feat/long-session` 的用户转写），16 会话、talker 线程、
`--batched-dots`、`--user-asr`；网关容量 12。验收通过；12 路真实感稳定性测试 0 错误、输入延迟 p99 107 ms、帧 ≤ 20 ms，
但首包 p95 11.7 s（同时说话超过 4 路的时间占 27%，实测每路约 24% 时间在说话），按数据建议网关容量 8。
过程、时间线、回退见部署目录的 `UPGRADE-20261022.md`「批处理多会话引擎上线」。下文为上线前的方案。

### 6.1 同卡运行的修复与实测（2026-10-22 20:17–20:33 停机窗口）

talker 改为服务进程内的线程（`--talker-mode thread`，默认），跑在低优先级 CUDA stream；引擎在最高优先级 stream；
有会话积压超过 3 帧时 talker 在周期之间让出。

| 测试 | 之前（talker 独立进程） | 现在（进程内线程 + stream 优先级 + 批处理 dots） |
| --- | --- | --- |
| Thinker B=50 单步，dots 连续合成时 | p50 42 ms / p99 45 ms（单独 23 ms） | **p50 27 ms / p99 41–44 ms** |
| 16 路全栈（约 30% 打断，其余说完停约 8 s） | 失速：输入延迟 p50 88 s，积压 1958 帧 | **输入延迟 p50 74 / p99 113 ms，帧最大 21.9 ms，积压 ≤ 2 帧**，111 个回复、4 次打断 |
| 同上，说话（音频） | 首包 p50 2.5 s（8 路）| 首包 p50 17 s、欠载 p50 11 s：最多 16 路同时有回复，单个 talker 线程在同卡下实时约 4–5 路 |

16 路这次只跑了 5.5 分钟：为省显存用了 `--max-slots 4096`（每会话 5.4 分钟），16 路在第 4070 帧全部按设计
因缓存用尽被关闭。引擎本身一直稳定。

**完整 10 分钟复测**（20:44–21:09 停机窗口，`--max-slots 10240`，一个 talker 线程，`--batched-dots`）：

| 路数 | 输入延迟 p50 / p99 / 最大 | 批处理步（frame_ms）最大 | 错误 | 打断 | 首包 p50 | 结论 |
| ---: | --- | --- | ---: | --- | ---: | --- |
| 16 | 67 / 102 / 158 ms | 21.7 ms | 0 | 6 次，p50 838 ms | 20.9 s | **通过** |
| 32 | 99 / 146 / 190 ms | 109.6 ms（各会话最大值的 p99 93.4 ms） | 0 | 8 次，p50 965 ms | 17.9 s | 输入延迟达标，**帧 ≤ 80 ms 未达标** |

32 路时最多 32 路同时有回复，talker 一直满负荷占用 GPU 空隙，编码器约 30 ms，批处理步偶尔超过 80 ms。
两次的首包都在 18–21 s：压测客户端说话比例远高于真实用户（一半以上时间在回复），说话上限约 4–5 路再次得到印证。
按标准，同卡稳定容量为 **16 路**；网关上限仍按同时说话 ≤ 4 取 8（6.2）。证据：`docs/bench/load-full-16-thread-10min.json`、
`load-full-32-thread-10min.json`、`window3-timeline.log`。恢复后生产（字幕版）冒烟：1 个回复、14 个 `user.text` 事件。证据：`docs/bench/load-full-16-thread.json`、
`docs/bench/contention-thread.jsonl`、`docs/bench/window2-timeline.log`。

### 6.2 建议配置与容量（单张 H20，与生产同卡替换）

```bash
python -m amphionlive1.batched_server --checkpoint CKPT --config CFG --host 127.0.0.1 --port 8767 \
  --max-sessions 16 --max-slots 16384 --talker-procs 1 --talker-mode thread --batched-dots \
  --yield-window 3 --yield-threshold 0.25 --start-pad-bias -1.5 --bias-window 6 38
```

- 显存：Thinker 18 GB + KV（16 × 16384 × 32 KiB = 8 GB）+ 线性状态和编码器约 3 GB + 进程内 dots 约 13 GB +
  graph 约 3 GB，合计约 45 GB。现在生产两个进程约 35 GB，替换后多约 10 GB；同卡其他业务占 12.4 GB，总量约 57 GB，可以放下。
- **容量，说清楚上限**：听的一侧单卡实测 64 路达标（只听）；同卡带语音 16 路时 Thinker 延迟达标（5.5 分钟）。
  **真正的上限是同时说话的路数：同卡一个 talker 线程实时约 4–5 路**（专用卡约 7 路）。超过后不会影响听、打断和文本，
  但该进程上所有正在说话的会话的语音都会慢于实时（16 路测试：首包 p50 17 s、欠载 p50 11 s，这样的体验不可接受）。
- **网关容量取值**：按「同时说话的期望路数 ≤ 4，且超过 4 路的概率小」来定。设每路有 p 的时间在说话（模型在回复），
  同时说话路数近似二项分布：

  | 在线路数 | p=0.3 期望 | p=0.3 时 >4 路的概率 | p=0.5 期望 | p=0.5 时 >4 路的概率 |
  | ---: | ---: | ---: | ---: | ---: |
  | 6 | 1.8 | 1% | 3.0 | 11% |
  | 8 | 2.4 | 6% | 4.0 | 36% |
  | 10 | 3.0 | 15% | 5.0 | 62% |
  | 12 | 3.6 | 28% | 6.0 | 81% |
  | 16 | 4.8 | 55% | 8.0 | 96% |

  建议首期 **`DUPLEX_UPSTREAMS=ws://127.0.0.1:8767=8`**：问答类使用（p≈0.3）时只有约 6% 的时间超过 4 路；
  如果实际使用更偏长回复（p≈0.5），降到 6。上线后用 `/status` 的 `speaking` 字段统计真实 p，再调整。
  网关排队（已有 `queue_*` 配置）让第 9 路排队而不是进入后拖慢所有人。
- **提高说话上限的办法**（按投入从小到大）：
  1. `--ode-steps 4`：单 patch 约快 20%（6 句 CER 未劣化，需更多句子和人工试听确认），约 +1 路。
  2. 第二张卡放 dots：`--talker-mode process --talker-device cuda:1`（talker 单独占卡时用进程模式没有挤占问题），
     该卡约 7 路同时说话（批处理 dots），第一张卡的 Thinker 侧可到 50–64 路在线。
  3. DiT 和 patch 编码器跨行批处理（第 8.1 节，`--batched-dit`，已实现未上线：dots 单独实测 14 路实时，等价性容差未达到，待决定）。
- 每会话最长 `--max-slots 16384` ≈ 21 分钟，与现在的单会话服务相同；网关的 `DUPLEX_MAX_SESSION_SECONDS` 应低于这个值。

### 6.3 切换步骤

1. 新 release 目录：`releases/flexislm-batched-<sha>/flexislm-serve`（`feat/batched-engine`，`third_party/dots.tts` 同提交 `b65ca71`），不覆盖现有 release。
2. 停模型：`sudo systemctl stop livecode-duplex-model`（先用网关 `/status` 确认没有通话）。
3. `service/service.py start` 的命令改为上面的 `-m amphionlive1.batched_server ...`，**不要经过 `model_entry.py`**（批处理服务端自带 `/healthz` 和编号隔离，`model_entry` 会给 `serve` 重复传 `process_request`）；`current` 指向新 release；`preflight` 的空闲显存要求从 40 GB 调到约 46 GB。
4. 网关：`DUPLEX_UPSTREAMS=ws://127.0.0.1:8767=8`（见 6.2 的取值依据），`DUPLEX_WORKER_STATUS=1`，重启网关。
5. `sudo systemctl start livecode-duplex-model`，等 `service.py ready`（约 5 分钟：Thinker 加载、talker 预热、graph 捕获串行进行）。

### 6.4 验收

1. `service.py ready` 为 200；`curl 127.0.0.1:8767/status` 显示 `capacity` 和 `talker.alive=[true]`。
2. `tools/replay_compare.py run --url ws://127.0.0.1:8767 --wav config/smoke-question.wav` 与生产记录相同：qa 第 46 帧开始、
   文本一致、音频约 11.6 s；delegation 同样。
3. 2 路同时连接都能 `session.ready`（单会话版本第二路会被拒绝；`smoke_protocol.py` 的"第二会话被拒"检查需改为
   "第 9 路收到 server full"）。
4. `tools/load_test.py --clients 8 --seconds 300 --barge-prob 0.3 --pause 8`：输入延迟 p99 < 200 ms、帧 ≤ 80 ms、0 错误；
   打断后收到 `yield`。
5. 真实客户端（手机网页、Pi `/live`）各接一次 qa 和委派，确认打断后不再播放旧音频。

### 6.5 回退

`current` 指回 `releases/flexislm-499a2cb2/flexislm-serve`，`service.py` 命令改回 `model_entry.py`，网关容量改回 1，
重启模型和网关（约 3 分钟加载）。新旧 release 并存，回退不需要重新下载任何东西。

## 7. 已知限制

- **说话路数受 dots 限制**：同卡进程内 talker 线程约 4–5 路同时说话，专用一张卡约 7 路（批处理 dots）；`--batched-dit`
  后 dots 单独测 14 路（8.1，未上线，同卡全栈未测）。超过后语音
  慢于实时（客户端播放断续），听的一侧不受影响（6.1）。talker 独立进程（`--talker-mode process`）与 Thinker 同卡时
  会挤占 Thinker，只应在 talker 单独放卡时使用。
- dots 长回复超过 64 patch 时有一次约 0.6 s 的分桶增长停顿（单会话版本同样存在）。
- 多路时 token 与单路可能在打平处不同（bf16 批处理数值），不影响行为但不能逐 token 复现单会话结果。
- 录音（`--record-dir`，默认关）：见 `amphionlive1/recording.py`。每通电话一个文件夹，名字用网关在 `session.start` 里给的 `record_id`，网关把它那一侧的记录（用户、客户端、结束原因、文字记录）写成同一文件夹里的 `gateway.json`；`meta.json` 的 `t0` 与网关时间同一时钟，`events.jsonl` 的 `t`、`frames.jsonl` 的 `f`（×80 ms）都能对到 `user_16k.wav`。原始流边录边写盘，结束时在线程池里转成 WAV；默认不写可重算的 `stereo_48k.wav`（`--record-stereo`）；剩余空间低于 `--record-min-free-gb`（默认 100）时不再开新录音。
- 编码器和 Thinker 步在同一线程顺序执行；60 路以上需要更多卡（多 worker 由网关分配）。

## 8. 下一步设计

### 8.1 DiT 与 patch 编码器跨行批处理（`--batched-dit`，2026-10-23 实现与实测）

分支 `feat/batched-dit`（基于 `release/batched-20261022`），默认关闭。代码 `amphionlive1/batched_dit.py`，接入
`batched_dots.BatchedDotsStep` / `BatchedTurn` 和 `talker._pool_body`（`make_batched_dit`）。

**结论先说**：dots 单独测（不带 Thinker），实时说话路数从 6 路（现生产 `--batched-dots`）提高到 **14 路**（16 路差约 2%），
约 2.3 倍；批处理逻辑与 dots 逐行路径在 fp32 下一致（112 dB），但**设计里定的等价性容差（每行波形 SNR ≥ 60 dB、patch 数和
CER 相同）没有达到**，原因是 bf16 舍入经 10 步 CFG ODE 放大，dots 自己换一个注意力后端也达不到（见下文）。是否以「ASR CER 不劣化
+ 人工试听」替代原容差、是否上线，需要协调者决定。同卡带 Thinker 的全栈说话路数**没有实测**（需要生产停机窗口）。

**实现**

**DiT（`BatchedDiT`）**

- 行池 `K/V [nfe, layers, R, 2(cond/uncond), heads, T, hd]`（bf16），每个回复一行。每行的槽位：`[0, 5)` 本次调用当前 5 个 token，
  `[5, 10)` 草稿，`[16, 16 + 5×cap)` 历史（每个 unit 5 个 token，每个 ODE 步一份，因为历史 K/V 依赖该步的时间调制）。
- 一次调用 = 一个 patch 的整段 10 步 Euler + CFG：输入是上一 unit（5）+ 当前 hidden（1）+ 噪声（4），cond / uncond 两支交错排成
  `[2b, 10, H]`；每行的 AdaLN 调制（取决于音色）按行存在池里；每行的 rotary 位置和掩码不同（SDPA + 逐行布尔掩码）。
  上一 unit 的 K/V 在本层注意力前写进它的历史位置（与 dots 在步后写入的值相同，掩码保证可见性与 dots 一致）。
- **第一个 patch 拼在同一次调用里**：它的「上一 unit」是只看见自己（草稿槽）的哑元，当前 token 只看见彼此，rotary 位置 0..4，
  与 dots 的 `FirstPatchStep` 等价。
- 行按「最低空闲行」分配，所以一次调用只算池的前 `b` 行（`b` 按 1/2/3/4/6/8/12/16… 分桶），注意力**原地读池**，K/V 不复制
  （dots 逐行路径每层都把整段缓存 cat 一遍）。这 `b` 行里本轮不出 patch 的行（空闲，或在等文本）按哑元计算，只写草稿槽。
- 历史长度按 64 / 128 patch 分桶；每个（行数桶 × 长度桶）一个 CUDA graph，启动时全部捕获（16 行：48 个 graph，含编译约 33 s）。
  除写缓存和注意力外的计算用 `torch.compile` 编成三段（进入 / 层间 / 退出），权重作为参数传入，18 层共用一份编译结果。
- **超长回复**：超过 `--dit-patches`（默认 128 patch ≈ 20.5 s）的回复在第 129 个 patch 时，把该行历史拷进 dots 下一档的
  `DiTKvCache`（256 patch），释放池行，之后走 dots 自己的逐行路径（与 dots 自己从头逐行生成时缓存内容相同）。
- 池满时新回复直接走 dots 逐行路径（`refused` 计数）。回复结束、`yield` 打断、会话关闭时释放行；行复用不需要清零
  （掩码只露出本回复写过的槽位，见测试）。某个回复转交 dots 失败（例如显存不足）只结束这一个回复，同一轮的其他回复继续。

**patch 编码器（`BatchedPatchEncoder`）**：与 `BatchedDotsLLM` 同样的做法——每行一份 KV（24 层，容量 512 patch = 1024 token）、
下采样卷积尾部状态按行堆叠（不在本轮的行保持不变）、逐行位置和掩码，按（行数桶 × 长度桶 64/128/256/512）捕获 CUDA graph。
回复最长 500 patch，不需要回退。

**显存（精确张量大小）**：每行 DiT 池 0.967 GB（`--dit-patches 128`；64 时 0.495 GB）+ patch 编码器 0.101 GB + 调制 4.5 MB，
合计 **1.07 GB / 行**：8 行 8.6 GB，12 行 12.9 GB，16 行 17.2 GB；另有 graph 私有池约 0.5–1 GB。说明：现在的逐行路径给每个
**正在说话**的回复按需分配同样大小的 DiT 缓存（64 / 128 / 256 / 512 patch 档：0.47 / 0.94 / 1.9 / 3.8 GB），批处理后这部分只在
超长回复和池满时才分配。

**等价性（H20，2026-10-23）**

| 检查 | 结果 |
| --- | --- |
| CPU 单元测试 `tests/test_batched_dit.py`（5 项，fp32 小随机模型，**池先填随机数**） | 与 dots 自己的逐行 `DiTSolver` / `decode_patch_with_state` 每个 patch 相对误差 < 2e-5：不同时刻加入、第一 patch 与后续 patch 同批、行在等待、低行空闲高行在用、行复用、超过池容量转 dots、池满拒绝、patch 编码器多行与复用。改坏掩码 / 写入位置 / rotary / 卷积尾部清零任一处，测试都会失败（已验证） |
| GPU，真实模型，fp32（关 autocast） | 批处理 DiT 与 dots 逐行（sdpa 后端）：潜变量 SNR **112 dB**（逻辑一致）。注：dots 的 flex 后端在 fp32 下与它自己的 sdpa 后端只有 −2 dB，不能当 fp32 参照 |
| GPU，bf16，教师强制（同一回复的 FM 序列，逐 patch 比潜变量） | 池里填随机数与清零：**逐位相同**；同输入重复：逐位相同。批处理 b=1 与 dots（flex，生产）：潜变量 SNR 21.9 dB；dots sdpa 后端与 flex：36.4 dB。patch 编码器与 dots：相对误差 0.1–0.5%，在 graph 模式下 1 / 3 / 8 / 16 行**逐位相同** |
| GPU，bf16，行数不同（同一回复在 b=1 与 b=3 / 16 的调用里） | **不逐位相同**：cuBLAS 按行数 M 选择不同的 GEMM 实现（随机权重下 4096→1024 投影在 M=60、320 等处结果不同），inductor 生成的 kernel 也按形状不同；ODE 把末位差异放大（潜变量 SNR 21–24 dB）。按行数补齐到「与单行一致的 M」只修好了部分形状，没有继续做 |

端到端（`tools/bench_dots.py dit_equiv --sentences 12`，同文本、同每 patch 噪声，48 kHz 波形，ASR 为服务端同一个 Nemotron）：

| 与生产逐行路径（`--batched-dots`，flex）比 | 波形 SNR 中位数 | patch 数相同 | CER 平均 |
| --- | ---: | ---: | ---: |
| 生产逐行路径本身 | — | — | 8.80% |
| 生产逐行路径，4 个回复同批（0/0/3/7 步加入） | 74.8 dB | 12/12 | — |
| **dots 自己的 sdpa 注意力后端**（其余不变） | 8.6 dB | 10/12 | 8.69% |
| 批处理 DiT，单独 | 6.3 dB | 8/12（差 +1~+6 patch） | 7.90% |
| 批处理 DiT，4 个同批 | 5.3 dB | 9/12 | 8.58% |

- 超长回复（6 句连读）：逐行 218 patch / CER 6.75%，批处理 204 patch / CER 9.0%，在第 129 patch 转交 dots 一次（`exported=1`）。
- 打断与行复用：回复 0 在第 8 个 patch 后 `push_yield`，之后不再产出 patch，行立刻释放；之后加入的回复 2 拿到它的行 0，
  与在清零的池里单独生成相比 34 / 35 patch（不逐位相同的原因同上：它和回复 1 同批，行数不同）。行复用本身的正确性由上面
  「池填随机数逐位相同」和 CPU 测试证明。会话层的「yield 后丢弃旧 patch」逻辑没有改动（`tests/test_batched.py` 覆盖）。
- 结论：原定「每行 SNR ≥ 60 dB 且 patch 数、CER 相同」**不通过**。不通过不是因为实现错误（fp32 下 112 dB），而是这个 DiT 对 bf16
  末位差异极敏感：dots 自己从 flex 换成 sdpa（两者都是 dots 支持的设置）同样只有 8.6 dB、patch 数 10/12 相同。批处理 DiT 与生产的
  偏离和这个是同一量级，12 句 ASR CER 没有变差。音频在 H20 `dev/batched-dit/runs/bench/dit/`（`dit_ref_*` 生产路径、`dit_alone_*`、
  `dit_batch4_*`、`dit_long_*`），**需要人工试听**后再定。

**速度（dots 单独，不带 Thinker；同卡上有生产服务在跑，负载不受控）**

锁步（每轮所有回复都出 patch，第 40–60 个 patch，`dit_bench`）：

| 同时说话 M | 生产逐行路径 每轮 | 批处理 DiT 每轮 | 其中 DiT 一次调用 | patch 编码器 | 每 patch |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 35.9 ms | 39.7 ms | 15.4 ms | 1.6 ms | 39.7 ms |
| 4 | 90.3 ms | 60.0 ms | 18.6 ms | 1.6 ms | 15.0 ms |
| 8 | 164.4 ms | 90.0 ms | 25.2 ms | 1.7 ms | 11.3 ms |
| 12 | 237.0 ms | 117.8 ms | 31.0 ms | 1.8 ms | 9.8 ms |
| 16 | 311.6 ms | 149.8 ms | 37.6 ms | 2.0 ms | 9.4 ms |
| 20 | （超出开发显存） | 186.6 ms | 43.8 ms | 2.2 ms | 9.3 ms |

每个回复每 160 ms 要一个 patch，锁步上限：生产路径约 7–8 路，批处理约 17 路。每 patch 剩下的约 7 ms 主要是声码器（约 4.4 ms，
已批处理）和逐回复的小算子（LLM 输入、FM 缓冲追加、声码器 LSTM 前端），是下一步可优化的部分。

实时（`tools/bench_talker.py --thread`，与生产相同的进程内低优先级线程，每 80 ms 一帧，每路 20 s，`behind` 为结束时落后实时的秒数）：

| 配置 | 4 路 | 6 路 | 8 路 | 12 路 | 14 路 | 16 路 | 18 路 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 生产 `--batched-dots` | 实时（3.95 音频秒/秒） | 实时（5.91） | 落后 1.2–2.1 s（7.09） | | | | |
| `--batched-dit --dit-rows 16 --dit-patches 128` | | | | 实时（11.82） | **实时**（13.34，1 路落后 0.58 s） | 落后 0.41–1.37 s（14.68） | 落后 6.4 s（12.85；2 路超出池走逐行） |

**单独一张卡上 dots 稳定支撑 14 路同时说话**（16 路约差 2%），生产路径 6 路，约 2.3 倍。同卡带 Thinker 时 talker 只用 Thinker 留下
的空隙（6.1 节：生产路径同卡约 4–5 路），批处理后同卡的数字需要在停机窗口里全栈压测，本轮没有测。

无效的测量（已排除）：10:28–10:34 的生产路径实时测试和 10:43–10:46 的 12 行批处理测试，进程顶到了开发用的显存上限
（`FLEXISLM_DEV_GPU_CAP_GB`），分配器反复释放重试，数字偏低。前者还与协调者 10:31–10:41 的生产稳定性测试重叠，
拖慢了生产（该次生产测试作废）；10:40 开始的生产路径复测，启动阶段也与那次测试的最后一分钟重叠。之后的开发测试都先征得协调者同意，
不与生产测试重叠。证据：`docs/bench/dit-20261023.jsonl`、`docs/bench/talker-dit-20261023.jsonl`。

**整机显存估算（97.9 GB 卡，现生产约 60.2 GB，含监听侧 16 路）**

| 配置 | 生产进程 | + CLAP 1.2 + Teffic 11.2 后剩余 | Teffic 停止时剩余 |
| --- | ---: | ---: | ---: |
| 现在（`--batched-dots`） | 60.2 GB | 25.3 GB | 36.5 GB |
| `--batched-dit --dit-rows 8` | 约 70 GB | 约 15.5 GB | 约 26.5 GB |
| `--batched-dit --dit-rows 16` | 约 78.5 GB | 约 7 GB | 约 18 GB |

（池 + graph 的增量按上面的精确大小加 1 GB 估；超长回复转交 dots 时仍按需分配逐行缓存，与现在相同。）16 行与监听侧 16 路、
Teffic 同时运行放得下，但开发窗口只剩约 4 GB（留 3 GB 余量后）；8 行留得多，但实时只能覆盖 8 路池内回复。

**生产切换方案（未执行，由协调者安排）**

- 发布目录：`releases/flexislm-batcheddit-<sha>/flexislm-serve`（`feat/batched-dit` 提交，`third_party/dots.tts` 同 `b65ca71`），
  不覆盖现有 `flexislm-batched-9dfba29`。
- 启动参数：在现命令上加 `--batched-dit --dit-rows 16 --dit-patches 128`（其余不变：`--max-sessions 16 --max-slots 20480
  --talker-procs 1 --talker-mode thread --batched-dots --user-asr --no-continuation --cpu-threads 4`）。`service.py` 需要识别
  新 release（例如 release 里放 `BATCHED_DIT` 标记文件时追加这三个参数），preflight 空闲显存要求从 50 GB 调到约 70 GB。
  启动时间比现在多约 35 s（graph 捕获）。
- 网关：先保持 `DUPLEX_UPSTREAMS=…=12` 不变；全栈压测数据出来后再定是否上调。
- 验收（遵守 HANDOFF §6）：
  1. **先对线上空跑**所有检查脚本（现生产上执行一遍，确认判定逻辑无误）再停机。
  2. 停机前 `sudo systemctl reset-failed livecode-duplex-model`；启动后同时检查 `systemctl is-active` 与 `service.py ready`
     （不只等 ready）。
  3. `/status`：`talker.alive=[true]`；日志有 `batched DiT / patch encoder: N graphs`。
  4. `replay_compare.py` 冒烟：qa / delegation 第 46 帧开始回复、文本与生产一致（文本由 Thinker 决定，不受影响），音频时长相近。
  5. 全栈压测：`load_test.py --clients 12 --seconds 600`（与 6.1 同条件）：输入延迟 p99 < 200 ms、帧 ≤ 80 ms、0 错误，记录首包
     p50 / p95 与同时说话路数（`/status` `speaking`）；与 10-22 的 12 路结果（首包 p95 11.7 s）对比。
  6. 真实客户端各一次 qa / 委派 / 打断，人工听感。
  7. **失败域分开**：网关检查失败只回退网关；模型检查失败才回退模型。
- 回退：`current` 指回 `releases/flexislm-batched-9dfba29/flexislm-serve`（或去掉三个参数），`reset-failed` 后重启模型，
  约 4–5 分钟。新旧 release 并存。
- 预计停机：停模型到 ready 约 4–5 分钟（Thinker 加载约 80 s、dots 预热和 graph 捕获），加验收冒烟约 2 分钟。
- **零停机评估**：不可行。新实例约 78 GB，与旧实例（60 GB）并存需要约 139 GB，卡上即使停掉 Teffic 也只有 36.5 GB 空闲；
  `DUPLEX_UPSTREAMS` 双上游切换后排空旧实例需要两个实例同时在线，单卡做不到。缩小的临时实例（例如 `--max-sessions 4`、不开
  batched-dit）仍要约 45 GB，也放不下。接近零停机的办法只有：低峰时段切换，切换前网关把新会话排队（`DUPLEX_QUEUE_TIMEOUT`
  需要大于约 6 分钟，否则排队的人会超时），或者用第二张卡先起新实例再切网关。

**未做 / 后续**

- 同卡全栈（Thinker + 批处理 dots）压测（需要停机窗口）。
- 批内逐位确定性：要让所有 GEMM 和 inductor kernel 与行数无关，需要按形状逐个补齐或固定 kernel，本轮只验证了原因。
- 每 patch 剩余约 7 ms 的逐回复小算子（声码器 LSTM 前端等）合批，可再提高路数。

### 8.2 dots 放进引擎进程，用低优先级 CUDA stream（解决同卡失速）

16 路全栈失败的原因是 H20 在进程之间按时间片平分 GPU。同一进程内的不同 stream 可以按优先级调度：
高优先级 stream 有待执行的 kernel 时，GPU 优先派发它的线程块，低优先级的工作只填空隙。

- 引擎线程：Thinker 和编码器的 graph 在高优先级 stream（`torch.cuda.Stream(priority=-1)` 或更高）上捕获和回放。
- talker 线程：同一进程内一个线程，跑现在 talker 进程的周期循环（`_pool_main` 的逻辑改成可在线程中运行，
  消息队列从 `mp.Queue` 换成 `queue.SimpleQueue`）；它的所有工作（含预热、cudagraph trees 的捕获）都在低优先级
  stream 上。cudagraph trees 按线程管理，dots 的编译和回放都必须在这个线程里。
- GIL：talker 线程的 Python 主机侧工作会和引擎线程抢 GIL。设置 `sys.setswitchinterval(0.001)`，talker 的每阶段
  都是 graph 回放，主机侧很轻。用 `/status` 的 `host_ms_p99` 和引擎主循环时间验证。
- 兜底：引擎检测到积压（任一会话超过 N 帧）时，暂停 talker 一个周期，先让 Thinker 追上。
- 验证：进程内争用基准（Thinker B=50 在高优先级 stream 上循环，talker 线程连续合成）应接近单独时的 23 ms；
  然后重跑 16 路全栈 10 分钟压测，目标输入延迟 p99 < 200 ms、帧 ≤ 80 ms。
- 显存：dots 约 13 GB 移进引擎进程，Thinker 进程变为约 35–60 GB（取决于 `--max-sessions` 和 `--max-slots`）。

两项可以分开做。8.2 决定同卡部署能不能上线；8.1 决定 dots 的卡数。

