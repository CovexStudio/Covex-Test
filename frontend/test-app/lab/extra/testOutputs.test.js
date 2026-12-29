import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { NETWORKS, identity, verifyStatus } from '../../environment.js'
import { networkSample } from '../observations.js'
import { reviewChanged, summaryFile, tools } from '../tools.js'
import { inspectTestOutputs, testOutputSample, testOutputTool } from './testOutputs.js'
import { hostedTools } from './hostedTools.js'

const fixture = JSON.parse(readFileSync(new URL('../../../../scripts/test-lab-service/fixtures/status.local.json', import.meta.url), 'utf8'))
const now = 1812345678
const revision = fixture.revision
const shot = '7'.repeat(64)
const covenantId = 'c'.repeat(64)
const cap = '18446744073709551615'
const digest = text => createHash('sha256').update(text, 'utf8').digest('hex')

function context(network = 'testnet-14', epoch = 1, reset = 'none') {
  const status = structuredClone(fixture)
  const target = status.profiles.find(row => row.id === network)
  target.epoch = epoch
  if (reset === 'pending') Object.assign(target, {
    reset, status: 'reset-pending',
    reason: 'This network may lose data. Export editable work and reconcile prior activity separately.',
  })
  else if (epoch > 1) Object.assign(target, {
    reset: 'completed', reason: 'Keep earlier records for reference only. Verify the new instance before reconnecting.',
  })
  return { now, network, environment: { revision, checkedAt: now, service: 'ready', status: verifyStatus(revision, identity(revision), status) } }
}

function row(index = 1) {
  return { transactionId: '8'.repeat(64), index, covenantId, amountSompi: '9007199254740993', blockDaaScore: '63548092' }
}

function pair(ctx = context()) {
  const [capture, subject] = networkSample(ctx)
  const observation = JSON.parse(capture)
  const review = JSON.parse(subject)
  Object.assign(observation.node, { connected: true, synced: true, operationChecked: true })
  const scope = { covenantId, blockId: shot, virtualDaaScore: '63548097' }
  const report = { schema: 'covex.test.outputs.v1', observation, ...scope,
    outputs: [row(0), { ...row(1), amountSompi: '100000001' }] }
  return { report, reference: { schema: 'covex.test.outputs-review.v1', review, ...scope } }
}

// Recompute the file hash deliberately on most negative checks. Matching bytes
// alone must not bypass network, permission, output or identity validation.
function encode({ report, reference }) {
  const raw = JSON.stringify(report)
  return [raw, JSON.stringify({ ...reference, reportSha256: digest(raw) })]
}
const inspect = (packet, ctx = context()) => inspectTestOutputs(...encode(packet), ctx)

