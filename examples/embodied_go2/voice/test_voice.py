"""Offline checks of the actual PR bridge and Go2 tool adapter; no model inference."""
import json,unittest
from gateway import Session
from intents import parse
class TestVoice(unittest.TestCase):
    def test_units(self):
        self.assertEqual(parse('往前走两米')['amount'],2)
        self.assertEqual(parse('向左平移半米')['amount'],.5)
        self.assertEqual(parse('向后走五十厘米')['amount'],.5)
        self.assertEqual(parse('右转九十度')['amount'],1.57)
        self.assertEqual(parse('Turn left for three seconds')['seconds'],3)
        self.assertEqual(parse('slow down')['pace'],-1)
        self.assertEqual(parse('别停')['op'],'continue')
        for s in ('往前3米','左转180度','不要往前走','turn left then right','forward 100 seconds','walk 2 feet forward','坐下'):
            with self.assertRaises(ValueError):parse(s)
    def test_delegate(self):
        s=Session()
        def inject(kind,text):
            s.route(dict(type='tool_call',name='delegate',arguments=json.dumps(dict(kind=kind,text=text))))
            return json.loads(s.pending[-1])
        s.route(dict(type='user.text',delta='前进'))
        self.assertFalse(s.pending)
        a=inject('task','前进')
        self.assertEqual(a['action']['direction'],'forward')
        self.assertIn('progress',s.feedback(dict(seq=1,phase='moving',pose=[0,0,0])))
        s.route(dict(type='user.text',final=True,text='前进'))
        s.route(dict(type='user.text',delta='不对'))
        self.assertEqual(json.loads(s.pending[-1])['action']['op'],'hold')
        self.assertEqual(inject('interrupt','不对，改成右转')['action']['sign'],-1)
        self.assertIsNone(s.feedback(dict(seq=1,phase='reached',pose=[0,0,0])))
        self.assertEqual(inject('cancel','')['action']['op'],'stop')
        self.assertEqual(inject('task','前进')['type'],'delegate') # late action blocked
    def test_streaming_stop(self):
        s=Session()
        s.route(dict(type='user.text',delta='Stop'))
        self.assertEqual(json.loads(s.pending[-1])['action']['op'],'stop')
        s.route(dict(type='tool_call',name='other',arguments={'text':'前进'}))
        self.assertEqual(s.seq,1)
if __name__=='__main__':unittest.main()
