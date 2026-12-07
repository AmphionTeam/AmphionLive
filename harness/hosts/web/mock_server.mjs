#!/usr/bin/env node
/*
 * Local stand-in for the duplex gateway + model, for developing and testing the phone client.
 * Speaks the same WebSocket protocol (see the PROTOCOL NOTES at the top of client.js); depends on nothing else.
 *
 *   node mock_server.mjs [--port 8790] [--token dev-token] [--max-sessions 1] [--ready-delay-ms 400]
 *                        [--model-down] [--busy-style gateway|legacy] [--no-opus] [--opus-loud-bytes 40]
 *                        [--no-auth-api] [--feishu] [--queue] [--no-agents-api] [--no-agents] [--captions]
 *                        [--no-memories-api] [--no-voiceprints]
 * Voiceprints (labs): /auth/voiceprints like the gateway (3 RIFF clips, base64; at most 5; a name containing 「不一致」
 * gets 422 speaker_samples_inconsistent for clip 2); a session started with one of them sends focus.state on and
 * user.focus snapshots while the user talks (user.text too, with --captions, as the real gateway does).
 * Memories: /auth/memories like the gateway (dedupe, 500 chars, legacy 403); a delegation session gets them injected,
 * and typed 「…什么语言」 is answered from them.
 * Optional server features: --captions streams {"type":"user.text","delta","final"} while the user talks; typed text
 * containing 「续接」 sends {"type":"session.continued","reason":"context_limit"}.
 * Remote delegation: GET /auth/agents lists MacBook-Pro (free), Mac-Studio (busy), dev-box (offline); a delegation
 * session plays the computer: speech or typed text runs a task (README read; "删" asks confirm.request; "慢" is a long
 * cancellable task; "离线" sends agent.offline; "断网" sends agent.reconnecting, then agent.online and the task's
 * card). --no-agents-api answers 404 like today's gateway.
 * Admin: invite LC-ADMIN-0001 makes a role=admin account; /admin/* follows the contract at the top of admin.js.
 * --queue: when full, hold new sockets and send {"type":"queue","position":n} until a slot frees (else: busy);
 *   after --queue-timeout-ms (60000, like the gateway's DUPLEX_QUEUE_TIMEOUT) send error queue_timeout and close 1013.
 * Admin monitor: /admin/sessions carries name, source, client (User-Agent: LiveCodeAndroid = app, Mozilla = web, else pi),
 *   mode, started_at, speaking and the recently ended sessions; GET /admin/sessions/{sid}/transcript?after=n returns the
 *   text entries (audited as admin.transcript.view). --no-monitor answers monitor_disabled, like DUPLEX_MONITOR=0.
 * Personal keys: GET /auth/keys returns the gateway's rows (created, expires, revoked, last_used); DELETE /auth/keys/{id}.
 * Page tools: a session with session_tools (the app's own open_view, read_help, ...) answers typed text by calling
 *   them: 「双工/duplex」 and 「哪些场景/which scenes」 read those Help topics, 「设置/settings」 opens Settings,
 *   「帮助/help/功能」 reads Help, 「声音/voice」 reads the settings; with a computer, 「网页/page」 builds a page in the temporary folder (the bundled blank starter,
 *   so the client switches to preview mode). delegation without agent_id is a call with page tools and no computer.
 *   「用他的音色说话 / in that voice」 switches to the clone voice and 「默认声音 / default voice」 back (change_setting); 「切换到… / switch to …」 naming a scene
 *   of change_setting's list (its name or title) moves the call there (change_setting scene). session.update (advertised in
 *   session.ready session_update; sessionUpdate: false leaves it out) swaps the page tools, answering
 *   session.continued tools_changed + session.updated, and a voice or voice_sample, answering session.updated.
 * Workspaces: /demo/workspaces serves the bundled starters read-only (bundled-workspaces.mjs), as serve.mjs does;
 *   MacBook-Pro and the server agent work in "blank". Folders added as workspaces (POST /control/workspaces, same origin)
 *   are kept in a scratch file in the system temp folder. /demo/service-calls serves the repo's 160 stores (as
 *   live.amphiondev.com does; --no-service-calls hides them) and /demo/prompt-template the serving prompt files.
 *   --anonymous-ws accepts a WebSocket without a credential (serve.mjs in front). --invites A,B,C replaces the
 *   preview invite codes. Those never run out: any number of sign-ins, no expiry, and a code always signs in to the
 *   same account, so a code handed to testers keeps working. Invites made in the admin console are single-use.
 *   then open http://localhost:8790/app/  (localhost counts as a secure context, so the mic works)
 *
 * Behaviour: serves this directory at /app/; GET /healthz (Bearer or access_token) 200/401/503;
 * WebSocket at / (or /v1/realtime, with Authorization: Bearer <SK> as well) with ?ticket= (one-time, from POST /auth/ws-ticket) or ?access_token= (an lck_ key or the legacy
 * --token). /auth/*: the phase A contract written at the top of auth.js (invites LC-TEST-0001..3, device code
 * WDJB-MJHT, refresh cookie lc_refresh on Path=/auth); --no-auth-api answers 404 there, like today's gateway. The microphone is the clock: one 80 ms frame per 1280 samples received.
 * When the user speaks and then pauses ~0.6 s, it "replies": echoes the utterance back (16 -> 48 kHz) or, if it
 * was short / typed, a tone melody, in 80 ms messages with reply.text deltas. Loud input for 3 frames during a
 * reply yields. stats every 2 s. Over capacity: {"type":"error","code":"busy"} and close 1013
 * (or, with --busy-style legacy, the single-session server's "another session is running").
 * Subprotocols: offered "livecode.opus.v1" is accepted (unless --no-opus) and then every binary message is one raw
 * Opus packet; Node has no Opus codec, so speech is judged by packet size (> --opus-loud-bytes mean over a frame)
 * and replies replay the user's own packets. Otherwise "livecode.pcm.v1" is echoed if offered, else none (PCM).
 */
import {createServer} from 'node:http';
import {createHash, randomBytes} from 'node:crypto';
import {readFile, stat} from 'node:fs/promises';
import {extname, join, normalize, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {openBundledWorkspaces} from './bundled-workspaces.mjs';
import {servingPrompts} from './serving-prompts.mjs';
import {assemblePrompt} from './prompt-template.js';

const WEB_DIR = resolve(fileURLToPath(new URL('.', import.meta.url)));
const FRAME = 1280; // 80 ms at 16 kHz
const PATCH = 3840; // 80 ms at 48 kHz, one per frame (what the real server sends, 7680 bytes)
const SPEECH_RMS = 0.02;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.mjs': 'application/javascript',
  '.css': 'text/css; charset=utf-8', '.webmanifest': 'application/manifest+json', '.json': 'application/json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
};

// ---- minimal RFC 6455 server side ----

class Socket {
  constructor(raw, head) {
    this.raw = raw;
    this.buffer = head?.length ? Buffer.from(head) : Buffer.alloc(0);
    this.fragments = [];
    this.open = true;
    this.handlers = {message: () => {}, close: () => {}};
    raw.setNoDelay(true);
    raw.on('data', data => {
      this.buffer = Buffer.concat([this.buffer, data]);
      this.parse();
    });
    raw.on('close', () => this.closed(1006));
    raw.on('error', () => this.closed(1006));
    if (this.buffer.length) queueMicrotask(() => this.parse());
  }

  on(type, fn) {
    this.handlers[type] = fn;
  }

  parse() {
    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (this.buffer.length < 4) return;
        len = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (this.buffer.length < 10) return;
        len = Number(this.buffer.readBigUInt64BE(2));
        offset = 10;
      }
      const masked = b1 & 0x80;
      const total = offset + (masked ? 4 : 0) + len;
      if (this.buffer.length < total) return;
      let payload = this.buffer.subarray(offset + (masked ? 4 : 0), total);
      if (masked) {
        const mask = this.buffer.subarray(offset, offset + 4);
        payload = Buffer.from(payload);
        for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i & 3];
      }
      this.buffer = this.buffer.subarray(total);
      this.frame(b0 & 0x80, b0 & 0x0f, payload);
    }
  }

  frame(fin, opcode, payload) {
    if (opcode === 0x8) {
      const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
      if (this.open) this.close(code === 1005 ? 1000 : code);
      this.closed(code);
      return;
    }
    if (opcode === 0x9) return this.write(0xa, payload);
    if (opcode === 0xa) return;
    if (opcode !== 0) this.fragments = [{opcode, payload}];
    else this.fragments.push({opcode, payload});
    if (!fin) return;
    const first = this.fragments[0];
    const data = Buffer.concat(this.fragments.map(f => f.payload));
    this.fragments = [];
    if (first) this.handlers.message(first.opcode === 0x1 ? data.toString('utf8') : data);
  }

  write(opcode, payload) {
    if (this.raw.destroyed) return;
    const len = payload.length;
    const header = len < 126 ? Buffer.alloc(2) : len < 65536 ? Buffer.alloc(4) : Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    if (len < 126) header[1] = len;
    else if (len < 65536) {
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    this.raw.write(Buffer.concat([header, payload]));
  }

  send(data) {
    if (!this.open) return;
    if (typeof data === 'string') this.write(0x1, Buffer.from(data, 'utf8'));
    else this.write(0x2, Buffer.from(data));
  }

  json(frame) {
    this.send(JSON.stringify(frame));
  }

  close(code = 1000, reason = '') {
    if (!this.open) return;
    this.open = false;
    const payload = Buffer.alloc(2 + Buffer.byteLength(reason));
    payload.writeUInt16BE(code, 0);
    payload.write(reason, 2);
    this.write(0x8, payload);
    setTimeout(() => this.raw.end(), 100).unref();
  }

  closed(code) {
    if (this.done) return;
    this.done = true;
    this.open = false;
    this.raw.destroy();
    this.handlers.close(code);
  }
}

// ---- the fake model ----

function rms(samples) {
  let sum = 0;
  for (const s of samples) sum += s * s;
  return samples.length ? Math.sqrt(sum / samples.length) : 0;
}

function upsample3(pcm16k) {
  const out = new Float32Array(pcm16k.length * 3);
  for (let i = 0; i < pcm16k.length; i += 1) {
    const a = pcm16k[i];
    const b = i + 1 < pcm16k.length ? pcm16k[i + 1] : a;
    out[3 * i] = a;
    out[3 * i + 1] = a + (b - a) / 3;
    out[3 * i + 2] = a + (2 * (b - a)) / 3;
  }
  return out;
}

function melody(seconds) {
  const out = new Float32Array(Math.round(seconds * 48000));
  const notes = [392, 440, 494, 523, 494, 440];
  const syllable = 0.22 * 48000;
  for (let i = 0; i < out.length; i += 1) {
    const n = Math.floor(i / syllable);
    const t = (i % syllable) / syllable;
    const env = Math.sin(Math.PI * t) ** 2;
    out[i] = 0.25 * env * Math.sin((2 * Math.PI * notes[n % notes.length] * i) / 48000);
  }
  return out;
}

function toPcm16(float) {
  const out = Buffer.alloc(float.length * 2);
  for (let i = 0; i < float.length; i += 1) {
    const v = Math.max(-1, Math.min(1, float[i]));
    out.writeInt16LE(Math.round(v < 0 ? v * 32768 : v * 32767), i * 2);
  }
  return out;
}

