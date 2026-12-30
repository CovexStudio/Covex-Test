import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import Lab from '../Lab.jsx'
import { hostedGuides, hostedTools } from './hostedTools.js'
import { ENGINE, inspectScript } from '../script.js'
import { sampleJournal, modelSample } from '../history.js'
import { summaryFile } from '../tools.js'
import { filterCatalog } from '../../catalog.js'
import { evaluateOperation } from '../../eligibility.js'
import { assemble, simulate, numberModelKind } from '../../rehearsal.js'
import { sha256Hex } from '../../../src/lib/platform/codec.js'
import { instructions, releaseEntries, searchInstructions, testRelease } from '../releaseRules.js'
import upstream from './release-pins.json'
import * as decoder from '../../../src/lib/rawInstruction.js'
import { opcodeReadiness } from '../../../src/lib/opcodePolicy.js'
import { walkOpcodes } from '../../../src/lib/kaspaScript.js'
import { vectors } from './check-vectors.mjs'

const pins = {
  'testnet-10': ['v2.3.0', '2607c4629fe3eddad4e957247c6955358fc96e04'],
  'testnet-14': ['v2.3.0-tn14.1', 'e14645cb9ff99d0d01ad10f3ac5833a7791ee2ff'],
}
const extra = {
  db: 'OpSphincs', dc: 'OpSigHash', dd: 'OpWotsC', e0: 'OpBlake2s', e1: 'OpFieldAdd',
  e2: 'OpFieldSub', e3: 'OpFieldMul', e4: 'OpMerkleFold', e5: 'OpFieldDefine',
}
const environment = { service: 'offline', revision: 'ab'.repeat(20), status: null }
const tool = key => hostedTools.find(t => t.key === key)
const review = (key, main, network, other = '') => tool(key).inspect(main, other, { network, environment })
const render = (network, key) => renderToStaticMarkup(<Lab hostedTools={hostedTools} guides={hostedGuides} environment={environment}
  network={network} routeFragment={'#' + key} />)
const noAccess = {
  nativeExecuted: false, guestExecutionVerified: false, proofVerified: false,
  liveVerified: false, actionAuthorized: false, transactionAccepted: false, settled: false, paymentVerified: false,
}
const exported = (report, network) => JSON.parse(summaryFile({ ...report, network }, false, false))

describe('Shared instruction boundaries', () => {
  it('uses the pinned visitor to preserve exact payloads, encodings and offsets at all push widths', () => {
    expect(decoder.visitInstructions).toBeTypeOf('function')
    expect(decoder.EDITOR_REDEEM_LIMIT).toBe(10000)
    for (const [prefix, offset] of [['02', 1], ['4c02', 2], ['4d0200', 3], ['4e02000000', 5]]) {
      const hex = prefix + 'dbe1a6'
      const seen = []
      const result = decoder.visitInstructions(hex, (...args) => { seen.push(args) })
      expect(result.ok).toBe(true)
      expect(seen).toEqual([[parseInt(prefix.slice(0, 2), 16), 0, offset + 2, offset, offset > 1],
        [0xa6, offset + 2, offset + 3, null, false]])
      expect(walkOpcodes(hex)).toEqual(seen.map(([byte]) => byte))
      expect(walkOpcodes(hex.slice(0, -4))).toBeNull()
      expect(inspectScript(hex).facts['Experimental instructions']).toBe(0)
    }
    expect(decoder.visitInstructions('4effffffff', () => { throw Error('Incomplete') })).toMatchObject({
      ok: false, incomplete: true, offset: 0,
    })
  })

  it('preserves local policy refusals for every experimental instruction even with valid test names', () => {
    for (const raw of [...Object.keys(extra), 'a6', 'de', 'df', 'e6', 'ff']) {
      const program = { language: 'script', source: raw }
      const artifact = assemble(program)
      expect(artifact.limitation).toMatch(/different execution engine/)
      expect(() => simulate(program, artifact)).toThrow(/different execution engine/)
      expect(opcodeReadiness(parseInt(raw, 16), 'compile').allowed).toBe(false)
    }
  })
})

