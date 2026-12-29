import { describe, expect, it } from 'vitest'
import { buildModel, checkpoint, guestAdapter, reconcile, replay } from '../../../src/lib/vprogModel.js'
import { exportProject, importProject } from '../../../src/lib/vprogProject.js'
import { inspectJournal, inspectReplay, modelSample } from '../history.js'
import { summaryFile } from '../tools.js'

const pins = {
  320: 'f3b750e97d1cb073dc0d8c6bd8aead4773e4d33f',
  352: 'b8d6de02c754180a66c350e6d882acbfdf4279a3',
}
const field = n => n.toString(16).padStart(64, '0')
const mock = (size, offset) => [
  100 + offset, 200 + offset, 101 + offset, 201 + offset, 301 + offset,
  401, 501, 601, 701, ...(size === 352 ? [801] : []), 901,
].map(field).join('')
const change = (line, slot, value = 9999) => line.slice(0, slot * 64) + field(value) + line.slice((slot + 1) * 64)
const lines = (size, count) => Array.from({ length: count }, (_, i) => mock(size, i))
const reference = (size, count) => ({
  schema: 'covex.test.journal-reference.v1', formatBytes: size, records: count,
  previousState: field(100), previousLaneTip: field(200), finalState: field(100 + count), finalLaneTip: field(200 + count),
  finalSequenceCommitment: field(300 + count), covenantId: field(401), transactionImageId: field(501),
  batchImageId: field(601), laneKey: field(901),
})
function inspect(lines, ref) {
  return inspectReplay(lines.join('\r\n'), ref ? JSON.stringify(ref) : '')
}

for (const size of [320, 352]) describe('Public ' + size + '-byte journal readings', () => {
  it('distinguishes the two encoder pins and field boundaries without executing a guest', () => {
    const line = mock(size, 0)
    const result = inspectJournal(line, JSON.stringify(reference(size, 1)))
    expect(result.references.encoder).toBe(pins[size])
    expect(result.identifiers['Permission script hash']).toBe(field(701))
    expect(result.identifiers['Lane key']).toBe(field(901))
    expect(result.identifiers['Deposit script hash']).toBe(size === 352 ? field(801) : undefined)
    expect(result.facts['Lane key offset']).toBe(size - 32)
    expect(result.facts['Sequence check']).toBe('Reference fields match')
    for (const bad of [line.slice(2), line + 'ff', line.slice(1)]) expect(() => inspectJournal(bad)).toThrow()
  })

  it('compares 64 ordered records against a separate reference and fails any mismatched reference field', () => {
    const series = lines(size, 64)
    const ref = reference(size, 64)
    const result = inspect(series, ref)
    expect(result.facts).toMatchObject({ Records: 64, 'Links checked': 63, 'Sequence check': 'Reference fields match' })
    expect(JSON.parse(summaryFile(result, true, true))).toMatchObject({
      nativeExecuted: false, guestExecutionVerified: false, proofVerified: false,
      actionAuthorized: false, transactionAccepted: false, settled: false, paymentVerified: false,
    })
    for (const key of Object.keys(ref)) expect(() => inspect(series, { ...ref, [key]: field(999) })).toThrow(key)
    expect(() => inspect(series.slice(0, 63), ref)).toThrow(/records/)
    expect(() => inspect(lines(size, 65))).toThrow(/64/)
  })

  it('refuses missing, duplicate, reordered, wrong-format or changed-program evidence mid-chain', () => {
    const [first, second, third] = lines(size, 3)
    const malformed = [
      [first, third], [first, second, third, first], [first, third, second],
      [first, mock(size === 320 ? 352 : 320, 1), third],
      ...[0, 1, 2, 3, 5, 6, 7, size / 32 - 1].map(slot => [first, change(second, slot), third]),
    ]
    for (const broken of malformed) expect(() => inspect(broken)).toThrow()
    for (const slot of [5, 6, 7, size / 32 - 1]) {
      const wrongIdentity = lines(size, 3).map(line => change(line, slot))
      expect(() => inspect(wrongIdentity, reference(size, 3))).toThrow(/independent reference/)
    }
  })
})

