import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { NETWORKS, ORIGIN } from './environment.js'
import { LOCAL_OPERATIONS, NETWORK_OPERATIONS, createOperationScope, evaluateOperation } from './eligibility.js'

const template = JSON.parse(readFileSync(new URL('../../scripts/test-lab-service/fixtures/status.local.json', import.meta.url)))
const now = 1800000000
const revision = template.revision
const profiles = ['local', 'testnet-10', 'testnet-14', 'simnet']
const local = ['edit', 'import', 'export', 'compile', 'simulate', 'preview', 'inspect', 'review']
const remote = ['node-read', 'wallet-review', 'sign-test', 'broadcast-test', 'claim-test', 'recover-test',
  'asset-transfer', 'pay-test', 'link-test', 'guest-replay', 'proof-check', 'settlement-review']

function examples(operation = 'settlement-review', network = 'testnet-10') {
  const environment = { revision, service: 'ready', checkedAt: now, status: structuredClone(template) }
  const chain = { network, epoch: 1, instanceId: '1'.repeat(64), genesis: '2'.repeat(64), endpointId: '3'.repeat(64) }
  const node = { ...chain, nodeBuild: '4'.repeat(64), rulesId: '5'.repeat(64) }
  const base = { operation, revision, origin: ORIGIN, wallet: null, program: null }
  const review = { schema: 'covex-test-review-v1', ...base, ...node, reviewedAt: now - 120, validUntil: now + 60 }
  const capture = { schema: 'covex-test-observation-v1', ...base, observedAt: now,
    node: { ...node, connected: true, synced: true, operationChecked: true } }
  if (!['node-read', 'guest-replay', 'proof-check'].includes(operation)) {
    review.wallet = { adapterBuild: '6'.repeat(64), accountEpoch: 1 }
    capture.wallet = { ...chain, ...review.wallet, connected: true, separateAccount: true, testFundsOnly: true, operationChecked: true }
  }
  if (['guest-replay', 'proof-check', 'settlement-review'].includes(operation)) {
    review.program = { deploymentId: '7'.repeat(64), guestId: '8'.repeat(64), verifierId: '9'.repeat(64),
      laneId: 'a'.repeat(64), covenantId: 'b'.repeat(64), commitmentId: 'c'.repeat(64) }
    capture.program = { ...chain, ...review.program, historyAvailable: true, runtimeCompatible: true, operationChecked: true }
  }
  return { operation, network, environment, review, capture, now }
}

function denied(input, code) {
  const verdict = evaluateOperation(input)
  expect(verdict).toMatchObject({ allowed: false, mode: 'blocked', instanceId: null, code })
  expect(verdict.reason.length).toBeGreaterThan(10)
  expect(Object.isFrozen(verdict)).toBe(true)
}

