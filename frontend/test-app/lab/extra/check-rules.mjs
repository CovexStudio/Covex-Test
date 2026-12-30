// Run from frontend with a fresh absolute result directory in a network namespace.
// Only the built files and disconnected test fixtures are served. No wallet access.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, expect, firefox, webkit } from '@playwright/test'
import { identity, NETWORKS, ORIGIN } from '../../environment.js'
import { assertLabWords } from '../check-lab.mjs'

const [out, engine = 'chromium'] = process.argv.slice(2)
assert.deepEqual(Object.keys(networkInterfaces()), ['lo'])
assert.ok(isAbsolute(out) && Object.hasOwn({ chromium, firefox, webkit }, engine))
mkdirSync(out, { mode: 0o700 })
const dist = fileURLToPath(new URL('../../../dist-test/', import.meta.url))
const served = ['index.html', 'manifest.webmanifest', 'covex-test.svg', 'release.json',
  ...readdirSync(join(dist, 'assets')).map(file => 'assets/' + file)]
const types = { json: 'application/json', webmanifest: 'application/manifest+json', svg: 'image/svg+xml',
  html: 'text/html', css: 'text/css', js: 'application/javascript', woff2: 'font/woff2' }
const assets = new Map(served.map(path => ['/' + path, readFileSync(join(dist, path))]))
const release = JSON.parse(assets.get('/release.json'))
assert.deepEqual(release, identity(release.revision))
const status = JSON.parse(readFileSync(new URL('../../../../scripts/test-lab-service/fixtures/status.local.json', import.meta.url)))
status.revision = release.revision
const evidence = { engine, isolated: true, emulated: true, revision: release.revision,
  assets: Object.fromEntries([...assets].map(([key, value]) => [key, createHash('sha256').update(value).digest('hex')])),
  states: [], errors: 0, denied: 0, passed: false }
const browser = await ({ chromium, firefox, webkit })[engine].launch(
  engine === 'webkit' && process.env.WEBKIT_EXECUTABLE_PATH ? { executablePath: process.env.WEBKIT_EXECUTABLE_PATH } : {})
const button = (parent, name) => parent.getByRole('button', { name, exact: true })
async function frame(page, view, name) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  if (!name.endsWith('-changes')) await expect(view.locator('#lab-result-heading')).toBeFocused()
  const { width, height } = page.viewportSize()
  const file = width + '-' + name + '.png'
  const preScroll = await view.evaluate(el => {
    const active = el.querySelector('#lab-result-heading')
    const skip = document.querySelector('.tc-skip').getBoundingClientRect()
    const network = document.querySelector('.tc-network select')
    const control = network.getBoundingClientRect()
    const center = rect => document.elementFromPoint(rect.x + rect.width * .5, rect.y + rect.height * .5)
    const sticky = network.closest('.tc-band')
    const bottom = (getComputedStyle(sticky).display === 'contents'
      ? network.closest('.tc-network') : sticky).getBoundingClientRect().bottom
    const focused = active?.getBoundingClientRect()
    return {
      scroll: scrollY, skipBottom: skip.bottom, selectTop: control.top, bandBottom: bottom,
      selectorClear: control.top >= 0 && control.bottom <= innerHeight && network.contains(center(control)),
      heading: active ? { top: focused.top, bottom: focused.bottom,
        inside: focused.top >= bottom && focused.bottom <= innerHeight,
        clear: active.contains(center(focused)), focused: document.activeElement === active } : null,
    }
  })
  const viewportFile = width + '-' + name + '-viewport.png'
  await page.screenshot({ path: join(out, viewportFile) })
  // Full-document screenshots may otherwise place fixed elements over
  // content at the current scroll offset. Keep the unaltered viewport too.
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const metrics = await view.evaluate(el => {
    const rects = [...el.querySelectorAll('button, input[type="search"], select, summary, textarea')]
      .filter(n => n.getClientRects().length).map(n => n.getBoundingClientRect())
    return {
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      controls: rects.length,
      obscured: rects.filter(r => r.x < 0 || r.width < 44 || r.height < 44 || r.right > innerWidth + .01).length,
    }
  })
  await page.screenshot({ fullPage: true, path: join(out, file) })
  evidence.states.push({ width, height, file, viewportFile, preScroll, ...metrics })
  assert.ok(preScroll.skipBottom <= 0, file + ' shows an unfocused skip link')
  assert.ok(preScroll.selectorClear, file + ' covers the network selector')
  if (preScroll.heading) {
    assert.ok(preScroll.heading.focused && preScroll.heading.clear && preScroll.heading.inside,
      file + ' result must receive visible unobscured focus')
  }
  assert.ok(metrics.overflow <= 0, file)
  assert.equal(metrics.obscured, 0, file)
  assert.ok(metrics.controls > 0)
  await assertLabWords(page, file)
  await page.evaluate(top => window.scrollTo({ top, behavior: 'instant' }), preScroll.scroll)
}

