import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import mark from '../public/covex-chevron.svg'
import {
  NETWORKS, ROUTES, THEME_KEY, WARNING, checkService, parseRoute, trustedPage, verifyPage,
} from './environment.js'
import { createOperationScope } from './eligibility.js'
import TestWalletAccess from './TestWalletAccess.jsx'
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
  const [addressShared, setAddressShared] = useState(false)
  const networkSwitch = useRef(null)
  const registerNetworkSwitch = useCallback(handler => {
    networkSwitch.current = handler
    return () => { if (networkSwitch.current === handler) networkSwitch.current = null }
  }, [])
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
    setAddressShared(false)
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
    document.querySelector('meta[name=theme-color]').content = theme === 'light' ? '#fafbf9' : '#000000'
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
  const themeSwitch = (
    <button type="button" className="tc-icon tc-theme" onClick={toggleTheme}
      aria-label={theme === 'dark' ? 'Light mode' : 'Dark mode'} title={theme === 'dark' ? 'Light mode' : 'Dark mode'}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {theme === 'dark'
          ? <><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" /></>
          : <path d="M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10Z" />}
      </svg>
    </button>
  )
  const back = <button type="button" className="tc-plain" onClick={confirmLeave}>Back to Covex</button>

  return (
    <div className="tc-shell" data-theme={theme} onClick={followLink}>
      <a href="#test-workspace" className="tc-skip" onClick={event => {
        event.preventDefault()
        document.getElementById('test-workspace').focus()
      }}>Skip to workspace</a>
      <header className="tc-header tc-width">
        <a href="/" className="tc-brand" aria-label="Covex Test">
          <img width="30" height="33" src={mark} alt="" />
          {/* The two letter outlines from the Covex wordmark, using the existing test mark and theme. */}
          <svg className="tc-wordmark" aria-hidden="true" viewBox="92 23 209 34" width="106" height="18" fill="currentColor">
            <path fillRule="evenodd" d="M 99 23 L 113 23 L 120 30 L 120 35 L 113 35 L 113 32 L 111 30 L 101 30 L 99 32 L 99 48 L 102 51 L 110 51 L 113 48 L 113 45 L 120 45 L 120 51 L 114 57 L 98 57 L 92 50 L 92 30 Z M 145 23 L 159 23 L 166 30 L 166 50 L 160 57 L 144 57 L 138 51 L 138 29 Z M 182 23 L 189 23 L 197.5 49.2727 L 206 23 L 213 23 L 202 57 L 193 57 Z M 147 30 L 157 30 L 159 32 L 159 48 L 157 51 L 147 51 L 145 49 L 145 32 Z" />
            <path className="tc-letters" d="M 231 23 L 254 23 L 254 24 L 255 24 L 255 28 L 254 28 L 254 30 L 238 30 L 238 37 L 252 37 L 252 43 L 238 43 L 238 51 L 254 51 L 254 54 L 255 54 L 255 56 L 254 56 L 254 57 L 231 57 Z M 272 23 L 279 23 L 286.5 34.5909 L 294 23 L 301 23 L 290 40 L 301 57 L 294 57 L 286.5 45.4091 L 279 57 L 272 57 L 283 40 Z" />
          </svg>
          <span><span className="tc-sr">Covex </span>Test</span>
        </a>
        <RouteLinks route={route} />
        <div className="tc-actions">
          {back}
          {themeSwitch}
          <div className="tc-wallet">
            <TestWalletAccess network={network} environment={environment} onSharing={setAddressShared} />
          </div>
          <button type="button" aria-label="Menu" className="tc-icon tc-menu-trigger" aria-haspopup="dialog" aria-controls="tc-menu"
            onClick={() => menu.current.showModal()}>
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.6"
              strokeLinecap="round" aria-hidden="true"><path d="M3 4h12M3 9h12M3 14h12" /></svg>
          </button>
        </div>
      </header>
      <section className="tc-band" aria-label="Test environment">
        <div className="tc-width">
          <p>{WARNING}</p>
          <div className="tc-network">
            {route !== '/status' && (
              <select aria-label={route === '/features' ? 'Workspace environment' : 'Environment'} value={network}
                onChange={event => networkSwitch.current?.(event.target.value)}>
                {Object.entries(NETWORKS).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select>
            )}
            <div className="tc-states" role="status">
              <span className="tc-sr" aria-hidden="true">Test</span>
              <strong className={route === '/status' ? undefined : 'tc-sr'}>{NETWORKS[network]}</strong>
              <span>No node</span>
              <span>{addressShared ? 'Address shared' : 'No wallet'}</span>
              {serviceLabel && <a href="/status">{serviceLabel}</a>}
            </div>
          </div>
        </div>
      </section>
      <dialog id="tc-menu" ref={menu} className="tc-dialog" aria-label="Workspace menu">
        <button type="button" className="tc-close" onClick={() => menu.current.close()}>Close</button>
        <RouteLinks route={route} />
        {back}
      </dialog>
      <main id="test-workspace" className="tc-width" tabIndex={-1}>
        <Workspace {...{ route, routeFragment, navigate, environment, network, selectNetwork, registerNetworkSwitch, registerExport, theme, addressShared }} />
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
