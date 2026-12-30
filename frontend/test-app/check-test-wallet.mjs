// From frontend in a fresh loopback-only namespace. No real wallet, keys, or network.
// node test-app/check-test-wallet.mjs /absolute/new/output [chromium|firefox|webkit]
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, firefox, webkit, expect } from '@playwright/test'
import { identity, ORIGIN, NETWORKS, ROUTES } from './environment.js'

assert.deepEqual(Object.keys(networkInterfaces()), ['lo'], 'Require loopback-only network isolation')
const folder = process.argv[2]
const engine = process.argv[3] || 'chromium'
assert.ok(isAbsolute(folder) && Object.hasOwn({chromium,firefox,webkit},engine))
mkdirSync(folder,{mode:0o700})
const dist=fileURLToPath(new URL('../dist-test/', import.meta.url))
const release=JSON.parse(readFileSync(join(dist,'release.json')))
assert.deepEqual(release,identity(release.revision))
const status=JSON.parse(readFileSync(new URL('../../scripts/test-lab-service/fixtures/status.local.json',import.meta.url)))
status.revision=release.revision
const types={json:'application/json',webmanifest:'application/manifest+json',svg:'image/svg+xml',html:'text/html',
  css:'text/css',js:'application/javascript',woff2:'font/woff2'}
const bytes=new Map()
const files=['index.html','manifest.webmanifest','covex-test.svg','release.json',...readdirSync(join(dist,'assets')).map(f=>'assets/'+f)]
for (const name of files) bytes.set('/'+name,readFileSync(join(dist,name)))
const result={engine,emulated:true,isolated:true,synthetic:true,revision:release.revision,
  hashes:Object.fromEntries([...bytes].map(([name,value])=>[name,createHash('sha256').update(value).digest('hex')])),
  states:[],checks:[],denied:0,errors:0,passed:false}
const write=()=>writeFileSync(join(folder,'report.json'),JSON.stringify(result,null,2)+'\n')
const testAddress='kaspatest:'+'q'.repeat(61)
const browser=await ({chromium,firefox,webkit})[engine].launch(
  engine==='webkit' && process.env.WEBKIT_EXECUTABLE_PATH ? {executablePath:process.env.WEBKIT_EXECUTABLE_PATH} : {})
const btn=(page,name)=>page.getByRole('button',{name,exact:true})
async function fresh(width,height,theme='dark') {
  const context=await browser.newContext({viewport:{width,height},colorScheme:theme,serviceWorkers:'block',hasTouch:width<600})
  await context.route('**/*',async route=>{
    const req=route.request()
    const {origin,pathname,search}=new URL(req.url())
    if(req.method()==='GET' && (!search || (origin===ORIGIN && pathname==='/' && search==='?network=testnet-14&connect=1'))) {
      if(origin===ORIGIN) {
        if(pathname==='/api/identity')return route.fulfill({json:release})
        if(pathname==='/api/status')return route.fulfill({json:status})
        const name=Object.hasOwn(ROUTES,pathname)?'/index.html':pathname
        if(bytes.has(name))return route.fulfill({body:bytes.get(name),contentType:types[name.split('.').at(-1)],
          headers:{'Cross-Origin-Opener-Policy':'same-origin-allow-popups'}})
      }
      if(origin==='https://test-wallet.covex.studio'&&pathname==='/connect.html') {
        return route.fulfill({contentType:'text/html',body:'<!doctype html><title>Fixture</title><button disabled>Approve synthetic address</button><script>'+
          '('+popupScript.toString()+')('+JSON.stringify(ORIGIN)+','+JSON.stringify(testAddress)+')</script>'})
      }
    }
    result.denied++
    await route.abort()
  })
  await context.routeWebSocket('**/*',socket=>{result.denied++;return socket.close()})
  await context.addInitScript(extensionFixture,{origin:ORIGIN,address:testAddress})
  context.setDefaultTimeout(5000)
  const page=await context.newPage()
  page.on('pageerror',()=>{result.errors++})
  await page.goto(ORIGIN+'/?network=testnet-14&connect=1')
  await expect(page.getByRole('heading',{name:'Test a covenant'})).toBeVisible()
  await page.evaluate(()=>document.fonts.ready)
  await expect(btn(page,'Connect')).toHaveCount(0)
  assert.equal(await page.evaluate(()=>window.fixture.accesses),0)
  return page
}

