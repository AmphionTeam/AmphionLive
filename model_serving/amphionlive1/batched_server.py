"""Many realtime AmphionLive-1.0 duplex sessions on one GPU, over the same WebSocket protocol as ``server.py``.

python -m amphionlive1.batched_server --checkpoint /path/to/checkpoint [--port 8765] [--max-sessions 32]

Each connection is one independent session (``batched_engine``): the Thinker steps of all sessions run batched,
dots speaks from a pool of talker processes (``--talker-procs``, optionally on another GPU: ``--talker-device``).
The protocol is ``server.py``'s byte for byte (session.start / session.ready / binary PCM / input.text / reply.* /
yield / tool_call / stats / error), with additions a client never sees unless it asks:

- when ``--max-sessions`` are connected, a new connection gets ``{"type": "error", "message": "server full"}`` and is
  closed (the single-session server says "another session is running");
- ``session.ready`` carries ``model``, the checkpoint answering the call (``/status`` has it as ``checkpoint``);
- ``GET /healthz`` (200 once warmed up) and ``GET /status`` (JSON: active_sessions, capacity, speaking,
  frame_ms_p50/p99, input_lag_ms_p50/p99, ...) on the same port, for a gateway's admission and monitoring.

Long calls and user captions (``long_session``, ``user_asr``; additive, older clients ignore them):

- ``{"type": "user.text", "delta": "...", "final": false}``: the user's speech as text, appended to the current
  line; ``{"type": "user.text", "delta": "", "final": true, "text": "<the whole line>"}`` ends the line (after
  ``--asr-final-ms`` without new words, at a continuation, or at the session's end). ``--user-asr`` turns it on; it is off.
- ``{"type": "session.continued", "reason": "context_limit", "frame": f, "context_tokens": n}``: the session reached
  ``--continue-at`` of its ``--max-slots`` Thinker cache and was continued in place at a quiet point (a fresh state
  with the same mode / memories / voice plus a transcript of the call); audio, events and frame numbers go on.
  A reply cut by a forced switch at the hard limit ends with ``reply.done`` reason ``context_limit``.
  Off by default (``--continuation`` turns it on; off, a session ends with an error at the cache limit, as before).

Changing a call without hanging up (``session.update``; ``session.ready`` ``session_update`` lists what it can change
on this call: ``session_tools`` on delegation calls, ``voice`` with a Talker):

- ``{"type": "session.update", "session_tools": [...], "without_tools": [...]}``: the call's own tools from now on,
  checked as session.start's (``[]``: none of its own). At the next quiet point (``long_session``, with or without
  ``--continuation``) the session continues in place with the new tools in its prompt: ``session.continued`` reason
  ``tools_changed``, then ``{"type": "session.updated", "session_tools": [names], "frame": f}``.
- ``{"type": "session.update", "voice": "default" | "<name>"}`` (``default``: the server's own voice, --voice-ref) or
  ``"voice_sample": "<base64 16 kHz mono PCM16, 1.5-12 s>"`` (zero-shot cloning, as in session.start): the Talker
  switches between replies, then
  ``{"type": "session.updated", "voice": "clone" | "default" | "<reference name>", "frame": f}``; what is being said finishes in
  the old voice. Tools and a voice may come in one message.
- An update that cannot be applied gets ``{"type": "error", "code": "session_update_invalid", "message": "..."}``;
  that error is not fatal, the call goes on as it was.

Reply ids are unique per session (``session id << 32``) and talker output is routed by session, so a late patch of
one session never reaches another (``model_entry.isolate_reply_ids`` is not needed).

Recording (``--record-dir``, off by default): every call in its own folder (``recording.py``), named by the
``record_id`` the gateway puts in ``session.start`` so the gateway's log of the call lands next to it. No new
recording starts while the disk has less than ``--record-min-free-gb`` free; ``--record-stereo`` adds the stereo mix.
"""
from __future__ import annotations

import argparse
import asyncio
from functools import partial
import hashlib
import http
from importlib.util import find_spec
import json
import signal
from contextlib import AsyncExitStack
from copy import copy
import time
from pathlib import Path
from typing import Optional

import numpy as np
import torch
import yaml

from amphionlive1 import hot_swap
from amphionlive1.batched_engine import Engine
from amphionlive1.deferred_listening import speech_grace_frames
from amphionlive1.decode_presets import (DEFAULT_FORCE_REPLY_AFTER, DEFAULT_FORCE_RESULT_AFTER,
                                         add_decode_preset_argument, apply_decode_preset)
from amphionlive1.engine import MODES, event_log_fields
from amphionlive1.long_session import add_long_arguments
from amphionlive1.pcm_ingress import PcmIngress
from amphionlive1.recording import CallRecorder, recording_health, record_name, source_commit
from amphionlive1.tool_hold import add_tool_hold_argument, agent_event, hold_for_session
from amphionlive1 import delegation_asr as delegate_text
from amphionlive1.tool_turn import tool_origin
from amphionlive1.voice_clone import save_voice_sample
from amphionlive1.greeting import add_greeting_arguments, send_greeting
from amphionlive1.layout import (DOTS_SR, MimoSessionLayout, add_prompt_profile_argument, checkpoint_contract,
                                 session_context, session_update)
from amphionlive1.checkpoint import resolve_prompt_profile, validate_checkpoint
from amphionlive1.model import load_model
from amphionlive1.yield_head import YIELD_READOUTS, null_logit_penalty
from amphionlive1.talker import (
    SharedTalkers, TalkerPool, add_initial_silence_argument, add_reply_overlap_arguments,
    add_run_ahead_arguments, reply_overlap,
)

INPUT_SR = 16000
REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_CONFIG = REPO_ROOT / 'config/model.yaml'
VOICES_DIR = REPO_ROOT / 'voices'


# Resolve header and Talker settings from the training metadata and serving overrides.
from amphionlive1.run_settings import RUN_KEYS, run_settings


