import json, unittest, math
from knowledge import parse, reflex
from gateway import Session

class Rules(unittest.TestCase):
    def test_turn(self):
        for text,deg in [('向右转',90),('向右转一下',90),('右转慢一点',90),('左转',90),
                         ('稍微向右转',30),('往右转一点儿',30),('一点点往左转',30),
                         ('再向右转十五度',15),('再往左转 45 度',45),('再往右一点点，大概十度',10)]:
            with self.subTest(text=text):
                self.assertAlmostEqual(parse(text)['amount'],min(1.57,math.radians(deg)))
        self.assertEqual(parse('右转慢一点')['pace'],-1)
        for s in ['再一点','在一点','再来一点','再转一点']:
            self.assertEqual(parse(s)['op'],'relative')
        self.assertTrue(parse('转过头了，回一点')['reverse'])
        self.assertEqual(parse('改成总共六十度')['op'],'total')
        self.assertEqual(parse('再转一次')['op'],'repeat')
        self.assertEqual(parse('往右点')['op'],'side_hint')
        self.assertEqual(parse('右转两秒')['seconds'],2)
    def test_move(self):
        for text,amount in [('前进',1),('往后退',.5),('向左平移',.5),('左移',.5),('再往前一点',.2),
                            ('再靠右挪一点',.2),('往前走半米',.5),('向右平移三十厘米',.3)]:
            with self.subTest(text=text):self.assertEqual(parse(text)['amount'],amount)
        self.assertEqual(parse('一直往前走')['seconds'],10)
        self.assertEqual(parse('向前走三秒')['seconds'],3)
        self.assertEqual(parse('慢一点')['op'],'speed')
        self.assertEqual(parse('再快点')['pace'],1)
    def test_boundaries(self):
        for t in ['掉头','右转三十米','右转三十','左转180度','向前走三米','右转0度','转一点','先前进一米然后左转','后退十七秒','向左向右','不要往前走','走两步']:
            with self.subTest(t=t), self.assertRaises(ValueError):parse(t)
        self.assertEqual(parse('不要右转，改成左转')['direction'],'left')
        self.assertEqual(parse('你刚才是不是向右转了？')['op'],'query')
        self.assertIsNone(reflex('别停'))
        self.assertEqual(parse('别停')['op'],'continue')
        self.assertEqual(parse('等一下')['op'],'hold')
        self.assertEqual(parse('暂停')['op'],'hold')
        self.assertEqual(parse('继续')['op'],'resume')
        self.assertEqual(parse('到这儿就行')['op'],'stop')
    def test_gate(self):
        s=Session()
        def feed(t):s.route(dict(type='user.text',final=True,text=t))
        def tool(t,i,kind='task'):
            s.route(dict(type='tool_call',name='delegate',id=i,arguments=dict(kind=kind,text=t)))
        def actions():
            return [json.loads(p)['action'] for p in s.pending if json.loads(p)['type']=='action']
        feed('向右转一点')
        self.assertFalse(actions())
        tool('向右转',1)
        self.assertAlmostEqual(actions()[-1]['amount'],math.pi/6)
        tool('向右转',1);tool('向右转',2)
        self.assertEqual(len(actions()),1)
        feed('暂停');tool('暂停',3,'cancel')
        self.assertEqual(actions()[-1]['op'],'hold')
        feed('再一点');tool('再一点',4,'interrupt')
        self.assertEqual(actions()[-1]['op'],'relative')
        feed('停下');tool('右转',5)
        self.assertEqual(actions()[-1]['op'],'stop')
    def test_negative_and_questions(self):
        for t in ['不要右转','你刚才是不是向右转了？','左转','向右转一百八十度','先前进一米然后右转']:
            with self.subTest(t=t):
                s=Session()
                s.route(dict(type='user.text',text=t,final=True))
                s.route(dict(type='tool_call',name='delegate',arguments={'text':'右转','kind':'task'}))
                self.assertFalse(any(json.loads(p).get('action',{}).get('op')=='move' for p in s.pending))

    def test_split_pause_and_stop(self):
        for suffix,expected in [('一下',['hold']),('下',['hold','stop'])]:
            s=Session()
            s.digest.phase='moving'
            for part in ['停',suffix]:
                s.route(dict(type='user.text',delta=part))
            s.route(dict(type='user.text',text='停'+suffix,final=True))
            s.route(dict(type='tool_call',name='delegate',arguments={'kind':'cancel','text':'停'+suffix}))
            self.assertEqual([json.loads(p)['action']['op'] for p in s.pending if json.loads(p)['type']=='action'],expected)

    def test_prohibition_clears_goal_and_correction_does_not(self):
        for final,ops in [('不要右转',['hold','stop']),('不要右转，改成左转',['hold','move'])]:
            s=Session()
            s.digest.phase='moving'
            s.route(dict(type='user.text',delta='不要右转'))
            s.route(dict(type='user.text',text=final,final=True))
            s.route(dict(type='tool_call',name='delegate',arguments={'kind':'interrupt','text':'左转'}))
            self.assertEqual([json.loads(p)['action']['op'] for p in s.pending if json.loads(p)['type']=='action'],ops)
        bad=Session()
        bad.route(dict(type='tool_call',name='delegate',arguments='{'))
        self.assertEqual(json.loads(bad.pending[-1])['action']['op'],'reject')
