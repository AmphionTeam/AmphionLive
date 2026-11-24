"""Durability, failed admission and crash evidence; no GPU/model downloads."""
import ast
import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch, Mock

import numpy as np
import soundfile as sf
from amphionlive1 import recording as rec


class RecordingTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
    def tearDown(self):
        self.tmp.cleanup()
    def recorder(self, **kwargs):
        return rec.CallRecorder(self.root, '20261118-080000_qa-12345678', {}, **kwargs)
    def test_two_tracks_timing_and_durable_index(self):
        r = self.recorder()
        pcm = np.full(16000, 1234, dtype='<i2').tobytes()
        r.audio_in(pcm)
        r.event({'pcm48k': np.full(3840, .25, dtype='float32'), 'frame': 2})
        self.assertEqual((r.dir/'user_16k.pcm').read_bytes(), pcm)
        self.assertEqual(json.loads((r.dir/'patches.jsonl').read_text()), {'frame':2, 'samples':3840})
        r.close()
        self.assertEqual(json.loads((r.dir/'meta.json').read_text())['record_id'], r.dir.name)
        self.assertEqual(json.loads((r.dir/'recording.json').read_text())['record_id'], r.dir.name)
        user, rate = sf.read(r.dir/'user_16k.wav', dtype='int16')
        self.assertEqual(rate, 16000)
        self.assertEqual(user.tobytes(), pcm)
        assistant, rate = sf.read(r.dir/'assistant_48k.wav')
        self.assertEqual(rate, 48000)
        self.assertEqual(len(assistant), 48000)
        np.testing.assert_allclose(assistant[7680:11520], .25, atol=1/32768)
        self.assertEqual(json.loads((r.dir/'recording.json').read_text())['status'], 'complete')
        self.assertFalse((r.dir/'user_16k.pcm').exists())
    def test_empty_stereo(self):
        r=self.recorder(stereo=True);r.close()
        self.assertEqual(sf.info(r.dir/'stereo_48k.wav').frames, 0)
    def test_conversion_failure_keeps_raw(self):
        r=self.recorder();r.audio_in(b'\x01\x00'*160)
        with patch.object(sf, 'SoundFile', side_effect=OSError('disk full')):
            with self.assertRaises(OSError):r.close()
        self.assertEqual((r.dir/'user_16k.pcm').stat().st_size, 320)
        self.assertTrue((r.dir/'assistant_48k.f32').exists())
        self.assertEqual(json.loads((r.dir/'recording.json').read_text())['status'], 'failed')
        self.assertTrue(all(h.closed for h in r.handles))
    def test_late_metadata_failure_keeps_raw(self):
        r=self.recorder();r.audio_in(b'\x01\x00'*160)
        with patch.object(rec, 'durable_json', side_effect=OSError('metadata failure')):
            with self.assertRaises(OSError):r.close()
        self.assertEqual((r.dir/'user_16k.pcm').stat().st_size, 320)
        self.assertTrue(all(h.closed for h in r.handles))
    def test_duplicate_never_overwrites(self):
        r=self.recorder();r.audio_in(b'\x01\x00'*160)
        with self.assertRaises(FileExistsError):self.recorder()
        self.assertEqual((r.dir/'user_16k.pcm').stat().st_size, 320)
        r.close()
    def test_low_space_and_unwritable_probes(self):
        with patch.object(rec,'free_gb',return_value=99):
            self.assertFalse(rec.recording_health(self.root,100)['ok'])
        with patch.object(rec,'free_gb',return_value=150),patch.object(rec.tempfile,'TemporaryFile',side_effect=PermissionError('read only')):
            self.assertFalse(rec.recording_health(self.root,100)['ok'])
    def test_real_low_capacity_and_non_directory_are_rejected(self):
        self.assertFalse(rec.recording_health(self.root, rec.free_gb(self.root)+1)['ok'])
        not_dir=self.root/'not-a-directory';not_dir.write_text('x')
        self.assertFalse(rec.recording_health(not_dir, 0)['ok'])
    def test_failed_stream_not_relabelled_complete(self):
        r=self.recorder();r.audio_in(b'\x01\x00'*160);r.failed(OSError('lost write'));r.close()
        self.assertEqual(json.loads((r.dir/'recording.json').read_text())['status'], 'failed')
        self.assertTrue((r.dir/'user_16k.pcm').exists())


