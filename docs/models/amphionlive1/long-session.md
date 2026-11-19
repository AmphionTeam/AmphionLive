# 长会话续接与用户语音转写

> 文中提到的 `tools/` 基准与检查脚本随基准一起在 EmiliaDuplex 中维护，不在本仓库；测量结果保留作参考。

分支 `feat/long-session`（基于 `feat/batched-engine`）。两件事：

1. **用户侧转写**：服务端把用户说的话转成文字，发 `user.text` 事件（客户端字幕、续接时的对话记录）。
2. **长会话续接**：Thinker 缓存（`--max-slots`，默认 16384 槽 ≈ 21 分钟）快满时，服务端在原 WebSocket 上
   把会话「续」到一个新的状态，发 `session.continued`，不断线。

两条服务路径都接上了：批处理引擎（`batched_server` / `batched_engine`，生产的未来路径）和单会话服务端
（`server`）。H20 实测只跑了批处理路径；单会话路径只有代码和 CPU 测试覆盖（见第 5 节）。

## 1. 协议新增（只增不改，旧客户端忽略未知类型）

```jsonc
// 用户的话：一行字幕由若干 delta 拼成，final 结束这一行并带整行文本
{"type": "user.text", "delta": "帮我看一下", "final": false}
{"type": "user.text", "delta": "这个函数", "final": false}
{"type": "user.text", "delta": "", "final": true, "text": "帮我看一下这个函数为什么会返回空列表"}

// 会话被原地续接（frame 继续递增；context_tokens 是读入的对话记录长度）
{"type": "session.continued", "reason": "context_limit", "frame": 897, "context_tokens": 258}

// 只在硬上限强制切换、而模型正在说话时出现：这一条回复被截断
{"type": "reply.done", "frame": 949, "reason": "context_limit", "text": "..."}
```

- 一行在 `--asr-final-ms`（默认 800 ms）内没有新词时结束；续接、会话结束时也会结束当前行。
  只识别出语言标签、没有文字的行不发任何事件。
- `final` 的 `text` 是整行文本（delta 拼接与它一致；极少数情况下 sentencepiece 解码不是前缀稳定的，
  此时 delta 会少发，以 `text` 为准）。
- 与 LiveCode 手机网页 `deployment/duplex-h20/web/client.js` 里已预留的形状一致
  （`user.text {delta, final, text?}`、`session.continued {reason}`）。
- 两个服务端的模块文档（`server.py`、`batched_server.py` 开头）已写入这些事件。

## 2. 用户侧转写（`amphionlive1/user_asr.py`）

用户编码器就是 `nemotron-3.5-asr-streaming-0.6b` 的编码器。这个 `.nemo` 里的完整模型是
`EncDecRNNTBPEModelWithPrompt`：编码器输出拼一个 128 维语言 one-hot（`auto` = 101），经 `prompt_kernel`
（1152→2048→1024）投影后接 RNNT（预测网络：嵌入 + 2 层 LSTM 640；joint：640 → 13088 类，blank 为最后一类）。
双工模型读的是 `prompt_kernel` **之前**的编码器帧，所以转写只需在已经算好的帧上再跑这个小头，编码器零额外开销。

- `RnntHead`：纯 torch 重写（one-hot 是常量，折进第一层偏置），权重从 `.nemo` 读。读 2.5 GB 的
  `model_weights.ckpt` 要 ~75 s，所以头的 80 MB 缓存到 `$XDG_CACHE_HOME/flexislm-serve/rnnt_head_*.pt`，之后 0.6 s。
- `UserTranscriber`：每个会话一行预测网络状态（池化），所有会话本轮新出的编码器帧一起贪心解码；每帧固定
  `max_symbols`=6 次迭代，用掩码代替提前退出，整个解码按（行数分桶 × 帧数）捕获 CUDA graph，每次调用只同步一次主机。
  贪心规则与 NeMo 相同（每帧写到 blank 为止），CPU 测试验证：批处理、任意分块、不同长度的流，与逐流逐帧的参考
  贪心逐 token 一致。
- 语言提示：`--asr-language`，默认 `auto`。

### 测量（H20，与生产和其他 dev 进程同卡，GPU 有争用）

耗时（`tools/eval_user_asr.py`，B 路各一个编码器 chunk = 2 帧 = 160 ms 音频，CUDA 同步后计时，50 次）：

