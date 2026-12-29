// Real HTTPS host, inert wallet sentinels, local-only project data.
// The parent harness rejects unexpected origins, non-GET traffic and sockets.
import { strict as assert } from 'node:assert'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { NETWORKS, ROUTES } from './environment.js'
import { readEditable } from '../src/lib/editableSource.js'

const origin='https://test.covex.studio'
const byButton=(page,name)=>page.getByRole('button',{name,exact:true})
const settle=page=>page.evaluate(async()=>{
  await document.fonts.ready
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
})
const protectedEdits=page=>page.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true})))

async function navigate(page,path) {
  const menu=byButton(page,'Menu')
  const compact=await menu.isVisible()
  if(compact)await menu.click()
  const owner=compact?page.locator('#tc-menu'):page.locator('.tc-header')
  await owner.getByRole('link',{name:ROUTES[path],exact:true}).click()
  await expect(page).toHaveURL(origin+path)
  await expect(page.locator('#test-workspace')).toBeVisible()
  await settle(page)
}

async function change(page,id) {
  const input=page.getByRole('combobox',{name:'Environment',exact:true})
  await input.selectOption(id)
  const dialog=page.getByRole('dialog',{name:'Select '+NETWORKS[id]+'?'})
  await expect(dialog).toBeVisible()
  await byButton(dialog,'Switch environment').click()
  await expect(dialog).toHaveCount(0)
  await expect(input).toHaveValue(id)
  await expect(page.locator('.tc-states')).toContainText(NETWORKS[id])
}

async function rules(page) {
  const scope=page.locator('#test-workspace')
  const code=page.getByTestId('test-rules')
  await expect(code).toHaveValue('')
  await code.fill('7 OpEqual')
  await byButton(scope,'Compile script').click()
  await expect(page.getByTestId('compiled-script')).toHaveText('5787')
  for(const [n,message] of [['7','Allowed'],['8','Refused']]){
    await scope.getByLabel('Starting number').fill(n)
    await byButton(scope,'Run simulation').click()
    await expect(scope.locator('#simulation [role=status]')).toContainText(message)
    await byButton(scope,'Keep this check').click()
  }
  await byButton(scope,'Run saved checks').click()
  await expect(scope.getByText('Matched',{exact:false})).toHaveCount(2)
  await code.fill('8 OpEqual')
  await expect(page.getByTestId('compiled-script')).toHaveCount(0)
  await expect(byButton(scope,'Run simulation')).toHaveCount(0)
  await expect(scope.locator('#simulation [role=status]')).toHaveCount(0)
  await code.fill('7 OpEqual')
  await byButton(scope,'Compile script').click()
  await byButton(scope,'Save').click()
  await expect(scope.locator('.wk-status')).toContainText('Saved in this browser')
  await expect.poll(()=>protectedEdits(page)).toBe(false)
}

async function sample(page,path) {
  await navigate(page,path)
  const region=page.locator('#review')
  const amount=region.getByLabel('Recipient amount')
  const fee=region.getByLabel('Fee',{exact:true})
  await amount.fill(path==='/activity'?'1.725':'2.99975')
  await byButton(region,'Check outputs').click()
  await expect(region.getByRole('status')).toContainText('300000000 units accounted for')
  await fee.fill('0.00025001')
  await expect(region.getByRole('status')).toHaveCount(0)
  await byButton(region,'Check outputs').click()
  await expect(region.getByRole('alert')).toBeVisible()
  await fee.fill('0.000250000')
  await byButton(region,'Check outputs').click()
  await expect(region.getByRole('alert')).toBeVisible()
  await fee.fill('0.00025')
  await byButton(region,'Check outputs').click()
  await expect(region.getByRole('status')).toContainText('Balanced to the last unit')
}

