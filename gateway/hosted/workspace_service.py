"""Authenticated demos for the H20 voice workspace. Each file request runs inside one
account/project directory, with the same unprivileged identity as its hosted agent."""
import base64
import fcntl
import hashlib
import hmac
import json
import mimetypes
import os
import re
import secrets
import shutil
import socketserver
import stat
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import parse_qs, unquote, urlsplit
from urllib.request import Request, urlopen

ORIGIN = os.environ.get('AMPHIONLIVE_WORKSPACE_ORIGIN', 'https://livecode.amphiondev.com')
AUTH_URL = os.environ.get('AMPHIONLIVE_WORKSPACE_AUTH_URL', 'http://127.0.0.1:8765/auth/me')
USERS = Path(os.environ.get('AMPHIONLIVE_WORKSPACE_USERS', '/data2/livecode-hosted/users'))
SEEDS = Path(os.environ.get('AMPHIONLIVE_WORKSPACE_SEEDS', str(Path(__file__).parent / 'demos/workspaces')))
MANIFEST = json.loads((SEEDS / 'workspaces.json').read_bytes())
STARTERS = {w['name']: {str(p.relative_to(SEEDS / w['name'])): p.read_bytes()
                        for p in (SEEDS / w['name']).rglob('*')
                        if p.is_file() and not p.is_symlink() and not any(v.startswith('.') for v in p.relative_to(SEEDS / w['name']).parts)}
            for w in MANIFEST}
TYPES = {'.md':'text/plain', '.mjs':'application/javascript', '.js':'application/javascript'}
TEXT = {'.html','.htm','.css','.js','.mjs','.json','.md','.txt','.csv','.svg','.xml','.py','.ts'}
IMAGES = {'.png','.jpg','.jpeg','.gif','.webp','.ico'}
SECRET = secrets.token_bytes(32)
mimetypes.init()
NULL = 'null'
DIR = os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY
LIMIT = 512 * 1024
def sign(identity, scope, exp):
    head = f'{identity}.{scope}.{exp}'
    return head + '.' + hmac.new(SECRET, head.encode(), hashlib.sha256).hexdigest()[:40]
def verify(token, scope=None):
    try:
        identity, name, exp, digest = token.split('.')
        if (re.fullmatch('[0-9a-f]{24}', identity) and (scope is None or name == scope) and
                int(exp) > time.time() and hmac.compare_digest(token, sign(identity, name, exp))):
            return identity, name
    except (ValueError, TypeError):
        pass
    raise PermissionError
def directory(parent, name, owner=None):
    try:
        os.mkdir(name, 0o700, dir_fd=parent)
        created = True
    except FileExistsError:
        created = False
    fd = os.open(name, DIR, dir_fd=parent)
    if created and owner:
        os.fchown(fd, owner, owner)
    return fd
def enter(identity, name):
    root = os.open(USERS, DIR)
    account = directory(root, identity)
    # The supervisor alone owns this parent. Its warm-pool handoff may temporarily
    # place the account's workspace in the pool, keeping a root-managed link.
    location = USERS / identity / 'workspace'
    if location.is_symlink():
        target = Path(os.readlink(location))
        if target.parent.parent != USERS / '.pool' or target.name != 'workspace' or not re.fullmatch('[a-f0-9]{32}',target.parent.name):
            raise PermissionError
        workspace = os.open(target, DIR)
    else:
        workspace = directory(account, 'workspace', 1000)
    demos = directory(workspace, 'amphion-demo-workspaces', 1000)
    project = directory(demos, name, 1000)
    for fd in (root, account, workspace, demos):
        os.close(fd)
    os.fchdir(project)
    os.chroot('.')
    os.chdir('/')
    os.setgroups([])
    os.setgid(1000)
    os.setuid(1000)
    return project
def restore(name):
    for item in Path('/').iterdir():
        if item.is_symlink() or not item.is_dir(): item.unlink()
        else: shutil.rmtree(item)
    for filename, data in STARTERS[name].items():
        p = Path(filename)
        p.parent.mkdir(parents=True,exist_ok=True)
        p.write_bytes(data)
    Path('.demo-initialized').touch()
def safe(path):
    p = Path(path.strip('/'))
    if any(x.startswith('.') for x in p.parts) or p.is_absolute() or any(Path(*p.parts[:i]).is_symlink() for i in range(1,len(p.parts)+1)):
        raise FileNotFoundError
    return p
def filebytes(p, maximum):
    fd = os.open(p, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd,'rb') as fp:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or st.st_size > maximum:
            raise FileNotFoundError
        return fp.read(maximum)
