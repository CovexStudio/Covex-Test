"""Independent, fail-closed installer for the Covex Test static shell and read-only service."""
import argparse
from contextlib import contextmanager
import fcntl
import gzip
from hashlib import sha256
from html.parser import HTMLParser
import http.client
from io import BytesIO
import ipaddress
import json
import os
from pathlib import Path
import re
import socket
import ssl
import stat
import subprocess
import tarfile
import tempfile

HERE = Path(__file__).resolve().parent
LAB = HERE.parents[1]/'scripts/test-lab-service'
HOST = 'test.covex.studio'
ORIGIN = 'https://'+HOST
SERVICE = 'covex-test'
API_ROUTES = ('/api/identity','/api/health','/api/status')
PAGES = ('/','/features','/build','/design','/studio','/lab','/explore','/activity','/recover','/status')
STATIC = {'index.html','manifest.webmanifest','covex-test.svg','release.json','robots.txt','preview.html'}
MAX_FILE, MAX_TOTAL, MAX_COUNT = 16<<20, 96<<20, 1024
REV, SHA = r'[0-9a-f]{40}', r'[0-9a-f]{64}'
ASSET = re.compile(r'assets/[a-zA-Z0-9_][a-zA-Z0-9_.-]*-[a-zA-Z0-9_-]{8,}\.(css|js|mjs|svg|png|jpg|jpeg|webp|avif|woff|woff2)')
# Only the standalone test wallet literal used by the consent dialog. Keep
# the protected hostname check intact for every other asset and URL shape.
TEST_WALLET_LITERAL = re.compile(rb"""(^|[\s=(:,;{\[])(["'`])https://test-wallet\.covex\.studio\2(?=$|[\s,;:)\]}])""")
REJECT = re.compile(rb'(?i)(?:api|wallet|staging)\.covex\.studio|wss?://|sourceMappingURL\s*=|'
                    rb'/api/(?:broadcast|tier-intents|paid-status|profile|platform)/?|'
                    rb'covex\.offline\.inventory\.v1|navigator\.serviceWorker\.register|-----BEGIN [^-\r\n]*PRIVATE KEY-----')
PROTECTED = {'covex','covex-releases','covex-staging','covex-staging-releases','covex.studio',
             'staging.covex.studio','covex-staging.conf','covex-site.conf','covex-wallet',
             'covex-wallet-releases','wallet.covex.studio','wallet.staging.covex.studio'}
BASE = dict(schema='covex-test-v1',service=SERVICE,environment='test',origin=ORIGIN,
            networks=['local','testnet-10','testnet-14','simnet'],defaultNetwork='local',
            enabledNetworks=['local'])
INSTALLATION = dict(name='Covex Test',short_name='Covex Test',id='/covex-test',
                    start_url='/',scope='/',display='standalone',
                    theme_color='#0c111a',background_color='#07090c',
                    icons=[dict(src='/covex-test.svg',sizes='any',type='image/svg+xml',purpose='any')])
REASONS = {
    'local':'Local simulation runs in this browser without a wallet or node.',
    'testnet-10':'A verified Testnet 10 node and a separate test wallet are required.',
    'testnet-14':'A verified Testnet 14 node, active rule checks and a separate test wallet are required.',
    'simnet':'Configure an isolated Simnet instance and verify its reset identity first.',
    'reset-pending':'This network may lose data. Export editable work and reconcile prior activity separately.',
    'suspended':'This test service is paused. Local editing and export remain available.',
    'completed':'Keep earlier records for reference only. Verify the new instance before reconnecting.',
}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(data):
    return sha256(data).hexdigest()


def encode(obj):
    return json.dumps(obj,sort_keys=True,allow_nan=False,separators=(',',':')).encode()


def decode(data):
    def unique(pairs):
        obj = dict(pairs)
        require(len(obj)==len(pairs),'duplicate JSON field')
        return obj
    obj = json.loads(data,object_pairs_hook=unique)
    require(isinstance(obj,dict),'expected a JSON object')
    encode(obj)
    return obj


def regular(path, cap=MAX_FILE):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and 0 < info.st_size <= cap,
            'invalid or linked file '+path.name)
    with path.open('rb') as f:
        data = f.read(cap+1)
    require(len(data)==info.st_size,'file size changed')
    return data


