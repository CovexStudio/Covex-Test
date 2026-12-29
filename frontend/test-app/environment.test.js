import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import {
  APP, NETWORKS, ORIGIN, ROUTES, WARNING, checkService, identity, parseRoute, trustedPage, verifyPage, verifyStatus,
} from './environment.js'
import { allowedModule, forbiddenContent } from './vite.config.js'
import { previewPacket } from './previewProgram.js'

const json = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
const service = json('../../scripts/test-lab-service/fixtures/status.local.json')
const manifest = json('../../scripts/test-lab-service/manifest.json')
const application = json('./public/manifest.webmanifest')
const revision = service.revision
const expected = { ...manifest, revision, ok: true }
function page(href = ORIGIN + '/') {
  const page = { location: new URL(href), isSecureContext: true, navigator: {} }
  page.top = page
  Object.defineProperty(page, 'wallet', { get() { throw new Error('Provider access') } })
  return page
}

function response(path, payload, { contentType, url, status = 200, raw } = {}) {
  const result = new Response(raw ?? JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': contentType ?? (path === '/manifest.webmanifest' ? 'application/manifest+json' : 'application/json') },
  })
  Object.defineProperty(result, 'url', { value: url ?? (ORIGIN + path) })
  return result
}

const fetchFixture = (overrides = {}) => vi.fn(async path => {
  const values = { '/release.json': expected, '/manifest.webmanifest': application, '/api/identity': expected, '/api/status': service, ...overrides }
  expect(Object.hasOwn(values, path)).toBe(true)
  return response(path, values[path])
})