function extensionFixture({origin,address}) {
  if(location.origin!==origin)return
  const fixture=window.fixture={accesses:0,requests:0,releases:0}
  const listeners=new Set()
  const provider={
    getCapabilities:()=>({schema:'covex.test-wallet.v1',activeNetwork:null,networks:['testnet-10','testnet-14'],
      methods:['connect','getSession','disconnect'],canSign:false,canBroadcast:false}),
    on:(name,fn)=>{if(name!=='change')throw Error('Unsupported event');listeners.add(fn);return ()=>listeners.delete(fn)},
    disconnect:async()=>{fixture.releases++},
    connect:({networkId})=>new Promise((resolve,reject)=>{
      if(!navigator.userActivation?.isActive || !['testnet-10','testnet-14'].includes(networkId))throw Error('Explicit test choice required')
      fixture.requests++
      fixture.allow=()=>resolve({schema:'covex.test-wallet.session.v1',networkId,address,
        accountEpoch:1,instanceId:networkId+':1',access:'address-only'})
      fixture.deny=()=>reject(Error('Fixture decline'))
    }),
    getSession:()=>{throw Error('Unexpected refresh')},
  }
  fixture.revoke=()=>listeners.forEach(listener=>listener(null))
  Object.defineProperty(window,'covexTestWallet',{get(){fixture.accesses++;return provider}})
}
function popupScript(origin,address) {
  const [,networkId,nonce]=location.hash.split(':')
  const button=document.querySelector('button')
  addEventListener('message',event=>{
    if(event.source!==opener||event.origin!==origin||event.data.networkId!==networkId||
      event.data.nonce!==nonce||event.data.schema!=='covex.test-wallet.request.v1')return
    button.disabled=false
    button.onclick=()=>opener.postMessage({schema:'covex.test-wallet.reply.v1',networkId,nonce,
      session:{schema:'covex.test-wallet.session.v1',networkId,address,accountEpoch:1,instanceId:networkId+':1',access:'address-only'}},origin)
  })
  opener.postMessage({schema:'covex.test-wallet.ready.v1',networkId,nonce},origin)
}