| B | 1 | 8 | 32 | 64 |
| ---: | ---: | ---: | ---: | ---: |
| 每 chunk p50 / p99（ms） | 1.36 / 1.38 | 2.12 / 2.15 | 3.33 / 3.35 | 4.41 / 4.45 |

即每 80 ms 帧约 0.7 ms（1 路）到 2.2 ms（64 路，全部一起）。64 路时引擎每轮约 62 ms / 80 ms，
转写再加 ~4 ms；不需要时可 `--no-user-asr` 关掉。最早一版逐 token 同步主机的实现是 22 ms（B=1），已弃用。

准确率（macOS `say` 合成，每句前加 0.5 s 静音，模拟真实通话里说话前的静音；`docs/bench/long/result-graph.json`
是不加静音的版本）：

| 语言提示 | 中文 CER（6 句，4 种音色） | 英文 WER（6 句，5 种音色） |
| --- | ---: | ---: |
| `auto`（默认） | 19.8% | 9.9% |
| `zh-CN` | 18.2% | 100%（英文全无输出） |
| `en-US` | 100%+ | 10.1% |

- 标准音色（Tingting、Samantha）基本准确：「帮我看一下这个函数为什么会返回空列表」0%，
  「我叫王晓明（小明）…」4%；英文 4 句 0%。
- 误差集中在 macOS 的「趣味」音色（Flo、Reed、Sandy、Kathy）：句首一个分句常被吞掉
  （「请把测试跑一遍，」「今天天气不错，」），NeMo 自己的离线 `transcribe` 在同样的音频上也吞了同样的分句，
  所以是模型在 `[56, 1]`（80 ms 前瞻）下的表现，不是我们解码的问题。同音字错误（缩进→缩紧、制表符→治表服）常见。
- 句首没有静音时（音频第一个采样就是语音），偶尔整句丢失（en4）；真实通话不会这样。
- 合成语音不等于真人；真人中文、口音、中英混说没有测。

## 3. 续接方案选择

### (a) 引擎内压缩（淘汰旧 KV，保留系统提示词 + 最近窗口）——未采用

- 做法：8 个全注意力层的 KV 已经带 RoPE 旋转，把最近窗口的槽位搬到系统提示词后面，位置继续递增（相对距离不变），
  线性注意力层（24 层）的递归状态原样保留。
- 好处：没有转写误差，保留声学上下文，无需预填充。
- 风险（为什么不选）：
  1. 模型从未见过「全注意力层看不到中段、线性层却记着中段」这种状态，这是训练分布外的结构性改变，
     行为（轮次、何时开口、yield）可能悄悄变差而且难以察觉；
  2. 位置会超过双工微调时见过的会话长度（续接后几小时的通话位置可达数万），只能靠底座的长上下文外推；
  3. 需要改 `batched_thinker` 的 CUDA graph 输入（槽位与 RoPE 位置分离）和单会话 `GraphedThinker`，
     正好是批处理那条线正在改的文件。
  如果 (b) 的质量问题（第 4 节）解决不了，(a) 值得作为对照实验：只要在 `BatchedThinker` 里加每行位置偏移即可。

### (b) 服务端无缝重开——已实现（`amphionlive1/long_session.py`）

- 会话记录 `ConversationLog`：用户语音（转写的 final 行）、`input.text` 插入原文（打字 `[USER TEXT #n]`、
  后台 `<tool_response>`）、回复文本（`reply.done`）、工具调用原文；按开始的帧排序。
- 触发：槽位用到 `--continue-at`（默认 0.9）后，等安静点：没有回复在说、没有工具调用在写、没有插入待读、
  用户当前那一行字幕已结束，并且（模型已回答且用户静音 ≥ 6 帧，或用户静音 ≥ 40 帧）。
- 硬上限 `hard = max_len − min(600, max(16, (max_len − soft)/2))`（16384 时为 15784，留给一个工具调用写完）：
  到了就强制切换；正在说的回复以 `reply.done reason=context_limit` 结束；正在写的工具调用不切，写完再切。
- 切换（批处理引擎，在引擎线程两步之间）：该行 `reset_row`，从提示词快照恢复（同模式、同记忆的系统提示词），
  把对话记录按 `--prefill-chunk` 分块排进预填充队列；读完前该会话不步进，音频照常进编码器积压，读完后追帧。
  帧号、编码器、talker（音色）、回复编号都不变。发 `session.continued`。
