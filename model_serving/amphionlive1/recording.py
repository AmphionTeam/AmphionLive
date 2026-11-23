"""Per-call recording for the batched server (``--record-dir``), in ``<record-dir>/<name>/``:

- ``user_16k.wav``: the microphone exactly as it arrived (the model's input).
- ``assistant_48k.wav``: each speech patch at the frame that produced it (frame f at f x 80 ms, never overlapping the
  patch before it, as a player queues them); ``stereo_48k.wav`` (left the user, right the assistant) only with
  ``--record-stereo``: it can always be rebuilt from the two.
- ``events.jsonl``: every event sent to the client and every text frame from it (``client.<type>``, the
  ``session.start`` with its memories first), with ``t`` = seconds since ``meta.t0``.
- ``frames.jsonl``: one line per frame (token, pad margin, runner-up, yield probability), as ``server.py`` writes it.
- ``meta.json``: mode, voice, checkpoint, source commit, decode settings, ``record_id``, ``t0`` (epoch), counts and
  the microphone level per second.

Names: the gateway sends ``"record_id": "<yyyymmdd-hhmmss>_<mode>-<8 hex>"`` in ``session.start`` and writes its own
``gateway.json`` (who, which client, why it ended, the transcript) into the same folder, so audio, model events and
gateway log of one call sit together. Without a valid id: ``<yyyymmdd-hhmmss>_<mode>-s<sid>``.

While a call runs the folder holds ``user_16k.pcm`` and ``assistant_48k.f32`` (written as they come, so a long call
does not grow in memory); ``close()`` turns them into WAV files and deletes them (archive_recordings.py treats them
as "still recording"). Everything here runs on the event loop thread except ``close()`` (an executor).
"""
from __future__ import annotations

import json
import re
import shutil
import time
import wave
from pathlib import Path
from typing import Optional

import numpy as np

INPUT_SR = 16000
OUTPUT_SR = 48000
SAMPLES_PER_FRAME = OUTPUT_SR * 80 // 1000      # 3840: frame f's speech starts at f x 80 ms
RECORD_ID = re.compile(r'^\d{8}-\d{6}_[a-z]{1,16}-[0-9a-f]{8}$')
CHUNK = 1 << 20


def record_name(record_id, mode: str, sid: int) -> str:
    if isinstance(record_id, str) and RECORD_ID.match(record_id):
        return record_id
    return f'{time.strftime("%Y%m%d-%H%M%S")}_{re.sub(r"[^a-z]", "", str(mode))[:16] or "call"}-s{sid}'


def free_gb(path) -> float:
    return shutil.disk_usage(path).free / 1e9


