// Standalone engine receipts for the fixed, public cases in check-native.mjs.
// Columns are script, budget, off verdict and cost, then on verdict and cost.
// Refresh only after independent review of an upstream pin change.
import { createHash } from 'node:crypto'

export const revision = '546fd3cde8b0d6c3204818e4ec6d19b0649c3297'
const cases = [
  ['00', 1000, 'rejected', 0, 'rejected', 0],
  ['51', 1000, 'accepted', 0, 'accepted', 0],
  ['5151935287', 1000, 'accepted', 2, 'accepted', 2],
  ['5151935387', 1000, 'rejected', 1, 'rejected', 1],
  ['535194529c', 1000, 'accepted', 2, 'accepted', 2],
  ['517675', 1, 'accepted', 1, 'accepted', 1],
  ['030102037675', 3, 'accepted', 3, 'accepted', 3],
  ['030102037675', 2, 'budget-exceeded', 0, 'budget-exceeded', 0],
  ['01e07551', 1000, 'accepted', 0, 'accepted', 0],
  ['51e07551', 1000, 'rejected', 0, 'accepted', 36],
  ['51e07551', 35, 'rejected', 0, 'budget-exceeded', 4],
  ['516951', 1000, 'accepted', 0, 'accepted', 0],
  ['006951', 1000, 'rejected', 0, 'rejected', 0],
  ['5151', 1000, 'rejected', 0, 'rejected', 0],
  ['5151519a9b', 1000, 'accepted', 2, 'accepted', 2],
  ['4f51930087', 1000, 'accepted', 1, 'accepted', 1],
]

export const vectors = cases.map(([hex, budget, off, usedOff, on, usedOn]) => {
  const scriptSha256 = createHash('sha256').update(Buffer.from(hex, 'hex')).digest('hex')
  const runs = [false, true].map(pqOpcodes => ({
    target: 'testnet-14', mode: 'standalone', engineRevision: revision,
    scriptSha256, scriptBytes: hex.length / 2, flags: { pqOpcodes, sigOpScriptUnits: '100000' },
    budgetScriptUnits: String(budget), usedScriptUnits: String(pqOpcodes ? usedOn : usedOff),
    outcome: pqOpcodes ? on : off,
  }))
  return { hex, budget, scriptSha256, paired: { schema: 'covex.test.tn14.comparison.v1', runs } }
})
