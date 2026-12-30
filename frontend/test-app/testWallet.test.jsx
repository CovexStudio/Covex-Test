import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORIGIN } from './environment.js'
import { createTestWalletSession, supportsTestAddress } from './testWallet.js'
import TestWalletAccess from './TestWalletAccess.jsx'
import { forbiddenContent } from './vite.config.js'
import { Diagnostics } from './WorkspaceViews.jsx'

const status = JSON.parse(readFileSync(new URL('../../scripts/test-lab-service/fixtures/status.local.json', import.meta.url)))
const networkId = 'testnet-14'
const walletOrigin = 'https://test-wallet.covex.studio'
const nonce = '23'.repeat(16)
const unused = () => { throw Error('Unexpected request') }
const current = () => ({ status: structuredClone(status), service: 'ready', revision: status.revision, checkedAt: Math.floor(Date.now()/1000) })
const account = (id = networkId) => ({
  schema:'covex.test-wallet.session.v1', networkId:id, address:'kaspatest:' + 'q'.repeat(61),
  accountEpoch:2, instanceId:id + ':2', access:'address-only',
})
const caps = () => ({ schema:'covex.test-wallet.v1', activeNetwork:null, networks:['testnet-10','testnet-14'],
  methods:['connect','getSession','disconnect'], canSign:false, canBroadcast:false })
function setup(id = networkId) {
  const handlers = new Map()
  const provider = {
    connect: vi.fn(async () => account(id)), disconnect:vi.fn(async () => true), getSession:vi.fn(unused),
    getCapabilities:vi.fn(caps), on:vi.fn((key, listener) => {
      expect(key).toBe('change')
      handlers.set(key, listener)
      return () => handlers.delete(key)
    }),
  }
  const popup = { closed:false, postMessage:vi.fn(), close:vi.fn(() => { popup.closed = true }) }
  const readProvider=vi.fn(() => provider)
  const win = {
    location:new URL(ORIGIN + '/'), navigator:{userActivation:{isActive:true}}, isSecureContext:true,
    open:vi.fn(() => popup), crypto:{getRandomValues: b => b.fill(35)},
    addEventListener:(type,fn) => handlers.set(type,fn),
    removeEventListener:(type,fn) => {if(handlers.get(type) === fn)handlers.delete(type)},
  }
  Object.defineProperty(win,'covexTestWallet',{ get:readProvider })
  for(const name of ['covexWallet','kasware','kaspa','localStorage','sessionStorage']) Object.defineProperty(win,name,{get:unused})
  win.top=win
  const send = (data, origin = walletOrigin, source = popup) => handlers.get('message')?.({data, origin, source})
  const ready = {schema:'covex.test-wallet.ready.v1',nonce,networkId:id}
  const reply = (session = account(id)) => ({...ready, schema:'covex.test-wallet.reply.v1',session})
  const access = createTestWalletSession(id)
  const request = (method,env=current()) => access.request(win,method,env)
  return {access,request,win,readProvider,provider,handlers,popup,ready,reply,send,read:access.snapshot}
}

beforeEach(()=>{
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-02T00:00:00Z'))
  vi.stubGlobal('fetch',unused)
})
afterEach(()=>{ vi.useRealTimers(); vi.unstubAllGlobals() })

