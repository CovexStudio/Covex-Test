// Called by check-shell.mjs after it verifies the isolated test host.
// All inputs are public examples. This module creates no servers or browser processes.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { ORIGIN } from '../environment.js'

const panels = [
  ['script', 'Script example', 'Decode script', 'Instruction boundaries', 'Pushed data bytes'],
  ['assets', 'Transfer example', 'Check state', 'Token amounts reconcile', 'Effective threshold'],
  ['journal', 'Current format', 'Read journal', 'Journal layout', 'At byte 288'],
  ['replay', 'Model example', 'Review history', 'Local model replayed', '750'],
  ['observations', 'Disconnected example', 'Check report', 'Connection unconfirmed', 'Disconnected'],
  ['outputs', 'Output example', 'Review outputs', 'Recorded test outputs', '9007199354740994'],
]
const control = (view, name) => view.getByRole('button', { name, exact: true })
const frames = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
const field = view => view.locator('#lab-main')
const result = view => view.locator('#lab-result-heading')

// Check the actual line boxes, including terms inside disclosure labels.
// Full hexadecimal identifiers intentionally wrap in the reading column.
export async function assertLabWords(page, name) {
  const broken = await page.locator('.cv-lab').evaluate(root => {
    const errors = []
    const selector = 'h1,h2,.lab-tabs a,.lab-field-line label,.lab-help,summary,dt,th,.lab-cell-label,.lab-cell-value'
    for (const element of root.querySelectorAll(selector)) {
      if (!element.getClientRects().length || element.closest('thead')?.clientWidth <= 1) continue
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
      for (let text; (text = walker.nextNode());) {
        for (const word of text.data.matchAll(/[A-Za-z0-9‑]+(?:\.[0-9]+)?/g)) {
          if (/^[A-Fa-f0-9]{32,}$/.test(word[0])) continue
          const range = document.createRange()
          range.setStart(text, word.index)
          range.setEnd(text, word.index + word[0].length)
          const lines = [...range.getClientRects()].filter(rect => rect.width > 0)
          if (lines.some(rect => rect.top !== lines[0].top)) errors.push(word[0])
        }
      }
    }
    return errors
  })
  assert.deepEqual(broken, [], name + ' splits visible labels')
}

