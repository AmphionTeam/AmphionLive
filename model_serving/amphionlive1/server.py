"""Realtime AmphionLive-1.0 duplex over one WebSocket, for AmphionLive's ``amphionlive-1`` frontend.

python -m amphionlive1.server --checkpoint /path/to/checkpoint [--port 8765]

The defaults are the recommended settings (README: Settings); every flag is listed by ``--help``.

Binds 127.0.0.1; reach it through ``ssh -L 8765:127.0.0.1:8765``. One session at a time (one model on the GPU).
The Thinker's one-slot step replays from a CUDA graph over a static cache (``engine.GraphedThinker``, sdpa) and the
encoder's chunk step too (``live_encoder``): on an A800 a frame costs ~30 ms; dots (~55 ms per 160 ms patch) runs in its
own process.

Client to server:
  {"type": "session.start", "mode": "qa" | "delegation", "memories": ["..."]}   first message, voice is optional
                         (optional "decode": {"start_pad_bias", "bias_window", "yield_window", "yield_threshold",
                                              "yield_readout", "min_user_speech_frames", "yield_speech_grace_frames",
                                              "yield_null_logit_penalty", "force_reply_after", "force_yield_after",
                                              "force_result_after", "replay_barge_in"}
                          overrides the server's flags for this session)
                         (voice: serena, vivian, sohee, ono_anna, ryan; anything else is the default)
                         (greeting: true enables the pre-rendered connection greeting)
                         (voice_sample: base64 16 kHz mono PCM16, 1.5-12 s: the replies are spoken in that voice;
                          session.ready then says "voice": "clone")
                         (instructions: a session's own rules, e.g. a service-call store's role, menu and policy,
                          after the prompt and a blank line as training writes them; no memories or guidelines then)
                         (base_prompt: false with instructions: the instructions alone, without the
                          coding-assistant prompt)
                         (show_prompt: true puts the system prompt and tools the model reads in session.ready)
                         (without_tools: contract tools to leave out of the tools block, e.g. ["memory"]; needs
                          session_tools)
  binary: microphone audio, PCM16 little-endian mono 16 kHz, any packet size, sent as it is captured
  {"type": "input.text", "role": "user" | "tool", "text": "..."}   read before the next frame
                         (typed text as ``[USER TEXT #n]\\n...``; backend notices as ``progress\\n...``,
                          ``result done\\n...``, ``result failed``, ``result stopped``)
  {"type": "session.update", ...}   batched_server changes a call's tools or voice in place; here it gets
                         {"type": "error", "code": "session_update_unsupported", ...} and the call goes on as it was
Server to client:
  {"type": "session.ready", "input_sample_rate": 16000, "output_sample_rate": 48000, "frame_ms": 80, ...}
  {"type": "session.greeting", "sample_rate": 48000, "text": "...", "audio": "<base64 PCM16>"}   optional
  binary: the assistant's speech, PCM16 little-endian mono 48 kHz, one 160 ms patch per message
  {"type": "reply.started" | "reply.text" | "reply.done" | "yield" | "tool_call" | "tool_call.rejected", ...}
                         see engine.py
  {"type": "stats", "frame": f, "backlog_frames": n, "input_lag_ms": l, "frame_ms_p50": x, "frame_ms_max": y}
      every 2 s; input_lag_ms is how long the newest audio waited before its frames ran
  {"type": "error", "message": "..."}
  {"type": "user.text", "delta": "...", "final": false}   only with ``--user-asr`` (off by default): a caption,
                         not an input. The server loads no separate ASR or VAD model.
  {"type": "session.continued", "reason": "context_limit", "frame": f, "context_tokens": n}
                         the Thinker cache reached --continue-at of --max-slots; the session went on in place from a
                         fresh state plus a transcript of the call (``long_session``); a reply cut by a forced
                         switch ends with reply.done reason context_limit. off by default, ``--continuation`` turns it on.
  (Clients that predate these two ignore them.)

The microphone is the clock: a frame runs when its audio has arrived, so audio must keep coming (silence while
muted). Frames that fall behind (a tool call is written between frames) catch up as fast as the GPU allows.
"""
from __future__ import annotations

import argparse
from typing import Optional
import asyncio
import json
import queue
import statistics
import threading
import time
from pathlib import Path

import numpy as np
import torch
import yaml

from amphionlive1.precision import CUDA_DTYPE
from amphionlive1.engine import MODES, GraphedThinker, LiveDuplexSession, event_log_fields
from amphionlive1.greeting import add_greeting_arguments, send_greeting
from amphionlive1.tool_hold import add_tool_hold_argument, agent_event, hold_for_session
from amphionlive1 import delegation_asr as delegate_text
from amphionlive1.tool_turn import deferred_result, tool_origin
from amphionlive1.idle import PostReplyIdle, listening
from amphionlive1.voice_clone import save_voice_sample
from amphionlive1.layout import DOTS_SR, MimoSessionLayout, add_prompt_profile_argument, checkpoint_contract, session_context
from amphionlive1.long_session import Policy, SingleLongSession, add_long_arguments
from amphionlive1.checkpoint import resolve_prompt_profile, validate_checkpoint
from amphionlive1.model import load_model
from amphionlive1.yield_head import YIELD_READOUTS, null_logit_penalty
from amphionlive1.talker import (ProcessTalker, add_initial_silence_argument, add_reply_overlap_arguments,
                                 add_run_ahead_arguments, initial_silence_patches, load_wave, voice_condition, warm_up_bridge, warm_up_talker)

INPUT_SR = 16000
REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_CONFIG = REPO_ROOT / 'config/model.yaml'
VOICES_DIR = REPO_ROOT / 'voices'


