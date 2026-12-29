// Public, immutable rules for this entry point. User preferences, URL parameters
// and capability descriptions never grant access to another environment.
export const ORIGIN = 'https://test.covex.studio'
export const ROUTES = Object.freeze({
  '/': 'Home', '/features': 'Features', '/build': 'Build', '/design': 'Design',
  '/studio': 'Studio', '/lab': 'Lab', '/explore': 'Explore', '/activity': 'Activity',
  '/recover': 'Recover', '/status': 'Status',
})
export const NETWORKS = Object.freeze({
  local: 'Local simulation', 'testnet-10': 'Testnet 10', 'testnet-14': 'Testnet 14', simnet: 'Simnet',
})
export const THEME_KEY = 'covex.test.v1.theme'
export const WARNING = 'Test environment. Use test funds only. Test networks may reset and data may be lost.'

export const APP = Object.freeze({
  name: 'Covex Test', short_name: 'Covex Test', id: '/covex-test', start_url: '/',
  scope: '/', display: 'standalone', theme_color: '#0c111a', background_color: '#07090c',
  icons: Object.freeze([Object.freeze({ src: '/covex-test.svg', type: 'image/svg+xml', sizes: 'any', purpose: 'any' })]),
})

export function identity(revision) {
  if (typeof revision !== 'string' || !/^[0-9a-f]{40}$/.test(revision)) throw new TypeError('Expected a full revision')
  return Object.freeze({
    schema: 'covex-test-v1', service: 'covex-test', environment: 'test', origin: ORIGIN,
    networks: Object.freeze(Object.keys(NETWORKS)), defaultNetwork: 'local',
    enabledNetworks: Object.freeze(['local']), revision, ok: true,
  })
}

export function parseRoute(target) {
  if (typeof target !== 'string') return null
  const hash = target.indexOf('#')
  const route = hash < 0 ? target : target.slice(0, hash)
  const routeFragment = hash < 0 ? '' : target.slice(hash)
  if (!Object.hasOwn(ROUTES, route)) return null
  if (routeFragment && !/^#[a-z0-9][a-z0-9-]{0,95}$/.test(routeFragment)) return null
  return { route, routeFragment }
}

// Only exact, public fields are accepted. Never present arbitrary upstream
// messages, endpoint URLs or unrecognised network states as service evidence.
const reasons = {
  local: 'Local simulation runs in this browser without a wallet or node.',
  'testnet-10': 'A verified Testnet 10 node and a separate test wallet are required.',
  'testnet-14': 'A verified Testnet 14 node, active rule checks and a separate test wallet are required.',
  simnet: 'Configure an isolated Simnet instance and verify its reset identity first.',
  'reset-pending': 'This network may lose data. Export editable work and reconcile prior activity separately.',
  suspended: 'This test service is paused. Local editing and export remain available.',
  completed: 'Keep earlier records for reference only. Verify the new instance before reconnecting.',
}

class Mismatch extends Error {}
function requireMatch(ok) {
  if (!ok) throw new Mismatch('Unexpected Covex Test profile')
}

function same(value, expected) {
  if (!expected || typeof expected !== 'object') return value === expected
  if (!value || typeof value !== 'object' || Array.isArray(value) !== Array.isArray(expected)) return false
  return Object.keys(expected).length === Object.keys(value).length &&
    Object.keys(expected).every(key => Object.hasOwn(value, key) && same(value[key], expected[key]))
}

function expectedProfile(row, id, suspended) {
  const local = id === 'local'
  const { epoch, reset, status } = row ?? {}
  requireMatch(Number.isSafeInteger(epoch) && epoch >= 1 && epoch <= 2147483647)
  if (local) {
    requireMatch(epoch === 1 && reset === 'none' && status === 'ready-locally')
  } else if (reset === 'pending') {
    requireMatch(epoch < 2147483647 && status === 'reset-pending')
  } else {
    requireMatch(reset === (epoch === 1 ? 'none' : 'completed'))
    requireMatch(status === 'suspended' || (!suspended && status === 'setup-required'))
  }
  return Object.freeze({
    id, mode: local ? 'local' : 'unconfigured', instance: null, epoch, status,
    reason: reasons[status] ?? reasons[reset] ?? reasons[id],
    node: false, wallet: false, signing: false, broadcast: false, proving: false, settlement: false, reset,
  })
}

export function verifyStatus(revision, api, status) {
  const suspended = api?.ok === false
  const expected = { ...identity(revision), ok: !suspended }
  requireMatch(same(api, expected) && Array.isArray(status?.profiles))
  const verified = Object.freeze({
    ...expected,
    controls: Object.freeze({ service: suspended ? 'suspended' : 'local-only', signing: false, broadcast: false, proving: false }),
    profiles: Object.freeze(expected.networks.map((id, i) => expectedProfile(status.profiles[i], id, suspended))),
    sources: Object.freeze(['scripts/test-lab-service/manifest.json', 'scripts/test-lab-service/README.md']),
  })
  requireMatch(same(status, verified))
  return verified
}

const MAX_DOCUMENT = 8192
const fields = text => Array.from(text.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?/g), match => !!match[1]).filter(Boolean).length

