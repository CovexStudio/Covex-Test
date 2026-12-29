import { describe, expect, it } from 'vitest'
import { ASSET_SAMPLE, inspectAssets, readKccState, receiveSample } from './assets.js'
import { inspectJournal, inspectReplay, modelSample, sampleJournal } from './history.js'
import { inspectObservation, networkSample } from './observations.js'
import { MAX_INPUT, documentOf, textWithinLimit, uint64 } from './records.js'
import { ENGINE, SCRIPT_SAMPLE, inspectScript } from './script.js'
import { reviewChanged, summaryFile, tools } from './tools.js'

const context = {
  network: 'testnet-14', now: 1812345678,
  environment: { revision: 'ab'.repeat(20), service: 'ready',
    status: { profiles: [{ id: 'testnet-14', epoch: 4, reset: 'completed', status: 'setup-required' }] } },
}
const cap = '18446744073709551615'
const scriptId = '4ae81572f06e1b88fd5ced7a1a000945432e83e1551e6f721ee9c00b8cc33260'
const encode = JSON.stringify
const replaceBytes = (hex, start, bytes) =>
  hex.slice(0, 2 * start) + bytes + hex.slice(2 * start + bytes.length)
const comparison = () => ({
  schema: 'covex.test.tn14.comparison.v1',
  runs: [false, true].map(pqOpcodes => ({
    target: 'testnet-14', mode: 'standalone', engineRevision: ENGINE,
    scriptSha256: scriptId, scriptBytes: 1, flags: { pqOpcodes, sigOpScriptUnits: '100' },
    budgetScriptUnits: cap, usedScriptUnits: pqOpcodes ? '8' : '9007199254740993',
    outcome: pqOpcodes ? 'accepted' : 'budget-exceeded',
  })),
})
const transfer = () => JSON.parse(receiveSample())

describe('Exact public input formats', () => {
  it('rejects spelling collisions, implicit rounding and oversized UTF-8', () => {
    expect(() => documentOf('{"key":1,"\\u006bey":1}')).toThrow(/Duplicate/)
    for (const token of ['1.0', '1e0', '9007199254740993']) {
      expect(() => documentOf('{"value":' + token + '}')).toThrow(/exact/)
    }
    expect(textWithinLimit('ø'.repeat(MAX_INPUT / 2))).toHaveLength(MAX_INPUT / 2)
    expect(() => textWithinLimit('ø'.repeat(MAX_INPUT / 2 + 1))).toThrow(/512 KiB/)
    expect(() => textWithinLimit(' \t')).toThrow(/record/)
  })

  it('accepts a canonical quoted integer only', () => {
    expect(uint64('0', 'Amount')).toBe(0n)
    expect(uint64(cap, 'Amount')).toBe(18446744073709551615n)
    for (const invalid of [-1, 0, ' 1', '00', '0.1', '+2', '1e3', '-0', '18446744073709551616']) {
      expect(() => uint64(invalid, 'Amount')).toThrow(/quoted/)
    }
  })
})