for (const [network, [tag, revision]] of Object.entries(pins)) describe(network + ' release references', () => {
  const fourteen = network === 'testnet-14'
  const reference = { network, tag, revision, scope: 'release-defaults' }
  it('names the selected release and distinguishes assigned instructions from data and unused slots', () => {
    const report = review('script', '02dbe1' + Object.keys(extra).join('') + 'dedfe6a6', network)
    expect(report.references.release).toEqual(reference)
    expect(report.facts).toMatchObject({ 'Pushed data bytes': 2, 'Experimental instructions': 9, 'Historical instructions': 1 })
    for (const [hex, name] of Object.entries(extra)) {
      expect(report.table.rows.find(row => row[1] === hex).slice(2)).toEqual(fourteen
        ? [name, 'Enabled in Testnet 14 rules']
        : ['OpUnknown' + parseInt(hex, 16), 'Unassigned on Testnet 10'])
    }
    for (const raw of ['de', 'df', 'e6']) expect(report.table.rows.find(row => row[1] === raw)[3]).toBe('Unavailable')
    expect(report.table.rows.at(-1).slice(2)).toEqual(['OpZkPrecompile', 'Inspection only in Covex'])
    expect(report.helper).toBeNull()
    expect(exported(report, network)).toMatchObject({ ...noAccess, references: { release: reference } })
    expect(report.references).not.toHaveProperty('engine')
    expect(report.description).toContain(tag)
    expect(report.description.includes('assigned on Testnet 14 only')).toBe(!fourteen)
    expect(review('script', '01e0', network).description).not.toContain('assigned on Testnet 14 only')
  })
  it('shows a searchable release comparison and model boundaries without running an example', () => {
    const html = render(network, 'script')
    expect(html).toContain('Compare opcode rules')
    expect(html).toContain('Testnet 10')
    expect(html).toContain('Testnet 14')
    expect(html).toContain('Opcode name or hex')
    for (const name of Object.values(extra)) expect(html).toContain(name)
    expect(html).toContain('Browser model')
    expect(html).not.toContain('id="lab-result-heading"')
  })
  it('keeps the native receipt pin distinct from the test release', () => {
    const { hex, paired } = vectors.find(v => v.hex === '51e07551')
    if (fourteen) {
      const report = review('script', hex, network, JSON.stringify(paired))
      expect(report.references).toMatchObject({ release: reference, engine: ENGINE, mode: 'standalone' })
      expect(report.references.release.revision).not.toBe(report.references.engine)
      expect(report.description).toContain('standalone')
    } else {
      expect(review('script', hex, network).helper).toBeNull()
      expect(() => review('script', hex, network, JSON.stringify(paired))).toThrow(/Local simulation/)
    }
  })
  it('keeps both journal formats, linked history and model replay separate from deployment', () => {
    for (const size of [320, 352]) {
      const first = sampleJournal(0, size)
      for (const reading of [review('journal', first, network), review('replay', first + '\n' + sampleJournal(1, size), network)]) {
        const summary = exported(reading, network)
        expect(summary).toMatchObject({ ...noAccess, references: { release: reference, vprog: {
          method: 'record-inspection', networkAuthenticated: false, deploymentVerified: false,
        } } })
        expect(summary.references.encoder).toMatch(/^[a-f0-9]{40}$/)
        expect(summary).not.toHaveProperty('identifiers')
        expect(summary).not.toHaveProperty('facts')
      }
    }
    const model = review('replay', modelSample(), network)
    expect(exported(model, network)).toMatchObject({ ...noAccess, references: {
      release: reference, vprog: { method: 'local-credit-model', deploymentVerified: false },
    } })
    expect(model.facts.Available).toBe(750)
    for (const key of ['journal', 'replay']) {
      const html = render(network, key)
      expect(html).toContain('What a vProg record can show')
      expect(html).toContain('352 bytes')
      expect(html).toContain('320 bytes')
      expect(html).toContain('No guest or proof runs here')
    }
  })
  it('makes the missing guest, proof and settlement steps visible without authorizing them', () => {
    const relevant = filterCatalog({ text: 'vProg', target: network, research: true })
    expect(relevant.map(t => t.id)).toEqual(expect.arrayContaining(['lab.journal','lab.replay','program.guest',
      'program.proof','program.settlement']))
    for (const entry of relevant.filter(t => t.id.startsWith('program.'))) {
      expect(entry.status).not.toMatch(/^Ready/)
      expect(evaluateOperation({ network, operation: entry.operation, environment }).allowed).toBe(false)
    }
    expect(filterCatalog({ text: 'vProg', target: network })).toEqual([])
    expect(filterCatalog({ text: 'opcode', target: network }).map(t => t.id)).toContain('lab.script')
  })
})

it('never selects release defaults for a missing or unsupported network', () => {
  for (const network of [undefined, '', null, 'testnet', 'mainnet', 'simnet', 'testnet-10 ', 'local']) {
    const result = inspectScript('e0', '', { network })
    expect(result.references).not.toHaveProperty('release')
    expect(result.table.rows[0][3]).not.toMatch(/Enabled/)
    if (network !== 'local') expect(result.helper).toBeNull()
  }
})

