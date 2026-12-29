import { NETWORKS, ORIGIN, identity, verifyStatus } from './environment.js'

// Local execution is independent of test infrastructure. A target selection
// only namespaces the editable source. It never binds an on-chain project.
export const LOCAL_OPERATIONS = Object.freeze([
  'edit', 'import', 'export', 'compile', 'simulate', 'preview', 'inspect', 'review',
])
export const NETWORK_OPERATIONS = Object.freeze([
  'node-read', 'wallet-review', 'sign-test', 'broadcast-test', 'claim-test',
  'recover-test', 'asset-transfer', 'pay-test', 'link-test',
  'guest-replay', 'proof-check', 'settlement-review',
])
const walletFree = new Set(['node-read', 'guest-replay', 'proof-check'])
const programs = new Set(['guest-replay', 'proof-check', 'settlement-review'])
const MAX_EPOCH = 2147483647
const MAX_AGE_SECONDS = 60
const clock = () => Math.floor(Date.now() / 1000)
const chain = ['network', 'epoch', 'instanceId', 'genesis', 'endpointId']
const node = [...chain, 'nodeBuild', 'rulesId']
const wallet = ['adapterBuild', 'accountEpoch']
const program = ['deploymentId', 'guestId', 'verifierId', 'laneId', 'covenantId', 'commitmentId']
const base = ['schema', 'origin', 'revision', 'operation', 'wallet', 'program']
const tag = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) && !/^0+$/.test(value)
const stamp = value => Number.isSafeInteger(value) && value > 0
const fields = (value, names) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name))
const matches = (left, right, keys) => keys.every(key => left[key] === right[key])

const messages = Object.freeze({
  'local-only': 'This operation runs in your browser without a node or wallet.',
  'unknown-target': 'Select Local simulation or an exact supported test network.',
  'unknown-operation': 'This operation has no reviewed execution policy.',
  'wrong-release': 'The local release could not be verified. Reload Covex Test.',
  'no-chain': 'Local simulation has no connected network or wallet.',
  'service-offline': 'Test diagnostics are unavailable. Local editing and export still work.',
  'wrong-service': 'The service profile does not match this test release.',
  'stale-service': 'Refresh diagnostics to check the current network instance.',
  suspended: 'This test service is paused. Local editing and export still work.',
  'reset-pending': 'This instance may lose data. Export your work and retain previous records separately.',
  'setup-required': 'No network service is approved for this operation. Use local tools or inspect a public record.',
  'wrong-record': 'Use the reviewed public reference and capture for this release and operation.',
  'wrong-instance': 'The full network ID or reset generation does not match. Keep the record for historical review.',
  'stale-record': 'Use a fresh observation inside the reviewed time window.',
  'wrong-node': 'The node identity, endpoint, build or active rules do not match the reviewed instance.',
  'node-offline': 'A connected, synchronized node must support this exact operation.',
  'wrong-wallet': 'The test wallet, account generation, network or requested method does not match.',
  'wrong-program': 'The program, history or verification context does not match this operation.',
  'unverified-account': 'Matching records cannot authenticate an isolated wallet account or authorize an action.',
  'unapproved-endpoint': 'Matching records cannot approve a node endpoint or enable a network action.',
})

// Same redacted reference/capture vocabulary as scripts/test-lab-service/diagnose.py.
// This comparison produces an explanation only. Neither supplied document is a
// trusted endpoint registry, account identity or source of execution authority.
function compare({ operation, network, environment, review, capture, now }, epoch) {
  if (!fields(review, [...base, ...node, 'reviewedAt', 'validUntil']) ||
      !fields(capture, [...base, 'observedAt', 'node']) ||
      review.schema !== 'covex-test-review-v1' || capture.schema !== 'covex-test-observation-v1' ||
      review.origin !== ORIGIN || review.operation !== operation || review.revision !== environment.revision ||
      !matches(capture, review, ['origin', 'operation', 'revision'])) return 'wrong-record'
  if (review.network !== network || review.epoch !== epoch) return 'wrong-instance'
  if (![review.reviewedAt, capture.observedAt, review.validUntil].every(stamp) ||
      !(review.reviewedAt <= capture.observedAt && capture.observedAt <= now && now < review.validUntil) ||
      now - capture.observedAt > MAX_AGE_SECONDS) return 'stale-record'
  if (!fields(capture.node, [...node, 'connected', 'synced', 'operationChecked']) ||
      !node.slice(2).every(name => tag(review[name])) || !matches(capture.node, review, node)) return 'wrong-node'
  if (capture.node.connected !== true || capture.node.synced !== true || capture.node.operationChecked !== true) {
    return 'node-offline'
  }
  if (walletFree.has(operation)) {
    if (review.wallet !== null || capture.wallet !== null) return 'wrong-wallet'
  } else {
    const flags = ['connected', 'separateAccount', 'testFundsOnly', 'operationChecked']
    if (!fields(review.wallet, wallet) || !tag(review.wallet.adapterBuild) ||
        !stamp(review.wallet.accountEpoch) || review.wallet.accountEpoch > MAX_EPOCH ||
        !fields(capture.wallet, [...wallet, ...chain, ...flags]) ||
        !matches(capture.wallet, review, chain) || !matches(capture.wallet, review.wallet, wallet) ||
        !flags.every(key => capture.wallet[key] === true)) return 'wrong-wallet'
  }
  if (programs.has(operation)) {
    const flags = ['historyAvailable', 'runtimeCompatible', 'operationChecked']
    if (!fields(review.program, program) || !program.every(key => tag(review.program[key])) ||
        !fields(capture.program, [...program, ...chain, ...flags]) ||
        !matches(capture.program, review, chain) || !matches(capture.program, review.program, program) ||
        !flags.every(key => capture.program[key] === true)) return 'wrong-program'
  } else if (review.program !== null || capture.program !== null) return 'wrong-program'
  return walletFree.has(operation) ? 'unapproved-endpoint' : 'unverified-account'
}

