import { hexToBytes } from '../../src/lib/platform/codec.js'
import { check, documentOf, hexInput, identifier, shape, uint64 } from './records.js'

// KCC-1 explicit state pushes, not invocation arguments. The ownership and
// borrow scheme names here are the KCC-20 default profile only.
const owners = ['P2PK Schnorr', 'P2PKH Schnorr', 'P2PKH ECDSA', 'P2SH', 'Covenant ID']
const guards = ['Disabled', 'Amount threshold', 'Schnorr signature', 'Hash chain']
const MAX_AMOUNT = (1n << 63n) - 1n
const references = { registry: '8f8eda138d5a84ec4af94e2ecf3eb84ac2a253f8' }

function magnitude(encoded) {
  const bytes = hexToBytes(encoded)
  const raw = new DataView(bytes.buffer, bytes.byteOffset, 8).getBigUint64(0, true)
  const amount = raw & MAX_AMOUNT
  return raw > MAX_AMOUNT ? -amount : amount
}

export function readKccState(raw) {
  const hex = hexInput(raw)
  check(hex.length === 224, 'Use the 112-byte KCC-20 state without the surrounding script.')
  const read = (offset, length) => {
    check(parseInt(hex.slice(2 * offset, 2 * offset + 2), 16) === length,
      'Expected an explicit ' + length + '-byte state field at byte ' + offset + '.')
    return hex.slice(2 * (offset + 1), 2 * (offset + 1 + length))
  }
  const amount = magnitude(read(0, 8))
  const owner = read(9, 32)
  const ownerScheme = parseInt(read(42, 1), 16)
  const borrowScheme = parseInt(read(44, 1), 16)
  const guard = read(46, 32)
  const extension = read(79, 32)
  check(amount >= 0n, 'Token amounts must be non-negative.')
  check(ownerScheme < owners.length, 'This owner scheme is outside the default KCC-20 profile.')
  check(borrowScheme < guards.length, 'This borrowing scheme is unassigned.')
  const rawThreshold = borrowScheme === 1 ? magnitude(guard.slice(0, 16)) : 0n
  return { amount, owner, ownerScheme, borrowScheme, guard, extension,
    threshold: rawThreshold > 0n ? rawThreshold : 0n }
}

function reviewBatch(doc) {
  shape(doc, ['schema', 'path', 'inputs', 'outputs'], 'the transfer review')
  check(doc.schema === 'covex.test.kcc20.v1' && ['standard', 'threshold-receive'].includes(doc.path),
    'Choose a version 1 standard or threshold-receive review.')
  const decode = (values, label) => {
    check(Array.isArray(values) && values.length > 0 && values.length <= 3,
      'This reference contract expects one to three ' + label + '.')
    return values.map(row => {
      shape(row, ['familyId', 'state', 'valueSompi'], 'a token record')
      check(identifier(row.familyId) && !/^0+$/.test(row.familyId), 'Provide a public covenant family ID for each state.')
      return { ...readKccState(row.state), family: row.familyId, value: uint64(row.valueSompi, 'Coin value') }
    })
  }
  const inputs = decode(doc.inputs, 'inputs')
  const outputs = decode(doc.outputs, 'outputs')
  const leader = inputs[0]
  const first = outputs[0]
  for (const row of [...inputs, ...outputs]) {
    check(row.family === leader.family, 'The records identify different covenant families.')
    check(row.extension === leader.extension, 'An extension commitment changed between records.')
  }
  const sum = rows => rows.reduce((acc, row) => acc + row.amount, 0n)
  const before = sum(inputs), after = sum(outputs)
  check(before <= MAX_AMOUNT && after <= MAX_AMOUNT, 'The combined amount exceeds the KCC-1 integer range.')
  check(before === after, 'Token totals differ. Check the inputs and outputs in base units.')
  const facts = { 'Input units': String(before), 'Output units': String(after), Inputs: inputs.length,
    Outputs: outputs.length, 'Extension commitment': 'Consistent' }
  if (doc.path === 'threshold-receive') {
    check(leader.borrowScheme === 1, 'Only amount-threshold receives are checked here.')
    check(first.owner === leader.owner && first.ownerScheme === leader.ownerScheme,
      'The first successor must retain the original owner and owner scheme.')
    check(first.borrowScheme === leader.borrowScheme && first.guard === leader.guard,
      'The first successor must preserve the entire borrowing rule.')
    check(first.amount - leader.amount > leader.threshold, 'The increase must exceed the effective threshold.')
    check(first.value >= leader.value, 'The first successor cannot reduce the coin value.')
    facts['Increase in units'] = String(first.amount - leader.amount)
    facts['Effective threshold'] = String(leader.threshold)
  }
  const details = (label, rows) => rows.map((row, i) => [
    label + ' ' + (i + 1), String(row.amount), String(row.value), owners[row.ownerScheme],
  ])
  return {
    method: 'kcc20-' + doc.path, title: 'Token amounts reconcile',
    description: 'This checks the supplied family, amounts and extension. Authority, backing outputs and contract execution remain unverified.',
    facts, references, identifiers: { 'Family ID': leader.family, 'Extension commitment': leader.extension },
    table: { headers: ['State', 'Token units', 'Sompi', 'Owner scheme'],
      rows: [...details('Input', inputs), ...details('Output', outputs)] },
  }
}

export function inspectAssets(raw) {
  if (raw.trim().startsWith('{')) return reviewBatch(documentOf(raw))
  const item = readKccState(raw)
  const facts = { 'Token units': String(item.amount), 'Owner scheme': owners[item.ownerScheme],
    'Borrow rule': guards[item.borrowScheme], 'Encoded bytes': 112 }
  if (item.borrowScheme === 1) facts['Effective threshold'] = String(item.threshold)
  return {
    method: 'kcc20-state', title: 'KCC-20 state',
    description: 'Quantities are in base units. This state does not establish a wallet balance or transfer authority.',
    facts, references, identifiers: { Owner: item.owner, 'Borrow guard': item.guard, 'Extension commitment': item.extension },
  }
}

export const ASSET_SAMPLE = '08e8030000000000002011111111111111111111111111111111111111111111111111111111111111110101010120f401000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000000'

// The published 1,000-unit state receives 501 units from a second synthetic
// input. Both records retain their model coin amounts.
export function receiveSample() {
  const entry = (state, valueSompi) => ({ familyId: 'aa'.repeat(32), state, valueSompi })
  const other = amount => '08' + amount + '20' + '22'.repeat(32) + '01000100' + '20' + '00'.repeat(32) + '20' + '00'.repeat(32)
  return JSON.stringify({
    schema: 'covex.test.kcc20.v1', path: 'threshold-receive',
    inputs: [entry(ASSET_SAMPLE, '120000004'), entry(other('5802000000000000'), '300000000')],
    outputs: [entry('08dd05000000000000' + ASSET_SAMPLE.slice(18), '120000004'),
      entry(other('6300000000000000'), '300000000')],
  }, null, 2)
}