async function readProfile(path, request, signal) {
  const type = path === '/manifest.webmanifest' ? 'application/manifest+json' : 'application/json'
  const response = await request(path, {
    method: 'GET', cache: 'no-store', credentials: 'omit', mode: 'same-origin',
    referrerPolicy: 'no-referrer', redirect: 'error', signal,
  })
  if (!response.ok) throw new Error('Test profile unavailable')
  requireMatch(response.status === 200 && !response.redirected && response.url === ORIGIN + path)
  requireMatch(response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === type)
  requireMatch(Number(response.headers.get('content-length')) <= MAX_DOCUMENT && response.body)
  const reader = response.body.getReader()
  const bytes = new Uint8Array(MAX_DOCUMENT)
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value.length > bytes.length - size) {
      await reader.cancel()
      throw new Mismatch()
    }
    bytes.set(value, size)
    size += value.length
  }
  try {
    const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size))
    const json = JSON.parse(raw)
    // All keys must survive parsing, including escaped spellings of a duplicate.
    requireMatch(fields(raw) === fields(JSON.stringify(json)))
    return json
  } catch {
    throw new Mismatch()
  }
}

async function pair(paths, request, signal) {
  const controller = new AbortController()
  const abort = () => controller.abort()
  const timeout = setTimeout(abort, 4000)
  signal?.addEventListener('abort', abort, { once: true })
  try {
    signal?.throwIfAborted()
    return await Promise.all(paths.map(path => readProfile(path, request, controller.signal)))
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', abort)
    abort()
  }
}

export function trustedPage(page) {
  const location = new URL(page.location.href)
  return location.origin === ORIGIN && !location.username && !location.password &&
    page.top === page && page.isSecureContext && !page.navigator.serviceWorker?.controller
}

// The static release must match the executable before mounting local tools.
// API checks run separately so a service outage cannot strand an editable draft.
export async function verifyPage(page, revision, request = fetch) {
  requireMatch(trustedPage(page))
  const expected = identity(revision)
  const workers = page.navigator.serviceWorker
  if (workers) {
    let timer
    try {
      const registrations = await Promise.race([
        workers.getRegistrations(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Mismatch()), 3000) }),
      ])
      requireMatch(trustedPage(page) && registrations.length === 0)
    } finally { clearTimeout(timer) }
  }
  const [release, app] = await pair(['/release.json', '/manifest.webmanifest'], request)
  requireMatch(trustedPage(page) && same(release, expected) && same(app, APP))
  return expected
}

export async function checkService(revision, signal, request = fetch) {
  try {
    const [api, status] = await pair(['/api/identity', '/api/status'], request, signal)
    const verified = verifyStatus(revision, api, status)
    return { service: verified.ok ? 'ready' : 'suspended', status: verified }
  } catch (error) {
    return { service: error instanceof Mismatch ? 'mismatch' : 'offline', status: null }
  }
}