export function evaluateOperation({ network, environment, operation, review, capture, now = clock() }) {
  const validTarget = typeof network === 'string' && Object.hasOwn(NETWORKS, network)
  const local = LOCAL_OPERATIONS.includes(operation)
  const supported = local || NETWORK_OPERATIONS.includes(operation)
  let epoch = null
  const result = code => {
    const allowed = code === 'local-only'
    return Object.freeze({
      allowed, code, reason: messages[code], mode: allowed ? 'local' : 'blocked',
      operation: supported ? operation : null, network: validTarget ? network : null, epoch,
      instanceId: allowed ? 'editor-' + network : null,
    })
  }
  if (!validTarget) return result('unknown-target')
  if (!supported) return result('unknown-operation')
  const revision = environment?.revision
  if (typeof revision !== 'string' || !/^[a-f0-9]{40}$/.test(revision) || /^0+$/.test(revision)) return result('wrong-release')
  if (local) return result('local-only')
  if (network === 'local') return result('no-chain')
  if (environment.service === 'mismatch') return result('wrong-service')
  if (environment.service === 'stale') return result('stale-service')
  if (!['ready', 'suspended'].includes(environment.service)) return result('service-offline')
  let selected
  try {
    const reference = { ...identity(revision), ok: environment.service === 'ready' }
    selected = verifyStatus(revision, reference, environment.status).profiles.find(row => row.id === network)
  } catch { return result('wrong-service') }
  if (!stamp(now) || !stamp(environment.checkedAt) ||
      environment.checkedAt > now || now - environment.checkedAt > MAX_AGE_SECONDS) return result('stale-service')
  epoch = selected.epoch
  if (selected.reset === 'pending') return result('reset-pending')
  if (selected.status === 'suspended' || environment.service === 'suspended') return result('suspended')
  if (!review && !capture) return result('setup-required')
  return result(compare({ operation, network, environment, review, capture, now }, epoch))
}

// One outstanding local result per operation. Invalidate synchronously before a
// scope change, so a late callback cannot restore a previous project's state.
export function createOperationScope(network, environment) {
  const pending = new Map()
  let retired = false
  let changing = false

  function invalidate() {
    if (changing) return
    changing = true
    const entries = Array.from(pending.values())
    pending.clear()
    try { for (const controller of entries) controller.abort() }
    finally { changing = false }
  }
  function retire() {
    retired = true
    invalidate()
  }
  const decision = (operation, diagnostics = environment) => {
    const result = evaluateOperation({ network, environment: diagnostics, operation })
    if (!retired && !changing) return result
    return Object.freeze({ ...result, allowed: false, code: 'context-changed', mode: 'blocked', instanceId: null,
      reason: 'This editor context changed. Retry in the current workspace.' })
  }
  function beginLocal(operation) {
    const verdict = decision(operation)
    if (retired || changing) throw new Error('This editor context changed. Retry in the current workspace.')
    if (!verdict.allowed) throw new Error(verdict.reason)
    const previous = pending.get(operation)
    const controller = new AbortController()
    pending.set(operation, controller)
    const current = () => !retired && pending.get(operation) === controller && !controller.signal.aborted
    previous?.abort()
    return Object.freeze({
      signal: controller.signal, current,
      finish() { if (current()) pending.delete(operation) },
    })
  }
  return Object.freeze({ decision, beginLocal, invalidate, retire })
}
