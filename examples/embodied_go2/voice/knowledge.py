"""Go2 tool semantics. Pure, deterministic, no network or pose cache."""
import json
import math
import re
import unicodedata
from pathlib import Path
from intents import parse as legacy, number, AXES

KB = json.loads(Path(__file__).with_suffix('.json').read_text(encoding='utf-8'))
D, P = KB['defaults'], KB['phrases']
for key, cap in [('turn_deg',90), ('fine_turn_deg',90), ('forward_m',2), ('back_m',2),
                 ('side_m',2), ('fine_move_m',2), ('continuous_s',12)]:
    if not 0 < D[key] <= cap:
        raise ValueError('Invalid Go2 voice default: '+key)
NUM = r'(?:[0-9]+(?:\.[0-9]+)?|[一二三四五六七八九十两零半]+(?:点[零一二三四五六七八九]+)?)'
SIZE = re.compile('('+NUM+r')(厘米|公分|米|秒钟?|度)')
ASK = '要往哪个方向转，还是要挪动？'
def radians(n):
    if not math.isfinite(n) or not 0 < n <= 90:
        raise ValueError('单次转向须大于 0 度且不超过 90 度')
    return min(1.57, math.radians(n))

def clean(text):
    s = unicodedata.normalize('NFKC',text).strip()
    s = re.sub(r'[，,。!！、\s]', '', s)
    s = re.sub(r'^(?:(?:你好|小狗|机器狗|狗狗|请你|请|麻烦你|帮我|给我|麻烦|马上|立刻|你))+', '', s)
    s = re.sub(r"^不对该称(?=向[左右]转)", "不对改成", s)
    s = re.sub(r"^不对改成像(?=[左右]转$)", "不对改成向", s)
    if s in ("在一点","在一点点"):s="再一点"
    # Native captions may drop the initial 停 after a long silence. Match
    # only the full observed stop phrase, never an isolated 下 or 懂.
    if s in ('下别懂','下别动'):s='停下别动'
    return re.sub(r'[啊呀啦吧哦哈]+$', '', s).replace('一点点儿','一点').replace('一点儿','一点').replace('一点点','一点')

def reflex(text):
    """No positive movement from partial captions, even from a confirmation."""
    s = clean(text)
    if s in P['pause'] or s in P['hold']:
        return 'hold'
    if re.match(r'^(不要停|别停|不用停|不停)',s):
        return None
    if s in P['stop']:
        return 'stop'
    if re.match(r'^(不对|错了|改成|改为|换成|过了|转过头|不是|不要|别|回一点|再一点|再转|再往|总共|只转)',s):
        return 'hold'
    return None

def defaults(cmd, fine=False, continuous=False):
    if cmd['op']!='move' or 'amount' in cmd or 'seconds' in cmd:
        return cmd
    if continuous:
        return dict(cmd,seconds=D['continuous_s'])
    axis=cmd['axis']
    if axis==2:
        amount=radians(D['fine_turn_deg' if fine else 'turn_deg'])
    else:
        amount=D['fine_move_m'] if fine else D['side_m'] if axis else D[cmd['direction']+'_m']
    return dict(cmd,amount=amount)

def parse_caption(text):
    # Exact native caption only. Delegate text still has to pass the
    # regular parser independently and agree with this direction.
    if isinstance(text,str) and re.fullmatch(r'像[左右]转[。！!]?',text.strip()):
        text='向'+text.strip()[1:]
    return parse(text)