async function change(page,id,cancel=false) {
  const select=page.getByRole('combobox',{name:'Environment',exact:true})
  const prior=await select.inputValue()
  await select.selectOption(id)
  const dialog=page.getByRole('dialog',{name:'Select '+NETWORKS[id]+'?'})
  await expect(dialog).toBeVisible()
  await btn(dialog,cancel?'Cancel':'Switch environment').click()
  await expect(dialog).toHaveCount(0)
  await expect(select).toHaveValue(cancel?prior:id)
}
async function inspect(page,label,save=false) {
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
  const m=await page.evaluate(()=>{
    const header=document.querySelector('.tc-header')
    const visibleDialog=document.querySelector('dialog[open]')
    const scope=visibleDialog||document
    const selectors=visibleDialog?'button':'.tc-header a,.tc-header button,.tc-band select,.wk-welcome button'
    const controls=[...scope.querySelectorAll(selectors)].filter(el=>el.getClientRects().length).map(el=>{
      const r=el.getBoundingClientRect()
      const name=el.getAttribute('aria-label')||el.textContent
      const samples=[[.5,.5],[.15,.5],[.85,.5],[.5,.15],[.5,.85]]
      const hit=r.top>=0&&r.bottom<=innerHeight ?
        samples.every(([x,y])=>el.contains(document.elementFromPoint(r.left+x*r.width,r.top+y*r.height))) : null
      return {x:r.x,y:r.y,w:r.width,h:r.height,name,hit}
    })
    return {width:innerWidth,height:innerHeight,client:document.documentElement.clientWidth,header:header.offsetHeight,
      overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth,controls}
  })
  result.states.push({label,...m})
  write()
  if(save)await page.screenshot({path:join(folder,label+'.png')})
  assert(m.overflow<=0,label+' overflow')
  assert(m.header<=72,label+' wrapped header')
  for(const c of m.controls){
    assert(c.w>=44&&c.h>=44&&c.x>=0&&c.x+c.w<=m.client+.01,label+' small or clipped '+c.name)
    if(c.name==='Connect'||c.name==='Wallet') {
      assert(c.w>=88)
      for(const neighbor of m.controls.filter(el=>el!==c&&el.y===c.y)) {
        const space=Math.max(c.x-neighbor.x-neighbor.w,neighbor.x-c.x-c.w)
        assert(space>=6,label+' focus ring collision')
      }
    }
    if(c.hit===null)assert(!['Connect','Wallet','Environment','Menu','Light mode','Dark mode'].includes(c.name),label+' not visible '+c.name)
    else assert(c.hit,label+' blocked '+c.name)
  }
}
async function journey(page,label) {
  await change(page,'testnet-14',true)
  await expect(btn(page,'Connect')).toHaveCount(0)
  await change(page,'testnet-14')
  await inspect(page,label+'-testnet',true)
  const connect=btn(page,'Connect')
  const panel=page.getByRole('dialog',{name:'Connect a test wallet'})
  await connect.click()
  await expect(panel).toBeVisible()
  await inspect(page,label+'-review',true)
  assert.equal(await page.evaluate(()=>window.fixture.accesses),0)
  await page.keyboard.press('Escape')
  await expect(connect).toBeFocused()
  await connect.press('Enter')
  await btn(panel,'Use extension').click()
  await expect(btn(page,'Cancel request')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.evaluate(()=>window.fixture.allow())
  await expect(connect).toBeFocused()
  await expect(btn(page,'Wallet')).toHaveCount(0)
  await connect.click()
  await btn(panel,'Use extension').click()
  await page.evaluate(()=>window.fixture.deny())
  await expect(panel).toContainText('No address was shared')
  await btn(panel,'Use extension').click()
  await page.evaluate(()=>window.fixture.allow())
  await expect(page.getByRole('dialog')).toContainText(testAddress)
  await btn(page,'Close').click()
  await expect(btn(page,'Wallet')).toBeFocused()
  await expect(page.locator('.tc-address-value')).toHaveText('')
  await btn(page,'Wallet').click()
  await expect(page.getByRole('dialog')).toContainText(testAddress)
  await page.keyboard.press('Escape')
  await expect(btn(page,'Wallet')).toBeFocused()
  await inspect(page,label+'-shared',true)
  await page.evaluate(()=>window.fixture.revoke())
  await expect(connect).toBeVisible()
  assert.equal(await page.evaluate(()=>window.fixture.requests),3)
  await change(page,'testnet-10')
  await connect.click()
  const incoming=page.waitForEvent('popup')
  await btn(panel,'Open Test Wallet').click()
  const popup=await incoming
  await btn(popup,'Approve synthetic address').click()
  await expect(page.getByRole('dialog')).toContainText(testAddress)
  await btn(page,'Close').click()
  await expect(btn(page,'Wallet')).toBeVisible()
  assert.equal(await page.evaluate(()=>window.fixture.requests),3)
  await change(page,'simnet')
  await expect(btn(page,'Wallet')).toHaveCount(0)
  await expect(connect).toHaveCount(0)
  assert.equal(await page.evaluate(()=>[localStorage,sessionStorage].some(store=>Object.keys(store)
    .some(key=>store.getItem(key).includes('kaspatest:')))),false)
  await page.reload()
  await expect(page.getByRole('combobox',{name:'Environment',exact:true})).toHaveValue('local')
  await expect(connect).toHaveCount(0)
  assert.equal(await page.evaluate(()=>window.fixture.accesses),0)
  result.checks.push(label+' explicit network choice, cancel, rejection, late grant, extension, revocation, popup, switch, reload')
}

try{
  for(const [width,height,theme] of [[320,568,'dark'],[1440,900,'light']]){
    const page=await fresh(width,height,theme)
    try { await journey(page,theme+'-'+width) } finally { await page.context().close() }
  }
  const page=await fresh(390,844)
  try {
    await change(page,'testnet-10')
    for(const width of [320,360,375,390,430,479,480,481,768,1024,1215,1216,1217,1280,1440,1920,740]){
      await page.setViewportSize({width,height:width===740?360:800})
      await inspect(page,'sweep-'+width,[375,390,1216,1440].includes(width))
    }
    assert.equal(await page.evaluate(()=>window.fixture.accesses),0)
    result.checks.push('header resize, bounds, focus area and absence of provider discovery')
  }finally{await page.context().close()}
  assert.equal(result.errors,0)
  assert.equal(result.denied,0)
  result.passed=true
  console.log(engine,result.states.length,'synthetic test address views, no external traffic')
} finally {
  await browser.close()
  write()
}
