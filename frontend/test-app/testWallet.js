// The wallet shares an address with this document. It never grants access
// to the editor, a node, a signing operation or a transaction.
import { identity, trustedPage, verifyStatus } from './environment.js'

const WALLET = 'https://test-wallet.covex.studio'
const REVIEW_MS = 120_000
const DISPLAY_MS = 300_000
const unavailable = 'Check the test service status before sharing an address.'
const expired = 'The review expired. Start a new request to try again.'
const refused = 'No address was shared. You can try again or continue without a wallet.'
const changed = 'The wallet or test environment changed. Check it before sharing again.'
const exact = (data, keys) => data !== null && typeof data === 'object' && !Array.isArray(data) &&
  Object.keys(data).length === keys.length && keys.every(key => Object.hasOwn(data, key))
const values = (data, expected) => Array.isArray(data) && data.length === expected.length &&
  expected.every(item => data.includes(item))

export const supportsTestAddress = network => network === 'testnet-10' || network === 'testnet-14'

export function addressScope(network, environment, now = Date.now()) {
  if (!supportsTestAddress(network) || environment?.service !== 'ready') return null
  const { checkedAt, revision, status } = environment
  const expires = (checkedAt + 61) * 1000
  if (!Number.isSafeInteger(checkedAt) || checkedAt < 1 || checkedAt * 1000 > now || now >= expires) return null
  try {
    const row = verifyStatus(revision, identity(revision), status).profiles.find(item => item.id === network)
    if (!row || row.status === 'suspended' || row.reset === 'pending') return null
    return { key: [network, revision, row.epoch].join(':'), expires }
  } catch { return null }
}

function approvedProvider(provider) {
  const cap = provider?.getCapabilities?.()
  return exact(cap, ['schema','networks','activeNetwork','methods','canSign','canBroadcast']) &&
    cap.schema === 'covex.test-wallet.v1' && cap.canSign === false && cap.canBroadcast === false &&
    (cap.activeNetwork === null || supportsTestAddress(cap.activeNetwork)) &&
    values(cap.networks, ['testnet-10','testnet-14']) && values(cap.methods, ['connect','getSession','disconnect']) &&
    ['connect','getSession','disconnect','on'].every(name => typeof provider[name] === 'function')
}

// Only a public, test-prefixed display value is accepted. This is not a
// statement about ownership, activity, address validity on-chain or balance.
function permitted(reply, network) {
  return exact(reply, ['schema','networkId','address','accountEpoch','instanceId','access']) &&
    reply.schema === 'covex.test-wallet.session.v1' && reply.networkId === network &&
    reply.access === 'address-only' && Number.isSafeInteger(reply.accountEpoch) && reply.accountEpoch > 0 &&
    reply.instanceId === network + ':' + reply.accountEpoch &&
    typeof reply.address === 'string' && /^kaspatest:[a-z0-9]{61}$/.test(reply.address)
}

