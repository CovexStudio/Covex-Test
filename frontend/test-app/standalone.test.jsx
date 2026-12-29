import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Workspace from './Workspace.jsx'
import { createOperationScope } from './eligibility.js'
import { ROUTES } from './environment.js'
import { hostedTools } from './lab/extra/hostedTools.js'
import { catalog } from './catalog.js'

const unavailable = () => { throw new Error('Rendering a page must not contact a service') }
const revision = 'ab'.repeat(20)

function render(route, routeFragment = '', network = 'local') {
  const page = { service: 'offline', revision, status: null, checkedAt: null, refresh: unavailable }
  const access = createOperationScope(network, page)
  const props = { network, route, routeFragment, theme: 'dark', navigate: unavailable, selectNetwork: unavailable,
    registerExport: unavailable, environment: { ...page, ...access } }
  try {
    return renderToStaticMarkup(<Workspace {...props} />)
  } finally {
    access.retire()
  }
}

beforeEach(() => {
  vi.stubGlobal('fetch', unavailable)
  vi.stubGlobal('WebSocket', unavailable)
  vi.stubGlobal('crypto', { getRandomValues: bytes => bytes.fill(42) })
})
afterEach(() => vi.unstubAllGlobals())

describe('Standalone page composition', () => {
  for (const route of Object.keys(ROUTES)) {
    it('serves a single usable heading without the diagnostic service on ' + route, () => {
      const html = render(route)
      expect(html.match(/<h1(?: |>|\/)/g)).toHaveLength(1)
      expect(html).not.toContain('Mainnet inventory JSON')
      expect(html).not.toContain('/lab#inventory')
    })
  }
  it('places element editing in Design and keeps source editing available', () => {
    expect(render('/design')).toContain('Arrange and edit')
    expect(render('/studio')).toContain('HTML source')
  })
  for (const tool of hostedTools) {
    it('renders the hosted ' + tool.key + ' tool from its own catalog route', () => {
      const item = catalog.find(entry => entry.id === 'lab.' + tool.key)
      const [route, id] = item.route.split('#')
      const html = render(route, '#' + id, 'testnet-14')
      expect(html.match(/<a href="\/lab#/g)).toHaveLength(6)
      expect(html).toContain('href="/lab#' + tool.key + '" aria-current="page"')
      expect(html).toContain(tool.action)
      expect(html).toContain('aria-label="Open file for ' + tool.main + '"')
      expect(html).not.toContain('id="lab-result-heading"')
      expect(html).not.toContain('Mainnet inventory JSON')
    })
  }
  it('does not open a mainnet reader or execute a command supplied in a link', () => {
    for (const hash of ['#inventory', '#broadcast', '#sign', '#deploy']) {
      const html = render('/lab', hash)
      expect(html).toContain('href="/lab#script" aria-current="page"')
      expect(html).not.toContain('id="lab-result-heading"')
    }
  })
})