class AdmissionTests(unittest.IsolatedAsyncioTestCase):
    async def test_storage_failure_never_sends_ready_and_releases_session(self):
        # Execute the production handler with a fake engine/transport, without importing GPU dependencies.
        path=Path(__file__).parents[1]/'amphionlive1/batched_server.py'
        tree=ast.parse(path.read_text())
        cls=next(x for x in tree.body if isinstance(x,ast.ClassDef) and x.name=='BatchedServer')
        methods=[x for x in cls.body if isinstance(x,(ast.FunctionDef,ast.AsyncFunctionDef)) and x.name=='handle']
        ns={'asyncio':asyncio,'json':json,'MODES':('qa','delegation'),'session_context':lambda *a:('system', [], []), 'Path':Path}
        exec(compile(ast.Module(body=methods,type_ignores=[]),str(path),'exec'),ns)
        class WS:
            sent=[]
            async def recv(self):return json.dumps({'type':'session.start','mode':'qa'})
            async def send(self,s):self.sent.append(json.loads(s))
            async def close(self,**kw):self.closed=True
        args=SimpleNamespace(allow_prompt_overrides=False,allow_long_overrides=False,prompt_language="en")
        engine=SimpleNamespace(open=Mock(return_value=7),close=Mock(),sessions={})
        server=SimpleNamespace(args=args,contract={},layout=SimpleNamespace(system_text=Mock(return_value="system")),engine=engine,voice_path=lambda v:'voice.wav',decode_settings=lambda d:{},open_recorder=Mock(side_effect=OSError('disk full')))
        ws=WS();await ns['handle'](server,ws)
        self.assertFalse(any(x['type']=='session.ready' for x in ws.sent))
        self.assertEqual(ws.sent[-1]['code'],'recording_unavailable')
        engine.close.assert_called_once_with(7)
        self.assertTrue(ws.closed)

    async def test_output_write_failure_closes_without_sending_audio(self):
        path=Path(__file__).parents[1]/'amphionlive1/batched_server.py'
        tree=ast.parse(path.read_text());cls=next(x for x in tree.body if isinstance(x,ast.ClassDef) and x.name=='BatchedServer')
        methods=[x for x in cls.body if isinstance(x,ast.AsyncFunctionDef) and x.name=='_send']
        from typing import Optional
        ns={'asyncio':asyncio,'json':json,'Optional':Optional,'CallRecorder':rec.CallRecorder}
        exec(compile(ast.Module(body=methods,type_ignores=[]),str(path),'exec'),ns)
        class WS:
            sent=[]
            async def send(self,data):self.sent.append(data)
            async def close(self,**kw):self.closed=True
        with tempfile.TemporaryDirectory() as tmp:
            r=rec.CallRecorder(tmp,'20261118-080000_qa-abcdef12',{})
            r.speech.close();r.speech=Mock(write=Mock(side_effect=OSError('injected ENOSPC')))
            out=asyncio.Queue();await out.put([{'type':'audio','pcm48k':np.ones(3840,dtype='float32'),'frame':1}])
            engine=SimpleNamespace(close=Mock());server=SimpleNamespace(engine=engine)
            ready=asyncio.Event();ready.set();closed=asyncio.Event();ws=WS()
            await ns['_send'](server,ws,out,ready,closed,7,r)
            self.assertTrue(ws.closed);self.assertTrue(closed.is_set());self.assertEqual(ws.sent,[])
            engine.close.assert_called_once_with(7)
            self.assertIsNotNone(r.failure)
            for h in r.handles:h.close()

if __name__=='__main__':unittest.main()

class ShortWriteTests(unittest.TestCase):
    def test_short_write_is_retried_and_zero_write_fails(self):
        class Sink:
            data=b''
            def write(self,data):
                n=min(3,len(data));self.data+=bytes(data[:n]);return n
        sink=Sink();rec.CallRecorder.write_all(sink,b'0123456789')
        self.assertEqual(sink.data,b'0123456789')
        with self.assertRaises(OSError):rec.CallRecorder.write_all(Mock(write=Mock(return_value=0)),b'x')