export function createTestWalletSession(networkId) {
  const listeners = new Set()
  let state = Object.freeze({status:'idle', message:''})
  let current = null

  function publish(value) {
    state = Object.freeze(value)
    for (const listener of listeners) listener()
  }
  function stop(message = '') {
    const operation = current
    current = null
    if (operation) {
      // Retire the request before calling an adapter that may fire "change".
      clearTimeout(operation.timer)
      operation.removeEvents()
      operation.endReview?.()
      operation.release?.()
    }
    publish({status:'idle', message})
  }
  function live(op) {
    if (op !== current) return false
    const now = Date.now()
    if (!trustedPage(op.win) || now < op.start || now >= op.deadline) {
      stop(state.status === 'pending' ? expired : 'Address sharing ended.')
      return false
    }
    return true
  }
  function accept(op, reply) {
    if (!live(op) || state.status !== 'pending') return
    if (!permitted(reply,networkId)) return stop(refused)
    if (op.selected && (op.selected.instanceId !== reply.instanceId || op.selected.address !== reply.address)) return stop(changed)
    clearTimeout(op.timer)
    op.endReview?.()
    op.endReview = null
    op.selected = {instanceId:reply.instanceId,address:reply.address}
    op.start = Date.now()
    op.deadline = op.start + DISPLAY_MS
    op.timer = setTimeout(() => { if (op === current) stop('Address sharing ended.') }, DISPLAY_MS)
    publish({status:'shared',method:op.method,address:reply.address})
  }
  function extension(op) {
    const provider = op.win.covexTestWallet
    if (!approvedProvider(provider)) return stop('A compatible Test Wallet extension is unavailable in this browser.')
    const off = provider.on('change', reply => {
      if (!live(op)) return
      if (!permitted(reply,networkId)) return stop(changed)
      if (op.selected && (op.selected.instanceId !== reply.instanceId || op.selected.address !== reply.address)) return stop(changed)
      op.selected = {instanceId:reply.instanceId,address:reply.address}
    })
    if (typeof off !== 'function') return stop('The extension cannot report when access ends.')
    if (current !== op) { off(); return }
    op.release = () => {
      try { off() } catch { /* The local scope is already closed. */ }
      try { Promise.resolve(provider.disconnect()).catch(() => {}) } catch { /* The extension may have closed. */ }
    }
    // Preserve native user activation. Never open a second method on failure.
    Promise.resolve(provider.connect({networkId})).then(reply => accept(op,reply))
      .catch(() => { if (op === current) stop(refused) })
  }
  function hosted(op) {
    const {win} = op
    const nonce = Array.from(win.crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2,'0')).join('')
    const address = new URL('/connect.html',WALLET)
    address.hash = 'v1:' + networkId + ':' + nonce
    const popup = win.open(address.href,'_blank')
    if (!popup || popup === win) return stop('Allow this site to open the Test Wallet window, then try again.')
    let ready = false
    function receive(event) {
      if (event.origin !== WALLET || event.source !== popup || !live(op)) return
      const {data} = event
      if (data?.networkId !== networkId || data.nonce !== nonce) return
      if (!ready && data.schema === 'covex.test-wallet.ready.v1' && exact(data,['schema','networkId','nonce'])) {
        ready = true
        try { popup.postMessage({schema:'covex.test-wallet.request.v1',networkId,nonce},WALLET) }
        catch { stop(refused) }
        return
      }
      if (ready && data.schema === 'covex.test-wallet.reply.v1' && exact(data,['schema','networkId','nonce','session'])) {
        accept(op,data.session)
      }
    }
    const closed = setInterval(() => { if (live(op) && popup.closed) stop(refused) }, 500)
    op.endReview = () => {
      clearInterval(closed)
      win.removeEventListener('message',receive)
      try { if (!popup.closed) popup.close() } catch { /* No local listener remains. */ }
    }
    win.addEventListener('message',receive)
  }
  function request(win,method,environment) {
    if (current) return
    const start = Date.now()
    const scope = addressScope(networkId,environment,start)
    if (!scope) return stop(unavailable)
    if (!trustedPage(win) || !win.navigator.userActivation?.isActive || !['hosted','extension'].includes(method)) {
      return stop('Choose how to share the address from the test site.')
    }
    const deadline = Math.min(start + REVIEW_MS, scope.expires)
    const hide = () => { if (current === op) stop(changed) }
    const focus = () => live(op)
    const events = [['pagehide',hide],['offline',hide],['focus',focus]]
    const op = {win,start,deadline,method,key:scope.key,
      removeEvents:() => events.forEach(([event,listener]) => win.removeEventListener(event,listener)),
      timer:setTimeout(() => { if (current === op) stop(expired) }, deadline-start)}
    current = op
    events.forEach(([event,listener]) => win.addEventListener(event,listener))
    publish({status:'pending',method})
    try {
      if (method === 'hosted') hosted(op)
      else extension(op)
    } catch { if (current === op) stop(refused) }
  }
  function update(environment) {
    if (!current || !live(current)) return
    // A one-shot address is still a historical display when the node check
    // ages. It cannot authorize or initiate a request. Hard changes clear it.
    if (state.status === 'shared' && environment?.service === 'stale') return
    if (current.key !== addressScope(networkId,environment)?.key) stop(changed)
  }
  return Object.freeze({
    snapshot: () => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    request, update, disconnect: () => stop(), dispose: () => { listeners.clear(); stop() },
  })
}
