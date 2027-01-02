// Read-only search over the public docs bundle and the actual About topics.
// The query is always literal data. It can never select a file, URL or command.
export function docsTool(zh) {
  return {
    name: 'grep_docs',
    description: zh
      ? '在 AmphionLive 的公开文档和关于页查找技术细节，按原文回答。'
      : 'Look up technical questions in the published AmphionLive docs and About page. Answer from the matching text.',
    parameters: {type: 'object', additionalProperties: false, required: ['query'],
      properties: {query: {type: 'string', minLength: 1, maxLength: 160, description: zh ? '用户问题的原话，保留型号和术语' : 'The caller’s question in their own words, including model names.'}}},
  };
}

const aliases = [
  ['memory', 'ram', '内存', '运存', 'unified memory'], ['vram', '显存', '显卡内存', 'gpu memory'],
  ['mac', 'macbook', 'apple computer', 'macos', 'mlx', 'apple silicon', '苹果电脑', '苹果芯片'],
  ['requirements', 'minimum', '最低', '至少', '硬件要求'], ['disk', 'storage', '磁盘', '硬盘', '存储', '空间'],
  ['install', '安装', 'installation', 'setup'], ['deployment', '部署', 'deploy', 'self-hosted'],
  ['license', '许可', '协议', '授权'], ['commercial', '商用'], ['privacy', '隐私'],
  ['command','命令','命令行','shell'], ['sample rate','采样率','khz','hz'], ['port','端口','端口号'], ['reference','ref','参考','参考音色','参考音频','参考声音'],
  ['interrupt', 'barge-in', '打断', 'interruption'], ['harness', '编排', '调度框架'],
  ['emiliaduplex', '数据集', 'dataset'], ['training', '训练'], ['download', '下载'],
  ['benchmark', '评测', 'evaluate', 'evaluation'], ['agent', '智能体'], ['frontend', '前端'],
  ['backend', '后端'], ['clone', 'cloning', '克隆'], ['voice', '声音', '音色'],
  ['duplex', '双工'], ['streaming', '流式'], ['latency', '延迟'], ['context', '上下文'],
  ['configuration', '配置', 'config'], ['windows', 'win11'], ['linux', 'ubuntu'],
  ['default','默认'], ['tts','synthesizer','synthesis','speech generator','text to speech','语音合成','合成模型','把字念出来'],
  ['macos','操作系统','系统版本','苹果系统'], ['version','版本'], ['native','原生','原始'],
  ['server','服务端','原生服务','服务器'], ['flag','option','参数','选项'], ['file', '文件'],
  ['microphone', '麦克风'], ['websocket', 'ws'],
];
const skip = new Set(('a an the and is do did does are you i he she they on in by of for to with or your me ' +
  'would can could what why when which how much many about please want know run need my this that to have ' +
  'amphionlive amphion live model models use using from at it has as there tell if need should available be ' +
  '多少 这个 需要 请问 可以 介绍 什么 怎么 如何 模型 运行 一下 我想 想知 知道 项目 需要 支持 哪些 文档 你们').split(' '));
