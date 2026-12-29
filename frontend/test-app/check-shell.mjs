// From frontend in a private loopback-only Linux namespace:
// node test-app/check-shell.mjs --evidence /absolute/new-directory --production-dist /absolute/site-dist [--full]
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, X509Certificate } from 'node:crypto'
import { existsSync, readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import https from 'node:https'
import { isAbsolute, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { chromium, expect } from '@playwright/test'
import { ORIGIN, ROUTES, THEME_KEY, WARNING, identity, verifyStatus } from './environment.js'
import { readEditable } from '../src/lib/editableSource.js'

const { values } = parseArgs({ options: {
  evidence: { type: 'string' }, 'production-dist': { type: 'string' }, full: { type: 'boolean' },
  lab: { type: 'boolean' }, 'lab-only': { type: 'boolean' }, 'hosts-only': { type: 'boolean' },
  workspace: { type: 'boolean' }, 'workspace-only': { type: 'boolean' }, transfer: { type: 'boolean' },
  elements: { type: 'boolean' }, 'elements-only': { type: 'boolean' },
  'test-dist': { type: 'string' }, 'preview-only': { type: 'boolean' },
} })
assert.deepEqual(Object.keys(networkInterfaces()), ['lo'], 'Run inside a fresh loopback-only network namespace')
const out = values.evidence
const sibling = values['production-dist']
assert.ok(out && isAbsolute(out) && sibling && isAbsolute(sibling))
const frontend = fileURLToPath(new URL('../', import.meta.url))
const dist = values['test-dist'] ?? join(frontend, 'dist-test')
assert.ok(isAbsolute(dist) && dist !== sibling)
const suiteOnly = ['hosts-only', 'lab-only', 'workspace-only', 'elements-only', 'preview-only'].filter(option => values[option])
assert.ok(suiteOnly.length <= 1 && (!suiteOnly.length || !(values.full || values.lab || values.workspace || values.elements || values.transfer)),
  'Select one isolated suite or extend the normal shell run')
const release = JSON.parse(readFileSync(join(dist, 'release.json')))
assert.deepEqual(release, identity(release.revision))
assert.ok(existsSync(join(sibling, 'index.html')))
mkdirSync(out, { mode: 0o700 })
const record = {
  revision: release.revision, engine: values['hosts-only'] ? 'tls' : 'chromium', emulated: true, isolated: true,
  mode: readFileSync(join(dist, 'index.html'), 'utf8').match(/name="covex-build" content="(\w+)"/)?.[1],
  views: [], checks: [], failures: [], requests: {}, providerReads: 0, passed: false,
}
const addresses = new Set(['/release.json', '/manifest.webmanifest', '/covex-test.svg', '/preview.html', '/api/identity',
  '/api/status', ...Object.keys(ROUTES)])
const write = () => writeFileSync(join(out, 'report.json'), JSON.stringify(record, null, 2) + '\n')
const folder = mkdtempSync('/tmp/covex-shell-')
const ready = join(folder, 'ready.json')
const worker = spawn('python3', ['-IB', join(frontend, '../scripts/test-host-local.py'), '--dist', dist,
  '--production-dist', sibling, '--revision', release.revision, '--ready', ready], { stdio: 'inherit' })
const stopped = new Promise(resolve => worker.once('exit', resolve))
let browser

// Compare the actual bytes of both frontends without running the sibling's JS.
// Requests use a pinned TLS chain, explicit SNI and loopback, with no redirects.
async function hostPair({ ip, httpsPort, caFile }) {
  const request = (host, path, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
    const req = https.request({
      hostname: ip, port: httpsPort, path, servername: host, ca: readFileSync(caFile), timeout: 5000,
      method, headers: { Host: host, ...headers }, agent: false,
    }, response => {
      const blocks = []
      response.on('data', chunk => blocks.push(chunk))
      response.on('error', reject)
      response.on('end', () => resolve({ code: response.statusCode, headers: response.headers, data: Buffer.concat(blocks) }))
    })
    req.on('timeout', () => req.destroy(new Error('Local TLS timeout')))
    req.on('error', reject)
    req.end()
  })
  const test = new URL(ORIGIN).hostname
  const site = 'covex.studio'
  const application = readFileSync(join(dist, 'index.html'))
  const production = readFileSync(join(sibling, 'index.html'))
  assert.ok(!application.equals(production), 'The sibling must be a separate application')
  record.profiles = {}
  for (const [name, host, expected] of [['control', site, production], ['test', test, application]]) {
    const response = await request(host, '/')
    assert.equal(response.code, 200)
    assert.ok(response.data.equals(expected))
    assert.equal(response.headers['set-cookie'], undefined)
    assert.equal(response.headers['referrer-policy'], 'no-referrer')
    assert.equal(response.headers['cache-control'], 'no-store')
    if (name === 'test') assert.equal(response.headers['x-covex-test-revision'], release.revision)
    else {
      assert.equal(response.headers['x-covex-rehearsal'], 'offline')
      assert.equal(response.headers['x-covex-test-revision'], undefined)
    }
    record.profiles[name] = createHash('sha256').update(response.data).digest('hex')
  }
  for (const route of ['/api/identity', '/api/health', '/api/status']) {
    assert.equal((await request(site, route)).code, 503)
    const result = await request(test, route)
    assert.equal(result.code, 200)
    const payload = JSON.parse(result.data)
    if (route === '/api/status') assert.equal(verifyStatus(release.revision, release, payload).ok, true)
    else assert.deepEqual(payload, release)
    assert.equal(result.headers['access-control-allow-origin'], undefined)
    assert.equal(result.headers['set-cookie'], undefined)
    assert.equal(result.headers['cache-control'], 'no-store')
    for (const headers of [{ Origin: 'https://' + site }, { 'Sec-Fetch-Site': 'same-site' },
      { Cookie: 'synthetic_canary=denied' }, { Origin: 'null' }]) {
      const reply = await request(test, route, headers)
      assert.equal(reply.code, 403)
      assert.equal(reply.headers['access-control-allow-origin'], undefined)
      assert.equal(reply.headers['x-robots-tag'], 'noindex, nofollow')
    }
    assert.equal((await request(test, route, {}, 'POST')).code, 405)
    assert.equal((await request(test, route + '?network=simnet')).code, 400)
  }
  for (const path of ['/sitemap.xml', '/sw.js', '/api/profile', '/api/ws', '/api/identity/', '/unsupported']) {
    const result = await request(test, path)
    assert.equal(result.code, 404)
    assert.equal(result.headers['x-robots-tag'], 'noindex, nofollow')
    assert.ok(!result.data.equals(application))
  }
  for (const host of ['other.invalid', site]) assert.equal((await request(test, '/', { Host: host })).code, 421)
  const frame = await request(test, '/preview.html', { 'Sec-Fetch-Dest': 'iframe' })
  assert.equal(frame.code, 200)
  assert.ok(frame.data.equals(readFileSync(join(dist, 'preview.html'))))
  assert.match(frame.headers['content-security-policy'], /sandbox allow-scripts;/)
  assert.doesNotMatch(frame.headers['content-security-policy'], /allow-same-origin|allow-popups|allow-forms|allow-top-navigation/)
  assert.match(frame.headers['content-security-policy'], /connect-src 'none'/)
  assert.equal((await request(test, '/preview.html')).code, 403)
  const after = await request(site, '/')
  assert.ok(after.data.equals(production))
  record.checks.push('controlled HTTPS siblings, pinned bytes, identity and status schemas, request isolation, opaque preview policy')
}

async function boot() {
  const end = Date.now() + 20000
  while (!existsSync(ready)) {
    assert.equal(worker.exitCode, null, 'Private HTTPS fixture failed')
    assert.ok(Date.now() < end, 'Private HTTPS fixture did not start')
    await sleep(50)
  }
  const startup = JSON.parse(readFileSync(ready))
  assert.equal(startup.revision, release.revision)
  assert.equal(startup.ip, '127.0.0.1')
  await hostPair(startup)
  if (values['hosts-only']) return
  const certificate = new X509Certificate(readFileSync(startup.caFile))
  assert.ok(certificate.checkHost('test.covex.studio') && certificate.checkHost('covex.studio'))
  const pin = createHash('sha256').update(certificate.publicKey.export({ type: 'spki', format: 'der' })).digest('base64')
  const local = startup.ip + ':' + startup.httpsPort
  browser = await chromium.launch({ args: [
    '--disable-background-networking', '--no-proxy-server', '--ignore-certificate-errors-spki-list=' + pin,
    '--host-resolver-rules=MAP test.covex.studio ' + local + ', MAP covex.studio ' + local + ', MAP * ~NOTFOUND',
  ] })
  record.browser = browser.version()
}

async function siblingState() {
  // The actual production bundle is served by the read-only local control.
  // Leave its scripts disabled while testing the two browser storage origins.
  const context = await browser.newContext({ javaScriptEnabled: false })
  const site = 'https://covex.studio'
  try {
    const page = await context.newPage()
    const requests = []
    page.on('request', request => {
      requests.push(request)
      if (![site, ORIGIN].includes(new URL(request.url()).origin)) record.failures.push('unexpected sibling origin')
    })
    for (const [origin, value] of [[site, 'control'], [ORIGIN, 'test']]) {
      await context.addCookies([{
        name: '__Host-covex-canary', value, url: origin + '/', secure: true, httpOnly: true, sameSite: 'Strict',
      }])
      const reply = await page.goto(origin + '/')
      assert.equal(reply.status(), 200)
      assert.equal(reply.headers()['referrer-policy'], 'no-referrer')
      const previous = await page.evaluate(marker => {
        const before = [localStorage.getItem('private_canary'), sessionStorage.getItem('private_canary')]
        localStorage.setItem('private_canary', marker)
        sessionStorage.setItem('private_canary', marker)
        return before
      }, value)
      assert.deepEqual(previous, [null, null])
    }
    // Playwright's context.cookies(URL) filters by suffix, even for an
    // exact-host cookie. Check the browser's own URL filter, then verify the
    // actual Cookie header on each document request as well.
    const protocol = await context.newCDPSession(page)
    assert.equal((await context.cookies()).length, 2)
    record.cookieScopes = []
    for (const [origin, value] of [[site, 'control'], [ORIGIN, 'test']]) {
      await page.goto(origin + '/')
      const { cookies } = await protocol.send('Network.getCookies', { urls: [origin + '/'] })
      record.cookieScopes.push([origin, cookies.map(({ name, domain, path }) => [name, domain, path])])
      assert.equal(cookies.length, 1)
      assert.equal(cookies[0].value, value)
      assert.equal(cookies[0].domain, new URL(origin).hostname)
      assert.equal(cookies[0].secure && cookies[0].httpOnly && cookies[0].sameSite === 'Strict', true)
      const state = await page.evaluate(() => [localStorage.getItem('private_canary'), sessionStorage.getItem('private_canary')])
      assert.deepEqual(state, [value, value])
    }
    for (const request of requests) {
      const expected = new URL(request.url()).origin === site ? 'control' : 'test'
      const cookie = (await request.allHeaders()).cookie
      if (cookie !== undefined || request.isNavigationRequest()) assert.equal(cookie, '__Host-covex-canary=' + expected)
    }
    assert.equal(context.serviceWorkers().length, 0)
    record.checks.push('isolated sibling document requests, host-only cookies, session and local storage with scripts disabled')
  } finally { await context.close() }
}

async function newPage(width, height, theme, reduced) {
  const context = await browser.newContext({
    viewport: { width, height }, hasTouch: width < 800, colorScheme: theme, reducedMotion: reduced ? 'reduce' : 'no-preference',
  })
  // Simulate installed providers with inert sentinels. An attempted read is a failure.
  await context.exposeBinding('__unexpectedRead', () => { record.providerReads++ })
  await context.addInitScript(() => {
    if (location.host !== 'test.covex.studio') return
    for (const name of ['kasware', 'kaspa', 'covexWallet', 'ethereum', 'kaspium']) {
      Object.defineProperty(window, name, { configurable: true, get() {
        window.__unexpectedRead()
        return undefined
      } })
    }
  })
  const page = await context.newPage()
  page.on('pageerror', () => record.failures.push('pageerror'))
  page.on('websocket', () => record.failures.push('unexpected socket'))
  page.on('request', request => {
    const { origin, pathname } = new URL(request.url())
    if (origin !== ORIGIN || request.method() !== 'GET' || (!addresses.has(pathname) && !pathname.startsWith('/assets/'))) {
      record.failures.push('unexpected request')
      return
    }
    const key = pathname.startsWith('/assets/') ? 'asset' : pathname
    record.requests[key] = (record.requests[key] || 0) + 1
  })
  return page
}

async function visit(page, route, theme) {
  const status = page.waitForResponse(response => response.url() === ORIGIN + '/api/status').catch(() => null)
  const response = await page.goto(ORIGIN + route)
  assert.equal(response.status(), 200)
  assert.match(response.headers()['x-robots-tag'], /noindex/i)
  assert.equal(await page.title(), 'Covex')
  await expect(page.locator('#test-workspace')).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
  await expect(page.locator('.tc-band p')).toHaveText(WARNING)
  await expect(page.locator('.tc-states')).toHaveText('TestLocal simulationNo nodeNo wallet')
  await expect(page.locator('.tc-brand')).toHaveText('Covex Test')
  assert.equal((await status)?.status(), 200)
  await page.evaluate(() => document.fonts.ready)
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await expect(page.locator('.tc-states')).toHaveText('TestLocal simulationNo nodeNo wallet')
}

async function capture(page, name) {
  const filename = name + '.png'
  const metrics = await page.evaluate(() => {
    const header = document.querySelector('.tc-header')
    const states = document.querySelector('.tc-states')
    const rect = element => {
      const { x, y, width, height } = element.getBoundingClientRect()
      return { x, y, width, height }
    }
    const actions = [...header.querySelectorAll('a,button')].filter(el => el.getClientRects().length)
    return {
      width: document.documentElement.clientWidth, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      header: rect(header), states: rect(states), actions: actions.map(el => {
        const { x, y, width, height } = rect(el)
        return { label: el.innerText, x, y, width, height,
          hit: el.contains(document.elementFromPoint(x + width / 2, y + height / 2)) }
      }),
    }
  })
  await page.screenshot({ path: join(out, filename) })
  record.views.push({ filename, route: new URL(page.url()).pathname, ...metrics })
  if (metrics.overflow > 0) record.failures.push(filename + ' overflow')
  for (const action of metrics.actions) {
    if (!action.hit || action.height < 44 || action.x < 0 || action.x + action.width > metrics.width + .01) {
      record.failures.push(filename + ' action ' + action.label)
    }
  }
  write()
}

async function sweep() {
  const viewports = values.full ? [[320, 568], [390, 844], [768, 1024], [1024, 768], [1440, 900]] : [[390, 844], [1440, 900]]
  for (const [width, height] of viewports) {
    for (const theme of ['dark', 'light']) {
      const page = await newPage(width, height, theme, theme === 'light')
      try {
        for (const route of Object.keys(ROUTES)) {
          // A cold route requests identity and status together. Respect the
          // real 8/s diagnostic rate limit even on fast loopback renderers.
          await sleep(300)
          await visit(page, route, theme)
          await capture(page, theme + '-' + width + '-' + (route.slice(1) || 'home'))
        }
        assert.equal((await page.context().cookies()).length, 0)
        assert.equal(page.context().serviceWorkers().length, 0)
        const keys = await page.evaluate(() => Object.keys(localStorage))
        assert.ok(keys.every(key => /^covex[.:]test[.:]/i.test(key)), 'Unexpected storage namespace')
      } finally { await page.context().close() }
    }
  }
  record.checks.push('direct routes, both themes, provider sentinels, local surface, storage, header hit tests')
}

async function interact() {
  const page = await newPage(320, 568, 'dark', true)
  try {
    await visit(page, '/?network=testnet-14&connect=1', 'dark')
    assert.equal(page.url(), ORIGIN + '/')
    await page.keyboard.press('Tab')
    await expect(page.locator('.tc-skip')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.locator('#test-workspace')).toBeFocused()
    const menu = page.getByRole('button', { name: 'Menu' })
    const panel = page.getByRole('dialog', { name: 'Workspace menu' })
    await menu.tap()
    await expect(panel).toBeVisible()
    await page.screenshot({ path: join(out, 'phone-menu.png') })
    await page.keyboard.press('Escape')
    await expect(menu).toBeFocused()
    await page.keyboard.press('Space')
    await panel.getByRole('link', { name: 'Build', exact: true }).click()
    await expect(page.locator('#test-workspace')).toBeFocused()
    await expect(page).toHaveURL(ORIGIN + '/build')
    await page.goBack()
    await expect(page).toHaveURL(ORIGIN + '/')
    await page.locator('.tc-actions').getByRole('button', { name: 'Light mode' }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    assert.equal(await page.evaluate(key => localStorage.getItem(key), THEME_KEY), 'light')
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await menu.tap()
    await panel.getByRole('button', { name: 'Back to Covex' }).click()
    const leave = page.getByRole('dialog', { name: 'Open Covex?' })
    await expect(leave).toContainText('real KAS')
    const external = leave.getByRole('link')
    await expect(external).toHaveAttribute('href', 'https://covex.studio/')
    await expect(external).toHaveAttribute('rel', 'noopener noreferrer')
    await expect(external).toHaveAttribute('referrerpolicy', 'no-referrer')
    await page.screenshot({ path: join(out, 'phone-leave.png') })
    await page.keyboard.press('Escape')
    await expect(menu).toBeFocused()
    record.checks.push('cold query, skip link, focus restoration, history, theme persistence, deliberate return')
  } finally { await page.context().close() }
}

async function capturedElementCheck() {
  const page = await newPage(390, 844, 'dark', true)
  try {
    await visit(page, '/studio', 'dark')
    await page.getByTestId('test-html').fill([
      '<div id="box"><span class="value">one</span></div>',
      '<p>Visible value: <span class="value">two</span></p>',
      '<p>Saved reference: <output id="echo"></output></p>',
      '<button id="dynamic">Update visible value</button>',
    ].join('\n'))
    await page.getByRole('button', { name: 'JavaScript', exact: true }).click()
    await page.getByTestId('test-js').fill([
      'const first = document.querySelector(".value")',
      'const alias = first',
      'document.getElementById("box").textContent = "cleared"',
      'first.textContent = "changed"',
      'document.getElementById("echo").textContent = alias.textContent',
      'document.getElementById("dynamic").onclick = () => {',
      '  document.querySelector(".value").textContent = "fresh"',
      '  document.getElementById("echo").textContent = first.textContent',
      '}',
    ].join('\n'))
    await page.getByRole('button', { name: 'Run preview', exact: true }).click()
    const frame = page.frameLocator('.tc-preview-frame')
    await expect(frame.locator('#box')).toHaveText('cleared')
    await page.locator('.tc-preview-frame').scrollIntoViewIfNeeded()
    const snapshot = async () => ({ visible: await frame.locator('.value').textContent(), saved: await frame.locator('#echo').textContent() })
    record.detached = { beforeClick: await snapshot() }
    await page.screenshot({ path: join(out, 'preview-detached.png') })
    await frame.getByRole('button', { name: 'Update visible value' }).click()
    record.detached.afterClick = await snapshot()
    await page.screenshot({ path: join(out, 'preview-dynamic.png') })
    assert.deepEqual(record.detached, {
      beforeClick: { visible: 'two', saved: 'changed' },
      afterClick: { visible: 'fresh', saved: 'changed' },
    })
    record.checks.push('captured DOM element and alias remain bound after detachment, new queries resolve current elements')
  } finally { await page.context().close() }
}

async function editorChecks(page) {
  const name = page.getByTestId('test-project-name')
  const workspace = page.locator('#test-workspace')
  await name.fill('Offline color study')
  await workspace.getByRole('link', { name: 'Rules', exact: true }).click()
  await page.getByTestId('test-rules').fill('7 OpEqual')
  await workspace.getByRole('button', { name: 'Compile script' }).click()
  await expect(page.getByTestId('compiled-script')).toHaveText('5787')
  for (const [argument, verdict] of [['7', 'Allowed'], ['8', 'Refused']]) {
    await workspace.getByLabel('Starting number').fill(argument)
    await workspace.getByRole('button', { name: 'Run simulation' }).click()
    await expect(workspace.locator('.wk-result')).toContainText(verdict + ' by the model')
    await workspace.getByRole('button', { name: 'Keep this check' }).click()
  }
  await workspace.getByRole('link', { name: 'Source', exact: true }).click()
  const edit = async (id, tab, text) => {
    const field = page.getByTestId('test-' + id)
    if (!await field.isVisible()) await workspace.getByRole('button', { name: tab, exact: true }).click()
    await field.fill(text)
  }
  const html = '<button id="sample">Show state</button><output id="result">Ready</output>'
  const css = 'button { color: #0c362f; background: #d7fff1; }'
  const js = [
    'const output = document.getElementById("result")',
    'const action = document.querySelector("#sample")',
    'let count = 0',
    'action.addEventListener("click", () => { count++; output.textContent = "Local " + count })',
  ].join('\n')
  await edit('html', 'HTML', html)
  await edit('css', 'CSS', css)
  await edit('js', 'JavaScript', js)
  const run = page.getByRole('button', { name: 'Run preview', exact: true })
  await run.click()
  const frame = page.frameLocator('.tc-preview-frame')
  await expect(page.locator('.tc-preview')).toContainText('Local preview with sample data')
  await expect(page.locator('.tc-preview-frame')).toHaveAttribute('sandbox', 'allow-scripts')
  const show = frame.getByRole('button', { name: 'Show state' })
  await expect(show).toHaveCSS('color', 'rgb(12, 54, 47)')
  await show.click()
  await show.click()
  await expect(frame.locator('#result')).toHaveText('Local 2')
  const preview = page.frames().find(item => item.url() === ORIGIN + '/preview.html')
  assert.ok(preview)
  const sandbox = await preview.evaluate(() => {
    const blocked = read => { try { read(); return false } catch { return true } }
    return { origin: window.origin, host: blocked(() => parent.document), storage: blocked(() => localStorage.length) }
  })
  assert.deepEqual(sandbox, { origin: 'null', host: true, storage: true })
  await page.screenshot({ path: join(out, 'phone-preview.png') })
  await edit('js', 'JavaScript', 'document.getElementById("result").textContent = mock.state + " " + mock.amount')
  await expect(page.locator('.tc-preview-frame')).toHaveCount(0)
  await page.getByLabel('Sample state', { exact: true }).fill('Open')
  await page.getByLabel('Sample amount', { exact: true }).fill('0.22004000')
  await run.click()
  await expect(frame.locator('#result')).toHaveText('Open 0.22004000')
  await page.getByLabel('Sample amount', { exact: true }).fill('0.220040001')
  await expect(page.locator('.tc-preview-frame')).toHaveCount(0)
  await run.click()
  await expect(page.locator('.tc-preview [role=alert]')).toContainText('up to eight places')
  await page.getByLabel('Sample amount', { exact: true }).fill('0.22004000')
  await edit('js', 'JavaScript', 'while(false){}')
  await expect(page.locator('.tc-preview-frame')).toHaveCount(0)
  await run.click()
  await expect(page.locator('.tc-preview [role=alert]')).toContainText('simple text assignments')
  await edit('js', 'JavaScript', js)
  await edit('html', 'HTML', '<a href="/activity">Open activity</a>')
  await run.click()
  await expect(page.locator('.tc-preview [role=alert]')).toContainText('Remove links')
  await edit('html', 'HTML', html)
  await edit('css', 'CSS', 'body { background:url(/status) }')
  await run.click()
  await expect(page.locator('.tc-preview [role=alert]')).toContainText('Use local CSS')
  await edit('css', 'CSS', css)
  await expect(name).toHaveValue('Offline color study')
  const downloads = []
  page.on('download', file => downloads.push(file))
  const leave = page.getByRole('dialog', { name: 'Open Covex?' })
  const transfer = page.getByRole('dialog', { name: 'Review editable project' })
  const action = transfer.getByRole('button', { name: 'Download editable project' })
  const openTransfer = async () => {
    await leave.getByRole('button', { name: 'Export project' }).click()
    await expect(transfer).toBeVisible()
    await expect(transfer).toContainText('Offline color study')
    await expect(action).toBeDisabled()
    await expect(transfer.getByRole('checkbox')).not.toBeChecked()
    assert.equal(downloads.length, 0)
  }
  await page.getByRole('button', { name: 'Menu' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Back to Covex' }).click()
  await openTransfer()
  await transfer.getByRole('checkbox').check()
  await page.keyboard.press('Escape')
  await expect(transfer).toHaveCount(0)
  await expect(leave).toBeVisible()
  await openTransfer()
  await transfer.locator('summary').click()
  await expect(transfer.locator('pre')).toContainText('Show state')
  await transfer.locator('summary').click()
  await transfer.getByRole('checkbox').check()
  await expect(action).toBeEnabled()
  await page.screenshot({ path: join(out, 'phone-export-review.png') })
  const download = page.waitForEvent('download')
  await action.click()
  const file = await download
  assert.equal(await file.failure(), null)
  await expect(transfer).toHaveCount(0)
  assert.equal(downloads.length, 1)
  const serialized = readFileSync(await file.path(), 'utf8')
  const { project, checksum } = readEditable(serialized)
  assert.equal(project.name, 'Offline color study')
  assert.deepEqual(project.program, { language: 'script', source: '7 OpEqual' })
  assert.deepEqual(project.cases, [
    { name: 'Input 7', argument: '7', expected: 'allow' },
    { name: 'Input 8', argument: '8', expected: 'refuse' },
  ])
  assert.equal(project.files['index.html'].text, html)
  assert.equal(project.files['style.css'].text, css)
  assert.equal(project.files['app.js'].text, js)
  assert.ok(!serialized.includes('https://covex.studio') && !serialized.includes('private_canary'))
  writeFileSync(join(out, 'offline-color-study.editable.json'), serialized, { flag: 'wx', mode: 0o600 })
  record.transfer = { checksum, sha256: createHash('sha256').update(serialized).digest('hex') }
  await file.delete()
  await leave.getByRole('button', { name: 'Stay here' }).click()
  await expect(name).toHaveValue('Offline color study')
  record.checks.push('offline source editing, opaque preview, exact sample values, unsupported scripts, CSS and markup',
    'leave confirmation, cancel without download, fresh transfer review and byte-exact public files')
}

// Optional real browser round trip with the two current release artifacts.
// Both DNS entries resolve only to the loopback server and all application
// writes, API calls and sockets on the production-profile side stay blocked.
async function roundTrip() {
  const site = 'https://covex.studio'
  const packet = join(out, 'offline-color-study.editable.json')
  const returned = join(out, 'studio-copy.editable.json')
  const original = readFileSync(packet)
  const backup = JSON.stringify({ address: 'fictional-address', network: 'mainnet',
    redeem_kind: 'singlesig', redeem_script_hex: '51' })
  const incompatible = original.toString('utf8').replace('"script"', '"unsupported"')
  const refused = [[backup, 'A recovery package must stay with its original network'],
    [incompatible, 'Open an editable source project']]
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
  try {
    const errors = []
    await context.addInitScript(() => {
      if (typeof ServiceWorkerContainer !== 'undefined' &&
        Object.getOwnPropertyDescriptor(ServiceWorkerContainer.prototype, 'register')?.writable) {
        Object.defineProperty(ServiceWorkerContainer.prototype, 'register', {
          value: async () => { throw Error('Local rehearsal disallows worker installation.') },
          configurable: false, writable: false,
        })
      }
    })
    await context.routeWebSocket('**/*', socket => socket.close())
    await context.route('**/*', request => {
      const { origin, pathname } = new URL(request.request().url())
      if (!['GET', 'HEAD'].includes(request.request().method())) {
        errors.push('write')
        return request.abort()
      }
      if (origin !== site || /^\/(?:api|ws)(?:\/|$)/.test(pathname)) {
        return request.fulfill({ status: 503, json: { ok: false } })
      }
      if (/^\/dag(?:\/|$)/.test(pathname)) return request.fulfill({ status: 404, body: '' })
      return request.continue()
    })
    const page = await context.newPage()
    page.on('pageerror', () => errors.push('pageerror'))
    const response = await page.goto(site + '/studio?import=1')
    assert.equal(response.status(), 200)
    assert.equal(response.headers()['x-covex-rehearsal'], 'offline')
    const modal = page.getByRole('dialog', { name: 'Import project' })
    const picker = modal.getByLabel('Studio project (.json)')
    const inspect = modal.getByRole('button', { name: 'Import copy' })
    const approve = modal.getByRole('button', { name: 'Import as new draft' })
    for (const [text, reason] of refused) {
      await picker.setInputFiles({ name: 'refuse.json', mimeType: 'application/json', buffer: Buffer.from(text) })
      await inspect.click()
      await expect(modal.getByRole('alert')).toContainText(reason)
      await expect(approve).toHaveCount(0)
    }
    await picker.setInputFiles(packet)
    await inspect.click()
    await expect(approve).toBeDisabled()
    await modal.locator('summary').filter({ hasText: 'Public checks' }).click()
    await expect(modal).toContainText('Input 7')
    await expect(modal).toContainText('Input 8')
    await page.screenshot({ path: join(out, 'studio-input-review.png') })
    await modal.getByRole('checkbox').check()
    await approve.click()
    await expect(page).toHaveURL(/\/studio\/w\/local-[a-f0-9]{32}$/)
    await expect(page.locator('.local-tabs button[aria-pressed=true]')).toHaveText('Code')
    await expect(page.locator('.local-studio iframe')).toHaveCount(0)
    await page.locator('.local-tabs').getByRole('button', { name: 'Source' }).click()
    const review = page.locator('.local-inspect')
    await review.locator('summary').click()
    await review.getByRole('button', { name: 'Assemble locally' }).click()
    await expect(review.getByRole('status')).toContainText('Local Kaspa assembler')
    await expect(review.getByRole('status')).toContainText('execution unchecked')
    await expect(review.locator('code').first()).toHaveText('5787')
    await expect(review.getByRole('button', { name: /fund|review in Build/i })).toHaveCount(0)
    await page.screenshot({ path: join(out, 'studio-local-inspection.png') })
    await page.getByRole('button', { name: 'Export editable project' }).click()
    const download = page.getByRole('dialog', { name: 'Export editable project' })
    const accept = download.getByRole('button', { name: 'Download editable project' })
    await expect(accept).toBeDisabled()
    await download.getByRole('checkbox').check()
    const [file] = await Promise.all([page.waitForEvent('download'), accept.click()])
    assert.equal(await file.failure(), null)
    const archived = readFileSync(await file.path())
    assert.ok(original.equals(archived), 'Studio changed the transferred source')
    writeFileSync(returned, archived, { flag: 'wx', mode: 0o600 })
    record.transfer.returnSha256 = createHash('sha256').update(archived).digest('hex')
    assert.equal(context.serviceWorkers().length, 0)
    assert.deepEqual(errors, [])
  } finally { await context.close() }

  const page = await newPage(390, 844, 'dark', true)
  try {
    await visit(page, '/', 'dark')
    const picker = page.locator('input[aria-label="Editable project file"]')
    for (const [text, reason] of refused) {
      await picker.setInputFiles({ name: 'refuse.json', mimeType: 'application/json', buffer: Buffer.from(text) })
      await expect(page.getByRole('alert')).toContainText(reason)
      await expect(page.getByRole('dialog')).toHaveCount(0)
    }
    await picker.setInputFiles(returned)
    const modal = page.getByRole('dialog', { name: 'Review incoming source' })
    const proceed = modal.getByRole('button', { name: 'Import as new draft' })
    await expect(proceed).toBeDisabled()
    await modal.getByRole('checkbox').check()
    await proceed.click()
    await expect(page).toHaveURL(ORIGIN + '/build')
    await expect(page.getByTestId('test-rules')).toHaveValue('7 OpEqual')
    await expect(page.getByTestId('compiled-script')).toHaveCount(0)
    await page.getByRole('button', { name: 'Compile script' }).click()
    await expect(page.getByTestId('compiled-script')).toHaveText('5787')
    await page.getByRole('button', { name: 'Run saved checks' }).click()
    const checks = page.getByRole('region', { name: 'Public checks' })
    await expect(checks.locator('strong')).toHaveText([/Matched/, /Matched/])
    await checks.scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(out, 'test-return-checks.png') })
    record.checks.push('two-way source transfer, refusal of recovery and incompatible source, independent local assembly and two numerical model outcomes')
  } finally { await page.context().close() }
}

async function impair() {
  const page = await newPage(390, 844, 'dark', true)
  try {
    for (const item of ['/release.json', '/manifest.webmanifest']) {
      await page.route(ORIGIN + item, route => route.fulfill({
        status: 200, contentType: item.endsWith('.json') ? 'application/json' : 'application/manifest+json',
        json: { ...release, revision: '0'.repeat(40) },
      }))
      const initial = record.requests['/api/identity'] ?? 0
      await page.goto(ORIGIN + '/')
      await expect(page.getByRole('alert')).toContainText('could not be verified')
      assert.equal(await page.locator('#test-workspace').count(), 0)
      assert.equal(record.requests['/api/identity'] ?? 0, initial)
      await page.unroute(ORIGIN + item)
    }
    await page.route(ORIGIN + '/api/identity', route => route.fulfill({ json: { ...release, enabledNetworks: ['local', 'simnet'] } }))
    await page.goto(ORIGIN + '/')
    await expect(page.locator('.tc-states')).toContainText('Service identity mismatch')
    await page.unroute(ORIGIN + '/api/identity')
    await page.route(ORIGIN + '/api/**', route => route.fulfill({ status: 503, json: { ok: false } }))
    await page.goto(ORIGIN + '/studio')
    await expect(page.locator('.tc-states')).toContainText('Status service offline')
    await expect(page.locator('#test-workspace')).toBeVisible()
    await capture(page, 'offline-studio')
    await editorChecks(page)
    record.checks.push('stale release, wrong installation, incompatible API, local editor during outage')
  } finally { await page.context().close() }
}

try {
  await boot()
  if (browser && (!suiteOnly.length || values['preview-only'])) await capturedElementCheck()
  if (browser && !suiteOnly.length) {
    await siblingState()
    await interact()
    await impair()
    if (values.transfer) await roundTrip()
    await sweep()
  }
  if (browser && (values.lab || values['lab-only'])) {
    const { checkLab } = await import('./lab/check-lab.mjs')
    await checkLab({ newPage, record, out, revision: release.revision })
  }
  if (browser && (values.workspace || values['workspace-only'])) {
    const { checkWorkspace } = await import('./check-workspace.mjs')
    await checkWorkspace({ newPage, record, out, revision: release.revision })
  }
  if (browser && (values.elements || values['elements-only'])) {
    const { checkElements } = await import('./check-elements.mjs')
    await checkElements({ newPage, record, out, revision: release.revision })
  }
  assert.equal(record.providerReads, 0)
  assert.deepEqual(record.failures, [])
  record.passed = true
  console.log(record.checks, record.views.length + ' captured route views')
} finally {
  await browser?.close()
  worker.kill('SIGTERM')
  await stopped
  rmSync(folder, { recursive: true, force: true })
  write()
}