describe('Immutable Covex Test profile', () => {
  it('pins the service, installation, warning and network list to their documented contracts', () => {
    expect(identity(revision)).toEqual(expected)
    expect(APP).toEqual(application)
    expect(application.id).toBe('/covex-test')
    expect(Object.keys(NETWORKS)).toEqual(['local', 'testnet-10', 'testnet-14', 'simnet'])
    expect(WARNING).toBe('Test environment. Use test funds only. Test networks may reset and data may be lost.')
    for (const bad of [null, 0, 'a', 'ABC'.repeat(14), '1'.repeat(39), 'A'.repeat(40), revision + '\n']) {
      expect(() => identity(bad)).toThrow()
    }
  })

  it('rejects unknown origins, embedded copies, insecure contexts and stale workers before any request', async () => {
    const request = fetchFixture()
    for (const origin of ['http://test.covex.studio', 'https://test.covex.studio:9443', 'https://covex.studio',
      'https://staging.covex.studio', 'https://test.covex.studio.example', 'https://user@test.covex.studio']) {
      await expect(verifyPage(page(origin), revision, request)).rejects.toThrow()
    }
    for (const bad of [{ top: {} }, { isSecureContext: false }, { navigator: { serviceWorker: { controller: {} } } }]) {
      await expect(verifyPage(Object.assign(page(), bad), revision, request)).rejects.toThrow()
    }
    expect(request).not.toHaveBeenCalled()
  })

  it('validates static resources separately so an API outage never blocks starting a draft', async () => {
    const request = fetchFixture()
    const hosted = page(ORIGIN + '/lab?network=fake#inspect')
    expect(trustedPage(hosted)).toBe(true)
    await expect(verifyPage(hosted, revision, request)).resolves.toEqual(expected)
    expect(request.mock.calls.map(([path]) => path)).toEqual(['/release.json', '/manifest.webmanifest'])
    const failure = await checkService(revision, undefined, async path => response(path, {}, { status: 503 }))
    expect(failure).toEqual({ service: 'offline', status: null })
    await expect(checkService(revision, undefined, request)).resolves.toEqual({ service: 'ready', status: service })
    expect(request.mock.calls.map(([path]) => path)).toEqual(['/release.json', '/manifest.webmanifest', '/api/identity', '/api/status'])
    for (const [, options] of request.mock.calls) {
      expect(options).toMatchObject({
        method: 'GET', cache: 'no-store', credentials: 'omit', mode: 'same-origin',
        referrerPolicy: 'no-referrer', redirect: 'error',
      })
      expect(options.body).toBeUndefined()
    }
  })

  it('refuses a previously installed worker before a waiting version can claim the document', async () => {
    const request = fetchFixture()
    const hosted = page()
    hosted.navigator.serviceWorker = { controller: null, getRegistrations: async () => [{ waiting: true }] }
    await expect(verifyPage(hosted, revision, request)).rejects.toThrow()
    expect(request).not.toHaveBeenCalled()
    hosted.navigator.serviceWorker.getRegistrations = async () => []
    await expect(verifyPage(hosted, revision, request)).resolves.toEqual(expected)
  })

  it('blocks stale assets, production identities and extra install actions', async () => {
    for (const change of [{ revision: '1'.repeat(40) }, { enabledNetworks: ['local', 'testnet-10'] },
      { defaultNetwork: 'simnet' }, { origin: 'https://covex.studio' }, { ok: false }, { credential: true }]) {
      const request = fetchFixture({ '/release.json': { ...expected, ...change } })
      await expect(verifyPage(page(), revision, request)).rejects.toThrow()
      await expect(checkService(revision, undefined, fetchFixture({ '/api/identity': { ...expected, ...change } })))
        .resolves.toEqual({ service: 'mismatch', status: null })
    }
    for (const change of [{ shortcuts: [] }, { id: '/' }, { scope: '/admin' }, { icons: [] }]) {
      const request = fetchFixture({ '/manifest.webmanifest': { ...application, ...change } })
      await expect(verifyPage(page(), revision, request)).rejects.toThrow()
    }
    const hosted = page()
    const change = verifyPage(hosted, revision, fetchFixture())
    hosted.navigator.serviceWorker = { controller: {} }
    await expect(change).rejects.toThrow()
  })

  it('rejects wrong media types, redirects, oversized documents and duplicate fields', async () => {
    const duplicate = '{"o\\u006b":false,' + JSON.stringify(expected).slice(1)
    for (const options of [{ contentType: 'text/html' }, { url: ORIGIN + '/index.html' }, { raw: ' '.repeat(8193) },
      { raw: duplicate }, { raw: '{' }]) {
      const request = async path => response(path, path === '/api/identity' ? expected : service,
        path === '/api/identity' ? options : {})
      expect(await checkService(revision, undefined, request)).toEqual({ service: 'mismatch', status: null })
    }
  })

  it('bounds time spent on diagnostics and cancels both stale reads on retry', async () => {
    vi.useFakeTimers()
    try {
      const never = vi.fn((path, { signal }) => new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(new Error('Aborted')), { once: true })
      }))
      const first = checkService(revision, undefined, never)
      await vi.advanceTimersByTimeAsync(4001)
      expect(await first).toEqual({ service: 'offline', status: null })
      const stop = new AbortController()
      const second = checkService(revision, stop.signal, never)
      stop.abort()
      expect(await second).toEqual({ service: 'offline', status: null })
      expect(never).toHaveBeenCalledTimes(4)
      expect(never.mock.calls.every(([, options]) => options.signal.aborted)).toBe(true)
    } finally { vi.useRealTimers() }
  })

  it('only accepts complete, compatible and internally consistent local-only status documents', () => {
    const status = verifyStatus(revision, expected, service)
    expect(status).toEqual(service)
    expect(Object.isFrozen(status.profiles[1])).toBe(true)
    for (const bad of [{ node: true }, { wallet: true }, { settlement: true }, { reason: 'Connect' }, { epoch: 0 },
      { epoch: 2 }, { instance: 'shared' }, { status: 'ready-locally' }, { id: 'testnet' }, { reset: 'pending' }]) {
      const changed = structuredClone(service)
      Object.assign(changed.profiles[1], bad)
      expect(() => verifyStatus(revision, expected, changed)).toThrow()
    }
    for (const bad of [{ controls: { ...service.controls, signing: true } }, { profiles: [] }, { sources: [] },
      { endpoint: 'hidden' }, { networks: ['local'] }, { revision: 'f'.repeat(40) }]) {
      expect(() => verifyStatus(revision, expected, { ...service, ...bad })).toThrow()
    }
  })

  it('retains explicit suspension and reset evidence without enabling a service', async () => {
    const changed = structuredClone(service)
    changed.profiles[2] = { ...changed.profiles[2], reset: 'pending', status: 'reset-pending',
      reason: 'This network may lose data. Export editable work and reconcile prior activity separately.' }
    changed.profiles[3] = { ...changed.profiles[3], epoch: 2, reset: 'completed',
      reason: 'Keep earlier records for reference only. Verify the new instance before reconnecting.' }
    expect(verifyStatus(revision, expected, changed)).toEqual(changed)
    changed.ok = false
    changed.controls.service = 'suspended'
    for (const i of [1, 3]) {
      changed.profiles[i].status = 'suspended'
      changed.profiles[i].reason = 'This test service is paused. Local editing and export remain available.'
    }
    const request = fetchFixture({ '/api/identity': { ...expected, ok: false }, '/api/status': changed })
    expect(await checkService(revision, undefined, request)).toEqual({ service: 'suspended', status: changed })
  })
})

