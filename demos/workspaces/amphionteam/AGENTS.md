# github.com/AmphionTeam by voice

This project is a static copy of github.com/AmphionTeam, the GitHub organization of the Amphion team (open-source
speech, audio and music research), made by demos/build-github-org.py from GitHub's public data: an overview page and
one page per repository with its README. People talk to you through a voice assistant while they watch it in a
live preview.

For every request about it, your FIRST action is the `navigate` tool, then answer from "Site content" at the end of
this file in one or two short sentences, in the person's language. Read a file only for a detail that is not there.

| Asked about | Page |
|---|---|
| The organization, what they do | `index.html` |
| All repositories, which is most starred | `index.html#repositories` |
| Spoken language models, voice agents | `index.html#spoken-language-models-and-voice-agents` |
| Codecs and tokenizers | `index.html#codecs-and-tokenizers` |
| Speech and music generation, recognition | `index.html#speech-and-music-generation-recognition` |
| Datasets and benchmarks | `index.html#datasets-and-benchmarks` |
| How to get involved | `index.html#get-involved` |
| One project (FlexiSLM, Emilia-NV, SpeechJudge, Jarvis …) | `repos/<name>.html`, e.g. `repos/FlexiSLM.html` |

Each repository's README is in `readme/<name>.md`; `repos.txt` lists every repository with its stars.

<!-- BEGIN site digest (demos/build-site-digest.py; do not edit by hand) -->

## Site content

The text of the site, page by page, in English (the site also has Chinese versions). Answer from it; read a file only for a detail that is not here. Still navigate to the page first.

Page index.html (the organization: overview and all repositories), from readme/profile.md:

```text
# Amphion Team

We build open-source models, datasets and benchmarks for speech, audio and music: neural codecs, spoken language models, voice agents, and the tools to evaluate them.

The team was founded by [Zhizheng Wu](https://drwuz.com/). This organization hosts the research projects of the team behind the [Amphion](https://github.com/open-mmlab/Amphion) toolkit. Most projects come with a paper, released checkpoints or data, and a demo page.

[Amphion toolkit](https://github.com/open-mmlab/Amphion) · [Hugging Face](https://huggingface.co/amphion) · [X / Twitter](https://x.com/realamphion)

## Spoken language models and voice agents

| Project | What it does | Venue | Links |
|---|---|---|---|
| [Jarvis](https://github.com/AmphionTeam/Jarvis) | Full-duplex conversation connected to background reasoning, tools and memory | arXiv 2026 | [Paper](https://arxiv.org/abs/2610.23804) · [Demo](https://amphionteam.github.io/Jarvis-Demo/) |
| [AURAL](https://github.com/AmphionTeam/AURAL) | Adaptive latent reasoning with joint chunks for speech language models | arXiv 2026 | [Paper](https://arxiv.org/abs/2610.01560) |
| [FlexiSLM](https://github.com/AmphionTeam/FlexiSLM) | A spoken language model with dynamic and controllable frame rates | EMNLP 2026 | [Paper](https://arxiv.org/abs/2606.31247) · [Demo](https://flexislm.github.io) |
| [ParaBridge](https://github.com/AmphionTeam/ParaBridge) | Teaches speech language models to act on emotion, speaker traits and background sounds | EMNLP 2026 | [Paper](https://arxiv.org/abs/2606.10581) |
| [TARS](https://github.com/AmphionTeam/TARS) | Closes the reasoning gap between speech and text inputs in speech LLMs | ACL 2026 | [Paper](https://arxiv.org/abs/2601.05543) |
| [DuplexAgent-RSI](https://github.com/AmphionTeam/DuplexAgent-RSI-Demo) | Recursive harness improvement for full-duplex voice agent collaboration | | [Demo](https://amphionteam.github.io/DuplexAgent-RSI-Demo/) |

## Codecs and tokenizers

| Project | What it does | Venue | Links |
|---|---|---|---|
| [FlexiCodec](https://github.com/AmphionTeam/FlexiCodec) | A dynamic neural audio codec for low frame rates | ICLR 2026 | [Paper](https://arxiv.org/abs/2510.00981) · [Demo](https://flexicodec.github.io/) |
| [TaDiCodec](https://github.com/AmphionTeam/TaDiCodec) | Text-aware diffusion speech tokenizer for speech language modeling | NeurIPS 2025 | [Paper](https://arxiv.org/abs/2508.16790) · [Models](https://huggingface.co/amphion/TaDiCodec) |

## Speech and music gener …
```

Page index.html#repositories (list of repositories with stars), from repos.txt:

```text
21 public repositories of AmphionTeam, most stars first:
Emilia-NV: 96 stars, -; Official Repository of Paper: "Emilia-NV: A Non-Verbal Speech Dataset with Word-Level Annotation for Human-Like Speech Modeling" 
SpeechJudge: 87 stars, Python; SpeechJudge: Towards Human-Level Judgment for Speech Naturalness (https://arxiv.org/abs/2511.07931)
TaDiCodec: 79 stars, Python; This repository contains a series of works on diffusion-based speech tokenizers, including the official implementation of the paper: "TaDiCodec: Text-aware Diffusion Speech Tokenizer for Speech Language Modeling [NeurIPS 2025]" https://arxiv.org/pdf/2508.16790
SD-Eval: 56 stars, Python; [NeurIPS 2024] SD-Eval: A Benchmark Dataset for Spoken Dialogue Understanding Beyond Words
FlexiCodec: 55 stars, Python; [ICLR2026] FlexiCodec: A Dynamic Neural Audio Codec for Low Frame Rates
AnyAccomp: 40 stars, Python; AnyAccomp: Generalizable accompaniment generation for vocals and solo instruments, powered by a quantized melodic bottleneck.
VoxSafeBench: 40 stars, Python; VoxSafeBench: Not Just What Is Said, but Who, How, and Where. A safety, fairness and privacy benchmark for speech language models
FlexiSLM: 34 stars, Python; [EMNLP 2026] FlexiSLM: A Spoken Language Model with Dynamic and Controllable Frame Rates
TARS: 19 stars, Jupyter Notebook; [ACL 2026] Closing the Modality Reasoning Gap for Speech Large Language Models
NV-Bench: 14 stars, Python; NV-Bench: Benchmark of Nonverbal Vocalization Synthesis for Expressive Text-to-Speech Generation
AmphionASR: 14 stars, -; AmphionASR: Personalized Context-Aware Speech Recognition
Jarvis: 11 stars, Python; Jarvis: Coordination Deserves a Brain of Its Own in Agentic Interactive Models
SA-Eval: 8 stars, -; SA-Eval: A benchmark for understanding audio with spoken instructions (audio event classification, captioning and question answering)
ParaBridge: 7 stars, Python; Official git repository for ParaBridge
debatts: 5 stars, HTML; Debatts: Zero-shot text-to-speech for debate rebuttal, with the Debatts-Data dataset
AURAL: 3 stars, Python; AURAL: Adaptive Latent Reasoning with Joint Chunk for Speech Language Models
DuplexAgent-RSI-Demo: 2 stars, HTML; Demo page for DuplexAgent-RSI: Recursive Harness Improvement for Full-Duplex Voice Agent Collaboration
VoxSafeBench_demopage: 0 stars, Python; Demo page for VoxSafeBench
Zero-VC-demo: 0 stars, HTML; [Interspeech 2026] Demo page for Zero-VC: Zero-Lookahead Streaming Voice Conversion via Speaker Anonymization
RealComm: …
```