async function inspectLayout(page,out,id,frames) {
  await settle(page)
  const metrics=await page.evaluate(()=>{
    const root=document.documentElement
    const actions=Array.from(document.querySelectorAll('.wk button, .wk a, .wk input:not([type=checkbox]), .wk select'))
      .filter(el=>el.getClientRects().length>0).map(el=>{
        const {left,right,top,bottom,height}=el.getBoundingClientRect()
        return {name:el.getAttribute('aria-label')||el.textContent||el.type,left,right,top,bottom,height}
      })
    return {width:root.clientWidth,overflow:root.scrollWidth-root.clientWidth,actions}
  })
  frames.push({id,path:new URL(page.url()).pathname,...metrics})
  await page.screenshot({path:join(out,id+'.png'),fullPage:true,animations:'disabled'})
  // A reserved classic scrollbar gutter may leave scrollWidth smaller
  // than the layout viewport. Even a single pixel of excess is a failure.
  assert.ok(metrics.overflow<=0,'unexpected overflow in '+id+' '+metrics.overflow)
  for(const control of metrics.actions){
    assert(control.left>=-.01 && control.right<=metrics.width+.01,'horizontal clipping '+id+' '+JSON.stringify(control))
    if(control.height<44) {
      // Inline references in prose use the surrounding text line height.
      const inline=await page.evaluate(({left,top})=>Array.from(document.querySelectorAll('.wk p a')).some(el=>{
        const r=el.getBoundingClientRect();return r.left===left && r.top===top
      }),control)
      assert(inline,'compact control '+id+' '+JSON.stringify(control))
    }
  }
}

async function editor(page,out,frames) {
  const scope=page.locator('#test-workspace')
  await navigate(page,'/design')
  const html=page.getByTestId('test-html')
  const initial=await html.inputValue()
  await scope.getByLabel('Text',{exact:true}).fill('Amounts <after> review & confirmation')
  await byButton(scope,'Add element').click()
  const edited=await html.inputValue()
  assert(edited.includes('Amounts &lt;after&gt; review &amp; confirmation'))
  await byButton(scope,'Undo').click()
  await expect(html).toHaveValue(initial)
  await byButton(scope,'Redo').click()
  await expect(html).toHaveValue(edited)
  await byButton(scope,'Run preview').click()
  const preview=scope.locator('.tc-preview-frame')
  await expect(preview).toBeVisible()
  await expect(preview.contentFrame().locator('body')).toContainText('Amounts <after> review & confirmation')
  const width=scope.getByLabel('Preview width')
  const max=(await preview.boundingBox()).width
  for(const value of ['320','390','768','Full']){
    await width.selectOption(value)
    await settle(page)
    const actual=(await preview.boundingBox()).width
    const expected=value==='Full'?max:Math.min(Number(value),max)
    assert(Math.abs(actual-expected)<.1,'Preview width '+value+' rendered '+actual+', expected '+expected)
  }
  await inspectLayout(page,out,'project-design-'+page.viewportSize().width,frames)
  await html.fill(edited+'<p>New text</p>')
  await expect(preview).toHaveCount(0)
  await navigate(page,'/studio')
  await expect(page.getByTestId('test-html')).toHaveValue(edited+'<p>New text</p>')
  await byButton(scope,'Save').click()
  await expect(scope.locator('.wk-status')).toContainText('Saved in this browser')
}