class MockSession {
  /** transport 'pcm': PCM16 both ways. 'opus': one raw Opus packet (20 ms) per message both ways; Node has no Opus
   *  codec, so loudness is judged by packet size (VBR) and replies replay the user's own packets (Opus packets
   *  decode at any output rate). */
  constructor(ws, start, options, transport = 'pcm') {
    this.ws = ws;
    this.mode = start.mode;
    this.memories = start.memories ?? [];
    this.focus = start.focus === true;
    this.focusTurn = 0;
    this.agent = start.agent;
    this.tools = new Set((start.session_tools ?? []).map(tool => tool?.name).filter(Boolean));
    this.toolDefs = Array.isArray(start.session_tools) ? start.session_tools : [];
    this.lang = start.prompt_language === 'zh' ? 'zh' : 'en';
    this.tasks = new Map(); // task_id -> {title, status, timers, confirm_id}
    this.delegations = 0;
    this.options = options;
    this.transport = transport;
    this.voice = start.voice;
    this.f = 0;
    this.pending = new Float32Array(0);
    this.packets = [];
    this.quietPackets = [];
    this.lastUtterance = undefined;
    this.speechFrames = 0;
    this.silentFrames = 0;
    this.utterance = [];
    this.reply = undefined;
    this.loudFrames = 0;
    this.lastStats = Date.now();
    this.frameTimes = [];
    this.replies = 0;
    this.texts = [];
    this.packetSizes = [];
  }

  audio(buffer, arrived) {
    if (this.transport === 'opus') {
      this.packets.push(Buffer.from(buffer));
      this.packetSizes.push(buffer.length);
      if (this.packets.length === 4) { // 4 x 20 ms = one 80 ms frame
        const packets = this.packets;
        this.packets = [];
        const mean = packets.reduce((n, p) => n + p.length, 0) / 4;
        this.timed(() => this.step({loud: mean > this.options.opusLoudBytes, packets}));
      }
    } else {
      const n = Math.floor(buffer.length / 2);
      const pcm = new Float32Array(this.pending.length + n);
      pcm.set(this.pending);
      for (let i = 0; i < n; i += 1) pcm[this.pending.length + i] = buffer.readInt16LE(i * 2) / 32768;
      let offset = 0;
      while (pcm.length - offset >= FRAME) {
        const frame = pcm.slice(offset, offset + FRAME);
        this.timed(() => this.step({loud: rms(frame) > SPEECH_RMS, pcm: frame}));
        offset += FRAME;
      }
      this.pending = pcm.slice(offset);
    }
    if (Date.now() - this.lastStats >= this.options.statsEveryMs) {
      this.lastStats = Date.now();
      const recent = this.frameTimes.slice(-50).sort((a, b) => a - b);
      this.ws.json({type: 'stats', frame: this.f, backlog_frames: 0, input_lag_ms: Date.now() - arrived,
        frame_ms_p50: Number((recent[recent.length >> 1] ?? 0).toFixed(1)),
        frame_ms_max: Number((recent[recent.length - 1] ?? 0).toFixed(1))});
    }
  }

  timed(fn) {
    const t0 = performance.now();
    fn();
    this.frameTimes.push(performance.now() - t0);
  }

  text(text, role = 'user') {
    if (role === 'tool') return this.toolResult(text);
    this.texts.push(text);
  }

  /**
   * session.update: page tools replace the call's own (the call goes on with a prompt that has them, as the model
   * server's continuation does) and/or a voice for the next replies; session.updated confirms each.
   */
  updateSession(frame) {
    const tools = frame.session_tools;
    const voice = frame.voice_sample ? 'clone' : frame.voice;
    if ((tools === undefined && !voice) || (tools !== undefined && (!Array.isArray(tools) || this.mode !== 'delegation'))
        || (frame.voice !== undefined && frame.voice_sample !== undefined)) {
      this.ws.json({type: 'error', code: 'session_update_invalid', message: 'session.update takes session_tools (delegation) or one voice'});
      return;
    }
    if (tools !== undefined) {
      this.toolDefs = tools;
      this.tools = new Set(tools.map(tool => tool?.name).filter(Boolean));
      this.ws.json({type: 'session.continued', reason: 'tools_changed', frame: this.f, context_tokens: 0});
      this.ws.json({type: 'session.updated', session_tools: [...this.tools], frame: this.f});
    }
    if (voice) {
      this.voice = voice;
      this.ws.json({type: 'session.updated', voice, frame: this.f});
    }
  }

  /** Typed text that one of the page's own tools answers: call it, as the model would. */
  pageTool(text) {
    const zh = /[\u4e00-\u9fff]/.test(text);
    const lang = zh ? 'zh' : 'en';
    // Pasted audio (app.js pasteVoice): the page has already changed the voice, so the reply says so.
    if (/^[（(](Pasted audio|粘贴的音频)/.test(text)) {
      this.say(zh ? '好的，现在就用这个声音和你说话。' : 'All right, this is my voice now.');
      return true;
    }
    const scene = this.tools.has('change_setting') ? this.sceneWanted(text) : undefined;
    const want = scene ? [scene, 'change_setting', {name: 'scene', value: scene}] : ([
      [/\u7528.{0,4}(\u97f3\u8272|\u58f0\u97f3)\u8bf4\u8bdd|in (?:this|that|their|his|her) voice|use (?:this|that) voice/i, 'change_setting', {name: 'voice', value: 'clone'}],
      [/default voice|默认(?:的)?(?:声音|音色)/i, 'change_setting', {name: 'voice', value: 'default'}],
      [/双工|duplex/i, 'read_help', {topic: 'duplex', lang}],
      [/哪些场景|什么场景|有什么场景|which scenes|what scenes/i, 'read_help', {topic: 'scenes', lang}],
      [/设置|settings/i, 'open_view', {view: 'settings', ...(/后端|backend/i.test(text) ? {section: 'backend'} : {})}],
      [/工作区|workspace/i, 'open_view', {view: 'workspace'}],
      [/帮助|help|功能|what can you do|能做什么/i, 'read_help', {topic: /委派|delegat/i.test(text) ? 'delegation' : 'overview', lang}],
      [/声音|音色|voice|配置/i, 'get_settings', {}],
    ].find(([pattern, name]) => pattern.test(text) && this.tools.has(name)) ?? this.ownTool(text, lang));
    if (!want) return false;
    const [, name, args] = want;
    this.pendingTool = {name, zh};
    this.ws.json({type: 'tool_call', frame: this.f, name, arguments: args,
      text: `<tool_call><function=${name}>${JSON.stringify(args)}</function></tool_call>`});
    this.say(zh ? '好的。' : 'Sure.');
    return true;
  }

  /** 「切换到… / switch to …」 naming a scene of change_setting's list, by its name or title: that scene's name. */
  sceneWanted(text) {
    if (!/切换到|切到|换到|switch to/i.test(text)) return undefined;
    const tool = this.toolDefs.find(t => t?.name === 'change_setting');
    const list = /scene: (.*?)\. delegation:/.exec(tool?.description ?? '')?.[1] ?? '';
    const lower = text.toLowerCase();
    // Each scene is a name with what it is in brackets: "fourhz (fourhz.ai, website)".
    for (const [, name, about] of list.matchAll(/([\w-]+)(?: \(([^)]*)\))?/g)) {
      if (name !== 'plain' && [name, ...(about ?? '').split(', ')].some(id => id && lower.includes(id.toLowerCase()))) return name;
    }
    return /普通|plain/i.test(text) ? 'plain' : undefined;
  }

  /** A workspace's own tool the text names, or one of whose choices it mentions ("dark" -> set_theme {theme: dark}). */
  ownTool(text, lang) {
    const lower = text.toLowerCase();
    const known = new Set(['open_view', 'get_settings', 'change_setting', 'read_help', 'show_page', 'read_page', 'search_site']);
    for (const tool of this.toolDefs.filter(tool => !known.has(tool?.name))) {
      const args = {};
      for (const [param, spec] of Object.entries(tool.parameters?.properties ?? {})) {
        const choice = (spec.enum ?? []).find(value => lower.includes(String(value).toLowerCase()));
        if (choice !== undefined) args[param] = choice;
        else if (spec.type === 'string' && (tool.parameters.required ?? []).includes(param)) args[param] = text;
      }
      if (lower.includes(tool.name.toLowerCase()) || Object.keys(args).some(param => args[param] !== text)) return [null, tool.name, args];
    }
    return undefined;
  }

  /** The page ran a tool: say what came back. */
  toolResult(text) {
    const pending = this.pendingTool;
    this.pendingTool = undefined;
    if (!pending) return;
    // An agent on the page's computer did it (serve.mjs, local-agents.mjs): say how it ended.
    if (pending.name === 'delegate' && text.startsWith('result done')) {
      return this.say(pending.zh ? '做好了。' : `Done. ${text.split('\n').slice(1).join(' ').slice(0, 80)}`);
    }
    if (pending.name === 'delegate' && text === 'result stopped') return this.say(pending.zh ? '停下了。' : 'Stopped.');
    if (pending.name === 'delegate') return this.say(pending.zh ? '这次通话没有开委派，所以我做不了网页。你可以在对话页打开「委派能力」再试。'
      : 'Delegation is off for this call, so I cannot build that. Turn on Delegation ability in Chat and try again.');
    let result;
    try {
      result = JSON.parse(text);
    } catch {
      return this.say(pending.zh ? '这个现在做不了。' : 'That did not work just now.');
    }
    if (result.ok === false) return this.say(pending.zh ? `没成功：${result.error}` : `That did not work: ${result.error}`);
    const zh = pending.zh;
    if (pending.name === 'read_help') {
      const scenes = (result.scenes ?? []).map(scene => scene.title).join(zh ? '、' : ', ');
      return this.say(`${result.say ?? ''}${scenes ? (zh ? `现在有：${scenes}。` : ` Right now there are: ${scenes}.`) : ''}`);
    }
    if (pending.name === 'get_settings') return this.say(zh ? `委派${result.delegation === 'on' ? '已开启' : '未开启'}。`
      : `Delegation is ${result.delegation}.`);
    if (!['open_view', 'read_help', 'get_settings'].includes(pending.name)) return this.say(zh ? `好了，${pending.name} 已经完成。` : `Done: ${pending.name} worked.`);
    this.say(zh ? '打开了。' : 'It is open.');
  }

