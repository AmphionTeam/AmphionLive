"""Go2-only speech gateway. One browser owner, no direct robot or DDS transport."""
import asyncio, json, math, sys, time
from pathlib import Path
from collections import deque
import websockets
from websockets.exceptions import ConnectionClosed
import re
from knowledge import parse, parse_caption, reflex, clean, KB

# Reuse AmphionLive's existing delegation and interruption protocol.
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "embodied_fast_rua"))
import duplex_fastrua_bridge as pr

MODEL = "ws://127.0.0.1:8765"
PROMPT="You are the full-duplex voice controller for a simulated Unitree Go2 robot dog. Reply in the user's language (Chinese or English), under 8 words. For every movement request, always call delegate with the user's actual words, including directions and units. Use kind=task for a new move, kind=interrupt for changing direction or speed during motion, kind=cancel for stop. Commands include forward, backward, turn left/right, strafe, slower and faster. Do not invent distance. Never say a move has finished until the tool reports it. Do not delegate chatter or encouragement. 你控制一只仿真机器狗。用户说前进、后退、转向、平移、加减速时必须调用 delegate，text 保留用户原话。改口调用 interrupt，停止调用 cancel。暂停、继续、再一点、回一点、再来一次、改成总共多少度、确认回转都是运动委托。原样传递，不要自行补全方向或数值。先调用工具，回复不超过四个字，不要播报坐标，不提前宣称完成。"
BUSY = asyncio.Lock()

def encode(**kw):
    return json.dumps(kw,ensure_ascii=False,allow_nan=False)

