/*
 * AmphionLive-1.0 duplex voice client: the WebSocket protocol logic, shared by the browser app and the Node tests.
 * No DOM, no Web Audio here; audio arrives and leaves as PCM16 ArrayBuffers.
 *
 * PROTOCOL NOTES (one WebSocket per conversation; this client relies on nothing else)
 *
 * Connect:  wss://<host>/?ticket=<one-time ticket from POST /auth/ws-ticket>   (see auth.js)
 *           or, for a key / the legacy shared token before tickets exist, wss://<host>/?access_token=<TOKEN>
 *           (browsers cannot set headers on a WebSocket, so the credential goes in the query)
 *           Transport negotiation: when the browser can encode and decode Opus (WebCodecs), the socket is opened with
 *           subprotocols ["livecode.opus.v1", "livecode.pcm.v1"]; otherwise with none. After open, socket.protocol
 *           "livecode.opus.v1" selects Opus framing; anything else (including "") means raw PCM as below.
 *           Opus framing: every binary message is exactly one raw Opus packet (no Ogg). Uplink 20 ms frames,
 *           16 kHz mono, ~24 kbps, no DTX (the packets are the clock). Downlink 20 ms frames, 48 kHz mono.
 *           JSON messages are identical in both transports.
 *           The HTTP probe GET /healthz accepts "Authorization: Bearer <TOKEN>": 200 ready, 503 model down, 401 bad token.
 *
 * Client -> server
 *   {"type":"session.start","mode":"qa"}      must be the first message
 *        remote delegation (REMOTE-DELEGATION.md): {"mode":"delegation","agent_id":"<computer>"}; refused with
 *        error agent_offline | agent_busy | agent_forbidden
 *        labs, target-speaker captions: "voiceprint":"vp_…" (one of the account's, /auth/voiceprints); the gateway
 *        takes it out before the model sees the start
 *   {"type":"confirm.response","confirm_id":"c_…","approve":bool}   answer a confirm.request (delegation)
 *   {"type":"task.cancel","task_id":"t_…"}                     stop a running task (delegation)
 *        optional voice: serena, vivian, sohee, ono_anna, ryan (omit for the server default)
 *   binary: microphone, PCM16 little-endian mono 16 kHz, any packet size, sent continuously after session.ready.
 *        The microphone is the model's clock: one 80 ms frame runs per 80 ms of audio received, so while muted
 *        the client keeps sending silence. If audio stops, the conversation stops.
 *   {"type":"input.text","role":"user","text":"...","respond":true}  submit typed text and request a reply
 *   {"type":"session.update","session_tools"?:[...],"without_tools"?:[...],"voice"?:"default","voice_sample"?:"<b64>"}
 *        change the call without hanging up, when session.ready lists it in "session_update" (["session_tools",
 *        "voice"]); session.updated confirms, error code session_update_* refuses and the call goes on
 *   {"type":"session.end"}                                      then close
 *
 * Server -> client
 *   {"type":"session.ready","input_sample_rate":16000,"output_sample_rate":48000,"frame_ms":80}
 *        optional "session_update":["session_tools","voice"]: what session.update may change on this server
 *   {"type":"session.greeting","sample_rate":48000,"text":"...","audio":"<base64 PCM16>"}
 *        one connection greeting sent to clients that send greeting:true, in either transport.
 *        session.start can also select the About greeting with about_greeting:"en" or "zh".
 *   binary: assistant speech, PCM16 little-endian mono 48 kHz; any size (the live server sends 80 ms = 7680 bytes,
 *        older notes say 160 ms), so the player must not assume one
 *   {"type":"reply.started","frame":n}                          a new reply; play its audio again
 *   {"type":"reply.text","frame":n,"delta":"..."}               caption text, appended
 *   {"type":"reply.done","frame":n,"reason":"eos|yield|next_reply|session_end","text":"..."}
 *   {"type":"audio.end","id":"...","samples":n,"finish_samples":m}   final packet sent. The player answers
 *        {"type":"playback.drained","id":"..."} once this reply is playing with at most m of its n samples left,
 *        or when empty. The server sets m from about three seconds of spoken text.
 *   {"type":"yield","frame":n,"prob":p}   ignore audio until reply.started. Only audio_complete:true allows
 *                                            a short, already audible ending to finish.
 *   {"type":"tool_call",...}                                    delegation: shown, never executed on the phone
 *   {"type":"task.update","task_id","status":"running|done|failed|stopped|needs_confirm","title","detail",
 *    optional "steps":[{kind:read|edit|run|search|other,text}],"files":[{path,added,removed}],"output","summary"}
 *   {"type":"confirm.request","task_id","confirm_id","summary"}  the computer asks before a risky step (120 s)
 *   {"type":"focus.state","state":"on|off","reason"?}           voiceprint captions are up / ended (off: fall back to
 *                                                               user.text)
 *   {"type":"user.focus","turn":n,"text":"...","final":bool}   the voiceprint's words, a whole-turn snapshot;
 *                                                               final with "" = drop the line shown for that turn
 *   {"type":"agent.reconnecting"}                               optional: the computer dropped and has 45 s to come
 *                                                               back; its tasks keep running, open approvals failed
 *   {"type":"agent.online"}                                     optional: it came back to this same session
 *   {"type":"agent.offline"}                                    the computer went away; the call goes on
 *   {"type":"user.text","delta":"…","final":bool}               optional: the user's own words as captions; a line
 *                                                               grows by deltas until final (older servers never send it)
 *   {"type":"session.continued","reason":"context_limit"}       optional: a long call was continued seamlessly
 *                                                               (reason tools_changed: after a session.update)
 *   {"type":"session.updated","session_tools"?:[names],"voice"?:"clone|<preset>"}   a session.update took effect
 *   {"type":"stats","frame":n,"backlog_frames":b,"input_lag_ms":l,"frame_ms_p50":x,"frame_ms_max":y}   every ~2 s
 *   {"type":"error","message":"...","code"?:"..."}               before session.ready it means refused
 *        (single-session server: "another session is running", no code). Gateway codes, each followed by a close:
 *        busy / queue_timeout (1013), upstream_unavailable (1011), user_limit / revoked (1008),
 *        idle_timeout / max_duration (1000). A codeless error after ready is a model error and does not end it.
 * Close codes seen: 1011 model unavailable, 1013 try again later, 1008 policy, 1006 no close frame.
 * A gateway may hold an opened socket in a queue before session.ready (it sends {"type":"queue","position":n} and gives
 * up after DUPLEX_QUEUE_TIMEOUT, 60 s in production, with queue_timeout). The queue limit is the gateway's: this
 * client's own ready timeout (90 s) is only a backstop for a server that never answers.
 */

