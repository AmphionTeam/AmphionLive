/* Voice clone sample checks (voice-clone.js). */
export default {
  en: {
    'error.unreadable': 'This audio file cannot be read. Try a common format (wav, mp3, m4a).',
    'error.empty': 'The audio is empty.',
    'error.short': 'Only {seconds} s of speech; at least {min} s is needed.',
    'warning.quiet': 'The voice is quiet, so the clone may not sound right. Move closer to the microphone and record again.',
    'error.record': 'Recording failed',
  },
  'zh-CN': {
    'error.unreadable': '无法读取这个音频文件，请换一个常见格式（wav、mp3、m4a）。',
    'error.empty': '音频是空的。',
    'error.short': '有效人声只有 {seconds} 秒，至少需要 {min} 秒。',
    'warning.quiet': '声音偏小，克隆效果可能不好；可以靠近麦克风重录。',
    'error.record': '录音失败',
  },
};