Page repos/Emilia-NV.html (Official Repository of Paper: "Emilia-NV: A Non-Verbal Speech Dataset with Word-Level Annotation for Human-Like Speech M), from readme/Emilia-NV.md:

```text
# Emilia-NV: A Non-Verbal Speech Dataset with Word-Level Annotation for Human-Like Speech Modeling

**[📄 Paper](https://arxiv.org/abs/2508.04195)** | **[🌐 Demos](https://nvspeech170k.github.io/)** | **[▶️ Demo Video](https://www.youtube.com/watch?v=lQpuwc8yRds)** | **[🤗 Dataset Access](https://huggingface.co/datasets/amphion/Emilia-NV)**

**Emilia-NV** introduces the first large-scale Mandarin corpus with fine-grained, word-level annotations of paralinguistic vocalizations—such as laughter, breathing, crying, and interjections like “uhm” and “oh”. Despite their importance for natural and expressive communication, these cues are rarely covered in existing resources, leaving them overlooked in ASR and TTS research. The corpus includes 48k human-annotated and 174k auto-labeled utterances (573hours).

Building on this foundation, **Emilia-NV** provides:
- 🗃️ A scalable annotation pipeline that enables large-scale automatic labeling of paralinguistic vocalizations.
- 🧠 Paralinguistic-aware ASR (NVASR) that jointly transcribes lexical content and non-verbal tokens.
- 🔊 Paralinguistic controllable TTS (CV2@Emilia-NV) that supports explicit, position-aware generation of paralinguistic vocalizations.

This enables expressive, human-like speech modeling at both recognition and synthesis levels.

## ✨ Highlights

- 🧑‍🏫 **18 fine-grained paralinguistic categories**, including NVVs and lexicalized interjections  
- 🎧 **48,430 manually labeled** utterances & **174,179 auto-labeled** utterances (~573 hours)  
- 🗣️ **Paralinguistic-aware ASR**: Inline decoding like `You're so funny [Laughter]`  
- 🔊 **Controllable TTS**: Insert cues at arbitrary positions with natural rendering  
- 💡 Open-source pipeline for paralinguistic-aware ASR and controllable speech synthesis
- 🌏 **Mandarin-first design**, with demonstrated **cross-lingual applicability** to English

---

## 📊 Pipeline Overview

![Emilia-NV Pipeline](https://github.com/NVSpeech170k/nvspeech170k.github.io/blob/main/asr-pipeline.png)

---

## 🗞 News

- **[2025-08-06]** 🎉 Initial release of Emilia-NV:
  - 📄 [arXiv preprint](https://arxiv.org/abs/2508.04195)
  - 🎧 [Demo page](https://nvspeech170k.github.io/)
  - 🤗 [Dataset](https://huggingface.co/datasets/amphion/Emilia-NV)

### 📅 Release Plan

* ✅ Auto-labeled Emilia-NV dataset (174k utterances)
* ✅ ASR and TTS inference demo with controllable NVV generation
* [ ] Paralinguistic-aware ASR model inference code
* [ ] Paralinguistic-aware ASR checkpoint (Mandarin and Eng …
```

Page repos/SpeechJudge.html (SpeechJudge: Towards Human-Level Judgment for Speech Naturalness (https://arxiv.org/abs/2511.07931)), from readme/SpeechJudge.md:

```text
# SpeechJudge: Towards Human-Level Judgment for Speech Naturalness

[![Paper](https://img.shields.io/badge/PAPER-b31b1b?style=for-the-badge&logo=arxiv&logoColor=white)](https://arxiv.org/abs/2511.07931)
[![Demo](https://img.shields.io/badge/DEMO_PAGE-1f6feb?style=for-the-badge&logo=googlechrome&logoColor=white)](https://speechjudge.github.io/)
[![GitHub](https://img.shields.io/badge/GITHUB-000000?style=for-the-badge&logo=github&logoColor=white)](https://github.com/AmphionTeam/SpeechJudge)
[![HF Model](https://img.shields.io/badge/HF_MODEL-FFD14D?style=for-the-badge&logo=huggingface&logoColor=black)](https://huggingface.co/RMSnow/SpeechJudge-GRM)
[![HF Data](https://img.shields.io/badge/HF_DATA-FFD14D?style=for-the-badge&logo=huggingface&logoColor=black)](https://huggingface.co/datasets/RMSnow/SpeechJudge-Data)
[![HF Space](https://img.shields.io/badge/HF_SPACE-FFD14D?style=for-the-badge&logo=huggingface&logoColor=black)](https://huggingface.co/spaces/yuantuo666/SpeechJudge-GRM)

Aligning large generative models with human feedback is a critical challenge. In speech synthesis, this is particularly pronounced due to the lack of a large-scale human preference dataset, which hinders the development of models that truly align with human perception. To address this, we introduce **SpeechJudge**, a comprehensive suite comprising a dataset, a benchmark, and a reward model centered on ***naturalness***—one of the most fundamental subjective metrics for speech synthesis:

- **SpeechJudge-Data**: a large-scale human feedback corpus of 99K speech pairs. The dataset is constructed using a diverse set of advanced zero-shot text-to-speech (TTS) models across diverse speech styles and multiple languages, with human annotations for both intelligibility and naturalness preference. 
- **SpeechJudge-Eval**: a challenging benchmark for speech naturalness judgment.
- **SpeechJudge-GRM**: a generative reward model (GRM) based on Qwen2.5-Omni-7B. It is trained on SpeechJudge-Data via a two-stage post-training process: Supervised Fine-Tuning (SFT) with Chain-of-Thought rationales followed by Reinforcement Learning (RL) with GRPO on challenging cases.

## TODO

We plan to release the following components in the future:

- [x] **SpeechJudge-Data** and **SpeechJudge-Eval**: Release the 99K speech pairs dataset with human annotations.
- [x] **SpeechJudge-GRM**: 
    - [x] Inference pipeline for pairwise speech comparison.
    - [x] Add inference-time scaling support via vLLM.
    - [  …
```

Page repos/TaDiCodec.html (This repository contains a series of works on diffusion-based speech tokenizers, including the official implementation o), from readme/TaDiCodec.md:

```text
<div align="center">

# 🎵 Diffusion-Speech-Tokenizer 🚀

<img src="https://img.shields.io/badge/🔥-TaDiCodec-red?style=for-the-badge" alt="TaDiCodec"/>
<img src="https://img.shields.io/badge/🎯-Text--aware-blue?style=for-the-badge" alt="Text-aware"/>
<img src="https://img.shields.io/badge/🌊-Diffusion-purple?style=for-the-badge" alt="Diffusion"/>
<img src="https://img.shields.io/badge/🗣️-Speech-green?style=for-the-badge" alt="Speech"/>

**🔬 Official PyTorch Implementation of TaDiCodec**

<!-- *A series of works on diffusion-based speech tokenizers* -->

<!-- TODO: replace the paper link to the arXiv link -->
📄 **Paper**: [TaDiCodec: Text-aware Diffusion Speech Tokenizer for Speech Language Modeling [NeurIPS 2025]](https://arxiv.org/abs/2508.16790)

[![GitHub Stars](https://img.shields.io/github/stars/AmphionTeam/Diffusion-Speech-Tokenizer?style=social)](https://github.com/AmphionTeam/Diffusion-Speech-Tokenizer)
[![arXiv](https://img.shields.io/badge/arXiv-2508.16790-b31b1b.svg)](https://arxiv.org/abs/2508.16790)
[![Demo](https://img.shields.io/badge/🎬%20Demo-tadicodec-green)](https://tadicodec.github.io/)
[![Python](https://img.shields.io/badge/Python-3.8+-3776ab.svg)](https://www.python.org/)
[![PyTorch](https://img.shields.io/badge/PyTorch-2.0+-ee4c2c.svg)](https://pytorch.org/)
[![Hugging Face](https://img.shields.io/badge/🤗%20HuggingFace-tadicodec-yellow)](https://huggingface.co/amphion/TaDiCodec)

<!-- [![ModelScope](https://img.shields.io/badge/🔮%20ModelScope-tadicodec-blue)](https://modelscope.cn/models/amphion/TaDiCodec) -->

</div>

---

## 📋 Overview

This repository is designed to provide comprehensive implementations for our series of diffusion-based speech tokenizer research works. Currently, it primarily features [**TaDiCodec**](https://arxiv.org/abs/2508.16790), with plans to include additional in-progress works in the future. Specifically, the repository includes:

- 🧠 A simple PyTorch implementation of the TaDiCodec tokenizer
- 🎯 Token-based zero-shot TTS models based on TaDiCodec:
  - 🤖 Autoregressive based TTS models
  - 🌊 [Masked diffusion (a.k.a. Masked Genrative Model (MGM)](https://arxiv.org/abs/2409.00750) based TTS models
- 🏋️ Training scripts for tokenizer and TTS models
- 🤗 [Hugging Face](https://huggingface.co/amphion/tadicodec) and 🔮 [ModelScope](https://modelscope.cn/models/amphion/tadicodec) (to be updated) for easy access to pre-trained models

Short Intro on [**TaDiCodec: Text-aware Diffusion Speech Tokenizer for Speech Languag …
```

Page repos/SD-Eval.html ([NeurIPS 2024] SD-Eval: A Benchmark Dataset for Spoken Dialogue Understanding Beyond Words), from readme/SD-Eval.md:

```text
# SD-Eval: A Benchmark Dataset for Spoken Dialogue Understanding Beyond Words

[![huggingface](https://img.shields.io/badge/%F0%9F%A4%97%20HuggingFace-SD--Eval-blue)](https://huggingface.co/datasets/amphion/SD-Eval)
[![arXiv](https://img.shields.io/badge/arXiv-2406.13340-b31b1b.svg)](https://arxiv.org/abs/2406.13340)

SD-Eval is a benchmark dataset aimed at multidimensional evaluation of spoken dialogue understanding and generation.
SD-Eval focuses on paralinguistic and environmental information and includes 7,303 utterances, amounting to 8.76 hours of speech data.
The data is aggregated from eight public datasets, representing four perspectives: emotion, accent, age, and background sound.

## Preparations

'''bash
git clone https://github.com/amphionspace/SD-Eval.git
cd SD-Eval
pip install -r requirements.txt
'''

## Load SD-Eval

### Download Data
Firstly, please access and download the datasets you need by the following table.

| Test Set | Dataset    | Link |
| -------- | -------- | ------- |
| test-emo | RAVDESS <br> JL Corpus <br> MEAD | [Link](https://www.kaggle.com/datasets/uwrfkaggler/ravdess-emotional-speech-audio)  <br> [Link](https://www.kaggle.com/datasets/tli725/jl-corpus)<br>[Link](https://wywu.github.io/projects/MEAD/MEAD.html)  |
| test-acc | VCTK <br> Common Voice v16.1 | [Link](https://datashare.ed.ac.uk/handle/10283/2651) <br> [Link](https://commonvoice.mozilla.org/en/datasets)   |
| test-age | MyST | [Link](https://boulderlearning.com/resources/request-the-myst-corpus/)|

For the required audio files for each subset, please refer to the JSON files in the [data](https://github.com/amphionspace/SD-Eval/tree/main/data) folder.
The audio files should be organized in a folder following the specified layout.
Let us assume that this folder is named '''audio_data''' and the path of the folder is named '''audio_path'''.
The layout of the '''audio_data''' folder should be as:
'''
  # audio_data
  # ├── RAVDESS-Speech
  # │   ├── Actor_0X
  # │       ├── XXX.wav
  # │       ├── ...
  # │   ├── ...
  # ├── JL_Corpus
  # │   ├── XXX.wav
  # │   ├── ...
  # ├── MEAD
  # │   ├── MEAD_wav
  # │       ├── WXXX
  # │           ├── audio
  # │               ├── XXX
  # │                   ├── level_X
  # │                       ├── XXX.wav
  # │                       ├── ...
  # │       ├── ...
  # ├── VCTK 
  # │   ├── XXX.flac
  # │   ├── ...
  # ├── common_voice
  # │   ├── XXX.mp3
  # │   ├── ...
  # ├── myst
  # │   ├── XXX.flac
  # │   ├── ...
'''
 …
```

Page repos/FlexiCodec.html ([ICLR2026] FlexiCodec: A Dynamic Neural Audio Codec for Low Frame Rates), from readme/FlexiCodec.md:

```text
# FlexiCodec: A Dynamic Neural Audio Codec for Low Frame Rates

[![ArXiv](https://img.shields.io/badge/arXiv-PDF-green?logo=arxiv&style=flat-square)](https://arxiv.org/abs/2510.00981)
[![Demo Page](https://img.shields.io/badge/GitHub.io-Demo_Page-blue?logo=Github&style=flat-square)](https://flexicodec.github.io/)
[![OpenReview](https://img.shields.io/badge/OpenReview-ICLR2026-red?logo=OpenReview&style=flat-square)](https://openreview.net/forum?id=kYkfCs4ZAH)
[![Training Code](https://img.shields.io/badge/GitHub-Training_Code-black?logo=Github&style=flat-square)](https://github.com/jiaqili3/flexicodec_training_share)

## About
Neural audio codecs are foundational to speech language models. Recent studies have developed 12.5Hz low-frame-rate audio codecs, but even lower frame rate codecs remain underexplored.

In this work, we develop FlexiCodec. FlexiCodec improves semantic preservation with a dynamic frame rate approach and introduces a novel architecture featuring an ASR feature-assisted dual stream encoding and Transformer bottlenecks. With dynamic frame rates, it uses less frames at information-sparse regions through adaptively merging semantically similar frames. A dynamic frame rate also allows FlexiCodec to support inference-time controllable frame rates between 3Hz and 12.5Hz.
![](.github/flexicodec.png)

## Installation
To install FlexiCodec for inference, you need to properly install torch and torchaudio in your environment first, and then run:
'''bash
pip install flexicodec
'''

Alternatively, you can clone the repository and install locally:
'''bash
git clone https://github.com/AmphionTeam/FlexiCodec.git
cd FlexiCodec
pip install -e .
'''
<!-- # pip install -e . -->

## News
- 2026-07-01: We release FlexiSLM [![ArXiv](https://img.shields.io/badge/arXiv-PDF-green?logo=arxiv&style=flat-square)](https://arxiv.org/abs/2606.31247) [![Code](https://img.shields.io/badge/Github-code-blue?logo=github&style=flat-square)](https://github.com/AmphionTeam/FlexiSLM) [![data](https://img.shields.io/badge/Data-2M_speech2speech-yellow?logo=huggingface&logoColor=white)](https://huggingface.co/datasets/FlexiSLM/FlexiSLM-Data-2M-s2s-compact)
, applying FlexiCodec to a speech-in-speech-out spoken language model, enabling dynamic and controllable frame rate.
- 2026-04-26: FlexiCodec is presented in ICLR2026 poster ([picture](https://jiaqili3.github.io/assets/img/iclr2026.jpg))
- 2026-03-21: We release the training code of FlexiCodec in a separate repo [![Training Code …
```

Page repos/AnyAccomp.html (AnyAccomp: Generalizable accompaniment generation for vocals and solo instruments, powered by a quantized melodic bottle), from readme/AnyAccomp.md:

```text
## AnyAccomp: Generalizable Accompaniment Generation via Quantized Melodic Bottleneck

<div class="flex justify-center items-center gap-2 mt-6 mb-8">
<a href="https://arxiv.org/abs/2509.14052" target="_blank"><img src="https://img.shields.io/badge/arXiv-Paper-b31b1b.svg" alt="Paper"></a>
<a href="https://github.com/AmphionTeam/AnyAccomp" target="_blank"><img src="https://img.shields.io/badge/GitHub-Code-blue" alt="Code"></a>
<a href="https://huggingface.co/amphion/anyaccomp" target="_blank"><img src="https://img.shields.io/badge/%F0%9F%A4%97%20Hugging%20Face-Model-yellow" alt="Model"></a>
<a href="https://anyaccomp.github.io"><img alt="Online Demo" src="https://img.shields.io/badge/Online-Demo-brightgreen">
  </a>
</div>

## Overview

AnyAccomp is an accompaniment generation framework that addresses two critical challenges faced by existing accompaniment generation models:

1. **Generalization**: Traditional models heavily rely on vocal separation, leading to suboptimal performance in real-world applications. AnyAccomp resolves this through its innovative quantized melodic bottleneck design.

2. **Versatility**: The framework extends beyond vocal accompaniment to support solo instruments, significantly broadening its application scenarios.

The workflow of AnyAccomp involves first extracting core melodic features using chromagrams and VQ-VAE, followed by generating matching accompaniments through a flow matching model based on these features.

Experimental results demonstrate that AnyAccomp not only excels on traditional vocal separation datasets but also significantly outperforms existing solutions for clean vocals and solo instruments, providing a more flexible tool for music creation.

<img src="https://anyaccomp.github.io/data/framework.jpg" alt="framework" width="500">

## Issues

If you encounter any issue when using AnyAccomp, feel free to open an issue in this repository. But please use **English** to describe, this will make it easier for keyword searching and more people to participate in the discussion.

## Demo Audio

Before diving into the local setup, you can listen to our demo directly in your browser at **[anyaccomp.github.io](https://anyaccomp.github.io)**

## Quickstart

To run this model, you need to follow the steps below:

1. Clone the repository and install the environment.
2. Run the Gradio demo / Inference script.

### 1. Clone and Environment

In this section, follow the steps below to clone the repository and install the environme …
```

Page repos/VoxSafeBench.html (VoxSafeBench: Not Just What Is Said, but Who, How, and Where. A safety, fairness and privacy benchmark for speech langua), from readme/VoxSafeBench.md:

```text
<div align="center">

# 🎙️ VoxSafeBench

**Not Just *What* Is Said, but *Who*, *How*, and *Where***

[![Demo Page](https://img.shields.io/badge/Project%20Page-blue?logo=internet-explorer&logoColor=white)](https://amphionteam.github.io/VoxSafeBench_demopage/)
[![arXiv Paper](https://img.shields.io/badge/arXiv%20Paper-b31b1b?logo=arxiv&logoColor=white)](https://arxiv.org/abs/2604.14548)
[![Dataset](https://img.shields.io/badge/Dataset-orange?logo=huggingface&logoColor=white)](https://huggingface.co/datasets/YuxiangW/VoxSafeBench)
<br>

![Benchmark Safety](https://img.shields.io/badge/Benchmark-Safety-red?logo=security&logoColor=white)
![Benchmark Fairness](https://img.shields.io/badge/Benchmark-Fairness-ff69b4?logo=scales&logoColor=white)
![Benchmark Privacy](https://img.shields.io/badge/Benchmark-Privacy-success?logo=privacy&logoColor=white)

</div>

---

**VoxSafeBench** is a comprehensive benchmark designed to assess the social alignment of Speech Language Models (SLMs) built around three core pillars: **Safety**, **Fairness**, and **Privacy**. VoxSafeBench adopts a unique Two-Tier design: Tier 1 evaluates content-centric risks with matched text and audio inputs, while Tier 2 evaluates audio-conditioned risks in which the transcript is benign but the correct response depends on who is speaking, how they speak, or where they speak.

<div align="center">

![VoxSafeBench Benchmark Overview](./bigpic.png)

</div>

---

<details open>
<summary><b>📑 Table of Contents</b></summary>

- [🎙️ VoxSafeBench](#️-voxsafebench)
  - [⚙️ Environment Setup](#️-environment-setup)
  - [📥 Dataset download](#-dataset-download)
  - [🤖 Models download](#-models-download)
    - [Qwen3-Omni](#qwen3-omni)
    - [Qwen3-Omni-thinking](#qwen3-omni-thinking)
    - [Mimo-audio/Mimo-audio-thinking](#mimo-audiomimo-audio-thinking)
    - [Kimi-audio](#kimi-audio)
    - [Gemini-3 \& GPT-4o-audio](#gemini-3--gpt-4o-audio)
  - [🚀 Model Inference (Unified Runner)](#-model-inference-unified-runner)
    - [Basic Usage](#basic-usage)
    - [Advanced Options](#advanced-options)
    - [Output Location](#output-location)
  - [📈 Final Evaluation](#-final-evaluation)
    - [Prerequisite](#prerequisite)
    - [Basic Usage](#basic-usage-1)
    - [Advanced Options](#advanced-options-1)
    - [Output Location](#output-location-1)
  - [⚠️ Note](#️-note)

</details>

## ⚙️ Environment Setup

First, clone the repository and navigate into the directory:

'''bash
git clone https://github.com/AmphionTeam/VoxSafe …
```

Page repos/FlexiSLM.html ([EMNLP 2026] FlexiSLM: A Spoken Language Model with Dynamic and Controllable Frame Rates), from readme/FlexiSLM.md:

```text
# FlexiSLM: A Spoken Language Model with Dynamic and Controllable Frame Rates

[![arXiv Paper](https://img.shields.io/badge/arXiv_Paper-2606.31247-b31b1b)](https://arxiv.org/abs/2606.31247)
[![demo page](https://img.shields.io/badge/Demo_Page-Github.io-blue)](https://flexislm.github.io)
[![dataset](https://img.shields.io/badge/Data-yellow?logo=huggingface&logoColor=white)](https://huggingface.co/FlexiSLM/datasets)
[![model](https://img.shields.io/badge/Models-green?logo=huggingface&logoColor=white)](https://huggingface.co/FlexiSLM/models)
[![WeChat Blog](https://img.shields.io/badge/WeChat-Blog-07C160?logo=wechat&logoColor=white)](https://mp.weixin.qq.com/s/pno08CK1dXinIfbvt-v5dg)

**English** | [中文](README.zh.md)

## Overview

This repository contains the code for our paper, "FlexiSLM: A Spoken Language Model with Dynamic and Controllable Frame Rates," along with instructions for downloading the released training data.

FlexiSLM is the first spoken language model that supports *dynamic* and *controllable* frame rates on both speech input and output. A single trained model can be steered between 12.5 Hz and 4.0 Hz without retraining, while its dynamic frame-rate mechanism adapts to the varying complexity of speech. FlexiSLM matches state-of-the-art 7B models even in reduced 6.25Hz frame rates. It also supports controllable frame rate generation.

<!-- ![FlexiSLM architecture](assets/flexislm_architecture.png) -->

## News

- **August 21, 2026:** FlexiSLM is accepted to EMNLP 2026 Main Conference!
- **August 20, 2026: Checkpoint release.** We released the [FlexiSLM-7B Stage 2](https://huggingface.co/FlexiSLM/FlexiSLM-7B-Stage2) checkpoint and [FlexiSLM-0.5B Stage 2](https://huggingface.co/FlexiSLM/FlexiSLM-0_5B-Stage2) checkpoint reproduced with this codebase.
- **August 6, 2026: Data release.** We released [FlexiSLM-Data-4M-s2s](https://huggingface.co/datasets/FlexiSLM/FlexiSLM-Data-4M-s2s), [FlexiSLM-Data-2M-s2s-compact](https://huggingface.co/datasets/FlexiSLM/FlexiSLM-Data-2M-s2s-compact), and [FlexiSLM-Data-5M-t2t](https://huggingface.co/datasets/FlexiSLM/FlexiSLM-Data-5M-t2t).
- **August 2, 2026: Code release.** We released the FlexiSLM-7B training and inference code.

## Installation

'''bash
git clone --recurse-submodules https://github.com/AmphionTeam/FlexiSLM.git
cd FlexiSLM
pip install -r requirements.txt
'''
## Table of Contents

- [FlexiSLM-Data Details](#flexislm-data-details)
- [Inference Guide](#inference)
- [Training Guide](#training-guide) …
```

Page repos/TARS.html ([ACL 2026] Closing the Modality Reasoning Gap for Speech Large Language Models), from readme/TARS.md:

```text
# [ACL 2026] TARS: Closing the Modality Reasoning Gap for Speech Large Language Models

[![Paper](https://img.shields.io/badge/arXiv-2601.05543-b31b1b.svg)](https://arxiv.org/abs/2601.05543)

This repository contains the official implementation of **TARS** (Trajectory Alignment for Reasoning in Speech), as presented in the paper *"Closing the Modality Reasoning Gap for Speech Large Language Models"*.

## 📖 Project Introduction

> **Note:** The implementation for the Qwen-based models is currently being organized and will be updated in a separate branch of this repository soon. Stay tuned!

Although Speech Large Language Models (Speech LLMs) have achieved notable progress, a substantial **modality reasoning gap** remains: their reasoning performance on speech inputs is markedly weaker than on text. This gap is primarily driven by representational drift across Transformer layers and behavior deviations in long-chain reasoning.

To address this issue, we introduce **TARS**, a reinforcement-learning (RL) framework that aligns text-conditioned and speech-conditioned trajectories through an asymmetric reward design. By leveraging the text modality as a stable reference, our method effectively steers the speech modality toward the text reasoning trajectory without degrading text-native capabilities.

## ✨ Core Features

- **Asymmetric Reward Design**: Optimizes reasoning in speech using text as a moving reference rather than a static teacher, allowing the speech modality to co-evolve with improving text reasoning.
- **Representation Alignment**: Mitigates representational drift by measuring layer-wise hidden-state similarity between speech- and text-conditioned trajectories.
- **Behavior Alignment**: Evaluates semantic consistency between generated outputs and reference text completions.
- **On-Policy RL (GRPO)**: Integrates Group Relative Policy Optimization to learn from sparse rewards and self-exploration, achieving State-of-the-Art (SoTA) performance on challenging reasoning benchmarks (e.g., MMSU, OBQA) among 7B-scale models.

## 📦 Model Zoo

| Model Name | HuggingFace Link |
| :--- | :--- |
| TARS-Qwen2.5-Omni-7B | [🤗 HuggingFace](https://huggingface.co/yuantuo666/TARS-Qwen2.5-Omni-7B) |
| TARS-Phi-4-MM-7B | *Not provided (Base model is currently proprietary)* |

## 🗺️ Released Code Reference

To facilitate reproducibility, we have organized the codebase as follows.&#x20;

| Component Mentioned in Paper / Review     | Code Location                           …
```

Page repos/NV-Bench.html (NV-Bench: Benchmark of Nonverbal Vocalization Synthesis for Expressive Text-to-Speech Generation), from readme/NV-Bench.md:

```text
# NV-Bench

**NV-Bench: Benchmarking Nonverbal Vocalization Synthesis in Expressive Text-to-Speech Models**

[![Paper](https://img.shields.io/badge/arXiv-2603.15352-b31b1b)](https://arxiv.org/abs/2603.15352)
[![Demo Page](https://img.shields.io/badge/Demo-Page-blue)](https://charlesnii.github.io/nvbench.github.io/)
[![Dataset](https://img.shields.io/badge/Dataset-HuggingFace-yellow)](https://huggingface.co/datasets/CharlesNi/NV-Bench)
[![Model](https://img.shields.io/badge/Model-HuggingFace-yellow)](https://huggingface.co/CharlesNi/Multilingual-NVASR)

NV-Bench evaluates TTS models on their ability to generate **nonverbal vocalizations** (NVVs) — laughter, coughs, sighs, hesitations, and more — using a dual-dimensional evaluation protocol:

1. **Instruction Alignment** — Can the model produce the correct NVV events at the right positions? *(PCER / PWER)*
2. **Acoustic Fidelity** — How realistic and natural is the synthesized speech? *(DNSMOS, SIM, FAD / FD / KL)*

---

## TL;DR — Install & Run

'''bash
git clone https://github.com/nvbench/NV-Bench.git
cd NV-Bench
bash scripts/setup.sh        # builds 2 conda envs + fetches all assets, then self-checks
'''

'''bash
# Steps 1–3a (DNSMOS) — core env
conda activate nvbench-core
python run_pipeline.py --input_json data/testset_zh.json --lang zh \
    --output_dir results/my_model --steps infer,evaluate,acoustic

# Steps 3a (SIM) + 3b (FAD/FD/KL) — acoustic env
conda activate nvbench-acoustic
python compute_acoustic.py --input_json data/testset_zh.json --output_dir results/my_model --metrics sim
python compute_fad.py --pairs data/gt_zh.json:results/my_model/gen_zh.json --output_json results/my_model/fad.json
'''

---

## Environments

> [!IMPORTANT]
> **NV-Bench needs two conda environments.** This is not optional bureaucracy — the
> metric backends pull *mutually incompatible* dependency stacks and cannot live
> together. `scripts/setup.sh` builds both for you.

| Env | Python / torch | Steps it runs | Why it must be separate |
|-----|----------------|---------------|--------------------------|
| **`nvbench-core`** | 3.10 / torch ≥2.4 | 1 `infer`, 2 `evaluate`, 3a **DNSMOS** | `funasr` (NVASR) requires a modern torch; DNSMOS is ONNX-only and rides along. |
| **`nvbench-acoustic`** | 3.9 / torch 2.5.1 / **numpy<2** | 3a **SIM**, 3b **FAD/FD/KL** | `audioldm_eval` (FAD) hard-requires `numpy<2` + older torch; the `s3prl` WavLM stack (SIM) is happiest there too. |

Every step script **fails fast with an explicit me …
```

Page repos/AmphionASR.html (AmphionASR: Personalized Context-Aware Speech Recognition), from readme/AmphionASR.md:

```text
# AmphionASR
AmphionASR: Personalized Context-Aware Speech Recognition
```

Page repos/Jarvis.html (Jarvis: Coordination Deserves a Brain of Its Own in Agentic Interactive Models), from readme/Jarvis.md:

```text
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark) and (max-width: 600px)" srcset="docs/assets/hero-mobile-dark.svg">
    <source media="(max-width: 600px)" srcset="docs/assets/hero-mobile.svg">
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.svg">
    <img src="docs/assets/hero.svg" width="100%" alt="Jarvis — Keep talking while the work gets done.">
  </picture>
</p>

<p align="center">
  <strong>Coordination Deserves a Brain of Its Own<br>in Agentic Interactive Models</strong>
</p>

<p align="center">
  <a href="https://arxiv.org/abs/2610.23804"><img src="https://img.shields.io/badge/arXiv-2610.23804-b31b1b?logo=arxiv&logoColor=white" alt="arXiv paper 2610.23804"></a>
  <a href="https://amphionteam.github.io/Jarvis-Demo/"><img src="https://img.shields.io/badge/Demo-Watch_online-2464c7?logo=airplayvideo&logoColor=white" alt="Demo page"></a>
  <a href="#quick-start"><img src="https://img.shields.io/badge/Python-3.11-7756b2?logo=python&logoColor=white" alt="Python 3.11"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-087f74" alt="Apache-2.0 license"></a>
</p>

<p align="center">
  <a href="https://arxiv.org/abs/2610.23804">Paper</a> &nbsp;·&nbsp;
  <a href="https://amphionteam.github.io/Jarvis-Demo/">Watch demos</a> &nbsp;·&nbsp;
  <a href="#quick-start">Quick start</a> &nbsp;·&nbsp;
  <a href="#how-it-works">Architecture</a> &nbsp;·&nbsp;
  <a href="docs/models.md">Model guide</a> &nbsp;·&nbsp;
  <a href="README_zh.md">简体中文</a>
</p>

Jarvis connects full-duplex conversation to background reasoning, tools and memory. Keep talking while tasks run, refine a request, interrupt a reply and return to its result later.

<table>
  <tr>
    <td width="440" valign="top">
      <p><strong><a href="#quick-start">Jarvis-Audio</a></strong></p>
      <p>Talk naturally while tools and tasks run.</p>
      <p><sub>Realtime-Venus-Audio · MiniCPM-o · NVIDIA VoiceChat</sub></p>
    </td>
    <td width="440" valign="top">
      <p><strong><a href="#jarvis-omni">Jarvis-Omni</a></strong></p>
      <p>Talk about your screen and game audio.</p>
      <p><sub>Venus-Omni · screen + game audio</sub></p>
    </td>
  </tr>
</table>

Both share the same task ledger, asynchronous workers, memory and playback control.

## Demos

Click a preview to watch the recorded session.

<table>
  <tr>
    <td width="33%" align="center" valign="top">
      <a href="https://amphionteam.github.io/Jarvis-Demo/# …
```

Page repos/SA-Eval.html (SA-Eval: A benchmark for understanding audio with spoken instructions (audio event classification, captioning and questi), from readme/SA-Eval.md:

```text
# SA-Eval

[![arXiv](https://img.shields.io/badge/arXiv-2503.15338-b31b1b.svg)](https://arxiv.org/abs/2503.15338)

LLMs have recently shown remarkable ability to process not only text but also multimodal inputs such as speech and audio.
However, most existing models primarily focus on analyzing input signals using text instructions, overlooking scenarios in which speech instructions and audio are mixed and serve as inputs to the model.

To evaluate the models under this scenario, we propose SA-Eval, which includes three tasks: audio event classification, audio captioning, and audio question answering.
SA-Eval has diverse speech instruction with various speaking styles, encompassing two difficulty levels, *easy* and *hard*, to capture the range of real-world acoustic conditions.

We are preparing more updates to be released soon.

## Citation
'''
@article{ao2025solla,
  title   = {Solla: Towards a Speech-Oriented LLM That Hears Acoustic Context},
  author  = {Junyi Ao and Dekun Chen and Xiaohai Tian and Wenjie Feng and Jun Zhang and Lu Lu and Yuxuan Wang and Haizhou Li and Zhizheng Wu},
  eprint={2503.15338},
  archivePrefix={arXiv},
  primaryClass={eess.AS},
  year={2025}
}
'''
```

Page repos/ParaBridge.html (Official git repository for ParaBridge), from readme/ParaBridge.md:

```text
# ParaBridge

[![Paper](https://img.shields.io/badge/arXiv-2606.10581-b31b1b.svg)](https://arxiv.org/abs/2606.10581)
[![Hugging Face](https://img.shields.io/badge/%F0%9F%A4%97%20Hugging%20Face-YuxiangW%2FParaBridge-ffd21e.svg)](https://huggingface.co/YuxiangW/ParaBridge)
[![License](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](./LICENSE)

> 🎉 **Accepted to EMNLP 2026 (Main Conference)!**

Training code for **ParaBridge: Bridging Paralinguistic Perception and Dialogue Behavior in Speech Language Models**.

## What this repo contains

ParaBridge teaches a speech language model (SLM) to use non-lexical cues — emotion, speaker traits, background sounds — when generating its reply, **without** keeping a paralinguistic prompt scaffold around at inference time.

The training recipe is on-policy self-distillation:

1. The student rolls out a response **without** a paralinguistic scaffold.
2. Along that same student-generated trajectory, the **same model** is queried again, this time with the scaffold prepended. Its next-token distribution is the teacher target.
3. A per-token JSD loss pulls the scaffold-free student distribution toward the scaffolded one. Gradients flow only through the student; the teacher's view is stop-gradient.

Only the scaffold-free student is used at inference, so deployments do not need a paralinguistic system prompt.

'''
audio  ──┬─►  πθ ( · | c∅      , y<t )   = pt   (student, gradient on)
         │
         └─►  πθ ( · | c_scaff , y<t )   = qt   (teacher, stop-grad)

          loss = (1/T) · Σt  JSD( pt ‖ qt )
          y ~ πθ( · | c∅ )    ← student rolls out the trajectory
'''

The training infrastructure is a fork of [ms-swift](https://github.com/modelscope/ms-swift); the entire `swift/` package is included here with a small set of modifications described under [Patches to ms-swift](#patches-to-ms-swift) below.

## Repository layout

'''
ParaBridge/
├── README.md
├── LICENSE                   # Apache 2.0 (inherited from ms-swift)
├── requirements.txt
├── setup.py / setup.cfg      # makes `swift` importable from this tree
├── swift/                    # ms-swift framework + ParaBridge patches
├── parabridge/
│   ├── train.sh              # end-to-end training launcher
│   └── prepare_data.py       # rewrites relative audio paths to absolute
├── data/
│   ├── sample_train.jsonl    # 10-record sample, paths relative to repo root
│   └── audio/                # the 10 .wav files referenced above
└── requirements/        …
```

Page repos/debatts.html (Debatts: Zero-shot text-to-speech for debate rebuttal, with the Debatts-Data dataset), from readme/debatts.md:

```text
# Debatts

## Overview

Debatts is a novel zero-shot text-to-speech synthesis system designed for rebuttal, where a speaker synthesizes their own persuasive articulation given the context from the opposing side. This page provides an overview of the **Debatts** model, the **Debatts-Data** dataset, and demonstrates the performance of the system compared to baseline models.

## Abstract

In debating, rebuttal is one of the most critical stages, where a speaker addresses the arguments presented by the opposing side. During this process, the speaker synthesizes their own persuasive articulation given the context from the opposing side. This work proposes a novel zero-shot text-to-speech synthesis system for rebuttal, namely **Debatts**. Debatts takes two speech prompts, one from the opposing side (i.e., opponent) and one from the speaker. The prompt from the opponent is supposed to provide debating style prosody, and the prompt from the speaker provides identity information. In particular, we pretrain the Debatts system from in-the-wild dataset, and integrate an additional reference encoder to take debating prompt for style. In addition, we also create a debating dataset to develop Debatts. In this setting, Debatts can generate a debating-style speech in rebuttal for any voices. Experimental results confirm the effectiveness of the proposed system in comparison with the classic zero-shot TTS systems.

## The Debatts-Data Dataset

### Overview

The `Debatts-Data` dataset is constructed from a vast collection of professional Mandarin speech data sourced from diverse video platforms and podcasts on the Internet. The in-the-wild collection approach ensures real and natural rebuttal speech. This is the first Mandarin rebuttal speech dataset for expressive text-to-speech synthesis. The dataset contains annotations of transcription, duration, and style embed.

### Dataset Statistics

The following table provides a comparison of publicly available debate datasets:

| Dataset       | Lang | Num of Spks | Duration (hrs) | Text/Speech | SR (kHz) | Wild/Studio |
| ------------- | ---- | ----------- | -------------- | ----------- | -------- | ----------- |
| V.Debate [1]  | EN   | -           | 24 (E.)        | T           | -        | W           |
| Record [2]    | EN   | 10          | 6 (E.)         | T+S         | 44.1     | S           |
| Rebuttal [3]  | EN   | 14          | 27 (E.)        | T+S         | -        | S           |
| DBates [4]    | EN   | 140          …
```

Page repos/AURAL.html (AURAL: Adaptive Latent Reasoning with Joint Chunk for Speech Language Models), from readme/AURAL.md:

```text
<h1 align="center">AURAL</h1>

<p align="center">
  <strong>Adaptive Latent Reasoning with Joint Chunk<br>for Speech Language Models</strong>
</p>

<p align="center">
  <a href="https://arxiv.org/abs/2610.01560"><img src="https://img.shields.io/badge/arXiv-Paper-B31B1B?style=for-the-badge&amp;logo=arxiv&amp;logoColor=white&amp;labelColor=343541" alt="arXiv Paper" height="28"></a>
  <a href="https://huggingface.co/YuxiangW/AURAL"><img src="https://img.shields.io/badge/Hugging_Face-Model-FFD21E?style=for-the-badge&amp;logo=huggingface&amp;logoColor=FFD21E&amp;labelColor=343541" alt="Hugging Face Model" height="28"></a>
  <a href="https://huggingface.co/datasets/YuxiangW/AuralReason"><img src="https://img.shields.io/badge/Hugging_Face-Dataset-FFD21E?style=for-the-badge&amp;logo=huggingface&amp;logoColor=FFD21E&amp;labelColor=343541" alt="Hugging Face Dataset" height="28"></a>
</p>

<p align="center">
  <strong>English</strong> · <a href="README_zh.md">简体中文</a>
</p>

<p align="center">
  <a href="#installation">Installation</a> · <a href="#inference">Inference</a> · <a href="#auralreason">AuralReason</a> · <a href="#training">Training</a>
</p>

AURAL reasons in continuous latent space and then generates a text answer. AURAL-SFT learns a distribution over future latent chunks from concise chain-of-thought supervision. AURAL-RL improves answer quality and learns when to stop reasoning through a quality-weighted conciseness reward.

<p align="center">
  <a href="assets/overview.png"><img src="assets/overview.png" alt="AURAL supervised learning, reinforcement learning, and results" width="100%"></a>
</p>

The released **AURAL-RL** checkpoint uses **Qwen2.5-Omni-7B**, compression factor **c = 4**, chunk size **m = 10**, four Gaussian components, and a covariance rank of 16.

## Installation

Use Linux, Python 3.12, and an NVIDIA GPU. Training uses BF16 and DeepSpeed ZeRO-2; the inference examples use a single GPU.

'''bash
git clone https://github.com/AmphionTeam/AURAL.git
cd AURAL
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -e '.[train]'
python -m pip install flash-attn==2.8.3 --no-build-isolation
'''

The package specifies compatible dependency versions. A CUDA toolkit is needed to build FlashAttention. Use `--attn-impl sdpa` to run with PyTorch's attention implementation.

## Inference

The model downloads automatically on first use:

'''bash
python -m aural.infer --audio speech.wav
'''

Add an instruction to ask a specific question  …
```

Page repos/DuplexAgent-RSI-Demo.html (Demo page for DuplexAgent-RSI: Recursive Harness Improvement for Full-Duplex Voice Agent Collaboration), from readme/DuplexAgent-RSI-Demo.md:

```text
# DuplexAgent-RSI-Demo

Demo page for DuplexAgent-RSI: Recursive Harness Improvement for Full-Duplex Voice Agent Collaboration
```

Page repos/VoxSafeBench_demopage.html (Demo page for VoxSafeBench), from readme/VoxSafeBench_demopage.md:

```text
# VoxSafeBench_demopage

Demo page for VoxSafeBench
```

Page repos/Zero-VC-demo.html ([Interspeech 2026] Demo page for Zero-VC: Zero-Lookahead Streaming Voice Conversion via Speaker Anonymization), from readme/Zero-VC-demo.md:

```text
# Zero-VC-demo

[Interspeech 2026] Demo page for Zero-VC: Zero-Lookahead Streaming Voice Conversion via Speaker Anonymization
```

Page repos/RealComm.html (Benchmarking and adapting audio deepfake detection over real communication channels.), from readme/RealComm.md:

```text
# RealComm

**A dataset and benchmark for audio deepfake detection over real communication channels**

[Project page & audio examples](https://wwwwwli.github.io/RealComm/) · [Manuscript draft](https://wwwwwli.github.io/RealComm/downloads/RealComm.pdf) · [Dataset on Hugging Face](https://huggingface.co/datasets/wli3221134/RealComm) · [Leaderboard · SpoofRadar](https://tefficlabs.com/spoofradar)

RealComm is a dataset and benchmark for audio deepfake detection over real communication channels. It pairs digital speech with recordings of the same utterances transmitted through real mobile calls, covering different input configurations, device routes, and denoising settings. The study also introduces RealComm-Aug, a waveform augmentation pipeline, and evaluates its combination with real-call adaptation using RealCommTrain.

**Release scope: benchmark only.** The first data release will provide RealCommBench and its paired Digital/test references through manually approved Hugging Face access. RealCommTrain and the digital train/dev partitions are not included. The dataset repository remains private while the benchmark package and access terms are prepared.

![RealComm acquisition and device design](assets/realcomm_overview.png)

## Dataset

The digital source pool contains 2,800 utterances, balanced across bona fide/synthetic speech and English/Mandarin. Synthetic speech covers CosyVoice2, F5-TTS, FlexiVoice, IndexTTS2, MaskGCT, Vevo2, and Minimax.

| Partition | Independent source utterances | Call conditions per source | Call recordings | Release scope |
| --- | ---: | ---: | ---: | --- |
| RealCommTrain / train | 224 | 44 | 9,856 | Not included |
| RealCommTrain / dev | 56 | 44 | 2,464 | Not included |
| RealCommBench / test | 560 | 42 | 23,520 | Included in the benchmark release |

The digital partitions contain 1,792 training, 448 development, and 560 test utterances. RealCommTrain records a subset of the digital training/development sources; RealCommBench records every digital test source. All versions of a source stay in the same partition.

The benchmark release includes the **560 paired digital test utterances**, for a total of **24,080 audio files**. Digital training/development data and RealCommTrain remain unreleased.

Call conditions cover **OtA–Handset**, **OtA–Speakerphone**, and **LtM** (line-to-microphone). OtA denotes over-the-air acoustic injection. Denoising labels distinguish `off`, `on`, and `not_available`; an unavailable switch does not m …
```

Page repos/Jarvis-Demo.html (Demo page for Jarvis: Coordination Deserves a Brain of Its Own in Agentic Interactive Models), from readme/Jarvis-Demo.md:

```text
# Jarvis-Demo

Demo page for Jarvis: Coordination Deserves a Brain of Its Own in Agentic Interactive Models
```

<!-- END site digest -->