import {messages} from './i18n.js';
import TEXT from './locales/client.js';

const t = messages(TEXT);

export const INPUT_SAMPLE_RATE = 16000;
export const OUTPUT_SAMPLE_RATE = 48000;
const MAX_GREETING_BASE64_LENGTH = (4 * OUTPUT_SAMPLE_RATE * 2 * 4) / 3;
export const READY_TIMEOUT_MS = 90000;
export const OPUS_PROTOCOL = 'livecode.opus.v1';
export const PCM_PROTOCOL = 'livecode.pcm.v1';
/** Subprotocols to offer: Opus first when this browser can do it, else none (today's raw PCM). */
export const offeredProtocols = opusAvailable => (opusAvailable ? [OPUS_PROTOCOL, PCM_PROTOCOL] : []);

// The single Web preset follows the server's configured reference recording.
export const DEFAULT_VOICE = 'default';
export const VOICES = [
  {id: DEFAULT_VOICE, label: t('voice.amphionFemale')},
];

/**
 * The plain-language network hint shown to everyone (the engineering numbers are opt-in). Shown when, in the last
 * UNSTABLE_WINDOW_MS, playback ran dry mid-speech UNSTABLE_GAPS times or more (audio arriving again < 1 s after the
 * buffer emptied: an audible gap), or when the upload backlog is over UNSTABLE_UPLOAD_MS right now; it then stays
 * for UNSTABLE_HOLD_MS after the last trigger so it does not flicker. `gaps` holds the times of those dry spells.
 */