def parse(text):
    if not isinstance(text,str) or not text.strip() or len(text)>240:
        raise ValueError('请说明一个动作')
    if not re.search('[一-龥]',text):
        if re.search(r'\?|(?:^|\s)(?:did|was|were|are|if|why|how)\b',text,re.I):
            return {'op':'query'}
        return defaults(legacy(text),bool(re.search(r'\b(?:slightly|a little)\b',text,re.I)),
                        bool(re.search(r'\b(?:continuously|keep)\b',text,re.I)))
    s=clean(text)
    if s in P['pause'] or s in P['hold']:return {'op':'hold'}
    if s in P['stop']:return {'op':'stop'}
    if re.search(r'\?|吗|么|是不是|刚才|有没有|如果|你说|能否|为什么|多少|如何|怎么|是否',s):
        return {'op':'query'}
    if re.search(r'然后|接着再|转完|走完|之后|再去|先.+再',s):
        raise ValueError('请每次只说一个动作')
    if re.fullmatch('别停|不要停|不用停|不停',s):return {'op':'continue'}
    if s in P['confirm']:return {'op':'confirm'}
    if s in P['resume']:return {'op':'resume'}
    if s in P['repeat']:
        return dict(op='repeat',scope='turn' if '转' in s else 'move' if '走' in s else 'any')
    s=re.sub(r'^(?:转过头了?|转过了|过了)(?=回|往回|反向|反方向)','',s)
    if s in P['reverse']:return dict(op='relative',scope='turn',reverse=True,angle=radians(D['fine_turn_deg']))
    if re.search('改成|改为|换成|而是|应该是',s):
        s=re.split('改成|改为|换成|而是|应该是',s)[-1]
    s=re.sub(r'^(?:不对|错了|方向错了|重新|请)','',s)
    if s in P['pause'] or s in P['hold']:return {'op':'hold'}
    if s in P['stop']:return {'op':'stop'}
    if re.search('别|不要|不是|不许|不想|不用|不能|禁止|不准|取消|停',s):
        raise ValueError('已取消，请明确新动作')
    if s in P['adjust'] or s in ('一点','再多转一点','再多走一点'):
        return dict(op='relative',scope='turn' if '转' in s else 'move' if re.search('挪|走',s) else 'any',
                    angle=radians(D['fine_turn_deg']),distance=D['fine_move_m'])
    if re.fullmatch(r'(再)?(慢|快|加快|加速|减速)(一?点|一些|些|一档)?',s):
        return dict(op='speed',pace=-1 if re.search('慢|减',s) else 1)
    if s in ('掉头','调头'):raise ValueError('单次转向最大 90 度，请分次下达')
    if re.search(r'每|/|负|[+-]|分钟|公里|步|分米|毫米|千米',s):
        raise ValueError('请使用正数和米、厘米、度或秒')
    units=SIZE.findall(s)
    if len(units)>1:raise ValueError('一次只支持一个数值')
    rest=SIZE.sub('',s)
    if re.search(r'\d|[二三四五六七八九十两零半]|米|度|秒',rest):
        raise ValueError('请核对数值和单位')
    total=bool(re.search(r'总共|合计|一共|改到|只转到|只转|转到',s) or
               (re.search('改成|改为',text) and units and units[0][1]=='度' and not re.search('[左右]',s)))
    pace=-1 if re.search(r'慢|减速',s) else 1 if re.search(r'快|加速',s) else 0
    fine=bool(re.search('一点|稍微|稍稍|小幅|小点|略微|点$',re.sub(r'(?:快|慢)(?:一?点|些)?','',rest)))
    continuous=bool(re.search('一直|持续|不停地',s))
    if continuous and (fine or units and not units[0][1].startswith('秒')):
        raise ValueError('请指定时长或单次目标')
    lateral=bool(re.search('移|横|挪|侧|靠',s))
    if '转' in s and lateral:raise ValueError('请区分转向和平移')
    dirs=[d for d,pat in [('forward','前|直走'),('back','后|倒|退'),('left','左'),('right','右')] if re.search(pat,s)]
    if len(dirs)>1:raise ValueError('存在多个方向，请重新指定')
    if re.search(r'再.*再|转.*转|走.*走|[左右].*[左右]',rest):
        raise ValueError('请每次只说一个明确动作')
    if not dirs and not units:raise ValueError(ASK)
    if units:
        token,u=units[0]
        if '十' in token and not re.fullmatch(r'[一二三四五六七八九]?十[一二三四五六七八九]?',token):
            raise ValueError('请重新指定数值')
        n=number(token)
        if not math.isfinite(n) or n<=0:raise ValueError('请输入正数')
    allowed=r'大概|大约|原地|朝着|再来|稍微|稍稍|略微|小幅|一点|一下|一些|加速|减速|持续|一直|一共|合计|总共|改到|只转到|只转|转到|左右|方向|保持|回来|过去|现在|直走|(?:[向往朝前后左右走转挪移退倒进直去到边侧横着平慢快些点再多靠地只小来])'
    if re.sub(allowed,'',rest):raise ValueError('请说清楚方向和动作')
    if not dirs:
        if u!='度' or not (total or '再' in rest or '回' in rest):
            raise ValueError(ASK)
        return dict(op='total' if total else 'relative',scope='turn',angle=radians(n))
    direction=dirs[0]
    if direction in ('left','right') and lateral:direction='strafe_'+direction
    axis,sign=AXES[direction]
    if axis!=2 and '转' in s:raise ValueError('请指定左转或右转')
    if axis==2 and '转' not in s and not units:
        if fine:return dict(op='side_hint',sign=sign,angle=radians(D['fine_turn_deg']),distance=D['fine_move_m'])
        raise ValueError('要转向还是平移？')
    cmd=dict(op='move',direction=direction,axis=axis,sign=sign,pace=pace)
    if not units:
        if total:raise ValueError('请指定总角度')
        return defaults(cmd,fine,continuous)
    if u.startswith('秒'):
        if not .1<=n<=12 or total:raise ValueError('时长须在 0.1 到 12 秒之间')
        return dict(cmd,seconds=n)
    if u=='度':
        if axis!=2:raise ValueError('平移请使用距离单位')
        if total:return dict(op='total',scope='turn',angle=radians(n),sign=sign)
        return dict(cmd,amount=radians(n))
    if axis==2 or total:raise ValueError('请说清楚转向角度或平移距离')
    n=n/100 if u!='米' else n
    if n>2:raise ValueError('单次位移最大 2 米')
    return dict(cmd,amount=n)
