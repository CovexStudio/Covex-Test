#!/usr/bin/env python3
"""Independent test deployment checks. Requires an isolated Linux loopback namespace."""
from pathlib import Path
from io import BytesIO
import os
import ssl
import subprocess
import sys
import tarfile
import time
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'deploy/test'))
import host
import local


def fixture(base,revision):
    dist=base/('dist-'+revision)
    dist.mkdir()
    (dist/'assets').mkdir()
    files={
        'index.html': b'<!doctype html><meta name="robots" content="noindex,nofollow">'
                      b'<meta name="covex-build" content="release">'
                      b'<link rel="manifest" href="/manifest.webmanifest">'
                      b'<script type="module" src="/assets/main-G8oRL123.js"></script>',
        'assets/main-G8oRL123.js': b'const product = "Covex Test";',
        'robots.txt': b'User-agent: *\nAllow: /\n',
        'covex-test.svg': b'<svg xmlns="http://www.w3.org/2000/svg"></svg>',
        'preview.html': b'<html><body>Isolated preview fixture</body></html>',
        'release.json': host.encode(dict(host.BASE,ok=True,revision=revision)),
        'manifest.webmanifest':host.encode(dict(name='Covex Test',short_name='Covex Test',id='/covex-test',
                           start_url='/',scope='/',display='standalone',theme_color='#0c111a',background_color='#07090c',
                           icons=[dict(src='/covex-test.svg',sizes='any',type='image/svg+xml',purpose='any')]))
    }
    for key,data in files.items():
        (dist/key).write_bytes(data)
    return dist


