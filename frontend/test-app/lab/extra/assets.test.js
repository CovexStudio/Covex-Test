import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import { ASSET_SAMPLE, inspectAssets, readKccState } from '../assets.js'
import { summaryFile } from '../tools.js'

// Independent fixed-width state writer for the six explicit pushes in KCC-1.
// It encodes synthetic public fields only and has no witness construction.
const sign = 1n << 63n
const limit = sign - 1n
const coin = '9007199254740993'
const familyId = 'c0'.repeat(32)
const owners = ['P2PK Schnorr', 'P2PKH Schnorr', 'P2PKH ECDSA', 'P2SH', 'Covenant ID']
const guards = ['Disabled', 'Amount threshold', 'Schnorr signature', 'Hash chain']

function state(amount, { owner = 0x11, scheme = 1, borrow = 1, threshold = 500n, tail = 0, extension = 0 } = {}) {
  const magnitude = n => {
    const field = Buffer.alloc(8)
    field.writeBigUInt64LE(n < 0n ? sign - n : n)
    return field
  }
  const bytes = Buffer.concat([
    Buffer.of(8), magnitude(amount), Buffer.of(32), Buffer.alloc(32, owner),
    Buffer.of(1, scheme, 1, borrow), Buffer.of(32), magnitude(threshold),
    Buffer.alloc(24, tail), Buffer.of(32), Buffer.alloc(32, extension),
  ])
  return bytes.toString('hex')
}

const item = (amount, options, valueSompi = coin) => ({ familyId, state: state(amount, options), valueSompi })
const total = 9007199254740993n
function transfer(path = 'threshold-receive') {
  return {
    schema: 'covex.test.kcc20.v1', path,
    inputs: [item(total), item(400n, { owner: 34 }), item(299n, { owner: 51 })],
    outputs: [item(total + 501n), item(100n, { owner: 68 }), item(98n, { owner: 85 })],
  }
}
const read = input => inspectAssets(JSON.stringify(input))

describe('KCC-1 state and KCC-20 default ownership fields', () => {
  it('round-trips the published state and all owner and borrowing codes', () => {
    expect(state(1000n)).toBe(ASSET_SAMPLE)
    for (const [scheme, name] of owners.entries()) {
      for (const [borrow, rule] of guards.entries()) {
        const raw = state(limit, { scheme, borrow, threshold: limit, tail: 0x55 })
        expect(readKccState(raw)).toMatchObject({
          amount: limit, ownerScheme: scheme, borrowScheme: borrow, threshold: borrow === 1 ? limit : 0n,
        })
        expect(inspectAssets(raw).facts).toMatchObject({
          'Token units': String(limit), 'Owner scheme': name, 'Borrow rule': rule, 'Encoded bytes': 112,
        })
      }
    }
  })

  it('checks each explicit length, exact width, unsupported scheme and signed amount', () => {
    const bytes = Buffer.from(state(1n), 'hex')
    for (const prefix of [0, 9, 42, 44, 46, 79]) {
      const bad = Buffer.from(bytes)
      bad[prefix]++
      expect(() => readKccState(bad.toString('hex'))).toThrow('at byte ' + prefix)
    }
    for (const invalid of [state(1n).slice(2), state(2n) + '00', state(-1n), state(-limit),
      state(1n, { scheme: 5 }), state(1n, { scheme: 255 }), state(1n, { borrow: 4 }), state(1n, { borrow: 255 })]) {
      expect(() => readKccState(invalid)).toThrow()
    }
    expect(readKccState(state(0n, { threshold: -1n }))).toMatchObject({ amount: 0n, threshold: 0n })
  })
})

describe('Conservation and required continuations', () => {
  it('compares exact sums across all six records without asserting permission or settlement', () => {
    for (const path of ['standard', 'threshold-receive']) {
      const result = read(transfer(path))
      expect(result.facts).toMatchObject({
        Inputs: 3, Outputs: 3, 'Input units': String(total + 699n), 'Output units': String(total + 699n),
      })
      expect(result.table.rows.map(row => row[2])).toEqual(Array(6).fill(coin))
      expect(result.description).toMatch(/Authority.*unverified/)
      expect(JSON.parse(summaryFile(result, true, true))).toMatchObject({
        actionAuthorized: false, proofVerified: false, nativeExecuted: false, settled: false, paymentVerified: false,
      })
    }
  })

  it('fails either direction of a single-unit mismatch above the safe Number range', () => {
    for (const delta of [1n, -1n]) {
      const doc = transfer()
      doc.outputs[0] = item(total + 501n + delta)
      expect(() => read(doc)).toThrow(/totals differ/)
    }
    const cap = transfer('standard')
    cap.inputs = cap.outputs = [item(limit)]
    expect(read(cap).facts['Input units']).toBe(String(limit))
    cap.inputs.push(item(1n))
    expect(() => read(cap)).toThrow(/integer range/)
  })

  it('checks the family and extension on every row and rejects missing or extra continuations', () => {
    for (const field of ['inputs', 'outputs']) {
      for (const i of [0, 1, 2]) {
        const family = transfer()
        family[field][i].familyId = 'e1'.repeat(32)
        expect(() => read(family)).toThrow(/families/)
        const changed = transfer()
        changed[field][i].state = state(1n, { extension: 9 })
        expect(() => read(changed)).toThrow(/extension/)
      }
      for (const rows of [[], [item(1n), item(2n), item(3n), item(4n)]]) {
        expect(() => read({ ...transfer(), [field]: rows })).toThrow(/one to three/)
      }
    }
    const reordered = transfer()
    reordered.outputs.reverse()
    expect(() => read(reordered)).toThrow(/first successor/)
  })

  it('requires a strictly positive margin, intact guard, owner and exact continuing coin value', () => {
    for (const change of [{ owner: 0x22 }, { scheme: 0 }, { borrow: 0 }, { tail: 0x40 }, { threshold: 499n }]) {
      const doc = transfer()
      doc.outputs[0] = item(total + 501n, change)
      expect(() => read(doc)).toThrow(/first successor/)
    }
    const value = transfer()
    value.outputs[0].valueSompi = String(BigInt(coin) - 1n)
    expect(() => read(value)).toThrow(/coin value/)
    const exact = transfer()
    exact.outputs[0] = item(total + 500n)
    exact.outputs[2] = item(99n)
    expect(() => read(exact)).toThrow(/threshold/)
    const clamped = transfer()
    clamped.inputs[0] = item(total, { threshold: -500n })
    clamped.outputs[0] = item(total + 1n, { threshold: -500n })
    clamped.outputs[2] = item(598n)
    expect(read(clamped).facts['Effective threshold']).toBe('0')
    for (const borrow of [0, 2, 3]) {
      const doc = transfer()
      doc.inputs[0] = item(total, { borrow })
      doc.outputs[0] = item(total + 501n, { borrow })
      expect(() => read(doc)).toThrow(/amount-threshold/)
    }
  })
})
