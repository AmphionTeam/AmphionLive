// Draws the README's diagrams as SVGs, each in light and dark, English and Chinese:
//   docs/assets/architecture-{light,dark}.svg  how the parts connect
//   docs/assets/task-flow-{light,dark}.svg     how the voice model and the coding agent work together on one task
// and the same names with .zh-CN. The READMEs pick light or dark with <picture>. Edit the labels or the
// layout here and run it again; no dependencies beyond Node.
//
//   node scripts/render-readme-diagrams.mjs [--out docs/assets]
import {writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const REPO = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const outFlag = process.argv.indexOf('--out');
const OUT = outFlag > -1 ? resolve(process.argv[outFlag + 1]) : join(REPO, 'docs', 'assets');

/** GitHub's own light and dark palettes, so the diagrams sit in the page. */
const THEMES = {
  light: {
    text: '#1f2328', sub: '#59636e', contFill: '#f6f8fa', contStroke: '#d1d9e0',
    nodeFill: '#ffffff', nodeStroke: '#d1d9e0', accFill: '#ddf4ff', accStroke: '#0969da',
    accText: '#0a3069', okFill: '#dafbe1', okStroke: '#1a7f37', okText: '#116329',
    line: '#818b98', label: '#59636e',
  },
  dark: {
    text: '#f0f6fc', sub: '#9198a1', contFill: '#151b23', contStroke: '#3d444d',
    nodeFill: '#0d1117', nodeStroke: '#3d444d', accFill: '#0c2d6b', accStroke: '#4493f8',
    accText: '#cae8ff', okFill: '#0f2d1c', okStroke: '#3fb950', okText: '#aff5b4',
    line: '#656c76', label: '#9198a1',
  },
};

const LANGS = {
  en: {
    suffix: '',
    arch: {
      title: 'AmphionLive architecture',
      you: 'You', youSub: 'mic · speaker', computer: 'YOUR COMPUTER',
      harness: 'AmphionLive harness', harnessSub: 'plugin · audio engine · setup page',
      agent: 'Your coding agent', agentSub: 'Claude Code · Codex CLI · Pi · DSH',
      tasks: 'tasks', progress: 'progress',
      gpu: 'GPU SERVER', model: 'AmphionLive-V1', modelSub: 'full-duplex, 80 ms frames',
      cloud: 'Cloud realtime API', cloudSub: 'optional · OpenAI · Qwen · Azure',
      voice: 'voice', duplex: 'full-duplex audio', tunnel: 'over SSH tunnel', rtc: 'WebRTC / WebSocket',
    },
    flow: {
      title: 'One task: the voice model and the coding agent work together',
      you: 'You', voice: 'Voice model', voiceSub: 'talks with you', agent: 'Coding agent', agentSub: 'does the work',
      ask: 'asks for work', handOver: 'hands it over', progressNote: 'progress note', addChange: 'adds a change',
      passOn: 'passes it on', result: 'result in a sentence', work: 'works: reads code, edits, runs tests',
      delegate: 'delegate', update: 'update', steer: 'steer', resultEdge: 'result', spoken: 'spoken',
      screen: 'code, diffs and paths stay on screen', time: 'time',
    },
  },
  'zh-CN': {
    suffix: '.zh-CN',
    arch: {
      title: 'AmphionLive 架构',
      you: '你', youSub: '麦克风 · 扬声器', computer: '你的电脑',
      harness: 'AmphionLive 交互框架', harnessSub: '插件 · 音频引擎 · 本机配置页',
      agent: '你的编程智能体', agentSub: 'Claude Code · Codex CLI · Pi · DSH',
      tasks: '任务', progress: '进度',
      gpu: 'GPU 服务器', model: 'AmphionLive-V1', modelSub: '全双工，80 ms 一帧',
      cloud: '云端 Realtime 接口', cloudSub: '可选 · OpenAI · Qwen · Azure',
      voice: '语音', duplex: '全双工音频', tunnel: '经 SSH 隧道', rtc: 'WebRTC / WebSocket',
    },
    flow: {
      title: '一个任务：语音模型和编程智能体协同工作',
      you: '你', voice: '语音模型', voiceSub: '和你对话', agent: '编程智能体', agentSub: '负责干活',
      ask: '提出任务', handOver: '转交任务', progressNote: '播报进度', addChange: '补充要求',
      passOn: '转达补充', result: '一两句话讲结果', work: '干活：读代码、改代码、跑测试',
      delegate: '委派', update: '进度', steer: '补充', resultEdge: '结果', spoken: '播报',
      screen: '代码、diff 和路径留在屏幕上', time: '时间',
    },
  },
};

const FONT =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans', Helvetica, Arial, 'PingFang SC', 'Microsoft YaHei', sans-serif";

const marker = (t) => `<defs>
    <marker id="a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M0 1 L9 5 L0 9 z" fill="${t.line}"/>
    </marker>
  </defs>`;

const architecture = (t, l) => `<svg xmlns="http://www.w3.org/2000/svg" width="920" height="280" viewBox="0 0 920 280" role="img" aria-label="${l.title}">
  <title>${l.title}</title>
  ${marker(t)}
  <g font-family="${FONT}">
    <rect x="180" y="16" width="380" height="248" rx="14" fill="${t.contFill}" stroke="${t.contStroke}"/>
    <text x="198" y="40" font-size="11" font-weight="600" letter-spacing="1.2" fill="${t.sub}">${l.computer}</text>
    <rect x="700" y="16" width="200" height="132" rx="14" fill="${t.contFill}" stroke="${t.contStroke}"/>
    <text x="718" y="40" font-size="11" font-weight="600" letter-spacing="1.2" fill="${t.sub}">${l.gpu}</text>

    <rect x="20" y="62" width="110" height="68" rx="34" fill="${t.nodeFill}" stroke="${t.nodeStroke}"/>
    <text x="75" y="92" text-anchor="middle" font-size="15" font-weight="600" fill="${t.text}">${l.you}</text>
    <text x="75" y="112" text-anchor="middle" font-size="11" fill="${t.sub}">${l.youSub}</text>

    <rect x="205" y="58" width="330" height="76" rx="10" fill="${t.accFill}" stroke="${t.accStroke}" stroke-width="1.5"/>
    <text x="370" y="90" text-anchor="middle" font-size="15" font-weight="600" fill="${t.accText}">${l.harness}</text>
    <text x="370" y="113" text-anchor="middle" font-size="12" fill="${t.sub}">${l.harnessSub}</text>

    <rect x="205" y="176" width="330" height="68" rx="10" fill="${t.nodeFill}" stroke="${t.nodeStroke}"/>
    <text x="370" y="205" text-anchor="middle" font-size="15" font-weight="600" fill="${t.text}">${l.agent}</text>
    <text x="370" y="227" text-anchor="middle" font-size="12" fill="${t.sub}">${l.agentSub}</text>

    <rect x="718" y="56" width="164" height="76" rx="10" fill="${t.accFill}" stroke="${t.accStroke}" stroke-width="1.5"/>
    <text x="800" y="88" text-anchor="middle" font-size="15" font-weight="600" fill="${t.accText}">${l.model}</text>
    <text x="800" y="111" text-anchor="middle" font-size="12" fill="${t.sub}">${l.modelSub}</text>

    <rect x="700" y="176" width="200" height="68" rx="10" fill="none" stroke="${t.nodeStroke}" stroke-dasharray="5 4"/>
    <text x="800" y="205" text-anchor="middle" font-size="14" font-weight="600" fill="${t.text}">${l.cloud}</text>
    <text x="800" y="227" text-anchor="middle" font-size="11" fill="${t.sub}">${l.cloudSub}</text>

    <g stroke="${t.line}" stroke-width="1.5" fill="none">
      <line x1="132" y1="96" x2="202" y2="96" marker-start="url(#a)" marker-end="url(#a)"/>
      <line x1="538" y1="95" x2="715" y2="94" marker-start="url(#a)" marker-end="url(#a)" stroke-width="2.5"/>
      <line x1="350" y1="137" x2="350" y2="173" marker-end="url(#a)"/>
      <line x1="390" y1="173" x2="390" y2="137" marker-end="url(#a)"/>
      <path d="M538 122 C 615 122, 620 210, 697 210" marker-start="url(#a)" marker-end="url(#a)" stroke-dasharray="5 4"/>
    </g>
    <g font-size="11" fill="${t.label}">
      <text x="155" y="87" text-anchor="middle">${l.voice}</text>
      <text x="630" y="85" text-anchor="middle" font-weight="600">${l.duplex}</text>
      <text x="630" y="112" text-anchor="middle">${l.tunnel}</text>
      <text x="342" y="159" text-anchor="end">${l.tasks}</text>
      <text x="398" y="159">${l.progress}</text>
      <text x="630" y="236" text-anchor="middle">${l.rtc}</text>
    </g>
  </g>
</svg>
`;

/** A rounded chip with centred text, in one lane. */
const chip = (x, w, cy, text, fill, stroke, color) =>
  `<rect x="${x}" y="${cy - 16}" width="${w}" height="32" rx="16" fill="${fill}" stroke="${stroke}"/>
    <text x="${x + w / 2}" y="${cy + 4}" text-anchor="middle" font-size="12" fill="${color}">${text}</text>`;

/** A vertical arrow between lanes, with its label to the right. */
const vArrow = (x, y1, y2, label, t, dashed = false) =>
  `<line x1="${x}" y1="${y1}" x2="${x}" y2="${y2}" stroke="${t.line}" stroke-width="1.5" marker-end="url(#a)"${dashed ? ' stroke-dasharray="4 3"' : ''}/>
    <text x="${x + 6}" y="${(y1 + y2) / 2 + 4}" font-size="11" fill="${t.label}">${label}</text>`;

const flow = (t, l) => {
  // Lane centres: you, voice model, coding agent.
  const [YOU, VOICE, AGENT] = [64, 150, 236];
  const lane = (cy, name, sub) => `<rect x="20" y="${cy - 30}" width="880" height="60" rx="12" fill="${t.contFill}" stroke="${t.contStroke}"/>
    <text x="38" y="${sub ? cy - 2 : cy + 5}" font-size="14" font-weight="600" fill="${t.text}">${name}</text>
    ${sub ? `<text x="38" y="${cy + 16}" font-size="11" fill="${t.sub}">${sub}</text>` : ''}`;
  const you = (x, w, s) => chip(x, w, YOU, s, t.nodeFill, t.nodeStroke, t.text);
  const voice = (x, w, s) => chip(x, w, VOICE, s, t.accFill, t.accStroke, t.accText);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="920" height="320" viewBox="0 0 920 320" role="img" aria-label="${l.title}">
  <title>${l.title}</title>
  ${marker(t)}
  <g font-family="${FONT}">
    ${lane(YOU, l.you)}
    ${lane(VOICE, l.voice, l.voiceSub)}
    ${lane(AGENT, l.agent, l.agentSub)}

    ${you(170, 120, l.ask)}
    ${vArrow(230, YOU + 18, VOICE - 18, '', t)}
    ${voice(170, 120, l.handOver)}
    ${vArrow(230, VOICE + 18, AGENT - 18, l.delegate, t)}

    <rect x="210" y="${AGENT - 16}" width="560" height="32" rx="8" fill="${t.okFill}" stroke="${t.okStroke}" stroke-width="1.5"/>
    <text x="465" y="${AGENT + 4}" text-anchor="middle" font-size="12" font-weight="600" fill="${t.okText}">${l.work}</text>

    ${vArrow(380, AGENT - 18, VOICE + 18, l.update, t, true)}
    ${voice(320, 120, l.progressNote)}
    ${vArrow(380, VOICE - 18, YOU + 18, l.spoken, t, true)}

    ${you(560, 120, l.addChange)}
    ${vArrow(620, YOU + 18, VOICE - 18, '', t)}
    ${voice(560, 120, l.passOn)}
    ${vArrow(620, VOICE + 18, AGENT - 18, l.steer, t)}

    ${vArrow(800, AGENT - 18, VOICE + 18, l.resultEdge, t, true)}
    ${voice(715, 170, l.result)}
    ${vArrow(800, VOICE - 18, YOU + 18, l.spoken, t, true)}

    <text x="900" y="300" text-anchor="end" font-size="11" fill="${t.sub}">${l.screen}</text>
    <line x1="170" y1="296" x2="300" y2="296" stroke="${t.line}" stroke-width="1.5" marker-end="url(#a)"/>
    <text x="170" y="290" font-size="11" fill="${t.sub}">${l.time}</text>
  </g>
</svg>
`;
};

for (const [theme, t] of Object.entries(THEMES)) {
  for (const l of Object.values(LANGS)) {
    for (const [name, draw, labels] of [
      ['architecture', architecture, l.arch],
      ['task-flow', flow, l.flow],
    ]) {
      const path = join(OUT, `${name}-${theme}${l.suffix}.svg`);
      writeFileSync(path, draw(t, labels));
      console.log(path);
    }
  }
}