class Session(pr.AmphionFastRuaSession):
    def __init__(self):
        super().__init__(self.dispatch,ws_url=MODEL,enable_asr_reflex=True,enable_asr_hover_hold=True)
        self.seq=0
        self.pending=[]
        self.ids=deque(maxlen=64)
        self.partial=''
        self.last_stop=-100.
        self.proposal=None
        self.hold_turn=self.authorized=-1
        self.speech_frame=0
        self.model_frame=0
        self.caption_final=False
        self.pos=[]
        self.notice=None
        self.phase="idle"
        self.caption=''
        self.turn=0
        self.closed_turn=-1
        self.frames=0
        self.dropped=0
        self.ignore_before=-1
        self.early_tool = None

    def timing(self,x):
        if x['type']=='go2.idle':
            dropped=x['dropped']
            if type(dropped) is not int or not self.dropped<=dropped<=self.frames:
                raise ValueError('invalid idle offset')
            self.dropped=dropped
            return encode(type='idle',paused=x['paused'],dropped=dropped)
        # During a pause the server continues reading the mic without
        # advancing the model. Don't present that silence as queued audio.
        paused=bool(x.get('idle_paused'))
        lag=max(0,self.frames-self.dropped-x['frame'])*80
        return encode(type='stats',paused=paused,lag_ms=0 if paused else lag)

    def dispatch(self,c):
        """Use the arm demo's delegation envelope. Only a model tool can initiate motion."""
        if c.kind=='HARD_ABORT':
            action=dict(op='stop')
        elif c.kind=='SPEECH_HOLD':
            action=dict(op='hold')
        else:
            try:
                action=parse(c.text)
                if self.caption_final and re.search('[一-龥]',self.caption):
                    # Preserve explicit units/degree words dropped by the model.
                    # A native caption alone cannot authorize any movement.
                    candidate=self.proposal
                    if not candidate:raise ValueError(self.error)
                    if candidate['op'] in ('continue','query','stop','hold'):
                        action=candidate
                    elif action['op'] not in ('hold','stop','query','continue'):
                        if candidate['op']=='move' and candidate.get('direction')!=action.get('direction'):
                            raise ValueError('语音和委托方向不一致，请重说')
                        action=candidate
            except (ValueError,OverflowError) as exc:
                action=dict(op='reject',reason=str(exc))
        op=action['op']
        if op in ('continue','query'):return
        if op in ('stop', 'reject'):
            self.early_tool = None
        if op in ('stop','reject') and self.closed_turn==self.turn:return
        if op=='hold':
            if self.hold_turn==self.turn or self.closed_turn==self.turn:return
            self.hold_turn=self.turn
        if op not in ('hold','stop','reject'):
            if self.closed_turn==self.turn or time.monotonic()-self.last_stop<.7:return
            if self.authorized==self.turn:return
            self.authorized=self.turn
        if op in ('hold','stop','reject'):
            self.ignore_before=max(self.ignore_before,self.model_frame)
        if op in ('stop','reject'):
            self.closed_turn=self.turn
            self.last_stop=time.monotonic()
            self.digest.phase='idle'
            self.digest.active_goal=''
        elif op not in ('hold','speed'):
            self.digest.phase='moving'
            self.digest.active_goal=c.text[:100]
        self.seq+=1
        self.pending.append(encode(type='action',seq=self.seq,source=c.source,kind=c.kind,
                                   text=c.text[:200],action=action))

    def route(self,x):
        k=x.get('type')
        # Browser capture can lead inference by many frames. Compare tool
        # timestamps with the ordered model stream, not with microphone time.
        if k == "stats" and type(x.get("frame")) is int:
            frame = x["frame"] + self.dropped
            if 0 <= frame <= self.frames:
                self.model_frame = max(self.model_frame, frame)
        if k=='user.text':
            # Native captions delimit utterances with final=True. A delayed
            # final after model speech still belongs to the previous partial.
            if not self.partial:
                self.turn+=1
                self.speech_frame=self.model_frame
                self.proposal=None
            self.caption_final=bool(x.get('final'))
            if self.caption_final:
                early, self.early_tool = self.early_tool, None
                self.caption=x.get('text') or self.partial
                self.partial=''
                try:self.proposal=parse_caption(self.caption)
                except (ValueError,OverflowError) as exc:
                    self.proposal=None
                    self.error=str(exc)
            else:
                self.partial+=x.get('delta') or x.get('text','')
                self.caption=self.partial
            if re.search('[一-龥]',self.caption):
                op=reflex(self.caption)
                # A completed prohibition cancels the old goal. A prefix such
                # as 不要右转 may still be followed by 改成左转 in this turn.
                if (self.caption_final and not self.proposal
                        and re.match(r'^(不要|别|不许|禁止|不准)',clean(self.caption))):
                    op='stop'
                # Brake on the first syllable. Preserve a resumable goal until
                # we can distinguish 停一下 from 停下 or a standalone final 停.
                if op=='stop' and not self.caption_final and clean(self.caption)=='停':
                    op='hold'
                if op=='stop' and self.closed_turn!=self.turn:
                    self.dispatch(pr.BargeInCommand('HARD_ABORT','',source='partial_asr_reflex'))
                elif op=='hold' and self.robot_busy:
                    self.dispatch(pr.BargeInCommand('SPEECH_HOLD',self.caption,source='partial_asr_hold'))
                # An interrupt can be emitted just before the FIRST caption
                # of a new turn. Never compare it to the previous turn, or
                # let it survive a mismatch, a stop, or a delayed caption.
                if self.caption_final and early and self.proposal:
                    command, deadline = early
                    if (time.monotonic() <= deadline and self.closed_turn != self.turn
                            and clean(command.text) == clean(self.caption)):
                        self.dispatch(command)
                if self.caption_final and (not self.proposal or self.proposal['op']=='query'):
                    self.pending.append(encode(type='forget',reason='询问，不移动' if self.proposal else self.error))
                return
        if k=='tool_call.rejected':
            self.early_tool = None
            if self.closed_turn==self.turn:return
            self.seq+=1
            self.closed_turn=self.turn
            self.pending.append(encode(type='action',seq=self.seq,source='tool_validation',kind='REJECTED',
                                action=dict(op='reject',reason='模型委托已过期，请重说' if x.get('stale') else '委托格式无效，已停，请重说')))
            return
        if k=='tool_call':
            if x.get('name')!='delegate':return
            call_id=x.get('id') or x.get('call_id')
            if call_id and call_id in self.ids:return
            if call_id:self.ids.append(call_id)
            a=x.get('arguments') or {}
            if isinstance(a,str):
                try:a=json.loads(a)
                except ValueError:return self.route(dict(type='tool_call.rejected'))
            if not isinstance(a,dict) or a.get('kind','task') not in ('task','interrupt','cancel'):
                return self.route(dict(type='tool_call.rejected'))
            # Amphion timestamps each event with its own offset. The latest
            # offset must never make a delayed, pre-pause tool look fresh.
            raw=x.get('frame',self.frames)
            frame=x.get('capture_frame',raw)
            if (type(frame) is not int or type(raw) is not int or
                    not 0<=raw<=frame<=self.frames):
                return self.route(dict(type='tool_call.rejected'))
            if frame < self.ignore_before:
                return
            self.model_frame = max(self.model_frame, frame)
            if a.get('kind')!='cancel' and self.frames-frame>150:
                return self.route(dict(type='tool_call.rejected',stale=True))
            text=a.get('text','')
            if not isinstance(text,str) or len(text)>240:
                return self.route(dict(type='tool_call.rejected'))
            if (a.get('kind')!='cancel' and self.closed_turn==self.turn
                    and self.caption_final and reflex(text) not in ('stop','hold')):
                # A late tool or a missed caption cannot reopen a stopped turn.
                # Surface this on the existing delegate event without moving.
                self.pending.append(encode(type='delegate',kind=a.get('kind','task'),text=text,
                                           blocked='未收到新口令字幕，保持停止，请重说'))
                return
            self.pending.append(encode(type='delegate',kind=a.get('kind','task'),text=text))
            self.early_tool = None
            if a.get('kind')=='cancel':
                prior=(self.proposal or {}).get('op')
                if pr._NEGATED_STOP_RE.search(text) or prior=='continue':return
                if reflex(text)=='hold' or prior=='hold':
                    return self.dispatch(pr.BargeInCommand('SPEECH_HOLD',text))
                return self.dispatch(pr.BargeInCommand('HARD_ABORT',text))
            if not text.strip():return self.route(dict(type='tool_call.rejected'))
            if self.frames and (not self.turn or frame<self.speech_frame):return
            kind='HOT_PATCH' if self.robot_busy or a.get('kind')=='interrupt' else 'START_TASK'
            command = pr.BargeInCommand(kind, text)
            if self.caption_final and self.authorized == self.turn:
                try:
                    op = parse(text)['op']
                except (ValueError, OverflowError):
                    return
                if op in ('stop', 'hold'):
                    brake = 'HARD_ABORT' if op == 'stop' else 'SPEECH_HOLD'
                    return self.dispatch(pr.BargeInCommand(brake, text))
                if clean(text) != clean(self.caption):
                    self.early_tool = (command, time.monotonic() + 2)
                return
            return self.dispatch(command)
        if k in ('user.text','yield'):
            super().handle_ws_message(json.dumps(x))

    def feedback(self,x):
        if x.get('seq')!=self.seq:return None
        phase=x['phase']
        if phase not in ('moving','holding','confirming','reached','stopped','timeout','failed','expired','obstacle','no_scan','stalled'):return None
        pos=x['pose']
        if len(pos)!=3 or not all(math.isfinite(v) for v in pos):raise ValueError('bad pose')
        self.pos=[round(v,3) for v in pos]
        self.digest.phase=phase if phase in ('moving','holding','confirming') else 'idle'
        if self.digest.phase=='idle':self.digest.active_goal=''
        self.phase=phase
        if self.notice==(self.seq,phase):return None
        self.notice=(self.seq,phase)
        # Keep precise telemetry in the session, avoid reading out coordinates
        # on the same speech channel as a correction.
        detail={'reached':'到位','stopped':'已下发停止','timeout':'已超时','obstacle':'遇障停止',
                'stalled':'无进展','failed':'指令未执行','no_scan':'传感器不可用'}.get(phase,phase)
        if phase in ('moving','holding','confirming'):
            return encode(type='input.text',role='tool',text='progress\n'+detail+' goal='+self.digest.active_goal)
        status='done' if phase=='reached' else 'stopped' if phase in ('stopped','expired','timeout') else 'failed'
        return self.build_result_payload(status, detail if status == "done" else "")