describe('Byte inspection and standalone records', () => {
  it('uses the digest of bytes and skips experimental instructions in push payloads', () => {
    expect(inspectScript('0x 51').identifiers['Script SHA-256']).toBe(scriptId)
    expect(inspectScript(SCRIPT_SAMPLE).facts).toMatchObject({
      'Pushed data bytes': 2, Instructions: 7, 'Experimental instructions': 0,
    })
    for (const prefix of ['02', '4c02', '4d0200', '4e02000000']) {
      const result = inspectScript(prefix + 'db e1 \n a6dbdcdddee0e1e2e3e4e5')
      expect(result.facts).toMatchObject({
        'Pushed data bytes': 2, 'Experimental instructions': 9, 'Historical instructions': 1,
      })
      expect(result.table.rows[1][0]).toBe(String(prefix.length / 2 + 2))
      expect(result.table.rows.at(-1).slice(1)).toEqual(['e5', 'OpFieldDefine', 'Testnet 14 reference'])
      expect(result.table.rows.find(row => row[1] === 'de')[3]).toBe('Unavailable')
    }
  })

  it('refuses partial pushes and overlong scripts without silently reading a prefix', () => {
    for (const value of ['0', 'zz', '02ff', '4c', '4dff', '4e02000000db', '4effffffff', '00'.repeat(10001)]) {
      expect(() => inspectScript(value)).toThrow()
    }
    expect(inspectScript('51'.repeat(10000)).table.rows.at(-1)[0]).toBe('9999')
  })

  it('measures a signed cost difference in exact script units and reports the source', () => {
    const report = inspectScript('51', encode(comparison()))
    expect(report.method).toBe('imported-native-comparison')
    expect(report.facts).toMatchObject({
      'Change in script units': '-9007199254740985',
      'Experimental off': 'budget-exceeded · 9007199254740993 units',
      'Experimental on': 'accepted · 8 units',
    })
    expect(report.description).toMatch(/did not run/)
  })

  it('keeps standalone comparison imports and commands in the selected review profile', () => {
    const inspect = tools.find(item => item.key === 'script').inspect
    for (const network of ['testnet-10', 'simnet', 'mainnet', null, 'testnet', '']) {
      const staticView = inspect('51', '', { network })
      expect(staticView.method).toBe('static-instructions')
      expect(() => inspect('51', encode(comparison()), { network })).toThrow(/Local simulation or Testnet 14/)
      expect(staticView.helper).toBeNull()
    }
    for (const network of ['local', 'testnet-14']) {
      const result = inspect('51', encode(comparison()), { network })
      expect(result.description).toMatch(/Testnet 14/)
      expect(result.facts['Run target']).toBe('Testnet 14 standalone')
      expect(result.helper).toMatch(/--expect-sha256/)
      expect(JSON.parse(summaryFile({ ...result, network }, false, false))).toMatchObject({
        selectedProfile: network, nativeExecuted: false, actionAuthorized: false,
        references: { target: 'testnet-14', mode: 'standalone' },
      })
    }
  })

  it('refuses incomplete, reordered, incompatible and over-budget engine records', () => {
    for (const mutate of [
      pair => pair.runs.reverse(), pair => pair.runs.pop(), pair => { pair.schema = 'unknown' },
      pair => { pair.runs[1].target = 'testnet' }, pair => { pair.runs[0].mode = 'other' },
      pair => { pair.runs[0].scriptSha256 = 'f'.repeat(64) }, pair => { pair.runs[1].scriptBytes = 2 },
      pair => { pair.runs[1].engineRevision = 'a'.repeat(40) }, pair => { pair.runs[0].flags.other = true },
      pair => { pair.runs[0].flags.sigOpScriptUnits = '10' }, pair => { pair.runs[1].budgetScriptUnits = '50' },
      pair => { pair.runs[1].usedScriptUnits = 1 }, pair => { pair.runs[0].outcome = 'paid' },
      pair => pair.runs.forEach(row => { row.budgetScriptUnits = '4' }),
      pair => pair.runs.forEach(row => { row.budgetScriptUnits = row.usedScriptUnits = '0' }),
    ]) {
      const pair = comparison()
      mutate(pair)
      expect(() => inspectScript('51', encode(pair))).toThrow()
    }
  })
})