class CallRecorder:
    def __init__(self, root, name: str, meta: dict, stereo: bool = False):
        self.dir = Path(root) / name
        self.dir.mkdir(parents=True, exist_ok=True)     # the gateway may have written gateway.json already
        self.start = time.time()
        self.stereo = stereo
        self.mic = open(self.dir / 'user_16k.pcm', 'wb')
        self.speech = open(self.dir / 'assistant_48k.f32', 'wb')
        self.patches: list[tuple[int, int]] = []          # (frame, samples) in the order they were written
        self.events = open(self.dir / 'events.jsonl', 'w')
        self.meta = dict(meta, record_id=name, started=time.ctime(self.start), t0=round(self.start, 3))
        self.closed = False

    def audio_in(self, data: bytes) -> None:
        if not self.closed:
            self.mic.write(data)

    def event(self, event: dict) -> None:
        if self.closed:
            return
        pcm = event.get('pcm48k')
        if pcm is not None:
            samples = np.asarray(pcm.float().cpu().numpy() if hasattr(pcm, 'cpu') else pcm, dtype='<f4').reshape(-1)
            self.patches.append((int(event.get('capture_frame', event.get('frame')) or 0), len(samples)))
            self.speech.write(samples.tobytes())
            return
        row = {k: v for k, v in event.items() if not k.startswith('_')}
        row['t'] = round(time.time() - self.start, 3)
        self.events.write(json.dumps(row, ensure_ascii=False, default=float) + '\n')
        self.events.flush()

    def close(self, session=None, tokenizer=None) -> Path:
        """Finish the files (blocking: run it in an executor). ``session``: its ``trace`` and ``f`` when known."""
        import soundfile as sf
        self.closed = True
        self.mic.close()
        self.speech.close()
        self.events.close()
        mic_pcm, speech_raw = self.dir / 'user_16k.pcm', self.dir / 'assistant_48k.f32'

        mic_bytes, peak, rms = 0, 0.0, []
        with open(mic_pcm, 'rb') as src, wave.open(str(self.dir / 'user_16k.wav'), 'wb') as dst:
            dst.setnchannels(1)
            dst.setsampwidth(2)
            dst.setframerate(INPUT_SR)
            while True:
                chunk = src.read(INPUT_SR * 2)        # one second: the level per second comes for free
                if not chunk:
                    break
                chunk = chunk[:len(chunk) // 2 * 2]
                dst.writeframes(chunk)
                mic_bytes += len(chunk)
                x = np.frombuffer(chunk, dtype='<i2').astype(np.float32) / 32768.0
                if len(x):
                    peak = max(peak, float(np.abs(x).max()))
                    if len(x) == INPUT_SR:
                        rms.append(round(float(np.sqrt(np.mean(x ** 2))), 4))
        mic_samples = mic_bytes // 2

        # The assistant track, streamed: patches in order, each at max(where the last one ended, its frame).
        total = mic_samples * 3
        with sf.SoundFile(self.dir / 'assistant_48k.wav', 'w', OUTPUT_SR, 1, 'PCM_16') as dst, \
                open(speech_raw, 'rb') as src:
            cursor = 0
            for frame, n in self.patches:
                at = max(cursor, frame * SAMPLES_PER_FRAME)
                self._silence(dst, at - cursor)
                dst.write(np.frombuffer(src.read(n * 4), dtype='<f4'))
                cursor = at + n
            self._silence(dst, total - cursor)
            total = max(total, cursor)
        if self.stereo:
            user, _ = sf.read(self.dir / 'user_16k.wav', dtype='float32')
            assistant, _ = sf.read(self.dir / 'assistant_48k.wav', dtype='float32')
            user48 = (np.interp(np.arange(total) / 3.0, np.arange(len(user)), user, right=0.0).astype(np.float32)
                      if len(user) else np.zeros(total, dtype=np.float32))
            sf.write(self.dir / 'stereo_48k.wav', np.stack([user48, assistant[:total]], 1), OUTPUT_SR)
        mic_pcm.unlink()
        speech_raw.unlink()

        trace = getattr(session, 'trace', None) or []
        if trace and tokenizer is not None:
            decode = lambda t: tokenizer.decode([t], skip_special_tokens=False)
            with open(self.dir / 'frames.jsonl', 'w') as f:
                for row in trace:
                    f.write(json.dumps(dict(row, tok=decode(row['tok']), alt=decode(row['alt'])),
                                       ensure_ascii=False) + '\n')
        self.meta.update(frames=getattr(session, 'f', None), ended=round(time.time(), 3),
                         mic_seconds=round(mic_samples / INPUT_SR, 2), speech_patches=len(self.patches),
                         mic_rms_per_second=rms, mic_peak=peak)
        (self.dir / 'meta.json').write_text(json.dumps(self.meta, indent=1, ensure_ascii=False))
        return self.dir

    @staticmethod
    def _silence(dst, n: int) -> None:
        while n > 0:
            step = min(n, CHUNK)
            dst.write(np.zeros(step, dtype=np.float32))
            n -= step


def source_commit(repo_root: Path) -> Optional[str]:
    try:
        return (repo_root / 'SOURCE_COMMIT').read_text().strip() or None
    except OSError:
        return None
