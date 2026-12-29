// Called only by the loopback check-shell runner with the normal no-wallet,
// no-external-origin and read-only HTTP sentinels. Uses synthetic text.
import { strict as assert } from 'node:assert'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect } from '@playwright/test'

const button = (owner, name) => owner.getByRole('button', { name, exact: true })
const source = '<!-- safe -->\n<section><h2 id="one" class="lead">One &amp; two</h2>\n  <p>Later</p></section>'
const sheet = '.lead { letter-spacing: 1px; }\n'
const code = 'const heading = document.getElementById("one")'
const sample = 'Receipt <confirmed> & retained'
const injected = '<script>document.body.textContent="unexpected"</script><div hidden><p>private</p></div>'

async function capture(page, out, frames, name) {
  const size = page.viewportSize()
  const id = 'elements-' + size.width + '-' + name
  const metrics = await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const root = document.documentElement
    const box = document.querySelector('.et dialog[open]') || document.querySelector('.et')
    const bounds = box.getBoundingClientRect()
    const usable = [bounds.left + box.clientLeft, bounds.left + box.clientLeft + box.clientWidth]
    const controls = Array.from(box.querySelectorAll('button, input, textarea, select, summary'))
      .filter(el => el.getClientRects().length > 0).map(el => {
        const { left, right, height } = el.getBoundingClientRect()
        return { name: el.getAttribute('aria-label') || el.tagName, left, right, height }
      })
    return { theme: root.dataset.theme, width: root.clientWidth, overflow: root.scrollWidth - root.clientWidth,
      innerOverflow: box.scrollWidth - box.clientWidth, controls, usable }
  })
  frames.push({ id, size, ...metrics })
  await page.screenshot({path:join(out, id + '.png'), animations:'disabled'})
  assert.ok(metrics.overflow <= 0, 'Unexpected horizontal overflow '+metrics.overflow)
  assert.equal(metrics.innerOverflow, 0)
  for (const control of metrics.controls) {
    assert(control.height >= 44 && control.left >= metrics.usable[0] - .5 &&
      control.right <= metrics.usable[1] + .5, id + ' control bounds ' + JSON.stringify(control))
  }
}