async function test(width, height) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: width < 600,
    colorScheme: width === 768 ? 'light' : 'dark', reducedMotion: 'reduce', serviceWorkers: 'block' })
  try {
    await context.route('**/*', route => {
      const request = route.request()
      const { origin, pathname, search } = new URL(request.url())
      if (request.method() === 'GET' && origin === ORIGIN && !search) {
        if (pathname === '/api/identity') return route.fulfill({ json: release })
        if (pathname === '/api/status') return route.fulfill({ json: status })
        const asset = pathname === '/lab' ? '/index.html' : pathname
        if (assets.has(asset)) return route.fulfill({ body: assets.get(asset), contentType: types[asset.split('.').at(-1)] })
      }
      evidence.denied++
      return route.abort()
    })
    await context.routeWebSocket('**/*', socket => { evidence.denied++;return socket.close() })
    const page = await context.newPage()
    page.setDefaultTimeout(4800)
    page.on('pageerror', () => { evidence.errors++ })
    page.on('console', message => { if (message.type() === 'error') evidence.errors++ })
    const ready = page.waitForResponse(response => response.url() === ORIGIN + '/api/status')
    await page.goto(ORIGIN + '/lab#script')
    await ready
    const view = page.locator('.cv-lab')
    await expect(view).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    const environment = page.getByRole('combobox', { name: 'Environment', exact: true })
    const disclosure = view.locator('.lab-rules summary')
    await expect(environment).toHaveValue('local')
    for (const id of ['testnet-10', 'testnet-14']) {
      const target = NETWORKS[id]
      const fourteen = id === 'testnet-14'
      await environment.selectOption(id)
      await button(page.getByRole('dialog', { name: 'Select ' + target + '?' }), 'Switch environment').click()
      await expect(environment).toHaveValue(id)
      await expect(view.locator('#lab-main')).toHaveValue('')
      await expect(view.locator('.lab-rules')).not.toHaveAttribute('open', '')
      if (width < 600) await disclosure.tap()
      else await disclosure.press('Enter')
      await expect(view.locator('.lab-rules')).toContainText('You’re reviewing ' + target)
      const rows = view.locator('.lab-rule-table tbody tr')
      await expect(rows).toHaveCount(9)
      await frame(page, view, id + '-changes')
      const search = view.getByRole('searchbox', { name: 'Opcode name or hex' })
      await search.fill('0xE0')
      await expect(rows).toHaveCount(1)
      await expect(rows).toContainText('OpBlake2s')
      await expect(rows.locator('td')).toHaveText(['Unassigned', 'Enabled', 'Inspect only', 'Included'])
      await search.fill('OpNoSuchOperation')
      await expect(view.locator('.lab-rules')).toContainText('No match')
      await search.fill('')
      await view.getByRole('combobox', { name: 'Browse' }).selectOption('all')
      await button(view, 'Next').click()
      await expect(view.locator('.lab-rule-pages')).toContainText('13–24 of 256')
      const previous = button(view, 'Previous')
      await previous.press('Enter')
      await expect(previous).toBeFocused()
      await expect(previous).toHaveAttribute('aria-disabled', 'true')
      await previous.press('Space')
      await expect(view.locator('.lab-rule-pages')).toContainText('1–12 of 256')
      await search.fill('CheckSequenceVerify')
      await expect(rows).toHaveCount(1)
      await expect(rows).toContainText('OpCheckSequenceVerify')
      await disclosure.press('Space')
      await view.locator('#lab-main').fill('02 db e1 e0 a6')
      await button(view, 'Decode script').click()
      const reading = view.locator('.lab-reading')
      await expect(reading).toContainText(fourteen ? 'Enabled in Testnet 14 rules' : 'Unassigned on Testnet 10')
      await expect(reading).toContainText('Inspection only in Covex')
      await expect(reading.locator('.lab-helper')).toHaveCount(fourteen ? 1 : 0)
      await frame(page, view, id + '-decoded')
      for (const [tab, sample, submit, method] of [['journal', 'Current format', 'Read journal', 'record-inspection'],
        ['replay', 'Model example', 'Review history', 'local-credit-model']]) {
        await view.locator('a[href="/lab#' + tab + '"]').click()
        await disclosure.click()
        await expect(view.locator('.lab-rules')).toContainText(target + ' is the selected review profile')
        await button(view, sample).click()
        await button(view, submit).click()
        await expect(reading).toContainText('Unverified')
        await frame(page, view, id + '-' + tab)
        await reading.locator('.lab-export summary').click()
        const summary = JSON.parse(await reading.locator('.lab-export pre').textContent())
        assert.equal(summary.references.vprog.method, method)
        assert.equal(summary.references.release.network, id)
        assert.equal(summary.selectedProfile, id)
        assert.equal(summary.references.vprog.deploymentVerified, false)
        for (const key of ['nativeExecuted','guestExecutionVerified','proofVerified','actionAuthorized','settled']) {
          assert.equal(summary[key], false)
        }
      }
      await view.locator('a[href="/lab#script"]').click()
    }
  } finally { await context.close() }
}

try {
  for (const viewport of [[320, 670], [768, 1024], [1440, 900]]) await test(...viewport)
  assert.equal(evidence.states.length, 24)
  assert.equal(evidence.denied, 0)
  assert.equal(evidence.errors, 0)
  evidence.passed = true
} finally {
  await browser.close()
  writeFileSync(join(out, 'report.json'), JSON.stringify(evidence, null, 2) + '\n')
}
console.log(JSON.stringify({ engine, states: evidence.states.length, passed: evidence.passed }))