class HostChecks(unittest.TestCase):
    def setUp(self):
        scope=local.namespace()
        self.root,self.config=scope.__enter__()
        self.addCleanup(scope.__exit__,None,None,None)
        self.revision='a1'*20
        self.dist=fixture(self.root.parent,self.revision)
        self.blob=host.pack(self.dist)
        self.pin=host.digest(self.blob)
        self.sibling=self.root.parent/'sibling'
        self.sibling.mkdir()
        (self.sibling/'index.html').write_bytes(b'Independent sibling control')

    def plan(self,rev=None):
        rev=rev or self.revision
        blob=self.blob
        if rev!=self.revision:
            dist=fixture(self.root.parent,rev)
            entry=dist/'index.html'
            entry.write_bytes(entry.read_bytes().replace(b'G8oRL123',b'Q4Nke987'))
            (dist/'assets/main-G8oRL123.js').rename(dist/'assets/main-Q4Nke987.js')
            blob=host.pack(dist)
        return host.plan(self.root,self.config,blob,host.digest(blob),rev,local=True,sibling=self.sibling)

    def test_test_wallet_is_an_exact_js_origin_literal(self):
        js=self.dist/'assets/main-G8oRL123.js'
        origin=b'https://test-wallet.covex.studio'
        for mark in (b'"',b"'",b'`'):
            js.write_bytes(b'const endpoint='+mark+origin+mark+b';')
            self.plan_for_asset(js)
        for bad in (origin,b'https://wallet.covex.studio',b'https://extra.test-wallet.covex.studio',
                    origin+b'.example',origin+b':8443',origin+b'/other',origin+b'?extra',
                    origin+b'#fragment',b'http://test-wallet.covex.studio'):
            js.write_bytes(b'let x='+bad+b';' if bad==origin else b'let x="'+bad+b'";')
            with self.subTest(bad=bad),self.assertRaisesRegex(ValueError,'forbidden production'):
                self.plan_for_asset(js)
        for bad in (b'"'+origin+b"'",b'tag`'+origin+b'`',b'"'+origin+b'";let y="wallet.covex.studio"'):
            js.write_bytes(bad)
            with self.subTest(bad=bad),self.assertRaisesRegex(ValueError,'forbidden production'):
                self.plan_for_asset(js)

    def plan_for_asset(self,js):
        self.assertTrue(js.is_file())
        blob=host.pack(self.dist)
        return host.plan(self.root,self.config,blob,host.digest(blob),self.revision,local=True,sibling=self.sibling)

    def test_cli_dry_run_and_local_handshake(self):
        private=self.root.parent
        bundle=private/'covex-test-check.tar.gz'
        config=private/'origin.json'
        config.write_bytes(host.encode(self.config))
        config.chmod(0o600)
        command=[sys.executable,'-IB',Path(__file__).with_name('test-host-deploy.py'),'--target','test']
        app=['--revision',self.revision,'--archive',bundle]
        package=host.decode(subprocess.check_output([*command,'package','--dist',self.dist,*app],timeout=10))
        self.assertEqual(package['sha256'],self.pin)
        opts=['--profile',config,'--root',self.root,'--sha256',self.pin,*app]
        before=sorted(self.root.rglob('*'))
        dry=host.decode(subprocess.check_output([*command,'dry-run',*opts],timeout=10))
        self.assertEqual(dry['phase'],'dry-run')
        self.assertEqual(dry['revision'],self.revision)
        self.assertEqual(dry['target'],host.HOST)
        self.assertEqual(sorted(self.root.rglob('*')),before)
        self.assertEqual(host.state(self.root)['phase'],'empty')
        # A certificate with a second sibling SAN is allowed in the browser
        # fixture only. The operator path refuses this credential.
        with self.assertRaisesRegex(ValueError,'dedicated'):
            host.verify_certificate(self.config)
        result=subprocess.run([*command,'activate',*opts,'--approved-id',dry['id'],
                               '--expect-current','none'],capture_output=True,timeout=10)
        self.assertNotEqual(result.returncode,0)
        self.assertIsNone(host.link(self.root))
        ready=private/'ready.json'
        runner=[sys.executable,'-IB',Path(__file__).with_name('test-host-local.py'),
                '--dist',self.dist,'--production-dist',self.sibling,'--revision',self.revision,'--ready',ready]
        child=subprocess.Popen(runner,stdout=subprocess.DEVNULL)
        try:
            limit=time.monotonic()+12
            while not ready.exists():
                self.assertIsNone(child.poll())
                self.assertLess(time.monotonic(),limit)
                time.sleep(.05)
            info=host.decode(host.regular(ready))
            self.assertEqual(info['revision'],self.revision)
            self.assertEqual(info['ip'],'127.0.0.1')
            actual=dict(httpsListen='127.0.0.1:'+str(info['httpsPort']),caFile=info['caFile'])
            self.assertEqual(host.get(actual,'/api/identity')[0],200)
            self.assertEqual(host.get(actual,'/',host='covex.studio')[2],b'Independent sibling control')
        finally:
            local.stop(child)
        self.assertEqual(child.returncode,0)
        self.assertFalse(ready.exists())
        self.assertFalse(Path(info['caFile']).exists())

    def test_rehearsal_build_requires_local_namespace(self):
        index=self.dist/'index.html'
        original=index.read_bytes()
        marker=b'<meta name="covex-build" content="release">'
        for value in (b'',marker*2,marker.replace(b'release',b'rehearsal')):
            index.write_bytes(original.replace(marker,value))
            blob=host.pack(self.dist)
            with self.assertRaisesRegex(ValueError,'release build'):
                host.unpack(blob,host.digest(blob),self.revision)
        with self.assertRaisesRegex(ValueError,'release build'):
            host.plan(self.root,self.config,blob,host.digest(blob),self.revision)
        plan=host.plan(self.root,self.config,blob,host.digest(blob),self.revision,local=True)
        self.assertIn(b'rehearsal',plan[1]['www/index.html'])

    def test_browser_installation_contract(self):
        source=host.unpack(self.blob,self.pin,self.revision)
        manifest=host.decode(source['manifest.webmanifest'])
        for fields in [dict(theme_color='#ffffff'), dict(start_url='/redirect'),dict(unexpected=True),
                       dict(icons=[dict(src='/covex-test.svg')]),dict(share_target={})]:
            with self.subTest(fields=fields),self.assertRaises(ValueError):
                host.validate({**source,'manifest.webmanifest':host.encode({**manifest,**fields})},self.revision)

    def test_browser_status_contract(self):
        plan=self.plan()
        host.activate(self.root,plan,plan[0],None)
        with local.serving(self.root,self.config):
            cached={}
            actual=host.get
            def cache(config,path,**options):
                key=(path,host.encode(options)) if options else path
                if key not in cached:
                    cached[key]=actual(config,path,**options)
                return cached[key]
            with patch.object(host,'get',side_effect=cache):
                host.health(self.root,plan[0])
                code,headers,raw=cached['/api/status']
                status=host.decode(raw)
                for fields in [dict(profiles=[]),dict(sources=[]),dict(unexpected=True),
                               dict(controls={**status['controls'],'signing':0})]:
                    cached['/api/status']=(code,headers,host.encode({**status,**fields}))
                    with self.subTest(fields=fields),self.assertRaises(ValueError):
                        host.health(self.root,plan[0])
                for changes in [dict(node=True),dict(epoch=0),dict(epoch=True),dict(epoch=2),
                                dict(reason='Unknown'),dict(reset='pending'),dict(id='testnet'),
                                dict(mode='local'),dict(wallet=True),dict(instance='unknown')]:
                    candidate=host.decode(raw)
                    candidate['profiles'][2].update(changes)
                    cached['/api/status']=(code,headers,host.encode(candidate))
                    with self.subTest(changes=changes),self.assertRaises(ValueError):
                        host.health(self.root,plan[0])
                # Individual suspensions and announced or completed resets are
                # valid diagnostics in an otherwise local-only installation.
                for changes in [
                    dict(status='suspended',reason='This test service is paused. Local editing and export remain available.'),
                    dict(status='reset-pending',reset='pending',
                         reason='This network may lose data. Export editable work and reconcile prior activity separately.'),
                    dict(status='setup-required',epoch=2,reset='completed',
                         reason='Keep earlier records for reference only. Verify the new instance before reconnecting.')]:
                    candidate=host.decode(raw)
                    candidate['profiles'][2].update(changes)
                    cached['/api/status']=(code,headers,host.encode(candidate))
                    host.health(self.root,plan[0])

    def test_all_network_operations_are_absent_on_the_edge(self):
        plan=self.plan()
        host.activate(self.root,plan,plan[0],None)
        with local.serving(self.root,self.config):
            for operation in ('node-read','wallet-review','sign-test','broadcast-test','claim-test',
                              'recover-test','asset-transfer','pay-test','link-test','guest-replay',
                              'proof-check','settlement-review'):
                path='/api/'+operation
                with self.subTest(operation=operation):
                    code,headers,data=host.get(self.config,path)
                    self.assertEqual(code,404)
                    self.assertEqual(headers.get_content_type(),'application/json')
                    self.assertEqual(host.decode(data),dict(ok=False,error='unsupported_test_operation'))
                    self.assertEqual(host.get(self.config,path,method='POST')[0],405)
            self.assertEqual(host.get(self.config,'/api/identity')[0],200)

    def test_https_isolation_and_atomic_recovery(self):
        root,cfg=self.root,self.config
        first=self.plan()
        self.assertEqual(host.state(root)['phase'],'empty')
        self.assertIsNone(host.link(root))
        host.activate(root,first,first[0],None)
        with local.serving(root,cfg):
            result=host.confirm(root,first[0])
            self.assertEqual(result['phase'],'verified')
            self.assertEqual(len(result['checks']),22)
            print('Observed HTTPS routes and statuses',result['checks'])
            code,headers,_=host.get(cfg,'/api/health')
            self.assertEqual(code,200)
            for name in ('X-Robots-Tag','Referrer-Policy','X-Content-Type-Options','Cache-Control'):
                self.assertEqual(len(headers.get_all(name)),1)
            self.assertEqual(host.get(cfg,'/api/health',method='POST')[0],405)
            self.assertEqual(host.get(cfg,'/api/health?wrong=1')[0],400)
            self.assertEqual(host.get(cfg,'/api/health',extra={'Sec-Fetch-Site':'same-site'})[0],403)
            for name,value in [('Origin','https://covex.studio'),('Origin','null'),
                               ('Cookie','synthetic=private'),('Authorization','invalid'),
                               ('Upgrade','websocket')]:
                code,headers,_=host.get(cfg,'/api/identity',extra={name:value})
                self.assertEqual(code,403)
                self.assertEqual(headers['X-Robots-Tag'],'noindex, nofollow')
                self.assertIsNone(headers.get('Access-Control-Allow-Origin'))
            self.assertEqual(host.get(cfg,'/api/%68ealth')[0],400)
            self.assertEqual(host.get(cfg,'/api//status')[0],400)
            self.assertEqual(host.get(cfg,'/api/../index.html')[0],400)
            self.assertEqual(host.get(cfg,'/api/health',extra={'Origin':host.ORIGIN})[0],200)
            self.assertEqual(host.get(cfg,'/api/health',extra={'Origin':host.ORIGIN+':'+
                             str(host.listener(cfg['httpsListen'])[1])})[0],200)
            self.assertEqual(host.get(cfg,'/api/new')[1].get_content_type(),'application/json')
            self.assertEqual(host.get(cfg,'/not-a-route')[0],404)
            self.assertEqual(host.get(cfg,'/service/server.py')[0],404)
            self.assertEqual(host.get(cfg,'/',extra={'Host':'unrecognized.invalid'})[0],421)
            self.assertEqual(host.get(cfg,'/',extra={'Host':'covex.studio'})[0],421)
            self.assertEqual(host.get(cfg,'/',host='covex.studio')[2],b'Independent sibling control')
            self.assertEqual(host.get(cfg,'/api/health',host='covex.studio')[0],503)
            with self.assertRaises(ssl.SSLError):
                host.get(cfg,'/',host='unrecognized.invalid')
            port=host.listener(cfg['httpsListen'])[1]
            status,headers,_=host.get(cfg,'/build?privateMarker=1',tls=False)
            self.assertEqual(status,308)
            self.assertEqual(headers['Location'],host.ORIGIN+f':{port}/build')
            self.assertNotIn(b'privateMarker',(root/'edge/access.log').read_bytes())
            self.assertIn("connect-src 'none'",host.get(cfg,'/preview.html',
                          extra={'Sec-Fetch-Dest':'iframe'})[1]['Content-Security-Policy'])
            second=self.plan('b2'*20)
            host.activate(root,second,second[0],first[0])
            # Disk switched, edge is intentionally still on the previous configuration.
            with self.assertRaisesRegex(ValueError,'origin policy'):
                host.confirm(root,second[0])
            self.assertEqual(host.link(root),first[0])
            self.assertEqual(host.state(root)['phase'],'restoring')
            self.assertEqual(host.confirm(root,first[0])['phase'],'verified')
        host.activate(root,second,second[0],first[0])
        with local.serving(root,cfg,service=False):
            status,headers,data=host.get(cfg,'/api/health')
            self.assertEqual(status,503)
            self.assertEqual(headers.get_content_type(),'application/json')
            self.assertIs(host.decode(data)['ok'],False)
            self.assertEqual(host.get(cfg,'/studio')[0],200)
            with self.assertRaisesRegex(ValueError,'origin policy'):
                host.confirm(root,second[0])
        self.assertEqual(host.link(root),first[0])
        with local.serving(root,cfg):
            host.confirm(root,first[0])
        host.activate(root,second,second[0],first[0])
        with local.serving(root,cfg):
            host.confirm(root,second[0])
            old=host.get(cfg,'/assets/main-G8oRL123.js')
            self.assertEqual(old[0],200)
            self.assertEqual(old[2],(self.dist/'assets/main-G8oRL123.js').read_bytes())
            with self.assertRaisesRegex(ValueError,'immutable'):
                host.check_assets(root,{'www/assets/main-G8oRL123.js':b'Changed bytes'})
        self.assertEqual(host.rollback(root,second[0])['phase'],'restoring')
        with local.serving(root,cfg):
            final=host.confirm(root,first[0])
            self.assertEqual(final['phase'],'verified')
            self.assertIsNone(final['prior'])
            self.assertEqual(host.get(cfg,'/',host='covex.studio')[2],b'Independent sibling control')

    def test_target_guards(self):
        root=self.root
        for wrong in ('covex','covex-staging','covex-releases','covex-staging-releases'):
            guard=root.parent/wrong
            guard.mkdir()
            with self.assertRaises(ValueError):
                host.initialize(guard/host.SERVICE)
            self.assertEqual(list(guard.iterdir()),[])
        with patch.dict(os.environ,{'COVEX_DEPLOY_TARGET':'production'}),self.assertRaises(ValueError):
            self.plan()
        with self.assertRaises(ValueError):
            host.initialize(str(root.parent)+'/sibling/../covex-test')
        for bad in [dict(host='covex.studio'),dict(socket='/other/socket'),dict(socket='/tmp/../covex-test/service.sock'),
                    dict(httpsListen='0.0.0.0:443'),dict(httpListen='127.0.0.1:99;'),dict(certificateKey='/etc/nginx/key')]:
            with self.subTest(bad=bad),self.assertRaises(ValueError):
                host.configuration(dict(self.config,**bad),root)
        candidate=self.plan()
        with self.assertRaises(ValueError):
            host.activate(root,candidate,'00'*32,None)
        with self.assertRaises(ValueError):
            host.activate(root,candidate,candidate[0],'00'*32)
        self.assertIsNone(host.link(root))
        (root/'current').symlink_to(self.sibling)
        with self.assertRaises(ValueError):
            host.activate(root,candidate,candidate[0],None)
        self.assertEqual((self.sibling/'index.html').read_bytes(),b'Independent sibling control')

    def test_wrong_profile_untrusted_files_and_wrong_revision(self):
        self.assertEqual(self.blob,host.pack(self.dist))
        original=host.unpack(self.blob,self.pin,self.revision)
        for pin,rev in [('00'*32,self.revision),(self.pin,'ab'*20),(self.pin,'short')]:
            with self.assertRaises(ValueError):
                host.unpack(self.blob,pin,rev)
        for changes in [dict(origin='https://covex.studio'),dict(enabledNetworks=['testnet-10']),
                        dict(defaultNetwork='mainnet'),dict(service='covex'),dict(ok=1),
                        dict(schema='unknown'),dict(extra='ignored')]:
            altered=host.decode(original['release.json'])
            altered.update(changes)
            with self.subTest(changes=changes),self.assertRaises(ValueError):
                host.validate({**original,'release.json':host.encode(altered)},self.revision)
        for name,value in [('sw.js',b'unsafe'),('assets/x-12345678.map',b'unwanted'),
                           ('index.html',b'<script>inline()</script>'),('robots.txt',b'User-agent: *\nDisallow: /'),
                           ('assets/x-12345678.js',b'const standalone="covex.offline.inventory.v1"'),
                           ('assets/x-12345678.js',b'fetch("https://api.covex.studio")')]:
            with self.subTest(name=name),self.assertRaises(ValueError):
                host.validate({**original,name:value},self.revision)
        for path,kind in [('../index.html',tarfile.REGTYPE),('/index.html',tarfile.REGTYPE),
                          ('index.html',tarfile.SYMTYPE),('index.html',tarfile.LNKTYPE),
                          ('index.html',tarfile.REGTYPE)]:
            out=BytesIO()
            with tarfile.open(fileobj=out,mode='w:gz') as archive:
                for key,body in original.items():
                    info=tarfile.TarInfo(key)
                    info.size=len(body)
                    archive.addfile(info,BytesIO(body))
                extra=tarfile.TarInfo(path)
                extra.type=kind
                extra.size=1
                archive.addfile(extra,BytesIO(b'x'))
            blob=out.getvalue()
            with self.subTest(path=path,kind=kind),self.assertRaises(ValueError):
                host.unpack(blob,host.digest(blob),self.revision)

    def test_interruption_and_corrupt_candidate(self):
        root=self.root
        candidate=self.plan()
        with patch.object(host,'swap',side_effect=InterruptedError()),self.assertRaises(InterruptedError):
            host.activate(root,candidate,candidate[0],None)
        self.assertEqual(host.state(root)['phase'],'pending')
        self.assertIsNone(host.link(root))
        self.assertEqual(host.rollback(root,candidate[0])['phase'],'empty')
        release=root/'releases'/candidate[0]
        (release/'www/release.json').write_bytes(b'{}')
        with self.assertRaisesRegex(ValueError,'changed release'):
            host.activate(root,candidate,candidate[0],None)
        self.assertIsNone(host.link(root))


if __name__=='__main__':
    host.local_only()
    unittest.main(verbosity=2)