async function open(page, id) {
  const view = page.locator('.cv-lab')
  const response = await page.goto(ORIGIN + '/lab#' + id)
  assert.equal(response.status(), 200)
  await expect(view.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(view.locator('.lab-tabs [aria-current]')).toHaveAttribute('href', '/lab#' + id)
  await page.evaluate(() => document.fonts.ready)
  await frames(page)
  return view
}

async function frame(view, out, record, name) {
  const page = view.page()
  await frames(page)
  const metrics = await view.evaluate(el => {
    const bounds = node => {
      const { x, y, width, height } = node.getBoundingClientRect()
      return { x, y, width, height }
    }
    const actions = [...el.querySelectorAll('a,button,summary,textarea')].filter(item => item.getClientRects().length)
    return {
      width: document.documentElement.clientWidth, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      viewport: [innerWidth, innerHeight], theme: document.documentElement.dataset.theme,
      actions: actions.map(item => ({ label: item.getAttribute('aria-label') || item.id || item.innerText, ...bounds(item) })),
    }
  })
  const filename = 'lab-' + name + '.png'
  await page.screenshot({ fullPage: true, path: join(out, filename) })
  await assertLabWords(page, filename)
  record.views.push({ filename, route: new URL(page.url()).pathname + new URL(page.url()).hash, ...metrics })
  assert.ok(metrics.overflow <= 0, filename + ' horizontal overflow')
  for (const { label, width, height, x } of metrics.actions) {
    assert.ok(x >= 0 && x + width <= metrics.width + .01, filename + ' ' + label + ' outside layout')
    assert.ok(height >= 44 && width >= 44, filename + ' ' + label + ' target too small')
  }
}

async function exportCheck(view, revision) {
  const section = view.locator('.lab-export')
  await section.locator('summary').click()
  const preview = section.locator('pre')
  const redacted = JSON.parse(await preview.textContent())
  assert.equal(redacted.revision, revision)
  assert.equal(redacted.method, 'static-instructions')
  assert.equal(redacted.input, 'example')
  assert.equal(redacted.facts['Pushed data bytes'], 2)
  assert.equal(redacted.identifiers, undefined)
  for (const field of ['liveVerified', 'proofVerified', 'settled', 'actionAuthorized']) assert.equal(redacted[field], false)
  const ids = section.getByRole('checkbox', { name: 'Include public identifiers' })
  await ids.check()
  assert.match(JSON.parse(await preview.textContent()).identifiers['Script SHA-256'], /^[a-f0-9]{64}$/)
  await ids.uncheck()
  await section.getByRole('checkbox', { name: 'Include measurements' }).uncheck()
  const reviewed = await preview.textContent()
  assert.equal(JSON.parse(reviewed).facts, undefined)
  const waiting = view.page().waitForEvent('download')
  await control(section, 'Download JSON').click()
  const file = await waiting
  assert.equal(await file.failure(), null)
  assert.equal(file.suggestedFilename(), 'covex-test-script.json')
  assert.equal(readFileSync(await file.path(), 'utf8'), reviewed)
  await file.delete()
}

// Exact public receipt of the pinned standalone helper for 51e07551.
// Import it as data. The browser does not invoke a native executable.
export async function inspectNativeReceipt(view, network) {
  const native = {
    schema: 'covex.test.tn14.comparison.v1',
    runs: [false, true].map(enabled => ({
      target: 'testnet-14', mode: 'standalone', budgetScriptUnits: '1000000',
      engineRevision: '546fd3cde8b0d6c3204818e4ec6d19b0649c3297',
      scriptSha256: '2e4c47d412b899bf29c4ae095a1c7fe3269a8b0b21af8a34b73d88540e09a3d1', scriptBytes: 4,
      flags: { pqOpcodes: enabled, sigOpScriptUnits: '100000' },
      outcome: enabled ? 'accepted' : 'rejected', usedScriptUnits: enabled ? '36' : '0',
    })),
  }
  await view.locator('form summary').click()
  await view.locator('input[type=file]').last().setInputFiles({
    name: 'comparison.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(native)),
  })
  await expect(view.locator('#lab-other')).toBeFocused()
  await control(view, 'Decode script').click()
  await expect(result(view)).toContainText('Two matching run configurations')
  await expect(view.locator('.lab-facts')).toContainText('Testnet 14 standalone')
  await expect(view.locator('.lab-facts')).toContainText('accepted · 36 units')
  await view.locator('.lab-export summary').click()
  await view.getByRole('checkbox', { name: 'Include measurements' }).uncheck()
  const redacted = JSON.parse(await view.locator('.lab-export pre').textContent())
  assert.equal(redacted.selectedProfile, network)
  assert.equal(redacted.references.target, 'testnet-14')
  assert.equal(redacted.references.mode, 'standalone')
  assert.equal(redacted.nativeExecuted, false)
  assert.equal(redacted.actionAuthorized, false)
  assert.equal(redacted.facts, undefined)
  await field(view).fill('51')
  await control(view, 'Decode script').click()
  await expect(view.getByRole('alert')).toContainText('digest differs')
  await expect(result(view)).toHaveCount(0)
}

export async function checkObservationUploadLimit(view) {
  const files = view.locator('input[type=file]')
  await expect(files).toHaveCount(2)
  for (const index of [0, 1]) {
    const field = view.locator(index ? '#lab-other' : '#lab-main')
    const original = await field.inputValue()
    // If read first, these invalid UTF-8 bytes would produce a decoding error.
    await files.nth(index).setInputFiles({
      name: 'large.json', mimeType: 'application/json', buffer: Buffer.alloc(8193, 0xff),
    })
    await expect(view.getByRole('alert')).toContainText('at most 8 KiB')
    await expect(field).toHaveValue(original)
    await expect(view.locator('.lab-replace')).toHaveCount(0)
    await field.fill('edited')
    await expect(view.getByRole('alert')).toHaveCount(0)
  }
}

async function checkProfiles(page, record) {
  const ready = page.waitForResponse(response => response.url() === ORIGIN + '/api/status')
  const view = await open(page, 'script')
  await ready
  const connections = []
  page.on('request', request => {
    if (!['font', 'image'].includes(request.resourceType())) connections.push(request.resourceType())
  })
  const nav = page.locator('.tc-header')
  for (const network of ['local', 'testnet-10', 'simnet', 'testnet-14']) {
    if (network !== 'local') {
      await nav.locator('a[href="/status"]').click()
      const selected = page.getByRole('combobox', { name: 'Environment', exact: true })
      await selected.selectOption(network)
      await control(page, 'Switch environment').click()
      await expect(selected).toHaveValue(network)
      await nav.locator('a[href="/lab"]').click()
    }
    await expect(field(view)).toHaveValue('')
    await control(view, 'Flag example').click()
    if (network === 'local' || network === 'testnet-14') await inspectNativeReceipt(view, network)
    else {
      await expect(view.locator('#lab-other')).toHaveCount(0)
      await expect(view).toContainText('Local simulation or Testnet 14')
      await control(view, 'Decode script').click()
      await expect(result(view)).toHaveText('Instruction boundaries')
      await expect(view.locator('.lab-helper')).toHaveCount(0)
    }
  }
  await view.locator('a[href="/lab#observations"]').click()
  await checkObservationUploadLimit(view)
  assert.deepEqual(connections, [])
  record.checks.push('Four selected profiles, standalone target, changed bytes, bounded network files and no data requests')
}

async function checkStatusExpiry(page, record) {
  await page.clock.install()
  const ready = page.waitForResponse(response => response.url() === ORIGIN + '/api/status')
  const view = await open(page, 'observations')
  await ready
  await frames(page)
  await control(view, 'Disconnected example').click()
  await control(view, 'Check report').click()
  await expect(result(view)).toHaveText('Connection unconfirmed')
  await view.locator('a[href="/lab#script"]').click()
  await control(view, 'Script example').click()
  await control(view, 'Decode script').click()
  await expect(result(view)).toHaveText('Instruction boundaries')
  await page.clock.fastForward(62000)
  await expect(page.locator('.tc-band')).toContainText('Refresh status')
  await expect(result(view)).toHaveText('Instruction boundaries')
  await view.locator('.lab-export summary').click()
  await expect(view.locator('.lab-export pre')).toContainText('static-instructions')
  await view.locator('a[href="/lab#observations"]').click()
  await expect(result(view)).toHaveCount(0)
  await expect(view).toContainText('The environment changed')
  record.checks.push('After diagnostics expire, local script remains available and node capture needs a new review')
}

async function exercise(page, record, revision) {
  const view = await open(page, 'script')
  const main = field(view)
  const decode = control(view, 'Decode script')
  await expect(main).toHaveValue('')
  await expect(view.locator('.lab-tabs [aria-current]')).toHaveCount(1)
  await decode.focus()
  await page.keyboard.press('Enter')
  await expect(view.getByRole('alert')).toBeFocused()
  await control(view, 'Script example').press('Space')
  await expect(main).toBeFocused()
  await decode.press('Enter')
  await expect(result(view)).toBeFocused()
  await exportCheck(view, revision)
  await main.fill('4c02ff')
  await expect(result(view)).toHaveCount(0)
  await decode.click()
  await expect(view.getByRole('alert')).toContainText('incomplete')
  await expect(main).toHaveValue('4c02ff')
  await control(view, 'Script example').click()
  await expect(control(view, 'Keep input')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(main).toHaveValue('4c02ff')
  await expect(control(view, 'Script example')).toBeFocused()
  const optional = view.locator('form summary')
  await optional.click()
  const other = view.locator('#lab-other')
  await other.fill('temporary')
  await other.fill('')
  await expect(other).toBeFocused()
  await optional.click()
  const upload = view.locator('input[type=file]').first()
  const send = bytes => upload.setInputFiles({ name: 'public.hex', mimeType: 'text/plain', buffer: Buffer.from(bytes) })
  await send([255])
  await expect(view.getByRole('alert')).toContainText('UTF-8')
  await expect(main).toHaveValue('4c02ff')
  await send('51'.repeat(26))
  await expect(control(view, 'Keep input')).toBeFocused()
  await control(view, 'Use file').click()
  await expect(main).toHaveValue('51'.repeat(26))
  await decode.click()
  await expect(view.locator('tbody tr')).toHaveCount(25)
  await control(view, 'Next').click()
  await expect(view.locator('tbody tr')).toHaveCount(1)
  await expect(view.locator('tbody tr td .lab-cell-value').first()).toHaveText('25')
  await control(view, 'Previous').click()
  await expect(view.locator('tbody tr')).toHaveCount(25)

  // A slow file read must not replace a more recent edit, even on a different lab tab.
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer
    File.prototype.arrayBuffer = async function () {
      const content = await read.call(this)
      await new Promise(resolve => { window.completeRead = resolve })
      return content
    }
  })
  await send('51')
  await page.waitForFunction(() => !!window.completeRead)
  await main.fill('5252')
  await page.evaluate(() => window.completeRead())
  await frames(page)
  await expect(view.locator('.lab-replace')).toHaveCount(0)
  await expect(main).toHaveValue('5252')
  await page.evaluate(() => { delete window.completeRead })
  await send('51')
  await page.waitForFunction(() => !!window.completeRead)
  await view.locator('a[href="/lab#assets"]').click()
  await page.evaluate(() => window.completeRead())
  await frames(page)
  await expect(main).toHaveValue('')
  await view.locator('a[href="/lab#script"]').click()
  await expect(main).toHaveValue('5252')
  await control(view, 'Clear').click()
  await control(view, 'Clear input').click()
  await expect(main).toHaveValue('')
  await expect(main).toBeFocused()
  await expect(view.locator('.lab-replace')).toHaveCount(0)
  record.checks.push('Lab keyboard, focus return, exact download, opt-in identifiers, preserved drafts, late files, pagination')
}