class SessionRecorder:
    """Everything one live session heard and did, for debugging, in ``<record-dir>/<time>_<mode>/``:

    - ``user_16k.wav``: the microphone exactly as it arrived (the model's input, before the 80 ms lag).
    - ``assistant_48k.wav``: each speech patch at the frame that produced it (frame f at f x 80 ms), and
      ``stereo_48k.wav``: both on that clock (left the user, right the assistant).
    - ``events.jsonl``: every event and every text input, with wall time.
    - ``frames.jsonl``: one line per frame: the token (decoded), the pad margin (pad logit over the best other token;
      near 0 means the model almost spoke), the runner-up token, the yield probability, slots inserted before it.
    - ``meta.json``: mode, voice, checkpoint, decode settings, counts and the microphone level per second.
    """

    def __init__(self, root: str, mode: str, voice: str, args):
        self.dir = Path(root) / f'{time.strftime("%Y%m%d-%H%M%S")}_{mode}'
        self.dir.mkdir(parents=True, exist_ok=True)
        self.start = time.time()
        self.lock = threading.Lock()
        self.mic = open(self.dir / 'user_16k.pcm', 'wb')
        self.events = open(self.dir / 'events.jsonl', 'w')
        self.speech: list[tuple[int, np.ndarray]] = []
        self.meta = {'mode': mode, 'voice': voice, 'checkpoint': args.checkpoint, 'started': time.ctime(self.start),
                     'talker_initial_silence_patches': args.talker_initial_silence_patches,
                     'reply_overlap': args.reply_overlap, 'reply_gap_ms': args.reply_gap_ms,
                     'yield_threshold': args.yield_threshold, 'yield_window': args.yield_window,
                     'eos_threshold': args.eos_threshold, 'start_pad_bias': args.start_pad_bias,
                     'yield_readout': args.yield_readout, 'min_user_speech_frames': args.min_user_speech_frames}

    def audio_in(self, data: bytes) -> None:
        self.mic.write(data)

    def event(self, event: dict) -> None:
        pcm = event.get('pcm48k')
        if pcm is not None:
            self.speech.append((int(event.get('capture_frame', event['frame'])), np.asarray(pcm).copy()))
            return
        row = {k: v for k, v in event.items() if not k.startswith('_')}
        row['t'] = round(time.time() - self.start, 3)
        with self.lock:
            self.events.write(json.dumps(row, ensure_ascii=False, default=float) + '\n')
            self.events.flush()

    def close(self, session: LiveDuplexSession, tokenizer) -> None:
        import soundfile as sf
        self.mic.close()
        self.events.close()
        raw = np.fromfile(self.dir / 'user_16k.pcm', dtype='<i2')
        sf.write(self.dir / 'user_16k.wav', raw, INPUT_SR)
        (self.dir / 'user_16k.pcm').unlink()
        user = raw.astype(np.float32) / 32768.0
        spans = []
        cursor = 0
        for frame, pcm in self.speech:
            at = max(cursor, frame * 3840)
            cursor = at + len(pcm)
            spans.append((at, cursor, pcm))
        total = max(len(user) * 3, cursor)
        assistant = np.zeros(total, dtype=np.float32)
        for start, end, pcm in spans:
            assistant[start:end] = pcm
        sf.write(self.dir / 'assistant_48k.wav', assistant, DOTS_SR)
        user48 = (np.interp(np.arange(total) / 3.0, np.arange(len(user)), user, right=0.0).astype(np.float32)
                  if len(user) else np.zeros(total, dtype=np.float32))
        sf.write(self.dir / 'stereo_48k.wav', np.stack([user48, assistant], 1), DOTS_SR)
        decode = lambda t: tokenizer.decode([t], skip_special_tokens=False)
        with open(self.dir / 'frames.jsonl', 'w') as f:
            for row in session.trace or []:
                f.write(json.dumps(dict(row, tok=decode(row['tok']), alt=decode(row['alt'])), ensure_ascii=False) + '\n')
        seconds = len(user) // INPUT_SR
        rms = [float(np.sqrt(np.mean(user[i * INPUT_SR:(i + 1) * INPUT_SR] ** 2))) for i in range(seconds)]
        self.meta.update(frames=session.f, mic_seconds=round(len(user) / INPUT_SR, 2), speech_patches=len(self.speech),
                         mic_rms_per_second=[round(r, 4) for r in rms], mic_peak=float(np.abs(user).max(initial=0)))
        (self.dir / 'meta.json').write_text(json.dumps(self.meta, indent=1))
        print(f'[serve] recorded {self.dir}', flush=True)


from amphionlive1.deferred_listening import speech_grace_frames
from amphionlive1.decode_presets import (DEFAULT_FORCE_REPLY_AFTER, DEFAULT_FORCE_RESULT_AFTER,
                                         add_decode_preset_argument, apply_decode_preset)
# Resolve header and Talker settings from the training metadata and serving overrides.
from amphionlive1.run_settings import RUN_KEYS, run_settings


class _SessionFailed(RuntimeError):
    """A model-step failure has already been reported; the session must stop."""