def listing():
    rows = []
    for folder, dirs, files in os.walk('.', followlinks=False):
        dirs[:] = [d for d in sorted(dirs) if not d.startswith('.') and d != 'node_modules' and not (Path(folder)/d).is_symlink()]
        for name in sorted(files):
            if name.startswith('.'): continue
            p = Path(folder)/name
            st = p.lstat()
            if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1: continue
            kind = 'text' if p.suffix.lower() in TEXT else 'image' if p.suffix.lower() in IMAGES else 'other'
            rows.append((str(p), st.st_size, st.st_mtime_ns, kind))
            if len(rows) >= 600: return rows
    return rows
def atomic(path,data):
    temp=Path('.save-'+secrets.token_hex(8))
    with temp.open('xb') as out: out.write(data)
    temp.replace(path)
def read_nav():
    try: return json.loads(filebytes('.navigate.json',4096))
    except (OSError,ValueError): return None
# Rebase the static 4Hz mirror to its project's URL prefix. Client-side history
# and local storage need the same project-local view inside an opaque frame.
def mirror(data, ext, base):
    if ext not in ('.html','.js','.mjs','.css'): return data
    text=data.decode('utf8')
    roots = {p.split('/')[0] for p in STARTERS['fourhz']}
    routes='|'.join(re.escape(r) for r in sorted(roots,key=len,reverse=True))
    text=re.sub(r"""(["'\x60(=])/(?=(?:"""+routes+r""")(?:[/?"'\x60)#]|$))""",lambda m:m[1]+base,text)
    if ext=='.html':
        text=re.sub(r"""(href=["'])/(?=["'#?])""",lambda m:m[1]+base,text)
        # A document without origin storage can still switch the mirror's language/theme.
        shim="""<script>for(const key of ['localStorage','sessionStorage']){try{void window[key].length}catch{const m=new Map();Object.defineProperty(window,key,{value:{getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k),clear:()=>m.clear(),get length(){return m.size}}})}}window.demoRoute=()=>location.pathname.slice(BASE.length-1)||'/';</script>""".replace('BASE',json.dumps(base))
        text=text.replace('<head>','<head>'+shim,1)
    elif ext in ('.js','.mjs'):
        text=text.replace('location.pathname',"(window.demoRoute?.()||location.pathname)")
        text=text.replace("history.pushState(null,'',url.pathname+url.search)", "location.assign("+json.dumps(base[:-1])+"+url.pathname+url.search)")
        text=text.replace("history.replaceState(null,'',browserRoute(location.hash,location.search))", "location.replace("+json.dumps(base[:-1])+"+browserRoute(location.hash,location.search))")
    return text.encode()