export async function checkLab({ newPage, record, out, revision }) {
  const desktop = await newPage(1440, 900, 'dark', false)
  try {
    desktop.setDefaultTimeout(6000)
    await exercise(desktop, record, revision)
  } finally { await desktop.context().close() }

  const profiles = await newPage(1440, 900, 'dark', true)
  try {
    profiles.setDefaultTimeout(6000)
    await checkProfiles(profiles, record)
  } finally { await profiles.context().close() }

  const expiry = await newPage(1440, 900, 'dark', true)
  try {
    expiry.setDefaultTimeout(6000)
    await checkStatusExpiry(expiry, record)
  } finally { await expiry.context().close() }

  for (const [width, height] of [[320, 568], [390, 844], [768, 1024], [1024, 768], [1440, 900]]) {
    for (const theme of ['dark', 'light']) {
      const page = await newPage(width, height, theme, theme === 'light')
      try {
        page.setDefaultTimeout(6000)
        const view = await open(page, 'script')
        const input = field(view)
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
        for (const [id, sample, submit, title, fact] of panels) {
          const tab = view.locator('a[href="/lab#' + id + '"]')
          if (width < 800) await tab.tap()
          else await tab.click()
          await expect(tab).toHaveAttribute('aria-current', 'page')
          await expect(input).toHaveValue('')
          if (id === 'script') await frame(view, out, record, width + '-' + theme + '-empty')
          await control(view, sample).click()
          await expect(input).toHaveJSProperty('scrollTop', 0)
          await control(view, submit).click()
          await expect(result(view)).toHaveText(title)
          await expect(result(view)).toBeFocused()
          await expect(view.locator('.lab-facts')).toContainText(fact)
          await frame(view, out, record, width + '-' + theme + '-' + id)
        }
        record.checks.push('Lab ' + panels.length + ' tools at ' + width + ' ' + theme)
      } finally { await page.context().close() }
    }
  }
  const offline = await newPage(390, 844, 'dark', true)
  try {
    await offline.route(ORIGIN + '/api/**', route => route.fulfill({ status: 503, json: { ok: false } }))
    const view = await open(offline, 'replay')
    await control(view, 'Journal example').click()
    await control(view, 'Review history').click()
    await expect(result(view)).toHaveText('Journal links agree')
    await frame(view, out, record, 'offline-replay')
    record.checks.push('Local ordered history during service outage')
  } finally { await offline.context().close() }
}
