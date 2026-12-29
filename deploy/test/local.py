"""Disposable browser/edge harness. Never start this outside a loopback-only namespace."""
from contextlib import contextmanager, ExitStack
from pathlib import Path
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time

import host


@contextmanager
def namespace():
    host.local_only()
    with tempfile.TemporaryDirectory(prefix='cvx-test-',dir='/tmp') as tmp:
        base=Path(tmp)
        # Unique listeners assigned by the kernel for this isolated rehearsal.
        with socket.socket() as plain, socket.socket() as tls:
            plain.bind(('127.0.0.1',0))
            tls.bind(('127.0.0.1',0))
            http_port=plain.getsockname()[1]
            https_port=tls.getsockname()[1]
        tls_dir=base/host.HOST
        tls_dir.mkdir(mode=0o700)
        key=tls_dir/'key.pem'
        chain=tls_dir/'cert.pem'
        ca=tls_dir/'local-ca.pem'
        subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-days','1',
                        '-subj','/CN='+host.HOST,'-addext','subjectAltName=DNS:'+host.HOST+',DNS:covex.studio',
                        '-keyout',key,'-out',chain],check=True,timeout=12,
                       stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        key.chmod(0o600)
        shutil.copyfile(chain,ca)
        run=base/'run'/host.SERVICE
        run.mkdir(mode=0o700,parents=True)
        config=dict(host=host.HOST,httpListen=f'127.0.0.1:{http_port}',httpsListen=f'127.0.0.1:{https_port}',
                    certificate=str(chain),certificateKey=str(key),caFile=str(ca),socket=str(run/'service.sock'))
        root=base/host.SERVICE
        host.initialize(root)
        yield root,config


def stop(child):
    if child.poll() is None:
        child.terminate()
        try:
            child.wait(timeout=4)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait(timeout=3)


@contextmanager
def serving(root,config,*,service=True):
    host.local_only()
    selection=host.link(root)
    revision=host.examine(root,selection)['revision']
    release=root/'releases'/selection
    conf=release/'nginx.conf'
    binary=shutil.which('nginx') or '/usr/sbin/nginx'
    command=[binary,'-p',str(root/'edge')+'/', '-c',str(conf)]
    if os.geteuid()==0:
        # unshare -Urn maps a single ordinary user to uid 0. No second
        # worker uid can be created or chowned in that private namespace.
        ids=Path('/proc/self/uid_map').read_text().split()
        host.require(len(ids)==3 and ids[0]=='0' and ids[1]!='0' and ids[2]=='1',
                     'do not run the local edge as a privileged user')
        command.extend(['-g','master_process off; user root;'])
    subprocess.run([*command,'-t'],timeout=8,check=True)
    with ExitStack() as children:
        processes=[]
        if service:
            args=[sys.executable,'-IB',release/'service/server.py','serve',
                  '--revision',revision,'--policy',release/'service/policy.local.json',
                  '--socket',config['socket']]
            child=subprocess.Popen(args,cwd=root)
            children.callback(stop,child)
            processes.append(child)
        edge=subprocess.Popen(command,cwd=root)
        children.callback(stop,edge)
        processes.append(edge)
        deadline=time.monotonic()+8
        while True:
            host.require(all(p.poll() is None for p in processes),'test process stopped during startup')
            if not service or Path(config['socket']).is_socket():
                try:
                    code,_,data=host.get(config,'/release.json')
                    if code==200 and host.decode(data)['revision']==revision:
                        break
                except ConnectionRefusedError:
                    pass
            host.require(time.monotonic()<deadline,'test service startup timed out')
            time.sleep(.05)
        yield processes


def run(args):
    with namespace() as (root,config):
        blob=host.pack(args.dist)
        plan=host.plan(root,config,blob,host.digest(blob),args.revision,
                       local=True,sibling=args.production_dist)
        host.activate(root,plan,plan[0],None)
        with serving(root,config) as processes:
            host.confirm(root,plan[0])
            info=dict(ip='127.0.0.1',httpPort=host.listener(config['httpListen'])[1],
                      httpsPort=host.listener(config['httpsListen'])[1],
                      revision=args.revision,caFile=config['caFile'])
            ready=host.absolute(args.ready,owned=True)
            host.require(ready.parent.stat().st_uid==os.geteuid()
                         and not ready.parent.stat().st_mode & 0o077,'private readiness directory required')
            ending=False
            published=False

            def end(*_):
                nonlocal ending
                ending=True

            previous=signal.signal(signal.SIGTERM,end)
            try:
                with tempfile.NamedTemporaryFile(dir=ready.parent,delete=False) as f:
                    f.write(host.encode(info))
                try:
                    os.link(f.name,ready)
                    published=True
                finally:
                    Path(f.name).unlink()
                print(host.encode(info).decode(),flush=True)
                while not ending:
                    host.require(all(p.poll() is None for p in processes),'local test process stopped')
                    time.sleep(.25)
            finally:
                signal.signal(signal.SIGTERM,previous)
                if published and ready.exists() and host.regular(ready)==host.encode(info):
                    ready.unlink()