describe('Route and source boundaries', () => {
  it('accepts only test destinations and inert slugs', () => {
    expect(Object.keys(ROUTES)).toEqual(['/', '/features', '/build', '/design', '/studio', '/lab', '/explore', '/activity', '/recover', '/status'])
    for (const path of Object.keys(ROUTES)) expect(parseRoute(path)).toEqual({ route: path, routeFragment: '' })
    expect(parseRoute('/lab#kcc-20')).toEqual({ route: '/lab', routeFragment: '#kcc-20' })
    for (const target of [null, '', '/wallet', '//covex.studio/', '/lab#x/y', '/features?connect=1', '/lab#network=simnet',
      '/build#x#y', '/build#%61', '/recover#' + 'x'.repeat(97), '__proto__']) expect(parseRoute(target)).toBeNull()
  })

  it('refuses production dependencies and restricted emitted bytes', () => {
    for (const source of ['src/wallet/index.js', 'src/App.jsx', 'src/lib/platform/cosign.js',
      'test-app/lab/offline/records.js', 'test-app/lab/offline/catalog.json', 'test-app/lab/check-lab.mjs',
      'test-app/check-shell.mjs', 'test-app/eligibility.test.js',
      'node_modules/@kasflow/wallet-connector/index.js', 'public/covex-event.js']) {
      expect(allowedModule(new URL('../' + source, import.meta.url).pathname)).toBe(false)
    }
    expect(allowedModule(new URL('../src/lib/spendJson.js', import.meta.url).pathname)).toBe(true)
    for (const text of ['https://wallet.covex.studio', '/api/paid-status', 'wss://example.invalid', 'covex.offline.inventory.v1',
      'navigator.serviceWorker.register(', '//# sourceMappingURL=sw.js', 'covex:studio-vprog:']) {
      expect(forbiddenContent(text)).toBe(true)
    }
  })
})

describe('Opaque local preview program', () => {
  const html = '<button id="go">Go</button><output class="out"></output>'
  const example = js => previewPacket({ html, js })
  it('distinguishes captured elements and aliases from a later lookup after replacing an ancestor', () => {
    const packet = previewPacket({
      html: '<div id="box"><span class="value">one</span></div><span class="value">two</span>',
      js: [
        'const first = document.querySelector(".value")',
        'const alias = first',
        'document.getElementById("box").textContent = "cleared"',
        'first.textContent = "changed"',
        'document.querySelector(".value").textContent += alias.textContent',
      ].join('\n'),
    })
    expect(packet.plan).toEqual([
      ['bind', 'first', '.value'], ['bind', 'alias', ['ref', 'first']],
      ['text', '#box', ['value', 'cleared']],
      ['text', ['ref', 'first'], ['value', 'changed']],
      ['text', '.value', ['plus', ['read', '.value'], ['read', ['ref', 'alias']]]],
    ])
  })
  it('only serializes bounded local operations and sample fields', () => {
    const packet = example([
      'const button = document.getElementById("go")',
      'const label = document.querySelector(".out")',
      'let count = 0',
      'label.textContent = mock.state',
      'button.addEventListener("click", () => { count++; label.textContent = "Count " + count })',
    ].join('\n'))
    expect(packet).toEqual({ kind: 'covex-preview-v2', html, css: '', mock: { state: 'Draft', amount: '0' },
      plan: [
        ['bind', 'button', '#go'], ['bind', 'label', '.out'], ['set', 'count', ['value', 0]],
        ['text', ['ref', 'label'], ['mock', 'state']],
        ['click', ['ref', 'button'], [
          ['count', 'count', 1], ['text', ['ref', 'label'], ['plus', ['value', 'Count '], ['local', 'count']]],
        ]],
      ] })
    const { plan } = example('document.querySelector("#go").onclick = () => document.querySelector(".out").textContent = mock.amount')
    expect(plan).toEqual([['onclick', '#go', [['text', '.out', ['mock', 'amount']]]]])
    expect(example('const result = document.querySelector(".out");result.textContent += " test"').plan[1][2])
      .toEqual(['plus', ['read', ['ref', 'result']], ['value', ' test']])
  })
  it('does not execute or serialize free code, navigation, storage or a caller-provided capability', () => {
    for (const js of [
      'for (;;) {}', 'while(false){}', 'const x = globalThis', 'const x = parent.location',
      'document.body.textContent = "label"', 'const x = document.cookie', 'location = "https://example.invalid"',
      'const y = localStorage.getItem("value")', 'const n = mock.network', 'const x = mock["state"]',
      'const b = document.querySelector("#go"); b.addEventListener("submit", () => b.textContent = "ok")',
      'const b = document.querySelector("#go"); b.innerHTML = "test"',
      'const b = document.querySelector("#go"); b.onclick = () => b.onclick = () => b.textContent = "test"',
      'const n = 1; n++', 'let n = 9007199254740992', 'let n = 1;' + 'n++;'.repeat(160),
    ]) expect(() => example(js)).toThrow()
    for (const mock of [{ state: 'Draft', amount: 0 }, { state: 'Draft', amount: '1.000000001' },
      { state: 'Draft', amount: '1', network: 'testnet-10' }]) expect(() => previewPacket({ html, mock })).toThrow()
  })
  it('contains UTF-8 input sizes and leaves unsupported source untouched', () => {
    const input = { html, css: 'x'.repeat(16384), js: 'const x=1' }
    expect(previewPacket(input).css).toHaveLength(16384)
    expect(() => previewPacket({ ...input, css: input.css + 'x' })).toThrow()
    expect(() => previewPacket({ html: '文'.repeat(11000) })).toThrow()
    expect(() => example(' '.repeat(8193))).toThrow()
    expect(input.js).toBe('const x=1')
  })
})