describe('Complete pinned opcode inventory', () => {
  it('reproduces the independently extracted name, reservation and activation digest for every byte', () => {
    for (const network of Object.keys(pins)) {
      const entries = releaseEntries(network)
      expect(entries).toHaveLength(256)
      expect(new Set(entries.map(([hex]) => hex))).toHaveLength(256)
      expect(testRelease(network).revision).toBe(upstream[network].revision)
      expect(sha256Hex(new TextEncoder().encode(JSON.stringify(entries)))).toBe(upstream[network].sha256)
      for (const [hex, name] of entries) {
        const n = parseInt(hex, 16)
        const payload = n && n <= 75 ? '01'.repeat(n) : n >= 76 && n <= 78 ? '00'.repeat(2 ** (n - 76)) : ''
        const decoded = review('script', hex + payload, network)
        expect(decoded.table.rows).toHaveLength(1)
        expect(decoded.table.rows[0].slice(0, 3)).toEqual(['0', hex, name])
      }
    }
    expect(upstream.standalone.revision).toBe(ENGINE)
    expect(upstream.standalone.sha256).toBe(upstream['testnet-14'].sha256)
    expect(instructions.filter(i => i.extra).map(i => i.hex)).toEqual(upstream.changes)
    expect(() => releaseEntries('mainnet')).toThrow()
    expect(() => releaseEntries('simnet')).toThrow()
    expect(() => releaseEntries(['testnet-10'])).toThrow()
  })

  it('finds differences, raw bytes and aliases and never substitutes on a miss', () => {
    expect(searchInstructions('').map(i => i.hex)).toEqual(upstream.changes)
    expect(searchInstructions('', 'all')).toHaveLength(256)
    for (const row of instructions) {
      expect(searchInstructions(' 0x' + row.hex.toUpperCase())).toEqual([row])
      expect(searchInstructions(row.hex)).toEqual([row])
      expect(searchInstructions(row.name)).toContain(row)
    }
    expect(searchInstructions('OpUnknown224')).toEqual([instructions[0xe0]])
    expect(searchInstructions('Op0')).toContain(instructions[0])
    expect(searchInstructions('Op1')[0]).toBe(instructions[0x51])
    expect(searchInstructions('sequenceverify')).toContain(instructions[0xb1])
    expect(searchInstructions('0x100')).toEqual([])
    expect(searchInstructions('OpNotARealName')).toEqual([])
    expect(instructions[0x65].kind).toBe('illegal')
    expect(instructions[0x80].kind).toBe('disabled')
    expect(instructions[0x6a].kind).toBe('stops')
  })

  it('matches the actual numeric model and the separate command allowlist across all byte positions', () => {
    for (const { byte, hex } of instructions) {
      const payload = byte && byte <= 75 ? '01'.repeat(byte) :
        byte >= 76 && byte <= 78 ? '00'.repeat(2 ** (byte - 76)) : ''
      const artifact = assemble({ language: 'script', source: hex + payload })
      expect(!artifact.limitation, hex).toBe(!!numberModelKind(byte))
      const report = review('script', hex + payload, 'testnet-14')
      const helperAllows = byte <= 75 || byte === 79 || byte >= 81 && byte <= 96 ||
        [105,117,118,124,130,135,136,147,148,154,155,156,224].includes(byte)
      expect(Boolean(report.helper), hex).toBe(helperAllows)
      expect(review('script', hex + payload, 'testnet-10').helper, hex).toBeNull()
    }
    expect(numberModelKind(256)).toBeNull()
    expect(numberModelKind(-1)).toBeNull()
  })

  it('detects an independent field at every position of the two published journal layouts', () => {
    for (const size of [320, 352]) {
      const labels = ['Previous state','Previous lane tip','New state','New lane tip','Sequence commitment',
        'Covenant ID','Transaction image','Batch image','Permission script hash']
      if (size === 352) labels.push('Deposit script hash')
      labels.push('Lane key')
      const fields = labels.map((_, i) => (10 + i).toString(16).padStart(2, '0').repeat(32))
      for (const network of Object.keys(pins)) {
        const report = review('journal', fields.join(''), network)
        expect(report.references.encoder).toBe(upstream['journal' + size].revision)
        const { 'Encoder revision': revision, ...values } = report.identifiers
        expect(revision).toBe(report.references.encoder)
        expect(Object.keys(values)).toEqual(labels)
        expect(Object.values(values)).toEqual(fields)
      }
    }
  })
})
