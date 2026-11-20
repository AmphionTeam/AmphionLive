"""HTTP boundaries and concurrency; no model download/GPU required."""
import concurrent.futures
from http.server import ThreadingHTTPServer
import http.client
import json
import threading
import time
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from .caption_server import handler, MAX_BYTES


class CaptionServerTests(unittest.TestCase):
    def request(self, server, data=None, path='/transcribe'):
        try:
            with urlopen(Request(f'http://127.0.0.1:{server.server_port}{path}',data=data),timeout=5) as r:
                return r.status,json.load(r)
        except HTTPError as error:
            with error:
                return error.code,json.load(error)

    def start(self, transcribe):
        server=ThreadingHTTPServer(('127.0.0.1',0),handler(transcribe))
        thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
        self.addCleanup(server.server_close);self.addCleanup(server.shutdown)
        return server

    def test_health_size_errors_and_recovery(self):
        calls=[]
        def transcribe(pcm):
            calls.append(pcm)
            if len(calls)==1: raise RuntimeError('private text')
            return 'recognized'
        server=self.start(transcribe)
        self.assertTrue(self.request(server,path='/healthz')[1]['ready'])
        for data in (b'x',b'x'*641):
            self.assertEqual(self.request(server,data)[0],413)
        connection=http.client.HTTPConnection('127.0.0.1',server.server_port,timeout=2)
        connection.putrequest('POST','/transcribe')
        connection.putheader('Content-Length',str(MAX_BYTES+2));connection.endheaders()
        self.assertEqual(connection.getresponse().status,413);connection.close()
        self.assertEqual(self.request(server,b'x'*640),(503,{'error':'recognition_failed'}))
        self.assertEqual(self.request(server,b'x'*640)[1]['text'],'recognized')
        self.assertEqual(self.request(server,path='/unknown')[0],404)

    def test_bounded_waiters_and_serial_inference(self):
        entered=threading.Event();release=threading.Event();lock=threading.Lock();active=peak=0
        def transcribe(pcm):
            nonlocal active,peak
            with lock:active+=1;peak=max(active,peak)
            entered.set();release.wait(4)
            with lock:active-=1
            return 'ok'
        server=self.start(transcribe)
        with concurrent.futures.ThreadPoolExecutor(5) as pool:
            first=pool.submit(self.request,server,b'x'*640);self.assertTrue(entered.wait(2))
            others=[pool.submit(self.request,server,b'x'*640) for _ in range(4)]
            deadline=time.monotonic()+2
            while not any(f.done() for f in others) and time.monotonic()<deadline:time.sleep(.01)
            done=[f.result() for f in others if f.done()]
            release.set()
            self.assertIn((429,{'error':'busy'}),done)
            results=[first.result()]+[f.result() for f in others]
        self.assertEqual(sum(status==200 for status,_ in results),4)
        self.assertEqual(peak,1)

if __name__=='__main__':unittest.main()
