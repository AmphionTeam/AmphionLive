"""Translate delegate text only. No speech transcript can start locomotion."""
import re
import math
import unicodedata

NUM = {'零':0,'一':1,'二':2,'两':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9}
WORDS = {'one':1,'two':2,'three':3,'four':4,'five':5,'six':6,'seven':7,'eight':8,
         'nine':9,'ten':10,'half':.5,'forty five':45,'ninety':90}
PATTERNS = {
 'forward': r'前进|向前|往前|朝前|直走|前走|\b(?:forward[s]?|straight|ahead)\b',
 'back':r'后退|向后|往后|倒退|退后|\b(?:back|backwards?|reverse)\b',
 'left':r'左|\bleft\b|\bcounterclockwise\b',
 'right':r'右|\bright\b|\bclockwise\b',
}
AXES={'forward':(0,1),'back':(0,-1),'left':(2,1),'right':(2,-1),
      'strafe_left':(1,1),'strafe_right':(1,-1)}
STOP=r'停|别动|不要动|取消|别走|\b(?:stop|halt|freeze|cancel|abort|stay still|hold still)\b'
NEG=r'不要停|别停|不用停|不停|\b(?:never|do not|don.t) stop\b'
def number(s):
    if s in WORDS: return WORDS[s]
    if s=='半': return .5
    if '十' in s:
        a,b=s.split('十')
        return NUM.get(a,1)*10+NUM.get(b,0)
    if all(c in NUM or c=='点' for c in s):
        return float(''.join(str(NUM.get(c,'.')) for c in s))
    return float(s)

def parse(text):
    s=unicodedata.normalize('NFKC',text).lower().strip().replace('’',"'")
    if not s or len(s)>240: raise ValueError('指令内容为空或过长')
    if re.search(NEG,s): return dict(op='continue')
    if re.search(r'然后|再向|再往|接着|\bthen\b|[?？]|如果|\bif\b',s):
        raise ValueError('请每次只说一个明确动作')
    s=re.split(r'改成|改为|换成|而是|应该是|\bactually\b|\binstead of that\b',s)[-1]
    if re.search(STOP,s):return dict(op='stop')
    if re.search(r'别|不要|不是|不许|不想|不用|\b(?:not|never|don.t|avoid|without)\b',s):
        raise ValueError('否定指令，已停止，请重新指定方向')
    if re.search(r'暂停|等一下|等等|\b(?:wait|pause|hold on)\b',s) and not re.search(r'转|走|turn|move',s):
        return dict(op='hold')
    dirs=[name for name,pattern in PATTERNS.items() if re.search(pattern,s)]
    pace= -1 if re.search(r'慢|减速|\b(?:slower|slow|slowly|decelerate)\b',s) else (1 if re.search(r'快|加速|\b(?:faster|speed up|quickly)\b',s) else 0)
    if not dirs:
        if pace and not re.search(r'\d|米|度|秒',s):return dict(op='speed',pace=pace)
        if re.search(r'继续|恢复|\b(?:resume|continue|keep going)\b',s):return dict(op='resume')
        raise ValueError('未识别到可执行的移动方向')
    if len(dirs)!=1:raise ValueError('存在多个方向，请重新指定')
    direction=dirs[0]
    if direction in ('left','right') and re.search(r'平移|侧移|横移|横着|侧走|\b(?:strafe|sidestep|sideways)\b',s):
        direction='strafe_'+direction
    axis,sign=AXES[direction]
    digits=r'(?:\d+(?:\.\d+)?|[一二三四五六七八九十两零点半]+|\b(?:'+'|'.join(WORDS)+r')\b)'
    items=re.findall('('+digits+r')\s*(?:a\s+)?(厘米|公分|米|秒钟?|度|(?:centimeters?|cm|meters?|metres?|degrees?|seconds?|m|s)\b)',s)
    if re.search(r'每|/|\bper\b|负|-\d|\d分|分钟|公里|步|\b(?:feet|steps?|minutes?|inches|yards?)\b',s):
        raise ValueError('仅支持米、厘米、度或秒')
    if not items and (re.search(r'\d|米|厘米|秒|度|meters?|degrees?|seconds?',s)):
        raise ValueError('请说清楚数值和单位')
    cmd=dict(op='move',direction=direction,axis=axis,sign=sign,pace=pace)
    if not items:return cmd
    if len(items)!=1:raise ValueError('一次只支持一个距离、角度或时长')
    token,u=items[0]
    n=number(token)
    if not math.isfinite(n) or n<=0:raise ValueError('请输入正数')
    if u.startswith(('秒','s')):
        if not .1<=n<=12:raise ValueError('语音运动时长范围为 0.1 到 12 秒')
        return dict(cmd,seconds=n)
    if u=='度' or u.startswith('deg'):
        if axis!=2 or n>90:raise ValueError('单次转向最大 90 度')
        n=min(1.57, math.radians(n))
    else:
        if axis==2:raise ValueError('侧移请说向左或向右平移')
        if u.startswith(('厘','公','c')): n/=100
        if n>2:raise ValueError('单次位移最大 2 米')
    return dict(cmd,amount=n)