- 单会话服务端：同样的策略；切换时 `GraphedThinker.reset()`、重跑系统提示词，对话记录作为下一帧前的插入。
- 对话记录格式 `--continue-format`：
  - `typed`（默认，见 4.1）：同 `turns`，但用户语音写成 `[USER TEXT #n]` 的 user 消息。
  - `turns`：系统提示词不变，记录按聊天消息读入（用户语音 → `user` 消息；插入按原 role 原文；
    回复和工具调用 → `assistant` 消息）。插入和回复是模型在本次通话里已经读过或写过的 token。
  - `system`：记录作为一段文字附在系统消息末尾。
- 预算：最新的记录优先，最多 `--continue-budget`（2000）token，且不超过 `0.4 × soft − 提示词长度`；单条截到 1200 字符。
- CPU 测试（`tests/test_long_session.py`）：续接后的行与「新会话读入同样的系统提示词和对话记录」逐步一致
  （隐状态、token、yield 概率）；未到阈值不切、回复中不切、硬上限强制切并截断回复、工具调用不截断。

## 4. H20 实测（2026-10-22，`--max-slots 1024`，qa 模式，1 个 talker，dev 端口 8779）

`tools/long_session_check.py`：`say` 合成的「礼貌用户」（回复结束 1.5 s 后说下一句）。先说两条事实
（名字和喜欢的颜色、项目名），再说闲聊直到续接，然后问「还记得我的名字和颜色吗」「项目叫什么」。
原始事件 `docs/bench/long/check-*.json`。

| 运行 | 切换 | 续接时延迟 | 续接后的问题 |
| --- | --- | --- | --- |
| 英文，turns，0.9 | 安静点，frame 897，921 → 282 槽（258 token 记录） | 积压 ≤ 1 帧，输入延迟 ≤ 40 ms | **答对**：「your name is Walter and your favorite color is green」「Your project is called Moonbeam.」 |
| 英文，turns，0.8 | 安静点，frame 795 | 积压 ≤ 1 帧 | **答对**（同上） |
| 中文，turns，0.9 | 强制（回复中），frame 949 | 积压 ≤ 1 帧 | **不回答**（两个问题都没开口） |
| 中文，turns，0.8 | 安静点，frame 795 | 积压 ≤ 1 帧 | **不回答** |
| 中文，system，0.9 | 强制 | 积压 ≤ 1 帧 | 开口回答的是记录里**上一个**被截断的问题，且是文字聊天风格（`\n\n` 开头、markdown 列表），不是语音风格 |
| 英文，system，0.9 | 强制 | 积压 ≤ 1 帧 | 续接后立刻开口又被打断（yield），之后不回答 |

结论：

- **机制可用**：不断线、不卡顿（切换前后积压 ≤ 1 帧、输入延迟 ≤ 52 ms，预填充 200–300 token 在一两轮内完成），
  帧号与事件连续，用户转写进入了记录。英文在安静点续接后，模型能用记录里的信息正确回答（2/2）。
- **质量没有过关**：中文续接后模型不开口（2/2），强制切换（截断回复）后的行为在两种格式下都不对（3/3）。
  `system` 格式出现了明显的「文字聊天模式」回复。样本很少（每格 1 次），但足以说明 (b) 在当前 checkpoint 上
  **还不能当作已验证的功能**。
- 推测（未验证）：模型训练时从没见过用户的话以文字消息出现（用户只以音频出现，文字只有 `[USER TEXT #n]`），
  一串文字 user/assistant 消息让它偏向文字对话的状态；中文更明显。截断回复的强制切换让记录以未回答的问题结尾，
  模型去回答它。

建议的下一步（需要 GPU 窗口，约 30 GB、30–40 分钟）：

1. 对照：续接时**不读记录**（只重开），看中文是否恢复开口，区分「重置本身」和「记录格式」的影响。
2. 用户语音换成训练里见过的形态：作为 `[USER TEXT #n]` 的 user 消息，或只保留回复与插入、
   把用户的话合并成一条 `Saved memories` 风格的摘要（delegation 的系统提示词本来就有这一块）。
3. 强制切换时不把被截断的回复和未回答的问题放在记录末尾（或给 talker 发 `finished` 让它说完再切）。
4. 再考虑方案 (a) 作为对照。
5. 用更大的 `--max-slots`（比如 4096）让硬上限前的余量接近生产（生产 600 槽 ≈ 48 s；本测试只有 52–102 槽，
   中文长回复几乎总是赶上强制切换）。

