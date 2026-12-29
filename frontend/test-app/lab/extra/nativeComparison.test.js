import { describe, expect, it } from 'vitest'
import { assemble, simulate } from '../../rehearsal.js'
import { ENGINE, inspectScript } from '../script.js'
import { summaryFile } from '../tools.js'
import { revision, vectors } from './check-vectors.mjs'

const read = (hex, paired, network = 'testnet-14') => inspectScript(hex, JSON.stringify(paired), { network })

describe('Browser comparison of pinned native readings', () => {
  for (const { hex, budget, paired, scriptSha256 } of vectors) {
    it('replays the recorded verdicts and costs for ' + hex + ' at ' + budget + ' units', () => {
      expect(ENGINE).toBe(revision)
      const [off, on] = paired.runs
      const result = read(hex, paired)
      expect(result.identifiers['Script SHA-256']).toBe(scriptSha256)
      expect(result.facts).toMatchObject({
        'Script bytes': hex.length / 2, 'Budget in script units': String(budget),
        'Cost per signature operation': '100000',
        'Experimental off': off.outcome + ' · ' + off.usedScriptUnits + ' units',
        'Experimental on': on.outcome + ' · ' + on.usedScriptUnits + ' units',
        'Change in script units': String(BigInt(on.usedScriptUnits) - BigInt(off.usedScriptUnits)),
      })
      expect(read('0x ' + hex.toUpperCase(), paired, 'local').facts).toEqual(result.facts)
      expect(result.helper).toContain('--expect-sha256 ' + scriptSha256)
      expect(JSON.parse(summaryFile(result, true, true))).toMatchObject({
        nativeExecuted: false, actionAuthorized: false, liveVerified: false, transactionAccepted: false, settled: false,
      })

      const program = { language: 'script', source: hex }
      const artifact = assemble(program)
      expect(artifact.scriptId).toBe(scriptSha256)
      if (hex === '51e07551') {
        expect(artifact.limitation).toMatch(/different execution engine/)
        expect(() => simulate(program, artifact)).toThrow(/different execution engine/)
      } else {
        expect(result.facts['Experimental instructions']).toBe(0)
        // The small numeric model has no native meter. A budget refusal says
        // nothing about its arithmetic, so compare only fully evaluated cases.
        const native = off.outcome === 'budget-exceeded'
          ? vectors.find(v => v.hex === hex && v.paired.runs[0].outcome === 'accepted').paired.runs[0] : off
        expect(simulate(program, artifact).result).toBe(native.outcome === 'accepted' ? 'allow' : 'refuse')
      }
    })
  }

  it('requires a target, exact pin, identical script and matching flags and budgets', () => {
    const { hex, paired } = vectors.find(v => v.hex === '51e07551')
    for (const target of ['testnet-10', 'testnet', 'mainnet', 'simnet', '', undefined]) {
      expect(() => inspectScript(hex, JSON.stringify(paired), { network: target })).toThrow(/Local simulation/)
    }
    for (const alter of [
      item => { item.runs.reverse() },
      item => { item.runs[0].scriptSha256 = 'f'.repeat(64) },
      item => { item.runs[1].scriptBytes-- },
      item => { item.runs[1].target = 'testnet-10' },
      item => { item.runs[0].mode = 'node' },
      item => { item.runs[1].flags.pqOpcodes = false },
      item => { item.runs[1].flags.sigOpScriptUnits = '100001' },
      item => { item.runs[0].budgetScriptUnits = '999' },
      item => { item.runs[1].usedScriptUnits = '1001' },
      item => { item.runs[1].usedScriptUnits = 36 },
      item => { item.runs[1].outcome = 'settled' },
      item => { item.runs[1].flags.verified = true },
      item => { item.runs[0].engineRevision = item.runs[1].engineRevision = 'e'.repeat(40) },
    ]) {
      const bad = structuredClone(paired)
      alter(bad)
      expect(() => read(hex, bad)).toThrow()
    }
    expect(() => read('51e17551', paired)).toThrow(/digest/)
    expect(() => inspectScript('02ee')).toThrow(/incomplete/)
    expect(inspectScript('8b').helper).toBeNull()
  })
})
