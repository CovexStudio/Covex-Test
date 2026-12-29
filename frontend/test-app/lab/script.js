import ATLAS from '../../src/generated/covenant-atlas.json'
import { EDITOR_REDEEM_LIMIT, walkOpcodes } from '../../src/lib/kaspaScript.js'
import { opcodeReadiness } from '../../src/lib/opcodePolicy.js'
import { hexToBytes, sha256Hex } from '../../src/lib/platform/codec.js'
import { check, documentOf, hexInput, shape, uint64 } from './records.js'

export const ENGINE = '546fd3cde8b0d6c3204818e4ec6d19b0649c3297'
export const SCRIPT_SAMPLE = '02 db e1 75 51 51 93 52 87'
export const supportsComparison = network => network === 'local' || network === 'testnet-14'
export const comparisonProfileHint = 'Select Local simulation or Testnet 14 to compare standalone Testnet 14 results.'
const registry = new Map(ATLAS.opcodes.table.map(entry => [entry.byte, entry]))
// This mirrors scripts/tn14-lab/src/main.rs. Imported comparisons use the
// general format separately. No command contains editor text or a file path
// supplied by the visitor.
function supportedByHelper(op) {
  return op <= 0x4b || op === 0x4f || (op >= 0x51 && op <= 0x60) ||
    [0x69, 0x75, 0x76, 0x7c, 0x82, 0x87, 0x88, 0x93, 0x94, 0x9a, 0x9b, 0x9c, 0xe0].includes(op)
}
// Name comparison at the pinned standalone engine. This map never decides admission.
const experimental = new Map([
  [0xdb, 'OpSphincs'], [0xdc, 'OpSigHash'], [0xdd, 'OpWotsC'], [0xe0, 'OpBlake2s'],
  [0xe1, 'OpFieldAdd'], [0xe2, 'OpFieldSub'], [0xe3, 'OpFieldMul'], [0xe4, 'OpMerkleFold'],
  [0xe5, 'OpFieldDefine'],
])

export function compareRuns(raw, scriptBytes, scriptSha256) {
  const pair = documentOf(raw)
  shape(pair, ['schema', 'runs'], 'the comparison')
  check(pair.schema === 'covex.test.tn14.comparison.v1' &&
    Array.isArray(pair.runs) && pair.runs.length === 2, 'Import a version 1 comparison with two runs.')
  const [off, on] = pair.runs
  for (const [index, run] of pair.runs.entries()) {
    shape(run, ['target', 'mode', 'engineRevision', 'scriptSha256', 'scriptBytes', 'flags',
      'budgetScriptUnits', 'usedScriptUnits', 'outcome'], 'a native run')
    shape(run.flags, ['pqOpcodes', 'sigOpScriptUnits'], 'the runtime flags')
    check(run.target === 'testnet-14' && run.mode === 'standalone' && run.engineRevision === ENGINE,
      'Use the same pinned standalone Testnet 14 engine for both runs.')
    check(run.scriptBytes === scriptBytes && run.scriptSha256 === scriptSha256,
      'The script length or digest differs from the bytes in the editor.')
    check(run.flags.pqOpcodes === (index === 1), 'Place the run with experimental instructions off first and the enabled run second.')
    uint64(run.flags.sigOpScriptUnits, 'Signature operation cost')
    const budget = uint64(run.budgetScriptUnits, 'Budget')
    const cost = uint64(run.usedScriptUnits, 'Used script units')
    check(budget > 0n && cost <= budget, 'The consumed script units must fit the declared positive budget.')
    check(['accepted', 'rejected', 'budget-exceeded'].includes(run.outcome),
      'Supply the recorded script verdict for both runs.')
  }
  check(off.budgetScriptUnits === on.budgetScriptUnits && off.flags.sigOpScriptUnits === on.flags.sigOpScriptUnits,
    'The two runs used different budgets or signature operation costs.')
  return { off, on, difference: (BigInt(on.usedScriptUnits) - BigInt(off.usedScriptUnits)).toString() }
}

export function inspectScript(input, comparison = '', context = { network: 'local' }) {
  const canCompare = supportsComparison(context?.network)
  check(canCompare || !comparison.trim(), comparisonProfileHint)
  const hex = hexInput(input)
  check(hex.length <= 2 * EDITOR_REDEEM_LIMIT, 'Inspect up to 10,000 script bytes at a time.')
  const ops = walkOpcodes(hex)
  check(ops, 'A data push is incomplete. Check the length and supply all the bytes.')
  const bytes = hexToBytes(hex)
  const scriptId = sha256Hex(bytes)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 0, experimentalCount = 0, historicalCount = 0, dataBytes = 0
  const rows = ops.map(op => {
    const at = offset++
    check(bytes[at] === op, 'The decoded instruction positions do not agree.')
    const entry = registry.get(op)
    const name = experimental.get(op) || entry?.covenant_era_overlay?.name || entry?.name || 'Unknown'
    let note
    if (op >= 1 && op <= 0x4e) {
      const width = op <= 75 ? 0 : 2 ** (op - 0x4c)
      const length = width === 4 ? view.getUint32(offset, true) : width === 2
        ? view.getUint16(offset, true) : width === 1 ? bytes[offset] : op
      offset += width + length
      dataBytes += length
      note = length + (length === 1 ? ' data byte' : ' data bytes')
    } else if (experimental.has(op)) {
      experimentalCount++
      note = 'Testnet 14 reference'
    } else if (op === 0xa6) {
      historicalCount++
      note = 'Historical only'
    } else {
      const status = opcodeReadiness(op, 'compile').status
      note = !entry?.engine_executable || status === 'unsupported' ? 'Unavailable'
        : status === 'guarded' ? 'Conditional' : 'Recognized'
    }
    return [String(at), hex.slice(2 * at, 2 * at + 2), name, note]
  })
  check(offset === bytes.length, 'The decoded script length does not match.')
  const facts = {
    'Script bytes': bytes.length, Instructions: rows.length, 'Pushed data bytes': dataBytes,
    'Experimental instructions': experimentalCount, 'Historical instructions': historicalCount,
  }
  const paired = comparison.trim() ? compareRuns(comparison, bytes.length, scriptId) : null
  if (paired) {
    Object.assign(facts, {
      'Run target': 'Testnet 14 standalone',
      'Budget in script units': paired.off.budgetScriptUnits,
      'Cost per signature operation': paired.off.flags.sigOpScriptUnits,
      'Experimental off': paired.off.outcome + ' · ' + paired.off.usedScriptUnits + ' units',
      'Experimental on': paired.on.outcome + ' · ' + paired.on.usedScriptUnits + ' units',
      'Change in script units': paired.difference,
    })
  }
  return {
    method: paired ? 'imported-native-comparison' : 'static-instructions',
    helper: canCompare && ops.every(supportedByHelper)
      ? './scripts/tn14-lab/target/release/covex-tn14-lab --budget 1000000 --expect-sha256 ' + scriptId + ' < public.hex'
      : null,
    title: paired ? 'Two matching run configurations' : 'Instruction boundaries',
    description: paired
      ? 'This local review compares two standalone Testnet 14 runs with the same script and budget. This browser did not run the engine or check network acceptance.'
      : 'Only instruction bytes count. Pushed data is skipped. Recognition does not establish that the script will execute.',
    facts, identifiers: { 'Script SHA-256': scriptId, 'Testnet 14 reference': ENGINE },
    references: { engine: ENGINE, ...(paired ? { target: paired.off.target, mode: paired.off.mode } : {}) },
    table: { headers: ['Offset', 'Hex', 'Instruction', 'Scope'], rows },
  }
}