describe('KCC-20 state review', () => {
  it('decodes the 112-byte public conformance state and checks each explicit field length', () => {
    expect(readKccState(ASSET_SAMPLE)).toEqual({
      amount: 1000n, owner: '11'.repeat(32), ownerScheme: 1, borrowScheme: 1,
      guard: 'f401' + '00'.repeat(30), extension: '00'.repeat(32), threshold: 500n,
    })
    for (const index of [0, 9, 42, 44, 46, 79]) {
      expect(() => readKccState(replaceBytes(ASSET_SAMPLE, index, '00'))).toThrow(/explicit/)
    }
    expect(() => readKccState(ASSET_SAMPLE.slice(2))).toThrow(/112/)
    expect(() => readKccState(replaceBytes(ASSET_SAMPLE, 8, '80'))).toThrow(/non-negative/)
    expect(() => readKccState(replaceBytes(ASSET_SAMPLE, 43, '05'))).toThrow(/owner scheme/)
    expect(() => readKccState(replaceBytes(ASSET_SAMPLE, 45, '04'))).toThrow(/borrowing scheme/)
    expect(readKccState(replaceBytes(ASSET_SAMPLE, 54, '80')).threshold).toBe(0n)
  })

  it('checks strict receive increase and exact coin values including high uint64 values', () => {
    const doc = transfer()
    expect(inspectAssets(encode(doc)).facts).toMatchObject({
      'Input units': '1600', 'Output units': '1600', 'Increase in units': '501', 'Effective threshold': '500',
    })
    doc.inputs[0].valueSompi = cap
    doc.outputs[0].valueSompi = '18446744073709551614'
    expect(() => inspectAssets(encode(doc))).toThrow(/reduce/)
    doc.outputs[0].valueSompi = cap
    doc.outputs[0].state = replaceBytes(doc.outputs[0].state, 1, 'dc05')
    doc.outputs[1].state = replaceBytes(doc.outputs[1].state, 1, '64')
    expect(() => inspectAssets(encode(doc))).toThrow(/exceed/)
    doc.path = 'standard'
    expect(inspectAssets(encode(doc)).table.rows[0][2]).toBe(cap)
  })

  it('preserves exact amounts through 63 bits and rejects aggregate overflow', () => {
    const doc = transfer()
    doc.path = 'standard'
    for (const name of ['inputs', 'outputs']) {
      doc[name] = [doc[name][0]]
      doc[name][0].state = replaceBytes(doc[name][0].state, 1, 'ffffffffffffff7f')
    }
    expect(inspectAssets(encode(doc)).facts['Output units']).toBe('9223372036854775807')
    doc.inputs.push(transfer().inputs[1])
    expect(() => inspectAssets(encode(doc))).toThrow(/range/)
  })

  it('does not silently mix families, extensions, ownership rules or partial transfers', () => {
    for (const [index, bytes, message] of [
      [10, '12', /owner/], [43, '02', /owner/], [45, '02', /borrowing/],
      [78, '01', /borrowing/], [80, '01', /extension/], [1, 'de', /totals/],
    ]) {
      const doc = transfer()
      doc.outputs[0].state = replaceBytes(doc.outputs[0].state, index, bytes)
      expect(() => inspectAssets(encode(doc))).toThrow(message)
    }
    for (const mutate of [
      d => { d.inputs[1].familyId = 'ab'.repeat(32) }, d => { d.inputs[1].familyId = '00'.repeat(32) },
      d => { d.inputs = [] }, d => { d.outputs = [...d.outputs, ...d.outputs] },
      d => { d.inputs[1].valueSompi = '1.001' }, d => { d.extra = 'unsupported' },
      d => { d.inputs[0].state = replaceBytes(d.inputs[0].state, 45, '02') },
    ]) {
      const doc = transfer()
      mutate(doc)
      expect(() => inspectAssets(encode(doc))).toThrow()
    }
  })
})