async function delayedRead(page) {
  await navigate(page,'/build')
  const scope=page.locator('#test-workspace')
  await byButton(scope,'Export editable project').click()
  const dialog=page.getByRole('dialog',{name:'Review editable project'})
  await expect(byButton(dialog,'Download editable project')).toBeDisabled()
  await dialog.getByRole('checkbox').check()
  const download=page.waitForEvent('download')
  await byButton(dialog,'Download editable project').click()
  const source=readFileSync(await (await download).path())
  const {project}=readEditable(source.toString())
  assert.equal(project.cases.length,2)
  await page.evaluate(()=>{
    const original=File.prototype.arrayBuffer
    File.prototype.arrayBuffer=async function(){
      await new Promise(resolve=>{window.resumeRead=resolve})
      File.prototype.arrayBuffer=original
      const result=await original.call(this)
      setTimeout(()=>{window.fileDone=true},0)
      return result
    }
  })
  await page.getByLabel('Editable project file').setInputFiles({name:'sample.json',mimeType:'application/json',buffer:source})
  await page.waitForFunction(()=>typeof window.resumeRead==='function')
  await navigate(page,'/status')
  await page.evaluate(()=>window.resumeRead())
  await page.waitForFunction(()=>window.fileDone)
  await settle(page)
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  await navigate(page,'/build')
  await expect(scope.getByTestId('test-project-name')).toHaveValue(project.name)
  await page.getByLabel('Editable project file').setInputFiles({name:'sample.json',mimeType:'application/json',buffer:source})
  const review=page.getByRole('dialog',{name:'Review incoming source'})
  await expect(byButton(review,'Import as new draft')).toBeDisabled()
  await review.getByRole('checkbox').check()
  await byButton(review,'Import as new draft').click()
  await expect(page.getByTestId('compiled-script')).toHaveCount(0)
  await expect.poll(()=>protectedEdits(page)).toBe(true)
  await expect(page.getByTestId('test-rules')).toHaveValue('7 OpEqual')
}

async function profiles(page) {
  const name=page.getByTestId('test-project-name')
  await name.fill('Unpublished sample')
  await navigate(page,'/')
  await change(page,'testnet-14')
  await expect.poll(()=>protectedEdits(page)).toBe(true)
  await navigate(page,'/explore')
  await expect(page.locator('.wk-saved button')).toHaveCount(0)
  await navigate(page,'/build')
  await expect(name).toHaveValue('Untitled project')
  await name.fill('Isolated script')
  await byButton(page,'Save').click()
  await expect(page.locator('.wk-status')).toContainText('Saved in this browser')
  await expect.poll(()=>protectedEdits(page)).toBe(true)
  await navigate(page,'/')
  await change(page,'local')
  await navigate(page,'/build')
  await expect(name).toHaveValue('Unpublished sample')
  await byButton(page,'Save').click()
  await expect(page.locator('.wk-status')).toContainText('Saved in this browser')
  await expect.poll(()=>protectedEdits(page)).toBe(false)
  await sample(page,'/activity')
  await sample(page,'/recover')
  await byButton(page,'Clear this workspace').click()
  await page.keyboard.press('Escape')
  await expect(page.locator('#review [role=status]')).toContainText('Balanced')
  await byButton(page,'Clear this workspace').click()
  await byButton(page,'Clear drafts and results').click()
  await expect(page.locator('.wk-status')).toContainText('Cleared local drafts')
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  await expect(page.locator('#review [role=status]')).toHaveCount(0)
  await navigate(page,'/activity')
  await expect(page.locator('.wk-history')).toHaveCount(0)
  await navigate(page,'/')
  await change(page,'testnet-14')
  await navigate(page,'/explore')
  await expect(byButton(page,'Isolated script')).toBeVisible()
  await expect(byButton(page,'Unpublished sample')).toHaveCount(0)
}

export async function checkWorkspace({newPage,record,out,revision}) {
  const frames=[]
  for(const [width,height,theme] of [[1440,900,'dark'],[390,844,'light'],[320,568,'dark']]){
    const page=await newPage(width,height,theme,width<800)
    try{
      const response=await page.goto(origin+'/')
      assert.equal(response.status(),200)
      await expect(page.locator('#test-workspace')).toBeVisible()
      await byButton(page,'New project').click()
      await expect(page).toHaveURL(origin+'/build')
      await page.getByTestId('test-project-name').fill('Review '+width)
      await rules(page)
      await inspectLayout(page,out,'project-build-'+width,frames)
      await editor(page,out,frames)
      await delayedRead(page)
      await profiles(page)
      record.checks.push('Complete source, rule, transfer, amount and profile cycle at '+width)
    } catch(error) {
      await page.screenshot({path:join(out,'workspace-failure-'+width+'.png'),fullPage:true}).catch(()=>{})
      throw error
    } finally {
      writeFileSync(join(out,'workspace-evidence.json'),JSON.stringify({revision,frames},null,2))
      await page.context().close()
    }
  }
}