  step(frame) {
    this.f += 1;
    if (!frame.loud && frame.packets) {
      this.quietPackets.push(...frame.packets);
      this.quietPackets = this.quietPackets.slice(-80);
    }
    if (this.reply) {
      this.loudFrames = frame.loud ? this.loudFrames + 1 : 0;
      if (this.loudFrames >= 3 && this.reply.sent > 0) {
        this.ws.json({type: 'yield', frame: this.f, prob: 0.9});
        this.endReply('yield');
        this.utterance = [frame];
        this.speechFrames = 1;
        this.silentFrames = 0;
        return;
      }
      this.speak();
      return;
    }
    if (this.texts.length) {
      const text = this.texts.shift();
      if (/续接/.test(text)) return this.ws.json({type: 'session.continued', reason: 'context_limit'});
      if (this.tools.size && this.pageTool(text)) return;
      if (this.agent) return this.delegate(text);
      if (/网页|page|做一个|build/i.test(text) && this.tools.size) {
        // no computer on this call: the model hands it off anyway, and the page answers that delegation is off
        this.pendingTool = {name: 'delegate', zh: /[\u4e00-\u9fff]/.test(text)};
        this.ws.json({type: 'tool_call', frame: this.f, name: 'delegate', arguments: {kind: 'task', text}});
        return;
      }
      return this.startReply(this.tones(1.6), `你输入的是：「${text}」。这是模拟服务器的回复。`);
    }
    if (frame.loud) {
      this.speechFrames += 1;
      this.silentFrames = 0;
      this.utterance.push(frame);
      // optional user captions: the line grows while the user talks (a real server would transcribe)
      if (this.focus && this.speechFrames % 3 === 0) {
        const line = '这是声纹识别出的你的话。';
        this.focusAt = Math.min(line.length, (this.focusAt ?? 0) + 2);
        this.ws.json({type: 'user.focus', turn: this.focusTurn, text: line.slice(0, this.focusAt), final: false});
      }
      if (this.options.userCaptions && this.speechFrames % 3 === 0) {
        const line = '这是模拟服务器给出的用户字幕。';
        const at = this.captionAt ?? 0;
        if (at < line.length) {
          this.ws.json({type: 'user.text', delta: line.slice(at, at + 2), final: false});
          this.captionAt = at + 2;
        }
      }
    } else if (this.speechFrames > 0) {
      this.silentFrames += 1;
      this.utterance.push(frame);
      if (this.silentFrames >= 8) {
        const spoken = this.speechFrames;
        if (this.options.userCaptions && this.captionAt) this.ws.json({type: 'user.text', delta: '', final: true});
        if (this.focus && this.focusAt) {
          this.ws.json({type: 'user.focus', turn: this.focusTurn, text: '这是声纹识别出的你的话。', final: true});
          this.focusTurn += 1;
          this.focusAt = 0;
        }
        this.captionAt = 0;
        const frames = this.utterance.slice(0, 75); // at most 6 s of echo
        this.utterance = [];
        this.speechFrames = 0;
        this.silentFrames = 0;
        if (spoken < 2) return; // a click, not speech
        const seconds = ((spoken * 80) / 1000).toFixed(1);
        let reply;
        if (spoken < 6) reply = this.tones(1.4);
        else if (this.transport === 'opus') reply = {packets: frames.flatMap(f => f.packets)};
        else {
          const pcm = new Float32Array(frames.length * FRAME);
          frames.forEach((f, i) => pcm.set(f.pcm, i * FRAME));
          reply = {pcm: upsample3(pcm)};
        }
        if (reply.packets) this.lastUtterance = reply.packets;
        if (this.agent) return this.delegate(this.delegations % 2 ? '删掉 tmp 目录' : '看一下 README 第一行');
        this.startReply(reply, `收到，你刚才说了大约 ${seconds} 秒。我是模拟服务器，正在用回声回答你。`);
      }
    }
  }

  /** Something to "say" without an utterance: a melody (PCM) or replayed packets (Opus). */
  tones(seconds) {
    if (this.transport !== 'opus') return {pcm: melody(seconds)};
    const source = this.lastUtterance ?? this.quietPackets;
    const n = Math.round(seconds * 50);
    return {packets: source.length ? Array.from({length: n}, (_, i) => source[i % source.length]) : []};
  }

  // ---- the computer's side of remote delegation (REMOTE-DELEGATION.md), played by the mock ----

  say(text) {
    if (this.reply) this.endReply('next_reply');
    this.startReply(this.tones(Math.min(4, 0.6 + text.length * 0.08)), text);
  }

  later(task, ms, fn) {
    const timer = setTimeout(() => {
      task.timers.delete(timer);
      if (this.ws.open) fn();
    }, ms);
    timer.unref?.();
    task.timers.add(timer);
  }

  /** `extra`: the optional card fields a newer computer sends (steps, files, output, summary). */
  update(task, status, detail, extra = {}) {
    task.status = status;
    this.ws.json({type: 'task.update', session_id: this.sid, task_id: task.id, status, title: task.title, detail, ...extra});
  }

  /** What the model would delegate for this request; the computer then reports progress like a Pi would. */
  delegate(request) {
    if (/什么语言|记得/.test(request)) // a question, not a task: answered from the injected memories
      return this.say(this.memories.length ? `你说过：${this.memories[0]}` : '这个我还不知道，你可以告诉我。');
    this.delegations += 1;
    if (/断网/.test(request)) {
      // like the gateway when the computer drops and comes back within the grace
      this.ws.json({type: 'agent.reconnecting'});
      setTimeout(() => this.ws.json({type: 'agent.online'}), 300);
      return this.say('电脑网络断了一下，我在等它重连。');
    }
    if (/离线|offline/.test(request)) {
      // like the gateway: agent.offline, then task.update failed for whatever was still open (sent twice here
      // on purpose, so clients prove they handle duplicates)
      this.ws.json({type: 'agent.offline'});
      for (const task of this.tasks.values()) {
        for (const t of task.timers) clearTimeout(t);
        if (['running', 'needs_confirm'].includes(task.status)) {
          this.update(task, 'failed', '电脑已离线');
          this.update(task, 'failed', '电脑已离线');
        }
      }
      this.ws.json({type: 'agent.offline'});
      return this.say('电脑断开了，刚才的任务没有完成。通话还在，你可以继续问我。');
    }
    const task = {id: `t_${this.delegations}`, timers: new Set(), title: '', status: ''};
    this.tasks.set(task.id, task);
    const call = text => this.ws.json({type: 'tool_call', frame: this.f, name: 'delegate',
      arguments: {kind: 'task', text}, text: `<tool_call><function=delegate><parameter=text>${text}</parameter></function></tool_call>`});
    if (/删|delete|rm/.test(request)) {
      task.title = '删除 tmp 目录';
      call('删掉 tmp 目录');
      this.say('好的，这个操作需要你在手机上确认。');
      task.confirm = `c_${task.id}`;
      this.update(task, 'needs_confirm', '等待手机确认：将删除工作区内的 tmp 目录');
      this.ws.json({type: 'confirm.request', session_id: this.sid, task_id: task.id, confirm_id: task.confirm,
        summary: '将要执行：rm -rf tmp（工作区 liveCode 内，12 个文件）'});
      this.later(task, this.options.confirmTimeoutMs, () => task.status === 'needs_confirm' && this.confirmed(task.confirm, false, true));
      return;
    }
    if (/慢|slow|长/.test(request)) {
      task.title = '运行全部测试';
      call('运行全部测试');
      this.say('好的，开始运行测试，可能要一会儿。');
      const steps = [{kind: 'run', text: '运行 npm test'}];
      this.update(task, 'running', '正在运行 npm test…', {steps});
      for (let i = 1; i <= 30; i += 1) {
        this.later(task, i * 1000, () => this.update(task, 'running', `已完成 ${i * 7} / 210 个测试`, {steps,
          output: Array.from({length: Math.min(i, 20)}, (_, k) => `✓ tests/case-${i * 7 - k}.test.ts`).reverse().join('\n')}));
      }
      return;
    }
    if (/网页|page|做一个|build/i.test(request)) {
      // The temporary folder is the bundled blank starter here: its page is what the preview shows when this is done.
      task.title = '做一个个人主页';
      call('在临时目录里做一个个人主页');
      this.say('好的，我让后端在临时目录里做一个网页，做好就给你预览。');
      const steps = [{kind: 'other', text: '新建临时目录'}];
      this.update(task, 'running', '', {steps});
      this.later(task, 700, () => {
        steps.push({kind: 'edit', text: '新建 index.html +48'});
        this.update(task, 'running', '', {steps, files: [{path: 'index.html', added: 48, removed: 0}],
          output: '<!doctype html>\n<html lang="zh-CN">\n<head>\n  <meta charset="utf-8">\n  <title>我的主页</title>'});
      });
      this.later(task, 1400, () => {
        steps.push({kind: 'edit', text: '新建 style.css +36'});
        this.update(task, 'running', '', {steps, files: [{path: 'index.html', added: 48, removed: 0}, {path: 'style.css', added: 36, removed: 0}]});
      });
      this.later(task, 2100, () => {
        const summary = '在临时目录里做好了个人主页：index.html 和 style.css，已在预览中打开。';
        this.update(task, 'done', summary, {steps, files: [{path: 'index.html', added: 48, removed: 0}, {path: 'style.css', added: 36, removed: 0}], summary});
        this.say('网页做好了，已经在预览里打开，你看看。');
      });
      return;
    }
    if (/加|add|改|函数/.test(request)) {
      task.title = '在 utils.js 里加 add 函数';
      call('在 utils.js 里加一个 add 函数');
      this.say('好的，我让电脑改一下 utils.js。');
      const steps = [{kind: 'read', text: '读 utils.js'}];
      this.update(task, 'running', '', {steps});
      this.later(task, 600, () => {
        steps.push({kind: 'edit', text: '编辑 utils.js +4 −1'});
        this.update(task, 'running', '', {steps, files: [{path: 'utils.js', added: 4, removed: 1}]});
      });
      this.later(task, 1200, () => {
        steps.push({kind: 'run', text: '运行 npm test：通过'});
        this.update(task, 'running', '', {steps, files: [{path: 'utils.js', added: 4, removed: 1}],
          output: '> demo@1.0.0 test\n> node --test\n✔ add (0.8ms)\n✔ greet (0.2ms)\nℹ tests 2\nℹ pass 2\nℹ fail 0'});
      });
      this.later(task, 1800, () => {
        const summary = '已在 utils.js 中添加 add(a, b)，返回两个数的和，并加入导出；npm test 2 项通过。';
        this.update(task, 'done', summary, {steps, files: [{path: 'utils.js', added: 4, removed: 1}],
          output: 'ℹ tests 2\nℹ pass 2\nℹ fail 0', summary});
        this.say('改好了，add 函数已经加上并导出，测试也通过了。');
      });
      return;
    }
    task.title = '读取 README';
    call('看一下 README 第一行');
    this.say('好的，我让电脑看一下 README。');
    this.update(task, 'running', '正在打开 README.md…', {steps: [{kind: 'read', text: '读 README.md'}]});
    this.later(task, 900, () => this.update(task, 'running', '已读取 3 行'));
    this.later(task, 1800, () => {
      this.update(task, 'done', 'README.md 第一行：# AmphionLive-1', {steps: [{kind: 'read', text: '读 README.md'}],
        summary: 'README.md 第一行：# AmphionLive-1'});
      this.say('README 的第一行是：AmphionLive-1。');
    });
  }

  confirmed(confirmId, approve, timedOut = false) {
    const task = [...this.tasks.values()].find(t => t.confirm === confirmId && t.status === 'needs_confirm');
    if (!task) return;
    if (!approve) {
      this.update(task, 'stopped', timedOut ? '120 秒内没有确认，已取消' : '你拒绝了这个操作，已取消');
      return this.say('好的，已经取消，没有删除任何文件。');
    }
    this.update(task, 'running', '正在删除 tmp…');
    this.later(task, 900, () => {
      this.update(task, 'done', '已删除 tmp 目录（12 个文件）');
      this.say('tmp 目录已经删掉了。');
    });
  }

