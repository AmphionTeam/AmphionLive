# H20 V4.1 单路 Thinker 纯解码基线（2026-11-17）

结论：当前 BF16 单路 CPU 反馈解码约89–92步/秒，尚未达到100步/秒。本次为性能定位，没有改动在线推理算法或推广新模型。

## 测量边界

- 源码：`4f9c3cd096ed1a817f94c57f241de92ca4cb60c1`；checkpoint-6000-v4.1，实际加载并合并LoRA的8,953,803,264参数模型，BF16。
- H20，torch2.8.0+cu128 / CUDA12.8；BatchedThinker max_rows=1、max_len=20480。模型实际分配20.28GiB、保留21.09GiB。
- 每组96步、3轮取中位数。固定设备输入的CUDA graph replay与真实CPU token回传的BatchedThinker.step分别计时。
- KV与循环状态为合成状态，不以EOS停止；结果是解码计算能力探针，不是自然文本有效token吞吐或质量证明。模型token与音频slot也不能直接等同。
- 不运行音频encoder、Talker、WebSocket或实时音频节拍。user=None，因此也不运行direct-audio yield readout；保留fusion、用户投影和图内文本/控制输出。不能用这些数值直接解释全部线上单帧耗时。

## 实测

|上下文槽位|扫描桶|CUDA graph毫秒/步|CPU反馈毫秒/步|CPU反馈步/秒|
|---:|---:|---:|---:|---:|
|128|2048|10.782|10.944|91.37|
|128（缩小桶）|256|10.686|10.855|92.12|
|512|2048|10.772|10.941|91.40|
|512（缩小桶）|1024|10.721|10.887|91.86|
|2048|4096|10.782|10.947|91.35|
|8192|16384|11.017|11.184|89.41|

128上下文基线需要减少约0.944ms/步，即延迟下降8.6%、吞吐提高9.4%，才能达到100步/秒。8192上下文需吞吐提高约11.8%。仅缩小扫描桶约节省0.096ms，CPU回传额外约0.16ms，均不足单独补齐差距；128到8192上下文的差距约0.24ms，也不是当前主要原因。

## GPU诊断与优化顺序

单独采集12步eager profiler，按Chrome trace中cat=kernel的实际CUDA kernel求和；每步2468个kernel、时长合计10.329ms。此值不替代CUDA graph墙钟时延，下面为kernel名称分类，不能冒充各模型层精确耗时。

|互斥kernel分类|毫秒/步|实际kernel时长占比|
|---|---:|---:|
|矩阵kernel|5.419|52.5%|
|其他逐元素与自定义kernel|2.360|22.8%|
|拷贝与dtype转换|1.500|14.5%|
|split-K合并|0.522|5.0%|
|归约与softmax|0.445|4.3%|
|卷积|0.083|0.8%|

最大单类矩阵kernel `nvjet_tst_64x8_64x16_2x1_v_bz_splitK_TNT` 为3.684ms/步。初版probe保留的record_function阶段GPU范围包含launch间隔与重叠，不可作为阶段计算百分比；后续脚本已改为仅汇总实际kernel，旧原始记录不覆盖。

优先顺序：

1. 单路投影/MLP/LM head矩阵kernel与split-K路径，测试适合batch=1的GEMV/融合实现。
2. 融合RMSNorm、门控、类型转换、线性attention周边小算子，减少中间tensor和kernel数量。已有CUDA graph只减少CPU调度，不会自动融合这些kernel。
3. 检查权重布局、dtype转换与缓存。BF16权重约17.9GB，但未测实际带宽计数器，暂不能断言为纯显存带宽瓶颈。
4. 扫描桶和host staging是后续小优化；量化另作为质量敏感实验，不作为已验证收益。

每项优化需在同一checkpoint/相同上下文与计时口径下A/B，核对逐步logit/token和原生yield，然后做完整语音、工具、打断与真实听感回归。当前没有已验证100+结果。

## 复现

只在有足够显存且已安全隔离的GPU运行；不要直接与满载服务叠加。本探针不提供生产排空/切流功能。

```bash
python model_serving/scripts/benchmark_thinker_decode.py \
  --config /path/to/model.yaml --checkpoint /path/to/checkpoint-6000-v4.1 \
  --output /path/to/decode.json

# 纯CPU重新汇总已有trace，不加载模型
python model_serving/scripts/benchmark_thinker_decode.py \
  --summarize-trace /path/to/decode.trace.json --profile-steps 12 \
  --output /path/to/kernel-summary.json
```

在线80ms音频slot受实时输入节拍约束，约12.5slot/s，不等于纯文本解码上限；tool_input不受同一音频到达节拍限制。提高解码能力的目的包括缩短工具生成耗时与提升并发余量，不是把语音强制加速到100slot/s。