describe('Journal layouts and offline replay', () => {
  it('keeps the legacy lane at byte 288 and preserves the new deposit field', () => {
    const earlier = inspectJournal(sampleJournal(0, 320), '15'.repeat(32))
    expect(earlier.facts).toMatchObject({ Fields: 10, 'Lane key offset': 288 })
    expect(earlier.identifiers).not.toHaveProperty('Deposit script hash')
    const current = inspectJournal(replaceBytes(sampleJournal(), 288, '55'.repeat(32)))
    expect(current.facts).toMatchObject({ Fields: 11, 'Lane key offset': 320 })
    expect(current.identifiers['Deposit script hash']).toBe('55'.repeat(32))
    expect(current.identifiers['Lane key']).toBe(earlier.identifiers['Lane key'])
    expect(() => inspectJournal(sampleJournal(), '16'.repeat(32))).toThrow(/differs/)
    expect(() => inspectJournal(sampleJournal(), '15')).toThrow(/32 bytes/)
    expect(() => inspectJournal(sampleJournal() + '00')).toThrow(/exactly/)
  })

  it('checks all ordered links, the final independent field and stable identities', () => {
    const first = sampleJournal()
    const second = sampleJournal(1)
    const raw = first + '\r\n' + second
    expect(inspectReplay(raw, '16'.repeat(32)).facts['Links checked']).toBe(1)
    expect(() => inspectReplay(raw, '15'.repeat(32))).toThrow(/differs/)
    for (const offset of [0, 32, 160, 192, 224, 320]) {
      expect(() => inspectReplay(first + '\n' + replaceBytes(second, offset, '99'))).toThrow(/Record 2/)
    }
    expect(() => inspectReplay(first + '\n' + first)).toThrow(/duplicates/)
    expect(() => inspectReplay(first + '\n' + sampleJournal(1, 320))).toThrow(/format/)
    expect(() => inspectReplay(first)).toThrow(/2 to 64/)
    expect(() => inspectReplay(Array(65).fill(first).join('\n'))).toThrow(/2 to 64/)
  })

  it('checks one independently supplied deployment reference even when every linked journal changed together', () => {
    const ref = {
      schema: 'covex.test.journal-reference.v1', formatBytes: 352, records: 2,
      covenantId: '1f'.repeat(32), transactionImageId: '20'.repeat(32),
      batchImageId: '21'.repeat(32), laneKey: '22'.repeat(32),
      previousState: '01'.repeat(32), previousLaneTip: '0b'.repeat(32),
      finalState: '03'.repeat(32), finalLaneTip: '0d'.repeat(32),
      finalSequenceCommitment: '16'.repeat(32),
    }
    const rows = [sampleJournal(), sampleJournal(1)]
    const raw = rows.join('\n')
    expect(inspectReplay(raw, encode(ref)).facts['Sequence check']).toBe('Reference fields match')
    for (const index of [160, 192, 224, 320]) {
      const changed = rows.map(row => replaceBytes(row, index, 'bb')).join('\n')
      expect(() => inspectReplay(changed, encode(ref))).toThrow(/reference/)
    }
    for (const patch of [{ formatBytes: 320 }, { records: 3 }, { previousLaneTip: 'ac'.repeat(32) },
      { previousState: '12'.repeat(32) }, { finalState: '43'.repeat(32) }, { finalLaneTip: 'f1'.repeat(32) },
      { finalSequenceCommitment: 'ea'.repeat(32) }, { schema: 'unrecognized' }, { credential: 'unsupported' }]) {
      expect(() => inspectReplay(raw, encode({ ...ref, ...patch }))).toThrow()
    }
  })

  it('replays the model once per ordered action and rejects an altered history or checkpoint', () => {
    const raw = modelSample()
    const result = inspectReplay(raw)
    expect(result.facts).toEqual({ 'Starting credits': 1000, 'Recorded actions': 3, Available: 750, Reserved: 250 })
    expect(result.table.rows.map(row => row.slice(2))).toEqual([[1000, 0], [750, 250], [750, 250]])
    expect(() => inspectReplay(raw, 'ab'.repeat(32))).toThrow(/model/)
    for (const mutate of [
      doc => { doc.project.records.pop() }, doc => { doc.checkpoint = null },
      doc => { doc.schema = 'unknown' }, doc => { doc.recovery.proof.verified = true },
    ]) {
      const doc = JSON.parse(raw)
      mutate(doc)
      expect(() => inspectReplay(encode(doc))).toThrow()
    }
  })
})