def verify_certificate(config):
    """Run on the approved origin only, never during the portable dry run.

    Check the public chain and private-key permissions. Matching the private key
    is the job of the dedicated edge's pre-start nginx configuration check.
    """
    key=absolute(config['certificateKey'])
    mode=key.lstat()
    require(stat.S_ISREG(mode.st_mode) and mode.st_nlink==1 and not mode.st_mode & 0o027,
            'unsafe certificate key mode')
    chain=absolute(config['certificate'])
    ca=absolute(config['caFile'])
    for file in (chain,ca):
        require(file.is_file() and not file.stat().st_mode & 0o022,'untrusted certificate chain')
    result=subprocess.run(['openssl','x509','-in',chain,'-noout','-ext','subjectAltName',
                           '-checkend','0'],capture_output=True,check=True,timeout=10,text=True)
    labels=[s.strip() for s in result.stdout.splitlines() if 'DNS:' in s]
    require(labels==['DNS:'+HOST],'certificate must be dedicated to the exact test host')
    subprocess.run(['openssl','verify','-purpose','sslserver','-verify_hostname',HOST,
                    '-CAfile',ca,'-untrusted',chain,chain],
                   check=True,timeout=10,capture_output=True)


def absolute(value, *, owned=False):
    """No normalized parent traversal, redirected ancestors or sibling host paths."""
    raw = os.fspath(value)
    p = Path(raw)
    require(p.is_absolute() and raw==str(p) and re.fullmatch(r'/[A-Za-z0-9./_+-]+',raw)
            and '..' not in p.parts and not PROTECTED.intersection(p.parts)
            and not raw.startswith(('/etc/nginx/','/proc/','/sys/','/dev/','/var/cache/nginx/')),
            'unsafe test path')
    for item in reversed([p,*p.parents]):
        require(not item.is_symlink(),'symlink on managed path')
        if item.exists() and owned:
            info=item.stat()
            require(info.st_uid in (0,os.geteuid(),Path('/').stat().st_uid) and
                    (not (info.st_mode & 0o022) or item==Path('/tmp') and info.st_mode & stat.S_ISVTX),
                    'unsafe owner or mode on deployment path')
    return p


def local_only():
    require({name for _,name in socket.if_nameindex()}=={'lo'},'isolated loopback namespace required')


class Shell(HTMLParser):
    def __init__(self):
        super().__init__()
        self.tags=[]

    def handle_starttag(self,tag,attrs):
        require(len(attrs)==len(dict(attrs)),'duplicate HTML attribute')
        self.tags.append((tag,dict(attrs)))


def valid_name(name):
    require(name in STATIC or ASSET.fullmatch(name),'unexpected artifact path')


def validate(files, revision, *, local=False):
    require(re.fullmatch(REV,revision),'expected a full source revision')
    require(files.keys() >= STATIC and len(files)<=MAX_COUNT,'incomplete test artifact')
    require(sum(map(len,files.values()))<=MAX_TOTAL,'artifact too large')
    for name,data in files.items():
        valid_name(name)
        require(0<len(data)<=MAX_FILE,'invalid artifact size')
        if name.endswith(('.html','.js','.mjs','.json','.webmanifest','.svg','.css')):
            data.decode('utf-8')
            inspected=TEST_WALLET_LITERAL.sub(rb'\1',data) if name.endswith(('.js','.mjs')) else data
            require(not REJECT.search(inspected),'forbidden production dependency, secret or worker in '+name)
    require(encode(decode(files['release.json']))==encode(dict(BASE,ok=True,revision=revision)),
            'test identity or revision mismatch')
    require(len(files['manifest.webmanifest'])<=8192 and len(files['release.json'])<=8192,
            'browser profile too large')
    require(encode(decode(files['manifest.webmanifest']))==encode(INSTALLATION),'wrong web app identity')
    require(not re.search(rb'(?im)^\s*(?:disallow|sitemap)\s*:\s*\S',files['robots.txt'])
            and re.search(rb'(?im)^\s*user-agent:\s*\*',files['robots.txt']),
            'allow the crawler to see noindex')
    shell=Shell()
    shell.feed(files['index.html'].decode())
    shell.close()
    scripts=[]
    builds=[]
    robots=False
    manifest=False
    for tag,a in shell.tags:
        require(tag not in ('base','object','embed','iframe','form','style')
                and not any(k.startswith('on') or k=='style' for k in a),'unsafe shell markup')
        if tag=='script':
            require(a.get('type')=='module' and a.get('src','').startswith('/assets/'),
                    'expected an external test module')
            scripts.append(a['src'])
        if tag=='meta':
            require(a.get('http-equiv','').lower()!='refresh','redirect in test shell')
            if a.get('name','').lower()=='covex-build':
                builds.append(a.get('content'))
            if a.get('name','').lower()=='robots':
                terms={x.strip() for x in a.get('content','').lower().split(',')}
                require({'noindex','nofollow'}<=terms and not {'index','follow'} & terms,'robots conflict')
                robots=True
        if tag=='link' and a.get('rel')=='manifest':
            manifest=a.get('href')=='/manifest.webmanifest'
        for key in ('href','src'):
            if key in a:
                value=a[key]
                require(value.startswith('/') and value[1:] in files,'external or missing shell asset')
    require(builds==['release'] or local and builds==['rehearsal'],'release build required')
    require(robots and manifest and scripts,'missing test metadata or module')
    return scripts[0]


