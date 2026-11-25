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
import os
import re
import shutil
import tempfile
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


def recording_health(root, minimum_gb: float) -> dict:
    """Admission probe, including a real durable write (permission bits alone are insufficient)."""
    if not root:
        return {'enabled': False, 'ok': True}
    result = {'enabled': True, 'ok': False, 'minimum_free_gb': minimum_gb}
    try:
        result['free_gb'] = round(free_gb(root), 3)
        if result['free_gb'] < minimum_gb:
            raise OSError('recording disk below required free space')
        with tempfile.TemporaryFile(dir=root) as probe:
            probe.write(b'recording-probe\n')
            probe.flush()
            os.fsync(probe.fileno())
        result['ok'] = True
    except OSError as error:
        result['error'] = str(error)
    return result


def durable_json(path: Path, value: dict) -> None:
    tmp = path.with_name('.' + path.name + '.tmp')
    with tmp.open('w') as f:
        json.dump(value, f, ensure_ascii=False, indent=1)
        f.flush()
        os.fsync(f.fileno())
    tmp.replace(path)
    fd = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


class CallRecorder:
    def __init__(self, root, name: str, meta: dict, stereo: bool = False):
        self.dir = Path(root) / name
        self.dir.mkdir(parents=True, exist_ok=True)     # the gateway may have written gateway.json already
        self.start = time.time()
        self.stereo = stereo
        self.closed = False
        self.failure = None
        self.handles = []
        # A gateway-only folder is allowed; a previous recorder must never be overwritten.
        if any((self.dir / name).exists() for name in
               ('meta.json', 'recording.json', 'events.jsonl', 'user_16k.wav', 'assistant_48k.wav')):
            raise FileExistsError('recording already exists: ' + name)
        try:
            for filename in ('user_16k.pcm', 'assistant_48k.f32', 'patches.jsonl', 'events.jsonl'):
                handle = open(self.dir / filename, 'xb', buffering=0)
                self.handles.append(handle)
            self.mic, self.speech, self.patch_log, self.events = self.handles
        except Exception:
            for handle in self.handles:
                handle.close()
            raise
        self.patches: list[tuple[int, int]] = []          # (frame, samples) in the order they were written
        self.meta = dict(meta, record_id=name, started=time.ctime(self.start), t0=round(self.start, 3))
        self.last_sync = time.monotonic()
        try:
            durable_json(self.dir / 'meta.json', self.meta)
            self.state('recording')
        except Exception:
            for handle in self.handles:
                handle.close()
            raise

    def state(self, status: str, error=None) -> None:
        durable_json(self.dir / 'recording.json', {'record_id': self.dir.name, 'status': status,
                                                 'at': time.time(), 'error': error})

    def failed(self, error) -> None:
        self.failure = f'{type(error).__name__}: {error}'
        try:
            self.state('failed', f'{type(error).__name__}: {error}')
        finally:
            print(f'[recording] P0 {self.dir.name}: {type(error).__name__}: {error}', flush=True)

    def sync(self, force=False) -> None:
        if force or time.monotonic() - self.last_sync >= 1:
            for handle in self.handles:
                if not handle.closed:
                    os.fsync(handle.fileno())
            self.last_sync = time.monotonic()

    @staticmethod
    def write_all(handle, data: bytes) -> None:
        view = memoryview(data)
        while view:
            n = handle.write(view)
            if not n:
                raise OSError('recording write made no progress')
            view = view[n:]

    def audio_in(self, data: bytes) -> None:
        if not self.closed:
            self.write_all(self.mic, data)
            self.sync()

    def event(self, event: dict) -> None:
        if self.closed:
            return
        pcm = event.get('pcm48k')
        if pcm is not None:
            samples = np.asarray(pcm.float().cpu().numpy() if hasattr(pcm, 'cpu') else pcm, dtype='<f4').reshape(-1)
            self.patches.append((int(event.get('capture_frame', event.get('frame')) or 0), len(samples)))
            self.write_all(self.speech, samples.tobytes())
            self.write_all(self.patch_log, (json.dumps({'frame': self.patches[-1][0], 'samples': len(samples)}) + '\n').encode())
            self.sync()
            return
        row = {k: v for k, v in event.items() if not k.startswith('_')}
        row['t'] = round(time.time() - self.start, 3)
        self.write_all(self.events, (json.dumps(row, ensure_ascii=False, default=float) + '\n').encode())
        self.sync()

    def close(self, session=None, tokenizer=None) -> Path:
        """Finish the files (blocking: run it in an executor). ``session``: its ``trace`` and ``f`` when known."""
        try:
            return self._finish(session, tokenizer)
        except Exception as error:
            try:
                self.failed(error)
            finally:
                for handle in self.handles:
                    handle.close()
            raise

    def _finish(self, session=None, tokenizer=None) -> Path:
        import soundfile as sf
        self.closed = True
        self.sync(force=True)
        for handle in self.handles:
            handle.close()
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
                chunk = src.read(n * 4)
                if len(chunk) != n * 4:
                    raise OSError('assistant recording truncated')
                dst.write(np.frombuffer(chunk, dtype='<f4'))
                cursor = at + n
            self._silence(dst, total - cursor)
            total = max(total, cursor)
        if self.stereo:
            user, _ = sf.read(self.dir / 'user_16k.wav', dtype='float32')
            assistant, _ = sf.read(self.dir / 'assistant_48k.wav', dtype='float32')
            user48 = (np.interp(np.arange(total) / 3.0, np.arange(len(user)), user, right=0.0).astype(np.float32)
                      if len(user) else np.zeros(total, dtype=np.float32))
            sf.write(self.dir / 'stereo_48k.wav', np.stack([user48, assistant[:total]], 1), OUTPUT_SR)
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
        durable_json(self.dir / 'meta.json', self.meta)
        for name in ('user_16k.wav', 'assistant_48k.wav', 'frames.jsonl', 'stereo_48k.wav'):
            path = self.dir / name
            if path.exists():
                with path.open('rb') as f:
                    os.fsync(f.fileno())
        self.state('failed' if self.failure else 'complete', self.failure)
        # Raw evidence survives every conversion/metadata failure, and is removed only after durable WAVs.
        if not self.failure:
            mic_pcm.unlink()
            speech_raw.unlink()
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