describe('Public node-read captures', () => {
  const pair = networkSample(context)
  const wire = {
    schema: 'covex.test.node-wire.v1', source: 'provided-get-server-info', schemaRevision: ENGINE,
    network: 'testnet-14', requestId: '71', rpcApiVersion: 1, rpcApiRevision: 2,
    serverVersion: '2.3.0-tn14.1', hasUtxoIndex: true, reportedSynced: true,
    virtualDaaScore: '9007199254740993', providerConnected: false, actionAuthorized: false, liveVerified: false,
  }
  it('retains the reported target and observed epoch when a local summary omits measurements', () => {
    const local = { ...context, network: 'local' }
    const summarize = result => JSON.parse(summaryFile({ ...result, network: 'local', profileEpoch: 1 }, false, false))
    expect(summarize(inspectObservation(...pair, local))).toMatchObject({
      selectedProfile: 'local', profileEpoch: 1, references: { target: 'testnet-14', observedEpoch: 4 },
    })
    expect(summarize(inspectObservation(encode(wire), '', local)).references.target).toBe('testnet-14')
  })

  it('bounds each network document before upload as well as on review', () => {
    const tool = tools.find(item => item.key === 'observations')
    expect(tool.maxBytes).toBe(8192)
    expect(tool.otherMaxBytes).toBe(8192)
    for (const index of [0, 1]) {
      const docs = [...pair]
      docs[index] = docs[index].padEnd(8192)
      expect(tool.inspect(...docs, context).facts['Reset epoch']).toBe('4')
      docs[index] += ' '
      expect(() => tool.inspect(...docs, context)).toThrow(/8 KiB/)
    }
  })

  it('distinguishes an imported wire summary from a live or time-bound observation', () => {
    const report = inspectObservation(encode(wire), '', context)
    expect(report.method).toBe('wire-summary')
    expect(report.facts['Virtual DAA score']).toBe('9007199254740993')
    expect(report.facts['Capture freshness']).toBe('Unknown')
    expect(report.description).toMatch(/unverified/)
    expect(report.wireCommand).toBe('python3 -IB scripts/covex_lab.py inspect-wire --target testnet-14 --id 71 < response.bin')
    expect(() => inspectObservation(encode(wire), pair[1], context)).toThrow(/reference/)
  })

  it('refuses wire summaries with another profile, incompatible flags or unbounded values', () => {
    for (const patch of [
      { network: 'testnet' }, { network: 'simnet' }, { network: 'mainnet' }, { schemaRevision: '0'.repeat(40) },
      { requestId: '0' }, { requestId: '1 > x' }, { virtualDaaScore: -1 }, { reportedSynced: 'true' },
      { rpcApiVersion: 0 }, { rpcApiRevision: 2 ** 32 }, { hasUtxoIndex: null }, { serverVersion: '0;extra' },
      { providerConnected: true }, { actionAuthorized: true }, { liveVerified: true }, { privateField: 'extra' },
    ]) {
      expect(() => inspectObservation(encode({ ...wire, ...patch }), '', context)).toThrow()
    }
  })
  it('separates local review from service identity and never claims live verification', () => {
    const result = inspectObservation(...pair, context)
    expect(result.title).toBe('Connection unconfirmed')
    expect(result.facts).toMatchObject({ 'Service reference': 'Epoch matches', 'Reported target': 'Testnet 14' })
    const captured = JSON.parse(pair[0])
    Object.assign(captured.node, { connected: true, synced: true, operationChecked: true })
    const report = inspectObservation(encode(captured), pair[1], { ...context, network: 'local' })
    expect(report.title).toBe('Public record fields match')
    expect(report.facts['Service reference']).toBe('Not compared')
    expect(report.description).toMatch(/stays disconnected/)
  })

  it('rejects ambiguous targets, changed identity, private fields and mismatched releases', () => {
    for (const key of ['network', 'epoch', 'instanceId', 'genesis', 'endpointId', 'nodeBuild', 'rulesId']) {
      const capture = JSON.parse(pair[0])
      capture.node[key] = key === 'network' ? 'testnet' : key === 'epoch' ? 5 : 'a'.repeat(64)
      expect(() => inspectObservation(encode(capture), pair[1], context)).toThrow(/disagree/)
    }
    for (const patch of [{ wallet: {} }, { program: {} }, { operation: 'other' }, { origin: 'other' },
      { extra: 'unexpected' }, { revision: 'c'.repeat(40) }]) {
      const raw = encode({ ...JSON.parse(pair[0]), ...patch })
      expect(() => inspectObservation(raw, pair[1], context)).toThrow()
    }
    expect(() => inspectObservation(...pair, { ...context, network: 'testnet-10' })).toThrow(/network/)
    expect(() => inspectObservation(pair[0] + ' '.repeat(8192), pair[1], context)).toThrow(/8 KiB/)
  })

  it('checks freshness at review time and reset state even with matching imported IDs', () => {
    expect(inspectObservation(...pair, { ...context, now: context.now + 60 }).facts['Capture age at review']).toBe('60 s')
    for (const delta of [-1, 61, 300]) {
      expect(() => inspectObservation(...pair, { ...context, now: context.now + delta })).toThrow()
    }
    for (const patch of [{ epoch: 5 }, { reset: 'pending' }, { status: 'suspended' }]) {
      const changed = structuredClone(context)
      Object.assign(changed.environment.status.profiles[0], patch)
      expect(() => inspectObservation(...pair, changed)).toThrow()
    }
  })

  it('withholds service confirmation during suspension or when the selected profile is missing', () => {
    for (const patch of [{ service: 'suspended' }, { service: 'ready', status: { profiles: [] } }]) {
      const changed = structuredClone(context)
      Object.assign(changed.environment, patch)
      expect(() => inspectObservation(...pair, changed)).toThrow(/service|profile/i)
    }
    const offline = { ...context, environment: { ...context.environment, service: 'offline', status: null } }
    expect(inspectObservation(...pair, offline).facts['Service reference']).toBe('Not compared')
  })
})

