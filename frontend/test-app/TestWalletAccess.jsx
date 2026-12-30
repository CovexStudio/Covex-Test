import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { NETWORKS } from './environment.js'
import { addressScope, createTestWalletSession, supportsTestAddress } from './testWallet.js'

export default function TestWalletAccess({ network, environment, onSharing }) {
  if (!supportsTestAddress(network)) return null
  return <Access key={network} network={network} environment={environment} onSharing={onSharing} />
}

function Access({ network, environment, onSharing }) {
  const [session] = useState(() => createTestWalletSession(network))
  const state = useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot)
  const [opened, setOpened] = useState(false)
  const dialog = useRef(null)
  const button = useRef(null)
  const title = useRef(null)
  const shared = state.status === 'shared'
  const pending = state.status === 'pending'
  const scope = addressScope(network, environment)

  useLayoutEffect(() => () => session.dispose(), [session])
  useLayoutEffect(() => session.update(environment), [session,environment])
  useLayoutEffect(() => {
    onSharing(shared)
    return () => { if (shared) onSharing(false) }
  }, [shared,onSharing])
  useLayoutEffect(() => {
    if (dialog.current.open) title.current.focus({preventScroll:true})
  }, [state.status])

  function show() {
    session.update(environment)
    setOpened(true)
    dialog.current.showModal()
    title.current.focus({preventScroll:true})
  }
  function close() {
    if (session.snapshot().status !== 'shared') session.disconnect()
    setOpened(false)
    dialog.current.close()
    button.current.focus({preventScroll:true})
  }
  return <>
    <button type="button" ref={button} aria-controls="tc-address" aria-haspopup="dialog" onClick={show}>
      {shared ? 'Wallet' : 'Connect'}
    </button>
    <dialog id="tc-address" ref={dialog} className="tc-dialog" aria-labelledby="tc-address-title"
      onCancel={event => { event.preventDefault(); close() }}>
      <h2 id="tc-address-title" ref={title} tabIndex={-1}>
        {shared ? 'Shared test address' : pending ? 'Waiting for approval' : 'Connect a test wallet'}
      </h2>
      <p><strong>{NETWORKS[network]}</strong> · Address only</p>
      {state.message && <p role="status">{state.message}</p>}
      {shared ? <>
        <code className="tc-address-value">{opened ? state.address : null}</code>
        <p>This tab keeps the address for up to five minutes. It cannot check a balance, request a signature or send funds.</p>
        <div className="tc-dialog-actions">
          <button type="button" onClick={close}>Close</button>
          <button type="button" onClick={() => { session.disconnect(); close() }}>Disconnect</button>
        </div>
      </> : pending ? <>
        <p role="status">Approve sharing in the {state.method === 'extension' ? 'Test Wallet extension' : 'Test Wallet window'}.
          The request expires when the service check expires.</p>
        <button type="button" onClick={close}>Cancel request</button>
      </> : <>
        <p>Choose where to review sharing your public test address with this tab. The address stays in memory for up to five minutes.
          This gives no permission to sign or send funds.</p>
        {scope ? <div className="tc-wallet-options">
          <button type="button" onClick={() => session.request(window,'extension',environment)}>Use extension</button>
          <button type="button" onClick={() => session.request(window,'hosted',environment)}>Open Test Wallet</button>
        </div> : <p role="status">{environment.service === 'checking'
          ? 'Checking the test service…' : 'A current test service check is required. Review the status before trying again.'}</p>}
        <div className="tc-dialog-actions">
          <button type="button" onClick={close}>Cancel</button>
          {environment.service !== 'checking' &&
            <button type="button" onClick={environment.refresh}>Check status</button>}
        </div>
      </>}
    </dialog>
  </>
}
