"""Audio-clock inference for the fusion-free Duplex contract.

Used by both the live engine and offline free-run evaluation. Each call consumes
one incoming audio frame. Header/tool decoding and content bursts use the same
Thinker cache without advancing that clock.
"""
from __future__ import annotations
import logging
import time
import torch
from amphionlive1 import model as dx
from amphionlive1.yield_head import yield_logits
from amphionlive1.deferred_listening import advance_yield

logger = logging.getLogger(__name__)


def step_interleaved(session, user_frame):
    from amphionlive1.engine import InvalidGeneratedToolCall, checked_session_call, tool_rejection_message
    s, f = session, session.f
    tick = time.perf_counter()
    events = []
    emitted = 0
    config = s.model.interleave

    def run_text(*tokens):
        # Several tokens only when none of them is predicted here (the fixed reply header): one forward for all.
        e = s.embed(torch.tensor([tokens], device=s.device))
        return s._run(e, torch.zeros_like(e), torch.zeros(e.shape[:2], dtype=torch.bool, device=s.device))

    def predict(h, *, content=False):
        logits = s._reply_logits(h).clone()
        if content:
            # Turn starts are decided only on audio outputs, never in a text burst.
            logits[..., s.im_start] = float('-inf')
        return int(logits.argmax())

    for message in s.pending:
        e = s.embed(torch.tensor([message], device=s.device))
        s._run(e, torch.zeros_like(e), torch.zeros(e.shape[:2], dtype=torch.bool, device=s.device))
    s.pending = []
    consumed = s.consumed
    if consumed:
        e = s.model.control_embedding.weight[dx.YIELD_SLOT].to(s.embed.weight.dtype)[None, None]
        s._run(e, torch.zeros_like(e), torch.zeros((1, 1), dtype=torch.bool, device=s.device))
    s.consumed = False
    u = s.model.project_user(user_frame.to(s.device)[None]).to(s.embed.weight.dtype)[None]
    h = s._run(torch.zeros_like(u), u, torch.ones((1, 1), dtype=torch.bool, device=s.device))
    yprob = float(yield_logits(s.model, h).sigmoid())
    # Track user speech during active playback as well as idle listening.
    bias_open = s._bias_open(f)
    reply = s.reply
    speaking = (reply is not None and not reply.get('speech_pending') and not reply.get('playback_drained')
                and not reply.get('yield_sent') and (s.talker is not None or not reply['text_finished']))
    fires, score = advance_yield(s, yprob, speaking=speaking or getattr(s, 'yield_anywhere', False),
                                 consumed=consumed, user_run=s._user_run(f) if s.min_user_speech_frames else 0)
    s.listening_trace.append({'source_frame': f, 'processed_frame': f, 'delay_frames': 0, 'deferred': False})
    output = s.tok_pad
    if fires:
        playback_only = reply is not None and s._playback_only()
        event = {'type': 'yield', 'frame': f, 'prob': yprob, 'score': score,
                 'audio_source_frame': f, 'deferred_frames': 0}
        if reply is not None:
            events += s._interrupt_playback(event)
        else:
            events.append(event)
            s._stop_draining('yield')
        s.is_open, s.consumed = False, not playback_only
    elif not consumed:
        if not s.is_open and s.reply is None:
            logits = s._reply_logits(h).clone()
            if s.start_pad_bias and bias_open:
                logits[..., s.tok_pad] += s.start_pad_bias
            output = int(logits.argmax())
            if output == s.im_start:
                # Consume every protocol token before counting any spoken text.
                h = run_text(*s.layout.header_ids)
                s.is_open = True
                s.rid += 1
                s.answered = True
                s.reply = {'rid': s.rid, 'ids': [], 'text_finished': False, 'sent_chars': 0,
                           'speech_pending': True, 'start_frame': f, 'tool_prelude': False}
                s._next_text_frame = f
                s._tell('start', s.rid, f)
                s._tell('next_patch', s.rid, f + s.model.delay)
                events.append({'type': 'reply.started', 'frame': f})
        if s.is_open and f >= s._next_text_frame:
            count, protocol_count = 0, 0
            while count < config['text_tokens']:
                token = predict(h, content=True)
                output = token
                if token == s.tok_pad:
                    # A generated PAD returns to incoming audio; it is not an input embedding.
                    break
                if token == s.im_end:
                    run_text(token)
                    s.is_open = False
                    s.reply['text_finished'] = True
                    s._tell('finished', s.reply['rid'])
                    if s.reply['speech_pending'] or s.talker is None:
                        events += s._finish_reply('eos')
                    break
                if token == s.tool_open and s.tool_open is not None:
                    call = []
                    while True:
                        call.append(token)
                        protocol_count += 1
                        if protocol_count > s.max_tool_tokens:
                            logger.warning(tool_rejection_message(s, f, 'token_limit', len(call) - 1))
                            raise ValueError('interleaved tool prelude exceeded max_tool_tokens')
                        h = run_text(token)
                        if token == s.tool_close:
                            break
                        token = predict(h)
                        if token in (s.tok_pad, s.im_start, s.im_end, s.tool_open):
                            logger.warning(tool_rejection_message(s, f, 'control_boundary', len(call), token))
                            raise ValueError('invalid interleaved tool-call boundary')
                    text = dx_text(s.model, call, keep_special=True)
                    try:
                        parsed = checked_session_call(text, s.layout, s.system_tools, interleaved=True)
                    except InvalidGeneratedToolCall as error:
                        logger.warning(tool_rejection_message(s, f, error.reason, len(call)))
                        raise
                    if parsed is not None:
                        events.append({'type': 'tool_call', 'frame': f, 'text': text, 'ids': call, **parsed})
                    if s.reply['speech_pending']:
                        s.reply['tool_prelude'] = True
                        s.reply['start_frame'] = f + 1
                        s._tell('next_patch', s.reply['rid'], f + 1 + s.model.delay)
                    continue
                s.reply['speech_pending'] = False
                s.reply['ids'].append(token)
                emitted += 1
                # h produced this token; each token in a burst gets its own state.
                s._tell('token', s.reply['rid'], token, h.detach())
                text = dx_text(s.model, s.reply['ids'])
                if len(text) > s.reply['sent_chars'] and not text.endswith('\ufffd'):
                    events.append({'type': 'reply.text', 'frame': f, 'delta': text[s.reply['sent_chars']:]})
                    s.reply['sent_chars'] = len(text)
                h = run_text(token)  # consume even the last token before the next audio input
                count += 1
            s._next_text_frame = f + config['audio_frames']
    s._tell('frame', f, time.time())
    events += s._talker_events()
    if fires:
        events += s._finish_reply('yield')
    if s.trace is not None:
        s.trace.append({'f': f, 'frame': f, 'input_id': s.tok_pad, 'output_id': output,
                        'tok': output, 'alt': s.tok_pad, 'text_tokens_emitted': emitted,
                        'closed': True, 'state': 'audio', 'consumed': consumed, 'speaking': speaking,
                        'prob': yprob, 'p_yield': yprob, 'listening_deferred': False,
                        'replayed_audio_frames': 0, 'listening_queue_frames': 0})
    if s.device.type == 'cuda':
        torch.cuda.synchronize(s.device)
    s.frame_seconds.append(time.perf_counter() - tick)
    if s.trace is not None:
        s.trace[-1]['compute_ms'] = s.frame_seconds[-1] * 1000
    s.f += 1
    return events


def dx_text(model, ids, **kwargs):
    from amphionlive1.talker import mimo_decode
    return mimo_decode(model, ids, **kwargs)