### 4.1 对照实验（2026-10-22 20:01–20:16，同样配置，中英文各 1 次；`docs/bench/long/window/`）

| 配置 | 中文：续接后问名字/颜色、项目 | 英文 |
| --- | --- | --- |
| `none`（只重开，不读记录） | 开口，回答「无法记住之前的对话」 | 开口，「I don't have access…」 |
| `typed`（用户语音按 `[USER TEXT #n]`） | **开口并用到记录**，但身份颠倒：「我叫王晓明，喜欢绿色。你正在做的支付服务叫什么名字？」 | 2/2 答对 |
| `turns`（原默认） | 不开口（累计 0/3） | 2/2 答对（累计 6/6） |
| 强制切换 + 截尾（`turns`，0.95） | 中文这次在安静点切换，切换后把上一条回复重说了一遍，之后不回答 | 强制切换后 2/2 答对（不截尾时 0/1） |
| `evict`（引擎内淘汰，窗口 327 槽 ≈ 26 s） | 照常对话，但窗口外的事实丢失：编造「我叫小Q，喜欢蓝色」 | 「I don't have access…」 |

- 单会话生产补丁（未续接，对照）：英文 2/2 答对；中文同样问题在**没有续接**时也答错了
  （「我叫小助手，最喜欢蓝色啦」「教育光支付服务」）。也就是说，这个 checkpoint 在中文语音里本来就常把
  「你还记得我叫什么」理解成问它自己——中文续接后的记忆问题有一部分不是续接造成的。
- 结论：
  1. 中文不开口的原因是**记录格式**，不是重置本身（`none` 会开口）；把用户语音写成训练里见过的
     `[USER TEXT #n]`（`typed`）后中文会开口并读到记录。默认格式改为 `typed`。
  2. 截尾修好了英文强制切换。
  3. 引擎内淘汰保持行为连续，但只记得最近窗口（线性注意力层没有保住窗口外的事实），不适合需要回忆的长通话。
  4. **下一轮要解决的问题：中文身份颠倒**（`typed` 下模型把记录里用户的话当成自己的：「我叫王晓明」）。
     候选做法：记录前加一句说明「以下是本次通话之前的部分，[USER TEXT] 是用户说的话」；用户行加说话人标注；
     或把事实性内容（名字、偏好）以 `Saved memories` 形式放进系统提示词。需要 GPU 窗口，今晚不做。
  5. 续接继续默认关闭；样本仍很小（每格 1 次），上线前需要更多中文样本，以及在问答前先确认基线
     （不续接）本身答得对的问题。

## 5. 覆盖情况

| 项 | 批处理引擎 | 单会话服务端 |
| --- | --- | --- |
| `user.text` | 实现，H20 实测（上表的字幕就是它发的） | 实现，H20 实测（生产补丁 `prod/user-asr`，中英文各一轮，转写器 2 s 就绪，无错误） |
| `session.continued` | 实现，H20 实测（第 4 节） | 实现（`SingleLongSession`），**未在 GPU 上跑过** |
| talker 子进程随父进程退出 | `TalkerPool`（已有空闲时检查父进程）+ 新增 Linux 父进程死亡信号 | `ProcessTalker` 原来**不会**随父进程退出（H20 上手动清理过一次）；本分支加了父进程死亡信号和空闲检查，CPU 上验证：父进程被 SIGKILL 后子进程 3 s 内退出。生产由 systemd 按 cgroup 清理，不受影响；`prod/user-asr` 补丁不含这项 |
| 录音（`--record-dir`） | 不支持（原本就不支持） | 事件会写进 events.jsonl；frames.jsonl 的 trace 跨续接继续 |

- 生产网关 `DUPLEX_MAX_SESSION_SECONDS` 默认 1200 s（20 分钟），会先于 21 分钟的缓存上限把通话断掉；
  要让续接生效，需要调高这个值（以及确认 `--max-slots`）。
- 本节实验时的参数：`--user-asr` 关，服务不加载 RNNT 转写头；`--continuation` **默认关**（鉴于第 4 节的质量结论；关闭时行为与之前一样：
  到上限时该会话以 error 结束）。当前服务默认开启编码器字幕，`--no-user-asr` 可关闭。实验或灰度续接时加 `--continuation`。