export const UNSTABLE_GAPS = 3;
export const UNSTABLE_WINDOW_MS = 30000;
export const UNSTABLE_UPLOAD_MS = 1000;
export const UNSTABLE_HOLD_MS = 15000;
export const UNSTABLE_TEXT = t('network.unstable');
export function networkUnstable({gaps = [], uploadBacklogMs = 0, now = Date.now(), lastShownAt}) {
  const recent = gaps.filter(t => now - t <= UNSTABLE_WINDOW_MS).length;
  if (recent >= UNSTABLE_GAPS || uploadBacklogMs > UNSTABLE_UPLOAD_MS) return true;
  return lastShownAt !== undefined && now - lastShownAt < UNSTABLE_HOLD_MS;
}

/** Close kinds the UI explains; `retryable` says whether "try again" makes sense. */
export const FAILURES = {
  auth: {message: t('fail.auth'), retryable: false},
  busy: {message: t('fail.busy'), retryable: true},
  unavailable: {message: t('fail.unavailable'), retryable: true},
  queue_timeout: {message: t('fail.queue_timeout'), retryable: true},
  timeout: {message: t('fail.timeout'), retryable: true},
  user_limit: {message: t('fail.user_limit'), retryable: true},
  idle: {message: t('fail.idle'), retryable: true},
  max_duration: {message: t('fail.max_duration'), retryable: true},
  daily_limit: {message: t('fail.daily_limit'), retryable: false},
  kicked: {message: t('fail.kicked'), retryable: true},
  agent_offline: {message: t('fail.agent_offline'), retryable: true},
  agent_busy: {message: t('fail.agent_busy'), retryable: true},
  agent_forbidden: {message: t('fail.agent_forbidden'), retryable: false},
  network: {message: t('fail.network'), retryable: true},
  server: {message: t('fail.server'), retryable: true},
  ended: {message: t('fail.ended'), retryable: true},
};

/**
 * The WebSocket URL with its credential: a one-time `ticket` (POST /auth/ws-ticket), or a key/legacy token as
 * `access_token`. `credential` is {ticket} | {token} | a token string. Never show or log the result.
 */
export function buildSocketUrl(base, credential, query = {}) {
  const url = new URL(base);
  if (url.protocol === 'https:') url.protocol = 'wss:';
  if (url.protocol === 'http:') url.protocol = 'ws:';
  for (const [name, value] of Object.entries(query)) if (value !== undefined && value !== '') url.searchParams.set(name, String(value));
  const c = typeof credential === 'string' ? {token: credential} : credential ?? {};
  if (c.ticket) url.searchParams.set('ticket', c.ticket);
  else if (c.token) url.searchParams.set('access_token', c.token);
  return url.toString();
}

/** The default endpoint: the WebSocket root of the host serving the page. */
export function defaultServerUrl(location) {
  return `${location.protocol === 'http:' ? 'ws:' : 'wss:'}//${location.host}/`;
}

