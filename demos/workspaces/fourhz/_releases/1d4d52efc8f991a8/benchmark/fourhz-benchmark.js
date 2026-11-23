/* Published research snapshot; the chart data is bundled and does not call an API. */
(() => {
  'use strict';
  if (customElements.get('fourhz-benchmark')) return;
  const currentScriptURL = document.currentScript && document.currentScript.src;
  const stylesheetURL = new URL('fourhz-benchmark.css', currentScriptURL || document.baseURI).href;
  const BENCHMARK_DATA = {"compiled":"2026-11-09","score_snapshot":"FourHz Deepfake report v2, 2026-08-14; selected Speech-DF-Arena entries","mapping_assumption":"FourHz Deepfake is the evaluated research checkpoint. Equivalence to any production FourHz API release is not established by this comparison.","models":[{"id":"fourhzDeepfake","brand":"FourHz Deepfake","name":"FourHz Deepfake","short":"FourHz Deepfake","date":"2026-08-14","date_type":"Report v2 published","params":590,"acc":98.546,"avg_acc":98.759,"eer":1.454,"avg_eer":1.236,"acc_ds":[98.682,99.761,97.961,99.738,98.595,99.006,99.251,92.969,99.162,99.645,98.163,99.973,99.995,99.721],"eer_ds":[1.321,0.242,2.038,0.262,1.405,0.972,0.748,7.031,0.837,0.356,1.836,0,0,0.251],"source":"report"},{"id":"modulate","brand":"Modulate","name":"VELMA-2-Synthetic-Voice","short":"VELMA-2","date":"2026-03-11","date_type":"Arena date added","params":316,"acc":98.414,"avg_acc":98.897,"eer":1.586,"avg_eer":1.104,"acc_ds":[98.726,99.702,98.67,99.667,99.616,99.89,98.463,94.94,98.825,98.958,98.257,99.973,99.73,99.139],"eer_ds":[1.271,0.299,1.33,0.331,0.384,0.133,1.538,5.059,1.174,1.041,1.742,0,0.265,0.888],"source":"arena"},{"id":"resemble","brand":"Resemble AI","name":"Detect-3B-Omni","short":"Detect-3B-Omni","date":"2025-10-14","date_type":"Arena date added","params":3000,"acc":97.901,"avg_acc":97.43,"eer":2.099,"avg_eer":2.57,"acc_ds":[98.656,97.469,96.984,99.421,99.547,97.637,97.312,90.043,98.453,96.611,92.641,99.947,99.995,98.835],"eer_ds":[1.347,2.531,3.017,0.579,0.453,2.341,2.689,9.958,1.549,3.39,7.36,0.1,0,1.139],"source":"arena"},{"id":"hiya","brand":"Hiya","name":"Authenticity-Verification-Multi-v1","short":"Multi-v1","date":"2026-02-13","date_type":"Arena date added","params":1000,"acc":97.68,"avg_acc":97.88,"eer":2.324,"avg_eer":2.113,"acc_ds":[99.33,99.7,98.99,98.68,99.21,99.8,94.27,87.9,98.81,98.02,96,99.95,99.99,99.54],"eer_ds":[0.667,0.301,1.006,1.318,0.787,0,5.733,12.099,1.188,1.976,4.006,0.017,0.003,0.481],"source":"arena"},{"id":"whispeak","brand":"Whispeak","name":"Whispeak","short":"Public Arena entry","date":"2025-08-20","date_type":"Arena date added","params":98.9,"acc":91.953,"avg_acc":96.947,"eer":8.06,"avg_eer":3.049,"acc_ds":[98.729,99.604,96.42,96.766,90.075,99.006,99.144,88.057,97.689,97.381,94.994,99.973,99.946,99.443],"eer_ds":[1.268,0.394,3.578,3.235,9.924,1.016,0.856,11.942,2.31,2.618,5.007,0,0.044,0.533],"source":"arena"}],"datasets":[{"id":"itw","name":"In-the-Wild","alias":"ITW","group":"wild","focus":"Real and fake audio collected online","desc":"Authentic and manipulated recordings collected from public social and video platforms. Tests how detection transfers beyond controlled synthesis datasets.","scope":"Online audio, not a dedicated telephone-call evaluation.","source":"itw"},{"id":"asv19","name":"ASVspoof 2019 LA","alias":"ASV2019 / 19","group":"generation","focus":"Text-to-speech and voice-conversion attacks","desc":"Logical-access evaluation of synthetic and converted speech, including attacks not used in the original challenge training partition. Arena uses the LA evaluation subset, not the PA replay task.","scope":"No telephone or mobile codec is applied in this dataset.","source":"asv19"},{"id":"asv21la","name":"ASVspoof 2021 LA","alias":"ASV2021LA / 21-LA","group":"telephony","focus":"Telephone / VoIP channels and codecs","desc":"Real, text-to-speech and voice-converted utterances transmitted through telephony and VoIP networks. Evaluates robustness to encoding and channel effects.","scope":"Call-channel evidence. Not an end-to-end live-call or natural customer-dialogue test.","source":"asv21la"},{"id":"asv21df","name":"ASVspoof 2021 DF","alias":"ASV2021DF / 21-DF","group":"compression","focus":"Compressed synthetic and converted speech","desc":"Deepfake detection on real and generated utterances with compression effects. The task evaluates authenticity without a speaker-verification requirement.","scope":"Compression evidence; not interchangeable with the LA telephone track.","source":"asv21df"},{"id":"asv5","name":"ASVspoof 5 · evaluation","alias":"ASV2024-Eval / 24-E","group":"challenge","focus":"Crowdsourced speech and adversarial attacks","desc":"Speech from diverse recording conditions with multiple synthesis, conversion and adversarial attacks. Listed as ASV2024-Eval in Arena.","scope":"A challenge evaluation, not a separately reported live-call test.","source":"asv5"},{"id":"for","name":"Fake-or-Real","alias":"FoR · normalized subset","group":"generation","focus":"Human speech versus synthetic speech","desc":"A collection of human and computer-generated utterances. The Arena toolkit points to the normalized version, which standardizes audio properties and balances the source data.","scope":"Do not substitute the separate re-recorded FoR variant for this protocol.","source":"for"},{"id":"codec","name":"CodecFake","alias":"CF · version 1","group":"generation","focus":"Neural-codec resynthesis","desc":"Speech reconstructed through neural audio codecs, designed to assess detection of codec-based generation. Arena explicitly specifies version 1.","scope":"Neural generation codecs, not telephone transmission codecs.","source":"codec"},{"id":"add22t1","name":"ADD 2022 · Track 1","alias":"22-T1 · low-quality audio","group":"challenge","focus":"Noise and low-quality recordings","desc":"Real and fully fake utterances under real-world noise and degraded recording conditions. This is the low-quality audio track.","scope":"Not the partial-fake Track 2, and not a dedicated telephone evaluation.","source":"add22t1"},{"id":"add22t3","name":"ADD 2022 · Track 3","alias":"22-T3 · Track 3.2","group":"challenge","focus":"Audio Fake Game detection","desc":"The detection side of the Audio Fake Game, which evaluates genuine and generated speech from competing synthesis systems. Arena uses the official Track 3.2 evaluation selection.","scope":"Generation-versus-detection challenge data, not a call corpus. Follow the Arena protocol for the exact selection.","source":"add22t3"},{"id":"add23r1","name":"ADD 2023 · Round 1","alias":"23-R1 · Track 1.2","group":"challenge","focus":"Audio Fake Game · first evaluation round","desc":"Round 1 of the Audio Fake Game detection track. This entry evaluates utterance-level authenticity, not the challenge's separate manipulation-localization task.","scope":"Do not infer timestamp-level edit detection from this binary score.","source":"add23r1"},{"id":"add23r2","name":"ADD 2023 · Round 2","alias":"23-R2 · Track 1.2","group":"challenge","focus":"Audio Fake Game · second evaluation round","desc":"Round 2 of the Audio Fake Game detection track, providing an additional challenge attack distribution. Scores are kept separate from Round 1.","scope":"Not a separate claim of performance on real customer calls.","source":"add23r2"},{"id":"dfadd","name":"DFADD","alias":"Diffusion / flow-matching","group":"generation","focus":"Diffusion and flow-matching speech generation","desc":"Synthetic utterances generated by diffusion and flow-matching text-to-speech systems. Tests a distinct family of generation mechanisms.","scope":"Use the Arena protocol selection; dataset releases and labels may change.","source":"dfadd"},{"id":"lsv","name":"LibriSeVoc","alias":"LSV","group":"generation","focus":"Neural-vocoder reconstruction artifacts","desc":"LibriTTS-derived speech reconstructed with six neural vocoders. Designed to expose artifacts introduced during waveform generation.","scope":"A vocoder-focused evaluation, not a telephone or all-TTS benchmark.","source":"lsv"},{"id":"sonar","name":"SONAR","alias":"Arena archived subset","group":"generation","focus":"Speech from multiple AI generation systems","desc":"A synthetic-audio detection benchmark spanning multiple generation systems. Arena uses an older archived subset rather than automatically following the latest SONAR release.","scope":"These scores apply to the archived Arena subset only.","source":"sonar"}],"sources":{"report":{"title":"FourHz Deepfake technical report · v2, Tables 3 & 6","url":"https://arxiv.org/html/2607.28351v2","note":"Published report, v2 dated 14 August 2026. FourHz Deepfake results are author-reported; comparison rows match the selected public Arena entries."},"arena":{"title":"Speech-DF-Arena · public leaderboard","url":"https://huggingface.co/spaces/Speech-Arena-2025/Speech-DF-Arena","note":"Competitor system names, date-added fields and public scores. A historical comparison, not a ranking of every current commercial release."},"metrics":{"title":"Speech-DF-Arena · official metric implementation","url":"https://github.com/Speech-Arena/speech_df_arena/blob/main/utils/metrics.py","note":"Accuracy and F1 are computed at the EER-derived threshold. Pooled scores use one threshold over the combined evaluation pool."},"protocol":{"title":"Speech-DF-Arena · datasets and protocol files","url":"https://github.com/Speech-Arena/speech_df_arena","note":"Reproduction instructions, dataset selection and protocol files. CodecFake v1 and the archived SONAR subset must not be silently replaced."},"itw":{"title":"In-the-Wild · dataset authors","url":"https://deepfake-total.com/in_the_wild"},"asv19":{"title":"ASVspoof 2019 · official dataset record","url":"https://zenodo.org/records/6906306"},"asv21la":{"title":"ASVspoof 2021 LA · official dataset record","url":"https://zenodo.org/records/4837263"},"asv21df":{"title":"ASVspoof 2021 DF · official dataset record","url":"https://zenodo.org/records/4835108"},"asv5":{"title":"ASVspoof 5 · official dataset record","url":"https://zenodo.org/records/14498691"},"for":{"title":"Fake-or-Real · York University dataset page","url":"https://bil.eecs.yorku.ca/datasets/"},"codec":{"title":"CodecFake v1 · official test-set record","url":"https://zenodo.org/records/11169781"},"add22t1":{"title":"ADD 2022 Track 1 · official evaluation set","url":"https://zenodo.org/records/10843991"},"add22t3":{"title":"ADD 2022 Track 3.2, Round 2 · official evaluation set","url":"https://zenodo.org/records/12188055"},"add23r1":{"title":"ADD 2023 Track 1.2, Round 1 · official evaluation set","url":"https://zenodo.org/records/12175884"},"add23r2":{"title":"ADD 2023 Track 1.2, Round 2 · official evaluation set","url":"https://zenodo.org/records/12176326"},"dfadd":{"title":"DFADD · official project","url":"https://github.com/isjwdu/DFADD"},"lsv":{"title":"LibriSeVoc · official dataset record","url":"https://zenodo.org/records/15127251"},"sonar":{"title":"SONAR · original benchmark paper","url":"https://arxiv.org/abs/2410.04324"}}};

  const COPY = {
    en: {
      eyebrow: 'PUBLIC RESEARCH BENCHMARK', title: 'Audio Deepfake Detection Benchmark',
      description: 'Compare 5 audio deepfake detection systems across 14 public datasets.',
      scoreLabel: 'Pooled accuracy across 14 datasets', badge: 'AUTHOR-REPORTED',
      scoreEyebrow: 'FourHz Deepfake', details: 'Explore results', research: 'Read the research',
      caveat: "At the benchmark's EER operating point. Research checkpoint, report v2 · August 2026. Production 4Hz API equivalence is not established.",
      performance: 'Detection performance', publicBenchmark: 'PUBLIC BENCHMARK', systems: '5 systems',
      metricGroup: 'Comparison metric', accuracy: 'Accuracy', eer: 'EER', selectLabel: 'Evaluation dataset',
      pooled: 'All 14 datasets · pooled', higher: 'Higher is better', lower: 'Lower is better',
      equalError: 'Equal error rate', author: 'Author-reported', publicEntry: 'Public Arena entry',
      reportLink: 'Technical report', arenaLink: 'Arena entry', reportDate: 'Report v2 published',
      arenaDate: 'Arena date added', sourcePrimary: 'FourHz Deepfake', sourceOthers: 'Others',
      thresholdAcc: 'Accuracy measured at the EER-derived threshold.',
      thresholdEer: 'EER is measured where false acceptance and false rejection rates meet.',
      thresholdDataset: 'Dataset-specific threshold.', thresholdPooled: 'One threshold across the combined evaluation pool.',
      scope: ['Speech-DF-Arena protocol', '14 evaluation datasets', '5 published model versions', 'Documented scoring protocol'],
      showSource: 'Show source', showing: 'Showing',
      previewEyebrow: 'Third-party benchmarks', previewChartTitle: 'Audio deepfake detection',
      previewTitle: 'Industry-leading accuracy.',
      previewScope: 'Pooled accuracy across 14 public datasets',
      previewEerLabel: 'EER (Equal Error Rate)',
      previewScaleAcc: '90–100% scale', previewScaleEer: '0–10% scale',
      previewOpen: 'View full benchmark', previewSource: 'Sources',
      matrixTitle: 'Results across all 14 datasets', matrixDataset: 'Dataset and condition',
      matrixScrollHint: 'Scroll horizontally to compare all five systems →', datasetSourceHeading: 'Dataset source',
      matrixNoteAcc: 'Accuracy (%) at each dataset\'s EER-derived threshold. The pooled row uses one threshold across the combined evaluation pool.',
      matrixNoteEer: 'Equal error rate (%) for each dataset. The pooled row uses one threshold across the combined evaluation pool.',
      modelSnapshot: 'Research checkpoint · report v2', versionUnknown: 'Public Arena entry · version unspecified',
      downloadResults: 'Download results CSV',
      datasetsTitle: 'Datasets and conditions',
      datasetsIntro: 'The set includes telephone and VoIP channels, compressed audio, noise and low-quality recordings, and several synthesis methods. These are dataset tests, not an end-to-end live-call evaluation.',
      datasetSource: 'Open dataset source',
      methodTitle: 'Method and sources', snapshotTitle: 'Evaluation snapshot',
      snapshotText: 'FourHz Deepfake is the author-reported research checkpoint from technical report v2 (14 August 2026). The four comparison rows are selected historical Speech-DF-Arena entries, not every current commercial release. Equivalence to the production 4Hz API has not been established.',
      scoringTitle: 'Scoring', scoringText: 'Accuracy is computed at the threshold derived from equal error rate (EER). The pooled result combines scores from all 14 datasets and uses one threshold; individual dataset results use their own thresholds. Lower EER is better.',
      accessTitle: 'Data access', accessText: 'Use the Arena protocol to reproduce the exact dataset selections. CodecFake is version 1 and the linked record is part 1 of 2; SONAR uses an archived Arena subset, while its linked source is the original paper.',
      reportSource: 'FourHz Deepfake technical report v2', arenaSource: 'Speech-DF-Arena public entries',
      metricsSource: 'Scoring implementation', protocolSource: 'Dataset protocols and access'
    },
    zh: {
      eyebrow: '公开研究评测', title: '音频深度伪造检测评测',
      description: '对比 5 个音频深度伪造检测系统在 14 个公开数据集上的表现。',
      scoreLabel: '14 个数据集汇总准确率', badge: '作者报告结果',
      scoreEyebrow: 'FourHz Deepfake', details: '查看完整结果', research: '阅读研究报告',
      caveat: '在评测的 EER 阈值下测得。研究模型检查点，报告 v2 · 2026 年 8 月。尚未证实与线上 4Hz API 等效。',
      performance: '检测表现', publicBenchmark: '公开评测', systems: '5 个系统',
      metricGroup: '对比指标', accuracy: '准确率', eer: '等错误率', selectLabel: '评测数据集',
      pooled: '全部 14 个数据集 · 汇总', higher: '越高越好', lower: '越低越好',
      equalError: '等错误率', author: '作者报告结果', publicEntry: '公开榜单条目',
      reportLink: '技术报告', arenaLink: '榜单条目', reportDate: '报告 v2 发布',
      arenaDate: '榜单收录日期', sourcePrimary: 'FourHz Deepfake', sourceOthers: '其他系统',
      thresholdAcc: '准确率在 EER 推导的阈值下测得。',
      thresholdEer: '等错误率指误接受率与误拒绝率相等时的错误率。',
      thresholdDataset: '使用各数据集阈值。', thresholdPooled: '汇总数据使用同一阈值。',
      scope: ['Speech-DF-Arena 评测协议', '14 个评测数据集', '5 个公开模型版本', '有据可查的评分方法'],
      showSource: '查看来源', showing: '正在显示',
      previewEyebrow: '第三方评测基准', previewChartTitle: '音频深度伪造检测',
      previewTitle: '领先的检测准确率。',
      previewScope: '基于 14 个公开数据集的汇总准确率',
      previewEerLabel: 'EER（等错误率）',
      previewScaleAcc: '90–100% 区间', previewScaleEer: '0–10% 区间',
      previewOpen: '查看完整评测', previewSource: '来源',
      matrixTitle: '14 个数据集的完整成绩', matrixDataset: '数据集与测试条件',
      matrixScrollHint: '横向滚动可比较全部五个系统 →', datasetSourceHeading: '数据集来源',
      matrixNoteAcc: '准确率（%）按各数据集的 EER 推导阈值计算；汇总行对合并后的评测数据使用同一阈值。',
      matrixNoteEer: '各数据集的等错误率（%）；汇总行对合并后的评测数据使用同一阈值。',
      modelSnapshot: '研究模型检查点 · 报告 v2', versionUnknown: '公开 Arena 条目 · 未注明细分版本',
      downloadResults: '下载成绩 CSV',
      datasetsTitle: '数据集与测试条件',
      datasetsIntro: '评测集涵盖电话及 VoIP 通道、压缩音频、噪声与低质量录音，以及多种合成方式。这些是数据集测试，并非端到端实时通话评测。',
      datasetSource: '查看数据来源',
      methodTitle: '测试方法与来源', snapshotTitle: '评测快照',
      snapshotText: 'FourHz Deepfake 为 2026 年 8 月 14 日技术报告 v2 中作者报告的研究模型结果。其余四项为选取的 Speech-DF-Arena 历史条目，并不代表所有当前商业版本。尚未证实与线上 4Hz API 等效。',
      scoringTitle: '评分口径', scoringText: '准确率使用等错误率（EER）推导的阈值计算。汇总成绩合并 14 个数据集并使用同一阈值；单个数据集成绩各自使用对应阈值。EER 越低越好。',
      accessTitle: '数据获取', accessText: '请按 Arena 协议获取完全对应的数据选择。CodecFake 为 v1，所链记录仅是两部分中的第一部分；SONAR 使用 Arena 存档子集，其单独来源链接为原论文。',
      reportSource: 'FourHz Deepfake 技术报告 v2', arenaSource: 'Speech-DF-Arena 公开条目',
      metricsSource: '评分实现', protocolSource: '数据集协议与获取方式'
    }
  };

  const DATASET_COPY_ZH = {
    itw: ['线上真实与伪造音频', '来自公开社交与视频平台的真实和处理过的录音，用于检验检测器在受控合成数据集之外的迁移能力。', '线上音频，并非专门的电话通话评测。'],
    asv19: ['文本转语音与声音转换攻击', '合成与转换语音的逻辑访问评测，包含原始挑战训练集未见过的攻击。Arena 使用 LA 测试子集，而不是 PA 重放任务。', '此数据集未施加电话或移动网络编码。'],
    asv21la: ['电话、VoIP 通道与编解码', '真实、合成及声音转换语音经电话和 VoIP 网络传输，用于测试编码和通道效应下的鲁棒性。', '提供通话通道证据，但不是端到端实时通话或自然客服对话测试。'],
    asv21df: ['经过压缩的合成与转换语音', '包含压缩效应的真实与生成语音鉴伪任务，不要求验证说话人身份。', '提供压缩条件证据，不可与 LA 电话通道任务混为一谈。'],
    asv5: ['众包语音与对抗攻击', '覆盖多种录音条件、合成、转换及对抗攻击；Arena 中标为 ASV2024-Eval。', '这是挑战赛测试集，不是单独报告的实时通话测试。'],
    for: ['人声与合成语音', '人类与计算机生成语音的集合。Arena 工具包指定归一化版本，统一音频属性并平衡来源数据。', '不可改用另一个重新录制的 FoR 变体。'],
    codec: ['神经音频编解码重合成', '通过神经音频编解码器重建的语音，用于评估基于编解码生成方式的检测能力。Arena 明确指定版本 1。', '这里是神经生成编解码，不是电话传输编解码。'],
    add22t1: ['噪声与低质量录音', '真实及完全伪造语音在现实噪声和录音质量退化条件下的测试，为低质量音频赛道。', '不是局部伪造的 Track 2，也不是专门的电话评测。'],
    add22t3: ['Audio Fake Game 鉴伪', 'Audio Fake Game 的检测侧，测试来自多个竞争性合成系统的真实与生成语音。Arena 使用官方 Track 3.2 测试选择。', '生成与检测挑战数据，并非通话语料；具体选择以 Arena 协议为准。'],
    add23r1: ['Audio Fake Game 第一轮', 'Audio Fake Game 检测赛道第一轮，评估语句级真实性，而不是另一项篡改定位任务。', '不能从二分类成绩推断时间戳级编辑定位能力。'],
    add23r2: ['Audio Fake Game 第二轮', '检测赛道第二轮，提供另一种挑战攻击分布；成绩与第一轮分别列出。', '并非真实客户通话表现的独立证明。'],
    dfadd: ['扩散与流匹配语音生成', '由扩散和流匹配文本转语音系统生成的语句，用于测试另一类生成机制。', '使用 Arena 协议指定的选择；数据集版本与标签可能变化。'],
    lsv: ['神经声码器重建痕迹', '由 LibriTTS 派生、经六种神经声码器重建的语音，用于识别波形生成过程中的痕迹。', '聚焦声码器，不是电话或所有 TTS 的综合评测。'],
    sonar: ['多种 AI 生成系统的语音', '覆盖多个合成音频系统的评测；Arena 使用较早的存档子集，不会自动跟随最新版 SONAR。', '这些成绩仅适用于 Arena 存档子集。']
  };

  const element = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = String(text);
    return node;
  };
  const externalLink = (label, url, className) => {
    const link = element('a', className, label);
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  };

  class FourHzBenchmark extends HTMLElement {
    static get observedAttributes() { return ['details-href', 'lang', 'variant']; }

    constructor() {
      super();
      this.attachShadow({mode: 'open'});
      this._metric = 'acc';
      this._dataset = 'pooled';
      this._selectedId = 'fourhzDeepfake';
      this._hoveredId = null;
      this._rows = [];
      this._matrixRows = [];
      this._previewRows = [];
      this._previewMetric = 'acc';
      this._previewObserver = null;
      this._built = false;
    }

    connectedCallback() {
      if (!this._built) {
        this._build();
        this._built = true;
      }
      this._updateDetailsLink();
    }

    disconnectedCallback() {
      this._previewObserver?.disconnect();
      this._previewObserver = null;
    }

    attributeChangedCallback() {
      if (!this._built) return;
      if (this._renderedLocale !== this._locale() || this._renderedVariant !== this._variant()) {
        this._previewObserver?.disconnect();
        this._previewObserver = null;
        this._rows = [];
        this._matrixRows = [];
        this._previewRows = [];
        this._hoveredId = null;
        this.shadowRoot.replaceChildren();
        this._build();
      }
      this._updateDetailsLink();
    }

    _locale() {
      return (this.getAttribute('lang') || this.ownerDocument.documentElement.lang || 'en').toLowerCase().startsWith('zh') ? 'zh' : 'en';
    }

    _lightTitle() {
      return [...this.children].find(child => child.localName === 'h1' && child.slot === 'title') || null;
    }

    _variant() {
      return this.getAttribute('variant') === 'preview' ? 'preview' : 'full';
    }

    _updateDetailsLink() {
      const value = (this.getAttribute('details-href') || (this._variant() === 'preview' ? '#/benchmark' : '')).trim();
      const links = [this._detailsLink].filter(Boolean);
      links.forEach(link => {
        link.hidden = true;
        link.removeAttribute('href');
      });
      if (!value) return;
      try {
        const url = new URL(value, this.ownerDocument.baseURI);
        if (!['http:', 'https:'].includes(url.protocol)) return;
        links.forEach(link => {
          link.href = url.href;
          link.hidden = false;
        });
      } catch (_) {
        // Invalid and executable URL schemes never become links.
      }
    }

    _build() {
      this._renderedLocale = this._locale();
      this._renderedVariant = this._variant();
      this._copy = COPY[this._renderedLocale];
      const t = this._copy;
      const style = element('link');
      style.rel = 'stylesheet';
      style.href = stylesheetURL;
      this.shadowRoot.append(style);

      if (this._renderedVariant === 'preview') {
        this._lightTitle()?.remove();
        this._buildPreview();
        return;
      }

      const section = element('section', 'fhb-section');
      section.setAttribute('aria-label', t.title);
      const copy = element('div', 'fhb-copy');
      copy.append(element('p', 'fhb-eyebrow', t.eyebrow));
      // The page heading lives in the light DOM (slotted) so crawlers, outline
      // tools and assistive technology see the page's single h1.
      const title = element('div', 'fhb-title');
      const slot = element('slot');
      slot.name = 'title';
      title.append(slot);
      let pageHeading = this._lightTitle();
      if (!pageHeading) {
        pageHeading = this.ownerDocument.createElement('h1');
        pageHeading.slot = 'title';
        this.append(pageHeading);
      }
      pageHeading.textContent = t.title;
      pageHeading.style.cssText = 'margin:0;font:inherit;letter-spacing:inherit;color:inherit;text-wrap:inherit';
      copy.append(title, element('p', 'fhb-page-intro', t.description));
      const scoreHeader = element('div', 'fhb-score-header');
      scoreHeader.append(element('span', 'fhb-score-eyebrow', t.scoreEyebrow), element('span', 'fhb-badge', t.badge));
      copy.append(scoreHeader);
      const fourhzDeepfake = BENCHMARK_DATA.models.find(model => model.id === 'fourhzDeepfake');
      const score = element('p', 'fhb-score', fourhzDeepfake.acc.toFixed(3));
      score.append(element('span', '', '%'));
      copy.append(score, element('p', 'fhb-score-label', t.scoreLabel));
      copy.append(element('p', 'fhb-caveat', t.caveat));
      const actions = element('div', 'fhb-actions');
      this._detailsLink = element('a', 'fhb-detail-link', t.details);
      this._detailsLink.hidden = true;
      actions.append(this._detailsLink, externalLink(t.research + ' ↗', BENCHMARK_DATA.sources.report.url, 'fhb-report-link'));
      copy.append(actions);

      const panel = element('section', 'bc-panel');
      panel.setAttribute('aria-labelledby', 'bc-heading');
      const header = element('header', 'bc-header');
      const headerCopy = element('div');
      const heading = element('h3', 'bc-heading', t.performance);
      heading.id = 'bc-heading';
      headerCopy.append(element('div', 'bc-eyebrow', t.publicBenchmark), heading);
      header.append(headerCopy, element('span', 'bc-count', t.systems));
      panel.append(header);

      const controls = element('div', 'bc-controls');
      const segments = element('div', 'bc-segments');
      segments.setAttribute('role', 'group');
      segments.setAttribute('aria-label', t.metricGroup);
      this._metricButtons = ['acc', 'eer'].map(metric => {
        const button = element('button', '', metric === 'acc' ? t.accuracy : t.eer);
        button.type = 'button';
        button.dataset.metric = metric;
        button.addEventListener('click', () => {
          this._metric = metric;
          this._updateChart();
        });
        segments.append(button);
        return button;
      });
      const selectLabel = element('label', 'bc-select-wrap');
      selectLabel.append(element('span', 'bc-sr-only', t.selectLabel));
      const select = element('select');
      const pooledOption = element('option', '', t.pooled);
      pooledOption.value = 'pooled';
      select.append(pooledOption);
      BENCHMARK_DATA.datasets.forEach(dataset => {
        const option = element('option', '', dataset.name);
        option.value = dataset.id;
        select.append(option);
      });
      select.value = this._dataset;
      select.addEventListener('change', () => {
        this._dataset = select.value;
        this._updateChart();
      });
      selectLabel.append(select);
      controls.append(segments, selectLabel);
      panel.append(controls);

      const measure = element('div', 'bc-measure');
      this._measureLabel = element('span');
      this._direction = element('span', 'bc-direction');
      measure.append(this._measureLabel, this._direction);
      panel.append(measure);
      this._chart = element('div', 'bc-chart');
      this._chart.setAttribute('role', 'group');
      BENCHMARK_DATA.models.forEach(model => {
        const row = element('button', `bc-row${model.id === 'fourhzDeepfake' ? ' bc-row-own' : ''}`);
        row.type = 'button';
        const labels = element('div', 'bc-row-labels');
        const identity = element('div', 'bc-identity');
        identity.append(element('span', 'bc-brand', model.brand));
        if (model.id === 'fourhzDeepfake') identity.append(element('span', 'bc-author-badge', t.author));
        else identity.append(element('span', 'bc-model', model.short === 'Public Arena entry' ? t.publicEntry : model.name));
        const value = element('span', 'bc-value');
        const valueText = document.createTextNode('');
        value.append(valueText, element('span', 'bc-percent', '%'));
        labels.append(identity, value);
        const track = element('div', 'bc-track');
        track.setAttribute('aria-hidden', 'true');
        const bar = element('span', 'bc-bar');
        track.append(bar);
        row.append(labels, track);
        row.addEventListener('click', () => { this._selectedId = model.id; this._updateSource(); });
        row.addEventListener('mouseenter', () => { this._hoveredId = model.id; this._updateSource(); });
        row.addEventListener('mouseleave', () => { this._hoveredId = null; this._updateSource(); });
        row.addEventListener('focus', () => { this._hoveredId = model.id; this._updateSource(); });
        row.addEventListener('blur', () => { this._hoveredId = null; this._updateSource(); });
        this._rows.push({model, row, valueText, bar});
        this._chart.append(row);
      });
      const axis = element('div', 'bc-axis');
      axis.setAttribute('aria-hidden', 'true');
      this._ticks = Array.from({length: 5}, () => {
        const tick = element('span');
        axis.append(tick);
        return tick;
      });
      this._chart.append(axis);
      panel.append(this._chart);

      const source = element('div', 'bc-selection');
      source.setAttribute('aria-live', 'polite');
      source.setAttribute('aria-atomic', 'true');
      const sourceTop = element('div', 'bc-selection-top');
      this._sourceModel = element('span', 'bc-selected-model');
      this._sourceLink = externalLink('', BENCHMARK_DATA.sources.report.url, '');
      sourceTop.append(this._sourceModel, this._sourceLink);
      this._sourceDate = element('div', 'bc-selection-date');
      source.append(sourceTop, this._sourceDate);
      panel.append(source);

      const footer = element('footer', 'bc-footer');
      this._threshold = element('p', 'bc-threshold-note');
      const sourceLine = element('p', 'bc-source-line', t.sourcePrimary + ': ');
      sourceLine.append(externalLink('report v2', BENCHMARK_DATA.sources.report.url, ''), document.createTextNode(' · ' + t.sourceOthers + ': '), externalLink('Speech-DF-Arena', BENCHMARK_DATA.sources.arena.url, ''));
      footer.append(this._threshold, sourceLine);
      panel.append(footer);
      this._status = element('span', 'bc-sr-only');
      this._status.setAttribute('aria-live', 'polite');
      panel.append(this._status);
      section.append(copy, panel);
      this.shadowRoot.append(section);
      this._buildMatrix();
      this._buildDatasetNotes();
      this._buildMethods();
      this._updateChart();
    }

    _buildPreview() {
      const t = this._copy;
      const section = element('section', 'fhb-preview');
      section.setAttribute('aria-labelledby', 'fhb-preview-title');
      const main = element('div', 'fhb-preview-main');
      const copy = element('div', 'fhb-preview-copy');
      const eyebrow = element('p', 'fhb-preview-eyebrow', t.previewEyebrow);
      const title = element('h2', 'fhb-preview-title', t.previewTitle);
      title.id = 'fhb-preview-title';
      const fourhzDeepfake = BENCHMARK_DATA.models.find(model => model.id === 'fourhzDeepfake');
      const score = element('p', 'fhb-preview-score', fourhzDeepfake.acc.toFixed(3));
      score.append(element('span', '', '%'));
      copy.append(eyebrow, title, score, element('p', 'fhb-preview-scope', t.previewScope));
      main.append(copy);
      const chart = element('div', 'fhb-preview-chart');
      chart.setAttribute('role', 'group');
      this._previewChart = chart;
      chart.append(element('p', 'fhb-preview-chart-title', t.previewChartTitle));
      const chartHead = element('div', 'fhb-preview-chart-head');
      this._previewMeasure = element('p', 'fhb-preview-metric');
      const metricControls = element('div', 'fhb-preview-metrics');
      metricControls.setAttribute('role', 'group');
      metricControls.setAttribute('aria-label', t.metricGroup);
      this._previewMetricButtons = ['acc', 'eer'].map(metric => {
        const button = element('button', '', metric === 'acc' ? t.accuracy : t.eer);
        button.type = 'button';
        button.dataset.metric = metric;
        if (metric === 'eer') button.title = t.previewEerLabel;
        button.addEventListener('click', () => {
          this._previewMetric = metric;
          this._updatePreviewChart();
        });
        metricControls.append(button);
        return button;
      });
      chartHead.append(this._previewMeasure, metricControls);
      chart.append(chartHead);
      BENCHMARK_DATA.models.forEach((model, index) => {
        const row = element('div', 'fhb-preview-row' + (model.id === 'fourhzDeepfake' ? ' fhb-preview-row-own' : ''));
        const label = element('span', 'fhb-preview-name', model.id === 'fourhzDeepfake' ? 'FourHz Deepfake' : model.brand);
        const track = element('span', 'fhb-preview-track');
        track.setAttribute('aria-hidden', 'true');
        const bar = element('span', 'fhb-preview-bar');
        bar.style.setProperty('--row-index', index);
        track.append(bar);
        const value = element('strong', 'fhb-preview-value');
        row.append(label, track, value);
        this._previewRows.push({model, bar, value});
        chart.append(row);
      });
      this._previewScale = element('p', 'fhb-preview-scale');
      chart.append(this._previewScale);
      const provenance = element('div', 'fhb-preview-provenance');
      const sources = element('p', 'fhb-preview-sources', t.previewSource + ': ');
      sources.append(externalLink('FourHz Deepfake report v2', BENCHMARK_DATA.sources.report.url, ''), document.createTextNode(' · '), externalLink('Speech-DF-Arena', BENCHMARK_DATA.sources.arena.url, ''));
      provenance.append(sources);
      chart.append(provenance);
      main.append(chart);
      section.append(main);
      const footer = element('div', 'fhb-preview-footer');
      this._detailsLink = element('a', 'fhb-preview-link', t.previewOpen);
      footer.append(this._detailsLink);
      section.append(footer);
      this.shadowRoot.append(section);
      this._updatePreviewChart();
      this._observePreview(section);
    }

    _updatePreviewChart() {
      const t = this._copy;
      const accuracy = this._previewMetric === 'acc';
      const label = accuracy ? t.accuracy : t.previewEerLabel;
      const direction = accuracy ? t.higher : t.lower;
      this._previewMeasure.textContent = `${label} · ${direction.toLowerCase()}`;
      this._previewScale.textContent = accuracy ? t.previewScaleAcc : t.previewScaleEer;
      this._previewChart.setAttribute('aria-label', `${label}. ${direction}. ${t.pooled}`);
      this._previewMetricButtons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.metric === this._previewMetric)));
      this._previewRows.forEach(({model, bar, value}) => {
        const score = accuracy ? model.acc : model.eer;
        const percent = accuracy ? (score - 90) * 10 : score * 10;
        bar.style.width = `${Math.max(0, Math.min(100, percent))}%`;
        value.textContent = `${score.toFixed(3)}%`;
      });
    }

    _observePreview(section) {
      if (!('IntersectionObserver' in window)) {
        section.classList.add('fhb-preview-visible');
        return;
      }
      this._previewObserver = new IntersectionObserver(entries => {
        if (!entries.some(entry => entry.isIntersecting)) return;
        section.classList.add('fhb-preview-visible');
        this._previewObserver?.disconnect();
        this._previewObserver = null;
      }, {threshold: 0.15});
      this._previewObserver.observe(section);
    }

    _buildMatrix() {
      const t = this._copy;
      const section = element('section', 'fhb-detail-section fhb-results');
      section.setAttribute('aria-labelledby', 'fhb-results-title');
      const header = element('div', 'fhb-detail-header');
      const heading = element('h2', 'fhb-detail-title', t.matrixTitle);
      heading.id = 'fhb-results-title';
      const actions = element('div', 'fhb-result-actions');
      const segments = element('div', 'bc-segments fhb-matrix-segments');
      segments.setAttribute('role', 'group');
      segments.setAttribute('aria-label', t.metricGroup);
      ['acc', 'eer'].forEach(metric => {
        const button = element('button', '', metric === 'acc' ? t.accuracy : t.eer);
        button.type = 'button';
        button.dataset.metric = metric;
        button.addEventListener('click', () => {
          this._metric = metric;
          this._updateChart();
        });
        this._metricButtons.push(button);
        segments.append(button);
      });
      const download = element('button', 'fhb-download', t.downloadResults);
      download.type = 'button';
      download.addEventListener('click', () => this._downloadResults());
      actions.append(segments, download);
      header.append(heading, actions);
      section.append(header);

      const scrollHint = element('p', 'fhb-matrix-hint', t.matrixScrollHint);
      scrollHint.id = 'fhb-matrix-hint';
      section.append(scrollHint);
      const scroll = element('div', 'fhb-matrix-scroll');
      scroll.tabIndex = 0;
      scroll.setAttribute('role', 'region');
      scroll.setAttribute('aria-label', t.matrixTitle);
      scroll.setAttribute('aria-describedby', scrollHint.id);
      const table = element('table', 'fhb-matrix');
      table.append(element('caption', 'bc-sr-only', t.matrixTitle));
      const thead = element('thead');
      const headerRow = element('tr');
      const datasetHeading = element('th', '', t.matrixDataset);
      datasetHeading.scope = 'col';
      headerRow.append(datasetHeading);
      BENCHMARK_DATA.models.forEach(model => {
        const cell = element('th');
        cell.scope = 'col';
        cell.append(element('strong', 'fhb-matrix-brand', model.brand));
        const version = model.id === 'fourhzDeepfake' ? t.modelSnapshot : model.name === model.brand ? t.versionUnknown : model.name;
        cell.append(element('span', 'fhb-matrix-model', version));
        cell.append(element('span', 'fhb-matrix-date', (model.source === 'report' ? t.reportDate : t.arenaDate) + ' · ' + model.date));
        headerRow.append(cell);
      });
      thead.append(headerRow);
      table.append(thead);
      const tbody = element('tbody');
      [null, ...BENCHMARK_DATA.datasets].forEach((dataset, index) => {
        const row = element('tr', dataset ? '' : 'fhb-matrix-pooled');
        row.dataset.dataset = dataset ? dataset.id : 'pooled';
        const label = element('th');
        label.scope = 'row';
        label.append(element('strong', 'fhb-matrix-dataset', dataset ? dataset.name : t.pooled));
        if (dataset) label.append(element('span', 'fhb-matrix-condition', this._datasetText(dataset).focus));
        row.append(label);
        const cells = BENCHMARK_DATA.models.map(() => {
          const cell = element('td');
          row.append(cell);
          return cell;
        });
        this._matrixRows.push({row, cells, datasetIndex: index - 1});
        tbody.append(row);
      });
      table.append(tbody);
      scroll.append(table);
      section.append(scroll);
      this._matrixNote = element('p', 'fhb-matrix-note');
      section.append(this._matrixNote);
      this.shadowRoot.append(section);
    }

    _datasetText(dataset) {
      const translated = this._renderedLocale === 'zh' && DATASET_COPY_ZH[dataset.id];
      return translated ? {focus: translated[0], desc: translated[1], scope: translated[2]} : dataset;
    }

    _buildDatasetNotes() {
      const t = this._copy;
      const section = element('section', 'fhb-detail-section fhb-datasets');
      section.setAttribute('aria-labelledby', 'fhb-datasets-title');
      const heading = element('h2', 'fhb-detail-title', t.datasetsTitle);
      heading.id = 'fhb-datasets-title';
      section.append(heading, element('p', 'fhb-detail-intro', t.datasetsIntro));
      const list = element('div', 'fhb-dataset-list');
      BENCHMARK_DATA.datasets.forEach(dataset => {
        const copy = this._datasetText(dataset);
        const item = element('details', 'fhb-dataset');
        const summary = element('summary');
        summary.append(element('strong', 'fhb-dataset-name', dataset.name), element('span', 'fhb-dataset-focus', copy.focus));
        item.append(summary);
        const body = element('div', 'fhb-dataset-body');
        body.append(element('p', '', copy.desc), element('p', 'fhb-dataset-scope', copy.scope));
        const source = BENCHMARK_DATA.sources[dataset.source];
        if (source) body.append(externalLink(t.datasetSource + ' ↗', source.url, 'fhb-dataset-link'));
        item.append(body);
        list.append(item);
      });
      section.append(list);
      this.shadowRoot.append(section);
    }

    _buildMethods() {
      const t = this._copy;
      const section = element('section', 'fhb-detail-section fhb-method');
      section.setAttribute('aria-labelledby', 'fhb-method-title');
      const heading = element('h2', 'fhb-detail-title', t.methodTitle);
      heading.id = 'fhb-method-title';
      section.append(heading);
      const grid = element('div', 'fhb-method-grid');
      [[t.snapshotTitle, t.snapshotText], [t.scoringTitle, t.scoringText], [t.accessTitle, t.accessText]].forEach(([title, body]) => {
        const item = element('div', 'fhb-method-item');
        item.append(element('h3', '', title), element('p', '', body));
        grid.append(item);
      });
      section.append(grid);
      const links = element('div', 'fhb-source-links');
      [[t.reportSource, 'report'], [t.arenaSource, 'arena'], [t.metricsSource, 'metrics'], [t.protocolSource, 'protocol']].forEach(([label, key]) => {
        links.append(externalLink(label + ' ↗', BENCHMARK_DATA.sources[key].url, ''));
      });
      section.append(links);
      this.shadowRoot.append(section);
    }

    _downloadResults() {
      const t = this._copy;
      const models = BENCHMARK_DATA.models;
      const columns = [t.matrixDataset, t.datasetSourceHeading, ...models.flatMap(model => [model.brand + ' · ' + model.name + ' Accuracy (%)', model.brand + ' · ' + model.name + ' EER (%)'])];
      const rows = [columns, [t.pooled, '', ...models.flatMap(model => [model.acc, model.eer])]];
      BENCHMARK_DATA.datasets.forEach((dataset, index) => {
        rows.push([dataset.name, BENCHMARK_DATA.sources[dataset.source]?.url || '', ...models.flatMap(model => [model.acc_ds[index], model.eer_ds[index]])]);
      });
      const csv = rows.map(row => row.map(value => '"' + String(value).replaceAll('"', '""') + '"').join(',')).join('\r\n');
      const url = URL.createObjectURL(new Blob(['\uFEFF', csv], {type: 'text/csv;charset=utf-8'}));
      const link = element('a');
      link.href = url;
      link.download = 'fourhz-audio-deepfake-benchmark-2026-11-09.csv';
      this.shadowRoot.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    _updateChart() {
      const t = this._copy;
      const accuracy = this._metric === 'acc';
      const datasetIndex = BENCHMARK_DATA.datasets.findIndex(dataset => dataset.id === this._dataset);
      const selectedDataset = datasetIndex >= 0 ? BENCHMARK_DATA.datasets[datasetIndex] : null;
      const scope = selectedDataset ? selectedDataset.name : t.pooled;
      const label = accuracy ? t.accuracy : t.equalError;
      const direction = accuracy ? t.higher : t.lower;
      const max = accuracy ? 100 : 14;
      this._metricButtons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.metric === this._metric)));
      this._measureLabel.textContent = `${label} (%)`;
      this._direction.textContent = direction + (accuracy ? ' ↗' : ' ↘');
      this._chart.setAttribute('aria-label', `${label} for ${scope}. ${direction}.`);
      this._rows.forEach(({model, row, valueText, bar}) => {
        const value = datasetIndex < 0 ? model[this._metric] : (accuracy ? model.acc_ds[datasetIndex] : model.eer_ds[datasetIndex]);
        valueText.nodeValue = value.toFixed(3);
        bar.style.width = `${Math.max(0, Math.min(100, value / max * 100))}%`;
        row.setAttribute('aria-label', `${model.brand}, ${model.name}. ${label}: ${value.toFixed(3)}%. ${t.showSource}.`);
      });
      const ticks = accuracy ? [0,25,50,75,100] : [0,3.5,7,10.5,14];
      this._ticks.forEach((tick, index) => { tick.textContent = String(ticks[index]); });
      this._threshold.textContent = (accuracy ? t.thresholdAcc : t.thresholdEer) + ' ' + (selectedDataset ? t.thresholdDataset : t.thresholdPooled);
      this._status.textContent = `${t.showing} ${scope}: ${label}.`;
      this._matrixRows.forEach(({row, cells, datasetIndex: index}) => {
        row.classList.toggle('fhb-matrix-selected', row.dataset.dataset === this._dataset);
        cells.forEach((cell, modelIndex) => {
          const model = BENCHMARK_DATA.models[modelIndex];
          const value = index < 0 ? model[this._metric] : model[accuracy ? 'acc_ds' : 'eer_ds'][index];
          cell.textContent = value.toFixed(3) + '%';
        });
      });
      this._matrixNote.textContent = accuracy ? t.matrixNoteAcc : t.matrixNoteEer;
      this._updateSource();
    }

    _updateSource() {
      const t = this._copy;
      const activeId = this._hoveredId || this._selectedId;
      const model = BENCHMARK_DATA.models.find(item => item.id === activeId) || BENCHMARK_DATA.models[0];
      const source = model.source === 'report' ? BENCHMARK_DATA.sources.report : BENCHMARK_DATA.sources.arena;
      this._rows.forEach(item => {
        item.row.classList.toggle('bc-row-active', item.model.id === model.id);
        item.row.setAttribute('aria-pressed', String(item.model.id === this._selectedId));
      });
      this._sourceModel.textContent = model.brand === model.name ? model.name : `${model.brand} · ${model.name}`;
      this._sourceLink.textContent = (model.source === 'report' ? t.reportLink : t.arenaLink) + ' ↗';
      this._sourceLink.href = source.url;
      this._sourceDate.textContent = `${model.source === 'report' ? t.reportDate : t.arenaDate} · ${model.date}`;
    }
  }

  customElements.define('fourhz-benchmark', FourHzBenchmark);
})();