class BatchedServer:
    def __init__(self, args, *, talker=None, start=True):
        self.args = args
        self.interruption = 'model_yield'
        cfg = yaml.safe_load(Path(args.config).read_text())
        # Which TTS chain this server speaks with, for the gateway's routing by user setting (/status talker_line).
        self.talker_line = cfg.get('talker_line', 'standard')
        for key in ('talker_from', 'thinker_base'):
            if getattr(args, key, None):
                cfg[key] = getattr(args, key)
        cfg['talker_run_ahead_ms'] = args.talker_run_ahead_ms
        cfg['talker_trim_lead_ms'] = args.talker_trim_lead_ms
        cfg['talker_initial_silence_patches'] = args.talker_initial_silence_patches
        cfg['reply_overlap'], cfg['reply_gap_ms'] = args.reply_overlap, args.reply_gap_ms
        self.base_cfg = dict(cfg)
        self.checkpoint = str(args.checkpoint)     # changes with a hot swap
        validate_checkpoint(self.checkpoint)
        self.run, source = run_settings(args, cfg)
        cfg.update(self.run)       # the talker processes read talker_number_words from cfg
        print(f'[serve] run settings {self.run} from {source}', flush=True)
        cfg['attn_implementation'] = 'sdpa'
        self.device = torch.device('cuda')
        self.ready = False
        t = time.time()
        self.talker = talker
        thread = args.talker_mode == 'thread'

        def start_talker():
            return TalkerPool(cfg, args.checkpoint, args.voice_ref, procs=args.talker_procs,
                              device=args.talker_device, eos_threshold=args.eos_threshold,
                              optimize=args.dots_optimize, warmup_patches=args.warmup_patches,
                              cpu_threads=args.cpu_threads,
                              thread=thread,
                              options={'cached_vocoder': args.vocoder == 'cached', 'ode_steps': args.ode_steps,
                                       'llm_quantization': args.talker_llm_quantization,
                                       'cache_prefix': args.talker_cache_prefix,
                                       'vocoder_bf16': args.vocoder_bf16,
                                       'batch_vocoder': args.talker_batch,
                                       'batched_dots': args.batched_dots,
                                       'max_replies': args.max_sessions + (args.service_max_sessions if args.service_checkpoint else 0),
                                       'batched_dit': args.batched_dit, 'dit_rows': args.dit_rows,
                                       'dit_patches': args.dit_patches})
        if talker is None and args.talker_procs > 0 and not thread:
            self.talker = start_talker()           # its own processes: loads while the Thinker does
        self.model, tokenizer = load_model(cfg, args.checkpoint, self.device, with_dots=False)
        self.contract, contract_path = checkpoint_contract(args.checkpoint)
        prompt_profile = resolve_prompt_profile(
            self.model._causal().config, self.contract, profile=getattr(args, 'prompt_profile', 'auto'))
        self.layout = MimoSessionLayout(tokenizer, self.contract,
                                        assistant_instructions=args.assistant_instructions,
                                        qa_assistant_prompt=args.qa_assistant_prompt,
                                        memory_tool=getattr(args, 'memory_tool', None),
                                        prompt_profile=prompt_profile)
        self.instructions_sha256 = hashlib.sha256(args.assistant_instructions.encode()).hexdigest()
        print(f'[serve] frontend contract {self.contract["protocol"]} ({contract_path.name})', flush=True)
        framed, header = self.run['header_frames'], list(self.layout.header_ids)
        if framed and framed < len(header) and framed != 1:
            raise SystemExit(f'header_frames {framed}: the server supports 1 or the whole header')
        # header_frames 1: only <|im_start|> takes a frame; the rest of the header is written between frames.
        header_tail = header[1:] if framed in (0, 1) else None
        print(f'[serve] Thinker loaded in {time.time() - t:.0f} s; reply header '
              f'{"with first word" if framed == 0 else "one frame" if header_tail else "one frame per token"}; talker numbers as '
              f'{"words" if self.run["talker_number_words"] else "digits"}', flush=True)
        if args.cpu_threads > 0:
            torch.set_num_threads(args.cpu_threads)
        if talker is None and args.talker_procs > 0 and thread:
            # Threads in this process: load and warm up (compiling and capturing graphs) before the engine captures
            # its own, never at the same time.
            self.talker = start_talker()
            print(f'[serve] talker threads ready ({self.talker.wait_ready():.0f} s with warm-up, '
                  f'{args.talker_procs} on {args.talker_device}, low-priority stream)', flush=True)
        self.engine = Engine(self.model, self.layout, max_sessions=args.max_sessions, max_slots=args.max_slots,
                             talker=self.talker, coalesce_ms=args.coalesce_ms, prefill_chunk=args.prefill_chunk,
                             cuda_graph=args.cuda_graph, decode_defaults=self.decode_settings(),
                             log=lambda line: print(line, flush=True), max_backlog_frames=args.max_backlog_frames,
                             header_tail=header_tail, decision_with_word=framed == 0,
                             speech_delay=self.run['speech_delay_frames'],
                             native_listening_threshold=(args.listening_yield_threshold
                                                         if args.native_listening else None),
                             native_resume_pad_bias=args.listening_resume_pad_bias,
                             native_settling_frames=args.listening_settling_frames,
                             encoder_cuda_graph=args.encoder_cuda_graph, idle_pause=args.idle_pause,
                             reply_overlap=args.reply_overlap)
        self.engine.thinker.yield_null_logit_penalty = args.yield_null_logit_penalty
        if args.yield_readout != 'auto':
            self.engine.thinker.yield_readout = args.yield_readout
        print(f'[serve] yield readout on text frames: {self.engine.thinker.yield_readout}', flush=True)
        self.engine.talker_number_words = self.run['talker_number_words']
        self._setup_long(cfg, args)
        self.engine.warm_up()
        if talker is None and self.talker is not None and not thread:
            print(f'[serve] talker pool ready ({self.talker.wait_ready():.0f} s with warm-up, '
                  f'{args.talker_procs} processes on {args.talker_device})', flush=True)
        torch.cuda.empty_cache()
        if start:
            self.engine.start()
        self.commit = source_commit(REPO_ROOT)
        self.ready = True

    def _setup_long(self, cfg: dict, args) -> None:
        from amphionlive1.long_session import BatchedLongSessions, Policy
        transcriber = None
        if args.user_asr:
            from amphionlive1.user_asr import make_transcriber
            t = time.time()
            transcriber = make_transcriber(cfg['encoder_path'], self.device, max_rows=args.max_sessions,
                                           language=args.asr_language, final_silence_frames=max(1, args.asr_final_ms // 80),
                                           cuda_graph=args.cuda_graph)
            n = transcriber.warm_up()
            print(f'[serve] user transcriber ready in {time.time() - t:.0f} s ({n} graphs)', flush=True)
        else:
            print(f'[serve] user ASR off; interruption uses {self.interruption}', flush=True)
        policy = Policy(args.max_slots, continue_at=args.continue_at, fmt=args.continue_format,
                        budget=args.continue_budget, method=args.continue_method,
                        trim=args.continue_trim, evict_window=args.evict_window or None)
        self.engine.long = BatchedLongSessions(self.engine, transcriber=transcriber, continuation=args.continuation,
                                               policy=policy, log=lambda line: print(line, flush=True))

    def voice_path(self, name) -> str:
        return self.preset_voice(name) or self.args.voice_ref

    def preset_voice(self, name) -> Optional[str]:
        """The voices-dir recording a voice name picks, or None."""
        folder = Path(self.args.voices_dir)
        name = str(name).strip().lower() if name else name
        for candidate in (f'{name}_en_ref_16k.wav', f'{name}_ref_16k.wav', f'{name}.wav'):
            if name and '/' not in str(name) and (folder / candidate).is_file():
                return str(folder / candidate)
        return None

    def read_update(self, frame: dict, mode: str):
        """A session.update as ``Engine.update`` takes it: (SessionTools or None, (reference, label) or None).
        ValueError says what is wrong. ``voice: "default"`` is the server's own voice (--voice-ref: back from a clone);
        another name must be one of --voices-dir (session.start falls back to the default voice instead, but a change
        asked for mid-call should not silently pick another)."""
        tools = session_update(self.layout, frame, mode)
        if frame.get('voice_sample') is not None:
            return tools, (str(save_voice_sample(frame['voice_sample'], self.args.clones_dir)), 'clone')
        if frame.get('voice') is None:
            return tools, None
        voice = frame['voice']
        if isinstance(voice, str) and voice.strip().lower() == 'default':
            return tools, (str(self.args.voice_ref), 'default')
        path = self.preset_voice(voice) if isinstance(voice, str) else None
        if path is None:
            raise ValueError(f'unknown voice {voice!r}: "default" or one of the voices directory')
        return tools, (path, Path(path).stem)

    def updates(self, mode: str) -> list[str]:
        """What session.update can change on this call (session.ready ``session_update``)."""
        return ((['session_tools'] if mode == 'delegation' and getattr(self.engine, 'long', None) is not None else [])
                + (['voice'] if getattr(self, 'talker', None) is not None else []))

    def decode_settings(self, overrides: Optional[dict] = None) -> dict:
        a = self.args
        settings = {'start_pad_bias': a.start_pad_bias, 'opening_pad_bias': a.opening_pad_bias,
                    'yield_window': a.yield_window, 'yield_threshold': a.yield_threshold, 'eos_threshold': a.eos_threshold,
                    'bias_window': None if a.bias_window is None else list(a.bias_window),
                    'min_user_speech_frames': a.min_user_speech_frames,
                    'yield_speech_grace_frames': getattr(a, 'yield_speech_grace_frames', 0),
                    'force_reply_after': getattr(a, 'force_reply_after', DEFAULT_FORCE_REPLY_AFTER),
                    'force_result_after': getattr(a, 'force_result_after', DEFAULT_FORCE_RESULT_AFTER),
                    'force_yield_after': getattr(a, 'force_yield_after', 0),
                    'replay_barge_in': getattr(a, 'replay_barge_in', True)}
        for key, value in (overrides or {}).items():
            if key not in settings or value is None or key == 'eos_threshold':
                continue
            if key == 'bias_window':
                settings[key] = [int(v) for v in value]
            elif key == 'replay_barge_in':
                if isinstance(value, bool):
                    settings[key] = value
            elif key == 'yield_speech_grace_frames':
                settings[key] = speech_grace_frames(value)
            elif key in ('yield_window', 'min_user_speech_frames'):
                settings[key] = int(value)
            else:
                settings[key] = float(value)
        return settings

    async def process_request(self, connection, request):
        path = request.path.split('?', 1)[0]
        if path == '/healthz':
            if self.ready and self.recording_status()['ok']:
                return connection.respond(http.HTTPStatus.OK, 'ready\n')
            return connection.respond(http.HTTPStatus.SERVICE_UNAVAILABLE, 'loading or recording unavailable\n')
        if path == '/status':
            try:
                body = dict(self.engine.status(), ready=self.ready, checkpoint=Path(self.checkpoint).name,
                            talker_line=self.talker_line,
                            run=self.run, user_asr=self.args.user_asr,
                            interruption=self.interruption,
                            assistant_instructions_sha256=self.instructions_sha256,
                            qa_assistant_prompt=self.args.qa_assistant_prompt,
                            yield_readout=self.engine.thinker.yield_readout,
                            yield_null_logit_penalty=self.engine.thinker.yield_null_logit_penalty,
                            decode=self.decode_settings(), recording=self.recording_status()) if self.ready else {'ready': False}
                if self.ready and not body['recording']['ok']:
                    body['ready'] = False
            except Exception as error:      # racing the engine thread; the next poll gets it
                body = {'ready': self.ready, 'error': repr(error)}
            return connection.respond(http.HTTPStatus.OK, json.dumps(body) + '\n')
        return None

    def recording_status(self):
        return recording_health(self.args.record_dir, self.args.record_min_free_gb)

    def drain(self) -> None:
        self.engine.draining = True
        print(f'[serve] draining: {len(self.engine.sessions)} call(s) open, admitting none until restart', flush=True)

    def request_swap(self) -> None:
        """SIGUSR1: swap in the checkpoint named in --swap-file once no session is open (``hot_swap``)."""
        path = Path(self.args.swap_file) if self.args.swap_file else None
        result = path.with_name(path.name + '.result') if path else None

        def report(body: dict) -> None:
            print(f'[swap] {body}', flush=True)
            if result is not None:
                result.write_text(json.dumps(body) + '\n')
        try:
            request = json.loads(path.read_text())
        except Exception as error:
            report({'ok': False, 'error': f'cannot read --swap-file: {error!r}'})
            return

        def settings(checkpoint: str, req: dict):
            ns = argparse.Namespace(checkpoint=checkpoint, config=self.args.config,
                                    header_frames=str(req.get('header_frames', 'auto')),
                                    talker_number_words=str(req.get('talker_number_words', 'auto')),
                                    speech_delay_frames=str(req.get('speech_delay_frames', self.args.speech_delay_frames)))
            return run_settings(ns, self.base_cfg)

        def done(future) -> None:
            try:
                swapped = future.result()
            except Exception as error:
                report({'ok': False, 'checkpoint': self.checkpoint, 'error': f'{type(error).__name__}: {error}'})
                return
            self.checkpoint, self.run = swapped['checkpoint'], swapped['run']
            report(dict(swapped, ok=True))
        print(f'[swap] requested: {request}; waiting for open sessions to end, admitting none', flush=True)
        try:
            future = self.engine.when_idle(lambda: hot_swap.swap(
                self.engine, self.checkpoint, request, settings, log=lambda line: print(line, flush=True)))
        except RuntimeError as error:
            report({'ok': False, 'error': str(error)})
            return
        future.add_done_callback(done)

    async def handle(self, ws):
        first = json.loads(await ws.recv())
        mode = first.get('mode', 'delegation')
        if first.get('type') != 'session.start' or mode not in MODES:
            await ws.send(json.dumps({'type': 'error', 'message': f'expected session.start with mode in {MODES}'}))
            return
        loop = asyncio.get_running_loop()
        out: asyncio.Queue = asyncio.Queue()

        def emit(events):
            loop.call_soon_threadsafe(out.put_nowait, events)
        if getattr(self.layout, 'memory_disabled', False):
            first.pop('memories', None)
        memories = [str(m) for m in first.get('memories') or []]
        voice = first.get('voice')
        overrides = first.get('decode') or {}
        qa_system = first.get('qa_system') if self.args.allow_prompt_overrides and mode == 'qa' else None
        if not (isinstance(qa_system, str) and 0 < len(qa_system) <= 4000):
            qa_system = None
        service_prompt = first.get('base_prompt') is False
        service_only = getattr(self.args, 'service_only', False)
        if (service_only and (not service_prompt or mode != 'delegation')) or (
                getattr(self.args, 'service_checkpoint', '') and service_prompt):
            await ws.send(json.dumps({'type': 'error', 'message': 'Use the matching service or workspace call endpoint.'}))
            return
        account_qa_system = first.get('account_qa_system')
        account_instructions = first.get('account_instructions', '')
        invalid_append = account_instructions and (not self.args.account_prompt_test or qa_system or
                                                   not isinstance(account_instructions, str) or
                                                   len(account_instructions) > 4000)
        invalid_replace = 'account_qa_system' in first and (
            not self.args.account_prompt_test or mode != 'qa' or qa_system or account_instructions or
            not isinstance(account_qa_system, str) or not 0 < len(account_qa_system) <= 4000 or
            not account_qa_system.strip() or '\0' in account_qa_system)
        if invalid_append or invalid_replace:
            await ws.send(json.dumps({'type': 'error', 'code': 'prompt_test_unavailable',
                                      'message': 'Account prompt test is unavailable.'}))
            return
        try:
            language = first.get('prompt_language', self.args.prompt_language)
            system, tools, memories = session_context(self.layout, first, mode, language, memories, account_instructions)
            reference = (str(save_voice_sample(first['voice_sample'], self.args.clones_dir))
                         if first.get('voice_sample') is not None else self.voice_path(voice))
        except ValueError as error:
            await ws.send(json.dumps({'type': 'error', 'message': str(error)}))
            return
        inline_read_help = mode == 'delegation' and first.get('inline_read_help') is True
        sid = self.engine.open(emit, mode=mode, memories=memories, voice=reference,
                               decode=self.decode_settings(overrides), qa_system=account_qa_system or qa_system, session_tools=tools,
                               account_instructions=account_instructions, system_text=system,
                               # Only the gateway decides (user chose the paralinguistic chain and landed on it).
                               talker_tags=first.get('talker_tags') is True, inline_read_help=inline_read_help)
        if sid is None:
            await ws.send(json.dumps({'type': 'error', 'message': 'server full'}))
            await ws.close()
            return
        long_overrides = first.get('long') if self.args.allow_long_overrides else None
        s = self.engine.sessions.get(sid)
        if s is not None:
            s.playback_edits = first.get('playback_edits') is True
            s.playback_feedback = first.get('playback_feedback') is True
            s.omit_training_memory = (getattr(self.layout, 'default_training_memory', False) and
                                      bool(first.get('instructions', '').strip()))
            if mode == 'delegation' and not first.get('instructions', '').strip():
                s.prompt_for_tools = partial(self.layout.system_text, mode, memories, language=language,
                                             account_instructions=account_instructions,
                                             scene_instructions=first.get('scene_instructions', ''))
        if s is not None and (isinstance(long_overrides, dict) or account_instructions):
            s.long_overrides = dict(long_overrides) if isinstance(long_overrides, dict) else {}
            if account_instructions:
                s.long_overrides['fmt'] = 'typed'
        print(f'[serve] session {sid} start: {mode}, voice {Path(reference).name}, '
              f'{len(memories)} memories, decode {self.decode_settings(overrides)}'
              + (f', qa_system {qa_system!r}' if qa_system else ''), flush=True)
        session = self.engine.sessions.get(sid)
        prompt_hash = None
        if account_qa_system and getattr(session, 'qa_system', None):
            prompt_hash = hashlib.sha256(f'qa_system\0{session.qa_system}'.encode()).hexdigest()
        elif account_instructions:
            prompt_hash = hashlib.sha256(account_instructions.encode()).hexdigest()
        try:
            recorder = self.open_recorder(first, sid, mode, reference, overrides, session)
        except Exception as error:
            self.engine.close(sid)
            print(f'[recording] P0 session {sid} rejected before ready: {error!r}', flush=True)
            await ws.send(json.dumps({'type': 'error', 'code': 'recording_unavailable',
                                      'message': '录音存储暂不可用，请稍后重试。'}))
            await ws.close(code=1011, reason='recording unavailable')
            return
        closed = asyncio.Event()
        ready = asyncio.Event()
        greeting_result = loop.create_future()

        async def synthesize(text):
            if session.talker is None:
                raise RuntimeError('greeting synthesis requires a Talker')
            session.talker.send(('greeting', text))
            return await asyncio.wait_for(greeting_result, 20)

        hold = hold_for_session(self.args, self.decode_settings(overrides))
        asr = delegate_text.for_session(self.args, first)
        sender = asyncio.create_task(self._send(ws, out, ready, closed, sid, recorder, greeting_result, hold, asr))
        try:
            await asyncio.wait({asyncio.ensure_future(ready.wait()), asyncio.ensure_future(closed.wait())},
                               return_when=asyncio.FIRST_COMPLETED)
            if closed.is_set():
                return
            # model: the checkpoint answering this call (it can change between calls with a hot swap).
            await ws.send(json.dumps({'type': 'session.ready', 'mode': mode, 'prompt_language': language, 'input_sample_rate': INPUT_SR,
                                      'output_sample_rate': DOTS_SR, 'frame_ms': 80,
                                      'voice': 'clone' if first.get('voice_sample') is not None else Path(reference).stem,
                                      'model': Path(self.checkpoint).name, 'user_asr': self.args.user_asr,
                                      'idle_pause': self.args.idle_pause,
                                      'interruption': self.interruption,
                                      **({'audio_prime_ms': 100} if getattr(self.args, 'talker_run_ahead_ms', 0) and self.talker is not None
                                         else {}),
                                      'result_speech': True,
                                      'agent_event_queue': True,
                                      'hold_result_until_turn_answered': hold.until_answered,
                                      'inline_read_help': inline_read_help,
                                      'session_update': self.updates(mode),
                                      'assistant_instructions_sha256': self.instructions_sha256,
                                      **({'account_prompt_sha256': prompt_hash} if prompt_hash else {}),
                                      'qa_assistant_prompt': self.args.qa_assistant_prompt,
                                      'decode': self.decode_settings(overrides),
                                      'yield_readout': self.engine.thinker.yield_readout,
                                      'yield_null_logit_penalty': self.engine.thinker.yield_null_logit_penalty,
                                      'native_listening': (self.engine.native_listening.status()
                                                           if self.engine.native_listening else None),
                                      **({'memory_enabled': False} if getattr(self.layout, 'memory_disabled', False) else {}),
                                      **({'system_prompt': session.system_text,
                                          'tools': [t['function'] for t in self.layout.tool_block(session.system_tools) or []]}
                                         if first.get('show_prompt') is True else {})}))
            await send_greeting(ws, self.args, first, reference, recorder, language=language, synthesize=synthesize)
            ingress = PcmIngress(INPUT_SR, paced=self.args.max_backlog_frames > 0)
            async for message in ws:
                if closed.is_set():
                    break
                if isinstance(message, bytes):
                    data = message[:len(message) // 2 * 2]
                    if recorder is not None:
                        try:
                            recorder.audio_in(data)
                        except Exception as error:
                            recorder.failed(error)
                            raise
                    async for packet in ingress.packets(data):
                        if closed.is_set():
                            break
                        pcm = np.frombuffer(packet, dtype='<i2').astype(np.float32) / 32768.0
                        now = time.monotonic()
                        if asr is not None:
                            asr.feed(packet)
                        hold.audio(pcm, now)
                        self.engine.audio(sid, torch.from_numpy(pcm))
                        for pending in hold.release(now):
                            self.engine.insert(sid, *pending)
                        if hold.log:
                            emit(hold.events())
                    continue
                frame = json.loads(message)
                if asr is not None:
                    asr.client(frame)
                if recorder is not None:
                    record = dict(frame, type='client.' + str(frame.get('type')))
                    if getattr(self.layout, 'memory_disabled', False):
                        record.pop('memories', None)
                    if 'voice_sample' in record:     # the audio is the clone file; the log keeps its size
                        record['voice_sample'] = len(str(record['voice_sample']))
                    try:
                        recorder.event(record)
                    except Exception as error:
                        recorder.failed(error)
                        raise
                if frame.get('type') == 'session.update':
                    try:
                        tools, voice = self.read_update(frame, mode)
                    except ValueError as error:
                        # The call goes on as it was: an error with this code is not fatal.
                        emit([{'type': 'error', 'code': 'session_update_invalid', 'message': str(error)}])
                        continue
                    print(f'[serve] session {sid} update: '
                          + ', '.join(([f'tools {[t["name"] for t in tools]}'] if tools is not None else [])
                                      + ([f'voice {Path(voice[0]).name}'] if voice is not None else [])), flush=True)
                    if asr is not None:
                        asr.update_tools(tools)
                    self.engine.update(sid, tools=tools, voice=voice)
                elif frame.get('type') == 'playback.drained' and first.get('playback_feedback') is True:
                    self.engine.ack_playback(sid, frame.get('id'))
                elif frame.get('type') == 'input.text' and frame.get('role') in ('user', 'tool') and frame.get('text'):
                    self._input_text(sid, frame, hold, inline_read_help, time.monotonic())
                    if hold.log:
                        emit(hold.events())
                elif frame.get('type') == 'session.end':
                    break
        except Exception as error:      # the client went away
            print(f'[serve] session {sid} connection ended: {error!r}', flush=True)
            if recorder is not None and recorder.failure:
                await ws.close(code=1011, reason='recording failed')
        finally:
            self.engine.close(sid)
            if asr is not None:
                await asr.close()
            try:
                await asyncio.wait_for(closed.wait(), 10)
                await asyncio.wait_for(sender, 5)
            except (asyncio.TimeoutError, Exception):
                sender.cancel()
            if recorder is not None:
                try:
                    folder = await asyncio.get_running_loop().run_in_executor(
                        None, recorder.close, session, self.layout.tokenizer)
                    print(f'[serve] session {sid} recorded {folder.name}', flush=True)
                except Exception as error:
                    print(f'[serve] session {sid} recording failed: {error!r}', flush=True)
            print(f'[serve] session {sid} closed', flush=True)

    def _input_text(self, sid, frame, hold, inline_read_help, now):
        role, text, spoken = frame['role'], str(frame['text']), frame.get('spoken')
        if spoken is not None and (role != 'tool' or not isinstance(spoken, str)
                                   or not 0 < len(spoken) <= 600 or not text.startswith('result ')):
            raise ValueError('invalid spoken tool result')
        origin = tool_origin(frame)
        accepted, progress_cancelled = hold.accept_agent_event(agent_event(frame))
        if not accepted:
            return
        item = (role, text, spoken, origin, role == 'user' and frame.get('respond') is True, progress_cancelled)
        if role == 'tool' and frame.get('inline_read_help') is True:
            # The engine matches the call and can discard a late or duplicate lookup before reading any tokens.
            if inline_read_help and origin is not None and spoken is None:
                self.engine.insert(sid, *item, inline_read_help=True)
            return
        if role == 'user':
            hold.user_turn(now)
        if role != 'tool' or not hold.offer(item, now, progress_cancelled):
            self.engine.insert(sid, *item)

    def open_recorder(self, first: dict, sid: int, mode: str, reference, overrides: dict, session):
        """Recording is mandatory when configured; any storage failure rejects admission."""
        root = self.args.record_dir
        if not root:
            return None
        recorder = None
        try:
            health = self.recording_status()
            if not health['ok']:
                raise OSError(health.get('error', 'recording unavailable'))
            name = record_name(first.get('record_id'), mode, sid)
            talker_settings = reply_overlap(vars(self.args))
            recorder = CallRecorder(root, name, {
                'mode': mode, 'voice': Path(reference).stem, 'engine': 'batched', 'sid': sid,
                'checkpoint': self.checkpoint, 'source_commit': self.commit,
                'talker_run_ahead_ms': talker_settings['run_ahead_ms'],
                'talker_trim_lead_ms': talker_settings['trim_lead_ms'],
                'talker_initial_silence_patches': self.args.talker_initial_silence_patches,
                'reply_overlap': self.args.reply_overlap, 'reply_gap_ms': self.args.reply_gap_ms,
                'decode': self.decode_settings(overrides), 'memories': len(first.get('memories') or []),
                'yield_readout': self.engine.thinker.yield_readout,
                'yield_null_logit_penalty': self.engine.thinker.yield_null_logit_penalty,
                'run': self.run, 'assistant_instructions_sha256': self.instructions_sha256,
                'qa_assistant_prompt': self.args.qa_assistant_prompt,
                'prompt_language': first.get('prompt_language', self.args.prompt_language)}
                | ({'qa_system': session.qa_system} if 'account_qa_system' not in first and
                   getattr(session, 'qa_system', None) else {}),
                stereo=self.args.record_stereo)
            record_start = dict(first, type='client.session.start')
            record_start.pop('voice_sample', None)
            replacement = record_start.pop('account_qa_system', None)
            instructions = record_start.pop('account_instructions', '')
            if replacement:
                record_start['account_prompt_sha256'] = hashlib.sha256(f'qa_system\0{replacement}'.encode()).hexdigest()
            elif instructions:
                record_start['account_prompt_sha256'] = hashlib.sha256(instructions.encode()).hexdigest()
            recorder.event(record_start)
        except Exception as error:
            if recorder is not None:
                try:
                    recorder.failed(error)
                finally:
                    for handle in recorder.handles:
                        handle.close()
            raise
        if session is not None:
            session.trace = []      # frames.jsonl
        return recorder

    async def _send(self, ws, out: asyncio.Queue, ready: asyncio.Event, closed: asyncio.Event, sid: int,
                    recorder: Optional[CallRecorder] = None, greeting_result=None, hold=None, delegation_asr=None):
        try:
            while True:
                events = await out.get()
                for event in events:
                    kind = event['type']
                    if kind in ('_greeting', '_greeting_error'):
                        if greeting_result is not None and not greeting_result.done():
                            if kind == '_greeting':
                                greeting_result.set_result(event['result'])
                            else:
                                greeting_result.set_exception(RuntimeError(event['result']))
                        continue
                    if kind == '_ready':
                        ready.set()
                        continue
                    if kind == '_closed':
                        closed.set()
                        if any(e['type'] == 'error' for e in events):
                            await ws.close()
                        return
                    if recorder is not None:
                        try:
                            recorder.event(event)
                        except Exception as error:
                            recorder.failed(error)
                            raise
                    if not ready.is_set() and kind != 'error':
                        continue
                    pcm = event.pop('pcm48k', None)
                    if pcm is not None:
                        await ws.send((pcm.clamp(-1, 1) * 32767).round().to(torch.int16).numpy().astype('<i2').tobytes())
                        continue
                    # The batched engine has already logged this rejection with its session id.
                    if kind == 'tool_call' or (self.args.verbose and kind != 'tool_call.rejected'):
                        print(f'[serve] s{sid} {kind} frame {event.get("frame")}: '
                              f'{event_log_fields(event)}', flush=True)
                    outgoing = delegation_asr.outgoing(event) if delegation_asr is not None else event
                    await ws.send(json.dumps(outgoing, ensure_ascii=False))
                    if hold is not None and kind in ('tool_call', 'reply.started', 'reply.done'):
                        # The turn rule (tool_hold.py): a reply to the user's new turn has finished -> held events go in.
                        now = time.monotonic()
                        hold.observe(event, now)
                        for pending in hold.release(now):
                            self.engine.insert(sid, *pending)
                        if hold.log:
                            out.put_nowait(hold.events())
        except Exception:
            closed.set()
            if recorder is not None and recorder.failure:
                self.engine.close(sid)
                await ws.close(code=1011, reason='recording failed')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--prompt-language', choices=('en', 'zh'), default='en', help='default system prompt language')
    add_prompt_profile_argument(ap)
    ap.add_argument('--checkpoint', required=True, help='local native checkpoint or Hugging Face download directory')
    ap.add_argument('--config', default=str(DEFAULT_CONFIG))
    ap.add_argument('--host', default='127.0.0.1')
    ap.add_argument('--port', type=int, default=8765)
    ap.add_argument('--voice-ref', default=str(VOICES_DIR / 'ts004-reference.wav'))
    ap.add_argument('--voices-dir', default=str(VOICES_DIR))
    ap.add_argument('--clones-dir', default=str(REPO_ROOT / 'runs/voice-clones'))
    add_greeting_arguments(ap)
    add_decode_preset_argument(ap)
    add_run_ahead_arguments(ap)
    ap.add_argument('--replay-barge-in', action=argparse.BooleanOptionalAction, default=True,
                    help='replay user speech over an interrupted reply as listening slots after the yield')
    add_initial_silence_argument(ap)
    add_reply_overlap_arguments(ap)
    add_tool_hold_argument(ap)
    ap.add_argument('--force-yield-after', type=float, default=0.0, metavar='SECONDS',
                    help='when the user talks over a speaking reply this long (microphone level, short pauses '
                         'allowed), stop the reply as a barge-in even if the yield score stays low (default 0: off)')
    ap.add_argument('--force-result-after', type=float, default=DEFAULT_FORCE_RESULT_AFTER, metavar='SECONDS',
                    help='when a backend final result (result done/failed) has been read and this long passes with '
                         'no reply and the user quiet, force a reply to start (default %(default)s; 0: off)')
    ap.add_argument('--force-reply-after', type=float, default=DEFAULT_FORCE_REPLY_AFTER, metavar='SECONDS',
                    help='when the user spoke (WebRTC VAD) and this much silence follows with no reply, force the '
                         'reply to start; the model still writes it (default %(default)s; 0 turns it off)')
    ap.add_argument('--yield-null-logit-penalty', type=null_logit_penalty, default=0.0,
                    help='subtract from the auxiliary logit before the maximum in --yield-readout either')
    ap.add_argument('--yield-speech-grace-frames', type=speech_grace_frames, default=None,
                    help='retain confirmed speech for a delayed model yield score (0–20 frames of 80 ms, '
                         'default: --decode-preset)')
    ap.add_argument('--yield-threshold', type=float, default=None, help='default: --decode-preset')
    ap.add_argument('--yield-window', type=int, default=None, help='default: --decode-preset')
    ap.add_argument('--min-user-speech-frames', type=int, default=None,
                    help='a yield needs this many 80 ms blocks of user speech (server.py; default: --decode-preset)')
    ap.add_argument('--native-listening', action='store_true',
                    help='independent audio-listening cache with the same model and native yield head')
    ap.add_argument('--listening-yield-threshold', type=float, default=0.01,
                    help='native listening head calibration (separate from the speaking-head threshold)')
    ap.add_argument('--listening-resume-pad-bias', type=float, default=-3.5,
                    help='opening bias only while awaiting the answer after a native listening yield')
    ap.add_argument('--listening-settling-frames', type=int, default=4,
                    help='initial listener frames retained in cache but excluded from yield accumulation')
    ap.add_argument('--assistant-instructions-file', default='',
                    help='trusted server-owned UTF-8 conversation instructions appended to the trained prompt')
    ap.add_argument('--qa-assistant-prompt', action='store_true',
                    help='QA uses the trained assistant prompt and saved memories')
    ap.add_argument('--memory-tool', action=argparse.BooleanOptionalAction, default=None,
                    help='enable saved notes and edits, or omit the tool with --no-memory-tool (training and 9B profiles default to the definition only)')
    ap.add_argument('--yield-readout', choices=('auto',) + YIELD_READOUTS, default='auto',
                    help='yield head state on text-writing frames (server.py --yield-readout; auto: null for a null-state head)')
    ap.add_argument('--talker-from', default=None, help="another checkpoint's talker (server.py --talker-from)")
    ap.add_argument('--thinker-base', default=None, help='LoRA checkpoints: the base (server.py --thinker-base)')
    ap.add_argument('--eos-threshold', type=float, default=0.8)
    ap.add_argument('--start-pad-bias', type=float, default=None, help='default: --decode-preset')
    ap.add_argument('--bias-window', type=int, nargs=2, default=None, metavar=('FROM', 'TO'),
                    help='default: --decode-preset')
    ap.add_argument('--opening-pad-bias', type=float, default=None,
                    help="start bias until a session's first reply (default: --start-pad-bias)")
    ap.add_argument('--dots-optimize', action=argparse.BooleanOptionalAction, default=True)
    ap.add_argument('--talker-llm-quantization', choices=('none', 'nf4'), default='none',
                    help="weight-only quantization of the Talker's attention and MLP projections (NF4 needs bitsandbytes)")
    ap.add_argument('--no-cuda-graph', dest='cuda_graph', action='store_false')
    ap.add_argument('--no-encoder-cuda-graph', dest='encoder_cuda_graph', action='store_false',
                    help='run the streaming audio encoder eagerly while retaining Thinker graphs')
    ap.add_argument('--max-sessions', type=int, default=32, help='concurrent sessions (Thinker cache rows)')
    ap.add_argument('--max-slots', type=int, default=16384, help='Thinker cache slots per session')
    ap.add_argument('--service-checkpoint', help='separate Thinker for service calls, sharing the workspace Talker')
    ap.add_argument('--service-port', type=int, default=8773)
    ap.add_argument('--service-max-sessions', type=int, default=1)
    ap.add_argument('--service-max-slots', type=int, default=8192)
    ap.add_argument('--talker-procs', type=int, default=2,
                    help='talker processes; each speaks ~2.9 replies at once in real time (0: no speech)')
    ap.add_argument('--talker-mode', choices=['thread', 'process'], default='thread',
                    help='thread: talkers in this process on a low-priority CUDA stream (the engine keeps priority on '
                         'a shared GPU); process: their own processes (GPU time-sliced with the engine)')
    ap.add_argument('--talker-device', default='cuda', help='GPU for the talker processes, e.g. cuda:1')
    ap.add_argument('--vocoder', choices=['cached', 'windowed'], default='cached',
                    help="cached: per-layer streaming caches (same audio, ~2x faster); windowed: dots' own stream_step")
    ap.add_argument('--talker-batch', action=argparse.BooleanOptionalAction, default=True,
                    help='decode the vocoder of all replies a talker process speaks in one batched call per cycle')
    ap.add_argument('--batched-dots', action=argparse.BooleanOptionalAction, default=False,
                    help="all replies a talker process speaks step together (batched_dots: LLM rows, vocoder)")
    ap.add_argument('--talker-cache-prefix', action='store_true',
                    help="prefill the fixed streaming TTS prefix once for all batched Talker rows")
    ap.add_argument('--batched-dit', action=argparse.BooleanOptionalAction, default=False,
                    help='with --batched-dots: the DiT ODE and the patch encoder of all replies in one call each '
                         '(batched_dit; KV pool rows, ~0.97 GB each at --dit-patches 128)')
    ap.add_argument('--dit-rows', type=int, default=8,
                    help='replies with a DiT / patch encoder pool row (more speak at once on dots\' own path)')
    ap.add_argument('--dit-patches', type=int, default=128,
                    help='DiT pool row length in patches (160 ms each); longer replies continue on dots\' own path')
    ap.add_argument('--ode-steps', type=int, default=10, help='dots DiT Euler steps per patch')
    ap.add_argument('--vocoder-bf16', action='store_true', help='vocoder decoder in bf16 (~33 dB SNR vs fp32)')
    ap.add_argument('--coalesce-ms', type=float, default=12.0,
                    help='a step waits up to this long after its first ready frame for the other sessions')
    ap.add_argument('--prefill-chunk', type=int, default=256,
                    help='slots of a prompt / insert prefilled between two steps')
    ap.add_argument('--max-backlog-frames', type=int, default=125,
                    help='close the session furthest behind once it is this many frames late (overload; 0: never)')
    ap.add_argument('--cpu-threads', type=int, default=4)
    ap.add_argument('--warmup-patches', type=int, default=499)
    ap.add_argument('--verbose', action='store_true')
    ap.add_argument('--speech-delay-frames', choices=['auto', '0', '1', '2'], default='0',
                    help='extra Thinker frames before the first talker patch is due (default 0: start on available '
                         "text, as the release serves; auto: the checkpoint's training setting)")
    ap.add_argument('--header-frames', choices=['auto', '0', '1', 'full'], default='auto',
                    help="frames the reply header takes: 0 for no extra frames, 1 for one frame, full for one per token; "
                         "auto reads the run's train_config.yaml or the checkpoint format's defaults")
    ap.add_argument('--talker-number-words', choices=['auto', 'on', 'off'], default='auto',
                    help='the talker reads numbers as words; auto resolves the saved run setting')
    ap.add_argument('--max-gpu-gb', type=float, default=0.0,
                    help='at most this much GPU memory (GiB) for this process; 0: no limit')
    ap.add_argument('--swap-file', default='',
                    help='JSON naming another checkpoint ({"checkpoint": ..., "header_frames": ..., '
                         '"talker_number_words": ...}); SIGUSR1 swaps it in without a restart (hot_swap)')
    ap.add_argument('--record-dir', default='',
                    help='record every call (mic, speech, events, per-frame trace) in a folder here (recording.py); '
                         'empty: off')
    ap.add_argument('--record-stereo', action='store_true',
                    help='also write stereo_48k.wav (user left, assistant right; rebuildable from the other two)')
    ap.add_argument('--record-min-free-gb', type=float, default=100.0,
                    help='start no recording while the record dir has less than this free')
    add_long_arguments(ap)
    delegate_text.add_arguments(ap)
    ap.add_argument('--allow-prompt-overrides', action='store_true',
                    help='experiments: a qa session.start may carry "qa_system", its own system prompt (never in production)')
    ap.add_argument('--account-prompt-test', action='store_true',
                    help='accept account-specific test instructions from a trusted loopback gateway')
    ap.add_argument('--allow-long-overrides', action='store_true',
                    help='experiments: session.start may carry "long": {continue_at, fmt, method, trim, ...}')
    args = ap.parse_args()
    delegate_text.validate_arguments(ap, args)
    if args.account_prompt_test and args.host not in ('127.0.0.1', '::1'):
        ap.error('--account-prompt-test requires a loopback listener')
    preset, filled = apply_decode_preset(args)
    print(f'[serve] decode preset {preset} for {", ".join(filled) or "nothing (all set by flags)"}', flush=True)
    args.assistant_instructions = (Path(args.assistant_instructions_file).read_text(encoding='utf-8').strip()
                                   if args.assistant_instructions_file else '')
    if len(args.assistant_instructions) > 4000:
        ap.error('assistant instructions must be at most 4000 characters')
    if args.batched_dit and not args.batched_dots:
        ap.error('--batched-dit needs --batched-dots')
    if args.talker_cache_prefix and not args.batched_dots:
        ap.error('--talker-cache-prefix needs --batched-dots')
    if args.talker_llm_quantization == 'nf4' and (
            not args.dots_optimize or torch.device(args.talker_device).type != 'cuda'):
        ap.error('Talker NF4 requires --dots-optimize and a CUDA Talker device')
    if args.talker_llm_quantization == 'nf4' and find_spec('bitsandbytes') is None:
        ap.error('install bitsandbytes in the serving environment for --talker-llm-quantization nf4')
    if args.talker_mode == 'thread':
        import sys
        sys.setswitchinterval(0.001)     # the engine thread waits less for the GIL behind the talker threads
    if args.max_gpu_gb > 0:
        # A hard ceiling for an instance sharing the card (the standby beside the live one): past it this process
        # gets an out-of-memory error instead of taking what the other one needs.
        total = torch.cuda.get_device_properties(0).total_memory / 1024 ** 3
        torch.cuda.set_per_process_memory_fraction(min(1.0, args.max_gpu_gb / total))
        print(f'[serve] GPU memory capped at {args.max_gpu_gb:g} of {total:.0f} GiB', flush=True)
    if args.service_checkpoint and (
            not args.talker_procs or args.service_max_sessions < 1 or args.service_max_slots < 1
            or args.service_port == args.port or args.swap_file):
        ap.error('service calls need a Talker, a separate port, positive capacity, and fixed checkpoints')
    server = BatchedServer(args, start=not args.service_checkpoint)
    servers = [server]
    if args.service_checkpoint:
        shared = SharedTalkers(server.talker)
        server.engine.talker = shared.group()
        service_args = copy(args)
        service_args.checkpoint = args.service_checkpoint
        service_args.service_checkpoint = None
        service_args.service_only = True
        service_args.port = args.service_port
        service_args.max_sessions = args.service_max_sessions
        service_args.max_slots = args.service_max_slots
        service_args.user_asr = False
        service_args.continuation = False
        service_args.account_prompt_test = False
        service_args.assistant_instructions = ''
        servers.append(BatchedServer(service_args, talker=shared.group(), start=False))
        for instance in servers:
            instance.engine.start()

    async def run():
        from websockets.asyncio.server import serve
        if args.swap_file:
            asyncio.get_running_loop().add_signal_handler(signal.SIGUSR1, server.request_swap)
        # SIGUSR2: drain before a restart (open calls finish, no new one; /status capacity 0, draining true).
        def drain():
            for instance in servers:
                instance.drain()
        asyncio.get_running_loop().add_signal_handler(signal.SIGUSR2, drain)
        async with AsyncExitStack() as stack:
            for instance in servers:
                a = instance.args
                await stack.enter_async_context(serve(instance.handle, a.host, a.port, max_size=2 ** 22,
                                                       ping_interval=20, process_request=instance.process_request))
                print(f'[serve] listening on ws://{a.host}:{a.port} (up to {a.max_sessions} sessions)', flush=True)
            await asyncio.Future()

    with torch.no_grad():
        asyncio.run(run())


if __name__ == '__main__':
    main()
