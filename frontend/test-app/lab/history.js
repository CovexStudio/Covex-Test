import { buildModel, recordIntent, replay } from '../../src/lib/vprogModel.js'
import { createLocalProject, exportProject, importProject, inspectProject, SCHEMA } from '../../src/lib/vprogProject.js'
import { check, documentOf, hexInput, shape, textWithinLimit } from './records.js'

const layouts = {
  320: 'f3b750e97d1cb073dc0d8c6bd8aead4773e4d33f',
  352: 'b8d6de02c754180a66c350e6d882acbfdf4279a3',
}
const fixed = ['Covenant ID', 'Transaction image', 'Batch image', 'Lane key']
const common = [
  'Previous state', 'Previous lane tip', 'New state', 'New lane tip', 'Sequence commitment',
  'Covenant ID', 'Transaction image', 'Batch image', 'Permission script hash',
]

export function readJournal(raw) {
  const clean = hexInput(raw)
  const size = clean.length / 2
  check(size === 320 || size === 352, 'Each journal must contain exactly 320 or 352 bytes.')
  const names = size === 352 ? [...common, 'Deposit script hash', 'Lane key'] : [...common, 'Lane key']
  const fields = Object.fromEntries(names.map((name, i) => [name, clean.slice(64 * i, 64 * (i + 1))]))
  return { size, fields, clean }
}

function compareSequence(first, last, records, reference) {
  if (!reference.trim()) return 'No external field supplied'
  if (reference.trim().startsWith('{')) {
    const ref = documentOf(reference)
    const expected = {
      schema: 'covex.test.journal-reference.v1', formatBytes: first.size, records,
      covenantId: first.fields['Covenant ID'], transactionImageId: first.fields['Transaction image'],
      batchImageId: first.fields['Batch image'], laneKey: first.fields['Lane key'],
      previousState: first.fields['Previous state'], previousLaneTip: first.fields['Previous lane tip'],
      finalState: last.fields['New state'], finalLaneTip: last.fields['New lane tip'],
      finalSequenceCommitment: last.fields['Sequence commitment'],
    }
    shape(ref, Object.keys(expected), 'the journal reference')
    for (const [key, value] of Object.entries(expected)) {
      check(ref[key] === value, 'The independent reference differs on ' + key + '.')
    }
    return 'Reference fields match'
  }
  const value = hexInput(reference)
  check(value.length === 64, 'The sequence commitment must contain 32 bytes.')
  check(last.fields['Sequence commitment'] === value, 'The final sequence commitment differs from the supplied field.')
  return 'Matches the provided field'
}

export function inspectJournal(raw, reference = '') {
  const record = readJournal(raw)
  const { size, fields } = record
  return {
    method: 'journal-decoding', title: 'Journal layout',
    description: 'The offsets below use the selected wire format. These bytes cannot establish who produced the record or whether it settled.',
    facts: { 'Record bytes': size, Fields: size / 32, 'Lane key offset': size - 32,
      'Deposit field': size === 352 ? 'At byte 288' : 'Absent in this format',
      'Sequence check': compareSequence(record, record, 1, reference) },
    references: { encoder: layouts[size] }, identifiers: { 'Encoder revision': layouts[size], ...fields },
  }
}

function inspectHistory(raw, reference) {
  const lines = textWithinLimit(raw).trim().split(/\r?\n/)
  check(lines.length >= 2 && lines.length <= 64, 'Use 2 to 64 journals in order, one per line.')
  const rows = lines.map(readJournal)
  const first = rows[0], last = rows.at(-1)
  const seen = new Set([first.clean])
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i], prev = rows[i - 1]
    const prefix = 'Record ' + (i + 1)
    check(row.size === first.size, prefix + ' uses another wire format. Keep each format in a separate history.')
    check(!seen.has(row.clean), prefix + ' duplicates an earlier journal.')
    seen.add(row.clean)
    for (const name of fixed) {
      check(row.fields[name] === first.fields[name], prefix + ' changes the ' + name.toLowerCase() + '.')
    }
    check(row.fields['Previous state'] === prev.fields['New state'], prefix + ' does not continue the previous state.')
    check(row.fields['Previous lane tip'] === prev.fields['New lane tip'], prefix + ' does not continue the previous lane tip.')
  }
  return {
    method: 'journal-continuity', title: 'Journal links agree',
    description: 'The supplied states, lane tips and program identities line up. This does not establish a complete chain history, guest execution, proof verification or payment.',
    facts: { Records: rows.length, 'Bytes per record': first.size, 'Links checked': rows.length - 1,
      'Sequence check': compareSequence(first, last, rows.length, reference) },
    references: { encoder: layouts[first.size] },
    identifiers: {
      'Encoder revision': layouts[first.size],
      ...Object.fromEntries(fixed.map(key => [key, first.fields[key]])),
      'Starting state': first.fields['Previous state'], 'Final state': last.fields['New state'],
      'Sequence commitment': last.fields['Sequence commitment'],
    },
  }
}

function inspectLocalProject(raw) {
  const doc = documentOf(raw)
  check(doc?.schema === SCHEMA, 'Use a version 1 offline Covex project or plain journal lines.')
  const { project } = importProject(raw)
  const { build, trace } = inspectProject(project)
  check(trace && !trace.stale && trace.position === project.records.length,
    'The ordered model history cannot be reproduced. Restore the original project and checkpoint.')
  return {
    method: 'offline-model-replay', title: 'Local model replayed',
    description: 'This example uses fictional credits. No upstream guest ran. Proofs, withdrawal rights and settlement remain unverified.',
    facts: { 'Recorded actions': trace.position, 'Starting credits': build.model.total,
      Available: trace.state.available, Reserved: trace.state.reserved },
    references: { project: SCHEMA }, identifiers: { Program: trace.program, 'Final checkpoint': trace.head },
    table: { headers: ['Step', 'Decision', 'Available', 'Reserved'],
      rows: trace.trace.map(step => [step.position, step.verdict, step.after.available, step.after.reserved]) },
  }
}

export function inspectReplay(raw, reference = '') {
  if (raw.trim().startsWith('{')) {
    check(!reference.trim(), 'An offline model has no sequence commitment. Clear that field before replaying a project.')
    return inspectLocalProject(raw)
  }
  return inspectHistory(raw, reference)
}

export function sampleJournal(index = 0, size = 352) {
  const fields = [1 + index, 11 + index, 2 + index, 12 + index, 21 + index, 31, 32, 33, 0]
  if (size === 352) fields.push(0)
  fields.push(34)
  return fields.map(byte => byte.toString(16).padStart(2, '0').repeat(32)).join('')
}

export function modelSample() {
  const project = createLocalProject(true)
  const artifact = buildModel(project.source)
  for (const votes of [['Mira'], ['Mira', 'Leo'], ['Mira', 'Leo']]) {
    const prior = replay(artifact, project.records)
    project.records.push(recordIntent(artifact, prior, { grantId: project.scenario.grantId, votes }))
  }
  return exportProject(project)
}
