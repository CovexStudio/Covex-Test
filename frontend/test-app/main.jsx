import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import mark from '../public/covex-chevron.svg'
import {
  NETWORKS, ROUTES, THEME_KEY, WARNING, checkService, parseRoute, trustedPage, verifyPage,
} from './environment.js'
import { createOperationScope } from './eligibility.js'
import './workspace.css'

const REVISION = import.meta.env.COVEX_TEST_REVISION
const root = createRoot(document.getElementById('test-root'))

function initialTheme() {
  try {
    const saved = localStorage.getItem(THEME_KEY)
    if (saved === 'dark' || saved === 'light') return saved
  } catch { /* The preference remains editable in this tab. */ }
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
}

function useEnvironment() {
  const [diagnostics, setDiagnostics] = useState({ service: 'checking', status: null })
  const pending = useRef(null)
  const refresh = useCallback(async () => {
    pending.current?.abort()
    const request = new AbortController()
    pending.current = request
    setDiagnostics({ service: 'checking', status: null })
    const result = trustedPage(window)
      ? await checkService(REVISION, request.signal)
      : { service: 'mismatch', status: null }
    if (!request.signal.aborted) {
      setDiagnostics({ ...result, checkedAt: result.status ? Math.floor(Date.now() / 1000) : null })
    }
  }, [])

  useEffect(() => {
    const workers = navigator.serviceWorker
    const restore = event => { if (event.persisted) refresh() }
    const disconnect = () => {
      pending.current?.abort()
      setDiagnostics({ service: 'offline', status: null })
    }
    const timer = setTimeout(refresh, 0)
    window.addEventListener('pageshow', restore)
    window.addEventListener('offline', disconnect)
    window.addEventListener('online', refresh)
    workers?.addEventListener('controllerchange', refresh)
    return () => {
      clearTimeout(timer)
      pending.current?.abort()
      window.removeEventListener('pageshow', restore)
      window.removeEventListener('offline', disconnect)
      window.removeEventListener('online', refresh)
      workers?.removeEventListener('controllerchange', refresh)
    }
  }, [refresh])

  useEffect(() => {
    if (!diagnostics.checkedAt) return
    const timer = setTimeout(() => {
      setDiagnostics(current => current === diagnostics ? { service: 'stale', status: null } : current)
    }, 61000)
    return () => clearTimeout(timer)
  }, [diagnostics])

  return useMemo(() => ({ revision: REVISION, ...diagnostics, refresh }), [diagnostics, refresh])
}

// Never make a link a connection, file import or storage instruction.
function readLocation() {
  const { pathname, hash, search } = window.location
  const path = pathname === '/index.html' ? '/' : pathname
  const destination = parseRoute(path + hash) || parseRoute(path) || parseRoute('/')
  const clean = destination.route + destination.routeFragment
  if (clean !== pathname + search + hash) history.replaceState(null, '', clean)
  return destination
}

function focusWorkspace() {
  const main = document.getElementById('test-workspace')
  const fragment = parseRoute(window.location.pathname + window.location.hash)?.routeFragment
  const section = fragment && document.getElementById(fragment.slice(1))
  const target = section && main.contains(section) ? section : main
  if (target !== main && target.tabIndex < 0 && !target.hasAttribute('tabindex')) target.tabIndex = -1
  target.focus({ preventScroll: true })
  if (target === main) window.scrollTo(0, 0)
  else target.scrollIntoView({ block: 'start' })
}

function RouteLinks({ route }) {
  return (
    <nav aria-label="Test workspace" className="tc-nav">
      {Object.entries(ROUTES).map(([path, label]) => (
        <a key={path} href={path} aria-current={path === route ? 'page' : undefined}>{label}</a>
      ))}
    </nav>
  )
}