  cancel(taskId) {
    const task = this.tasks.get(taskId);
    if (!task || !['running', 'needs_confirm'].includes(task.status)) return;
    for (const t of task.timers) clearTimeout(t);
    task.timers.clear();
    this.update(task, 'stopped', '已按你的要求停止');
    this.say('好的，已经停下了。');
  }

  close() {
    for (const task of this.tasks.values()) for (const t of task.timers) clearTimeout(t);
  }

  startReply(audio, text) {
    this.replies += 1;
    const frames = audio.packets ? Math.ceil(audio.packets.length / 4) : Math.ceil(audio.pcm.length / PATCH);
    this.reply = {audio, text, sent: 0, chars: 0, patches: Math.max(frames, 8)};
    this.loudFrames = 0;
    this.ws.json({type: 'reply.started', frame: this.f});
  }

  speak() {
    const r = this.reply;
    if (r.audio.packets) {
      for (const packet of r.audio.packets.slice(r.sent * 4, r.sent * 4 + 4)) this.ws.send(packet);
    } else {
      const start = r.sent * PATCH;
      const patch = new Float32Array(PATCH);
      patch.set(r.audio.pcm.subarray(start, Math.min(start + PATCH, r.audio.pcm.length)));
      this.ws.send(toPcm16(patch));
    }
    r.sent += 1;
    const target = Math.ceil((r.text.length * r.sent) / r.patches);
    if (target > r.chars) {
      this.ws.json({type: 'reply.text', frame: this.f, delta: r.text.slice(r.chars, target)});
      r.chars = target;
    }
    if (r.sent >= r.patches) this.endReply('eos');
  }

  endReply(reason) {
    const r = this.reply;
    this.reply = undefined;
    this.ws.json({type: 'reply.done', frame: this.f, reason, text: r.text.slice(0, r.chars)});
  }
}

// ---- phase A auth (AUTH-DESIGN.md), as the client expects it (see auth.js) ----

const COOKIE = '__Secure-livecode_refresh';

/**
 * The gateway's admin monitor (monitor.py), same rules: user.text finals, replies (interrupted by yield), typed
 * input.text, delegation tool_call and task.update; per-session entry / byte caps; ended sessions kept for
 * keepSeconds, at most maxSessions. Text only, memory only.
 */
class MockTranscript {
  constructor(entry, mode, client, limits) {
    Object.assign(this, {sid: entry.sid, user: entry.user, client, mode, codec: entry.codec, limits,
      started: Date.now() / 1000, ended: null, endReason: null, entries: [], seq: 0, bytes: 0, dropped: 0,
      reply: null, cut: null, heard: [], heardAt: 0, tasks: new Map()});
  }

  add(role, kind, text, extra = {}) {
    const entry = {seq: ++this.seq, ts: Date.now() / 1000, role, kind, text: String(text).slice(0, 8000), ...extra};
    const size = Buffer.byteLength(entry.text) + 64;
    this.entries.push([entry, size]);
    this.bytes += size;
    while (this.entries.length && (this.entries.length > this.limits.maxEntries || this.bytes > this.limits.maxBytes)) {
      this.bytes -= this.entries.shift()[1];
      this.dropped += 1;
    }
    return entry;
  }

  finishReply(text, interrupted = false) {
    if (!this.reply) return null;
    const line = (text?.trim() ? text : this.reply.parts.join('')).trim();
    const entry = line || interrupted || this.reply.interrupted
      ? this.add('assistant', 'reply', line, {interrupted: interrupted || this.reply.interrupted}) : null;
    this.reply = null;
    return entry;
  }

  model(frame) {
    switch (frame?.type) {
      case 'reply.started':
        this.finishReply();
        this.reply = {parts: [], interrupted: false};
        this.cut = null;
        return;
      case 'reply.text':
        this.reply ??= {parts: [], interrupted: false};
        if (typeof frame.delta === 'string') this.reply.parts.push(frame.delta);
        return;
      case 'yield':
        if (this.reply) this.cut = this.finishReply(undefined, true);
        return;
      case 'reply.done':
        if (!this.reply && this.cut) {
          if (frame.text?.trim()) this.cut.text = frame.text.trim();
          this.cut = null;
          return;
        }
        if (!this.reply && frame.text?.trim()) this.reply = {parts: [], interrupted: false};
        this.finishReply(frame.text, frame.reason === 'yield');
        return;
      case 'user.text':
        if (frame.delta) this.heard.push(frame.delta);
        this.heardAt = Date.now();
        if (frame.final) {
          const line = (frame.text?.trim() ? frame.text : this.heard.join('')).trim();
          this.heard = [];
          this.heardAt = 0;
          if (line) this.add('user', 'speech', line);
        }
        return;
      case 'tool_call': {
        const args = frame.arguments ?? {};
        const summary = ['task', 'text', 'description', 'prompt'].map(k => args[k]).find(v => typeof v === 'string' && v.trim()) ?? '';
        this.add('tool', 'tool_call', frame.name === 'memory' && args.op ? `${args.op} ${summary}` : summary, {name: frame.name ?? 'tool'});
        return;
      }
      case 'task.update':
        if (this.tasks.get(frame.task_id) === frame.status) return;
        this.tasks.set(frame.task_id, frame.status);
        this.add('task', 'task', frame.title ?? '', {task_id: frame.task_id, status: frame.status});
        return;
      default:
    }
  }

  typed(frame) {
    if ((frame.role ?? 'user') === 'user' && typeof frame.text === 'string' && frame.text.trim()) this.add('user', 'typed', frame.text.trim());
  }

  speaking() {
    if (this.ended) return null;
    if (this.reply) return 'assistant';
    return this.heardAt && Date.now() - this.heardAt < 2000 ? 'user' : null;
  }

  summary() {
    return {sid: this.sid, user: this.user, client: this.client, mode: this.mode, codec: this.codec, started_at: this.started,
      ended_at: this.ended, duration_s: Math.round(((this.ended ?? Date.now() / 1000) - this.started) * 10) / 10,
      end_reason: this.endReason, live: !this.ended, speaking: this.speaking(), entries: this.entries.length,
      last_seq: this.seq, dropped: this.dropped};
  }
}

class MockMonitor {
  constructor(options) {
    this.enabled = options.monitor !== false;
    this.keepSeconds = options.monitorKeepSeconds ?? 86400;
    this.maxSessions = options.monitorMaxSessions ?? 200;
    this.limits = {maxEntries: options.monitorMaxEntries ?? 500, maxBytes: options.monitorMaxBytes ?? 204800};
    this.live = new Map();
    this.recent = new Map();
  }

  config() {
    return {enabled: this.enabled, keep_seconds: this.keepSeconds, max_sessions: this.maxSessions,
      max_entries: this.limits.maxEntries, max_bytes: this.limits.maxBytes};
  }

  open(entry, mode, client) {
    if (!this.enabled) return undefined;
    const t = new MockTranscript(entry, mode, client, this.limits);
    this.live.set(entry.sid, t);
    return t;
  }

  close(t, reason) {
    if (!t || t.ended) return;
    t.finishReply();
    t.ended = Date.now() / 1000;
    t.endReason = reason;
    this.live.delete(t.sid);
    this.recent.set(t.sid, t);
    this.prune();
  }

  prune() {
    const cutoff = Date.now() / 1000 - this.keepSeconds;
    for (const [sid, t] of this.recent) {
      if (this.recent.size > this.maxSessions || t.ended < cutoff) this.recent.delete(sid);
      else break;
    }
  }

  get(sid) {
    this.prune();
    return this.live.get(sid) ?? this.recent.get(sid);
  }
}

/** web | app | pi from the handshake's User-Agent, like monitor.py client_kind. */
export function clientKind(userAgent = '') {
  if (/LiveCodeAndroid/.test(userAgent)) return 'app';
  return /Mozilla\//.test(userAgent) ? 'web' : 'pi';
}

class MockAuth {
  constructor(options) {
    this.options = options;
    this.users = new Map(); // id -> {id, display_name}
    this.access = new Map(); // token -> {user, exp}
    this.refresh = new Map(); // token -> {user, session}
    this.sessions = new Map(); // id -> {id, user, kind, name, expires_at}
    this.keys = new Map(); // key -> {id, user, name, created, expires, revoked, last_used} (epoch seconds, like api_keys)
    this.tickets = new Map(); // ticket -> {user, exp}
    this.invites = new Map(); // code -> {id, label, created, expires, max_uses, uses, max_sessions, daily_seconds, revoked}
    const now = Date.now() / 1000;
    // Preview invites persist: they do not expire or run out, and `user` is the account the code signs in to.
    for (const code of options.invites)
      this.invites.set(code, {id: `i_${code.slice(-4)}`, label: code.includes('ADMIN') ? '管理员' : '测试', created: now,
        expires: now + 3650 * 86400, max_uses: 9999, uses: 0, max_sessions: 2, daily_seconds: 0, revoked: null, deleted: null,
        role: code.includes('ADMIN') ? 'admin' : 'user', persistent: true, user: undefined});
    this.audit = [];
    this.monitor = new MockMonitor(options);
    this.agents = new Map(); // user -> [{agent_id, name, workspace, online, busy, last_seen}]
    this.hosted = new Map();
    this.memories = new Map(); // user -> [{id, text, created, source, last_used}] newest first
    this.memoryIds = 0;
    this.voiceprints = new Map(); // user -> [{id, name, created}] oldest first
    this.live = () => []; // set by the server: the WebSocket sessions in progress
    this.queued = () => [];
    this.deviceCodes = new Map(options.deviceCodes.map(code => [code, 'pending']));
    this.deviceGrants = new Map(); // device_code -> {user_code, client_name, expires, interval, last_poll}: /auth/device/code
    this.ids = 0;
    this.stats = {redeemed: 0, refreshed: 0, tickets: 0, ticketsUsed: 0, approvals: []};
  }

  id(prefix) {
    return `${prefix}${++this.ids}${randomBytes(4).toString('hex')}`;
  }

  /** Who a Bearer / query credential belongs to: an access token, an lck_ key or the legacy shared token. */
  who(credential) {
    if (!credential) return undefined;
    const access = this.access.get(credential);
    const active = id => (this.users.get(id)?.status ?? 'active') === 'active' ? id : undefined;
    if (access && access.exp > Date.now()) return active(access.user);
    const key = this.keys.get(credential);
    if (key) {
      if (key.revoked || key.expires < Date.now() / 1000) return undefined;
      key.last_used = Date.now() / 1000;
      return active(key.user);
    }
    if (credential === this.options.token) return 'legacy';
    return undefined;
  }

  issue(user, res, session) {
    const access = `at_${randomBytes(18).toString('hex')}`;
    const refresh = `rt_${randomBytes(18).toString('hex')}`;
    this.access.set(access, {user, exp: Date.now() + this.options.accessTtlMs});
    this.refresh.set(refresh, {user, session});
    res.setHeader('Set-Cookie', `${COOKIE}=${refresh}; HttpOnly; Secure; SameSite=Strict; Path=/auth; Max-Age=2592000`);
    return {ok: true, access_token: access, token_type: 'Bearer', expires_in: Math.round(this.options.accessTtlMs / 1000),
      user: this.users.get(user)};
  }

