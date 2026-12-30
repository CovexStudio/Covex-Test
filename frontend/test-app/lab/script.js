import { EDITOR_REDEEM_LIMIT, visitInstructions } from '../../src/lib/rawInstruction.js'
import { describeByte, instructions, testRelease } from './releaseRules.js'
import { hexToBytes, sha256Hex } from '../../src/lib/platform/codec.js'
import { check, documentOf, hexInput, shape, uint64 } from './records.js'

export const ENGINE = '546fd3cde8b0d6c3204818e4ec6d19b0649c3297'
export const SCRIPT_SAMPLE = '02 db e1 75 51 51 93 52 87'
export const supportsComparison = network => network === 'local' || network === 'testnet-14'
export const comparisonProfileHint = 'Select Local simulation or Testnet 14 to compare standalone Testnet 14 results.'
// This mirrors scripts/tn14-lab/src/main.rs. Imported comparisons use the
// general format separately. No command contains editor text or a file path
// supplied by the visitor.
export function supportedByHelper(op) {
  return op <= 0x4b || op === 0x4f || (op >= 0x51 && op <= 0x60) ||
    [0x69, 0x75, 0x76, 0x7c, 0x82, 0x87, 0x88, 0x93, 0x94, 0x9a, 0x9b, 0x9c, 0xe0].includes(op)
}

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
  const bytes = hexToBytes(hex)
  const scriptId = sha256Hex(bytes)
  const release = testRelease(context?.network)
  const rows = []
  let experimentalCount = 0, historicalCount = 0, dataBytes = 0, helperCovers = true
  const decoded = visitInstructions(hex, (op, at, end, dataOffset) => {
    const [name, scope] = describeByte(op, context?.network)
    let note = scope
    if (dataOffset !== null) {
      const length = end - dataOffset
      dataBytes += length
      note = length + (length === 1 ? ' data byte' : ' data bytes')
    } else if (instructions[op].extra) {
      experimentalCount++
    } else if (op === 0xa6) {
      historicalCount++
    }
    helperCovers &&= supportedByHelper(op)
    rows.push([String(at), instructions[op].hex, name, note])
  }, EDITOR_REDEEM_LIMIT)
  check(decoded.ok, 'A data push is incomplete. Check the length and supply all the bytes.')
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
  const overlap = experimentalCount && release?.network === 'testnet-10'
    ? ' The experimental count marks bytes assigned on Testnet 14 only.'
    : ''
  const note = release
    ? ' This review uses ' + release.tag + ' defaults for ' +
      (release.network === 'testnet-10' ? 'Testnet 10' : 'Testnet 14') + '. No node was queried.'
    : ''
  return {
    method: paired ? 'imported-native-comparison' : 'static-instructions',
    helper: canCompare && helperCovers
      ? './scripts/tn14-lab/target/release/covex-tn14-lab --budget 1000000 --expect-sha256 ' + scriptId + ' < public.hex'
      : null,
    title: paired ? 'Two matching run configurations' : 'Instruction boundaries',
    description: (paired
      ? 'This local review compares two standalone Testnet 14 runs with the same script and budget. This browser did not run the engine or check network acceptance.'
      : 'Only instruction bytes count. Pushed data is skipped. Recognition does not establish that the script will execute.') + note + overlap,
    facts, identifiers: { 'Script SHA-256': scriptId, ...(release ? { 'Rule revision': release.revision } : {}),
      ...(paired ? { 'Standalone engine': ENGINE } : {}) },
    references: { ...(release ? { release } : {}),
      ...(paired ? { engine: ENGINE, target: paired.off.target, mode: paired.off.mode } : {}) },
    table: { headers: ['Offset', 'Hex', 'Instruction', 'Scope'], rows },
  }
}