def pack(dist):
    """Deterministic gzip tar without links, owner data or variable timestamps."""
    require(dist.is_dir() and not dist.is_symlink(),'expected a built test distribution')
    files={}
    for path in sorted(dist.rglob('*')):
        require(not path.is_symlink(),'linked distribution entry')
        name=path.relative_to(dist).as_posix()
        if path.is_dir():
            require(name=='assets','unexpected distribution directory')
            continue
        valid_name(name)
        files[name]=regular(path)
        require(len(files)<=MAX_COUNT and sum(map(len,files.values()))<=MAX_TOTAL,'oversized distribution')
    stream=BytesIO()
    with gzip.GzipFile(fileobj=stream,mode='wb',mtime=0,filename='') as gz:
        with tarfile.open(fileobj=gz,mode='w',format=tarfile.USTAR_FORMAT) as tar:
            for name,data in files.items():
                entry=tarfile.TarInfo(name)
                entry.size=len(data)
                entry.mode=0o644
                tar.addfile(entry,BytesIO(data))
    return stream.getvalue()


def unpack(blob, checksum, revision, *, local=False):
    require(re.fullmatch(SHA,checksum) and digest(blob)==checksum,'archive checksum mismatch')
    with gzip.GzipFile(fileobj=BytesIO(blob)) as gz:
        raw = gz.read(MAX_TOTAL+(MAX_COUNT+16)*1024+1)
    require(len(raw)<=MAX_TOTAL+(MAX_COUNT+16)*1024,'oversized archive')
    files={}
    unique=set()
    with tarfile.open(fileobj=BytesIO(raw),mode='r:') as tar:
        for item in tar:
            valid_name(item.name)
            require(item.type==tarfile.REGTYPE and not item.pax_headers and not item.linkname
                    and not item.sparse and item.name.casefold() not in unique
                    and 0<item.size<=MAX_FILE and len(files)<MAX_COUNT,'unsafe archive member')
            files[item.name]=tar.extractfile(item).read()
            unique.add(item.name.casefold())
        require(not raw[tar.offset:].strip(b'\0'),'unexpected trailing archive data')
    validate(files,revision,local=local)
    return files


def listener(value):
    ip,port=value.rsplit(':',1)
    ip=ipaddress.IPv4Address(ip)
    require(not (ip.is_multicast or ip.is_unspecified or ip.is_reserved) and
            port.isascii() and port.isdigit() and str(int(port))==port and 1<=int(port)<=65535,
            'supply a dedicated IPv4 listener')
    return str(ip),int(port)


def configuration(config, root, local=False):
    """Operator supplies actual assigned addresses, test certificate and private socket."""
    expected={'host','httpListen','httpsListen','socket','certificate','certificateKey','caFile'}
    require(config.keys()==expected and config['host']==HOST,'incorrect test target profile')
    http,hp=listener(config['httpListen'])
    https,sp=listener(config['httpsListen'])
    require(http==https and hp!=sp,'invalid dedicated listener pair')
    if local:
        local_only()
        require(http=='127.0.0.1','local listeners must use isolated loopback')
    run=absolute(config['socket'])
    require(run.parts[-2:]==(SERVICE,'service.sock') and len(str(run))<=100 and
            not run.is_relative_to(root),'independent test socket required')
    for key in ('certificate','certificateKey','caFile'):
        path=absolute(config[key])
        require(path.parent.name==HOST and not path.is_relative_to(root),'independent TLS paths required')
    require(len({config[k] for k in ('certificate','certificateKey','caFile')})==3,
            'separate TLS material required')