  /** Tokens for a host (device sign-in, refresh from the body): the refresh token in the reply, no cookie. */
  issueInBody(user, session) {
    const access = `at_${randomBytes(18).toString('hex')}`;
    const refresh = `rt_${randomBytes(18).toString('hex')}`;
    this.access.set(access, {user, exp: Date.now() + this.options.accessTtlMs});
    this.refresh.set(refresh, {user, session});
    return {ok: true, access_token: access, refresh_token: refresh, token_type: 'Bearer',
      expires_in: Math.round(this.options.accessTtlMs / 1000), user: this.users.get(user)};
  }

  async handle(req, res, url) {
    const send = (status, body, extra = {}) => {
      res.writeHead(status, {'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra});
      res.end(JSON.stringify(body));
    };
    if (!this.options.authApi) return send(404, {ok: false, error: 'not_found'});
    const origin = req.headers.origin;
    if (req.method !== 'GET' && origin && origin !== `http://${req.headers.host}`) return send(403, {ok: false, error: 'origin_not_allowed'});
    const path = url.pathname;
    const body = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await readJson(req) : {};
    const bearer = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : undefined;
    const user = this.who(bearer);
    const cookie = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(req.headers.cookie ?? '')?.[1];

    if (path === '/auth/methods' && req.method === 'GET') return send(200, {ok: true, feishu: this.options.feishu, invite: true});
    if (path === '/auth/feishu/start') {
      if (!this.options.feishu) return send(404, {error: 'not_found'});
      res.writeHead(302, {Location: '/app/?loginError=unavailable'});
      return res.end();
    }
    if (path === '/auth/invite/redeem' && req.method === 'POST') {
      const code = String(body.code ?? '').toUpperCase();
      const name = String(body.display_name ?? '').trim();
      if (!name) return send(400, {ok: false, error: 'display_name_required'});
      const inv = this.invites.get(code);
      if (!inv || inv.revoked || inv.uses >= inv.max_uses || inv.expires < Date.now() / 1000)
        return send(400, {ok: false, error: 'invalid_invite'});
      inv.uses += 1;
      // A persistent code signs in to its account again (under the name given this time); others make a new one.
      let id = inv.persistent && this.users.has(inv.user) ? inv.user : undefined;
      if (id) this.users.get(id).display_name = name;
      else {
        id = this.id('u');
        this.users.set(id, {id, display_name: name, source: 'invite', status: 'active', role: inv.role ?? 'user',
          max_sessions: inv.max_sessions, daily_seconds: inv.daily_seconds, created: Date.now() / 1000});
        if (inv.persistent) inv.user = id;
      }
      this.log(id, 'invite.redeem', id, {invite_id: inv.id});
      const session = this.id('s');
      this.sessions.set(session, {family: session, user: id, client: body.client ?? 'web', label: body.client ?? 'web',
        expires: Date.now() / 1000 + 30 * 86400});
      this.stats.redeemed += 1;
      return send(200, this.issue(id, res, session));
    }
    // A host signs in like a TV (RFC 8628), as the gateway does: it asks for a code, the person approves the code
    // on a signed-in page, the host polls until then and gets a refresh token in the body (never a cookie).
    if (path === '/auth/device/code' && req.method === 'POST') {
      const deviceCode = `lcd_${randomBytes(24).toString('base64url')}`;
      const raw = randomBytes(8).toString('hex').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8).padEnd(8, 'X');
      const userCode = `${raw.slice(0, 4)}-${raw.slice(4)}`;
      const interval = this.options.deviceInterval ?? 5;
      this.deviceGrants.set(deviceCode, {user_code: userCode, client_name: String(body.client_name ?? 'pi').slice(0, 64),
        expires: Date.now() / 1000 + 600, interval, last_poll: 0});
      this.deviceCodes.set(userCode, 'pending');
      const base = `http://${req.headers.host}`;
      return send(200, {ok: true, device_code: deviceCode, user_code: userCode, expires_in: 600, interval,
        verification_uri: `${base}/app/device`, verification_uri_complete: `${base}/app/device?code=${userCode}`});
    }
    if (path === '/auth/device/token' && req.method === 'POST') {
      const grant = this.deviceGrants.get(String(body.device_code ?? ''));
      if (!grant) return send(400, {ok: false, error: 'invalid_grant'});
      const now = Date.now() / 1000;
      if (grant.expires < now) return send(400, {ok: false, error: 'expired_token'});
      if (grant.last_poll && now - grant.last_poll < grant.interval) {
        grant.last_poll = now;
        grant.interval += 5;
        return send(400, {ok: false, error: 'slow_down'});
      }
      grant.last_poll = now;
      const status = this.deviceCodes.get(grant.user_code);
      if (status === 'pending') return send(400, {ok: false, error: 'authorization_pending'});
      if (status !== 'approved' || !grant.user) return send(400, {ok: false, error: 'access_denied'});
      this.deviceGrants.delete(String(body.device_code));
      const session = this.id('s');
      this.sessions.set(session, {family: session, user: grant.user, client: 'pi', label: grant.client_name,
        expires: now + 30 * 86400});
      return send(200, this.issueInBody(grant.user, session));
    }
    if (path === '/auth/refresh' && req.method === 'POST') {
      // The browser's token comes in its cookie; a host's in the body, and its new one goes back in the body.
      const fromBody = !cookie && typeof body.refresh_token === 'string';
      const token = fromBody ? body.refresh_token : cookie;
      const entry = token && this.refresh.get(token);
      if (!entry) return send(401, {ok: false, error: 'missing_token'});
      this.refresh.delete(token); // rotation
      this.stats.refreshed += 1;
      return send(200, fromBody ? this.issueInBody(entry.user, entry.session) : this.issue(entry.user, res, entry.session));
    }
    if (path === '/auth/logout' && req.method === 'POST') {
      const entry = cookie && this.refresh.get(cookie);
      if (entry) {
        this.refresh.delete(cookie);
        this.sessions.delete(entry.session);
      }
      return send(200, {ok: true}, {'Set-Cookie': `${COOKIE}=; HttpOnly; Secure; SameSite=Strict; Path=/auth; Max-Age=0`});
    }
    if (!user) return send(401, {ok: false, error: bearer ? 'invalid_token' : 'missing_token'});
    if (path === '/v1/models' && req.method === 'GET') return send(200, {object: 'list',
      base_url: `http://${req.headers.host}/v1`, data: [{id: 'flexislm', object: 'model',
        protocol: 'flexislm.realtime.v1', endpoint: `ws://${req.headers.host}/v1/realtime?model=flexislm`}]});
    if (path.startsWith('/admin/')) {
      if (!this.access.has(bearer)) return send(403, {ok: false, error: 'access_token_required'});
      if (this.users.get(user)?.role !== 'admin') return send(403, {ok: false, error: 'not_admin'});
      return this.admin(req, url, body, user, send);
    }
    const accountOnly = ['/auth/keys', '/auth/sessions', '/auth/device', '/auth/device/approve'];
    if ((accountOnly.includes(path) || path.startsWith('/auth/sessions/') || path.startsWith('/auth/keys/')) &&
      !this.access.has(bearer))
      return send(403, {ok: false, error: 'access_token_required'});
    if (path === '/auth/ws-ticket' && req.method === 'POST') {
      const ticket = `lct_${randomBytes(24).toString('base64url')}`;
      this.tickets.set(ticket, {user, exp: Date.now() + 60000});
      this.stats.tickets += 1;
      return send(200, {ok: true, ticket, expires_in: 60});
    }
    if (path === '/auth/memories' || path.startsWith('/auth/memories/')) {
      if (!this.options.memoriesApi) return send(404, {ok: false, error: 'not_found'});
      if (user === 'legacy') return send(403, {ok: false, error: 'memories_require_account'});
      const mine = this.memoriesOf(user);
      if (path === '/auth/memories' && req.method === 'GET')
        return send(200, {ok: true, memories: mine, limit: 200, max_chars: 500, prompt_budget_chars: 1200, prompt_max_items: 30});
      if (path === '/auth/memories' && req.method === 'POST') {
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!text) return send(400, {ok: false, error: 'text_required'});
        if (text.length > 500) return send(400, {ok: false, error: 'text_too_long'});
        const same = mine.find(m => m.text === text);
        if (same) return send(200, {ok: true, memory: same, created: false});
        const memory = {id: ++this.memoryIds, text, created: Date.now() / 1000, source: 'user', last_used: null};
        mine.unshift(memory);
        if (mine.length > 200) mine.pop();
        return send(200, {ok: true, memory, created: true});
      }
      if (path === '/auth/memories' && req.method === 'DELETE') {
        const deleted = mine.length;
        mine.length = 0;
        return send(200, {ok: true, deleted});
      }
      const at = mine.findIndex(m => String(m.id) === decodeURIComponent(path.split('/').pop()));
      if (req.method === 'DELETE') {
        if (at < 0) return send(404, {ok: false, error: 'not_found'});
        mine.splice(at, 1);
        return send(200, {ok: true});
      }
      return send(404, {ok: false, error: 'not_found'});
    }
    if (path === '/auth/voiceprints' || path.startsWith('/auth/voiceprints/')) {
      if (user === 'legacy') return send(403, {ok: false, error: 'memories_require_account'});
      const mine = this.voiceprintsOf(user);
      const available = this.options.voiceprints;
      if (path === '/auth/voiceprints' && req.method === 'GET') return send(200, {ok: true, available, max: 5, voiceprints: mine});
      if (!available) return send(503, {ok: false, error: 'voiceprint_unavailable'});
      if (path === '/auth/voiceprints' && req.method === 'POST') {
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (!name || name.length > 20) return send(400, {ok: false, error: 'name_required'});
        const clips = Array.isArray(body.clips) ? body.clips : [];
        if (clips.length !== 3 || !clips.every(c => typeof c === 'string' && Buffer.from(c, 'base64').subarray(0, 4).toString() === 'RIFF'))
          return send(400, {ok: false, error: 'clips_required'});
        if (mine.length >= 5) return send(409, {ok: false, error: 'voiceprint_limit'});
        await new Promise(r => setTimeout(r, 600)); // the real service takes a moment
        if (name.includes('不一致')) return send(422, {ok: false, error: 'speaker_samples_inconsistent', audio_index: 1});
        const voiceprint = {id: this.id('vp_'), name, created: Date.now() / 1000};
        mine.push(voiceprint);
        return send(200, {ok: true, voiceprint});
      }
      const at = mine.findIndex(v => v.id === decodeURIComponent(path.split('/').pop()));
      if (req.method === 'DELETE' && path.startsWith('/auth/voiceprints/')) {
        if (at < 0) return send(404, {ok: false, error: 'not_found'});
        mine.splice(at, 1);
        return send(200, {ok: true});
      }
      return send(404, {ok: false, error: 'not_found'});
    }
    if (path === '/auth/hosted') {
      if (user === 'legacy') return send(403, {ok: false, error: 'hosted_requires_account'});
      const mine = this.agentsOf(user);
      const agentId = `srv-${user}`;
      let agent = mine.find(a => a.agent_id === agentId);
      if (req.method === 'POST') {
        if (!agent) {
          agent = {agent_id: agentId, kind: 'server', name: '服务端 Agent', workspace: 'blank',
            online: true, busy: false, last_seen: Date.now() / 1000};
          mine.push(agent);
        }
        agent.online = true;
        this.hosted.set(user, 'running');
      } else if (req.method === 'DELETE') {
        if (agent) agent.online = false;
        this.hosted.set(user, 'stopped');
      }
      return send(200, {ok: true, enabled: true, state: this.hosted.get(user) || 'stopped',
        ...(agent ? {agent_id: agentId} : {})});
    }
    if (path === '/auth/agents' && req.method === 'GET') {
      if (!this.options.agentsApi) return send(404, {ok: false, error: 'not_found'});
      return send(200, {ok: true, agents: this.agentsOf(user).map(a => ({...a}))});
    }
    if (path === '/auth/me') return send(200, {ok: true, user: this.users.get(user) ?? {id: user, display_name: user}});
    if (path === '/auth/sessions' && req.method === 'GET') {
      const devices = [...this.sessions.values()].filter(s => s.user === user)
        .map(({family, client, label, expires}) => ({family, client, label, expires}));
      return send(200, {ok: true, devices});
    }
    const sessionMatch = /^\/auth\/sessions\/([^/]+)$/.exec(path);
    if (sessionMatch && req.method === 'DELETE') {
      const s = this.sessions.get(decodeURIComponent(sessionMatch[1]));
      if (!s || s.user !== user) return send(404, {ok: false, error: 'not_found'});
      this.sessions.delete(s.family);
      return send(200, {ok: true});
    }
    // like auth_http.py: GET lists every key of the account (revoked ones too, oldest first); DELETE revokes one
    if (path === '/auth/keys' && req.method === 'GET')
      return send(200, {ok: true, keys: [...this.keys.values()].filter(k => k.user === user)
        .map(({id, user_id, name, created, expires, revoked, last_used}) => ({id, user_id, name, created, expires, revoked, last_used}))});
    if (path === '/auth/keys' && req.method === 'POST') {
      const days = body.expires_days ?? 90;
      if (!Number.isInteger(days) || days < 1 || days > 365) return send(400, {ok: false, error: 'invalid_expires_days'});
      const key = `lck_${randomBytes(24).toString('base64url')}`;
      const id = this.id('k');
      const now = Date.now() / 1000;
      this.keys.set(key, {id, user, user_id: user, name: String(body.name || 'key').slice(0, 64), created: now,
        expires: now + days * 86400, revoked: null, last_used: null});
      this.log(user, 'key.create', user, {key_id: id});
      return send(200, {ok: true, id, key, expires_days: days});
    }
    const keyMatch = /^\/auth\/keys\/([^/]+)$/.exec(path);
    if (keyMatch && req.method === 'DELETE') {
      const k = [...this.keys.values()].find(x => x.id === decodeURIComponent(keyMatch[1]) && x.user === user && !x.revoked);
      if (!k) return send(404, {ok: false, error: 'not_found'});
      k.revoked = Date.now() / 1000;
      this.log(user, 'key.revoke', user, {key_id: k.id});
      return send(200, {ok: true});
    }
    if (path === '/auth/device' && req.method === 'GET') {
      const code = String(url.searchParams.get('user_code') ?? '').toUpperCase();
      if (this.deviceCodes.get(code) !== 'pending') return send(400, {ok: false, error: 'invalid_code'});
      return send(200, {ok: true, user_code: code, client_name: 'pi', expires_in: 600});
    }
    if (path === '/auth/device/approve' && req.method === 'POST') {
      const code = String(body.user_code ?? '').toUpperCase();
      if (this.deviceCodes.get(code) !== 'pending') return send(400, {ok: false, error: 'invalid_code'});
      this.deviceCodes.set(code, body.approve ? 'approved' : 'denied');
      for (const grant of this.deviceGrants.values()) if (grant.user_code === code) grant.user = user;
      this.stats.approvals.push({code, approve: !!body.approve, user});
      if (body.approve) {
        const id = this.id('s');
        this.sessions.set(id, {family: id, user, client: 'pi', label: 'MacBook-Pro', expires: Date.now() / 1000 + 30 * 86400});
      }
      return send(200, {ok: true});
    }
    return send(404, {ok: false, error: 'not_found'});
  }