class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def send(self,status,data=b'',typ='application/json',headers=None):
        if not isinstance(data,bytes): data=json.dumps(data,ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header('Content-Type',typ)
        self.send_header('Content-Length',str(len(data)))
        self.send_header('Cache-Control','no-store')
        self.send_header('Referrer-Policy','no-referrer')
        self.send_header('X-Content-Type-Options','nosniff')
        for k,v in (headers or {}).items(): self.send_header(k,v)
        self.end_headers()
        if self.command!='HEAD': self.wfile.write(data)
    def body(self,limit):
        n=int(self.headers.get('Content-Length','0'))
        if not 0<=n<=limit: raise ValueError
        return self.rfile.read(n)
    def handle_request(self):
        try: self.route()
        except PermissionError: self.send(403,{'error':'workspace_access_denied'})
        except (FileNotFoundError,NotADirectoryError,IsADirectoryError): self.send(404,{})
        except (ValueError,KeyError,TypeError): self.send(400,{})
        except (BrokenPipeError,ConnectionResetError): pass
        except OSError as err:
            print('Workspace request failed:',type(err).__name__,err.errno,flush=True)
            self.send(503,{'error':'workspace_unavailable'})
    do_GET=do_POST=do_PUT=do_OPTIONS=do_HEAD=handle_request
    def route(self):
        url=urlsplit(self.path)
        if url.path=='/demo/workspaces' and self.command in ('GET','HEAD'):
            return self.send(200,{'workspaces':MANIFEST,'auto_approve':False})
        bearer=self.headers.get('Authorization','')
        if url.path=='/demo/session' and self.command=='POST':
            if self.headers.get('Origin')!=ORIGIN or not bearer.startswith('Bearer '): raise PermissionError
            try:
                req=Request(AUTH_URL,headers={'Authorization':bearer})
                with urlopen(req,timeout=5) as r: user=json.load(r)['user']
            except HTTPError as e: return self.send(e.code,{})
            if user['status']!='active': raise PermissionError
            identity=hashlib.sha256(user['id'].encode()).hexdigest()[:24]
            exp=int(time.time())+8*3600
            return self.send(200,{'expires':exp,'manage':sign(identity,'manage',exp),
                       'previews':{n:sign(identity,n,exp) for n in STARTERS}})
        parts=url.path.split('/')
        if len(parts)<4: raise FileNotFoundError
        preview=parts[1]=='demo-preview'
        if preview:
            ticket=parts[2]
            identity,name=verify(ticket)
            if name not in STARTERS: raise PermissionError
        else:
            if parts[:3]!=['','demo','workspaces'] or len(parts)!=5: raise FileNotFoundError
            identity,_=verify(bearer.removeprefix('Bearer '),'manage')
            name=parts[3]
            if name not in STARTERS: raise FileNotFoundError
            if self.command=='POST' and self.headers.get('Origin')!=ORIGIN: raise PermissionError
        fd=enter(identity,name)
        mutating=self.command in ('PUT','POST')
        fcntl.flock(fd,fcntl.LOCK_EX if mutating or not Path('.demo-initialized').exists() else fcntl.LOCK_SH)
        if not Path('.demo-initialized').exists():
            if any(Path('/').iterdir()):
                # Existing project contents may belong to the account. Adopt them intact.
                Path('.demo-initialized').touch()
            else:
                restore(name)
        if preview:
            base='/demo-preview/'+ticket+'/'
            scope=ORIGIN+base
            csp=("sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' "+scope+
                 "; style-src 'unsafe-inline' "+scope+"; img-src data: "+scope+"; font-src "+scope+
                 "; connect-src "+scope+"; media-src "+scope+"; frame-ancestors "+ORIGIN+"; form-action 'none'; base-uri 'none'; worker-src 'none'")
            headers={'Content-Security-Policy':csp, 'Access-Control-Allow-Origin':'null',
                     'Access-Control-Allow-Methods':'GET, HEAD, PUT, OPTIONS','Access-Control-Allow-Headers':'Content-Type,Cache-Control',
                     'Permissions-Policy':'microphone=(), camera=(), geolocation=()','X-Robots-Tag':'noindex, nofollow'}
            p=safe(unquote('/'.join(parts[3:])))
            if self.command=='OPTIONS': return self.send(204,b'',headers=headers)
            if self.command=='PUT':
                if self.headers.get('Origin')!='null' or not re.fullmatch(r'[\w-]+\.json',str(p)): raise PermissionError
                content=self.body(256*1024)
                json.loads(content)
                atomic(p,content)
                atomic('.last-save',json.dumps([str(p),p.stat().st_mtime_ns]).encode())
                return self.send(200,{'ok':True},headers=headers)
            if self.command not in ('GET','HEAD'): return self.send(405,{})
            if p.is_dir(): p=safe(str(p/'index.html'))
            data=filebytes(p,12*1024*1024)
            if name=='fourhz': data=mirror(data,p.suffix,base)
            typ=TYPES.get(p.suffix) or mimetypes.guess_type(str(p))[0] or 'application/octet-stream'
            if typ.startswith('text/') or typ=='application/javascript': typ+='; charset=utf-8'
            return self.send(200,data,typ,headers)
        operation=parts[4]
        if self.command=='GET':
            if operation=='file':
                p=safe(parse_qs(url.query)['path'][0])
                if p.suffix.lower() not in TEXT: raise FileNotFoundError
                return self.send(200,filebytes(p,LIMIT),'text/plain; charset=utf-8')
            if operation in ('version','files'):
                rows=listing()
                ver=lambda rows: hashlib.sha256(repr(rows).encode()).hexdigest()[:20]
                data={'version':ver(rows)}
                if operation=='files':
                    data['files']=[{'path':r[0],'size':r[1],'kind':r[3]} for r in rows]
                else:
                    # Browser saves are not a reason to interrupt the displayed page.
                    data['page_version']=ver([r for r in rows if not (len(Path(r[0]).parts)==1 and r[0].endswith('.json'))])
                    data['nav']=read_nav()
                return self.send(200,data)
        if self.command=='POST':
            if operation=='reset':
                restore(name)
                return self.send(200,{'ok':True})
            if operation=='navigate':
                d=json.loads(self.body(8192)); u=urlsplit(d['page'])
                if u.netloc or u.scheme: raise ValueError
                p=safe(u.path)
                if not (p/'index.html' if p.is_dir() else p).is_file(): raise FileNotFoundError
                page=u.path+('?lang='+d['lang'] if d.get('lang') in ('zh','en') else '')+('#'+u.fragment if u.fragment else '')
                nav={'page':page,'seq':int(time.time()*1000000)}
                atomic('.navigate.json',json.dumps(nav).encode())
                return self.send(200,{'ok':True,**nav})
        raise FileNotFoundError
class Server(socketserver.ForkingMixIn,HTTPServer):
    max_children=48
    request_queue_size=96
if __name__=='__main__':
    Server(('127.0.0.1', int(os.environ.get('AMPHIONLIVE_WORKSPACE_PORT', '18869'))), Handler).serve_forever()