def render(config, root, revision, local=False, sibling=None):
    configuration(config,root,local)
    hp=listener(config['httpListen'])[1]
    sp=listener(config['httpsListen'])[1]
    extra=''
    if sibling:
        require(local,'sibling simulation is local only')
        sibling=absolute(sibling)
        require(sibling.is_dir() and (sibling/'index.html').is_file(),'missing sibling distribution')
        # A read-only local control. No production service or remote proxy.
        extra=f"""
        server {{
            listen {config['httpsListen']} ssl;
            server_name covex.studio;
            ssl_certificate {config['certificate']};
            ssl_certificate_key {config['certificateKey']};
            root {sibling};
            if ($ssl_server_name != covex.studio) {{ return 421; }}
            if ($request_method !~ "^(GET|HEAD)$") {{ return 405; }}
            add_header X-Covex-Rehearsal "offline" always;
            add_header Referrer-Policy no-referrer always;
            add_header Cache-Control no-store always;
            location ^~ /api/ {{ default_type application/json; return 503 '{{"ok":false}}'; }}
            location ^~ /assets/ {{ try_files $uri =404; }}
            location / {{ try_files $uri /index.html; }}
        }}"""
    values=dict(ROOT=str(root),SOCKET=config['socket'],HTTP=config['httpListen'],
                HTTPS=config['httpsListen'],CHAIN=config['certificate'],KEY=config['certificateKey'],
                REVISION=revision,LOCAL_SIBLING=extra,
                HTTPS_SUFFIX=f'(?::{sp})?' if local else '(?::443)?',
                HTTP_SUFFIX=f'(?::{hp})?' if local else '(?::80)?',
                REDIRECT_SUFFIX=f':{sp}' if local else '',
                PREVIEW_PARENTS=ORIGIN+(f' {ORIGIN}:{sp}' if local else ''),
                LOCAL_ORIGIN=f'{ORIGIN}:{sp} 1;' if local else '')
    text=(HERE/'nginx.conf.in').read_text()
    for key,value in values.items():
        text=text.replace('@'+key+'@',value)
    text=text.replace('@CONFIG_ID@',digest(text.encode()))
    require(not re.search(r'@[A-Z_]+@',text),'incomplete nginx profile')
    return text.encode()


def target(root):
    require(os.getenv('COVEX_DEPLOY_TARGET','test')=='test','other deployment target in environment')
    root=absolute(root,owned=True)
    require(root.name==SERVICE and len(root.parts)>=4,'dedicated covex-test directory required')
    return root


def plan(root, config, blob, checksum, revision, *, local=False, sibling=None):
    """Dry run reads pinned inputs only. No target creation, DNS, HTTP or process reload."""
    root=target(root)
    files={'www/'+name:data for name,data in unpack(blob,checksum,revision,local=local).items()}
    files['nginx.conf']=render(config,root,revision,local,sibling)
    files['config.json']=encode(config)
    files['runtime.env']=f'COVEX_TEST_REVISION={revision}\nCOVEX_TEST_SOCKET={config["socket"]}\n'.encode()
    for name in ('manifest.json','policy.local.json','server.py'):
        files['service/'+name]=regular(LAB/name)
    require(decode(files['service/manifest.json'])==BASE,'wrong test service manifest')
    policy=decode(files['service/policy.local.json'])
    require(policy['service']=='local-only' and
            all(policy[k] is False for k in ('signing','proving','broadcast')),
            'unsafe default test policy')
    manifest=dict(host=HOST,archive=checksum,revision=revision,
                  files={name:digest(data) for name,data in files.items()})
    files['inventory.json']=encode(manifest)
    return digest(files['inventory.json']),files