/** Strip credentials from anything that might reach a log or the screen. */
export function redact(text) {
  return String(text).replace(/((?:access_token|ticket)=)[^&\s"']+/gi, '$1***').replace(/lck_[A-Za-z0-9_-]+/g, 'lck_***').replace(/(Bearer\s+)[^\s"']+/gi, '$1***');
}

/** Gateway error codes that end the session, and how the UI explains them. */
const ERROR_CODES = {
  busy: 'busy', queue_timeout: 'queue_timeout', upstream_busy: 'busy',
  unauthorized: 'auth', auth: 'auth', forbidden: 'auth', revoked: 'auth',
  upstream_unavailable: 'unavailable', unavailable: 'unavailable',
  user_limit: 'user_limit', idle_timeout: 'idle', max_duration: 'max_duration', daily_limit: 'daily_limit',
  disconnected: 'kicked', admin_disconnect: 'kicked', kicked: 'kicked', terminated: 'kicked',
  agent_offline: 'agent_offline', agent_busy: 'agent_busy', agent_forbidden: 'agent_forbidden',
};

/** What a server `error` frame means: a FAILURES kind, or 'server' for a model error. */
export function classifyError(frame) {
  const code = String(frame?.code ?? '').toLowerCase();
  const message = String(frame?.message ?? '');
  if (ERROR_CODES[code]) return ERROR_CODES[code];
  if (/another session|busy|full|繁忙/i.test(message)) return 'busy';
  if (/unauthori[sz]ed|forbidden|invalid token/i.test(message)) return 'auth';
  if (/unavailable/i.test(message)) return 'unavailable';
  return 'server';
}

/** What a close without an explaining error frame means. */
export function classifyClose(code, reason, everOpened) {
  const text = String(reason ?? '');
  if (/queue_timeout/.test(text)) return 'queue_timeout';
  if (/user_limit/.test(text)) return 'user_limit';
  if (/idle_timeout/.test(text)) return 'idle';
  if (/max_duration/.test(text)) return 'max_duration';
  if (/daily_limit/.test(text)) return 'daily_limit';
  if (/disconnected|admin_disconnect|kicked|terminated/.test(text)) return 'kicked';
  if (/agent_(offline|busy|forbidden)/.test(text)) return text.match(/agent_(offline|busy|forbidden)/)[0];
  if (code === 1008 || code === 4401 || code === 4403 || /unauthori[sz]ed|revoked/i.test(text)) return 'auth';
  if (code === 1013 || code === 4429 || /busy|full/i.test(text)) return 'busy';
  if (code === 1011 || code === 1012 || code === 4503 || /unavailable/i.test(text)) return 'unavailable';
  if (!everOpened) return 'network'; // handshake refused (401/503 look the same to a browser): probe /healthz
  if (code === 1006) return 'network';
  return 'server';
}

/**
 * GET /healthz with the token as a Bearer header. Resolves to 'ok' | 'auth' | 'unavailable' | 'unknown'.
 * 'unknown' (network error, other status) must not block a connection attempt.
 */
export async function probeHealth(httpBase, token, fetchImpl = globalThis.fetch, timeoutMs = 6000) {
  if (!fetchImpl) return 'unknown';
  const url = new URL('/healthz', httpBase);
  if (url.protocol === 'wss:') url.protocol = 'https:';
  if (url.protocol === 'ws:') url.protocol = 'http:';
  const controller = typeof AbortController === 'function' ? new AbortController() : undefined;
  const timer = setTimeout(() => controller?.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url.toString(), {
      headers: {Authorization: `Bearer ${token}`},
      cache: 'no-store',
      signal: controller?.signal,
    });
    if (response.status === 200) return 'ok';
    if (response.status === 401 || response.status === 403) return 'auth';
    if (response.status === 503 || response.status === 502 || response.status === 504) return 'unavailable';
    if (response.status === 429) return 'busy';
    return 'unknown';
  } catch {
    return 'unknown';
  } finally {
    clearTimeout(timer);
  }
}

/**
 * One conversation over one WebSocket.
 *
 * Events (subscribe with `on(type, fn)`):
 *   state {state}            connecting | starting | live | closing | closed
 *   transport {transport}    'opus' | 'pcm', from the negotiated subprotocol, on open
 *   ready {frame}            session.ready
 *   greeting ArrayBuffer     one connection greeting as 48 kHz PCM16
 *   audio ArrayBuffer        PCM16 48 kHz, or one Opus packet when transport is 'opus', to play
 *                            (never emitted after a yield until the next reply.started)
 *   flush {bargeIn, audioComplete} on a yield, no payload for an unconditional stop
 *   reply.started / reply.text {delta} / reply.done {reason,text} / yield / stats {...}
 *   user.text {delta, final, text?}   user captions (optional server feature)
 *   focus.state {state, reason} / user.focus {turn, text, final}   voiceprint captions (labs, when started with one)
 *   session.continued {reason}        the server continued a long call (optional server feature)
 *   session.updated {tools?, voice?}  a session.update (update()) took effect
 *   update.failed {code, message}     the server refused a session.update; the call goes on
 *   warning {message}        a non-fatal server error during the session
 *   closed {kind, message, retryable, code}
 */
export class DuplexSession {
  constructor({url, token, credential, voice = DEFAULT_VOICE, mode = 'qa', promptLanguage, agentId, voiceprint, memories = [], tools = [],
    instructions = '', basePrompt = true, withoutTools = [], voiceSample = '', greeting = true, showPrompt = true, WebSocketImpl = globalThis.WebSocket, readyTimeoutMs = READY_TIMEOUT_MS, protocols = [],
    extras = {}, query = {}, playbackEdits = false, playbackFeedback = false, inlineReadHelp = false} = {}) {
    this.playbackEdits = playbackEdits;
    this.playbackFeedback = playbackFeedback;
    this.inlineReadHelp = inlineReadHelp;
    this.extras = extras; // a deployment's own session.start fields (app.js onSessionStart), never ones set above
    this.query = query; // and its own socket address parameters
    this.agentId = agentId;
    this.memories = memories; // notes for the voice model's system prompt; the gateway adds the account's own
    this.tools = tools; // delegation: this page's own tools ({name, description, parameters}), offered as session_tools
    this.instructions = instructions; // a service call's operator rules (store, menu, policy) after the system prompt
    this.basePrompt = basePrompt; // false: the instructions are the whole system message (no coding-assistant prompt)
    this.withoutTools = withoutTools; // contract tools (memory) to leave out of the tools block
    this.greeting = greeting; // request protected playback of the connection greeting
    this.voiceSample = voiceSample; // 声音克隆: base64 16 kHz PCM16 the replies are spoken in (voice-clone.js)
    this.showPrompt = showPrompt; // ask session.ready for the system prompt and tools the model reads
    this.voiceprint = voiceprint;
    this.protocols = protocols;
    this.credential = credential ?? {token};
    this.transport = 'pcm';
    this.receivedBytes = 0;
    this.url = url;
    this.token = token;
    this.voice = voice;
    this.promptLanguage = promptLanguage;
    this.mode = mode;
    this.WebSocketImpl = WebSocketImpl;
    this.readyTimeoutMs = readyTimeoutMs;
    this.listeners = new Map();
    this.state = 'idle';
    this.ready = false;
    this.greetingReceived = false;
    this.opened = false;
    this.suppressed = false;
    this.failure = undefined;
    this.userEnded = false;
    this.sentBytes = 0;
    /** The user texts this call sent, in the server's numbering order: {text, note}. */
    this.userTexts = [];
    this.receivedPatches = 0;
  }

  on(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
    return () => this.listeners.get(type)?.delete(fn);
  }

  emit(type, payload) {
    for (const fn of this.listeners.get(type) ?? []) {
      try {
        fn(payload);
      } catch (error) {
        // a listener's bug must not break the protocol loop
        if (typeof console !== 'undefined') console.error('listener failed', redact(error?.stack ?? error));
      }
    }
  }

  setState(state) {
    if (this.state === state) return;
    this.state = state;
    this.emit('state', {state});
  }

  start() {
    if (this.state !== 'idle') throw new Error('session already started');
    this.setState('connecting');
    let socket;
    try {
      const url = buildSocketUrl(this.url, this.credential, this.query);
      socket = this.protocols.length ? new this.WebSocketImpl(url, this.protocols) : new this.WebSocketImpl(url);
    } catch {
      this.finish('network');
      return;
    }
    this.socket = socket;
    socket.binaryType = 'arraybuffer';
    this.readyTimer = setTimeout(() => {
      if (!this.ready) this.fail('timeout');
    }, this.readyTimeoutMs);
    socket.onopen = () => {
      this.opened = true;
      this.transport = socket.protocol === OPUS_PROTOCOL ? 'opus' : 'pcm';
      this.emit('transport', {transport: this.transport});
      this.setState('starting');
      const start = {type: 'session.start', mode: this.mode, voice: this.voice === DEFAULT_VOICE ? undefined : this.voice,
        greeting: this.greeting};
      if (this.playbackEdits && this.transport === 'pcm') start.playback_edits = true;
      if (this.playbackFeedback) start.playback_feedback = true;
      if (this.inlineReadHelp && this.mode === 'delegation') start.inline_read_help = true;
      if (this.mode === 'delegation') start.agent_id = this.agentId;
      if (this.promptLanguage) start.prompt_language = this.promptLanguage;
      if (this.voiceprint) start.voiceprint = this.voiceprint;
      if (this.memories.length) start.memories = this.memories;
      if (this.mode === 'delegation' && this.tools.length) start.session_tools = this.tools;
      if (this.instructions) start.instructions = this.instructions;
      if (this.instructions && !this.basePrompt) start.base_prompt = false;
      if (this.mode === 'delegation' && this.tools.length && this.withoutTools.length) start.without_tools = this.withoutTools;
      if (this.showPrompt) start.show_prompt = true;
      for (const [name, value] of Object.entries(this.extras)) if (!(name in start) && value !== undefined) start[name] = value;
      if (this.voiceSample) {
        // Keep room for this call's tools and instructions in the gateway's 256 KiB start frame.
        // Eight base64 characters encode three whole PCM16 samples, so a trimmed prefix stays decodable.
        start.voice_sample = '';
        const room = 262144 - new TextEncoder().encode(JSON.stringify(start)).length;
        start.voice_sample = this.voiceSample.slice(0, Math.max(0, Math.floor(room / 8) * 8));
      }
      this.sendJson(start);
    };
    socket.onmessage = event => this.handleMessage(event.data);
    // The close event carries what we can know. Some WebSocket implementations (Node's undici) report a refused
    // handshake with `error` alone and never close: treat that as the close it should have been.
    socket.onerror = () => {
      if (!this.opened) setTimeout(() => this.handleClose(1006, ''), 300);
    };
    socket.onclose = event => this.handleClose(event?.code ?? 1006, event?.reason ?? '');
  }

  handleMessage(data) {
    if (typeof data !== 'string') {
      if (!this.ready || this.suppressed || this.state !== 'live') return;
      const buffer = toArrayBuffer(data);
      if (buffer && buffer.byteLength >= (this.transport === 'opus' ? 1 : 2)) {
        this.receivedPatches += 1;
        this.receivedBytes += buffer.byteLength;
        this.emit('audio', buffer);
      }
      return;
    }
    let frame;
    try {
      frame = JSON.parse(data);
    } catch {
      return;
    }
    if (!frame || typeof frame.type !== 'string') return;
    switch (frame.type) {
      case 'session.ready':
        if (this.ready) return;
        if (this.promptLanguage && frame.prompt_language !== this.promptLanguage) {
          this.fail('server', t('fail.promptLanguage'));
          return;
        }
        this.ready = true;
        clearTimeout(this.readyTimer);
        this.readyInfo = frame;
        this.setState('live');
        this.emit('ready', frame);
        return;
      case 'session.greeting':
        if (this.state !== 'live' || this.greetingReceived || frame.sample_rate !== OUTPUT_SAMPLE_RATE ||
            typeof frame.audio !== 'string' || !frame.audio.length || frame.audio.length > MAX_GREETING_BASE64_LENGTH) return;
        try {
          const raw = atob(frame.audio);
          if (raw.length === 0 || raw.length % 2) return;
          const pcm = Uint8Array.from(raw, byte => byte.charCodeAt(0));
          this.greetingReceived = true;
          this.emit('greeting', pcm.buffer);
          if (typeof frame.text === 'string' && frame.text) this.emit('greeting.text', frame.text);
        } catch {
          // Invalid optional audio should not end the conversation.
        }
        return;
      case 'audio.segment':
      case 'audio.retract':
        if (this.playbackEdits && this.transport === 'pcm' && this.ready && !this.suppressed && typeof frame.id === 'string')
          this.emit(frame.type, frame.id);
        return;
      case 'audio.end':
        if (this.playbackFeedback && this.ready && !this.suppressed && typeof frame.id === 'string' &&
            frame.id && frame.id !== this.lastAudioEnd) {
          this.pendingAudioEnd = this.lastAudioEnd = frame.id;
          this.emit('audio.end', frame);
        }
        return;
      case 'reply.started':
        this.pendingAudioEnd = undefined;
        this.suppressed = false;
        this.emit('reply.started', frame);
        return;
      case 'reply.text':
        if (typeof frame.delta === 'string' && frame.delta) this.emit('reply.text', frame);
        return;
      case 'reply.done':
        this.emit('reply.done', frame);
        return;
      case 'yield':
        this.pendingAudioEnd = undefined;
        this.suppressed = true;
        this.emit('flush', {bargeIn: true, audioComplete: frame.audio_complete === true});
        this.emit('yield', frame);
        return;
      case 'stats':
        this.emit('stats', frame);
        return;
      case 'queue': // {"type":"queue","position":n} while a full gateway holds the socket
        this.emit('queue', frame);
        return;
      case 'task.update':
        if (typeof frame.task_id === 'string') this.emit('task.update', frame);
        return;
      case 'confirm.request':
        if (typeof frame.confirm_id === 'string') this.emit('confirm.request', frame);
        return;
      case 'agent.reconnecting':
      case 'agent.online':
      case 'agent.offline':
        this.emit(frame.type, frame);
        return;
      case 'user.text': {
        const delta = typeof frame.delta === 'string' ? frame.delta : '';
        const final = frame.final === true;
        if (!delta && !final && typeof frame.text !== 'string') return;
        this.emit('user.text', {delta, final, text: typeof frame.text === 'string' ? frame.text : undefined});
        return;
      }
      case 'focus.state':
        if (frame.state === 'on' || frame.state === 'off')
          this.emit('focus.state', {state: frame.state, reason: typeof frame.reason === 'string' ? frame.reason : ''});
        return;
      case 'user.focus':
        if (typeof frame.text === 'string')
          this.emit('user.focus', {turn: frame.turn ?? null, text: frame.text, final: frame.final === true});
        return;
      case 'session.continued':
        this.emit('session.continued', {reason: typeof frame.reason === 'string' ? frame.reason : ''});
        return;
      case 'session.updated':
        this.emit('session.updated', {tools: Array.isArray(frame.session_tools) ? frame.session_tools : undefined,
          voice: typeof frame.voice === 'string' ? frame.voice : undefined});
        return;
      case 'tool_call':
        this.emit('tool_call', frame);
        return;
      case 'error': {
        if (this.ready && /^session_update_/.test(String(frame.code ?? ''))) {
          // A refused session.update leaves the call as it was.
          this.emit('update.failed', {code: frame.code, message: redact(frame.message ?? '')});
          return;
        }
        const kind = classifyError(frame);
        // before ready any error is a refusal; after it, only gateway codes end the session (a model error is a notice)
        if (!this.ready || kind !== 'server') this.fail(kind, frame.message);
        else this.emit('warning', {message: redact(frame.message ?? t('warning.server'))});
        return;
      }
      default:
        return; // tool_call, input.read and anything newer: not used in qa
    }
  }

  handleClose(code, reason) {
    clearTimeout(this.readyTimer);
    if (this.state === 'closed') return;
    if (this.failure) return this.finish(this.failure.kind, this.failure.detail, code);
    if (this.userEnded) return this.finish('ended', undefined, code);
    this.finish(classifyClose(code, reason, this.opened), reason, code);
  }

  /** Mark a failure and close; the close event reports it. */
  fail(kind, detail) {
    if (!this.failure) this.failure = {kind, detail};
    this.closeSocket();
    // a socket that never fires close (already dead) must still end the session
    setTimeout(() => this.handleClose(1006, ''), 1500);
  }

  finish(kind, detail, code) {
    if (this.state === 'closed') return;
    clearTimeout(this.readyTimer);
    this.ready = false;
    this.setState('closed');
    const info = FAILURES[kind] ?? FAILURES.server;
    this.emit('flush');
    this.emit('closed', {kind, message: info.message, retryable: info.retryable, code,
      detail: detail ? redact(detail) : undefined});
  }

  playbackDrained(id) {
    if (!this.ready || this.state !== 'live' || !id || id !== this.pendingAudioEnd) return false;
    this.pendingAudioEnd = undefined;
    return this.sendJson({type: 'playback.drained', id});
  }

  /** Microphone PCM16 16 kHz, or one Opus packet when transport is 'opus'. Dropped until the session is ready (the server would replay it as a backlog). */
  sendAudio(pcm) {
    if (!this.ready || this.state !== 'live') return false;
    if (!this.socketOpen()) return false;
    this.socket.send(pcm);
    this.sentBytes += pcm.byteLength;
    return true;
  }

  /**
   * Typed text; `respond: false` for a note the model should only read (no reply asked for). `modelText`: what the
   * model reads instead (a long paste shortened); the local agent still gets `text`.
   */
  sendText(text, {respond = true, modelText} = {}) {
    const trimmed = String(text ?? '').trim();
    if (!trimmed || !this.ready) return false;
    const sent = this.sendJson({type: 'input.text', role: 'user', text: modelText ?? trimmed, ...(respond ? {respond: true} : {})});
    // The server numbers user texts as they arrive ([paste #n]); a local agent gets them from here (paste-refs.js).
    if (sent) this.userTexts.push({text: trimmed, note: !respond});
    return sent;
  }

  /** Delegation: the result of one of this page's session tools, which the model reads as a tool message. */
  sendToolResult(text, {readHelpFrame} = {}) {
    const inline = this.readyInfo?.inline_read_help === true && Number.isSafeInteger(readHelpFrame) && readHelpFrame >= 0;
    return this.ready && this.sendJson({type: 'input.text', role: 'tool', text: String(text),
      ...(inline ? {inline_read_help: true, tool_call_frame: readHelpFrame} : {})});
  }

  /** Whether the server can change this call's 'session_tools' or 'voice' without hanging up (session.ready). */
  canUpdate(what) {
    const can = this.readyInfo?.session_update;
    return this.ready && Array.isArray(can) && can.includes(what) && (what !== 'session_tools' || this.mode === 'delegation');
  }

  /**
   * Changes the call without hanging up (session.update): `tools` replace this page's session_tools (the server
   * continues the call on a prompt with them at a quiet moment); `voice` (a preset) or `voiceSample` (声音克隆:
   * base64 16 kHz PCM16, at most 6 s so the frame stays under the gateway's 256 KiB) from the next reply.
   * session.updated confirms. Returns whether it was sent.
   */
  update({tools, withoutTools = [], voice, voiceSample} = {}) {
    const frame = {type: 'session.update'};
    if (tools !== undefined) {
      if (!this.canUpdate('session_tools')) return false;
      frame.session_tools = tools;
      if (tools.length && withoutTools.length) frame.without_tools = withoutTools;
    }
    if (voice !== undefined || voiceSample !== undefined) {
      if (!this.canUpdate('voice')) return false;
      if (voiceSample) frame.voice_sample = voiceSample;
      else frame.voice = voice;
    }
    if (Object.keys(frame).length === 1 || !this.sendJson(frame)) return false;
    if (tools !== undefined) Object.assign(this, {tools, withoutTools});
    if (voiceSample) this.voiceSample = voiceSample;
    else if (voice !== undefined) Object.assign(this, {voice, voiceSample: ''});
    return true;
  }

  /** Delegation: answer the computer's confirm.request. */
  confirm(confirmId, approve) {
    return this.ready && this.sendJson({type: 'confirm.response', confirm_id: confirmId, approve: approve === true});
  }

  /** Delegation: stop one task on the computer. */
  cancelTask(taskId) {
    return this.ready && this.sendJson({type: 'task.cancel', task_id: taskId});
  }

  /** Bytes queued on the socket but not yet on the wire: upload backlog. */
  get bufferedAmount() {
    return this.socket?.bufferedAmount ?? 0;
  }

  stop() {
    if (this.state === 'closed' || this.state === 'idle') return;
    this.userEnded = true;
    this.setState('closing');
    if (this.ready) this.sendJson({type: 'session.end'});
    this.closeSocket();
    setTimeout(() => this.handleClose(1000, ''), 1500);
  }

  socketOpen() {
    return this.socket && this.socket.readyState === 1;
  }

  sendJson(frame) {
    if (!this.socketOpen()) return false;
    this.socket.send(JSON.stringify(frame));
    return true;
  }

  closeSocket() {
    try {
      if (this.socket && this.socket.readyState <= 1) this.socket.close(1000);
    } catch {
      // already closing
    }
  }
}

function toArrayBuffer(data) {
  if (data instanceof ArrayBuffer) return data;
  if (ArrayBuffer.isView(data)) return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  return undefined;
}
