# 可选 Qwen 字幕服务

此服务只将 16 kHz 单声道 PCM16 转为字幕，独立于 Duplex 模型、yield、工具调用与意图判断。不得用字幕或外部能量分段替代纯模型打断。默认不启动、不影响现有模型服务。

## 安装与启动

使用独立环境安装 `qwen-asr==0.0.6`（本次验证 transformers 4.57.6，torch 2.8.0+cu128）；不要升级现有推理环境的 transformers。下载官方 `Qwen/Qwen3-ASR-0.6B`，模型卡许可 Apache-2.0，保留模型卡并校验下载内容。模型不进入 Git。

```bash
python3 -m venv /opt/amphionlive-caption-env
/opt/amphionlive-caption-env/bin/pip install qwen-asr==0.0.6 transformers==4.57.6 torch==2.8.0
/opt/amphionlive-caption-env/bin/python -m model_serving.amphionlive1.caption_server \
  --model /models/Qwen3-ASR-0.6B --device cpu --threads 4 --port 8802
curl -f http://127.0.0.1:8802/healthz
```

从仓库根目录启动。暖机成功后才监听，`ready=true` 才可被网关选用；仅绑定 127.0.0.1，不向公网暴露。建议 systemd 设置 `Nice=10`、`CPUQuota=600%`、`MemoryMax=8G`。`--device` 只接受 `cpu` 或 `cuda:0`；如使用其他 GPU，请通过 `CUDA_VISIBLE_DEVICES` 映射，并单独核对空闲显存、避免占用正在服务的设备。

## 协议与容量

- `GET /healthz` 返回 `ready` 和 `model=qwen3-asr-0.6b`。
- `POST /transcribe`：请求正文为原始小端 PCM16，16 kHz 单声道，640–640000 字节、偶数长度；JSON 返回 text/model/elapsed_ms。
- 最多 4 个在途请求，模型串行推理以避免共享状态竞争。额外请求或排队超过 15 秒返回 429；推理异常返回 503。调用方应回退字幕，不阻断语音。
- 不持久化音频和转写，访问日志不输出用户文本。

CPU 是可复现试用配置，非低延迟容量承诺。2026-11-17 H20 CPU 4 线程，两条约 5 秒合成录音逐帧输入：Qwen 首字约 3.9–4.4 秒，最终字幕约 10.6–12.3 秒（从录音开始计）；原 Nemotron 首字约 0.33 秒。两条合成样本不能代表真实用户准确率。

## 验证与回退

```bash
python3 -m unittest model_serving.amphionlive1.test_caption_server
```

单测覆盖健康检查、输入边界、失败恢复、4 请求上限和推理串行。真实验证还需同录音准确率、首字/最终延迟与网关连接测试。关闭网关的 Qwen 配置或停止此独立服务可恢复默认字幕；不重启 Duplex 模型。网页/鉴权/网关接入属于企业版 AmphionLive 仓库，本仓库不包含企业凭据和配置。