describe('Public test output importer', () => {
  it('is hosted only and leaves the shared offline tool list unchanged', () => {
    expect(hostedTools).toEqual([...tools, testOutputTool])
    expect(tools.map(tool => tool.key)).not.toContain('outputs')
    expect(testOutputTool.inspect).toBe(inspectTestOutputs)
    expect(testOutputTool.samples[0][1]).toBe(testOutputSample)
    expect(testOutputTool.key).toBe('outputs')
  })

  for (const network of Object.keys(NETWORKS)) {
    it('demonstrates a disconnected, labeled example in ' + network, () => {
      const ctx = context(network)
      const [raw, expected] = testOutputSample(ctx)
      expect(JSON.parse(raw).observation.node.connected).toBe(false)
      expect(JSON.parse(expected).reportSha256).toBe(digest(raw))
      const report = inspectTestOutputs(raw, expected, ctx)
      expect(report.title).toBe('Recorded test outputs')
      expect(report.facts['Recorded sompi']).toBe('9007199354740994')
      expect(report.references.classification).toBe('example')
      expect(report.description).toMatch(/example/i)
    })
  }

  for (const network of ['testnet-10', 'testnet-14', 'simnet']) {
    it('compares exact units but grants no entitlement for ' + network, () => {
      const ctx = context(network, 8)
      const report = inspect(pair(ctx), ctx)
      expect(report.method).toBe('inventory-test-outputs')
      expect(report.facts).toMatchObject({ 'Reported target': NETWORKS[network], 'Recorded sompi': '9007199354740994',
        'Instance check': 'Unverified', 'Reset epoch': '8' })
      expect(report.table.rows).toEqual([['8'.repeat(64) + ':0', '9007199254740993'], ['8'.repeat(64) + ':1', '100000001']])
      expect(report.references).toMatchObject({ classification: 'file-only', target: network, observedEpoch: 8, observedAt: now })
      const hidden = summaryFile(report, false, false)
      for (const value of [shot, covenantId, '8'.repeat(64), '1'.repeat(64), '9007199354740994']) expect(hidden).not.toContain(value)
      const exported = JSON.parse(summaryFile(report, true, true))
      expect(exported).toMatchObject({ liveVerified: false, actionAuthorized: false, settled: false, transactionAccepted: false })
      expect(exported.identifiers['Covenant ID']).toBe(covenantId)
      expect(exported.identifiers['Instance ID']).toBe('1'.repeat(64))
      expect(exported).not.toHaveProperty('table')
      expect(exported).not.toHaveProperty('balance')
    })
  }

  it('keeps test profiles separate and requires deliberate profile selection for actual files', () => {
    for (const other of ['local', 'simnet', 'testnet-10', 'mainnet', 'testnet']) {
      expect(() => inspect(pair(), { ...context(), network: other })).toThrow(/network|profile/i)
    }
    for (const network of ['mainnet', 'testnet', 'local', 'testnet-11', 'Testnet-14']) {
      const packet = pair()
      packet.report.observation.node.network = packet.reference.review.network = network
      expect(() => inspect(packet)).toThrow()
    }
    expect(() => inspectTestOutputs('{"schema":"mainnet","outputs":[]}', '{}', context())).toThrow()
    expect(() => inspectTestOutputs('{"schema":"covex.test.outputs.v1"}', '', context())).toThrow()
  })

  it('requires an independent reference for the exact UTF-8 bytes and block scope', () => {
    const packet = pair()
    const [raw, expected] = encode(packet)
    expect(() => inspectTestOutputs(raw + '\n', expected, context())).toThrow(/digest|bytes/i)
    expect(() => inspectTestOutputs(raw.replace('100000001', '100000002'), expected, context())).toThrow(/digest|bytes/i)
    for (const key of ['covenantId', 'blockId', 'virtualDaaScore']) {
      const copy = pair()
      copy.reference[key] = key === 'virtualDaaScore' ? '63548098' : 'e'.repeat(64)
      expect(() => inspect(copy)).toThrow()
    }
    for (const key of ['instanceId', 'genesis', 'endpointId', 'nodeBuild', 'rulesId', 'epoch']) {
      const copy = pair()
      copy.report.observation.node[key] = key === 'epoch' ? 2 : 'e'.repeat(64)
      expect(() => inspect(copy)).toThrow()
    }
    packet.reference.review.instanceId = packet.report.observation.node.instanceId = '0'.repeat(64)
    expect(() => inspect(packet)).toThrow()
    expect(() => inspect(pair(), { ...context(), environment: { ...context().environment, revision: '2'.repeat(40) } })).toThrow()
  })

  it('does not silently coerce numeric, malformed, zero, duplicate or conflicted outpoints', () => {
    const invalid = [
      { index: -1 }, { index: '1' }, { index: 0 }, { index: 4294967296 },
      { transactionId: '0'.repeat(64) }, { transactionId: 'F'.repeat(64) }, { covenantId: 'd'.repeat(64) },
      { blockDaaScore: '63548093' }, { blockDaaScore: '63548098' }, { blockDaaScore: 63548092 },
      { amountSompi: '18446744073709551616' }, { amountSompi: '01' }, { amountSompi: 1 }, { amountSompi: '0' },
      { amountSompi: '1.0' }, { amountSompi: '-1' }, { amountSompi: '1e8' }, { extra: 'unexpected' },
    ]
    for (const patch of invalid) {
      const packet = pair()
      Object.assign(packet.report.outputs[1], patch)
      expect(() => inspect(packet)).toThrow()
    }
    const [raw, expected] = encode(pair())
    for (const spelling of ['"index":-0', '"index":0,"i\\u006edex":0', '"index":0.0', '"index":0e0']) {
      const bad = raw.replace('"index":0', spelling)
      expect(() => inspectTestOutputs(bad, expected.replace(digest(raw), digest(bad)), context())).toThrow()
    }
  })

  it('checks size, public-only fields and exact schemas even for obsolete reports', () => {
    for (const edit of [
      p => { p.reference.extra = true }, p => { p.report.private = true }, p => { p.report.schema += '2' },
      p => { p.reference.schema += '2' }, p => { p.reference.review.wallet = {} },
      p => { p.report.observation.program = {} }, p => { p.report.observation.node.url = 'unsupported' },
      p => { p.report.observation.operation = 'not-a-read' }, p => { p.report.outputs = {} },
      p => { p.report.outputs = Array.from({ length: 501 }, (_, i) => row(i)) },
    ]) {
      const packet = pair()
      edit(packet)
      expect(() => inspect(packet, context('testnet-14', 2))).toThrow()
    }
    const [raw, expected] = encode(pair())
    expect(() => inspectTestOutputs(' '.repeat(256 * 1024) + raw, expected, context())).toThrow(/256 KiB/)
    expect(() => inspectTestOutputs(raw, ' '.repeat(8192) + expected, context())).toThrow(/8 KiB/)
  })

  it('handles the full row limit, precise uint64 and absent rows without inventing a zero balance', () => {
    const packet = pair()
    packet.report.outputs = Array.from({ length: 500 }, (_, i) => ({ ...row(i), amountSompi: cap }))
    packet.report.outputs[499].index = 4294967295
    let report = inspect(packet)
    expect(report.table.rows).toHaveLength(500)
    expect(report.facts['Recorded sompi']).toBe((500n * BigInt(cap)).toString())
    packet.report.outputs = []
    report = inspect(packet)
    expect(report.table.rows).toEqual([])
    expect(report.facts['Recorded sompi']).toBe('No rows supplied')
  })
})

