// The static homepage includes the English output so readers can use the guide before the app loads.
const topics = [
  {
    id: 'speech-transcription',
    title: ['Live and recorded speech transcription', '实时语音与录音转写'],
    body: [
      'For live captions, stream microphone audio and update the text as a person speaks. For an interview you already recorded, submit the file and review the transcript alongside the audio.',
      '制作实时字幕时，可以从麦克风连续传入音频，在说话过程中更新文字。已有采访录音时，可以提交文件，对照原声校对转写稿。'
    ],
    links: [['/products/transcription/', 'Live transcription', '实时转写'], ['/products/file-transcription/', 'File transcription', '文件转写']]
  },
  {
    id: 'speaker-diarization',
    title: ['Speaker diarization and voiceprints', '说话人分离与声纹'],
    body: [
      'In a conversation with several speakers, diarization groups speech into turns so you can follow who spoke when. If you also need to identify a known participant, supported interfaces can match their voice against an enrolled reference.',
      '多人交谈时，说话人分离会按声音标出发言轮次，方便查看谁在什么时候发言。如果还需要辨认某位已知参与者，支持声纹匹配的接口可以将声音与预先登记的参考音频比对。'
    ],
    links: [['/products/speaker-diarization/', 'Speaker diarization', '说话人分离'], ['/products/voiceprints/', 'Voiceprint enrollment', '声纹登记']]
  },
  {
    id: 'target-speaker',
    title: ['Target-speaker transcription', '目标说话人转写'],
    body: [
      'To follow one person in a shared recording, select that person’s voiceprint as the reference for transcription. A clear reference clip helps, especially when other people speak over them.',
      '如果只想跟踪同一段录音中的某个人，可以选择其声纹作为转写参考。录音里有人同时说话时，一段清晰的参考语音尤其有帮助。'
    ],
    links: [['/products/target-speaker/', 'Target-speaker recognition', '目标说话人识别']]
  },
  {
    id: 'voice-emotion',
    title: ['Emotion cues in speech', '语音中的情绪线索'],
    body: [
      'A transcript records the words. Emotion analysis adds a model’s description of how they sound. Listen to the original passage to interpret that description in the context of the conversation.',
      '转写稿记录说了什么，情绪分析则给出模型对语气的描述。结合前后对话回听原声，更容易判断这个描述是否贴切。'
    ],
    links: [['/products/emotion-analysis/', 'Voice emotion analysis', '语音情绪分析']]
  },
  {
    id: 'audio-deepfakes',
    title: ['Audio deepfake detection', 'AI 合成语音检测'],
    body: [
      'When reviewing a voice clip of uncertain origin, check it for signs of generated speech. Use the result to decide which passages warrant a closer listen, and compare them with the original recording and its source.',
      '审核来源不明的语音片段时，可以检测其中的合成语音迹象。根据结果选择值得复听的片段，再结合原始录音及其来源核对。'
    ],
    links: [['/detect/', 'Audio detection tool', '音频检测工具']]
  },
  {
    id: 'speech-api',
    title: ['Getting started with the speech APIs', '语音 API 入门'],
    body: [
      'Try a short clip in the playground first. To build the same workflow into an application, choose the API for your task, get an API key, and follow the request example in the developer guide.',
      '先在在线体验页用一段短音频试用。要把同样的流程接入应用，可以按任务选择接口，获取 API 密钥，然后参照开发文档中的示例发出请求。'
    ],
    links: [['/transcribe/', 'Speech playground', '在线体验'], ['/docs/start/', 'API quickstart', 'API 快速入门']]
  }
];

export function homeGuide(locale = 'en') {
  const zh = locale === 'zh-CN';
  const text = pair => pair[zh ? 1 : 0];
  const index = topics.map(topic =>
    `<li><a href="#${topic.id}">${text(topic.title)}</a></li>`
  ).join('\n');
  const sections = topics.map(topic => {
    const links = topic.links.map(([path, en, cn]) =>
      `<a href="${path}${zh ? '?lang=zh' : ''}">${zh ? cn : en}</a>`
    ).join(' ');
    return `<section id="${topic.id}" aria-labelledby="${topic.id}-title">
      <h3 id="${topic.id}-title">${text(topic.title)}</h3>
      <p>${text(topic.body)}</p>
      <div class="fh-guide-links">${links}</div>
    </section>`;
  }).join('\n');
  return `<section class="fh-speech-guide" id="speech-ai-guide" aria-labelledby="speech-ai-guide-title">
    <div class="fh-guide-index">
      <h2 id="speech-ai-guide-title">${zh ? '4Hz 语音工具指南' : 'A guide to the 4Hz speech tools'}</h2>
      <p>${zh ? '从一个常见的录音任务开始：需要文字稿、区分不同人的发言，还是核验一段声音的来源？' : 'What do you need from a recording? Start with a transcript, follow a speaker through a conversation, or investigate where a voice clip came from.'}</p>
      <nav aria-labelledby="speech-ai-guide-title"><ul>${index}</ul></nav>
    </div>
    <div class="fh-guide-topics">${sections}</div>
  </section>`;
}