async def interact(browser,model):
    voice=Session()
    await model.send(encode(type='session.start',mode='delegation',prompt_language='zh',
                            greeting=False,base_prompt=False,
                            delegation_asr=False,instructions=PROMPT))
    ready=json.loads(await asyncio.wait_for(model.recv(),30))
    if (ready.get('type'), ready.get('input_sample_rate'),ready.get('output_sample_rate'),ready.get('frame_ms'))!=('session.ready',16000,48000,80):
        raise RuntimeError("Amphion Live session unavailable")
    await browser.send(encode(type="ready",model=ready.get("model"),frame_ms=80,knowledge=KB["version"],
                              caption_source="amphion_live",idle_pause=bool(ready.get('idle_pause'))))
    async def upstream():
        async for packet in browser:
            if isinstance(packet,bytes):
                if len(packet)!=pr.BYTES_PER_FRAME:raise ValueError('invalid PCM')
                voice.frames+=1
                await model.send(packet)
            else:
                x=json.loads(packet)
                if x.get("type")=="ack":
                    payload=voice.feedback(x)
                    # A progress insert makes this checkpoint speak over corrections.
                    # Keep transient progress in the digest and send only the final tool result.
                    if payload and x['phase'] not in ('moving','holding','confirming'):
                        await model.send(payload)
                elif x.get("type")=="ping":
                    await browser.send(encode(type='pong',stamp=x['stamp']))
                else:raise ValueError("unsupported input")
    async def route(x):
        voice.route(x)
        outgoing,voice.pending=voice.pending,[]
        for payload in outgoing:await browser.send(payload)
        if x['type']=="user.text":
            await browser.send(encode(type='user.text',text=voice.caption[-240:],final=bool(x.get('final'))))
    async def downstream():
        async for raw in model:
            if isinstance(raw,bytes):
                await browser.send(raw)
                continue
            x=json.loads(raw)
            k=x.get("type")
            if k=="error":raise RuntimeError("Amphion Live inference failed")
            # Native captions and delegates share the same ordered model stream.
            await route(x)
            if k in ('stats','go2.idle'):
                await browser.send(voice.timing(x))
            elif k in ("yield","reply.started","reply.done","reply.text","tool_call.rejected"):
                await browser.send(encode(type=k,text=x.get('text',''),delta=x.get('delta','')))
    tasks=[asyncio.create_task(fn()) for fn in (upstream,downstream)]
    try:
        done,_=await asyncio.wait(tasks,return_when=asyncio.FIRST_COMPLETED)
        for task in done:task.result()
    finally:
        for task in tasks:task.cancel()
        await asyncio.gather(*tasks,return_exceptions=True)
        try:await model.send(encode(type='session.end'))
        except ConnectionClosed:pass

async def handle(client, model_url=MODEL):
    if client.request.path!='/go2-voice':return
    if BUSY.locked():
        await client.send(encode(type='error',message='已有语音会话，请先关闭原页面的语音'))
        return
    async with BUSY:
        try:
            async with websockets.connect(model_url,proxy=None,open_timeout=6,close_timeout=2,ping_interval=5,ping_timeout=6) as model:
                await interact(client,model)
        except Exception as e:
            print('session ended',type(e).__name__,flush=True)
            try:await client.send(encode(type='error',message='Amphion Live 未就绪或连接中断，请检查模型服务'))
            except ConnectionClosed:pass