describe('Review validity across diagnostics changes', () => {
  const active = { network: 'local', scope: 'ready/none/ready-locally', revision: context.environment.revision }
  const snapshot = { ...active, profileEpoch: 1 }
  const changed = { ...active, epoch: null, scope: 'stale//' }
  it.each(['script', 'journal', 'replay', 'assets'])('preserves local %s results through first status and timeout', tool => {
    expect(reviewChanged(snapshot, { ...changed, tool })).toBe(false)
    const pending = { ...snapshot, profileEpoch: null, scope: 'checking//' }
    expect(reviewChanged(pending, { ...active, epoch: 1, tool })).toBe(false)
    expect(reviewChanged(snapshot, { ...active, epoch: 2, tool })).toBe(true)
    expect(reviewChanged(snapshot, { ...changed, revision: 'ab'.repeat(19) + '01', tool })).toBe(true)
    expect(reviewChanged(snapshot, { ...active, network: 'simnet', epoch: 1, tool })).toBe(true)
  })
  it('still invalidates service-bound results and selected network reports, including pending resets', () => {
    expect(reviewChanged(snapshot, { ...changed, tool: 'observations' })).toBe(true)
    expect(reviewChanged(snapshot, { ...active, epoch: 1, scope: 'suspended//', tool: 'observations' })).toBe(true)
    const selected = { ...snapshot, network: 'testnet-14', scope: 'ready/none/setup-required' }
    const view = { ...selected, epoch: 1, tool: 'script' }
    expect(reviewChanged(selected, view)).toBe(false)
    expect(reviewChanged(selected, { ...view, epoch: null })).toBe(true)
    expect(reviewChanged(selected, { ...view, scope: 'ready/pending/reset-pending' })).toBe(true)
    expect(reviewChanged(selected, { ...view, network: 'testnet-10' })).toBe(true)
  })
})

describe('Redaction and local sample integrity', () => {
  for (const tool of tools) {
    for (const [name, sample] of tool.samples) {
      it(tool.key + ' · ' + name + ' produces an explicitly local summary', () => {
        const [raw, other = ''] = sample(context)
        const result = tool.inspect(raw, other, context)
        const report = { ...result, sample: true, checkedAt: '2026-01-15T12:00:00Z',
          network: context.network, profileEpoch: 4, revision: context.environment.revision }
        const redacted = JSON.parse(summaryFile(report, false, false))
        expect(redacted).toMatchObject({
          input: 'example', liveVerified: false, proofVerified: false, actionAuthorized: false, settled: false,
        })
        expect(redacted).not.toHaveProperty('facts')
        expect(redacted).not.toHaveProperty('identifiers')
        const expanded = JSON.parse(summaryFile(report, true, true))
        expect(expanded.identifiers).toEqual(result.identifiers)
        expect(expanded.facts).toEqual(result.facts)
        expect(expanded).not.toHaveProperty('table')
      })
    }
  }
})