describe('Operation readiness', () => {
  it('pins every local and external operation to an explicit profile', () => {
    expect(Object.keys(NETWORKS)).toEqual(profiles)
    expect(LOCAL_OPERATIONS).toEqual(local)
    expect(NETWORK_OPERATIONS).toEqual(remote)
    for (const network of [undefined, 'testnet', 'testnet-1', 'mainnet', 'local ', 'simnet-1', '__proto__']) {
      denied({ ...examples(), network, operation: 'export' }, 'unknown-target')
    }
    for (const operation of ['send', 'sign', 'broadcast-test ', null, 'constructor', '']) {
      denied({ ...examples(), operation }, 'unknown-operation')
    }
    for (const candidate of ['0'.repeat(40), null, 'abcd']) {
      denied({ ...examples('edit'), environment: { revision: candidate } }, 'wrong-release')
    }
  })

  it('keeps source portable and scoped by editor across service outages', () => {
    for (const network of profiles) for (const operation of local) {
      for (const service of ['checking', 'suspended', 'offline', 'stale', 'mismatch', 'ready']) {
        const verdict = evaluateOperation({ network, operation, environment: { revision, service } })
        expect(verdict).toMatchObject({ network, operation, mode: 'local', allowed: true, code: 'local-only',
          instanceId: 'editor-' + network, epoch: null })
      }
    }
  })

  it('keeps even perfectly matching public captures separate from authority on each profile', () => {
    for (const operation of remote) for (const network of profiles) {
      const input = examples(operation, network)
      denied(input, network === 'local' ? 'no-chain' : input.review.wallet ? 'unverified-account' : 'unapproved-endpoint')
      denied({ ...input, review: undefined, capture: undefined }, network === 'local' ? 'no-chain' : 'setup-required')
      expect(() => createOperationScope(network, input.environment).beginLocal(operation)).toThrow()
    }
  })

  it('requires a fresh compatible release, status and policy for this operation', () => {
    const input = examples()
    for (const checkedAt of [now + 1, now - 61, 0, '1', null]) {
      denied({ ...input, environment: { ...input.environment, checkedAt } }, 'stale-service')
    }
    for (const service of ['offline', 'checking', undefined]) {
      denied({ ...input, environment: { ...input.environment, service } }, 'service-offline')
    }
    denied({ ...input, operation: 'wallet-review' }, 'wrong-record')
    denied({ ...input, network: 'testnet-14' }, 'wrong-instance')
    for (const change of [{ enabledNetworks: ['local', input.network] }, { revision: 'a'.repeat(40) }, { profiles: [] },
      { controls: { signing: true } }, { origin: 'https://covex.studio' }]) {
      denied({ ...input, environment: { ...input.environment, status: { ...template, ...change } } }, 'wrong-service')
    }
    for (const changed of [{ schema: 'other' }, { origin: 'https://covex.studio' }, { revision: 'a'.repeat(40) },
      { operation: 'sign-test' }, { approved: true }]) {
      denied({ ...input, capture: { ...input.capture, ...changed } }, 'wrong-record')
      denied({ ...input, review: { ...input.review, ...changed } }, 'wrong-record')
    }
    for (const observedAt of [now - 61, now + 1, now + .5, null, now - 3600]) {
      denied({ ...input, capture: { ...input.capture, observedAt } }, 'stale-record')
    }
    denied({ ...input, review: { ...input.review, validUntil: now } }, 'stale-record')
  })

  it('detects an isolated reset and prevents reuse of an old instance after restart', () => {
    const input = examples()
    const profile = input.environment.status.profiles[1]
    Object.assign(profile, { reset: 'pending', status: 'reset-pending',
      reason: 'This network may lose data. Export editable work and reconcile prior activity separately.' })
    denied(input, 'reset-pending')
    denied(examples('node-read', 'simnet'), 'unapproved-endpoint')
    Object.assign(profile, { reset: 'completed', status: 'setup-required', epoch: 2,
      reason: 'Keep earlier records for reference only. Verify the new instance before reconnecting.' })
    denied(input, 'wrong-instance')
    input.review.epoch = 2
    denied(input, 'wrong-node')
    input.capture.node.epoch = 2
    denied(input, 'wrong-wallet')
    input.capture.wallet.epoch = 2
    denied(input, 'wrong-program')
    input.capture.program.epoch = 2
    denied(input, 'unverified-account')
    Object.assign(profile, { status: 'suspended', reason: 'This test service is paused. Local editing and export remain available.' })
    denied(input, 'suspended')
    expect(evaluateOperation({ ...input, operation: 'export' }).allowed).toBe(true)
  })

  it('invalidates mixed networks, changed components, provider state and unverified capabilities', () => {
    const mutations = {
      node: ['network', 'epoch', 'instanceId', 'endpointId', 'genesis', 'nodeBuild', 'rulesId'],
      wallet: ['network', 'epoch', 'instanceId', 'endpointId', 'genesis', 'adapterBuild', 'accountEpoch',
        'connected', 'testFundsOnly', 'operationChecked', 'separateAccount'],
      program: ['network', 'epoch', 'instanceId', 'endpointId', 'genesis', 'guestId', 'verifierId',
        'covenantId', 'laneId', 'deploymentId', 'commitmentId', 'historyAvailable', 'runtimeCompatible', 'operationChecked'],
    }
    for (const [family, names] of Object.entries(mutations)) for (const key of names) {
      const input = examples()
      const current = input.capture[family][key]
      input.capture[family][key] = key === 'network' ? 'testnet' :
        typeof current === 'string' ? 'f'.repeat(64) : current === true ? false : 2
      denied(input, 'wrong-' + family)
    }
    for (const key of ['connected', 'synced', 'operationChecked']) {
      const input = examples()
      input.capture.node[key] = 1
      denied(input, 'node-offline')
    }
    const input = examples()
    input.review.endpointId = input.capture.node.endpointId = 'unknown'
    denied(input, 'wrong-node')
    const plain = examples('node-read')
    plain.capture.wallet = input.capture.wallet
    denied(plain, 'wrong-wallet')
  })
})

describe('Late results', () => {
  it('retires old work synchronously and never moves it onto another network', async () => {
    const { environment } = examples()
    const scope = createOperationScope('testnet-10', environment)
    const previous = scope.beginLocal('import')
    const simultaneous = scope.beginLocal('preview')
    const pending = Promise.resolve().then(() => previous.current())
    const latest = scope.beginLocal('import')
    expect(previous.signal.aborted).toBe(true)
    previous.finish()
    expect(latest.current()).toBe(true)
    expect(simultaneous.current()).toBe(true)
    scope.retire()
    expect(await pending).toBe(false)
    expect(latest.signal.aborted).toBe(true)
    expect(simultaneous.current()).toBe(false)
    expect(scope.decision('edit').allowed).toBe(false)
    expect(() => scope.beginLocal('edit')).toThrow()
    const next = createOperationScope('testnet-14', environment)
    expect(next.decision('edit').instanceId).toBe('editor-testnet-14')
    expect(latest.current()).toBe(false)
  })

  it('invalidates project work before callbacks and keeps completed work separate', () => {
    const scope = createOperationScope('local', { revision })
    const done = scope.beginLocal('export')
    done.finish()
    done.finish()
    expect(done.current()).toBe(false)
    const live = scope.beginLocal('import')
    let staleAccepted = true
    live.signal.addEventListener('abort', () => {
      staleAccepted = live.current() || scope.decision('edit').allowed
    })
    scope.invalidate()
    expect(staleAccepted).toBe(false)
    expect(done.signal.aborted).toBe(false)
    expect(scope.beginLocal('import').current()).toBe(true)
  })
})