describe('Explicit test address access',()=>{
  it('renders only the two supported test targets and never inspects a provider while rendering',()=>{
    for(const id of ['local','simnet','mainnet','testnet-14','testnet-10']){
      const {win,readProvider}=setup(id)
      vi.stubGlobal('window',win)
      const html=renderToStaticMarkup(<TestWalletAccess network={id} environment={current()} onSharing={unused}/>)
      expect(html.includes('>Connect<')).toBe(supportsTestAddress(id))
      if(!['testnet-10','testnet-14'].includes(id))expect(html).toBe('')
      expect(readProvider).not.toHaveBeenCalled()
      expect(win.open).not.toHaveBeenCalled()
    }
  })
  it('does not open a wallet outside a verified top-level page or without a deliberate choice',()=>{
    for(const change of [
      h=>{h.win.top={}}, h=>{h.win.location=new URL('https://example.test/')},
      h=>{h.win.navigator.userActivation.isActive=false},h=>{h.win.navigator.serviceWorker={controller:{}}},
      h=>{h.win.isSecureContext=false},
    ]){
      const h=setup()
      change(h)
      h.request('hosted')
      h.request('extension')
      expect(h.readProvider).not.toHaveBeenCalled()
      expect(h.win.open).not.toHaveBeenCalled()
      expect(h.read().status).toBe('idle')
    }
    const h=setup()
    h.request('unknown')
    expect(h.readProvider).not.toHaveBeenCalled()
    expect(h.win.open).not.toHaveBeenCalled()
  })
  it('blocks stale, paused, reset or mismatched status before provider discovery',()=>{
    const pending=current()
    Object.assign(pending.status.profiles[2],{reset:'pending',status:'reset-pending',
      reason:'This network may lose data. Export editable work and reconcile prior activity separately.'})
    for(const env of [pending, ...['mismatch','offline','stale','suspended','checking'].map(service=>({...current(),service})),
      {...current(),checkedAt:current().checkedAt-61},{...current(),checkedAt:current().checkedAt+1},
      {...current(),revision:'ab'.repeat(20)}, {...current(),status:{...status,profiles:[]}}]){
      const h=setup()
      h.request('extension',env)
      h.request('hosted',env)
      expect(h.readProvider).not.toHaveBeenCalled()
      expect(h.win.open).not.toHaveBeenCalled()
      expect(h.read().message).toBeTruthy()
    }
    for(const id of ['local','mainnet','simnet']){
      const h=setup(id)
      h.request('extension')
      h.request('hosted')
      expect(h.win.open).not.toHaveBeenCalled()
      expect(h.readProvider).not.toHaveBeenCalled()
    }
  })
  it.each(['testnet-10','testnet-14'])('shares one public address through the requested extension on %s',async id=>{
    const h=setup(id)
    h.request('extension')
    h.request('hosted')
    await vi.advanceTimersByTimeAsync(0)
    expect(h.provider.connect).toHaveBeenCalledExactlyOnceWith({networkId:id})
    expect(h.provider.getSession).not.toHaveBeenCalled()
    expect(h.win.open).not.toHaveBeenCalled()
    expect(h.read()).toMatchObject({status:'shared',method:'extension',address:account(id).address})
    h.handlers.get('change')(account(id))
    expect(h.read().status).toBe('shared')
    h.handlers.get('change')(null)
    expect(h.read().address).toBeUndefined()
    expect(h.handlers.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })
  it('never requests a connection from wallets outside the reviewed read-only contract',()=>{
    for(const replacement of [null, {canSign:true},{canBroadcast:true},{activeNetwork:'mainnet'},
      {networks:['testnet-14','mainnet']},{methods:['connect','disconnect','getSession','sign']}]){
      const h=setup()
      h.provider.getCapabilities.mockReturnValue(replacement && {...caps(),...replacement})
      h.request('extension')
      expect(h.provider.connect).not.toHaveBeenCalled()
      expect(h.win.open).not.toHaveBeenCalled()
      expect(h.read().status).toBe('idle')
    }
  })
  it('revokes changed or late extension results without keeping an address, leaking errors or retrying',async()=>{
    for(const value of [null,0,account('testnet-10'), {...account(),accountEpoch:1}, {...account(),access:'full'},
      {...account(),address:'other'}, {...account(),extra:true}]){
      const h=setup()
      h.provider.connect.mockResolvedValue(value)
      h.request('extension')
      await vi.advanceTimersByTimeAsync(0)
      expect(h.read().status).toBe('idle')
      expect(h.read().address).toBeUndefined()
      expect(h.provider.disconnect).toHaveBeenCalledTimes(1)
      expect(h.provider.connect).toHaveBeenCalledTimes(1)
    }
    const h=setup()
    h.provider.connect.mockRejectedValue(Error('Private provider error'))
    h.request('extension')
    await vi.advanceTimersByTimeAsync(0)
    expect(h.read().message).not.toContain('Private provider error')
    expect(h.provider.connect).toHaveBeenCalledTimes(1)
  })
  it('refuses a response that no longer names the account presented by the extension',async()=>{
    const h=setup()
    h.request('extension')
    h.handlers.get('change')({...account(),accountEpoch:3,instanceId:networkId+':3'})
    await vi.advanceTimersByTimeAsync(0)
    expect(h.read().status).toBe('idle')
    expect(h.provider.disconnect).toHaveBeenCalledTimes(1)
  })
  it('does not request access if the extension closes while registering the observer',()=>{
    const h=setup()
    const off=vi.fn()
    h.provider.on.mockImplementation((event,listener)=>{listener(null);return off})
    h.request('extension')
    expect(h.provider.connect).not.toHaveBeenCalled()
    expect(h.read().status).toBe('idle')
    expect(off).toHaveBeenCalledTimes(1)
  })
  it('does not restore a canceled or displaced pending approval',async()=>{
    for(const cancel of [h=>h.access.disconnect(),h=>h.handlers.get('pagehide')(),h=>h.access.update({...current(),service:'offline'}),
      h=>h.access.update({...current(),revision:'bc'.repeat(20)}),h=>h.access.dispose(),h=>h.handlers.get('change')(null)]){
      const h=setup()
      let approve
      h.provider.connect.mockReturnValue(new Promise(resolve=>{approve=resolve}))
      h.request('extension')
      expect(h.read().status).toBe('pending')
      cancel(h)
      approve(account())
      await vi.advanceTimersByTimeAsync(0)
      expect(h.read().status).toBe('idle')
      expect(h.provider.disconnect).toHaveBeenCalledTimes(1)
      expect(h.handlers.size).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
    }
  })
  it.each(['testnet-10','testnet-14'])('requires the exact popup, nonce, origin, network and sequence on %s',id=>{
    const h=setup(id)
    h.request('hosted')
    expect(h.win.open).toHaveBeenCalledExactlyOnceWith(walletOrigin+'/connect.html#v1:'+id+':'+nonce,'_blank')
    expect(h.readProvider).not.toHaveBeenCalled()
    h.send(h.reply())
    h.send(h.ready,walletOrigin,{})
    h.send(h.ready,'https://example.test')
    h.send({...h.ready,networkId:'mainnet'})
    h.send({...h.ready,nonce:'aa'.repeat(16)})
    h.send({...h.ready,extra:true})
    expect(h.popup.postMessage).not.toHaveBeenCalled()
    expect(h.read().status).toBe('pending')
    h.send(h.ready)
    h.send(h.ready)
    expect(h.popup.postMessage).toHaveBeenCalledExactlyOnceWith({...h.ready,schema:'covex.test-wallet.request.v1'},walletOrigin)
    h.send({...h.reply(),nonce:'aa'.repeat(16)})
    h.send({...h.reply(),networkId:'mainnet'})
    expect(h.read().status).toBe('pending')
    h.send(h.reply())
    expect(h.read()).toMatchObject({status:'shared',method:'hosted',address:account(id).address})
    h.send(h.reply(null))
    expect(h.read().status).toBe('shared')
    vi.advanceTimersByTime(299999)
    expect(h.read().status).toBe('shared')
    vi.advanceTimersByTime(1)
    expect(h.read().status).toBe('idle')
    expect(h.read().address).toBeUndefined()
    expect(h.handlers.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })
  it('handles a blocked, closed, declined, changed or interrupted approval without silently changing method',()=>{
    for(const run of ['blocked','closed','declined','wrong session','lost','canceled']){
      const h=setup()
      if(run==='blocked')h.win.open.mockReturnValue(null)
      h.request('hosted')
      if(run==='closed'){h.popup.closed=true;vi.advanceTimersByTime(1000)}
      if(run==='declined'||run==='wrong session'){
        h.send(h.ready)
        h.send(h.reply(run==='declined'?null:account('testnet-10')))
      }
      if(run==='lost')vi.advanceTimersByTime(120000)
      if(run==='canceled')h.access.disconnect()
      expect(h.read().status).toBe('idle')
      expect(h.read().address).toBeUndefined()
      expect(h.win.open).toHaveBeenCalledTimes(1)
      expect(h.readProvider).not.toHaveBeenCalled()
      expect(h.handlers.size).toBe(0)
      expect(vi.getTimerCount()).toBe(0)
    }
  })
})

describe('Public test wallet integration boundaries',()=>{
  it('only exempts the quoted test origin as an exact, case-sensitive token',()=>{
    for(const literal of ["'"+walletOrigin+"'", '"'+walletOrigin+'"','`'+walletOrigin+'`']){
      expect(forbiddenContent(literal)).toBe(false)
      expect(forbiddenContent('const w='+literal+',x=3;')).toBe(false)
      expect(forbiddenContent('new URL("/connect.html",'+literal+');')).toBe(false)
      expect(forbiddenContent(literal+', "https://wallet.covex.studio"')).toBe(true)
      expect(forbiddenContent('\\'+literal)).toBe(true)
      expect(forbiddenContent(literal+'x')).toBe(true)
      expect(forbiddenContent('x'+literal)).toBe(true)
    }
    for(const value of [walletOrigin, 'test-wallet.covex.studio','"https://sub.test-wallet.covex.studio"',
      '"https://wallet.covex.studio"', '"HTTPS://TEST-WALLET.COVEX.STUDIO"', '"http://test-wallet.covex.studio"',
      '"'+walletOrigin+"'", '"'+walletOrigin+':443"', '"'+walletOrigin+'/connect.html"',
      '"'+walletOrigin+'#private"', '"'+walletOrigin+'?key=x"', '"'+walletOrigin+'.example"',
      '"'+walletOrigin+'/"','"'+walletOrigin+'", "/api/paid-status"']){
      expect(forbiddenContent(value)).toBe(true)
    }
  })
  it('discloses only address-sharing status and never exports an account or added authority',()=>{
    const environment={...current(),refresh:unused,decision:()=>({code:'setup-required',reason:'No node'})}
    const view=active=>renderToStaticMarkup(<Diagnostics network={networkId} addressShared={active} environment={environment}/>)
    const idle=view(false)
    const active=view(true)
    expect(idle).toContain('No connected account')
    expect(active).toContain('Address shared in this tab')
    expect(active).not.toContain('No connected account')
    expect(active).not.toContain('kaspatest:')
    expect(active.match(/<pre[^]*?<\/pre>/)?.[0]).toBe(idle.match(/<pre[^]*?<\/pre>/)?.[0])
  })
  it('invalidates an address on extension account change, service suspension and view teardown',async()=>{
    for (const revoke of [
      h=>h.handlers.get('change')({...account(),address:'kaspatest:'+'t'.repeat(61)}),
      h=>h.handlers.get('change')({...account(),accountEpoch:3,instanceId:networkId+':3'}),
      h=>h.access.update({...current(),service:'suspended'}),
      h=>h.access.dispose(),
    ]){
      const h=setup()
      h.request('extension')
      await vi.advanceTimersByTimeAsync(0)
      expect(h.read().status).toBe('shared')
      revoke(h)
      expect(h.read().status).toBe('idle')
      expect(h.read().address).toBeUndefined()
      expect(h.provider.disconnect).toHaveBeenCalledTimes(1)
      expect(h.handlers.size).toBe(0)
    }
  })
})