describe('Reset and outage boundaries', () => {
  const historical = report => {
    expect(report.references.classification).toBe('historical')
    expect(report.title).toBe('Historical record only')
    expect(report).not.toHaveProperty('table')
    expect(report.facts).not.toHaveProperty('Recorded sompi')
    expect(JSON.stringify(report)).not.toContain('9007199254740993')
    expect(report.identifiers['Instance ID']).toBe('1'.repeat(64))
  }

  it('keeps an earlier record tied to its source after reset with no totals or reusable outputs', () => {
    const old = pair()
    const reset = context('testnet-14', 2)
    const result = inspect(old, { ...reset, now: now + 86400, environment: { ...reset.environment, checkedAt: now + 86400 } })
    historical(result)
    expect(result.description).toMatch(/reset/i)
    expect(result.references.observedEpoch).toBe(1)
    expect(result.facts['Service epoch']).toBe('2')
    expect(() => inspect(pair(reset))).toThrow(/epoch/i)
    historical(inspect(old, context('testnet-14', 1, 'pending')))
    expect(inspect(pair(reset), reset).references.classification).toBe('file-only')
  })

  it('separates unavailable status, mismatched service identity and stale captures from valid comparisons', () => {
    for (const service of ['checking', 'offline', 'stale']) {
      const ctx = context()
      ctx.environment = { revision, service, status: null }
      historical(inspect(pair(), ctx))
    }
    const ctx = context()
    ctx.environment.service = 'mismatch'
    expect(() => inspect(pair(), ctx)).toThrow()
    const fake = context()
    fake.environment.status = { ...fake.environment.status, controls: { ...fake.environment.status.controls, signing: true } }
    expect(() => inspect(pair(), fake)).toThrow()
    for (const tag of ['synced', 'operationChecked', 'connected']) {
      const packet = pair()
      packet.report.observation.node[tag] = false
      historical(inspect(packet))
    }
    expect(inspect(pair(), { ...context(), now: now + 60 }).references.classification).toBe('file-only')
    historical(inspect(pair(), { ...context(), now: now + 61 }))
    historical(inspect(pair(), { ...context(), now: now + 300 }))
    expect(() => inspect(pair(), { ...context(), now: now - 1 })).toThrow()
  })

  it('checks service freshness independently of the timestamps inside a fresh file', () => {
    for (const checkedAt of [undefined, 0, now + 1, now - 61]) {
      const ctx = context()
      ctx.environment.checkedAt = checkedAt
      historical(inspect(pair(), ctx))
    }
    const active = context()
    active.environment.checkedAt = now - 60
    expect(inspect(pair(), active).references.classification).toBe('file-only')
  })

  it('rejects invalid review windows even for historical records and invalidates on profile changes', () => {
    const packet = pair()
    packet.reference.review.validUntil = now
    expect(() => inspect(packet, context('testnet-14', 2))).toThrow()
    const state = { network: 'testnet-14', epoch: 1, revision, scope: 'ready/none/setup-required', tool: 'outputs' }
    const report = { ...state, profileEpoch: 1 }
    expect(reviewChanged(report, state)).toBe(false)
    for (const patch of [{ network: 'local' }, { epoch: 2 }, { scope: 'ready/pending/reset-pending' }, { revision: '0'.repeat(40) }]) {
      expect(reviewChanged(report, { ...state, ...patch })).toBe(true)
    }
  })
})