class Server:
    def __init__(self, args):
        validate_checkpoint(args.checkpoint)
        self.args = args
        cfg = yaml.safe_load(Path(args.config).read_text())
        for key in ('talker_from', 'thinker_base'):
            if getattr(args, key, None):
                cfg[key] = getattr(args, key)
        cfg['talker_initial_silence_patches'] = args.talker_initial_silence_patches
        cfg['reply_overlap'], cfg['reply_gap_ms'] = args.reply_overlap, args.reply_gap_ms
        cfg['talker_run_ahead_ms'] = getattr(args, 'talker_run_ahead_ms', 0)
        cfg['talker_trim_lead_ms'] = getattr(args, 'talker_trim_lead_ms', None)
        self.run, source = run_settings(args, cfg)
        cfg.update(self.run)       # the talker process reads talker_number_words from cfg
        print(f'[serve] run settings {self.run} from {source}', flush=True)
        self.device = torch.device('cuda')
        # sdpa: the graphed Thinker's static cache needs it (flash-attention 2 reads the cache's padding).
        cfg['attn_implementation'] = 'sdpa'
        t = time.time()
        self.talker = None
        if args.talker == 'process':
            # dots in its own process on the same GPU (talker.py); it loads while the Thinker does.
            self.talker = ProcessTalker(cfg, args.checkpoint, args.voice_ref, eos_threshold=args.eos_threshold,
                                        optimize=args.dots_optimize, warmup_patches=args.warmup_patches,
                                        cpu_threads=args.cpu_threads)
        self.model, tokenizer = load_model(cfg, args.checkpoint, self.device, with_dots=args.talker == 'inline')
        self.contract, _ = checkpoint_contract(args.checkpoint)
        prompt_profile = resolve_prompt_profile(
            self.model._causal().config, self.contract, profile=getattr(args, 'prompt_profile', 'auto'))
        self.layout = MimoSessionLayout(tokenizer, self.contract, memory_tool=getattr(args, 'memory_tool', None),
                                        prompt_profile=prompt_profile)
        framed, header = self.run['header_frames'], list(self.layout.header_ids)
        if framed and framed < len(header) and framed != 1:
            raise SystemExit(f'header_frames {framed}: the server supports 1 or the whole header')
        # header_frames 1: only <|im_start|> takes a frame; the rest of the header is written between frames.
        self.header_tail = header[1:] if framed in (0, 1) else None
        self.decision_with_word = framed == 0
        self.speech_delay = self.run['speech_delay_frames']
        self.number_words = self.run['talker_number_words']
        print(f'[serve] Thinker loaded in {time.time() - t:.0f} s; reply header '
              f'{"one frame" if self.header_tail else "one frame per token"}; talker numbers as '
              f'{"words" if self.number_words else "digits"}', flush=True)
        if args.cpu_threads > 0:
            # Loading wants every core; serving is a few Python threads. A pool per visible core (255 here) burns a
            # container CPU quota (e.g. 31 cores) and gets the frame loop throttled. Set before any
            # warm-up: torch.compile guards on the thread count, and a later change recompiles every warmed graph.
            torch.set_num_threads(args.cpu_threads)
        self.g_cond = None
        self.g_conds = {}
        if args.talker == 'inline':
            if args.dots_optimize:
                # dots' core in bf16 so its static cache gets one dtype.
                self.model.dots.core.to(CUDA_DTYPE)
                self.model.dots.set_optimize(True)
            with torch.no_grad(), torch.autocast('cuda', dtype=CUDA_DTYPE):
                self.model.talker_initial_silence = initial_silence_patches(self.model.dots,
                                                                          args.talker_initial_silence_patches)
                self.g_cond = self.g_conds[args.voice_ref] = voice_condition(
                    self.model, load_wave(args.voice_ref), self.device)
                if args.dots_optimize and args.warmup_patches > 0:
                    took = warm_up_talker(self.model, self.g_cond, args.warmup_patches)
                    took += warm_up_bridge(self.model, self.g_cond)
                    print(f'[serve] talker warm-up {took:.0f} s', flush=True)
        else:
            print(f'[serve] talker process ready ({self.talker.wait_ready():.0f} s with warm-up)', flush=True)
        self.thinker = GraphedThinker(self.model, args.max_slots) if args.cuda_graph else None
        self.transcriber, self.long = None, None
        if args.user_asr:
            from amphionlive1.user_asr import make_transcriber
            self.transcriber = make_transcriber(cfg['encoder_path'], self.device, max_rows=2,
                                                language=args.asr_language,
                                                final_silence_frames=max(1, args.asr_final_ms // 80),
                                                cuda_graph=args.cuda_graph)
            self.transcriber.warm_up()
            print('[serve] user ASR on: Nemotron RNNT captions only; not fed to the Thinker', flush=True)
        else:
            print('[serve] user ASR off', flush=True)
        if args.idle_pause:
            print('[serve] post-reply idle pause: WebRTC VAD, 3 seconds', flush=True)
        if args.force_reply_after:
            print(f'[serve] unanswered speech: reply forced after {args.force_reply_after:g} s of silence (WebRTC VAD)',
                  flush=True)
        for mode in MODES:     # first-use allocations, kernels and CUDA graphs, before anyone is waiting
            session = self.new_session(mode, [])
            session.push_audio(torch.zeros(INPUT_SR * 3))   # past the first encoder chunk: captures its graph
            # A long insert: the first several-slot prefill into the static cache otherwise stalls ~15 s live.
            session.insert('user', '[USER TEXT #1]\n' + 'Write a function that sorts a list of strings. ' * 40)
            session.push_audio(torch.zeros(INPUT_SR * 3))
            session.close()
        torch.cuda.empty_cache()
        self.busy = threading.Lock()
        self.send_delays: list[float] = []

    def voice_path(self, name) -> str:
        folder = Path(self.args.voices_dir)
        name = str(name).strip().lower() if name else name
        for candidate in (f'{name}_en_ref_16k.wav', f'{name}_ref_16k.wav', f'{name}.wav'):
            if name and '/' not in str(name) and (folder / candidate).is_file():
                return str(folder / candidate)
        return self.args.voice_ref

    def decode_settings(self, overrides: Optional[dict] = None) -> dict:
        """The server's decode settings, with what a session.start overrides (to compare settings on one server)."""
        a = self.args
        settings = {'start_pad_bias': a.start_pad_bias, 'yield_window': a.yield_window,
                    'yield_threshold': a.yield_threshold,
                    'bias_window': None if a.bias_window is None else list(a.bias_window),
                    'yield_null_logit_penalty': getattr(a, 'yield_null_logit_penalty', 0.0),
                    'yield_readout': None if a.yield_readout == 'auto' else a.yield_readout,
                    'min_user_speech_frames': a.min_user_speech_frames,
                    'yield_speech_grace_frames': getattr(a, 'yield_speech_grace_frames', 0),
                    'force_reply_after': getattr(a, 'force_reply_after', DEFAULT_FORCE_REPLY_AFTER),
                    'force_yield_after': getattr(a, 'force_yield_after', 0.0),
                    'force_result_after': getattr(a, 'force_result_after', DEFAULT_FORCE_RESULT_AFTER),
                    'replay_barge_in': getattr(a, 'replay_barge_in', True)}
        for key, value in (overrides or {}).items():
            if key not in settings or value is None:
                continue
            if key == 'bias_window':
                settings[key] = [int(v) for v in value]
            elif key == 'yield_speech_grace_frames':
                settings[key] = speech_grace_frames(value)
            elif key == 'replay_barge_in':
                settings[key] = value is True or str(value).lower() in ('1', 'true', 'on')
            elif key in ('yield_window', 'min_user_speech_frames'):
                settings[key] = int(value)
            elif key == 'yield_null_logit_penalty':
                settings[key] = null_logit_penalty(value)
            elif key == 'yield_readout':
                settings[key] = None if value == 'auto' else str(value)
            else:
                settings[key] = float(value)
        return settings

    def new_session(self, mode: str, memories: list[str], voice=None, overrides: Optional[dict] = None,
                    tools=None, system_text: Optional[str] = None) -> LiveDuplexSession:
        a = self.args
        d = self.decode_settings(overrides)
        voice = voice or self.args.voice_ref
        g_cond = None
        if self.talker is not None:
            self.talker.reset(voice)
        else:
            if voice not in self.g_conds:
                with torch.no_grad(), torch.autocast('cuda', dtype=CUDA_DTYPE):
                    self.g_conds[voice] = voice_condition(self.model, load_wave(voice), self.device)
            g_cond = self.g_conds[voice]
        return LiveDuplexSession(self.model, self.layout, mode=mode, memories=memories, talker=self.talker,
                                 g_cond=g_cond, thinker=self.thinker, yield_threshold=d['yield_threshold'],
                                 eos_threshold=a.eos_threshold, start_pad_bias=d['start_pad_bias'],
                                 yield_window=d['yield_window'], talker_number_words=self.number_words,
                                 header_tail=self.header_tail, decision_with_word=self.decision_with_word,
                                 speech_delay=self.speech_delay,
                                 session_tools=tools, system_text=system_text, yield_readout=d['yield_readout'],
                                 yield_null_logit_penalty=d['yield_null_logit_penalty'],
                                 min_user_speech_frames=d['min_user_speech_frames'],
                                 yield_speech_grace_frames=d['yield_speech_grace_frames'],
                                 force_reply_after=d['force_reply_after'], force_yield_after=d['force_yield_after'],
                                 force_result_after=d['force_result_after'], replay_barge_in=d['replay_barge_in'],
                                 reply_overlap=a.reply_overlap, reply_gap_ms=a.reply_gap_ms,
                                 bias_window=None if d['bias_window'] is None else tuple(d['bias_window']))

    async def handle(self, ws):
        if not self.busy.acquire(blocking=False):
            await ws.send(json.dumps({'type': 'error', 'message': 'another session is running'}))
            await ws.close()
            return
        try:
            await self._session(ws)
        finally:
            self.busy.release()

    async def _session(self, ws):
        first = json.loads(await ws.recv())
        mode = first.get('mode', 'delegation')
        if first.get('type') != 'session.start' or mode not in MODES:
            await ws.send(json.dumps({'type': 'error', 'message': f'expected session.start with mode in {MODES}'}))
            return
        if getattr(self.layout, 'memory_disabled', False):
            first.pop('memories', None)
        memories = [str(m) for m in first.get('memories') or []]
        loop = asyncio.get_running_loop()
        out: asyncio.Queue = asyncio.Queue()
        work: queue.Queue = queue.Queue()
        voice = self.voice_path(first.get('voice'))
        overrides = first.get('decode') or {}
        try:
            if first.get('voice_sample') is not None:
                # The same reference conditions the greeting and all subsequent replies.
                voice = str(save_voice_sample(first['voice_sample'], self.args.clones_dir))
            language = first.get('prompt_language', self.args.prompt_language)
            system, tools, memories = session_context(self.layout, first, mode, language, memories)
            if self.args.greet_first_prompt and str(first.get('instructions') or '').strip():
                # A service call (a session with its own instructions) opens with the agent's greeting: the line ends
                # the system message, as the 1123v3 finetune trained greet-first sessions.
                system = f'{system}\n\n{self.args.greet_first_prompt.strip()}'
        except ValueError as error:
            await ws.send(json.dumps({'type': 'error', 'message': str(error)}))
            return
        session = await loop.run_in_executor(None, self.new_session, mode, memories, voice, overrides, tools, system)
        session.playback_feedback = first.get('playback_feedback') is True
        print(f'[serve] session start: {mode}, voice {Path(voice).name}, {len(memories)} memories, '
              f'decode {self.decode_settings(overrides)}, '
              f'{len(session.system_ids)} prompt tokens',
              flush=True)
        recorder = None
        if self.args.record_dir:
            recorder = SessionRecorder(self.args.record_dir, mode, Path(voice).stem, self.args)
            recorder.meta.update(self.decode_settings(overrides))
            recorder.meta['run'] = self.run
            recorder.meta['prompt_language'] = language
            session.trace = []
        self.recorder = recorder
        self.long = SingleLongSession(
            session, transcriber=self.transcriber, continuation=self.args.continuation, mode=mode, memories=memories,
            policy=Policy(self.args.max_slots, continue_at=self.args.continue_at, fmt=self.args.continue_format,
                          budget=self.args.continue_budget, method=self.args.continue_method,
                        trim=self.args.continue_trim, evict_window=self.args.evict_window or None), log=lambda line: print(line, flush=True))
        def wake():
            session.encoder.reset_acoustic_cache()
            self.long.restart_utterance()

        session.idle = PostReplyIdle(on_wake=wake) if self.args.idle_pause else None
        worker = threading.Thread(target=self._work, args=(session, work, loop, out), daemon=True)
        worker.start()
        asr = delegate_text.for_session(self.args, first)
        sender = asyncio.create_task(self._send(ws, out, asr))
        try:
            await ws.send(json.dumps({'type': 'session.ready', 'mode': mode, 'prompt_language': language, 'input_sample_rate': INPUT_SR,
                                      'output_sample_rate': DOTS_SR, 'frame_ms': 80,
                                      'agent_event_queue': True,
                                      'model': Path(self.args.checkpoint).name, 'idle_pause': self.args.idle_pause,
                                      'voice': 'clone' if first.get('voice_sample') is not None else Path(voice).stem,
                                      # Speech made ahead of real time needs less cushion in the player.
                                      **({'audio_prime_ms': 100} if getattr(self.args, 'talker_run_ahead_ms', 0) and self.talker is not None
                                         else {}),
                                      'decode': dict(self.decode_settings(overrides), yield_readout=session.yield_readout),
                                      # show_prompt: what this session's model reads, for a demo page to display.
                                      **({'memory_enabled': False} if getattr(self.layout, 'memory_disabled', False) else {}),
                                      **({'system_prompt': system, 'tools': [t['function'] for t in self.layout.tool_block(session.system_tools) or []]}
                                         if first.get('show_prompt') is True else {})}))
            async def synthesize(text):
                if session.talker is None:
                    raise RuntimeError('greeting synthesis requires a Talker')

                def render():
                    with torch.no_grad(), torch.autocast('cuda', dtype=CUDA_DTYPE):
                        request = time.monotonic_ns()
                        session.talker.send(('greeting', text, request))
                        deadline = time.monotonic() + 20
                        while time.monotonic() < deadline:
                            for item in session.talker.poll():
                                if item[0] not in ('greeting', 'greeting_error') or item[2] != request:
                                    continue
                                if item[0] == 'greeting':
                                    return item[1]
                                if item[0] == 'greeting_error':
                                    raise RuntimeError(item[1])
                            time.sleep(.01)
                        raise TimeoutError('Talker greeting timed out')
                return await loop.run_in_executor(None, render)

            await send_greeting(ws, self.args, first, voice, recorder,
                                language=language, synthesize=synthesize)
            async for message in ws:
                if isinstance(message, bytes):
                    if recorder is not None:
                        recorder.audio_in(message[:len(message) // 2 * 2])
                    pcm = np.frombuffer(message[:len(message) // 2 * 2], dtype='<i2').astype(np.float32) / 32768.0
                    if asr is not None:
                        asr.feed(message)
                    work.put(('audio', torch.from_numpy(pcm), time.time()))
                    continue
                frame = json.loads(message)
                if asr is not None:
                    asr.client(frame)
                if recorder is not None:
                    record = dict(frame, type='client.' + str(frame.get('type')))
                    if getattr(self.layout, 'memory_disabled', False):
                        record.pop('memories', None)
                    if 'voice_sample' in record:
                        record['voice_sample'] = len(str(record['voice_sample']))
                    recorder.event(record)
                if frame.get('type') == 'input.text' and frame.get('role') in ('user', 'tool') and frame.get('text'):
                    respond = frame['role'] == 'user' and frame.get('respond') is True
                    work.put(('insert', frame['role'], str(frame['text']), tool_origin(frame), respond, agent_event(frame)))
                elif frame.get('type') == 'playback.drained' and session.playback_feedback:
                    work.put(('playback.drained', frame.get('id')))
                elif frame.get('type') == 'session.update':
                    # batched_server changes tools and voice in place; one session here has no such switch. Not fatal.
                    out.put_nowait({'type': 'error', 'code': 'session_update_unsupported',
                                    'message': 'this server cannot change tools or voice during a call',
                                    '_t': time.time()})
                elif frame.get('type') == 'session.end':
                    break
        except Exception as error:      # the client went away
            print(f'[serve] connection ended: {error!r}', flush=True)
        finally:
            work.put(('close',))
            await loop.run_in_executor(None, worker.join)
            sender.cancel()
            if asr is not None:
                await asr.close()
            if recorder is not None:
                try:
                    await loop.run_in_executor(None, recorder.close, session, self.layout.tokenizer)
                except Exception as error:
                    print(f'[serve] recording failed: {error!r}', flush=True)
            del session
            torch.cuda.empty_cache()
            print('[serve] session closed', flush=True)

    def _work(self, session: LiveDuplexSession, work: queue.Queue, loop, out: asyncio.Queue):
        try:
            self._work_inner(session, work, loop, out)
        except _SessionFailed:
            session.close()
        except Exception as error:
            import traceback
            traceback.print_exc()
            loop.call_soon_threadsafe(out.put_nowait, {
                'type': 'error', 'message': f'{type(error).__name__}: {error}',
                '_fatal': True, '_t': time.time()})
            session.close()

    def _work_inner(self, session: LiveDuplexSession, work: queue.Queue, loop, out: asyncio.Queue):
        """The GPU side: every queued packet at once, so frames that fell behind catch up in one go."""
        recorder = self.recorder

        hold = hold_for_session(self.args, vars(self.args))

        def emit(event):
            if recorder is not None:
                recorder.event(event)
            event['_t'] = time.time()
            loop.call_soon_threadsafe(out.put_nowait, event)
            if event.get('type') in ('tool_call', 'reply.started', 'reply.done'):
                hold.observe(event, time.time())     # the turn rule (tool_hold.py); released at the next packet
        pending_inputs = []

        def read_input(item):
            _, role, text, origin, respond, *progress = item
            if progress and progress[0] is not None and progress[0].is_set():
                emit(deferred_result(origin, session.f, 'agent_progress_superseded'))
                return
            if session.spoken_turns.supersedes(origin):
                emit(deferred_result(origin, session.f))
                return
            session.insert(role, text)
            if respond:
                session.typed_reply_pending = True
            if self.long is not None:
                self.long.on_insert(role, text)
            emit({'type': 'input.read', 'role': role, 'frame': session.f})

        def read_pending():
            for item in pending_inputs:
                read_input(item)
            pending_inputs.clear()

        last_stats = time.time()
        self.lags = {'packet_to_frames': [], 'emit_to_send': self.send_delays}
        if self.talker is not None:
            self.lags['collect'] = self.talker.delays
            self.talker.delays.clear()
        self.send_delays.clear()
        playback_feedback = getattr(session, 'playback_feedback', False)

        def release_playback():
            events = session.release_playback()
            if events and session.idle:
                session.idle.observe(events)
            if events and self.long is not None:
                self.long.observe(events)
            for event in events:
                emit(event)

        while True:
            timeout = session.playback_timeout() if playback_feedback else None
            if timeout == 0:
                release_playback()
                continue
            try:
                items = [work.get(timeout=timeout)]
            except queue.Empty:
                # A client can stop sending the microphone clock without closing the socket.
                release_playback()
                continue
            while not work.empty():
                items.append(work.get_nowait())
            now = time.time()
            for item in items:
                if item[0] == 'audio':
                    hold.audio(item[1].numpy(), item[2])
            # A backend event said over the user's words waits until they stop (tool_hold.py); held ones come back
            # after this packet's audio, so the model hears the user first.
            for item in items:
                if item[0] == 'insert' and item[1] == 'user':
                    hold.user_turn(now)
            ready = []
            for item in items:
                if item[0] == 'insert' and item[1] == 'tool':
                    accepted, progress_cancelled = hold.accept_agent_event(item[5] if len(item) > 5 else None)
                    if not accepted:
                        continue
                    item = (*item[:5], progress_cancelled)
                    if hold.offer(item, now, progress_cancelled):
                        continue
                ready.append(item)
            items = ready + hold.release(now)
            for event in hold.events():
                emit(event)
            audio, closing = [], False
            for item in items:
                if item[0] in ('insert', 'playback.drained'):
                    if audio:       # preserve the order of microphone audio and control messages
                        self._push(session, torch.cat(audio), emit, read_pending)
                        audio = []
                    if item[0] == 'playback.drained':
                        if session.ack_playback(item[1]):
                            release_playback()
                        continue
                    if session.idle:
                        session.idle.inserted()
                    if item[3] is not None or pending_inputs:
                        # Check ownership after the next microphone packet and before its first model step.
                        pending_inputs.append(item)
                    else:
                        read_input(item)
                elif item[0] == 'audio':
                    audio.append(item[1])
                    oldest = item[2] if len(audio) == 1 else oldest
                else:
                    closing = True
            if audio:
                self._push(session, torch.cat(audio), emit, read_pending)
                self.lags['packet_to_frames'].append(time.time() - oldest)
            if closing:
                for event in (self.long.close() if self.long is not None else []) + session.close():
                    emit(event)
                for name, values in self.lags.items():
                    if values:
                        v = sorted(values)
                        print(f'[serve] {name}: n {len(v)} p50 {1000 * v[len(v) // 2]:.0f} p99 '
                              f'{1000 * v[int(len(v) * .99)]:.0f} max {1000 * v[-1]:.0f} ms', flush=True)
                return
            if time.time() - last_stats >= 2.0 and session.frame_seconds:
                recent = session.frame_seconds[-50:]
                lag = self.lags['packet_to_frames'][-1] if self.lags['packet_to_frames'] else 0.0
                emit({'type': 'stats', 'frame': session.f, 'backlog_frames': session.backlog_frames,
                      'idle_paused': bool(session.idle and session.idle.paused),
                      'input_lag_ms': round(1000 * lag),
                      'frame_ms_p50': round(1000 * statistics.median(recent), 1),
                      'frame_ms_max': round(1000 * max(recent), 1)})
                last_stats = time.time()

    def _push(self, session, pcm, emit, read_pending=None):
        def deliver(events):
            for event in events:
                # The engine already warned about rejected calls, including offline and warm-up.
                if event['type'] in ('tool_call', 'session.continued') or (
                        self.args.verbose and event['type'] != 'tool_call.rejected'):
                    print(f'[serve] {event["type"]} frame {event.get("frame")}: '
                          f'{event_log_fields(event)}', flush=True)
                emit(event)

        def frame_done(events):
            # Sent as soon as the frame is done: after a stall the backlog catches up in this one push, and the
            # reply's first speech must not wait for all of it.
            if session.idle:
                session.idle.observe(events)
            if self.long is not None:
                self.long.observe(events)
            deliver(events)
        try:
            # Recheck listening between encoder chunks when several microphone packets are queued.
            packets = pcm.split(2560) if session.idle else (pcm,)
            for packet in packets:
                if session.idle:
                    packet = session.idle.admit(packet, listening(session))
                    if not packet.numel():
                        continue
                session.push_audio(packet, on_frame=frame_done, before_frames=read_pending)
                if self.long is not None:
                    deliver(self.long.after_push())
        except Exception as error:
            import traceback
            traceback.print_exc()
            emit({'type': 'error', 'message': f'{type(error).__name__}: {error}', '_fatal': True})
            raise _SessionFailed(str(error)) from error

    async def _send(self, ws, out: asyncio.Queue, delegation_asr=None):
        while True:
            event = await out.get()
            fatal = event.pop('_fatal', False)
            self.send_delays.append(time.time() - event.pop('_t'))
            pcm = event.pop('pcm48k', None)
            if pcm is not None:
                await ws.send((pcm.clamp(-1, 1) * 32767).round().to(torch.int16).numpy().astype('<i2').tobytes())
            else:
                outgoing = delegation_asr.outgoing(event) if delegation_asr is not None else event
                await ws.send(json.dumps(outgoing, ensure_ascii=False))
            if fatal:
                await ws.close(code=1011, reason='model step failed')
                return


@torch.no_grad()
def replay_fdb(server, source: Path, output: Path, files):
    """Replay on the input frame clock. A yield cancels only speech still queued at that frame."""
    import soundfile as sf
    from dots_tts.utils.audio import high_quality_resample

    for path in files:
        wave = load_wave(str(path))
        session = server.new_session('qa', [], system_text=server.args.fdb_prompt)
        stream = torch.nn.functional.pad(wave, (0, 1280 * (server.speech_delay + 3)))
        events = []
        for block in stream.split(1280):
            events.extend(session.push_audio(block))
        audio = torch.zeros(len(stream) * 3)
        cursor = 0
        for event in events + session.close():
            if event['type'] == 'yield':
                stop = event['frame'] * 3840  # 80 ms at 48 kHz
                audio[stop:cursor] = 0
                cursor = min(cursor, stop)
            elif event['type'] == 'audio':
                at = max(cursor, event['frame'] * 3840)
                pcm = event['pcm48k'].reshape(-1)
                audio[at:at + len(pcm)] = pcm[:max(0, len(audio) - at)]
                cursor = at + len(pcm)
        samples = high_quality_resample(audio[None, :max(cursor, len(wave) * 3)], orig_sr=DOTS_SR, target_sr=24000)
        if not torch.isfinite(samples).all():
            raise ValueError(f'nonfinite audio for {path}')
        dest = output / path.relative_to(source).with_name(path.name.replace('input', 'output'))
        dest.parent.mkdir(parents=True, exist_ok=True)
        sf.write(dest, samples[0, :round(len(wave) * 1.5)].clamp(-1, 1).numpy(), 24000, subtype='PCM_16')
        print(dest, flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--prompt-language', choices=('en', 'zh'), default='en', help='default system prompt language')
    add_prompt_profile_argument(ap)
    ap.add_argument('--checkpoint', required=True, help='local native checkpoint or Hugging Face download directory')
    ap.add_argument('--config', default=str(DEFAULT_CONFIG), help='base model paths and architecture (config/model.yaml)')
    ap.add_argument('--fdb', nargs=2, type=Path, metavar=('INPUT', 'OUTPUT'),
                    help='replay FD-Bench WAVs offline with the inline Talker and exit without listening')
    ap.add_argument('--fdb-prompt', help='override the standalone English QA prompt for FD-Bench')
    ap.add_argument('--host', default='127.0.0.1')
    ap.add_argument('--port', type=int, default=8765)
    ap.add_argument('--voice-ref', default=str(VOICES_DIR / 'ts004-reference.wav'),
                    help='default voice: a reference recording')
    ap.add_argument('--clones-dir', default=str(REPO_ROOT / 'runs/voice-clones'),
                    help='where session.start voice_sample recordings are saved as Talker references (voice cloning)')
    ap.add_argument('--voices-dir', default=str(VOICES_DIR),
                    help='session.start "voice": NAME picks NAME_en_ref_16k.wav (or NAME_ref_16k.wav) here')
    add_greeting_arguments(ap)
    add_tool_hold_argument(ap)
    add_decode_preset_argument(ap)
    ap.add_argument('--yield-null-logit-penalty', type=null_logit_penalty, default=0.0,
                    help='subtract from the auxiliary logit before the maximum in --yield-readout either')
    ap.add_argument('--yield-speech-grace-frames', type=speech_grace_frames, default=None,
                    help='retain confirmed speech for a delayed model yield score (0–20 frames of 80 ms, '
                         'default: --decode-preset)')
    ap.add_argument('--yield-threshold', type=float, default=None, help='default: --decode-preset')
    ap.add_argument('--yield-window', type=int, default=None,
                    help='stop talking when 1 - prod(1 - p) over the last N frames reaches --yield-threshold '
                         '(default: --decode-preset)')
    ap.add_argument('--yield-readout', choices=('auto',) + YIELD_READOUTS, default='auto',
                    help='what the yield head reads on text-writing frames: the Thinker state (real), its null state '
                         '(null, V4.1 on) or the larger of the two (either); auto: null when the head has a null state, else real')
    ap.add_argument('--min-user-speech-frames', type=int, default=None,
                    help='a yield needs this many 80 ms blocks of user speech (microphone energy VAD); 0: off '
                         '(default: --decode-preset)')
    ap.add_argument('--eos-threshold', type=float, default=0.8)
    ap.add_argument('--start-pad-bias', type=float, default=None,
                    help='added to the pad logit when a reply may start (0 turns it off; default: --decode-preset)')
    ap.add_argument('--bias-window', type=int, nargs=2, default=None, metavar=('FROM', 'TO'),
                    help='apply --start-pad-bias only FROM..TO frames after the user stops talking, until a reply '
                         'starts (6 38: 0.5-3 s; default: --decode-preset)')
    ap.add_argument('--force-yield-after', type=float, default=0.0, metavar='SECONDS',
                    help='when the user talks over a speaking reply this long (microphone level, short pauses '
                         'allowed), stop the reply as a barge-in even if the yield score stays low (default 0: off)')
    ap.add_argument('--force-result-after', type=float, default=DEFAULT_FORCE_RESULT_AFTER, metavar='SECONDS',
                    help='when a backend final result (result done/failed) has been read and this long passes with '
                         'no reply and the user quiet, force a reply to start (default %(default)s; 0: off)')
    ap.add_argument('--replay-barge-in', action=argparse.BooleanOptionalAction, default=True,
                    help='after a yield, feed the user audio spoken over the cut reply again as listening slots, so the '
                         'next reply hears the whole interruption (it reached the Thinker only faintly while the reply '
                         'was being written)')
    ap.add_argument('--greet-first-prompt', default='', metavar='TEXT',
                    help='append this line (after a blank line) to the system prompt of sessions with their own '
                         'instructions (service calls), as 1123v3 trained greet-first sessions ("Greet the user '
                         'first."): the model opens such a call, so it gets no pre-rendered greeting')
    ap.add_argument('--force-reply-after', type=float, default=DEFAULT_FORCE_REPLY_AFTER, metavar='SECONDS',
                    help='when the user spoke (WebRTC VAD) and this much silence follows with no reply, force the '
                         'reply to start; the model still writes it (default %(default)s; 0 turns it off)')
    ap.add_argument('--dots-optimize', action=argparse.BooleanOptionalAction, default=True,
                    help="dots' compiled fast path (the warm-up compiles it); needed for real time")
    ap.add_argument('--talker-from', default=None,
                    help="another checkpoint's talker (bridge.pt, dots_core.pt); default: the checkpoint's, or "
                         'dots.tts as released when it has none (checkpoints trained without speech)')
    ap.add_argument('--thinker-base', default=None,
                    help="LoRA checkpoints: the base the adapters merge into ('pretrained' or an lm.pt), when the "
                         "checkpoint's training-time base path is not on this machine")
    ap.add_argument('--memory-tool', action=argparse.BooleanOptionalAction, default=None,
                    help='enable saved notes and edits, or omit the tool with --no-memory-tool (training and 9B profiles default to the definition only)')
    add_initial_silence_argument(ap)
    add_reply_overlap_arguments(ap)
    add_run_ahead_arguments(ap)
    ap.add_argument('--talker', choices=['inline', 'process'], default='process',
                    help='dots in the frame loop, or in its own process on the same GPU')
    ap.add_argument('--no-cuda-graph', dest='cuda_graph', action='store_false',
                    help='the eager dynamic-cache Thinker (~41 ms a frame instead of ~16)')
    ap.add_argument('--max-slots', type=int, default=16384,
                    help='Thinker cache length: one slot per 80 ms frame plus prompt, inserts and tool calls')
    ap.add_argument('--record-dir', default=str(REPO_ROOT / 'runs/recordings'),
                    help='save every session (mic, speech, events, per-frame trace) here; empty to turn off')
    ap.add_argument('--cpu-threads', type=int, default=4,
                    help='torch CPU threads per process once loaded (0: leave the default, one per visible core)')
    ap.add_argument('--warmup-patches', type=int, default=499)
    ap.add_argument('--verbose', action='store_true', help='log every event, not only tool calls')
    ap.add_argument('--speech-delay-frames', choices=['auto', '0', '1', '2'], default='0',
                    help='extra Thinker frames before the first talker patch is due (default 0: start on available '
                         "text, as the release serves; auto: the checkpoint's training setting)")
    ap.add_argument('--header-frames', choices=['auto', '0', '1', 'full'], default='auto',
                    help="frames the reply header takes: 0 for no extra frames, 1 for one frame, full for one per token; "
                         "auto reads the run's train_config.yaml or the checkpoint format's defaults")
    ap.add_argument('--talker-number-words', choices=['auto', 'on', 'off'], default='auto',
                    help='the talker reads numbers as words; auto resolves the saved run setting')
    add_long_arguments(ap)
    delegate_text.add_arguments(ap)
    args = ap.parse_args()
    delegate_text.validate_arguments(ap, args)
    preset, filled = apply_decode_preset(args)
    print(f'[serve] decode preset {preset} for {", ".join(filled) or "nothing (all set by flags)"}', flush=True)
    if args.fdb:
        from amphionlive1.layout import QA_SYSTEM_PROMPT
        source, output = args.fdb
        files = sorted(p for p in source.rglob('*input.wav') if p.name in ('input.wav', 'clean_input.wav') and p.is_file())
        if not files:
            ap.error(f'no FD-Bench input WAVs under {source}')
        if output.exists():
            ap.error(f'use a new output directory: {output}')
        args.talker = 'inline'
        args.fdb_prompt = args.fdb_prompt or QA_SYSTEM_PROMPT
        return replay_fdb(Server(args), source, output, files)
    server = Server(args)

    async def run():
        from websockets.asyncio.server import serve
        async with serve(server.handle, args.host, args.port, max_size=2 ** 22, ping_interval=20):
            print(f'[serve] listening on ws://{args.host}:{args.port}', flush=True)
            await asyncio.Future()

    with torch.no_grad():
        asyncio.run(run())


if __name__ == '__main__':
    main()