def fsync_dir(path):
    fd=os.open(path,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def atomic(path, data):
    require(not path.is_symlink(),'refusing symbolic file')
    with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as f:
        f.write(data)
        os.fchmod(f.fileno(),0o640)
        f.flush()
        os.fsync(f.fileno())
    os.replace(f.name,path)
    fsync_dir(path.parent)


def initialize(root):
    root=target(root)
    root.mkdir(mode=0o750)
    root.chmod(0o750)
    for name in ('releases','edge','cache','cache/assets'):
        (root/name).mkdir()
        (root/name).chmod(0o750)
    atomic(root/'target.json',encode(dict(host=HOST,root=str(root),schema=1)))
    atomic(root/'status.json',encode(dict(phase='empty',selected=None,prior=None)))
    fsync_dir(root.parent)


@contextmanager
def locked(root):
    root=target(root)
    require(root.is_dir() and root.stat().st_uid==os.geteuid(),'operator must own test target')
    fd=os.open(root,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        for name in ('target.json','status.json','releases','cache','cache/assets'):
            absolute(root/name,owned=True)
        require(regular(root/'target.json')==encode(dict(host=HOST,root=str(root),schema=1)),
                'wrong deployment marker')
        require((root/'releases').is_dir() and (root/'releases').stat().st_dev==root.stat().st_dev,
                'detached release directory')
        require((root/'edge').is_dir() and not (root/'edge').is_symlink(),'invalid edge directory')
        yield root
    finally:
        os.close(fd)


def examine(root, rid):
    require(isinstance(rid,str) and re.fullmatch(SHA,rid),'invalid test release id')
    release=absolute(root/'releases'/rid,owned=True)
    raw=regular(release/'inventory.json')
    require(digest(raw)==rid,'altered release inventory')
    record=decode(raw)
    require(record['host']==HOST and re.fullmatch(REV,record['revision']),'wrong release')
    found={}
    for leaf in release.rglob('*'):
        absolute(leaf,owned=True)
        if leaf.is_dir() or leaf==release/'inventory.json':
            continue
        found[leaf.relative_to(release).as_posix()]=digest(regular(leaf))
    require(found==record['files'],'changed release files')
    return record


def link(root):
    p=root/'current'
    if not p.is_symlink():
        require(not p.exists(),'unsafe current pointer')
        return None
    match=re.fullmatch('releases/('+SHA+')',os.readlink(p))
    require(match,'invalid current destination')
    return match.group(1)


def swap(root,rid):
    old=link(root)
    if rid is None:
        if old is not None:
            (root/'current').unlink()
    else:
        examine(root,rid)
        with tempfile.TemporaryDirectory(dir=root) as work:
            temp=Path(work)/'current'
            temp.symlink_to('releases/'+rid)
            os.replace(temp,root/'current')
    fsync_dir(root)


def state(root):
    value=decode(regular(root/'status.json'))
    require(value.keys()=={'selected','prior','phase'} and
            value['phase'] in ('empty','pending','verified','restoring'),'invalid deployment state')
    for rid in (value['selected'],value['prior']):
        require(rid is None or re.fullmatch(SHA,rid),'invalid release pointer')
    return value


def mark(root, phase, selected, prior):
    updated=dict(phase=phase,selected=selected,prior=prior)
    atomic(root/'status.json',encode(updated))
    return updated


def check_assets(root,files,store=False):
    for name,data in files.items():
        if not name.startswith('www/assets/'):
            continue
        require(ASSET.fullmatch(name[4:]),'unexpected immutable asset path')
        target=absolute(root/'cache'/name[4:],owned=True)
        if target.exists():
            require(digest(regular(target))==digest(data),'immutable asset name reused')
        elif store:
            atomic(target,data)


def activate(root, candidate, approved, expected):
    rid,files=candidate
    require(rid==approved,'unreviewed install plan')
    with locked(root) as root:
        before=state(root)
        require(before['phase'] in ('verified','empty') and before['selected']==expected==link(root),
                'release changed or interrupted switch, check status')
        require(rid!=expected,'release already selected')
        if expected is not None:
            examine(root,expected)
        check_assets(root,files)
        dest=root/'releases'/rid
        if not dest.exists():
            with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
                stage=Path(tmp)
                stage.chmod(0o750)
                for name,data in files.items():
                    path=stage/name
                    require(stage in path.parents and '..' not in path.parts,'unsafe release path')
                    path.parent.mkdir(parents=True,exist_ok=True)
                    for ancestor in path.parents:
                        if ancestor==stage:
                            break
                        ancestor.chmod(0o750)
                    atomic(path,data)
                fsync_dir(stage)
                os.rename(stage,dest)
                fsync_dir(dest.parent)
        examine(root,rid)
        updated=mark(root,'pending',rid,expected)
        swap(root,rid)
        return updated


def restore(root,before):
    """Only restore the actual predecessor. A repeated recovery never toggles to a failed build."""
    if before['phase']=='restoring':
        selected=before['selected']
        old=before['prior']
    else:
        require(before['phase']=='pending' or (before['phase']=='verified' and before['prior']),
                'no predecessor to restore')
        selected=before['prior']
        old=before['selected']
    require(link(root) in (selected,old),'unexpected active release')
    if selected:
        examine(root,selected)
    update=mark(root,'restoring',selected,old)
    swap(root,selected)
    if selected is None:
        return mark(root,'empty',None,None)
    return update


def rollback(root,expected):
    with locked(root) as root:
        previous=state(root)
        require(previous['selected']==expected,'rollback reference changed')
        return restore(root,previous)


def get(config,path,*,host=HOST,extra=None,tls=True,method='GET'):
    """Direct origin request to an operator-selected IP. No DNS, cookies or redirects."""
    ip,port=listener(config['httpsListen' if tls else 'httpListen'])
    # Specify the SNI name separately from the supplied IP.
    context=ssl.create_default_context(cafile=config['caFile']) if tls else None
    request=http.client.HTTPConnection(ip,port,timeout=4)
    try:
        request.connect()
        if tls:
            request.sock=context.wrap_socket(request.sock,server_hostname=host)
        request.request(method,path,headers={'Host':host,**(extra or {})})
        response=request.getresponse()
        data=response.read(MAX_FILE+1)
        require(len(data)<=MAX_FILE,'oversized response')
        return response.status,response.headers,data
    finally:
        request.close()


def verify_diagnostics(body,expected):
    """Reconstruct exactly the supported local-only policy, including reset evidence.

    Compare canonical bytes, since JSON false and numeric zero must stay distinct.
    Never import or execute a candidate's own service code to verify its output.
    """
    rows=body.get('profiles')
    require(type(rows) is list and len(rows)==len(BASE['networks']),'incomplete test profiles')
    profiles=[]
    for row,name in zip(rows,BASE['networks']):
        require(type(row) is dict,'invalid test profile')
        epoch,reset,status=row.get('epoch'),row.get('reset'),row.get('status')
        require(type(epoch) is int and 1<=epoch<2**31,'invalid reset epoch')
        if name=='local':
            require((epoch,reset,status)==(1,'none','ready-locally'),'invalid local state')
        elif reset=='pending':
            require(epoch<2**31-1 and status=='reset-pending','invalid pending reset')
        else:
            require(status in ('setup-required','suspended') and reset==('none' if epoch==1 else 'completed'),
                    'invalid network state')
        reason=REASONS.get(status,REASONS.get(reset,REASONS[name]))
        profiles.append(dict(id=name,mode='local' if name=='local' else 'unconfigured',instance=None,
                             epoch=epoch,reset=reset,status=status,reason=reason,node=False,wallet=False,
                             signing=False,broadcast=False,proving=False,settlement=False))
    wanted=dict(expected,profiles=profiles,
                controls=dict(service='local-only',signing=False,broadcast=False,proving=False),
                sources=['scripts/test-lab-service/manifest.json','scripts/test-lab-service/README.md'])
    require(encode(body)==encode(wanted),'incompatible test diagnostic profile')


def health(root,rid):
    record=examine(root,rid)
    release=root/'releases'/rid
    config=decode(regular(release/'config.json'))
    config_id=re.search(r'X-Covex-Test-Config "([a-f0-9]{64})" always;',
                        regular(release/'nginx.conf').decode())
    require(config_id,'missing reviewed configuration identity')
    expected=dict(BASE,revision=record['revision'],ok=True)
    results={}
    for path in (*PAGES,*API_ROUTES,'/release.json','/manifest.webmanifest','/robots.txt','/covex-test.svg',
                 '/preview.html','/assets/absent.js','/api/unsupported','/api/ws','/sw.js'):
        status,headers,data=get(config,path)
        want=403 if path=='/preview.html' else 404 if path in (
            '/assets/absent.js','/api/unsupported','/api/ws','/sw.js') else 200
        require(status==want and headers.get('X-Covex-Test-Revision')==record['revision'] and
                headers.get('X-Covex-Test-Config')==config_id.group(1) and
                headers.get('X-Robots-Tag')=='noindex, nofollow' and
                headers.get('Cache-Control')=='no-store' and not headers.get('Set-Cookie') and
                headers.get('Referrer-Policy')=='no-referrer' and
                headers.get('Cross-Origin-Opener-Policy')==('same-origin-allow-popups' if path in PAGES else 'same-origin') and
                headers.get('Content-Security-Policy'),'origin policy or status mismatch at '+path)
        if path in (*API_ROUTES,'/release.json','/manifest.webmanifest'):
            mime='application/manifest+json' if path=='/manifest.webmanifest' else 'application/json'
            require(headers.get_content_type()==mime and len(data)<=8192,'wrong browser profile format')
        if path in API_ROUTES:
            body=decode(data)
            if path=='/api/status':
                verify_diagnostics(body,expected)
            else:
                require(encode(body)==encode(expected),'wrong API identity')
        elif status==200:
            name='index.html' if path in PAGES else path[1:]
            require(digest(data)==record['files']['www/'+name],'wrong static document at '+path)
        results[path]=status
    # Compare every hashed asset and the opaque preview with the installed archive.
    for name,pin in record['files'].items():
        if not name.startswith('www/assets/') and name!='www/preview.html':
            continue
        preview=name=='www/preview.html'
        code,headers,data=get(config,'/'+name[4:],extra={'Sec-Fetch-Dest':'iframe'} if preview else {})
        require(code==200 and digest(data)==pin and headers.get('X-Robots-Tag')=='noindex, nofollow',
                'wrong or missing asset')
        if preview:
            require('sandbox allow-scripts;' in headers.get('Content-Security-Policy','') and
                    headers.get('Cache-Control')=='no-store','preview isolation mismatch')
        else:
            require('immutable' in headers.get('Cache-Control',''),'expected immutable asset')
    return results


def confirm(root,expected):
    with locked(root) as root:
        before=state(root)
        require(expected and before['selected']==expected==link(root),'unmatched release')
        try:
            checks=health(root,expected)
            release=root/'releases'/expected
            files={path.relative_to(release).as_posix():regular(path)
                   for path in (release/'www/assets').iterdir()}
            check_assets(root,files,store=True)
        except Exception:
            if before['phase']=='pending':
                restore(root,before)
            raise
        prior=None if before['phase']=='restoring' else before['prior']
        return dict(mark(root,'verified',expected,prior),checks=checks)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--target',choices=['test'],required=True)
    ops=parser.add_subparsers(dest='operation',required=True)
    for name in ('package','init','dry-run','activate','confirm','rollback','status'):
        sub=ops.add_parser(name)
        if name=='package':
            sub.add_argument('--dist',required=True,type=Path)
        else:
            sub.add_argument('--root',required=True)
        if name in ('activate','dry-run','package'):
            sub.add_argument('--revision',required=True)
            sub.add_argument('--archive',required=True)
        if name in ('activate','dry-run'):
            sub.add_argument('--profile',required=True)
            sub.add_argument('--sha256',required=True)
        if name=='activate':
            sub.add_argument('--approved-id',required=True)
        if name in ('activate','confirm','rollback'):
            sub.add_argument('--expect-current',required=True)
    args=parser.parse_args()
    require(os.getenv('COVEX_DEPLOY_TARGET','test')=='test','other deployment target in environment')
    if args.operation=='package':
        blob=pack(args.dist)
        pin=digest(blob)
        files=unpack(blob,pin,args.revision)
        out=absolute(args.archive,owned=True)
        require(out.name.startswith('covex-test-') and out.name.endswith('.tar.gz'),'test archive name required')
        with out.open('xb') as f:
            f.write(blob)
        return dict(sha256=pin,revision=args.revision,files=len(files))
    if args.operation=='init':
        initialize(args.root)
        return dict(phase='empty',target=HOST)
    if args.operation=='status':
        with locked(args.root) as root:
            return dict(state(root),active=link(root))
    current=getattr(args,'expect_current','none')
    if current=='none':
        current=None
    if args.operation=='rollback':
        return rollback(args.root,current)
    if args.operation=='confirm':
        return confirm(args.root,current)
    config=decode(regular(absolute(args.profile,owned=True),16384))
    blob=regular(absolute(args.archive),MAX_TOTAL+(2<<20))
    candidate=plan(args.root,config,blob,args.sha256,args.revision)
    if args.operation=='dry-run':
        return dict(phase='dry-run',target=HOST,id=candidate[0],revision=args.revision,
                    archive=args.sha256,files=len(candidate[1]))
    verify_certificate(config)
    return activate(args.root,candidate,args.approved_id,current)