  voiceprintsOf(user) {
    if (!this.voiceprints.has(user)) this.voiceprints.set(user, []);
    return this.voiceprints.get(user);
  }

  memoriesOf(user) {
    if (!this.memories.has(user)) this.memories.set(user, []);
    return this.memories.get(user);
  }

  /** Each account gets three computers: one free, one busy, one offline (--agents none: no computers). */
  agentsOf(user) {
    if (!this.agents.has(user)) {
      const now = Date.now() / 1000;
      this.agents.set(user, this.options.agents === 'none' ? [] : [
        {agent_id: `a_mac_${user}`, name: 'MacBook-Pro', workspace: 'blank', online: true, busy: false, last_seen: now},
        {agent_id: `a_studio_${user}`, name: 'Mac-Studio', workspace: 'amphion', online: true, busy: true, last_seen: now},
        {agent_id: `a_box_${user}`, name: 'dev-box', workspace: 'api', online: false, busy: false, last_seen: now - 3 * 3600},
      ]);
    }
    return this.agents.get(user);
  }

  log(actor, action, userId, detail = {}) {
    this.audit.push({id: this.audit.length + 1, ts: Date.now() / 1000, actor, action, user_id: userId ?? null, ip: '127.0.0.1',
      detail: JSON.stringify(detail)});
  }