## 6. 文件

| 文件 | 内容 |
| --- | --- |
| `amphionlive1/user_asr.py` | RNNT 头、批处理流式贪心、字幕事件 |
| `amphionlive1/long_session.py` | 会话记录、上下文构建、切换策略、批处理钩子 `BatchedLongSessions`、单会话 `SingleLongSession`、命令行参数 |
| `amphionlive1/batched_engine.py` | 钩子 6 处（`self.long`：admit、编码后、插入、预填充前、关闭、`/status` 的 `long` 字段） |
| `amphionlive1/batched_server.py`、`server.py` | 参数与构建；协议文档 |
| `tests/test_user_asr.py`、`tests/test_long_session.py` | CPU 测试（`CUDA_VISIBLE_DEVICES= python -m unittest tests.test_user_asr tests.test_long_session tests.test_batched`，18 项） |
| `tools/eval_user_asr.py` | 转写准确率与耗时 |
| `tools/long_session_check.py` | 端到端长通话检查 |
| `docs/bench/long/` | 本文数字的原始记录 |

新参数（两个服务端相同）：`--user-asr/--no-user-asr`、`--asr-language auto`、`--asr-final-ms 800`、
`--continuation/--no-continuation`（默认关）、`--continue-at 0.9`、`--continue-format typed|turns|system|none`、`--continue-trim`、`--continue-method reopen|evict`、`--evict-window`、`--allow-long-overrides`（仅批处理，实验用）、`--continue-budget 2000`。
`/status` 新增 `long: {continued, user_asr_ms_p50, user_asr_ms_p99}`。

## 7. 生产补丁：只上用户转写（单会话服务端）

生产是单会话服务端（`current` → `releases/flexislm-499a2cb2/flexislm-serve`，与本仓库 `04c723a` 逐文件相同），
由 `service/service.py start` 经 `service/model_entry.py` 启动。补丁只含转写，不含续接：

- 分支 `prod/user-asr`（基于 `04c723a`，即生产现状；问答记忆版本不上线，部署以此分支为准）。`prod/user-asr-on-qa-memories` 仅作备用。
- 改动：新增 `amphionlive1/user_asr.py`，`server.py` 加 `UserCaptions`（包装会话编码器的 `push`，帧被读取前转写；
  转写异常只打日志，不影响通话）与参数 `--user-asr`（默认开）/`--asr-language`/`--asr-final-ms`。
  `engine.py`、`layout.py` 不动，所以叠在问答记忆那一版上不冲突。`service.py`、`model_entry.py` 不用改。
- 头部权重缓存 `/data2/livecode-duplex/cache/flexislm-serve/rnnt_head_*.pt` 已在 dev 中生成（与服务同一个 `XDG_CACHE_HOME`），
  启动只多约 2 s；缓存缺失时多约 75 s。显存多约 0.2 GB。

部署（需协调者同意，部署时以当时的 `current` 为底）：

1. `B=$(readlink -f /data2/livecode-duplex/current)`；新目录 `releases/<B 的名字>-userasr-<sha>/flexislm-serve`，
   `cp -a $B/.` 过去，再覆盖 `amphionlive1/server.py`、新增 `amphionlive1/user_asr.py`（取自与 B 同底的补丁分支；
   B 若不是 `04c723a` 或 `b88a697`，先把补丁 rebase 到 B 对应的提交，冲突只可能在 `server.py`）。
2. 新目录里 `python -m py_compile amphionlive1/*.py`，`CUDA_VISIBLE_DEVICES= python -m unittest tests.test_user_asr`。
3. `ln -sfn <新目录> /data2/livecode-duplex/current.new && mv -T current.new current`；`sudo systemctl restart livecode-duplex-model`；
   等 `service.py ready`。

验证：`smoke_protocol.py` 通过；用 `tools/long_session_check.py --continuations 0`（或手机网页）说一句中文、一句英文，
看到 `user.text` 的 delta 和 final；日志里有 `user transcriber ready`、没有 `user captions failed`；`stats` 的帧耗时与升级前相同（±1 ms）。

回滚：`current` 指回旧目录（旧目录不删不改），重启服务。若只想关转写而不换代码：给 `service.py` 的启动命令加
`--no-user-asr`（需要改 `service.py`，所以优先用切回旧目录）。