function norm(s) {
  return s.normalize('NFKC').toLowerCase().replace(/[‐‑–—]/g, '-').replace(/(\d)\s+(gb|mb|b)\b/g, '$1$2');
}
function tokens(line) {
  const terms = norm(line).match(/[a-z0-9_]+(?:[.-][a-z0-9_]+)*|\p{Script=Han}+/gu) ?? [];
  const out = new Set();
  for (const word of terms) {
    if (/\p{Script=Han}/u.test(word)) {
      for (let i=0; i<word.length-1; i++) out.add(word.slice(i, i+2));
    } else {
      out.add(word);
      for (const t of word.split(/[-_.]/)) if (t.length>1) out.add(t);
    }
  }
  for (const w of skip) out.delete(w);
  return out;
}
function groups(query) {
  const words = tokens(query);
  const result = [];
  for (const terms of aliases) {
    if (!terms.some(t => words.has(t) || (/\p{Script=Han}|\s/u.test(t) && query.includes(t)))) continue;
    result.push(terms);
    for (const t of terms) {
      words.delete(t);
      if (/\p{Script=Han}/u.test(t) && query.includes(t)) {
        for (let i=0;i<t.length-1;i++) words.delete(t.slice(i,i+2));
      }
    }
  }
  for (const w of words) if (w.length>1) result.push([w]);
  return result.slice(0,24);
}
// Repo navigation has one canonical target. A literal "git" search otherwise
// ranks proxy configuration first. Keep technical questions in the docs index.
const REPO = 'https://github.com/AmphionTeam/AmphionLive';
const repoSpeech = {
  zh: '源码在 GitHub 上，组织名是 AmphionTeam，仓库名是 AmphionLive。链接在关于页。',
  en: 'The source is on GitHub under AmphionTeam, in the AmphionLive repository. The link is on the About page.',
};
function repoQuestion(raw) {
  // Keep unrecognized words. A filename, third-party name, proxy or task
  // should still go through the normal index, even when it includes "repo".
  const q = norm(raw).trim().replace(/\bgit\s*hub(?:\.com)?\b/g, 'github')
    .replace(/\bamphion\s*(live|team)\b/g, 'amphion$1').replace(/\bopen[ -]?source\b/g, 'opensource')
    // Treat aliases for the source as such only in a code search.
    // Project hosting alone could refer to a running server.
    .replace(/\bcode[ -]?base\b/g, 'source code')
    .replace(/\b(?:contains?|holds?) (?:the )?sources?(?: code)?\b/g, 'source code')
    .replace(/\b(?:all (?:of )?(?:the |your )?)?code online\b/g, 'code')
    .replace(/^help me (?:to )?(?=find\b)/, '')
    .replace(/\bweb address\b/g, 'address')
    .replace(/\bhow (?:do|can) i (?:get to|access)\b/g, 'where is')
    .replace(/网页上|全部(?=代码)|直接(?=把|告诉)|帮(?=我找)|进入(?=你们?的| *git)/g, '')
    .replace(/(地址|网址|链接)是?多少/g, '$1')
    .replace(/(源代?码|仓库) *存放位置/g, '$1地址')
    .replace(/哪里获取/g, '哪里找')
    .replace(/^(?:the )?source of (?:your|this|the) project[?.! ]*$/, 'source code')
    .replace(/\bpublic\s+(?=(?:git(?:hub)?|repo(?:sitory)?|source code)\b)/g, '')
    .replace(/^(?:i(?:['’]d| would) like|is there)\s+/, '')
    .replace(/^which ((?:git(?:hub)? )?repo(?:sitory)?)(?: is (?:amphionlive|(?:the|this|your) project) in)?[?.! ]*$/, '$1');
  const topic = /\b(?:git|github|repo(?:sitory)?|opensource|source|code)\b|仓库|代码|源码|开源|项目的?(?:网址|链接|地址)/;
  if (!topic.test(q) || /我的|我们的|^i have\b/.test(q)) return false;
  const address = /\b(?:url|link|hyperlink|address|homepage)\b|网址|链接|地址|主页/.test(q);
  // A download URL qualifies only if the user specified source code.
  const sourceLink = address && /源代?码|\bsource code\b/.test(q);
  const rest = (sourceLink ? q.replace(/下载|\bdownload\b/g, ' ') : q)
    .replace(/\b(?:amphion(?:live|team)|official|git|github|repo(?:sitory)?|opensource|source|code|project|homepage|page)\b/g, '')
    .replace(/\b(?:where|what|which|browse|is|are|do|can|could|would|should|i|you|me|we|find|see|view|check out|point|give|go|send|link|hyperlink|share|get|access|need|want|address|url|show|tell|visit|take|open|hosted|lives|keep|name|called|have|on|it|your|this|its|the|at|for|of|to|please|a|s)\b/g, '')
    .replace(/你们?|官网|官方|这个?|本|项目|开源|原始代码|源代?码|代码库?|仓库|主页|平台|我|的|给|发|从|找到?|看到?|一下|请问?|网址|链接|地址|在|哪里|哪儿|哪|能不能|可不可以|能否?|可以|怎么|什么|啥|告诉|打开|是|吗|么|呀|啊|呢|有|把|分享|访问|上面?|下|一个|个|里|吧|想|要|求|具体|那个|麻烦|读源代?码|去哪里|好|说|放|了|叫|名字|名称|托管|不[？?。!！]*$/g, '');
  if (/[\p{L}\p{N}_]/u.test(rest)) return false;
  if (address || /\b(?:where|find|show|visit|open|give|share|send|access|called|name|point me to|want to see)\b|在哪|放哪|哪里|哪儿|给(?:我|一?个)|发我|打开|怎么找|发一下|叫(?:什么|啥)|名[字称]|想看|哪个仓库/.test(q)) return true;
  const bare = q.replace(/\b(?:amphion(?:live|team)|official|your|the|project)\b|你们?|项目|这个|官方|的/g, ' ').trim();
  // A user can ask to view the source, while the search tool sees
  // only keywords. Require an explicit code or repository reference.
  if (/\b(?:to|can i|could i) see\b.*\b(?:github|source code|opensource code)\b|^which (?:github )?repo(?:sitory)? source code\b|(?:在什么|放在哪个)仓库/.test(q)) return true;
  if (/\b(?:github|repo(?:sitory)?)\b/.test(bare) && /\bcode\b/.test(bare) &&
      !bare.replace(/\b(?:github|opensource|source|code|repo(?:sitory)?)\b/g, '').trim()) return true;
  if (/源代?码|代码.*仓库|仓库.*代码/.test(bare) &&
      !bare.replace(/\bgithub\b|源代?码|代码|开源|仓库|公开/g, '').trim()) return true;
  return /^(?:(?:git|github|source|opensource|开源|代码|源码)\s*)?(?:github|repo(?:sitory)?|source code|代码仓库|开源仓库|代码库|源码|源代码|仓库)[。？！?.! ]*$/.test(bare)
    || /^what(?:['’]s| is) (?:the|your) (?:github )?repo(?:sitory)?[?.! ]*$/.test(q);
}
function repoHit(topics = []) {
  const page = topics.find(r => r[0] === 'open_source' && r[1] === 0 && typeof r[3] === 'string' && r[3].split(/\s+/).includes(REPO));
  if (!page) return;
  return {title:'AmphionTeam / AmphionLive', source:'About / '+page[2], url:REPO, text:REPO};
}

function excerpt(src, start) {
  if (src.length<=350) return src;
  const i = Math.max(0, Math.min(start-80, src.length-340));
  return (i?'…':'') + src.slice(i,i+340) + (i+340<src.length?'…':'');
}

// The hosted app owns its disclosure. Repository design notes describe a
// different deployment and cannot answer what the demo does with a live call.
function overviewTopic(query) {
  const privacy=/\b(?:privacy|recordings?|record(?:ed|ing)? (?:me|users?|calls?|audio|my)|call (?:audio|history)|transcripts?)\b|隐私|通话(?:录音|记录|历史)|我的录音|(?:网页|网站|演示|通话|你们).{0,8}录音/u;
  const retention=/\b(?:keep|kept|store|save|record|retain|upload|delete|collect|use for training)\w*\b|保存|保留|存储|上传|收集|删除|留存|训练用途/u;
  const personal=/\b(?:calls?|audio|voice|transcripts?|conversations?)\b|音频|对话|语音|录音|通话/u;
  if (/(?:\bv?1\.1(?:-9b)?\b|one point one|一点一)(?!\d)/.test(query) && /downloads?|weights?|released?|open[- ]?source|下载|能下|权重|开源|发布/.test(query)) return 'models';
  if (privacy.test(query) || (personal.test(query) && retention.test(query))) return 'privacy';
  if (/\b(?:hardware|command|setup|scripts?|flags?|install|format|path|schema|disk)\b|参数|格式|命令|路径|安装|储存空间/u.test(query)) return '';
  if (/\b(?:training data|data set|datasets?|emiliaduplex)\b|训练(?:数据|语料)|数据集|开源.{0,3}数据/u.test(query)) return 'dataset';
  if (/\bharness\b|编排框架|语音编排/u.test(query)) return 'harness';
  return '';
}


const selfHosted = /self[- ]?host|(?:my|our|your) own (?:server|install|computer|machine|deployment)|on[- ]prem|(?:installed|run|running) (?:it |this )?locally|本[地机](?:自行)?部署|自己.{0,6}部署|自建|自行部署|私有部署/i;
const hostedDemo = /\b(?:fourhz|four hertz|web|demo)\b|网页|在线体验|体验时|演示|官网/i;

// This cache is local to the current spoken question. The model must ask
// for a lookup. An ASR update alone cannot run a tool or open a page.
const recentDocs = new WeakMap();
export function docsCaption(current, frame, now = Date.now()) {
  const turn = current.lastSpokeAt;
  if (current.pasteTurn && turn === current.pasteTurn) {
    recentDocs.delete(current);
    return;
  }
  let c = recentDocs.get(current);
  if (c && (c.turn !== turn || c.session !== current.session || now - c.at >= 10000)) {
    recentDocs.delete(current);
    c = undefined;
  }
  if (frame) {
    if (!c) c = {turn, session:current.session, partial:'', completed:''};
    if (frame.final) {
      c.completed = (c.completed + ' ' + (frame.text || c.partial || frame.delta || '')).trim().slice(-500);
      c.partial = '';
    } else {
      c.partial = (frame.delta ? c.partial + frame.delta : frame.text || c.partial).slice(-500);
    }
    c.at = now;
    recentDocs.set(current, c);
  }
  return c && (c.completed + ' ' + c.partial).trim().slice(-500);
}

// Supplement a model-issued documentation search with technical terms from
// this turn. The caption never leaves the tab or becomes a tool result.
export function refineDocsQuery(query, caption) {
  if (typeof query !== 'string' || !query.trim() || query.length > 160 ||
      typeof caption !== 'string' || !caption.trim()) return query;
  const words = norm(caption.slice(-500)), requested = norm(query);
  // Keep the source link separate from related technical questions. Only
  // map to known search terms. Never put user captions into a result.
  const git = /\b(?:git|github|repo(?:sitory)?)\b|仓库/;
  const proxy = /\b(?:proxy|mirror)\b|代理|镜像/;
  if (git.test(requested) && git.test(words) && repoQuestion(words) && proxy.test(requested)) return 'GitHub repo';
  if (repoQuestion(requested) && !repoQuestion(words)) {
    const topic = overviewTopic(words);
    if (topic === 'privacy') return selfHosted.test(words) ? 'privacy self-hosted' : 'privacy';
    if (topic) return topic;
    if (git.test(words) && proxy.test(words)) return 'GitHub proxy';
    if (/\b(?:my|our) (?:github |git )?(?:repo(?:sitory)?|project)\b|(?:我|我们)的(?:代码)?仓库/.test(words)) return '';
    if (/\blicen[sc]e\b|许可证|开源协议|授权协议/.test(words)) return 'license';
    if (/\bmlx\b/.test(words)) return 'MLX';
    if (/\b(?:install|installation)\b|安装|下载.{0,6}(?:客户端|软件)/.test(words)) return 'installation';
  }
  // A generic "recordings" lookup can lose "on my own server". Keep the
  // scope from the current question, never names or other caption content.
  if (overviewTopic(words) === 'privacy' &&
      (overviewTopic(requested) === 'privacy' || /upload|send|store|audio|voice|上传|声音|音频|存储/.test(requested))) {
    const own = selfHosted.test(words), demo = hostedDemo.test(words);
    if (own || demo) return ['privacy', own && 'self-hosted', demo && 'web demo'].filter(Boolean).join(' ');
  }
  // A versioned release or privacy request can follow a RAM lookup in
  // the same utterance. Keep that explicit scope independent of sizes.
  if (['models', 'privacy'].includes(overviewTopic(requested))) return query;
  // Use bounded search terms if a memory question drifted to model weights.
  // When the platform is unstated, scope any advice explicitly to MLX on Mac.
  const apple = /\b(?:macs?|macbook|macos|apple silicon|mlx)\b|苹果|统一内存|unified memory/.test(words);
  const ram = /\b(?:ram|unified memory|system memory|gigs?|gb|gib)\b|\d+\s*(?:gb?|gib)\b|内存|运存/.test(words);
  const sizes = [[/\b(?:4|four)\s*b(?:illion)?\b|四 *b/, '4B'], [/\b(?:9|nine)\s*b(?:illion)?\b|九 *b/, '9B']];
  const named = sizes.filter(([re])=>re.test(words));
  const size = named[0]?.[1] || sizes.find(([re])=>re.test(requested))?.[1];
  const platform = /\b(?:disk|storage|gpu|cuda|vram|linux|windows|intel)\b|磁盘|硬盘|显存|显卡|英特尔/;
  const otherSize = /one point seven|一点七|(?:^|[^\d.])(?!(?:9|4)\s*b)\d+(?:\.\d+)?\s*b/;
  // Prefer the caller's platform and memory terms over an inferred tool query.
  // A model can add GPU or disk even when the caller explicitly asks about Mac RAM.
  const advice = named.length === 1 && /recommend|建议|推荐/.test(words);
  const explicit = apple && /\brun\b|\btested\b|\bram\b|unified memory|实测|测过|运行|能跑|内存/.test(words);
  if (ram && (apple || advice) && !platform.test(words) &&
      (!platform.test(requested) || explicit || (advice && /\bgigs?\b|统一内存/.test(words))) &&
      named.length < 2 && !otherSize.test(words) && (named.length || !otherSize.test(requested)) &&
      !/disk|space|download|install|command|quantiz|license|privacy|安装|下载|命令|量化|隐私/.test(words)) {
    const measured = /\b24\s*(?:g|gb|gigs?)\b|twenty[- ]four (?:gigs?|gb)|二十四 *g|测过|实测|\btested\b/.test(words);
    return ['Mac RAM', size, measured && size !== '4B' && 'tested'].filter(Boolean).join(' ');
  }
  const terms = [];
  if (/\b(?:macs?|macbook|macos|apple silicon|mlx)\b|苹果电脑|苹果芯片/.test(words)
      && !/\b(?:linux|windows|cuda|gpu)\b/.test(requested)) terms.push('Mac');
  if (/\b(?:ram|unified memory|system memory)\b|统一内存|运行内存/.test(words)
      && !/disk|storage|磁盘|硬盘/.test(words)) terms.push('RAM');
  if (/\b(?:disk|storage space)\b|磁盘|硬盘/.test(words)) terms.push('disk');
  if (/\b(?:tts|speech synthesis|speech generator)\b|语音合成/.test(words)) terms.push('TTS');
  if (!/\d+(?:\.\d+)?b\b|(?:four|nine|七|四|九) *b\b/.test(requested)) {
    for (const [re,label] of [[/(?:\b4b\b|\bfour b\b|四 *b)/,'4B'],[/(?:\b9b\b|\bnine b\b|九 *b)/,'9B']]) {
      if (re.test(words)) terms.push(label);
    }
  }
  const mac = terms.includes('Mac') || /\b(?:mac|mlx|macos)\b|苹果/.test(requested);
  if (mac && /(?:\b24\s*(?:gb?|gigs?)|twenty[- ]four (?:gigs?|gb)|二十四 *g)/.test(words)
      && !/disk|storage|space|磁盘|硬盘/.test(words + ' ' + requested)) {
    terms.push('RAM', 'tested 24 GB');
  }
  const extra = [...new Set(terms)].filter(t=>!requested.includes(t.toLowerCase()));
  return extra.length ? (extra.join(' ')+' '+query).slice(0,160) : query;
}

export function buildIndex(snapshot, topics = []) {
  if (!/^[a-f0-9]{40}$/.test(snapshot.revision) || !Array.isArray(snapshot.records)) throw new Error('Invalid docs');
  const rows = [];
  const df = new Map();
  for (const [doc, line, title, body, say] of [...topics, ...snapshot.records]) {
    if (typeof body !== 'string' || !body || typeof title !== 'string' || typeof doc !== 'string') continue;
    if (!Number.isInteger(line) || line<0 || !/^[\w./-]+$/.test(doc) || doc.includes('..')) continue;
    const prose = norm(body);
    const heading = norm(title);
    const words = tokens(prose), head = tokens(heading);
    for (const w of new Set([...head,...words])) df.set(w, (df.get(w)??0)+1);
    rows.push({doc,line,title,body,words,head,prose,heading,say});
  }
  return (raw, count = 4) => {
    if (typeof raw!=='string'|| raw.length>160) return [];
    const q=norm(raw.trim()).replace(/\bmac os\b/g,'macos');
    const topic=overviewTopic(q);
    const overview=topic && rows.find(r=>!r.line && r.doc===topic);
    if (overview && topic==='privacy') {
      return count>0 ? [{title:overview.title,source:'About / '+overview.title,url:'#help-privacy',text:overview.say || overview.body}] : [];
    }
    if (repoQuestion(q)) {
      const hit = repoHit(topics);
      if (hit) return count > 0 ? [hit] : [];
    }
    // Route OS, RAM quantities and live-mic launch separately. A query
    // about memory on a GPU still searches non-Mac documentation.
    const apple = /\bmac(?:book|os|s|intosh)?\b|苹果|apple silicon|mlx|unified memory|统一内存/.test(q);
    const chip = apple && /intel|英特尔|apple silicon|芯片|架构/.test(q);
    const macMemory = apple && /(?:gigs?|gib|gb)\b|\d+\s*g\b|[一二三四五六七八九十]+ *g\b/.test(q) && !/disk|storage|space|磁盘|硬盘|下载/.test(q);
    const ramAdvice = apple && /\b(?:ram|memory)\b|内存|运存/.test(q)
      && !/\b(?:disk|storage|peak|gpu|vram|cuda|throughput)\b|磁盘|硬盘|显存|峰值/.test(q);
    const localCall = /mac|苹果|apple silicon|mlx/.test(q) && /live mic|voice call|voice chat|local call|microphone|语音通话|对话|麦克风/.test(q) && /open|launch|start|run|开启|启动|开始|打开/.test(q);
    const terms=groups(q + (chip ? ' apple silicon' : '') + (macMemory ? ' memory' : '') + (localCall ? ' mac/live.py' : ''));
    const mac = apple || terms.some(t=>t.includes('mac') || t.includes('macos'));
    const disk = terms.some(t=>t.includes('disk'));
    const resources = disk || terms.some(t=>t.includes('ram'));
    const macOS = /macos|苹果系统|系统版本|intel|英特尔/.test(q) || (mac && terms.some(t=>t.includes('version')));
    const tts = terms.some(t=>t.includes('tts')) || /\bvoice model\b|声音合成|把字念出来/.test(q);
    const flag = terms.some(t=>t.includes('flag'));
    const setup = terms.some(t=>t.includes('install') || t.includes('command'));
    const hardware = terms.some(t=>t.includes('requirements'));
    const ref = terms.some(t=>t.includes('reference'));
    const agent = terms.some(t=>t.includes('agent'));
    if ((!terms.length && !overview) || q.length<2) return [];
    const scored=[];
    for (const r of rows) {
      if (r===overview) continue;
      let score=0, hits=0, first=-1, specific=0;
      for (const alternatives of terms) {
        let best=0, position=-1;
        for (const w of alternatives) {
          const partial = /\p{Script=Han}|\s/u.test(w);
          const body = partial ? r.prose.includes(w) : r.words.has(w);
          const title = partial ? r.heading.includes(w) : r.head.has(w);
          const file = r.doc.toLowerCase().split('/').includes(w);
          if (!body && !title && !file) continue;
          const weight=Math.min(5, Math.log(1+rows.length/(1+(df.get(w)??12))));
          const s = weight * (body ? 1 : .04) + (title ? weight*.42 : 0) + (file ? 1 : 0);
          if (s>best) { best=s; position=body?r.prose.indexOf(w):-1; }
        }
        if (best>0) {
          if (position>=0 && (first<0 || position<first)) first=position;
          score+=best; hits++;
          if (best>=2) specific++;
        }
      }
      if (!specific || (first<0 && !r.heading.includes(q))) continue;
      score*=1+hits/terms.length;
      if (r.prose.includes(q)) score+=5;
      if (ref && /(?:voice-ref|voice.reference|reference.voice|reference.audio|参考音)/.test(r.prose)) score*=3.25;
      if (flag && /--[a-z][\w-]+/.test(r.prose)) score*=1.9;
      if (chip && !localCall && !resources && !setup && !tts && r.doc==='mac/README.md'
          && /apple silicon mac .*macos/.test(r.prose)) score*=10;
      if (mac && tts && r.doc==='mac/README.md' && /kokoro.{0,22}default/.test(r.prose)) score*=3;
      if (localCall && r.doc === 'mac/README.md' && /python mac\/live\.py --model-dir/.test(r.prose)) score*=10;
      if ((macMemory || ramAdvice) && r.doc === 'mac/README.md' && /unified memory minimum/.test(r.prose)) score*=5;
      if (mac && setup && /^size=\S+ bash [^ ]+/.test(r.prose)) score*=4;
      if (disk && /\b(?:disk|storage|ssd)\b|硬盘|磁盘/.test(r.prose)) score*=4;
      if (tts && /\b(?:tts|kokoro|talker)\b|语音合成/.test(r.prose)) score*=2.8;
      if (tts && /(?:tts|kokoro|talker|语音合成).{0,44}(?:default|默认)|(?:default|默认).{0,44}(?:tts|kokoro|talker|语音合成)/.test(r.prose)) score*=2.8;
      if (macOS && !resources && !setup && !tts && !terms.some(t=>t.includes('voice')) && /macos\s+\d+/.test(r.prose)) score*=4;
      if (mac && !setup && resources && r.doc==='mac/README.md' && /requirements/i.test(r.title)) score*=1.3;
      if (terms.some(t=>t.includes('port')) && /(?:--port\b|port.{1,8}\d{4}|端口.{0,6}\d{4})/.test(r.prose)) score*=1.7;
      if (!setup && /git clone/.test(r.prose)) score*=.42;
      if (r.heading.includes(q)) score+=2;
      // Prefer the published manual over a broad in-app overview for technical queries.
      if (r.line===0) score = (mac || flag || ref || resources || setup || tts) ? score*.24 : score+.5;
      if (mac && r.doc==='mac/README.md') score*=2;
      if ((resources || hardware) && /requirements?|recommended|硬件|最低|建议/.test(r.heading+' '+r.prose)) score*=1.48;
      if (hardware && /macos|系统版本|[Mm]ac ?OS/.test(q) && /macos \d+/.test(r.prose)) score*=1.9;
      if (resources && /\d+(?:\.\d+)?\s*(?:gb|mb|tb|gib)\b/.test(r.prose)) score*=1.32;
      if (setup && /(?:install\.(sh|bat)|^\s*(?:bash|python|npm|pip|amphionlive|uv|git clone) )/.test(r.prose)) score*=1.6;
      if (setup && /install|quick start|开始/.test(r.heading)) score*=1.4;
      if (!agent && /\b(?:dsh|pi|codex|claude)\b/.test(r.doc)) score*=.73;
      if (r.prose.startsWith('|') && /\|\s*(?:size|model|name|option|argument|flag)\s*\|/i.test(r.prose)) score*=.5;
      if (!r.prose.includes('amphionlive') && r.prose.includes('git clone')) score*=.7;
      if (/^--[\w-]+$/.test(q) && r.prose.includes(q)) score*=3;
      if (r.doc.startsWith('docs/contributing/')) score*=.80;
      scored.push({r,score,first});
    }
    scored.sort((a,b)=>b.score-a.score);
    const results=[],seen=new Set();
    if (overview && count>0) {
      const text=overview.say || excerpt(overview.body,0);
      results.push({title:overview.title,source:'About / '+overview.title,url:'#help-'+topic,text});
      seen.add(text);
    }
    for (const {r,first,score} of scored) {
      if (score < scored[0].score*.44 || results.length>=count) break;
      const text=excerpt(r.body,first);
      if (seen.has(text)) continue;
      seen.add(text);
      const source=r.line ? r.doc+'#L'+r.line : 'About / '+r.title;
      const url=r.line ? 'https://github.com/AmphionTeam/AmphionLive/blob/'+snapshot.revision+'/'+source : '#help-'+r.doc;
      results.push({title:r.title,source,url,text});
    }
    return results;
  };
}

// Keep the release next to the evidence. A preview visitor asks about "you",
// while the published MLX guide describes the released 1.0 weights.
export function spokenMatch({source, text, url}, zh, {hosted, query = ''} = {}) {
  if (url === REPO && text === REPO) return {source, text:repoSpeech[zh ? 'zh' : 'en'], url};
  if (url === '#help-models' && overviewTopic(norm(query)) === 'models' && /1\.1.+(?:preview|预览版)/i.test(text)) {
    return {source, text: zh ? '一点一版九 B 现在可以在线体验，权重还没有开放下载。' :
      'You can try version one point one, nine B in the demo. Its weights are not yet available to download.'};
  }
  if (url === '#help-privacy') {
    // Keep the hosted demo and self-hosted statements separate in speech.
    // The search panel still shows the complete disclosure.
    const own = selfHosted.test(query);
    const demo = hostedDemo.test(query);
    const sentences = text.split(/(?<=\.)\s+|(?<=。)/u).filter(Boolean);
    if (sentences.length === 2 && (own !== demo || (!own && typeof hosted === 'boolean'))) {
      return {source, text: sentences[own || (!demo && !hosted) ? 1 : 0]};
    }
    return {source, text};
  }
  if (!source.startsWith('mac/')) return {source, text};
  // Keep the version and the matching number together. The full excerpt
  // stays visible, including the smaller bundles and the test machine.
  const scope = zh ? '已发布的 AmphionLive 1.0 MLX 版' : 'The released AmphionLive 1.0 MLX build';
  const platform = /^Apple Silicon Mac \(M1 or later\), macOS (\d+)\+/.exec(text);
  if (platform) return {source, text: zh
    ? scope + '要求 Apple Silicon 芯片（M1 或更新）和 macOS ' + platform[1] + ' 或更高版本。'
    : scope + ' requires Apple Silicon (M1 or later) and macOS ' + platform[1] + ' or newer.'};
  const sizes = [
    [/(?:1\.7|one point seven|一点七)\s*(?:b(?:illion)?|比)/i, '1.7B'],
    [/(?:\b4|four|四)\s*(?:b(?:illion)?|比)/i, '4B'],
    [/(?:\b9|nine|九)\s*(?:b(?:illion)?|比)/i, '9B'],
  ].filter(([pattern]) => pattern.test(query)).map(([, size]) => size);
  const specific = sizes[0] || '9B';
  const compare = /compare|minimum|tested|enough|m[1-9]\b|lowest|at least|最低|最少|实测|测试|测过|够吗|对比|比较|分别|各个|所有|几种/i.test(query);
  const otherSize = /(?:^|[^\d.])(?!(?:9|4|1\.7)\s*b)\d+(?:\.\d+)?\s*b/i.test(query);
  const ram = /mac\/install\.sh recommends (\d+ GB) for 9B and (\d+ GB) for 4B or 1\.7B/.exec(text);
  const tested = /9B was tested on a (\d+ GB M\d+)/.exec(text);
  if (ram && !otherSize && tested && compare && !sizes.some(size=>size!=='9B') && /tested|24 *g|twenty.four|m4\b|二十四|测过|实测/i.test(query)) {
    return {source, text: zh ? scope + '的 9B 模型在 ' + tested[1] + ' 上测试过，建议配 ' + ram[1] + ' 统一内存。'
      : scope + ' for 9B was tested on a ' + tested[1] + ' Mac. The installer recommends ' + ram[1] + ' of unified memory.'};
  }
  if (!compare && !otherSize && sizes.length <= 1) {
    if (ram && sizes.length === 0 && !/mac|苹果|mlx|apple silicon/i.test(query)) {
      return {source, text: zh ? scope + '建议 9B 模型配 ' + ram[1] + '，4B 和 1.7B 配 ' + ram[2] + '。'
        : scope + ' recommends ' + ram[1] + ' of unified memory for 9B, and ' + ram[2] + ' for 4B or 1.7B.'};
    }
    if (ram && /内存|memory|\bram\b|运存/i.test(query)) {
      const amount = specific === '9B' ? ram[1] : ram[2];
      return {source, text: zh ? scope + '的 ' + specific + ' 模型在 Mac 上建议配备 ' + amount + ' 统一内存。'
        : 'For the released AmphionLive 1.0 MLX ' + specific + ', the Mac installer recommends ' + amount + ' of unified memory.'};
    }
    const disk = Array.from(text.matchAll(/~([\d.]+ GB) \(([\d.]+B)\)/g)).find(m => m[2] === specific);
    if (disk && text.includes('plus the Python venv and Kokoro weights')) {
      return {source, text: zh ? scope + '的 ' + specific + ' 模型约占 ' + disk[1] + ' 磁盘空间，另需为 Python 环境和 Kokoro 权重留出空间。'
        : scope + ' for ' + specific + ' takes about ' + disk[1] + ' on disk, plus the Python environment and Kokoro weights.'};
    }
  }
  const voice = /use (\S+) by default for English and Mandarin speech\./.exec(text);
  if (voice && /speech|synth|tts|voice|语音|声音|人声|朗读|发声/i.test(query)) {
    return {source, text: zh ? scope + '的中英文语音合成默认用 ' + voice[1] + '。'
      : scope + ' uses ' + voice[1] + ' by default for English and Mandarin speech.'};
  }
  if (/^# Live mic \+ speaker conversation/m.test(text)) {
    const run = text.split('\n').find(line => line.startsWith('python mac/live.py ') && line.includes('--lang zh') === zh);
    if (run) return {source, text: scope + (zh ? '。下载模型并设置 MODEL_DIR 后执行 ' : '. Once downloaded and MODEL_DIR is set, run ') + run};
  }
  // Installing creates the environment. Keep the later shell setup step
  // visible in the search panel but out of a spoken installation command.
  const install = text.split('\n')[0];
  const evidence = /^(?:SIZE=\S+ )?bash mac\/install\.sh$/.test(install)
    ? (zh ? '在项目根目录运行 ' : 'Run from the repository root: ') + install
    : text;
  return {source, text: scope + (zh ? '。' : '. ') + evidence};
}

// Copy only a complete command from a recognized section of the pinned
// manual. The question and model output are never used as clipboard text.
export function macCommand(match, zh) {
  if (!/^mac\/README\.md#L\d+$/.test(match.source)) return '';
  const lines = match.text.split('\n');
  if (/^(?:SIZE=(?:9B|4B|1\.7B) )?bash mac\/install\.sh$/.test(lines[0])) return lines[0];
  if (lines[0] !== '# Live mic + speaker conversation') return '';
  const use = 'python mac/live.py --model-dir "$MODEL_DIR" --pair-listening' + (zh ? ' --lang zh' : '');
  return lines.includes(use) ? use : '';
}

function showCommand(article, line, zh) {
  const row = document.createElement('div');
  row.className = 'help-copy';
  const code = document.createElement('code');
  code.textContent = line;
  row.append(code);
  if (navigator.clipboard?.writeText) {
    const copy = document.createElement('button');
    copy.type = 'button';
    const label = zh ? '复制命令' : 'Copy command';
    copy.textContent = label;
    copy.setAttribute('aria-live', 'polite');
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(line);
        copy.textContent = zh ? '已复制' : 'Copied';
      } catch {
        const range = document.createRange(), selection = window.getSelection();
        range.selectNodeContents(code);
        selection?.removeAllRanges();
        selection?.addRange(range);
        copy.textContent = zh ? '请手动复制' : 'Copy manually';
      }
      setTimeout(() => { copy.textContent = label; }, 2500);
    });
    row.append(copy);
  }
  article.append(row);
}

// Only read facts scoped to a specific public source. General queries, commands,
// unresolved matches and other deployments still use ordinary tool results.
export function docsReadback(hit, answer, enabled) {
  if (!enabled || !hit || !answer || typeof hit.text !== 'string' || hit.source !== answer.source || typeof answer.text !== 'string'
    || !answer.text.trim() || answer.text.length > 240 || /[<>\u0000-\u001f\u007f\u202a-\u202e]/u.test(answer.text)) return '';
  if (hit.url === REPO && hit.text === REPO && answer.url === REPO && Object.values(repoSpeech).includes(answer.text)) return answer.text;
  if (hit.url === '#help-privacy' && hit.text.includes(answer.text)) return answer.text;
  if (hit.url === '#help-models' && answer.text !== hit.text && /1\.1.+(?:preview|预览版)/i.test(hit.text)) return answer.text;
  if (/^mac\/README\.md#L\d+$/.test(hit.source) && hit.text.includes('mac/install.sh recommends')
    && /unified memory|统一内存/i.test(answer.text) && answer.text !== hit.text) return answer.text;
  return '';
}

export function docsPanel({mount, zh, topics, openTopic, hosted, quoteFacts = false}) {
  let request, serial=0;
  const form = document.createElement('form');
  form.className='help-docs';
  form.setAttribute('role','search');
  const input=document.createElement('input');
  input.type='search'; input.className='input'; input.maxLength=160;
  input.placeholder=zh?'搜索关于页和项目文档':'Search About and project docs';
  input.setAttribute('aria-label',input.placeholder);
  const submit=document.createElement('button');
  submit.type='submit';submit.className='button';submit.textContent=zh?'搜索':'Search';
  const output=document.createElement('div');
  output.className='help-matches';
  output.setAttribute('aria-live','polite');
  form.append(input,submit,output);
  mount.prepend(form);
  const none=zh?'没有找到相关段落，试试更具体的关键词。':'No matching passages. Try more specific words.';
  const unavailable=zh?'文档暂时不可用，请稍后重试。':'The docs could not load. Please try again.';
  function load() {
    if (!request) {
      const url=new URL('./info-assets/amphionlive-docs.json',import.meta.url);
      const controller=new AbortController();
      const timeout=setTimeout(()=>controller.abort(),5000);
      request=fetch(url,{signal:controller.signal,credentials:'omit',referrerPolicy:'no-referrer',redirect:'error'})
        .then(r=>{if(!r.ok)throw new Error('No docs');return r.json()})
        .then(data=>buildIndex(data,topics))
        .catch(error=>{request=undefined;throw error})
        .finally(()=>clearTimeout(timeout));
    }
    return request;
  }
  function display(results) {
    if (!results.length) { output.textContent=none;return; }
    output.replaceChildren();
    for (const r of results) {
      const el=document.createElement('article');
      const a=document.createElement('a');
      a.textContent=r.title;
      a.href=r.url;
      if (r.url.startsWith('#help-')) {
        a.addEventListener('click',e=>{e.preventDefault();openTopic(r.url.slice(6));});
      } else {a.target='_blank';a.rel='noopener noreferrer';}
      const command = macCommand(r, zh);
      const p=document.createElement('p');
      p.textContent=command ? r.text.split('\n').filter(line => line !== command).join('\n') : r.text;
      const source=document.createElement('small');
      source.textContent=r.source;
      el.append(a);
      if (command && r.text.startsWith(command)) showCommand(el, command, zh);
      if (p.textContent) el.append(p);
      if (command && !r.text.startsWith(command)) showCommand(el, command, zh);
      el.append(source);
      output.append(el);
    }
  }
  async function search(query, {show=true, active=()=>true, caption} = {}) {
    const id=++serial;
    if (typeof query!=='string'||!query.trim()||query.length>160) {
      if (show) output.replaceChildren();
      return {ok:false,error:'Use 1–160 search characters.'};
    }
    if (show) {input.value=query;output.textContent=zh?'搜索中…':'Searching…';}
    try {
      const focused = refineDocsQuery(query, caption);
      // The About page already ships the official link, even when the index is offline.
      const project = repoQuestion(focused) && repoHit(topics);
      const matches = project ? [project] : (await load())(focused);
      if (id===serial && show && active()) display(matches);
      if (!matches.length) return {ok:false,error:none};
      const answer = spokenMatch(matches[0], zh, {hosted, query:focused});
      const spoken = docsReadback(matches[0], answer, hosted && quoteFacts);
      return {ok:true, matches:[answer], ...(spoken ? {spoken} : {})};
    } catch {
      if (id===serial && show && active()) output.textContent=unavailable;
      return {ok:false,error:unavailable};
    }
  }
  form.addEventListener('submit',e=>{e.preventDefault();void search(input.value)});
  input.addEventListener('input',()=>{serial++;output.replaceChildren()});
  return {search};
}