  /** The gateway's /admin/* contract (README 「管理接口 /admin/*」; see admin.js). */
  admin(req, url, body, actor, send) {
    const parts = url.pathname.split('/').filter(Boolean).slice(1).map(decodeURIComponent);
    const m = req.method;
    const page = items => {
      const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 50));
      return {total: items.length, offset, limit, slice: items.slice(offset, offset + limit)};
    };
    const view = u => ({...u, daily_minutes: Math.floor(u.daily_seconds / 60),
      active_sessions: this.live().filter(s => s.user === u.id).length, used_seconds_today: 0,
      active_keys: [...this.keys.values()].filter(k => k.user === u.id && !k.revoked && k.expires >= Date.now() / 1000).length,
      active_devices: [...this.sessions.values()].filter(f => f.user === u.id).length});
    const inviteView = inv => {
      const {role, user, persistent, ...rest} = inv;
      const now = Date.now() / 1000;
      return {...rest, daily_minutes: Math.floor(inv.daily_seconds / 60), state: inv.revoked ? 'revoked'
        : inv.expires < now ? 'expired' : inv.uses >= inv.max_uses ? 'used_up' : 'active'};
    };
    const int = (k, lo, hi) => {
      if (body[k] === undefined) return undefined;
      if (!Number.isInteger(body[k]) || body[k] < lo || body[k] > hi) throw Object.assign(new Error(), {code: `invalid_${k}`});
      return body[k];
    };
    try {
      if (parts.join('/') === 'status' && m === 'GET') {
        const live = this.live();
        this.log(actor, 'admin.status');
        return send(200, {ok: true, status: {queue_waiting: 0, queue: [], opus_available: this.options.opus,
          workers: [{name: 'mock', capacity: this.options.maxSessions, effective_capacity: this.options.maxSessions,
            active: live.length, ready: !this.options.modelDown}],
          sessions: live.map(({kick, ...x}) => x)}});
      }
      if (parts.join('/') === 'users' && m === 'GET') {
        const q = (url.searchParams.get('q') ?? '').toLowerCase();
        const status = url.searchParams.get('status');
        const role = url.searchParams.get('role');
        const users = [...this.users.values()].filter(u => (!q || `${u.display_name} ${u.id}`.toLowerCase().includes(q)) &&
          (!status || u.status === status) && (!role || u.role === role));
        const p = page(users);
        this.log(actor, 'admin.users.list');
        return send(200, {ok: true, total: p.total, offset: p.offset, limit: p.limit, users: p.slice.map(view)});
      }
      if (parts[0] === 'users' && parts.length === 3 && m === 'POST') {
        const u = this.users.get(parts[1]);
        if (!u) return send(404, {ok: false, error: 'not_found'});
        const guard = () => {
          if (u.id === actor) throw Object.assign(new Error(), {code: 'cannot_modify_self', status: 403});
          if (u.role === 'admin' && u.status === 'active' &&
            ![...this.users.values()].some(x => x.id !== u.id && x.role === 'admin' && x.status === 'active'))
            throw Object.assign(new Error(), {code: 'last_admin', status: 403});
        };
        const action = parts[2];
        if (action === 'approve') {
          if (u.status !== 'pending') return send(409, {ok: false, error: 'not_pending'});
          u.status = 'active';
        } else if (action === 'disable') {
          guard();
          u.status = 'disabled';
          for (const x of this.live()) if (x.user === u.id) x.kick('revoked');
        } else if (action === 'enable') u.status = 'active';
        else if (action === 'logout') {
          let revoked = 0;
          for (const [k, v] of this.refresh) if (v.user === u.id) { this.refresh.delete(k); revoked += 1; }
          for (const [k, v] of this.sessions) if (v.user === u.id) this.sessions.delete(k);
          this.log(actor, 'user.logout_everywhere', u.id);
          return send(200, {ok: true, refresh_tokens_revoked: revoked, user: view(u)});
        } else if (action === 'limits') {
          const sessions = int('max_sessions', 0, 1000);
          const minutes = int('daily_minutes', 0, 1440);
          if (sessions === undefined && minutes === undefined) return send(400, {ok: false, error: 'nothing_to_update'});
          if (sessions !== undefined) u.max_sessions = sessions;
          if (minutes !== undefined) u.daily_seconds = minutes * 60;
        } else if (action === 'role') {
          if (!['user', 'admin'].includes(body.role)) return send(400, {ok: false, error: 'invalid_role'});
          if (body.role === 'user') guard();
          u.role = body.role;
        } else return send(404, {ok: false, error: 'not_found'});
        this.log(actor, 'user.update', u.id, {action, ...body});
        return send(200, {ok: true, user: view(u)});
      }
      if (parts.join('/') === 'invites' && m === 'GET') {
        const state = url.searchParams.get('state') || 'all';
        if (!['all', 'active', 'revoked', 'expired', 'used_up'].includes(state))
          return send(400, {ok: false, error: 'invalid_filter'});
        const now = Date.now() / 1000;
        const all = [...this.invites.values()].filter(inv => !inv.deleted).filter(inv => {
          if (state === 'active') return !inv.revoked && inv.expires >= now && inv.uses < inv.max_uses;
          if (state === 'revoked') return Boolean(inv.revoked);
          if (state === 'expired') return !inv.revoked && inv.expires < now;
          if (state === 'used_up') return !inv.revoked && inv.expires >= now && inv.uses >= inv.max_uses;
          return true;
        });
        const p = page(all.reverse());
        this.log(actor, 'admin.invites.list', null, {offset: p.offset, state});
        return send(200, {ok: true, total: p.total, offset: p.offset, limit: p.limit, state, invites: p.slice.map(inviteView)});
      }
      if (parts.join('/') === 'invites' && m === 'POST') {
        const label = String(body.label ?? '').trim();
        if (!label) return send(400, {ok: false, error: 'label_required'});
        const hours = body.expires_hours ?? 72;
        if (typeof hours !== 'number' || hours <= 0 || hours > 8760) return send(400, {ok: false, error: 'invalid_expires_hours'});
        const uses = int('max_uses', 1, 1000) ?? 1;
        const sessions = int('max_sessions', 0, 1000) ?? 1;
        const minutes = int('daily_minutes', 0, 1440) ?? 0;
        const code = `LC-${randomBytes(2).toString('hex').toUpperCase()}-${randomBytes(2).toString('hex').toUpperCase()}`;
        const now = Date.now() / 1000;
        const inv = {id: this.id('i_'), label, created: now, expires: now + 3600 * hours, max_uses: uses, uses: 0,
          max_sessions: sessions, daily_seconds: minutes * 60, revoked: null, deleted: null, created_by: actor};
        this.invites.set(code, inv);
        this.log(actor, 'invite.create', null, {invite_id: inv.id, max_uses: uses});
        return send(200, {ok: true, invite: inviteView(inv), code});
      }
      if (parts[0] === 'invites' && parts[2] === 'revoke' && parts.length === 3 && m === 'POST') {
        const inv = [...this.invites.values()].find(i => i.id === parts[1]);
        if (!inv || inv.revoked) return send(404, {ok: false, error: 'not_found'});
        inv.revoked = Date.now() / 1000;
        this.log(actor, 'invite.revoke', null, {invite_id: inv.id});
        return send(200, {ok: true, invite: inviteView(inv)});
      }
      if (parts[0] === 'invites' && parts[2] === 'delete' && parts.length === 3 && m === 'POST') {
        const inv = [...this.invites.values()].find(i => i.id === parts[1]);
        if (!inv || inv.deleted) return send(404, {ok: false, error: 'not_found'});
        const now = Date.now() / 1000;
        const active = !inv.revoked && inv.expires >= now && inv.uses < inv.max_uses;
        if (active) return send(409, {ok: false, error: 'invite_active'});
        inv.deleted = now;
        this.log(actor, 'invite.delete', null, {invite_id: inv.id});
        return send(200, {ok: true, deleted: true, invite_id: inv.id});
      }
      if (parts.join('/') === 'sessions' && m === 'GET') {
        const live = this.live();
        const byUser = {};
        for (const x of live) (byUser[x.user] ??= []).push(x.sid);
        this.log(actor, 'admin.sessions.list');
        const who = id => ({name: this.users.get(id)?.display_name ?? id, source: this.users.get(id)?.source ?? null});
        const sessions = live.map(({kick, mode, client, ...x}) => ({...x, client, mode: mode ?? 'qa',
          ...(this.monitor.live.get(x.sid)?.summary() ?? {}), ...who(x.user)}));
        this.monitor.prune();
        const recent = [...this.monitor.recent.values()].reverse().map(t => ({...t.summary(), ...who(t.user)}));
        return send(200, {ok: true, workers: [{name: 'mock', capacity: this.options.maxSessions, active: live.length, ready: true}],
          sessions, queue: this.queued().map(q => ({...q, ...who(q.user)})), by_user: byUser, recent, monitor: this.monitor.config()});
      }
      if (parts[0] === 'sessions' && parts[2] === 'transcript' && parts.length === 3 && m === 'GET') {
        if (!this.monitor.enabled) return send(404, {ok: false, error: 'monitor_disabled'});
        const t = this.monitor.get(Number(parts[1]));
        if (!t) return send(404, {ok: false, error: 'not_found'});
        const after = Math.max(0, Number(url.searchParams.get('after') ?? 0) || 0);
        const key = `${actor}:${t.sid}`;
        this.transcriptViews ??= new Map();
        if (after === 0 || Date.now() - (this.transcriptViews.get(key) ?? -1e12) > 600000) {
          this.transcriptViews.set(key, Date.now());
          this.log(actor, 'admin.transcript.view', t.user, {sid: t.sid, live: !t.ended});
        }
        const user = this.users.get(t.user);
        return send(200, {ok: true, session: {...t.summary(), name: user?.display_name ?? t.user, source: user?.source ?? null},
          entries: t.entries.map(([e]) => e).filter(e => e.seq > after), last_seq: t.seq,
          first_seq: t.entries[0]?.[0].seq ?? null, dropped: t.dropped, keep_seconds: this.monitor.keepSeconds});
      }
      if (parts[0] === 'sessions' && parts[2] === 'disconnect' && parts.length === 3 && m === 'POST') {
        const x = this.live().find(y => String(y.sid) === parts[1]);
        if (!x) return send(404, {ok: false, error: 'not_found'});
        x.kick('admin_disconnect');
        this.log(actor, 'admin.session.disconnect', x.user, {sid: x.sid});
        return send(200, {ok: true, sid: x.sid, user: x.user});
      }
      if (parts.join('/') === 'audit' && m === 'GET') {
        const user = url.searchParams.get('user');
        const action = url.searchParams.get('action');
        const p = page(this.audit.filter(e => (!user || e.user_id === user || e.actor === user) &&
          (!action || e.action.startsWith(action))).reverse());
        const entries = p.slice.map(e => ({...e, detail: e.detail ? JSON.parse(e.detail) : null}));
        this.log(actor, 'admin.audit.list');
        return send(200, {ok: true, total: p.total, offset: p.offset, limit: p.limit, entries});
      }
    } catch (error) {
      if (error.code) return send(error.status ?? 400, {ok: false, error: error.code});
      throw error;
    }
    return send(404, {ok: false, error: 'not_found'});
  }

  /** WebSocket credential: a one-time ticket, or a key / legacy token as access_token. */
  socketUser(url, authorization) {
    // Server clients (the guide's realtime_client.py) send Authorization: Bearer <SK>, as the gateway accepts.
    const bearer = /^Bearer (\S+)$/.exec(authorization ?? '')?.[1];
    if (bearer) return this.who(bearer);
    const ticket = url.searchParams.get('ticket');
    if (ticket) {
      const entry = this.tickets.get(ticket);
      this.tickets.delete(ticket); // single use
      if (!entry || entry.exp < Date.now()) return undefined;
      this.stats.ticketsUsed += 1;
      return entry.user;
    }
    return this.who(url.searchParams.get('access_token'));
  }
}

function readJson(req) {
  return new Promise(resolvePromise => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 3 * 1024 * 1024) req.destroy(); // voiceprint clips; everything else is small
    });
    req.on('end', () => {
      try {
        resolvePromise(raw ? JSON.parse(raw) : {});
      } catch {
        resolvePromise({});
      }
    });
  });
}

// ---- HTTP, auth, capacity ----

function suppliedToken(req) {
  const auth = req.headers.authorization;
  if (auth?.startsWith('Bearer ')) return auth.slice(7);
  return new URL(req.url, 'http://x').searchParams.get('access_token');
}

