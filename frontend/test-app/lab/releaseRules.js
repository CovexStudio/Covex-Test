// Release defaults describe those two upstream sources only. No path reads
// this table to approve an operation or to infer the rules of a running node.
import ATLAS from '../../src/generated/covenant-atlas.json'

const release = (network, tag, revision) => Object.freeze({ network, tag, revision, scope: 'release-defaults' })
const ten = release('testnet-10', 'v2.3.0', '2607c4629fe3eddad4e957247c6955358fc96e04')
const fourteen = release('testnet-14', 'v2.3.0-tn14.1', 'e14645cb9ff99d0d01ad10f3ac5833a7791ee2ff')
export const testRelease = network => network === ten.network ? ten : network === fourteen.network ? fourteen : null

// The two releases share the base instruction map. The additional names
// are gated on pq_activation by the second release. The TN10 parameters in
// that release leave the gate off. The TN10 release has no such assignments.
const additions = new Map([
  [0xdb, 'OpSphincs'], [0xdc, 'OpSigHash'], [0xdd, 'OpWotsC'], [0xe0, 'OpBlake2s'],
  [0xe1, 'OpFieldAdd'], [0xe2, 'OpFieldSub'], [0xe3, 'OpFieldMul'], [0xe4, 'OpMerkleFold'],
  [0xe5, 'OpFieldDefine'],
])
const stops = new Set([0x50, 0x62, 0x6a, 0x89, 0x8a])

export const instructions = Object.freeze(ATLAS.opcodes.table.map((row, byte) => {
  if (row.byte !== byte || parseInt(row.hex, 16) !== byte) throw Error('Review the opcode reference order.')
  const basic = row.covenant_era_overlay?.name || row.name
  const extra = additions.get(byte)
  const kind = row.class === 'disabled' ? 'disabled' : row.class === 'always-illegal' ? 'illegal'
    : stops.has(byte) ? 'stops' : row.engine_executable ? 'defined' : 'invalid'
  return Object.freeze({
    byte, hex: row.hex, name: extra || basic, baseName: basic, extra: !!extra, kind,
    aliases: Object.freeze([...(row.also_known_as || [])]),
  })
}))
if (instructions.length !== 256) throw Error('Review the complete opcode reference.')

// Each entry is [two-digit byte, canonical name, rule class]. Regenerate
// upstream digests with tools/release_rules.py after reviewing both tags.
export function releaseEntries(network) {
  const rules = testRelease(network)
  if (!rules) throw Error('Choose Testnet 10 or Testnet 14 for the release comparison.')
  return instructions.map(({ hex, name, baseName, extra, kind }) =>
    rules === fourteen && extra ? [hex, name, 'enabled'] : [hex, baseName, kind])
}

export function searchInstructions(query, group = 'changes') {
  const text = query.trim().toLowerCase()
  if (!text) return group === 'all' ? instructions : instructions.filter(row => row.extra)
  if (/^(?:0x)?[0-9a-f]{2}$/.test(text)) return [instructions[parseInt(text, 16)]]
  const names = row => [row.name, row.baseName, ...row.aliases].map(name => name.toLowerCase())
  const matches = instructions.filter(row => names(row).some(name => name.includes(text)))
  // An exact alias such as Op1 should appear ahead of Op10 or Op11.
  return matches.sort((a, b) => Number(names(b).includes(text)) - Number(names(a).includes(text)))
}

export function describeByte(byte, network) {
  const row = instructions[byte]
  const profile = testRelease(network)
  if (row.extra) {
    if (profile === ten) return [row.baseName, 'Unassigned on Testnet 10']
    return [row.name, profile === fourteen ? 'Enabled in Testnet 14 rules' : 'Testnet 14 reference']
  }
  if (byte === 0xa6) return [row.name, profile ? 'Inspection only in Covex' : 'Historical only']
  if (row.kind === 'stops') return [row.name, 'Fails when reached']
  if (row.kind === 'disabled') return [row.name, 'Disabled']
  if (row.kind === 'illegal') return [row.name, 'Always illegal']
  return [row.name, row.kind === 'defined' ? 'Recognized' : 'Unavailable']
}