describe('Offline program and restoration boundaries', () => {
  it('restores a checkpoint from all preceding actions and conserves fictional credits at every step', () => {
    const raw = modelSample()
    const { project } = importProject(raw)
    const artifact = buildModel(project.source)
    const first = replay(artifact, project.records.slice(0, 2))
    const saved = checkpoint(first)
    const restored = replay(artifact, project.records, saved)
    const full = replay(artifact, project.records)
    expect(restored).toEqual(full)
    expect(full.trace.map(step => step.verdict)).toEqual(['pending', 'accepted', 'replay'])
    for (const step of full.trace) expect(step.after.available + step.after.reserved).toBe(1000)
    expect(full.state).toMatchObject({ available: 750, reserved: 250 })
    expect(inspectReplay(raw).identifiers['Final checkpoint']).toBe(full.head)
    expect(() => replay(artifact, project.records.slice(0, 1), saved)).toThrow(/complete history/)
    expect(() => replay(artifact, project.records, { ...saved, state: first.trace[0].before })).toThrow(/checkpoint/)
    expect(() => replay(artifact, project.records, { ...saved, head: field(9999) })).toThrow(/checkpoint/)
    expect(guestAdapter).toMatchObject({ kind: 'local-model', native: false, enabledForValue: false })
    expect(artifact.manifest).toMatchObject({ native: false, enabledForValue: false })
    expect(JSON.parse(raw).recovery.proof).toEqual({ native: false, verified: false, settled: false })
  })

  it('keeps duplicates inert and invalidates affected dependencies when history is removed or disputed', () => {
    const { project } = importProject(modelSample())
    const { records } = project
    const artifact = buildModel(project.source)
    const prior = replay(artifact, records)
    const repeated = reconcile(artifact, prior, [...records, ...records])
    expect(repeated.current).toEqual(prior)
    expect(repeated.invalidateDependencies).toBe(false)
    const truncated = reconcile(artifact, prior, records.slice(0, 1))
    expect(truncated.invalidated).toHaveLength(2)
    expect(truncated.current.state).toMatchObject({ available: 1000, reserved: 0 })
    expect(truncated.invalidateDependencies).toBe(true)
    const broken = reconcile(artifact, prior, [records[0], records[2]])
    expect(broken.current).toMatchObject({ stale: true, position: 1 })
    expect(broken.current.state).toEqual(truncated.current.state)
    expect(() => checkpoint(broken.current)).toThrow(/stale/)
  })

  it('refuses stale projects after re-export and rejects purported execution or settlement evidence', () => {
    const raw = modelSample()
    for (const edit of [
      project => { project.records.splice(1, 1) },
      project => { project.records[1].parent = field(666) },
      project => { project.records[1].program = field(666) },
      project => { project.records[1].lane = 'other' },
      project => { project.records[1].network = 'testnet-14' },
      project => { project.source += '\n' },
    ]) {
      const { project } = importProject(raw)
      edit(project)
      const exported = exportProject(project)
      expect(JSON.parse(exported).checkpoint).toBeNull()
      expect(() => inspectReplay(exported)).toThrow(/history/)
    }
    for (const key of ['native', 'verified', 'settled']) {
      const fake = JSON.parse(raw)
      fake.recovery.proof[key] = true
      expect(() => inspectReplay(JSON.stringify(fake))).toThrow(/checkpoint/)
    }
    expect(() => inspectReplay(raw, field(123))).toThrow(/no sequence/)
    const legacy = JSON.stringify({ ...JSON.parse(raw), schema: 'unsupported' })
    expect(importProject(legacy).opaque).toBe(legacy)
    expect(() => inspectReplay(legacy)).toThrow(/version 1/)
  })
})