export async function startMockServer(overrides = {}) {
  const options = {port: 8790, host: '127.0.0.1', token: 'dev-token', maxSessions: 1, readyDelayMs: 400,
    modelDown: false, busyStyle: 'gateway', statsEveryMs: 2000, opus: true, opusLoudBytes: 40,
    authApi: true, feishu: false, queueTimeoutMs: 60000, agentsApi: true, memoriesApi: true, voiceprints: true, agents: 'some', confirmTimeoutMs: 120000, userCaptions: false, invites: ['LC-TEST-0001', 'LC-TEST-0002', 'LC-TEST-0003', 'LC-ADMIN-0001'], deviceCodes: ['WDJB-MJHT'],
    accessTtlMs: 15 * 60 * 1000, log: () => {}, ...overrides};
  const sessions = new Set();
  const authority = new MockAuth(options);
  const waiters = [];
  let wsCounter = 0;
  const announceQueue = () => waiters.forEach((e, i) => e.ws.json({type: 'queue', position: i + 1}));
  const promote = () => {
    while (sessions.size < options.maxSessions && waiters.length) {
      const next = waiters.shift();
      clearTimeout(next.queueTimer);
      next.waiting = false;
      next.started = Date.now() / 1000;
      sessions.add(next);
      if (next.pendingStart) next.onMessage(next.pendingStart);
    }
    announceQueue();
  };
  authority.live = () => [...sessions].map(e => ({sid: e.sid, user: e.user, worker: 'mock', codec: e.codec,
    age_s: Math.round(Date.now() / 1000 - e.started), idle_s: 0, input_lag_ms: 0, kick: e.kick, client: e.client,
    mode: e.mode}));
  authority.queued = () => waiters.map((e, i) => ({sid: e.sid, user: e.user, position: i + 1,
    waited_s: Math.round(Date.now() / 1000 - e.started)}));
  const stats = {sessions: 0, refusedBusy: 0, refusedAuth: 0, sessionsStarted: []};

  // Folders added as workspaces go to a scratch file; a change must come from this page (Origin), like the gateway.
  const workspaces = options.workspaces ? await openBundledWorkspaces({
    store: options.workspaceStore ?? join(tmpdir(), `amphionlive-mock-workspaces-${options.port}.json`),
    authorize: req => (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host
      ? [403, 'bad_origin', 'Requests from other pages are not accepted.'] : undefined),
    port: () => server.address()?.port}) : undefined;
  const prompts = await servingPrompts();
  const serviceCalls = fileURLToPath(new URL('../../../demos/service-calls/scenarios.json', import.meta.url));
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (workspaces && /^\/(?:demo|control)\/workspaces(?:\/|$)/.test(url.pathname)) return workspaces(req, res, url);
    if (url.pathname === '/demo/prompt-template' && prompts) {
      return res.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'no-cache'}).end(JSON.stringify(prompts));
    }
    if (url.pathname === '/demo/service-calls' && options.serviceCalls) {
      // the same stores live.amphiondev.com serves (demos/service-calls/scenarios.json, identical on 2026-11-30)
      const body = await readFile(serviceCalls).catch(() => undefined);
      if (body) return res.writeHead(200, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache'}).end(body);
    }
    const headers = {'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff'};
    if (url.pathname === '/v1/models' || url.pathname.startsWith('/auth/') || url.pathname.startsWith('/admin/')) return authority.handle(req, res, url);
    if (url.pathname === '/healthz') {
      if (!authority.who(suppliedToken(req)) && !(options.anonymousWs && !suppliedToken(req)?.trim()))
        return res.writeHead(401, headers).end('Unauthorized\n');
      if (options.modelDown) return res.writeHead(503, headers).end('model unavailable\n');
      return res.writeHead(200, headers).end('ready\n');
    }
    if (url.pathname === '/' || url.pathname === '/app') return res.writeHead(302, {Location: '/app/'}).end();
    if (!url.pathname.startsWith('/app/')) return res.writeHead(404, headers).end('Not found\n');
    let rel = decodeURIComponent(url.pathname.slice('/app/'.length)) || 'index.html';
    const file = normalize(join(WEB_DIR, rel));
    if (!file.startsWith(WEB_DIR + sep)) return res.writeHead(403, headers).end();
    try {
      if ((await stat(file)).isDirectory()) {
        if (!url.pathname.endsWith('/')) return res.writeHead(301, {Location: `${url.pathname}/${url.search}`}).end();
        rel = join(rel, 'index.html');
      }
      const body = await readFile(normalize(join(WEB_DIR, rel)));
      res.writeHead(200, {...headers, 'Content-Type': TYPES[extname(rel)] ?? 'application/octet-stream'});
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch {
      res.writeHead(404, headers).end('Not found\n');
    }
  });

  server.on('upgrade', (req, raw, head) => {
    const reject = (status, text) => {
      raw.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    const wsUrl = new URL(req.url, 'http://x');
    // '/' for the page; '/v1/realtime', the endpoint GET /v1/models advertises, for API clients.
    if (wsUrl.pathname !== '/' && wsUrl.pathname !== '/v1/realtime') return reject(404, 'Not Found');
    const wsUser = authority.socketUser(wsUrl, req.headers.authorization)
      ?? (options.anonymousWs && !wsUrl.searchParams.has('ticket') && !wsUrl.searchParams.has('access_token') ? 'u_local' : undefined);
    if (!wsUser) {
      stats.refusedAuth += 1;
      return reject(401, 'Unauthorized');
    }
    if (options.modelDown) return reject(503, 'Service Unavailable');
    const key = req.headers['sec-websocket-key'];
    if (!key) return reject(400, 'Bad Request');
    const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    const offered = String(req.headers['sec-websocket-protocol'] ?? '').split(',').map(p => p.trim()).filter(Boolean);
    const chosen = options.opus && offered.includes('livecode.opus.v1') ? 'livecode.opus.v1'
      : offered.includes('livecode.pcm.v1') ? 'livecode.pcm.v1' : '';
    raw.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
      `Sec-WebSocket-Accept: ${accept}\r\n${chosen ? `Sec-WebSocket-Protocol: ${chosen}\r\n` : ''}\r\n`);
    const transport = chosen === 'livecode.opus.v1' ? 'opus' : 'pcm';
    const ws = new Socket(raw, head);
    const entry = {ws, session: undefined, sid: ++wsCounter, user: wsUser, codec: transport,
      started: Date.now() / 1000, waiting: false, client: clientKind(req.headers['user-agent'])};
    // admin monitor: record what the gateway would see on its way to the client (text frames only)
    const sendJson = ws.json.bind(ws);
    ws.json = frame => {
      if (entry.transcript) entry.transcript.model(frame);
      sendJson(frame);
    };
    entry.kick = code => {
      entry.kicked = code;
      ws.json({type: 'error', code, message: code === 'revoked' ? 'access revoked' : 'Session closed by an administrator.'});
      ws.close(1008, code);
    };
    if (sessions.size >= options.maxSessions && options.queue) {
      // gateway-style queue: hold the socket, tell it its place, start it when a slot frees
      entry.waiting = true;
      waiters.push(entry);
      announceQueue();
      // like DUPLEX_QUEUE_TIMEOUT: give up with queue_timeout (1013) when no slot frees in time
      entry.queueTimer = setTimeout(() => {
        if (!entry.waiting) return;
        ws.json({type: 'error', code: 'queue_timeout', message: 'All model workers are still busy after waiting; please retry shortly.'});
        ws.close(1013, 'queue_timeout');
      }, options.queueTimeoutMs);
    } else if (sessions.size >= options.maxSessions) {
      stats.refusedBusy += 1;
      if (options.busyStyle === 'legacy') {
        ws.json({type: 'error', message: 'another session is running'});
        ws.close(1000);
      } else {
        ws.json({type: 'error', code: 'busy', message: 'all sessions are in use, try again later'});
        ws.close(1013, 'busy');
      }
      return;
    }
    if (!entry.waiting) sessions.add(entry);
    ws.on('close', () => {
      clearTimeout(entry.queueTimer);
      authority.monitor.close(entry.transcript, entry.kicked ?? 'client_closed');
      sessions.delete(entry);
      entry.session?.close();
      if (entry.agent) entry.agent.busy = false;
      const waiting = waiters.indexOf(entry);
      if (waiting >= 0) waiters.splice(waiting, 1);
      options.log(`session closed (${sessions.size} active)`);
      promote();
    });
    const onMessage = data => {
      if (entry.waiting) {
        if (typeof data === 'string' && !entry.pendingStart) entry.pendingStart = data;
        return;
      }
      if (!entry.session) {
        let start;
        try {
          start = typeof data === 'string' ? JSON.parse(data) : undefined;
        } catch {
          start = undefined;
        }
        if (start?.type !== 'session.start' || !['qa', 'delegation'].includes(start.mode)) {
          ws.json({type: 'error', message: "expected session.start with mode in ('qa', 'delegation')"});
          return ws.close(1000);
        }
        if (start.mode === 'delegation' && start.agent_id === undefined && !start.session_tools?.length) {
          ws.json({type: 'error', code: 'agent_forbidden', message: 'agent_forbidden'});
          return ws.close(1008, 'agent_forbidden');
        }
        if (start.mode === 'delegation' && start.agent_id !== undefined) {
          const agent = authority.agentsOf(entry.user).find(a => a.agent_id === start.agent_id);
          const refuse = (code, close) => {
            ws.json({type: 'error', code, message: code});
            ws.close(close, code);
          };
          if (!agent) return refuse('agent_forbidden', 1008);
          if (!agent.online) return refuse('agent_offline', 1008);
          if (agent.busy) return refuse('agent_busy', 1013);
          agent.busy = true;
          entry.agent = agent;
          start.agent = agent;
          // like the gateway: the account's newest memories join session.start.memories (delegation only)
          start.memories = [...(start.memories ?? []), ...authority.memoriesOf(entry.user).slice(0, 30).map(m => m.text)];
        }
        // like the gateway: the voiceprint never reaches the model; an unknown one says why, the call goes on
        const voiceprint = start.voiceprint;
        delete start.voiceprint;
        if (voiceprint !== undefined) {
          start.focus = options.voiceprints && authority.voiceprintsOf(entry.user).some(v => v.id === voiceprint);
          ws.json(start.focus ? {type: 'focus.state', state: 'on'}
            : {type: 'focus.state', state: 'off', reason: options.voiceprints ? 'voiceprint_not_found' : 'voiceprint_unavailable'});
        }
        entry.session = new MockSession(ws, start, options, transport);
        entry.mode = start.mode;
        if (sessions.has(entry)) entry.transcript = authority.monitor.open(entry, start.mode, entry.client);
        entry.session.sid = `s_${entry.sid}`;
        stats.sessions += 1;
        stats.sessionsStarted.push({voice: start.voice, transport});
        entry.queue = [];
        options.log(`session start: voice ${start.voice}, ${transport} (${sessions.size} active)`);
        setTimeout(() => {
          if (!ws.open) return;
          entry.ready = true;
          // show_prompt: what the model would read, built the way model_serving does (prompt-template.js)
          let shown = {};
          if (start.show_prompt === true && prompts) {
            try {
              const built = assemblePrompt(prompts, {mode: start.mode, language: start.prompt_language === 'zh' ? 'zh' : 'en',
                memories: start.memories ?? [], sessionTools: start.session_tools ?? [], withoutTools: start.without_tools ?? [],
                instructions: start.instructions ?? '', basePrompt: start.base_prompt ?? true});
              shown = {system_prompt: built.systemPrompt, tools: built.tools};
            } catch {
              shown = {};
            }
          }
          ws.json({type: 'session.ready', mode: start.mode, prompt_language: start.prompt_language ?? 'en', input_sample_rate: 16000, output_sample_rate: 48000, frame_ms: 80,
            user_asr: options.userCaptions, interruption: 'model_yield', model: 'mock-checkpoint-6000', ...shown,
            // as model_serving: delegate stays beside a session's own tools whatever without_tools says
            ...((start.session_tools ?? []).length && (start.without_tools ?? []).includes('delegate')
              ? {ignored_without_tools: ['delegate']} : {}),
            ...(options.sessionUpdate === false ? {} : {session_update: ['session_tools', 'voice']})});
          for (const [kind, value, at] of entry.queue) kind === 'audio' ? entry.session.audio(value, at) : entry.session.text(value, at);
          entry.queue = [];
        }, options.readyDelayMs).unref();
        return;
      }
      if (typeof data !== 'string') {
        if (entry.ready) entry.session.audio(data, Date.now());
        else entry.queue.push(['audio', data, Date.now()]);
        return;
      }
      let frame;
      try {
        frame = JSON.parse(data);
      } catch {
        return;
      }
      if (frame.type === 'session.end') return ws.close(1000);
      if (frame.type === 'confirm.response' && entry.ready) return entry.session.confirmed(String(frame.confirm_id), frame.approve === true);
      if (frame.type === 'task.cancel' && entry.ready) return entry.session.cancel(String(frame.task_id));
      if (frame.type === 'session.update' && entry.ready) return entry.session.updateSession(frame);
      if (frame.type === 'input.text') entry.transcript?.typed(frame);
      if (frame.type === 'input.text' && frame.text) {
        if (entry.ready) entry.session.text(String(frame.text), frame.role);
        else entry.queue.push(['text', String(frame.text), frame.role]);
      }
    };
    entry.onMessage = onMessage;
    ws.on('message', onMessage);
  });

  return new Promise(resolvePromise => {
    server.listen(options.port, options.host, () => {
      const {port} = server.address();
      resolvePromise({
        port, options, stats, sessions, auth: authority,
        url: `http://${options.host === '0.0.0.0' ? 'localhost' : options.host}:${port}`,
        close: () => new Promise(done => {
          for (const entry of sessions) entry.ws.closed(1001);
          server.close(() => done());
          server.closeAllConnections?.();
        }),
      });
    });
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const flag = (name, fallback) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : fallback;
  };
  const mock = await startMockServer({
    port: Number(flag('port', process.env.MOCK_PORT ?? 8790)),
    host: flag('host', '127.0.0.1'),
    token: flag('token', process.env.MOCK_TOKEN ?? 'dev-token'),
    maxSessions: Number(flag('max-sessions', 1)),
    readyDelayMs: Number(flag('ready-delay-ms', 400)),
    modelDown: args.includes('--model-down'),
    busyStyle: flag('busy-style', 'gateway'),
    opus: !args.includes('--no-opus'),
    queue: args.includes('--queue'),
    queueTimeoutMs: Number(flag('queue-timeout-ms', 60000)),
    monitor: !args.includes('--no-monitor'),
    userCaptions: args.includes('--captions'),
    agentsApi: !args.includes('--no-agents-api'),
    memoriesApi: !args.includes('--no-memories-api'),
    voiceprints: !args.includes('--no-voiceprints'),
    agents: args.includes('--no-agents') ? 'none' : 'some',
    opusLoudBytes: Number(flag('opus-loud-bytes', 40)),
    authApi: !args.includes('--no-auth-api'),
    feishu: args.includes('--feishu'),
    workspaces: !args.includes('--no-workspaces'),
    serviceCalls: !args.includes('--no-service-calls'),
    anonymousWs: args.includes('--anonymous-ws'),
    ...(flag('invites') ? {invites: flag('invites').split(',')} : {}),
    log: message => console.log(`[mock] ${message}`),
  });
  console.log(`[mock] serving ${mock.url}/app/  (WebSocket ${mock.url.replace('http', 'ws')}/, token from --token)`);
}