export default function Shell({ Workspace, initialLocation }) {
  const [{ route, routeFragment }, setLocation] = useState(initialLocation)
  const [theme, setTheme] = useState(initialTheme)
  const [network, setNetwork] = useState('local')
  const exportSource = useRef(null)
  const [hasExport, setHasExport] = useState(false)
  const [exportError, setExportError] = useState(false)
  const menu = useRef(null)
  const leave = useRef(null)
  const diagnostics = useEnvironment()
  const operations = useMemo(() => createOperationScope(network, { revision: REVISION }), [network])
  const environment = useMemo(() => ({
    ...diagnostics,
    decision: operation => operations.decision(operation, diagnostics),
    beginLocal: operations.beginLocal,
    invalidate: operations.invalidate,
  }), [diagnostics, operations])
  useLayoutEffect(() => operations.retire, [operations])
  const previous = useRef(null)
  useLayoutEffect(() => {
    if (diagnostics.service === 'checking') return
    const profile = diagnostics.status?.profiles.find(item => item.id === network)
    const key = JSON.stringify([network, diagnostics.service, profile])
    // Let an initial status check finish without interrupting an offline import.
    if (previous.current !== null && previous.current !== key) operations.invalidate()
    previous.current = key
  }, [diagnostics, network, operations])
  const selectNetwork = useCallback(id => {
    if (typeof id !== 'string' || !Object.hasOwn(NETWORKS, id)) return false
    if (id === network) return true
    operations.retire()
    setNetwork(id)
    return true
  }, [network, operations])

  const registerExport = useCallback(fn => {
    if (typeof fn !== 'function') return () => {}
    exportSource.current = fn
    return () => { if (exportSource.current === fn) exportSource.current = null }
  }, [])

  const navigate = useCallback(target => {
    const next = parseRoute(target)
    if (!next) return false
    menu.current.close()
    if (target !== location.pathname + location.hash) history.pushState(null, '', target)
    setLocation(next)
    requestAnimationFrame(focusWorkspace)
    return true
  }, [])

  useEffect(() => {
    const restore = () => {
      menu.current.close()
      leave.current.close()
      setLocation(readLocation())
      requestAnimationFrame(focusWorkspace)
    }
    const media = window.matchMedia('(min-width: 76rem)')
    const resize = () => { if (media.matches) menu.current.close() }
    window.addEventListener('popstate', restore)
    window.addEventListener('hashchange', restore)
    media.addEventListener('change', resize)
    if (location.hash) requestAnimationFrame(focusWorkspace)
    return () => {
      window.removeEventListener('popstate', restore)
      window.removeEventListener('hashchange', restore)
      media.removeEventListener('change', resize)
    }
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    document.querySelector('meta[name=theme-color]').content = theme === 'light' ? '#f5f7fb' : '#0c111a'
  }, [theme])

  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark'
    setTheme(next)
    try { localStorage.setItem(THEME_KEY, next) } catch { /* Session-only when storage is disabled. */ }
  }

  function followLink(event) {
    if (event.defaultPrevented || event.button || event.altKey || event.shiftKey || event.ctrlKey || event.metaKey) return
    const link = event.target.closest('a[href]')
    if (!link || link.target || link.hasAttribute('download')) return
    if (navigate(link.getAttribute('href'))) event.preventDefault()
  }

  function confirmLeave() {
    menu.current.close()
    setHasExport(typeof exportSource.current === 'function')
    setExportError(false)
    leave.current.showModal()
  }

  const serviceLabel = {
    offline: 'Status service offline',
    mismatch: 'Service identity mismatch',
    suspended: 'Service paused',
    stale: 'Refresh status',
  }[environment.service]
  const themeSwitch = <button type="button" className="tc-plain" onClick={toggleTheme}>{theme === 'dark' ? 'Light' : 'Dark'} mode</button>
  const back = <button type="button" className="tc-plain" onClick={confirmLeave}>Back to Covex</button>

  return (
    <div className="tc-shell" data-theme={theme} onClick={followLink}>
      <a href="#test-workspace" className="tc-skip" onClick={event => {
        event.preventDefault()
        document.getElementById('test-workspace').focus()
      }}>Skip to workspace</a>
      <section className="tc-band" aria-label="Test environment">
        <div className="tc-width">
          <p>{WARNING}</p>
          <div className="tc-states" role="status">
            <span className="tc-context" aria-hidden="true">Test</span>
            <strong>{NETWORKS[network]}</strong>
            <span>{network === 'local' ? 'No node' : 'Disconnected'}</span>
            <span>No wallet</span>
            {serviceLabel && <a href="/status">{serviceLabel}</a>}
          </div>
        </div>
      </section>
      <header className="tc-header tc-width">
        <a href="/" className="tc-brand">
          <img width="33" height="36" src={mark} alt="" />
          <span>Covex <strong>Test</strong></span>
        </a>
        <RouteLinks route={route} />
        <div className="tc-actions">
          {themeSwitch}
          {back}
          <button type="button" className="tc-menu-trigger" aria-haspopup="dialog" aria-controls="tc-menu"
            onClick={() => menu.current.showModal()}>Menu</button>
        </div>
      </header>
      <dialog id="tc-menu" ref={menu} className="tc-dialog" aria-label="Workspace menu">
        <button type="button" className="tc-close" onClick={() => menu.current.close()}>Close</button>
        <RouteLinks route={route} />
        {back}
      </dialog>
      <main id="test-workspace" className="tc-width" tabIndex={-1}>
        <Workspace {...{ route, routeFragment, navigate, environment, network, selectNetwork, registerExport, theme }} />
      </main>
      <dialog ref={leave} className="tc-dialog" aria-labelledby="tc-leave-title" aria-describedby="tc-leave-info">
        <h2 id="tc-leave-title">Open Covex?</h2>
        <p id="tc-leave-info">Covex uses real KAS on mainnet. Your project stays in this tab. Export a copy before leaving if you want to keep your edits.</p>
        {exportError && <p role="alert">Export failed. Stay here to check your project and retry.</p>}
        <div className="tc-dialog-actions">
          <button type="button" onClick={() => leave.current.close()}>Stay here</button>
          {hasExport && <button type="button" onClick={async () => {
            try {
              setExportError(false)
              if (await exportSource.current() === false) setExportError(true)
            } catch { setExportError(true) }
          }}>Export project</button>}
          <a href="https://covex.studio/" target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
            onClick={() => leave.current.close()}>Open Covex in a new tab</a>
        </div>
      </dialog>
    </div>
  )
}

async function start() {
  try {
    await verifyPage(window, REVISION)
    const initialLocation = readLocation()
    const { default: Workspace } = await import('./Workspace.jsx')
    if (!trustedPage(window)) throw new Error()
    root.render(<Shell Workspace={Workspace} initialLocation={initialLocation} />)
  } catch {
    root.render(
      <main className="tc-error">
        <h1>Covex Test could not start</h1>
        <p role="alert">The site, installation or release could not be verified. Your saved projects have not been opened.</p>
        <p>Check that you’re on test.covex.studio and reload with a working connection.</p>
        <button type="button" onClick={() => location.reload()}>Reload</button>
      </main>,
    )
  }
}

start()