async function editor(page, out, frames) {
  const response = await page.goto('https://test.covex.studio/design')
  assert.equal(response.status(), 200)
  const workspace = page.locator('#test-workspace')
  await expect(workspace).toBeVisible()
  const html = page.getByTestId('test-html')
  const tools = page.locator('.et')
  const toggle = tools.locator('summary').first()
  const choice = tools.getByRole('combobox', { name:'Selected element', exact:true })
  const edit = button(tools,'Edit')
  await html.fill(injected + source)
  await toggle.focus()
  await page.keyboard.press('Enter')
  await expect(choice.locator('option')).toHaveCount(3)
  await expect(choice).not.toContainText('private')
  await expect(workspace.locator('#one')).toHaveCount(0)
  await choice.selectOption('1')
  await edit.click()
  const dialog = page.getByRole('dialog',{ name:'Edit element' })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('Element text').fill('cancel this')
  await page.keyboard.press('Escape')
  await expect(edit).toBeFocused()
  await expect(html).toHaveValue(injected + source)
  await html.fill(source)
  await button(workspace,'CSS').click()
  await page.getByTestId('test-css').fill(sheet)
  await button(workspace,'JavaScript').click()
  await page.getByTestId('test-js').fill(code)
  await button(workspace,'HTML').click()
  await choice.selectOption('1')
  await edit.focus()
  await page.keyboard.press('Space')
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('Element text').fill(sample)
  await dialog.getByLabel('Title',{exact:true}).fill('Public title')
  await dialog.getByLabel('Font size (px)').fill('18')
  await dialog.getByLabel('Padding (px)').fill('6')
  await dialog.getByLabel('Vertical margin (px)').fill('10')
  await dialog.getByLabel('Weight').selectOption('600')
  await dialog.getByLabel('Alignment').selectOption('center')
  await dialog.getByLabel('Color',{exact:true}).fill('#00ccff')
  await dialog.getByLabel('Element text').focus()
  await capture(page,out,frames,'edit')
  await button(dialog,'Apply changes').click()
  await expect(edit).toBeFocused()
  const revised = await html.inputValue()
  assert(revised.startsWith('<!-- safe -->\n<section><h2 id="one" class="lead"'))
  assert(revised.includes('Receipt &lt;confirmed&gt; &amp; retained'))
  assert(revised.endsWith('</h2>\n  <p>Later</p></section>'))
  await button(workspace,'Undo').click()
  await expect(html).toHaveValue(source)
  await button(workspace,'Redo').click()
  await expect(html).toHaveValue(revised)
  await button(workspace,'Run preview').click()
  const frame = page.locator('.tc-preview-frame')
  const copy = frame.contentFrame().locator('#one')
  await expect(copy).toHaveText(sample)
  await expect(copy).toHaveCSS('color','rgb(0, 204, 255)')
  await expect(copy).toHaveCSS('font-weight','600')
  await expect(copy).toHaveCSS('font-size','18px')
  await expect(copy).toHaveCSS('margin-top','10px')
  await expect(copy).toHaveCSS('padding-top','6px')
  await expect(copy).toHaveCSS('text-align','center')
  await expect(copy).toHaveCSS('letter-spacing','1px')
  await choice.selectOption('1')
  await button(tools,'Duplicate').click()
  await expect(frame).toHaveCount(0)
  await expect(choice).toHaveValue('2')
  await button(tools,'Move down').click()
  await expect(choice).toHaveValue('3')
  assert((await html.inputValue()).includes('<p>Later</p>\n  <h2 id="one-copy"'))
  await button(tools,'Move up').click()
  await expect(choice).toHaveValue('2')
  await toggle.scrollIntoViewIfNeeded()
  await capture(page,out,frames,'arrange')
  await button(tools,'Delete').click()
  const removal = page.getByRole('dialog',{ name:'Delete element?' })
  await expect(button(removal,'Cancel')).toBeFocused()
  await button(removal,'Cancel').click()
  await expect(choice.locator('option')).toHaveCount(4)
  await button(tools,'Delete').click()
  await button(removal,'Delete element').click()
  await expect(html).toHaveValue(revised)
  await expect(choice.locator('option')).toHaveCount(3)
  await button(workspace,'Undo').click()
  await expect(choice.locator('option')).toHaveCount(4)
  await button(workspace,'Redo').click()
  await expect(html).toHaveValue(revised)
  await button(workspace,'CSS').click()
  await expect(page.getByTestId('test-css')).toHaveValue(sheet)
  await button(workspace,'JavaScript').click()
  await expect(page.getByTestId('test-js')).toHaveValue(code)
  await button(workspace,'HTML').click()
  await html.fill('<p>Unfinished')
  await expect(choice).toHaveCount(0)
  await expect(tools).toContainText('Finish the HTML')
  await expect(html).toHaveValue('<p>Unfinished')
}

export async function checkElements({newPage,record,out,revision}) {
  const frames = []
  for (const [width, height, theme] of [[320,568,'dark'], [390,844,'light'], [768,1024,'dark'], [1024,768,'light'], [1440,900,'dark']]) {
    const page = await newPage(width,height,theme,width<800)
    try {
      await editor(page,out,frames)
      record.checks.push('Design arrangement, edits, keyboard, undo and inert source at ' + width)
    } catch (error) {
      await page.screenshot({ path:join(out, 'elements-failure-'+width+'.png') }).catch(() => {})
      throw error
    } finally {
      writeFileSync(join(out,'elements-evidence.json'), JSON.stringify({revision,frames},null,2))
      await page.context().close()
    }
  }
}
